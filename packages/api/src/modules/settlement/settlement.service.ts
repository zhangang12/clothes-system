import { Optional } from '@nestjs/common';
import { FileService } from '../../common/services/file.service';
import { createHash } from 'crypto';
import { AllocateReceiptsDto, RefundEntryDto } from './dto/finance-review.dto';
import { orderProgress, refundFigures } from './settlement-progress';
import { companyWhere } from '../../common/company-scope';
import { Injectable, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Like, In, LessThan, FindOptionsWhere, DataSource, EntityManager } from 'typeorm';
import { SettlementStatus, ReconcileType, isManualCostKey, type CostSheetEdits } from '@i9/types';
import { Settlement } from './settlement.entity';
import { readMaterialCosts } from './material-cost-report';
import { SettlementCost } from './settlement-cost.entity';
import { SettlementReceipt } from './settlement-receipt.entity';
import { OrderMain } from '../order/order-main.entity';
import { OrderShipment } from '../order/order-shipment.entity';
import { Contract } from '../contract/contract.entity';
import { Factory } from '../factory/factory.entity';
import { Reconciliation, ReconciliationStatus } from '../reconciliation/reconciliation.entity';
import { ReconciliationExpenseItem } from '../reconciliation/reconciliation-expense-item.entity';
import { NumberingService, NUM_PREFIX } from '../../common/services/numbering.service';
import { SysConfigService } from '../../common/config/sys-config.service';
import { ChangeLogService } from '../../common/changelog/change-log.service';
import { ChangeLog } from '../../common/changelog/change-log.entity';
import { ExportInvoiceService } from '../invoice/export-invoice.service';
import { loadSettlementCosts, costDocumentLinks, loadOrderCosts, parseJson, Estimates, mergeEstimate, publicOrderCosts } from './order-costs';
import { CreateSettlementDto, MaterialEstimateDto, CostSheetDto } from './dto/create-settlement.dto';
import { AddCostDto } from './dto/add-cost.dto';
import { AddReceiptDto } from './dto/add-receipt.dto';
import { UpdateSettlementDto } from './dto/update-settlement.dto';
import { QuerySettlementDto } from './dto/query-settlement.dto';
import { recomputeOrderSettled } from '../order/order-settled';

const r4 = (n: number) => +Number(n).toFixed(4);
const r2 = (n: number) => +Number(n).toFixed(2);

interface CostLike {
  amount: number;
  has_invoice?: number;
  tax_rate?: number; // 各行税率%，缺省取 vat_rate 配置（禁一刀切 1.13）
  included?: number; // 0=未付不计入
}

// 含税→不含税的除数（B136 同类）：税率 ≤ -100 时 1+rate/100 ≤ 0，除出来是 Infinity/负数写 decimal 列直接 500；
// DTO 已把税率限在 0~100，这里再兜历史脏数据——除数不正就按 0 税率（不换算）处理
const taxDenom = (rate: number) => {
  const d = 1 + (Number(rate) || 0) / 100;
  return d > 0 ? d : 1;
};

const extaxOf = (amount: number, hasInvoice: number | undefined, rate: number) =>
  hasInvoice === 0 ? amount : amount / taxDenom(rate);

// 总货款含税/不含税（无票计税：有票按各自税率换不含税，无票按含税全额计入，防毛利虚高）
// 只统计 included≠0 的行（已确认未付行不计入·结算Q8）；另给可退税不含税采购额（仅有票行）
function sumCostRows(rows: CostLike[], defaultRate: number) {
  const inc = rows.filter((c) => c.included !== 0);
  const tax = inc.reduce((s, c) => s + +c.amount, 0);
  const extax = inc.reduce((s, c) => s + extaxOf(+c.amount, c.has_invoice, c.tax_rate != null ? +c.tax_rate : defaultRate), 0);
  const refundableExtax = inc.reduce(
    (s, c) => s + (c.has_invoice === 0 ? 0 : +c.amount / taxDenom(c.tax_rate != null ? +c.tax_rate : defaultRate)), 0);
  return { rows: inc.length, tax: r4(tax), extax: r4(extax), refundableExtax: r4(refundableExtax) };
}

// 期间费用四列（B085：刷新付款汇总时，人工定过的不被归集值覆盖）
const PERIOD_FEE_FIELDS = ['freight_fee', 'express_fee', 'sample_fee', 'other_fee'] as const;

interface GoodsAgg {
  paidTax: number;
  paidExtax: number;
  refundableExtax: number;
  unpaidTax: number; // 已确认未付——不计入总货款，灰显（结算Q8：仅汇总已付款）
  unpaidCount: number;
  autoRows: Partial<SettlementCost>[]; // 对账快照行（含未付行 included=0）
}

const EMPTY_AGG: GoodsAgg = { paidTax: 0, paidExtax: 0, refundableExtax: 0, unpaidTax: 0, unpaidCount: 0, autoRows: [] };

interface DerivedInput {
  goodsAmountTax: number; // 总货款含税
  goodsAmountExtax: number; // 总货款不含税
  shippedQty: number; // 出货件数（来自船务）
  invoiceAmountUsd: number; // 发票金额 USD
  settleAmount: number; // 结算金额 RMB（逐笔收汇×各自汇率求和，或收汇×结算汇率）
  periodFeeTotal: number; // 期间费用合计（运杂+快邮+打样+其它）
  taxRefund: number; // 出口退税
  financeFeeRate: number; // 财务及管理费率%（系统参数，缺省7）
}

// 结算派生量：结算金额→毛利→财务费→净利→成本单价→保本汇率（设计稿逐式）
function calcDerived(i: DerivedInput) {
  const costPerUnitTax = i.shippedQty > 0 ? r4(i.goodsAmountTax / i.shippedQty) : undefined; // 成本单价含税
  const costPerUnitExtax = i.shippedQty > 0 ? r4(i.goodsAmountExtax / i.shippedQty) : undefined; // 成本单价不含税
  const usdUnitPrice = i.shippedQty > 0 ? r4(i.invoiceAmountUsd / i.shippedQty) : undefined; // 美金单价 = 发票金额÷出货件数
  const grossProfit = r4(i.settleAmount - i.goodsAmountExtax); // 毛利 = 结算金额 − 总货款不含税
  const grossMargin = i.settleAmount > 0 ? r2((grossProfit / i.settleAmount) * 100) : undefined;
  const financeFee = r4(i.settleAmount * i.financeFeeRate / 100); // 财务及管理费 = 结算金额×费率
  const netProfitExRefund = r4(grossProfit - i.periodFeeTotal - financeFee); // 净利(不含退税) = 毛利 − 期间费用 − 财务费
  const netProfit = r4(netProfitExRefund + i.taxRefund); // 净利(含退税) = 净利 + 出口退税
  const breakevenRateTax =
    usdUnitPrice && usdUnitPrice > 0 && costPerUnitTax != null ? r4(costPerUnitTax / usdUnitPrice) : undefined; // 保本汇率(含税)
  const breakevenRateExtax =
    usdUnitPrice && usdUnitPrice > 0 && costPerUnitExtax != null ? r4(costPerUnitExtax / usdUnitPrice) : undefined; // 保本汇率(不含税)
  return {
    costPerUnitTax,
    costPerUnitExtax,
    usdUnitPrice,
    grossProfit,
    grossMargin,
    financeFee,
    netProfitExRefund,
    netProfit,
    breakevenRateTax,
    breakevenRateExtax,
  };
}

@Injectable()
export class SettlementService {
  constructor(
    @InjectRepository(Settlement) private readonly repo: Repository<Settlement>,
    @InjectRepository(SettlementCost) private readonly costRepo: Repository<SettlementCost>,
    @InjectRepository(SettlementReceipt) private readonly receiptRepo: Repository<SettlementReceipt>,
    @InjectRepository(OrderMain) private readonly orderRepo: Repository<OrderMain>,
    @InjectRepository(OrderShipment) private readonly shipmentRepo: Repository<OrderShipment>,
    @InjectRepository(Contract) private readonly contractRepo: Repository<Contract>,
    @InjectRepository(Factory) private readonly factoryRepo: Repository<Factory>,
    @InjectRepository(Reconciliation) private readonly reconcileRepo: Repository<Reconciliation>,
    @InjectRepository(ReconciliationExpenseItem) private readonly expenseItemRepo: Repository<ReconciliationExpenseItem>,
    private readonly numbering: NumberingService,
    private readonly config: SysConfigService,
    private readonly changeLog: ChangeLogService,
    private readonly exportInvoice: ExportInvoiceService,
    private readonly dataSource: DataSource,
    @Optional() private readonly files?: FileService,
  ) {}

  // 按【订单】从对账付款聚合总货款——合同(材料/加工/补料)挂订单，收入成本同口径，
  // 杜绝同款多订单每张结算单重复背整款成本（结算Q1）；无合同挂接的历史数据按款号兜底。
  // 仅已付款(PAID)计入总货款；已确认未付单独返回，前端灰显「未付·不计入」（结算Q8）。
  /**
   * 建单前预览「会自动聚合成什么成本」（#91 King：「选了款号，下面不是应该出来对账金额吗？为什么啥都没有」）。
   *
   * 【为什么会有这条反馈】聚合本来就有、而且是对的——只是它发生在**保存那一刻**，
   * 建单弹窗里什么都不显示。而弹窗顶上写着「选择订单后系统自动聚合…可在下方人工覆盖」，
   * 业务照着这句话等结果，等到的是一片空白，只能理解成"坏了"。
   * 这里把同一份聚合结果提前给出来，界面照原样列出来即可，**不改变任何计算口径**。
   */
  async previewCosts(orderId: number) {
    const order = await this.orderRepo.findOne({ where: { ...companyWhere(), id: orderId, deleted: 0 } });
    if (!order) throw new NotFoundException(`订单 #${orderId} 不存在`);
    const vatRate = await this.config.getNumber('vat_rate', 13);
    const agg = await this.aggregateGoods(order, vatRate);
    return {
      style_no: order.style_no ?? null,
      currency: order.currency ?? 'CNY',
      rows: agg.autoRows,
      paid_tax: r4(agg.paidTax),
      unpaid_tax: r4(agg.unpaidTax),
      unpaid_count: agg.unpaidCount,
    };
  }

  // 事务内用 manager（同一条连接），事务外用注入仓储（B084）：refreshCost 持着结算单行锁再用 this.xxxRepo
  // 就是从连接池借第二条连接——池只有 10 个，多人同时刷时持锁者等池、池被等锁者占满，互相等到超时
  private find<T>(manager: EntityManager | undefined, entity: any, repo: Repository<T>, opts: any): Promise<T[]> {
    return manager ? manager.find(entity, opts) : repo.find(opts);
  }

  private async aggregateGoods(order: OrderMain, vatRate: number, manager?: EntityManager): Promise<GoodsAgg> {
    const goodsType = ReconcileType.CONTRACT; // 无合同费用走期间费用，样衣工时(LABOR)排除
    const statuses = In([ReconciliationStatus.CONFIRMED, ReconciliationStatus.PAID]);
    const contracts = await this.find(manager, Contract, this.contractRepo, { where: { ...companyWhere(), order_id: order.id, deleted: 0 } });
    let recons: Reconciliation[] = [];
    if (contracts.length) {
      recons = await this.find(manager, Reconciliation, this.reconcileRepo, {
        where: { ...companyWhere(), contract_id: In(contracts.map((c) => c.id)), type: goodsType, status: statuses as any, deleted: 0 },
      });
    } else if (order.style_no) {
      recons = await this.find(manager, Reconciliation, this.reconcileRepo, {
        where: { ...companyWhere(), style_no: order.style_no, type: goodsType, status: statuses as any, deleted: 0 },
      });
    }
    if (!recons.length) return { ...EMPTY_AGG, autoRows: [] };

    const factoryIds = [...new Set(recons.map((rc) => +rc.factory_id).filter(Boolean))];
    const factories = factoryIds.length
      ? await this.find(manager, Factory, this.factoryRepo, { where: { id: In(factoryIds) } })
      : [];
    const factoryName = new Map(factories.map((f) => [+f.id, f.short_name || f.name]));
    // 实发数(P2#26):对账批次快照合计 → AUTO 行 qty,加权单价=金额/数量
    // B083：此前 .catch(() => []) 把 SQL 报错吞掉，AUTO 行 qty/unit_price 全空、结算单照常生成且无任何提示；
    // 现在让错误照常抛出（500 会进 error_log），宁可建不成也别生成一张算不出单价的单
    const qtyRows: Array<{ rid: string; q: string }> = await (manager ?? this.dataSource).query(
      'SELECT reconcile_id rid, SUM(qty) q FROM reconciliation_shipment WHERE reconcile_id IN (?) GROUP BY reconcile_id',
      [recons.map((rc) => rc.id)],
    );
    const qtyByRec = new Map(qtyRows.map((r) => [+r.rid, +r.q]));

    const agg: GoodsAgg = { ...EMPTY_AGG, autoRows: [] };
    for (const rc of recons) {
      const paid = rc.status === ReconciliationStatus.PAID;
      const rate = rc.tax_rate != null ? +rc.tax_rate : vatRate;
      const amount = +rc.total_amount;
      if (paid) {
        agg.paidTax += amount;
        agg.paidExtax += extaxOf(amount, rc.has_invoice, rate);
        agg.refundableExtax += rc.has_invoice === 0 ? 0 : amount / (1 + rate / 100);
      } else {
        agg.unpaidTax += amount;
        agg.unpaidCount += 1;
      }
      const shippedQty = qtyByRec.get(+rc.id);
      agg.autoRows.push({
        cost_name: `对账 ${rc.reconcile_no}`,
        amount: r4(amount),
        has_invoice: rc.has_invoice ?? 1,
        tax_rate: rate,
        reconcile_no: rc.reconcile_no,
        supplier_name: rc.factory_id ? factoryName.get(+rc.factory_id) ?? null : null,
        pay_status: rc.status,
        qty: shippedQty != null ? r4(shippedQty) : null,
        unit_price: shippedQty ? r4(amount / shippedQty) : null,
        source: 'AUTO',
        included: paid ? 1 : 0,
      } as Partial<SettlementCost>);
    }
    agg.paidTax = r4(agg.paidTax);
    agg.paidExtax = r4(agg.paidExtax);
    agg.refundableExtax = r4(agg.refundableExtax);
    agg.unpaidTax = r4(agg.unpaidTax);
    return agg;
  }

  // 期间费用按款号从无合同费用对账归集（结算串流程 rec：账实一致，从对账付款带入）；
  // 四项分列(P3#39/结算Q5):按费用名关键词归 运杂/快邮/打样/其它 四桶;
  // 同款多订单按出货份额分摊（无出货则均分），防期间费用重复背（结算Q1 同源）。
  private async aggregatePeriodExpense(order: OrderMain, manager?: EntityManager): Promise<{ freight: number; express: number; sample: number; other: number }> {
    const empty = { freight: 0, express: 0, sample: 0, other: 0 };
    const styleNo = order.style_no;
    if (!styleNo) return empty;
    const recons = await this.find(manager, Reconciliation, this.reconcileRepo, {
      where: [
        { ...companyWhere(), style_no: styleNo, type: ReconcileType.NO_CONTRACT, status: ReconciliationStatus.CONFIRMED, deleted: 0 },
        { ...companyWhere(), style_no: styleNo, type: ReconcileType.NO_CONTRACT, status: ReconciliationStatus.PAID, deleted: 0 },
      ],
    });
    const classify = (name: string | undefined | null): keyof typeof empty => {
      const n = String(name ?? '');
      if (/运|货代|物流|拖车|报关/.test(n)) return 'freight';
      if (/快递|快邮|邮寄|邮费/.test(n)) return 'express';
      if (/打样|样品|样衣/.test(n)) return 'sample';
      return 'other';
    };
    const buckets = { ...empty };
    // 费用明细行(带款号)优先按行名分类;仅有整单头的对账按单据描述分类。
    // 明细行须圈定在本批母对账单内(reconcile_id)：母单已按 status(CONFIRMED/PAID)/deleted 过滤，
    // 杜绝软删/作废母单的孤儿行混入，itemSum 与 headerSum 严格同口径。
    const recIds = recons.map((rc) => rc.id);
    const items = recIds.length
      ? await this.find(manager, ReconciliationExpenseItem, this.expenseItemRepo, { where: { style_no: styleNo, reconcile_id: In(recIds) } })
      : [];
    let itemSum = 0;
    for (const it of items) {
      buckets[classify(it.expense_name)] += +it.amount; // 实体字段为 expense_name
      itemSum += +it.amount;
    }
    const headerSum = recons.reduce((s, rc) => s + +rc.total_amount, 0);
    if (headerSum > itemSum + 0.005) {
      // 头合计超出行合计的部分(无行明细的整单)按首单描述关键词归类,兜底其它
      buckets[classify(recons[0]?.description)] += headerSum - itemSum;
    }
    const total = headerSum > itemSum ? headerSum : itemSum;
    if (!total) return empty;

    let share = 1;
    const siblings = await this.find(manager, OrderMain, this.orderRepo, { where: { ...companyWhere(), style_no: styleNo, deleted: 0 } });
    if (siblings.length > 1) {
      const ships = await this.find(manager, OrderShipment, this.shipmentRepo, { where: { order_id: In(siblings.map((o) => o.id)) } });
      const totalQty = ships.reduce((s, x) => s + x.qty, 0);
      const myQty = ships.filter((x) => +x.order_id === +order.id).reduce((s, x) => s + x.qty, 0);
      share = totalQty > 0 ? myQty / totalQty : 1 / siblings.length;
    }
    return {
      freight: r4(buckets.freight * share),
      express: r4(buckets.express * share),
      sample: r4(buckets.sample * share),
      other: r4(buckets.other * share),
    };
  }

  // 用 settlement 现存财务录入 + 货款重算所有派生量并写回实体（不落库）。
  // receipts 给定且非空时：收汇总额=逐笔累计；各笔均带汇率则结算金额=Σ(金额×汇率)、
  // 头上汇率写回加权平均（结算Q2/Q13 多汇率链）；否则结算金额=收汇×结算汇率。
  // 必填闸门（结算稿C/E）：收汇与汇率齐备(结算金额>0)才出毛利/净利，防缺值按0出误导性负毛利。
  private applyDerived(
    settlement: Settlement,
    goodsAmountTax: number,
    goodsAmountExtax: number,
    receipts: SettlementReceipt[] | undefined,
    financeFeeRate: number,
  ) {
    let settleAmount: number | null = null;
    if (receipts && receipts.length) {
      settlement.receipt_usd = r4(receipts.reduce((s, rc) => s + +rc.amount, 0));
      if (receipts.every((rc) => rc.exchange_rate != null && +rc.exchange_rate > 0)) {
        settleAmount = r4(receipts.reduce((s, rc) => s + +rc.amount * +(rc.exchange_rate as any), 0));
        if (+settlement.receipt_usd > 0) settlement.exchange_rate = r4(settleAmount / +settlement.receipt_usd);
      }
    }
    const receiptUsd = +(settlement.receipt_usd ?? 0);
    if (settleAmount == null) settleAmount = r4(receiptUsd * +(settlement.exchange_rate ?? 0));

    const periodFeeTotal =
      +(settlement.freight_fee ?? 0) + +(settlement.express_fee ?? 0) + +(settlement.sample_fee ?? 0) + +(settlement.other_fee ?? 0);
    const d = calcDerived({
      goodsAmountTax,
      goodsAmountExtax,
      shippedQty: settlement.shipped_qty ?? 0,
      invoiceAmountUsd: +(settlement.invoice_amount_usd ?? 0),
      settleAmount,
      periodFeeTotal,
      taxRefund: +(settlement.tax_refund ?? 0),
      financeFeeRate,
    });
    const ready = receiptUsd > 0 && settleAmount > 0;
    settlement.profit_ready = ready ? 1 : 0;
    settlement.goods_amount_tax = goodsAmountTax;
    settlement.goods_amount_extax = goodsAmountExtax;
    settlement.cost_per_unit_tax = d.costPerUnitTax;
    settlement.cost_per_unit_extax = d.costPerUnitExtax;
    settlement.usd_unit_price = d.usdUnitPrice;
    settlement.settle_amount = settleAmount;
    settlement.finance_fee = ready ? d.financeFee : 0;
    settlement.gross_profit = ready ? d.grossProfit : 0;
    settlement.gross_margin = ready ? d.grossMargin : undefined;
    settlement.breakeven_rate_tax = d.breakevenRateTax;
    settlement.breakeven_rate_extax = d.breakevenRateExtax;
    settlement.net_profit = ready ? d.netProfit : 0;
    settlement.net_profit_ex_refund = ready ? d.netProfitExRefund : 0;
    // 兼容旧列语义：revenue=结算金额, total_cost=总货款含税, cost_per_unit=不含税成本单价
    settlement.revenue = settleAmount;
    settlement.total_cost = goodsAmountTax;
    settlement.cost_per_unit = d.costPerUnitExtax;
  }

  async orderCosts(orderId: number, finance: boolean, settlementId?: number, businessSheet = false) {
    return this.dataSource.transaction('REPEATABLE READ', async manager => {
      let estimates: Estimates = {}, label = '订单当前凭证';
      let manualFreight = false;
      let edits = {};
      if (settlementId != null) {
        const settlement = await manager.findOneBy(Settlement, { ...companyWhere(), id: settlementId, deleted: 0 });
        if (!settlement) throw new NotFoundException('当前公司未找到该结算单');
        orderId = settlement.order_id;
        const [stored] = await manager.query('SELECT material_estimates,material_snapshot,cost_sheet_edits FROM settlement WHERE id=?',[settlementId]);
        if (settlement.status === SettlementStatus.CONFIRMED) {
          const snapshot = parseJson(stored.material_snapshot, null);
          if (snapshot) return publicOrderCosts({ ...snapshot, snapshot: '结算确认时的快照' }, finance, finance || businessSheet, snapshot.sheet_edits || {}, await costDocumentLinks(manager, snapshot));
          label = '历史单据 · 按现存凭证核对';
        }
        edits = parseJson(stored.cost_sheet_edits, {});
        estimates = parseJson(stored.material_estimates, {});
        manualFreight = await this.manualFreight(manager,settlementId);
      }
      const report = await loadSettlementCosts(manager, orderId, estimates, settlementId != null);
      let auto_period;
      if (finance && !settlementId) {
        const order = await manager.findOneBy(OrderMain,{...companyWhere(),id:orderId,deleted:0});
        auto_period = await this.aggregatePeriodExpense(order,manager);
      }
      return publicOrderCosts({ ...report, auto_period, manual_freight:manualFreight, snapshot: label, fee_rate: await this.config.getNumber('finance_fee_rate', 7) }, finance, finance || businessSheet, edits, await costDocumentLinks(manager, report));
    });
  }

  private async writeCostSheet(manager: EntityManager, id: number, order: number, input: CostSheetDto, operator: number) {
    const [record] = await manager.query('SELECT cost_sheet_edits FROM settlement WHERE id=?',[id]);
    const prev = parseJson<CostSheetEdits>(record.cost_sheet_edits, {});
    const revision = prev.revision ?? 0;
    if (input.revision !== revision) throw new ConflictException('成本表已由其他人员修改，请刷新后重试');
    const source = await loadSettlementCosts(manager, order);
    const valid = new Set(source.style_sheet.sources.map(row => row.key));
    const keys = input.rows.map(row => row.key);
    if (new Set(keys).size !== keys.length || keys.some(key => !isManualCostKey(key) && !valid.has(key))) {
      throw new BadRequestException('部分成本行已变化，请刷新来源后核对');
    }
    for (const row of input.rows) {
      if (isManualCostKey(row.key)) {
        if (!row.name?.trim() || (row.amount == null && (row.shipped == null || row.price == null)))
          throw new BadRequestException('手填费用须填写名称及金额，或填写实发数和单价');
        row.name = row.name.trim();
      } else if (row.name != null) throw new BadRequestException('来源费用名称取自原单');
    }
    const data = {...input, revision: revision + 1, operator};
    const manualRows = (rows: CostSheetEdits['rows']) => new Map((rows || []).filter(r => isManualCostKey(r.key)).map(r => [r.key, r]));
    const before = manualRows(prev.rows), after = manualRows(input.rows);
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      if (JSON.stringify(before.get(key)) === JSON.stringify(after.get(key))) continue;
      await manager.insert(ChangeLog, { biz_type: 'SETTLEMENT', biz_id: id, field: '手填费用',
        old_value: before.get(key)?.name, new_value: after.get(key)?.name, operator_id: operator });
    }
    await manager.query('UPDATE settlement SET cost_sheet_edits=? WHERE id=?', [JSON.stringify(data), id]);
    return { revision: data.revision };
  }

  async saveCostSheet(id: number, dto: CostSheetDto, operator: number) {
    return this.dataSource.transaction(async manager => {
      const record = await manager.findOne(Settlement, {where:{...companyWhere(), id, deleted:0}, lock:{mode:'pessimistic_write'}});
      if (!record || record.status !== SettlementStatus.DRAFT) throw new BadRequestException('仅可修改当前公司的结算草稿');
      return this.writeCostSheet(manager, id, record.order_id, dto, operator);
    });
  }

  private async manualFreight(manager: EntityManager, id: number) {
    const logs = await manager.find(ChangeLog, {where:{biz_type:'SETTLEMENT',biz_id:id,field:'freight_fee'}});
    return logs.some(l => (l.old_value == null ? null : Number(l.old_value)) !== (l.new_value == null ? null : Number(l.new_value)));
  }

  async saveMaterialEstimate(id: number, input: MaterialEstimateDto, operator: number) {
    await this.dataSource.transaction(async manager => {
      const s = await manager.findOne(Settlement, { where: { ...companyWhere(), id, deleted: 0 }, lock: {mode:'pessimistic_write'} });
      if (!s || s.status !== SettlementStatus.DRAFT) throw new BadRequestException('仅可修改当前公司结算草稿');
      const [stored] = await manager.query('SELECT material_estimates FROM settlement WHERE id=?',[id]);
      const saved = parseJson<Estimates>(stored.material_estimates,{});
      mergeEstimate(await loadOrderCosts(manager,s.order_id), saved, input, operator);
      await manager.query('UPDATE settlement SET material_estimates=? WHERE id=?',[JSON.stringify(saved),id]);
    });
    return this.orderCosts(0,true,id);
  }

  async create(dto: CreateSettlementDto, createdBy: number): Promise<Settlement> {
    const order = await this.orderRepo.findOne({ where: { ...companyWhere(), id: dto.order_id, deleted: 0 } });
    if (!order) throw new NotFoundException(`订单 #${dto.order_id} 不存在`);

    // 结算单编号 JS-款号-序号（结算串流程 rec：按款号，便于按款检索）
    const settlement_no = await this.numbering.nextWithSegment(NUM_PREFIX.SETTLEMENT, order.style_no || 'NA');

    // Q18 分批结算:给出 shipment_ids 时只按圈定批次计件数(每批一张结算单);空=全量累计
    const scopeIds = (dto.shipment_ids ?? []).map(Number).filter(Boolean);
    const shipments = await this.shipmentRepo.find({ where: { order_id: dto.order_id } });
    const scoped = scopeIds.length ? shipments.filter((x) => scopeIds.includes(+x.id)) : shipments;
    if (scopeIds.length && scoped.length !== scopeIds.length) {
      throw new BadRequestException('圈定的出货批中存在不属于该订单的批次');
    }
    const shippedQty = scoped.reduce((sum, s) => sum + s.qty, 0);

    // 缺省税率/退税率/财务费率取自配置（禁一刀切 1.13 / 7%）
    const vatRate = await this.config.getNumber('vat_rate', 13);
    const refundRate = await this.config.getNumber('export_refund_rate', 13);
    const financeFeeRate = await this.config.getNumber('finance_fee_rate', 7);

    // 无手工成本明细/总货款时，自动按订单从对账付款聚合（设计稿 D4/D6：成本明细源自对账付款、只读）
    const auto = !dto.costs?.length && dto.goods_amount_tax == null;
    const agg = auto ? await this.aggregateGoods(order, vatRate) : null;
    // 期间费用未填时，从无合同费用对账按款号归集（账实一致）
    const noPeriodInput = dto.freight_fee == null && dto.express_fee == null && dto.sample_fee == null && dto.other_fee == null;
    const aggPeriod = noPeriodInput ? await this.aggregatePeriodExpense(order) : null;

    return this.dataSource.transaction(async (manager) => {
      const manualCosts = dto.costs ?? [];
      let goodsAmountTax: number;
      let goodsAmountExtax: number;
      let refundableExtax: number;
      if (agg) {
        goodsAmountTax = agg.paidTax;
        goodsAmountExtax = agg.paidExtax;
        refundableExtax = agg.refundableExtax;
      } else if (manualCosts.length) {
        const s = sumCostRows(manualCosts as CostLike[], vatRate);
        goodsAmountTax = s.tax;
        goodsAmountExtax = s.extax;
        refundableExtax = s.refundableExtax;
      } else {
        goodsAmountTax = r4(dto.goods_amount_tax ?? 0);
        goodsAmountExtax = r4(goodsAmountTax / (1 + vatRate / 100));
        refundableExtax = goodsAmountExtax;
      }
      // 退税额自动测算：可退税不含税采购额 × 退税率（未手填时用测算值）
      const taxRefund = dto.tax_refund != null ? +dto.tax_refund : r4(refundableExtax * refundRate / 100);

      const draft = manager.create(Settlement, {
        ...companyWhere(),
        settlement_no,
        order_id: dto.order_id,
        style_no: order.style_no ?? null,
        style_name: (order as any).style_name ?? null,
        order_qty: +(order.qty_total ?? 0),
        customer_name: order.middleman_name ?? null,
        shipped_qty: shippedQty,
        shipment_ids: scopeIds.length ? scopeIds.join(',') : null,
        currency: dto.currency || order.currency || 'CNY',   // #90：允许建单时指定，不传沿用订单币种
        exchange_rate: dto.exchange_rate ?? null,
        status: SettlementStatus.DRAFT,
        invoice_amount_usd: r4(dto.invoice_amount_usd ?? 0),
        receipt_usd: r4(dto.receipt_usd ?? 0),
        // 期间费用四项分列(P3#39):归集值按关键词入各自列,不再整笔落其它
        freight_fee: r4(dto.freight_fee ?? aggPeriod?.freight ?? 0),
        express_fee: r4(dto.express_fee ?? aggPeriod?.express ?? 0),
        sample_fee: r4(dto.sample_fee ?? aggPeriod?.sample ?? 0),
        other_fee: r4(dto.other_fee ?? aggPeriod?.other ?? 0),
        tax_refund: r4(taxRefund),
        refund_status: 'ESTIMATED',
        unpaid_goods_tax: agg?.unpaidTax ?? 0,
        unpaid_count: agg?.unpaidCount ?? 0,
        description: dto.description ?? null,
        created_by: createdBy,
        deleted: 0,
      }) as Settlement;
      this.applyDerived(draft, goodsAmountTax, goodsAmountExtax, undefined, financeFeeRate);

      const settlement = await manager.save(Settlement, draft);

      if (dto.cost_sheet) await this.writeCostSheet(manager, settlement.id, dto.order_id, dto.cost_sheet, createdBy);
      if (dto.material_estimates?.length) {
        const report = await loadOrderCosts(manager, dto.order_id);
        const saved: Estimates = {};
        for (const item of dto.material_estimates) {
          if (saved[String(item.material_id)]) throw new BadRequestException('预计金额中包含重复材料');
          mergeEstimate(report, saved, item, createdBy);
        }
        await manager.query('UPDATE settlement SET material_estimates=? WHERE id=?',[JSON.stringify(saved),settlement.id]);
      }

      const costLines = [
        ...manualCosts.map((c) =>
          manager.create(SettlementCost, {
            settlement_id: settlement.id,
            cost_name: c.cost_name,
            amount: r4(c.amount),
            has_invoice: c.has_invoice ?? 1,
            tax_rate: c.tax_rate ?? vatRate,
            source: 'MANUAL',
            included: 1,
          }),
        ),
        ...(agg?.autoRows ?? []).map((rw) => manager.create(SettlementCost, { ...rw, settlement_id: settlement.id })),
      ];
      if (costLines.length) await manager.save(SettlementCost, costLines);

      // B085：建单时业务/财务手填的期间费用留一条痕（原值空→填的值），「刷新付款汇总」据此认出这是人工定的，不拿归集值覆盖。
      // 与 update() 的留痕同一张表同一口径（P2#21）；留痕失败不阻断建单（ChangeLogService 尽力而为）
      if (!noPeriodInput) {
        await this.changeLog.record('SETTLEMENT', settlement.id, [
          { field: 'freight_fee', new: dto.freight_fee },
          { field: 'express_fee', new: dto.express_fee },
          { field: 'sample_fee', new: dto.sample_fee },
          { field: 'other_fee', new: dto.other_fee },
        ].filter((d) => d.new != null), createdBy);
      }

      await recomputeOrderSettled(manager, [settlement.order_id]); // #76 F：多了一张草稿结算单 → 不再算结清
      return settlement;
    });
  }

  async findAll(query: QuerySettlementDto) {
    const { page = 1, size = 20, keyword, status, order_id } = query;
    const base: FindOptionsWhere<Settlement> = {
      ...companyWhere(),
      deleted: 0,
      ...(status !== undefined && { status: status as SettlementStatus }),
      ...(order_id !== undefined && { order_id }),
      // 高级筛选(P2#26):仅看亏损(净利<0且利润可信)/仅看待重算
      ...((query as any).loss === '1' && { profit_ready: 1, net_profit: LessThan(0) as any }),
      ...((query as any).needs_recalc === '1' && { needs_recalc: 1 }),
    };
    // 支持按结算单号或款号检索（设计稿：列表·搜款号带入）
    const where = keyword
      ? [
          { ...base, settlement_no: Like(`%${keyword}%`) },
          { ...base, style_no: Like(`%${keyword}%`) },
        ]
      : base;

    const [items, total] = await this.repo.findAndCount({
      where,
      skip: (page - 1) * size,
      take: size,
      order: { id: 'DESC' },
    });
    const progress = await orderProgress(this.dataSource, [...new Set(items.map(s => +s.order_id).filter(Boolean))]);
    return { items: items.map(s => ({ ...s, ...refundFigures(s), ...progress.get(+s.order_id) })), total, page, size };
  }

  // 列表徽标(P2#26):待收汇N/亏损预警N/待重算N
  async stats() {
    const [pending, loss, recalc] = await Promise.all([
      this.repo.count({ where: { ...companyWhere(), deleted: 0, status: SettlementStatus.DRAFT } }),
      this.repo.count({ where: { ...companyWhere(), deleted: 0, profit_ready: 1, net_profit: LessThan(0) as any } }),
      this.repo.count({ where: { ...companyWhere(), deleted: 0, needs_recalc: 1 } }),
    ]);
    return { pending, loss, recalc };
  }

  async findOne(id: number, withMaterialCosts = false) {
    const settlement = await this.repo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!settlement) throw new NotFoundException(`结算单 #${id} 不存在`);
    const costs = await this.costRepo.find({ where: { settlement_id: id }, order: { included: 'DESC', id: 'ASC' } });
    const receipts = await this.receiptRepo.find({ where: { settlement_id: id }, order: { receipt_date: 'ASC' } });
    // 上游单据号（关联单据 chip 显示单据号而非裸 ID）：源订单号；订单已删→降级 null（B122 同类：回查要带 deleted:0）
    let order_no: string | null = null;
    if (settlement.order_id) {
      const order = await this.orderRepo.findOne({ where: { ...companyWhere(), id: settlement.order_id, deleted: 0 } });
      order_no = order?.order_no ?? null;
    }
    const material_costs = withMaterialCosts && order_no
      ? await this.dataSource.transaction('REPEATABLE READ', manager => readMaterialCosts(manager, settlement.order_id))
      : undefined;
    const progress = await orderProgress(this.dataSource, settlement.order_id ? [+settlement.order_id] : []);
    const refunds = await this.dataSource.query('SELECT id,mode,amount,received_date,bank_ref,proof_url,complete FROM settlement_refund_entry WHERE settlement_id=? ORDER BY received_date,id',[id]);
    return { ...settlement, ...refundFigures(settlement), ...progress.get(+settlement.order_id), costs, receipts, refunds, order_no, material_costs };
  }

  // 结算单编辑（草稿限定）：财务两步走——建单后回头补收汇/汇率/发票金额/费用（结算稿B/D 断链修复）
  async update(id: number, dto: UpdateSettlementDto, userId?: number): Promise<Settlement> {
    const vatRate = await this.config.getNumber('vat_rate', 13);
    const financeFeeRate = await this.config.getNumber('finance_fee_rate', 7);
    return this.dataSource.transaction(async (manager) => {
      const settlement = await manager.findOne(Settlement, {
        where: { ...companyWhere(), id, deleted: 0 },
        lock: { mode: 'pessimistic_write' },
      });
      if (!settlement) throw new NotFoundException(`结算单 #${id} 不存在`);
      if (settlement.status !== SettlementStatus.DRAFT) {
        throw new BadRequestException('只有草稿状态才可编辑结算单');
      }

      const before = {
        exchange_rate: settlement.exchange_rate, invoice_amount_usd: settlement.invoice_amount_usd,
        receipt_usd: settlement.receipt_usd, freight_fee: settlement.freight_fee, express_fee: settlement.express_fee,
        sample_fee: settlement.sample_fee, other_fee: settlement.other_fee, tax_refund: settlement.tax_refund,
      };
      const receipts = await manager.find(SettlementReceipt, { where: { settlement_id: id } });
      // B115 同类：后端约定 undefined=不改、null=清空。此前一律 != null 才写，前端把运杂费/退税清空
      // （el-input-number 清空发 null）保存后纹丝不动，只能改成 0。金额列 NOT NULL DEFAULT 0，清空即 0；汇率列可空，清空即 null
      if (dto.receipt_usd !== undefined) {
        if (receipts.length) throw new BadRequestException('已有逐笔收汇记录，收汇总额由记录累计，不可手工覆盖');
        settlement.receipt_usd = r4(dto.receipt_usd ?? 0);
      }
      if (dto.exchange_rate !== undefined) settlement.exchange_rate = dto.exchange_rate == null ? (null as any) : r4(dto.exchange_rate);
      if (dto.invoice_amount_usd !== undefined) settlement.invoice_amount_usd = r4(dto.invoice_amount_usd ?? 0);
      if (dto.freight_fee !== undefined) settlement.freight_fee = r4(dto.freight_fee ?? 0);
      if (dto.express_fee !== undefined) settlement.express_fee = r4(dto.express_fee ?? 0);
      if (dto.sample_fee !== undefined) settlement.sample_fee = r4(dto.sample_fee ?? 0);
      if (dto.other_fee !== undefined) settlement.other_fee = r4(dto.other_fee ?? 0);
      if (dto.tax_refund !== undefined && settlement.refund_status === 'ESTIMATED') settlement.tax_refund = r4(dto.tax_refund ?? 0);
      if (dto.description !== undefined) settlement.description = dto.description;

      const rows = await manager.find(SettlementCost, { where: { settlement_id: id } });
      let goodsTax = +(settlement.goods_amount_tax ?? 0);
      let goodsExtax = +(settlement.goods_amount_extax ?? 0);
      if (rows.length) {
        const s = sumCostRows(rows, vatRate);
        if (s.rows) {
          goodsTax = s.tax;
          goodsExtax = s.extax;
        }
      }
      this.applyDerived(settlement, goodsTax, goodsExtax, receipts, financeFeeRate);
      const saved = await manager.save(Settlement, settlement);
      // 改值留痕(P2#21):汇率/发票/收汇/费用/退税 原值→新值。
      // 八列都是数值：库里读出来是 "0.0000"、改完是 0，按字符串比会把「没改」记成「改了」——
      // B085 又拿这张表认「人工定过的期间费用」，结果编辑过一次的结算单期间费用再也不随对账刷新（2026-09-22 复查）
      const numOrNull = (v: unknown) => (v == null || v === '' ? null : +(v as any));
      await this.changeLog.record('SETTLEMENT', id, (Object.keys(before) as Array<keyof typeof before>)
        .map((k) => ({ field: k, old: numOrNull(before[k]), new: numOrNull((saved as any)[k]) })), userId);
      return saved;
    });
  }

  async addCost(id: number, dto: AddCostDto): Promise<Settlement> {
    const vatRate = await this.config.getNumber('vat_rate', 13);
    const financeFeeRate = await this.config.getNumber('finance_fee_rate', 7);
    return this.dataSource.transaction(async (manager) => {
      const settlement = await manager.findOne(Settlement, {
        where: { ...companyWhere(), id, deleted: 0 },
        lock: { mode: 'pessimistic_write' },
      });
      if (!settlement) throw new NotFoundException(`结算单 #${id} 不存在`);
      if (settlement.status !== SettlementStatus.DRAFT) {
        throw new BadRequestException('只有草稿状态才可添加成本明细');
      }

      // B020：总货款一直以「Σ成本行」为准，而建单时直接录总货款（goods_amount_tax，无成本行）的单据没有行可以加——
      // 此前加第一行运费 1000，总货款就从 50 万被换成 1000（删掉这行又归零）。这里在**没有任何成本行且已有总货款**时，
      // 先把建单录入的总货款落成一条手工行（有票、按缺省税率，与建单时的不含税换算同口径），再加新行；
      // 之后 Σ行 = 原总货款 + 新增行，加/删/收汇重算都能对上。界面建单一定带行或走自动聚合，此分支只会在直录总货款的单上触发。
      const existingRows = await manager.find(SettlementCost, { where: { settlement_id: id } });
      const storedGoods = +(settlement.goods_amount_tax ?? 0);
      if (!existingRows.length && storedGoods > 0) {
        await manager.save(
          SettlementCost,
          manager.create(SettlementCost, {
            settlement_id: id,
            cost_name: '总货款（建单录入）',
            amount: r4(storedGoods),
            has_invoice: 1,
            tax_rate: vatRate,
            source: 'MANUAL',
            included: 1,
          }),
        );
      }

      await manager.save(
        SettlementCost,
        manager.create(SettlementCost, {
          settlement_id: id,
          cost_name: dto.cost_name,
          amount: r4(dto.amount),
          has_invoice: dto.has_invoice ?? 1,
          tax_rate: dto.tax_rate ?? vatRate,
          source: 'MANUAL',
          included: 1,
        }),
      );

      const costs = await manager.find(SettlementCost, { where: { settlement_id: id } });
      const s = sumCostRows(costs, vatRate);
      const receipts = await manager.find(SettlementReceipt, { where: { settlement_id: id } });
      this.applyDerived(settlement, s.tax, s.extax, receipts, financeFeeRate);
      return manager.save(Settlement, settlement);
    });
  }

  // 删除成本行（草稿限定；AUTO 行可删，「刷新付款汇总」会按对账现状重建）
  async removeCost(id: number, costId: number): Promise<Settlement> {
    const vatRate = await this.config.getNumber('vat_rate', 13);
    const financeFeeRate = await this.config.getNumber('finance_fee_rate', 7);
    return this.dataSource.transaction(async (manager) => {
      const settlement = await manager.findOne(Settlement, {
        where: { ...companyWhere(), id, deleted: 0 },
        lock: { mode: 'pessimistic_write' },
      });
      if (!settlement) throw new NotFoundException(`结算单 #${id} 不存在`);
      if (settlement.status !== SettlementStatus.DRAFT) {
        throw new BadRequestException('只有草稿状态才可删除成本明细');
      }
      const row = await manager.findOne(SettlementCost, { where: { id: costId, settlement_id: id } });
      if (!row) throw new NotFoundException(`成本行 #${costId} 不存在`);
      await manager.delete(SettlementCost, { id: costId });

      const costs = await manager.find(SettlementCost, { where: { settlement_id: id } });
      const s = sumCostRows(costs, vatRate);
      const receipts = await manager.find(SettlementReceipt, { where: { settlement_id: id } });
      this.applyDerived(settlement, s.tax, s.extax, receipts, financeFeeRate);
      return manager.save(Settlement, settlement);
    });
  }

  async addReceipt(id: number, dto: AddReceiptDto): Promise<Settlement> {
    const vatRate = await this.config.getNumber('vat_rate', 13);
    const financeFeeRate = await this.config.getNumber('finance_fee_rate', 7);
    return this.dataSource.transaction(async (manager) => {
      const settlement = await manager.findOne(Settlement, {
        where: { ...companyWhere(), id, deleted: 0 },
        lock: { mode: 'pessimistic_write' },
      });
      if (!settlement) throw new NotFoundException(`结算单 #${id} 不存在`);
      if (settlement.status !== SettlementStatus.DRAFT) {
        throw new BadRequestException('只有草稿状态才可添加收汇');
      }

      await manager.save(
        SettlementReceipt,
        manager.create(SettlementReceipt, {
          settlement_id: id,
          amount: r4(dto.amount),
          receipt_date: dto.receipt_date as any,
          exchange_rate: dto.exchange_rate ?? null,
          slip_url: dto.slip_url ?? null,
          remark: dto.remark ?? null,
        }),
      );

      // 实际收汇金额(USD) = 逐笔收汇累计；各笔带汇率时结算金额=Σ(金额×汇率)（结算Q2/Q13）
      const receipts = await manager.find(SettlementReceipt, { where: { settlement_id: id } });
      const costs = await manager.find(SettlementCost, { where: { settlement_id: id } });
      const s = sumCostRows(costs, vatRate);
      const goodsTax = s.rows ? s.tax : +(settlement.goods_amount_tax ?? 0);
      const goodsExtax = s.rows ? s.extax : +(settlement.goods_amount_extax ?? 0);
      this.applyDerived(settlement, goodsTax, goodsExtax, receipts, financeFeeRate);
      return manager.save(Settlement, settlement);
    });
  }

  // 删除收汇行（草稿限定，登记错了可改）
  async removeReceipt(id: number, receiptId: number): Promise<Settlement> {
    const vatRate = await this.config.getNumber('vat_rate', 13);
    const financeFeeRate = await this.config.getNumber('finance_fee_rate', 7);
    return this.dataSource.transaction(async (manager) => {
      const settlement = await manager.findOne(Settlement, {
        where: { ...companyWhere(), id, deleted: 0 },
        lock: { mode: 'pessimistic_write' },
      });
      if (!settlement) throw new NotFoundException(`结算单 #${id} 不存在`);
      if (settlement.status !== SettlementStatus.DRAFT) {
        throw new BadRequestException('只有草稿状态才可删除收汇记录');
      }
      const row = await manager.findOne(SettlementReceipt, { where: { id: receiptId, settlement_id: id } });
      if (!row) throw new NotFoundException(`收汇记录 #${receiptId} 不存在`);
      await manager.delete(SettlementReceipt, { id: receiptId });

      const receipts = await manager.find(SettlementReceipt, { where: { settlement_id: id } });
      if (!receipts.length) settlement.receipt_usd = 0;
      const costs = await manager.find(SettlementCost, { where: { settlement_id: id } });
      const s = sumCostRows(costs, vatRate);
      const goodsTax = s.rows ? s.tax : +(settlement.goods_amount_tax ?? 0);
      const goodsExtax = s.rows ? s.extax : +(settlement.goods_amount_extax ?? 0);
      this.applyDerived(settlement, goodsTax, goodsExtax, receipts, financeFeeRate);
      return manager.save(Settlement, settlement);
    });
  }

  // 刷新付款汇总：重取出货件数（随船务更新）+ 按订单重聚合对账付款与期间费用分列，
  // AUTO 快照行整组重建（结算稿D）；期间费用口径同 create（母单 CONFIRMED/PAID 且未删）
  async refreshCost(id: number): Promise<Settlement> {
    const vatRate = await this.config.getNumber('vat_rate', 13);
    const refundRate = await this.config.getNumber('export_refund_rate', 13);
    const financeFeeRate = await this.config.getNumber('finance_fee_rate', 7);
    return this.dataSource.transaction(async (manager) => {
      const settlement = await manager.findOne(Settlement, {
        where: { ...companyWhere(), id, deleted: 0 },
        lock: { mode: 'pessimistic_write' },
      });
      if (!settlement) throw new NotFoundException(`结算单 #${id} 不存在`);
      if (settlement.status !== SettlementStatus.DRAFT) {
        throw new BadRequestException('只有草稿状态才可刷新付款汇总');
      }

      const shipments = await manager.find(OrderShipment, { where: { order_id: settlement.order_id } });
      const scopeIds = (settlement.shipment_ids ?? '').split(',').map(Number).filter(Boolean);
      const scoped = scopeIds.length ? shipments.filter((x) => scopeIds.includes(+x.id)) : shipments;
      settlement.shipped_qty = scoped.reduce((sum, s) => sum + s.qty, 0);

      const order = await manager.findOne(OrderMain, { where: { ...companyWhere(), id: settlement.order_id, deleted: 0 } });
      // B084：聚合查询一律走 manager——这段代码持着结算单的行锁，再用 this.xxxRepo 就是去池里借第二条连接
      const agg = order ? await this.aggregateGoods(order, vatRate, manager) : { ...EMPTY_AGG, autoRows: [] };
      // 期间费用分列同步重聚合（与 create 同口径），否则软删/作废对账单的费用长期滞留(L7-③)
      const aggPeriod = order
        ? await this.aggregatePeriodExpense(order, manager)
        : { freight: 0, express: 0, sample: 0, other: 0 };
      // B085：人工定过的期间费用不被归集值静默覆盖。哪些是人工定的？建单手填与编辑改值都会在 change_log 留痕
      // （字段名就是这四列），有痕的保留、没痕的照旧按对账归集刷新（L7-③ 的清理能力不丢）。
      // 直接按字段查（不用 changeLog.list 的最近 100 条——每次刷新都会追加一条 RECALC，久了会把早年的手填痕挤出窗口）
      const logs = await manager.find(ChangeLog, {
        where: { biz_type: 'SETTLEMENT', biz_id: id, field: In([...PERIOD_FEE_FIELDS]) },
      });
      // 只认数值真的变了的痕（旧版本按字符串留过「0.0000→0」这种假痕，不能算人工改过）
      const sameNum = (x: unknown, y: unknown) => (x == null || x === '' ? null : +(x as any)) === (y == null || y === '' ? null : +(y as any));
      const manualFee = new Set(logs.filter((l) => !sameNum(l.old_value, l.new_value)).map((l) => l.field));
      if (!manualFee.has('freight_fee')) settlement.freight_fee = aggPeriod.freight;
      if (!manualFee.has('express_fee')) settlement.express_fee = aggPeriod.express;
      if (!manualFee.has('sample_fee')) settlement.sample_fee = aggPeriod.sample;
      if (!manualFee.has('other_fee')) settlement.other_fee = aggPeriod.other;

      await manager.delete(SettlementCost, { settlement_id: id, source: 'AUTO' });
      if (agg.autoRows.length) {
        await manager.save(SettlementCost, agg.autoRows.map((rw) => manager.create(SettlementCost, { ...rw, settlement_id: id })));
      }
      const manualRows = await manager.find(SettlementCost, { where: { settlement_id: id, source: 'MANUAL' } });
      const manual = sumCostRows(manualRows, vatRate);
      const goodsTax = r4(agg.paidTax + manual.tax);
      const goodsExtax = r4(agg.paidExtax + manual.extax);
      settlement.unpaid_goods_tax = agg.unpaidTax;
      settlement.unpaid_count = agg.unpaidCount;
      // 退税额仍处预估态时随汇总重测（可退税不含税采购额×退税率）
      if (settlement.refund_status === 'ESTIMATED') {
        settlement.tax_refund = r4((agg.refundableExtax + manual.refundableExtax) * refundRate / 100);
      }

      const receipts = await manager.find(SettlementReceipt, { where: { settlement_id: id } });
      this.applyDerived(settlement, goodsTax, goodsExtax, receipts, financeFeeRate);
      settlement.needs_recalc = 0; // 重算完成,清「待重算」软锁(P2#22)
      const saved = await manager.save(Settlement, settlement);
      await this.changeLog.record('SETTLEMENT', id, [{
        field: 'RECALC',
        new: `货款${saved.goods_amount_tax}/未付${saved.unpaid_goods_tax}(${saved.unpaid_count}笔)/结算${saved.settle_amount}/净利${saved.net_profit}`,
      }]);
      return saved;
    });
  }

  // 红冲重开(P2#22):已确认结算单退回草稿重算;关键数字快照留版本(change_log REOPEN)
  async reopen(id: number, userId?: number): Promise<Settlement> {
    return this.dataSource.transaction(async (manager) => {
      const settlement = await manager.findOne(Settlement, {
        where: { ...companyWhere(), id, deleted: 0 },
        lock: { mode: 'pessimistic_write' },
      });
      if (!settlement) throw new NotFoundException(`结算单 #${id} 不存在`);
      if (settlement.status !== SettlementStatus.CONFIRMED) {
        throw new BadRequestException('只有已确认结算单才可红冲重开');
      }
      await this.changeLog.record('SETTLEMENT', id, [{
        field: 'REOPEN',
        old: `确认于${settlement.confirmed_at?.toISOString?.().slice(0, 19) ?? settlement.confirmed_at}`,
        new: `版本快照:货款${settlement.goods_amount_tax}/结算${settlement.settle_amount}/毛利${settlement.gross_profit}/净利${settlement.net_profit}/退税${settlement.tax_refund}`,
      }], userId);
      settlement.status = SettlementStatus.DRAFT;
      settlement.confirmed_at = null as any;
      settlement.final_profit = null;
      settlement.profit_reviewed_by = null;
      settlement.profit_reviewed_at = null;
      settlement.needs_recalc = 0;
      const saved = await manager.save(Settlement, settlement);
      await recomputeOrderSettled(manager, [settlement.order_id]); // #76 F：红冲重开 → 订单回到未结清
      return saved;
    });
  }

  private async lockSettlement(manager: EntityManager, id: number) {
    const s = await manager.findOne(Settlement, {where: {...companyWhere(), id, deleted: 0}, lock: {mode:'pessimistic_write'}});
    if (!s) throw new NotFoundException('当前公司未找到结算单');
    return s;
  }

  /**
   * 事务内登记一笔退税到账（2026-12-09 出口退税三源核销在自身事务里复用；refundReceived 不再保留第二份实现）。
   * 调用方负责提供已经开启的事务 EntityManager（行锁/幂等/状态更新都在本方法内完成）。
   */
  async recordRefundEntryInTx(manager: EntityManager, id: number, dto: RefundEntryDto, userId: number): Promise<Settlement> {
    const bank = dto.bank_ref?.trim() || null, proof = dto.proof_url || null;
    if (proof && !await this.files?.issueToken(decodeURIComponent(proof.split('?p=')[1]))) throw new BadRequestException('请重新上传可读取的退税到账回单');
    if (!bank && !proof) throw new BadRequestException('请填写银行流水号或上传到账回单');
    const s = await this.lockSettlement(manager,id);
    const entries = await manager.query('SELECT *, DATE_FORMAT(received_date,"%Y-%m-%d") AS day FROM settlement_refund_entry WHERE settlement_id=?',[id]);
    const prior = entries.find(e => e.request_key === dto.request_key);
    if (prior) {
      if (prior.mode === dto.mode && +prior.amount === dto.amount && prior.day === dto.received_date && prior.bank_ref === bank &&
        prior.proof_url === proof && Boolean(prior.complete) === dto.complete) return s;
      throw new ConflictException('此笔登记已保存，请刷新后核对');
    }
    if (entries.some(e => (bank && e.bank_ref === bank) || (proof && e.proof_url === proof))) throw new ConflictException('本单已登记此笔流水或回单');
    if (dto.mode === 'PROOF') {
      const documented = entries.reduce((n,e) => n + +e.amount,0);
      if (s.refund_status !== 'RECEIVED' || r4(documented + dto.amount) > r4(+s.tax_refund)) {
        throw new BadRequestException('补挂凭证仅用于历史已到账、尚缺凭证的金额');
      }
    } else {
      if (['RECEIVED','NOT_APPLICABLE'].includes(s.refund_status)) throw new BadRequestException('本单退税已办结');
      const actual = refundFigures(s).actual_refund;
      if (s.refund_status === 'ESTIMATED') s.refund_estimate = +s.tax_refund;
      s.tax_refund = r4(actual + dto.amount);
      s.refund_status = dto.complete ? 'RECEIVED' : 'PARTIAL';
      if (Number(s.profit_ready)) s.net_profit = r4(+s.net_profit_ex_refund + s.tax_refund);
    }
    await manager.query(`INSERT INTO settlement_refund_entry
      (settlement_id,request_key,mode,amount,received_date,bank_ref,proof_url,complete,created_by) VALUES (?,?,?,?,?,?,?,?,?)`,
      [id,dto.request_key,dto.mode,dto.amount,dto.received_date,bank,proof,dto.complete,userId]);
    return manager.save(Settlement,s);
  }

  /**
   * 事务内撤销一笔退税到账（出口退税三源「安全撤销核销」复用）：
   * 已核定最终净利的结算单拦截（先红冲重开）；按 (settlement_id, request_key) 删除后重算退税与净利。
   */
  async reverseRefundEntryInTx(manager: EntityManager, id: number, requestKey: string, userId: number): Promise<Settlement> {
    const s = await this.lockSettlement(manager, id);
    if (s.profit_reviewed_at) {
      throw new BadRequestException('结算单 ' + s.settlement_no + ' 已核定最终净利，请先红冲重开后再撤销核销');
    }
    await manager.query('DELETE FROM settlement_refund_entry WHERE settlement_id=? AND request_key=?', [id, requestKey]);
    const entries: Array<{ amount: number | string; complete: number | boolean }> = await manager.query(
      'SELECT amount,complete FROM settlement_refund_entry WHERE settlement_id=?', [id]);
    if (entries.length) {
      s.tax_refund = r4(entries.reduce((n,e) => n + +e.amount, 0));
      s.refund_status = entries.some(e => Number(e.complete)) ? 'RECEIVED' : 'PARTIAL';
    } else {
      s.tax_refund = s.refund_estimate != null ? +s.refund_estimate : 0;
      s.refund_status = 'ESTIMATED';
    }
    if (Number(s.profit_ready)) s.net_profit = r4(+s.net_profit_ex_refund + s.tax_refund);
    // B084：本方法在调用方事务（持 FOR UPDATE 行锁）内执行，禁止在此处调用 changeLog.record
    // 另借连接池；撤销审计由调用方在事务提交后统一写入。
    return manager.save(Settlement, s);
  }

  async refundReceived(id: number, dto: RefundEntryDto, userId: number) {
    return this.dataSource.transaction(async manager => this.recordRefundEntryInTx(manager, id, dto, userId));
  }

  async reviewProfit(id: number, noRefund: boolean, userId: number) {
    return this.dataSource.transaction(async manager => {
      const s = await this.lockSettlement(manager,id);
      if (s.status !== SettlementStatus.CONFIRMED || +s.needs_recalc || !+s.profit_ready || +s.unpaid_count) {
        throw new BadRequestException('请先核清待核成本、收汇并确认结算单');
      }
      if (s.profit_reviewed_at) return s;
      const [snapshot] = await manager.query('SELECT material_snapshot FROM settlement WHERE id=?',[id]);
      const costs = parseJson<any>(snapshot?.material_snapshot,null);
      if (!costs || costs.pending?.length || costs.rows?.some(row => row.confirmed == null || row.gross == null || Math.abs(+row.gross - +row.confirmed) > 0.00005) ||
          !(+s.goods_amount_tax > 0 || +s.freight_fee + +s.express_fee + +s.sample_fee + +s.other_fee > 0)) throw new BadRequestException('请核实成本明细，重新确认结算单');
      const rows = await manager.query(`SELECT a.amount, e.id AS invoice_id, rc.amount AS bank_amount, rc.conversion_amount, rc.available_cny
        FROM settlement_receipt a LEFT JOIN invoice_receipt rc ON rc.id=a.source_receipt_id AND a.source='INVOICE'
        LEFT JOIN export_invoice e ON e.id=rc.invoice_id AND e.deleted=0 AND e.company_id <=> ?
          AND EXISTS (SELECT 1 FROM export_invoice_item i WHERE i.invoice_id=e.id AND i.order_id=?)
        WHERE a.settlement_id=?`, [s.company_id,s.order_id,id]);
      if (!rows.length || Math.abs(rows.reduce((n,r) => n + +r.amount,0) - +s.receipt_usd) > 0.00005 ||
        rows.some(r => !r.invoice_id || r.available_cny == null || !(+r.bank_amount>0) || +r.conversion_amount < +r.bank_amount)) {
        throw new BadRequestException('请核对逐笔收汇分摊，补全银行实际结汇和可用人民币');
      }
      const invoiceIds = [...new Set<number>(rows.map(r => Number(r.invoice_id)))];
      const progress = (await orderProgress(manager,[+s.order_id],invoiceIds)).get(+s.order_id);
      if (!['已收齐','已结清'].includes(progress?.collection_status) || progress?.conversion_status !== '已结汇') {
        throw new BadRequestException('请先核清本结算单所分摊出口发票的货款和实际结汇');
      }
      if (noRefund && s.refund_status === 'ESTIMATED' && +s.tax_refund === 0) {
        s.refund_estimate = 0;
        s.refund_status = 'NOT_APPLICABLE';
      }
      if (!['RECEIVED','NOT_APPLICABLE'].includes(s.refund_status)) throw new BadRequestException('请核清退税实到，或确认本单无需退税');
      const [proof] = await manager.query('SELECT COALESCE(SUM(amount),0) AS documented FROM settlement_refund_entry WHERE settlement_id=?',[id]);
      if (+proof.documented !== refundFigures(s).actual_refund) throw new BadRequestException('请补挂历史退税到账凭证');
      const available = rows.reduce((n,r) => n + +r.available_cny * +r.amount / +r.bank_amount,0);
      const fees = +s.freight_fee + +s.express_fee + +s.sample_fee + +s.other_fee;
      const feeRate = costs.fee_rate ?? await this.config.getNumber('finance_fee_rate',7);
      s.final_profit = r4(available - +s.goods_amount_extax - fees - r4(available * feeRate / 100) + refundFigures(s).actual_refund);
      s.profit_reviewed_at = new Date();
      s.profit_reviewed_by = userId;
      return manager.save(Settlement,s);
    });
  }

  private async allocationPreview(manager: EntityManager, s: Settlement) {
    const available = (await this.exportInvoice.allocatedReceiptsForOrder(s.order_id,manager)).filter(row => row.currency === s.currency);
    const used = await manager.query(`SELECT a.settlement_id,a.invoice_no,a.source_receipt_id,a.amount,b.settlement_no
      FROM settlement_receipt a JOIN settlement b ON b.id=a.settlement_id
      WHERE b.order_id=? AND b.deleted=0 AND b.company_id <=> ? AND a.source='INVOICE' ORDER BY a.id`,[s.order_id,s.company_id]);
    const sum = (rows: any[]) => r4(rows.reduce((n,r) => n + +r.amount,0));
    const ownLegacy = used.filter(r => +r.settlement_id === +s.id && !r.source_receipt_id);
    const rows = available.map(a => {
      const booked = used.filter(r => +r.source_receipt_id === a.source_receipt_id);
      const other = sum(booked.filter(r => +r.settlement_id !== +s.id));
      const current = sum(booked.filter(r => +r.settlement_id === +s.id));
      const legacy = used.find(r => +r.settlement_id !== +s.id && !r.source_receipt_id && (!r.invoice_no || r.invoice_no === a.invoice_no));
      return {...a, other, current, available: legacy ? 0 : Math.max(0,r4(a.amount - other)), legacy: legacy?.settlement_no ?? null};
    });
    const revision = createHash('sha256').update(JSON.stringify([used,rows])).digest('hex');
    return {rows, revision, historical: ownLegacy.length};
  }

  async receiptAllocation(id: number) {
    return this.dataSource.transaction(async manager => {
      const s = await manager.findOne(Settlement,{where:{...companyWhere(),id,deleted:0}});
      if (!s) throw new NotFoundException('当前公司未找到结算单');
      return this.allocationPreview(manager,s);
    });
  }

  // 从出口发票同步收汇(Q12/Q3 推荐项):按本订单在各发票款项行的金额占比,把逐笔收汇分摊成
  // 本结算单的收汇记录(source=INVOICE,带票号/汇率/水单);重拉时 INVOICE 行整组重建,手录行保留
  async pullInvoiceReceipts(id: number, userId?: number, dto: AllocateReceiptsDto = {}): Promise<Settlement> {
    const vatRate = await this.config.getNumber('vat_rate', 13);
    const financeFeeRate = await this.config.getNumber('finance_fee_rate', 7);
    return this.dataSource.transaction(async (manager) => {
      const settlement = await manager.findOne(Settlement, {
        where: { ...companyWhere(), id, deleted: 0 },
        lock: { mode: 'pessimistic_write' },
      });
      if (!settlement) throw new NotFoundException(`结算单 #${id} 不存在`);
      if (settlement.status !== SettlementStatus.DRAFT) {
        throw new BadRequestException('只有草稿状态才可同步发票收汇');
      }
      await manager.query('SELECT id FROM order_main WHERE id=? AND company_id <=> ? FOR UPDATE',[settlement.order_id,settlement.company_id]);
      const preview = await this.allocationPreview(manager,settlement);
      if ((dto.lines && dto.revision !== preview.revision) || (!dto.lines && (settlement.shipment_ids || preview.historical))) {
        throw new ConflictException('请重新打开收汇分摊，核对每批金额后保存');
      }
      const selections = new Map((dto.lines || []).map(r => [r.source_receipt_id,r.amount]));
      if (dto.lines && (selections.size !== dto.lines.length || [...selections.keys()].some(key => !preview.rows.some(r => r.source_receipt_id === key)))) {
        throw new BadRequestException('所选水单无效或重复');
      }
      const allocated = preview.rows.map(r => {
        const amount = dto.lines ? selections.get(r.source_receipt_id) ?? 0 : r.available;
        if (amount > r.available) throw new BadRequestException('本批金额超过该笔收汇可用份额，请刷新核对');
        return {...r,amount};
      }).filter(r => r.amount > 0);
      await manager.delete(SettlementReceipt, { settlement_id: id, source: 'INVOICE' });
      if (allocated.length) {
        await manager.save(SettlementReceipt, allocated.map((a) => manager.create(SettlementReceipt, {
          settlement_id: id,
          amount: a.amount,
          exchange_rate: a.exchange_rate,
          receipt_date: a.receipt_date as any,
          slip_url: a.slip_url,
          source: 'INVOICE',
          source_receipt_id: a.source_receipt_id,
          invoice_no: a.invoice_no,
          remark: `出口合同号 ${a.invoice_no} 按款项占比分摊`,
        } as any)));
      }
      const receipts = await manager.find(SettlementReceipt, { where: { settlement_id: id } });
      if (!receipts.length && (preview.historical || preview.rows.some(r => r.current > 0))) settlement.receipt_usd = 0;
      const costs = await manager.find(SettlementCost, { where: { settlement_id: id } });
      const sums = sumCostRows(costs, vatRate);
      const goodsTax = sums.rows ? sums.tax : +(settlement.goods_amount_tax ?? 0);
      const goodsExtax = sums.rows ? sums.extax : +(settlement.goods_amount_extax ?? 0);
      this.applyDerived(settlement, goodsTax, goodsExtax, receipts, financeFeeRate);
      const saved = await manager.save(Settlement, settlement);
      await this.changeLog.record('SETTLEMENT', id, [{
        field: 'PULL_INVOICE',
        new: `同步 ${allocated.length} 笔发票分摊收汇,合计$${saved.receipt_usd}`,
      }], userId);
      return saved;
    });
  }

  // 款号/订单累计汇总视图(Q18 推荐项):分批结算后看全款累计
  async aggregate(styleNo?: string, orderId?: number) {
    if (!styleNo && !orderId) throw new BadRequestException('请给出 style_no 或 order_id');
    const where: FindOptionsWhere<Settlement> = {
      ...companyWhere(),
      deleted: 0,
      ...(styleNo ? { style_no: styleNo } : {}),
      ...(orderId ? { order_id: orderId } : {}),
    };
    const rows = await this.repo.find({ where, order: { id: 'ASC' } });
    const sum = (f: (r: Settlement) => number) => r4(rows.reduce((s, r) => s + f(r), 0));
    const ready = rows.filter((r) => +r.profit_ready === 1);
    const reviewed = rows.filter(r => r.profit_reviewed_at && !Number(r.needs_recalc) && r.final_profit != null);
    return {
      count: rows.length,
      shipped_qty: rows.reduce((s, r) => s + +(r.shipped_qty ?? 0), 0),
      goods_amount_tax: sum((r) => +(r.goods_amount_tax ?? 0)),
      goods_amount_extax: sum((r) => +(r.goods_amount_extax ?? 0)),
      receipt_usd: sum((r) => +(r.receipt_usd ?? 0)),
      settle_amount: sum((r) => +(r.settle_amount ?? 0)),
      gross_profit: r4(ready.reduce((s, r) => s + +(r.gross_profit ?? 0), 0)),
      net_profit: r4(ready.reduce((s, r) => s + +(r.net_profit ?? 0), 0)),
      pending_profit_count: rows.length - ready.length, // 未齐备(不计利润)的单数
      reviewed_count: reviewed.length,
      final_profit: reviewed.length ? r4(reviewed.reduce((n,r) => n + +r.final_profit,0)) : null,
      items: rows.map(s => ({...s,...refundFigures(s)})),
    };
  }

  async confirm(id: number): Promise<Settlement> {
    return this.dataSource.transaction(async (manager) => {
      const settlement = await manager.findOne(Settlement, {
        where: { ...companyWhere(), id, deleted: 0 },
        lock: { mode: 'pessimistic_write' },
      });
      if (!settlement) throw new NotFoundException(`结算单 #${id} 不存在`);
      if (settlement.status !== SettlementStatus.DRAFT) {
        throw new BadRequestException('只有草稿状态才可确认');
      }
      // 必填闸门（结算稿C/E）：收汇与汇率齐备、毛利/净利已生成才可确认
      if (!settlement.profit_ready) {
        throw new BadRequestException('收汇金额与结算汇率齐备后才可确认（毛利/净利尚未生成，请先编辑补齐）');
      }
      const [stored] = await manager.query('SELECT material_estimates,cost_sheet_edits FROM settlement WHERE id=?',[id]);
      const report = await loadSettlementCosts(manager, settlement.order_id, parseJson<Estimates>(stored.material_estimates,{}), true);
      const snapshot = { ...report, sheet_edits: parseJson(stored.cost_sheet_edits, {}), manual_freight: await this.manualFreight(manager,id), fee_rate: await this.config.getNumber('finance_fee_rate',7) };
      await manager.query('UPDATE settlement SET material_snapshot=? WHERE id=?',[JSON.stringify(snapshot),id]);
      settlement.status = SettlementStatus.CONFIRMED;
      settlement.confirmed_at = new Date();
      const saved = await manager.save(Settlement, settlement);
      await recomputeOrderSettled(manager, [settlement.order_id]); // #76 F：结算确认 + 收汇收齐 → 订单已结清
      return saved;
    });
  }

  async remove(id: number): Promise<void> {
    await this.dataSource.transaction(async manager => {
      const s = await this.lockSettlement(manager,id);
      if (s.status !== SettlementStatus.DRAFT) throw new BadRequestException('只有草稿状态的结算单可以删除');
      if (['PARTIAL','RECEIVED'].includes(s.refund_status)) throw new BadRequestException('本单已登记退税到账，请保留结算单及凭证');
      s.deleted = 1;
      await manager.save(Settlement,s);
      await recomputeOrderSettled(manager,[s.order_id]);
    });
  }
}
