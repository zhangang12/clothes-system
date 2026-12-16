import { orderLines, priceUnits } from '../order/order-po-lines';
import { sampleCompanyWhere, companyWhere, companySql } from '../../common/company-scope';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SampleGarment } from '../sample/sample-garment.entity';
import { Quotation } from '../quote/quotation.entity';
import { OrderMain } from '../order/order-main.entity';
import { Settlement } from '../settlement/settlement.entity';
import { QuoteStatus } from '@i9/types';

// 报表/KPI（设计稿 样衣确认清单 rec:0：本期出「转化漏斗 + 成单率 + 利润汇总(亏损预警)」）
@Injectable()
export class StatsService {
  constructor(
    @InjectRepository(SampleGarment) private readonly sampleRepo: Repository<SampleGarment>,
    @InjectRepository(Quotation) private readonly quoteRepo: Repository<Quotation>,
    @InjectRepository(OrderMain) private readonly orderRepo: Repository<OrderMain>,
    @InjectRepository(Settlement) private readonly settlementRepo: Repository<Settlement>,
  ) {}

  private static rate(a: number, b: number): number {
    return b > 0 ? +((a / b) * 100).toFixed(1) : 0;
  }

  // 转化漏斗：样衣建档 → 客户报价 → 销售订单（成单）
  // 订单维度统计(P3#34/ORD D8):按 PO/客户/工厂/币种 聚合 单数/数量/金额
  async orderStats(dimension: 'po' | 'customer' | 'factory' | 'currency' = 'customer') {
    // 按币种分别汇总，同单同币种出现多个 PO 时只计一张订单。
    // 只为拆价或按 PO 查询的订单取尺码表。旧单分列数量不完整时仍计一次整单。
    const orders = await this.orderRepo.query(
      `SELECT o.id,o.customer_po,o.middleman_name,o.factory_id,o.currency,o.unit_price,o.total_amount,o.qty_total,
         IF(? OR JSON_CONTAINS_PATH(mx.matrix_data,'one','$.pos[0].unit_price'),mx.matrix_data,NULL) AS matrix_data
       FROM order_main o LEFT JOIN order_size_matrix mx ON mx.order_id=o.id
       WHERE o.deleted=0${companySql('o')}`, [dimension === 'po']);
    const grouped = new Map<string, {k:string; currency:string; cnt:number; qty:number; units:number}>();
    for (const order of orders) {
      const lines = order.matrix_data ? orderLines(order, order.matrix_data) : [];
      const priced = lines.length && lines.every(line => line.order_qty != null);
      const parts = priced ? lines : [{
        po_no:order.customer_po, order_qty:order.qty_total, currency:order.currency, amount:order.total_amount,
      }];
      const counted = new Set<string>();
      for (const part of parts) {
        const currency = part.currency || '—';
        const k = { po:part.po_no, customer:order.middleman_name, factory:order.factory_id, currency }[dimension];
        const key = JSON.stringify([k,currency]);
        const row = grouped.get(key) ?? {k, currency, cnt:0, qty:0, units:0};
        if (!counted.has(key)) row.cnt++;
        counted.add(key);
        row.qty += Number(part.order_qty ?? 0);
        row.units += priceUnits(part.amount ?? 0);
        grouped.set(key, row);
      }
    }
    const rows = [...grouped.values()].sort((a,b) => b.units - a.units);
    let nameOf: (k: any) => string = (k) => (k == null || k === '' ? '未指定' : String(k));
    if (dimension === 'factory') {
      const ids = [...new Set(rows.map((r) => +r.k).filter(Boolean))];
      const fs = ids.length ? await this.orderRepo.manager.getRepository('factory').find({ where: ids.map((id) => ({ id })) as any }) : [];
      const byId = new Map((fs as any[]).map((f) => [+f.id, f.short_name || f.name]));
      nameOf = (k) => (k ? byId.get(+k) ?? `工厂#${k}` : '未指定');
    }
    return rows.map((r) => ({
      key: nameOf(r.k),
      count: +r.cnt,
      qtyTotal: +r.qty,
      currency: r.currency,
      amountTotal: Math.round(r.units / 100) / 100,
    }));
  }

  async funnel() {
    const [samples, quotes, orders, wonQuotes] = await Promise.all([
      this.sampleRepo.count({ where: { ...sampleCompanyWhere(), deleted: 0 } }),
      this.quoteRepo.count({ where: { ...companyWhere(), deleted: 0 } }),
      this.orderRepo.count({ where: { ...companyWhere(), deleted: 0 } }),
      this.quoteRepo.count({ where: { ...companyWhere(), deleted: 0, status: QuoteStatus.ORDERED } }),
    ]);
    return {
      samples,
      quotes,
      orders,
      wonQuotes,
      sampleToQuoteRate: StatsService.rate(quotes, samples), // 样衣→报价
      quoteToOrderRate: StatsService.rate(wonQuotes, quotes), // 报价→成单
      overallRate: StatsService.rate(orders, samples), // 样衣→订单
    };
  }

  // 成单率：按业务员 或 按客户（成单 = 报价状态已成单 ORDERED）
  async winRate(dimension: 'salesperson' | 'customer') {
    const quotes = await this.quoteRepo.find({ where: { ...companyWhere(), deleted: 0 } });
    const map = new Map<string, { name: string; total: number; won: number }>();
    for (const q of quotes) {
      const key = dimension === 'customer'
        ? (q.middleman_name || `客户#${q.customer_id}`)
        : (q.salesperson || '未指定');
      const row = map.get(key) ?? { name: key, total: 0, won: 0 };
      row.total += 1;
      if (q.status === QuoteStatus.ORDERED) row.won += 1;
      map.set(key, row);
    }
    return Array.from(map.values())
      .map((r) => ({ ...r, rate: StatsService.rate(r.won, r.total) }))
      .sort((a, b) => b.total - a.total);
  }

  // 利润汇总：按款号 / 月份 / 客户，含毛利率%，净利<0 标亏损预警
  async profit(dimension: 'style' | 'month' | 'customer') {
    // B087：只统计 profit_ready=1（收汇与汇率齐备）的结算单——草稿单填了收汇没填汇率时 settle_amount 进分母、
    // gross_profit 为 0，会把毛利率稀释（结算模块的亏损筛选/亏损计数同样只认 profit_ready=1）；
    // 只取聚合用到的列，不再整表整行读进内存。
    const settlements = await this.settlementRepo.find({
      where: { ...companyWhere(), deleted: 0, profit_ready: 1 },
      select: ['id', 'style_no', 'customer_name', 'created_at', 'settle_amount', 'gross_profit', 'net_profit', 'net_profit_ex_refund', 'final_profit', 'profit_reviewed_at', 'needs_recalc'],
    });
    const map = new Map<string, {
      key: string; count: number; settleAmount: number;
      grossProfit: number; netProfit: number; netProfitExRefund: number; reviewedCount: number; reviewedProfit: number;
    }>();
    for (const s of settlements) {
      let key: string;
      if (dimension === 'month') {
        const d = s.created_at ? new Date(s.created_at) : null;
        key = d && !isNaN(d.getTime())
          ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
          : '未知';
      } else if (dimension === 'customer') {
        key = s.customer_name || '未指定客户';
      } else {
        key = s.style_no || '未指定';
      }
      const row = map.get(key) ?? {
        key, count: 0, settleAmount: 0, grossProfit: 0, netProfit: 0, netProfitExRefund: 0, reviewedCount: 0, reviewedProfit: 0,
      };
      row.count += 1;
      if (s.profit_reviewed_at && !Number(s.needs_recalc) && s.final_profit != null) {
        row.reviewedCount++;
        row.reviewedProfit += Number(s.final_profit);
      }
      row.settleAmount += +s.settle_amount || 0;
      row.grossProfit += +s.gross_profit || 0;
      row.netProfit += +s.net_profit || 0;
      row.netProfitExRefund += +s.net_profit_ex_refund || 0;
      map.set(key, row);
    }
    return Array.from(map.values())
      .map((r) => ({
        key: r.key,
        count: r.count,
        settleAmount: +r.settleAmount.toFixed(2),
        grossProfit: +r.grossProfit.toFixed(2),
        grossMargin: r.settleAmount > 0 ? +((r.grossProfit / r.settleAmount) * 100).toFixed(1) : 0, // 毛利率%
        netProfit: +r.netProfit.toFixed(2),
        netProfitExRefund: +r.netProfitExRefund.toFixed(2),
        reviewedCount: r.reviewedCount, reviewedProfit: r.reviewedCount ? +r.reviewedProfit.toFixed(2) : null,
        loss: r.netProfit < 0, // 亏损预警
      }))
      .sort((a, b) => a.netProfit - b.netProfit); // 亏损靠前
  }
}
