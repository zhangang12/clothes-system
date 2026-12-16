import { companySql } from '../../common/company-scope';
import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { OrderStatus, matrixRowPieces } from '@i9/types';
import { CustomerService } from '../customer/customer.service';
import { QueryCustomerStylesDto } from './dto/query-customer-styles.dto';

export interface StyleOrderRow {
  id: number | string; order_no: string; style_no: string | null; style_name: string | null;
  qty_total: number | string | null; unit_price: number | string | null; total_amount: number | string | null;
  currency: string | null; matrix_data: any;
}

export interface CustomerStyleRow {
  style_no: string; style_name: string; currency: string;
  order_count: number; order_nos: string[];
  qty: number; amount: number;
  /** 单价：各单单价一致时就是那个价；不一致时是加权平均（金额 ÷ 件数），multi_price=true 并给出最低/最高 */
  unit_price: number; multi_price: boolean; min_price: number; max_price: number;
}

const r2 = (x: number) => Math.round(x * 100) / 100;
const r4 = (x: number) => Math.round(x * 10000) / 10000;

/**
 * 订单 → 每款件数/金额。
 *  - 订单头只有一个款号、一个单价；但尺码表里一张单可以有好几款（生产里 6 张单是这样），
 *    所以有尺码表的按尺码表里每行的款号拆件数，没有尺码表的按订单头的款号和大货总数；
 *  - 有分列报价时逐 PO 统计；旧单使用订单单价，缺单价时按总金额 ÷ 件数。
 *  - 不同币种分开统计，不相加。
 */
export function aggregateCustomerStyles(orders: StyleOrderRow[]) {
  const acc = new Map<string, CustomerStyleRow & { _orders: Set<string>; _prices: Set<number> }>();
  for (const o of orders) {
    const qtyTotal = +(o.qty_total ?? 0) || 0;
    const total = +(o.total_amount ?? 0) || 0;
    let price = +(o.unit_price ?? 0) || 0;
    if (!price && total > 0 && qtyTotal > 0) price = r4(total / qtyTotal);
    const head = String(o.style_no ?? '').trim();
    const currency = String(o.currency ?? '').trim() || '—';
    const md = typeof o.matrix_data === 'string' ? safeJson(o.matrix_data) : o.matrix_data;
    const rows: any[] = Array.isArray(md?.rows) ? md.rows : [];
    function add(style: string, qty: number, currency: string, price: number) {
      const key = `${style}\u0001${currency}`;
      let a = acc.get(key);
      if (!a) {
        a = {
          style_no: style || '（未填款号）', style_name: '', currency, order_count: 0, order_nos: [], qty: 0, amount: 0,
          unit_price: 0, multi_price: false, min_price: 0, max_price: 0, _orders: new Set(), _prices: new Set(),
        };
        acc.set(key, a);
      }
      if (!a.style_name && style === head && o.style_name) a.style_name = String(o.style_name);
      if (!a._orders.has(String(o.id))) { a._orders.add(String(o.id)); a.order_nos.push(o.order_no); }
      a.qty += qty;
      a.amount += qty * price;
      if (qty > 0) a._prices.add(price);
    }
    const pos = Array.isArray(md?.pos) ? md.pos : [];
    let hasQuantity = false;
    for (const r of rows) {
      const q = matrixRowPieces(r);
      if (!(q > 0)) continue;
      hasQuantity = true;
      const style = String(r?.style_no ?? r?.style ?? '').trim() || head;
      if (Array.isArray(r.qtys) && r.qtys.length === pos.length) {
        // 同一行可以同时出现美元和人民币，必须先逐列计价再分币种汇总。
        pos.forEach((po: any, i: number) => {
          const units = Number(r.qtys[i]);
          if (units > 0) add(style, units, po?.currency || currency, po?.unit_price === undefined ? price : Number(po.unit_price));
        });
      } else add(style, q, currency, price);
    }
    if (!hasQuantity) add(head, qtyTotal, currency, price);
  }
  const rows: CustomerStyleRow[] = [...acc.values()].map(({ _orders, _prices, ...a }) => {
    const prices = [..._prices];
    const multi = prices.length > 1;
    return {
      ...a,
      order_count: _orders.size,
      amount: r2(a.amount),
      unit_price: multi ? (a.qty > 0 ? r4(a.amount / a.qty) : 0) : (prices[0] ?? 0),
      multi_price: multi,
      min_price: prices.length ? Math.min(...prices) : 0,
      max_price: prices.length ? Math.max(...prices) : 0,
    };
  }).sort((x, y) => x.currency.localeCompare(y.currency) || x.style_no.localeCompare(y.style_no));
  const totals = new Map<string, { currency: string; qty: number; amount: number; style_count: number }>();
  for (const r of rows) {
    const t = totals.get(r.currency) ?? { currency: r.currency, qty: 0, amount: 0, style_count: 0 };
    t.qty += r.qty; t.amount = r2(t.amount + r.amount); t.style_count++;
    totals.set(r.currency, t);
  }
  return { rows, totals: [...totals.values()], order_count: new Set(orders.map((o) => String(o.id))).size };
}

function safeJson(s: string): any {
  try { return JSON.parse(s); } catch { return null; }
}

@Injectable()
export class CustomerStyleStatsService {
  constructor(private readonly dataSource: DataSource, private readonly customers: CustomerService) {}

  async customerStyles(q: QueryCustomerStylesDto, user?: { id: number; role?: string }) {
    // 机密客户：看不见这家客户就当不存在（与客户详情同口径，防探测）
    await this.customers.findOne(q.customer_id, user);
    if (q.start && q.end && q.start > q.end) throw new BadRequestException('开始日期不能晚于结束日期');
    const statuses = String(q.status ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const bad = statuses.filter((s) => !(Object.values(OrderStatus) as string[]).includes(s));
    if (bad.length) throw new BadRequestException(`不认识的订单状态：${bad.join('、')}`);

    const where: string[] = ['o.deleted = 0', '(o.customer_id = ? OR o.buyer_id = ?)'];
    const params: any[] = [q.customer_id, q.customer_id];
    if (q.start) { where.push('o.created_at >= ?'); params.push(`${q.start} 00:00:00`); }
    if (q.end) { where.push('o.created_at < DATE_ADD(?, INTERVAL 1 DAY)'); params.push(q.end); }
    if (statuses.length) { where.push(`o.status IN (${statuses.map(() => '?').join(',')})`); params.push(...statuses); }
    const orders: StyleOrderRow[] = await this.dataSource.query(
      `SELECT o.id, o.order_no, o.style_no, o.style_name, o.qty_total, o.unit_price, o.total_amount, o.currency,
              m.matrix_data
         FROM order_main o
         LEFT JOIN order_size_matrix m ON m.order_id = o.id
        WHERE ${where.join(' AND ')}${companySql('o')}
        ORDER BY o.id`, params);
    return aggregateCustomerStyles(orders ?? []);
  }
}
