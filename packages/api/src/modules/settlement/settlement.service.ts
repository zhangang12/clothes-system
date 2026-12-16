import { applyDerived } from './settlement-amounts';
import { syncDomestic, validateDomestic, checkDomesticRefund, readLocal, type DomesticSource } from './domestic-settlement';
import {checkRia,checkSettlementEvidence} from './settlement-checks';
import { checkInvoiceCurrency, invoiceCurrency, orderInvoiceCurrency } from './settlement-currency';
import { Optional } from '@nestjs/common';
import { FileService } from '../../common/services/file.service';
import { createHash } from 'crypto';
import { AllocateReceiptsDto, RefundEntryDto } from './dto/finance-review.dto';
import { orderProgress, refundFigures } from './settlement-progress';
import { companyWhere, currentCompanyId, withCompany } from '../../common/company-scope';
import { checkInvoiceOwnership, guardLinkedCosts, linkedOrder, linkedOrders } from './linked-order';
import type { LinkedOrderQueryDto } from './dto/cross-company.dto';
import { Injectable, NotFoundException, BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Like, In, LessThan, FindOptionsWhere, DataSource, EntityManager } from 'typeorm';
import { UserRole, SettlementStatus, ReconcileType, isManualCostKey, type CostSheetEdits } from '@i9/types';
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
import { canAccessCrossCompany, loadCrossCompanySnapshot, snapshotAgg, toSettlementCostRow } from './cross-company';
import { checkPair, checkRefundAccess, visibleSettlements } from './settlement-access';
import { SyncCrossCompanyDto } from './dto/cross-company.dto';

const r4 = (n: number) => +Number(n).toFixed(4);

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

  /**
   * 跨公司合并结算权限闸门：须同时通过角色、账号授权及双主体有效性检查；
   * 出口主体必须等于当前请求公司（保持全局 companyWhere 隔离，只对成本主体做定向取数）。
   */
  private async assertCrossCompanyAccess(
    role: string | undefined | null,
    costCompanyId: number,
    expectedExportCompanyId?: number | null,
    manager?: EntityManager,
  ) {
    const exportCompanyId = currentCompanyId();
    if (!exportCompanyId) throw new BadRequestException('请选择公司主体。');
    if (expectedExportCompanyId != null && Number(expectedExportCompanyId) !== Number(exportCompanyId)) {
      throw new ForbiddenException('当前公司主体与结算单归属不一致，无法进行跨公司结算。');
    }
    if (!canAccessCrossCompany(role)) {
      throw new ForbiddenException('跨公司合并结算仅限管理员、财务或主管操作。');
    }
    const costId = Number(costCompanyId);
    if (!Number.isSafeInteger(costId) || costId <= 0) throw new BadRequestException('请选择成本主体。');
    if (costId === exportCompanyId) throw new BadRequestException('成本主体不能与出口主体相同。');
    checkPair(exportCompanyId, costId);
    const db = manager ?? this.dataSource;
    const profiles = await db.query(
      'SELECT id FROM company_profile WHERE id IN (?,?) AND deleted=0', [exportCompanyId, costId]);
    if (profiles.length !== 2) {
      throw new ForbiddenException('当前账号不具备所选双主体的取数权限，请核对出口主体与成本主体。');
    }
    return { exportCompanyId, costCompanyId: costId };
  }

  private async loadCrossSnapshot(
    order: any,
    costCompanyId: number,
    options: { styleNo?: string; internalFactoryIds?: number[]; contractIds?: number[]; settlementId?: number } = {},
    manager?: EntityManager,
  ) {
    const vatRate = await this.config.getNumber('vat_rate', 13);
    return loadCrossCompanySnapshot(manager ?? this.dataSource.manager, {
      order: {
        id: Number(order.id),
        order_no: order.order_no ?? null,
        style_no: order.style_no ?? null,
        currency: order.currency ?? null,
        company_id: order.company_id ?? null,
      },
      exportCompanyId: currentCompanyId()!,
      costCompanyId: Number(costCompanyId),
      styleNo: options.styleNo,
      contractIds: options.contractIds,
      internalFactoryIds: options.internalFactoryIds,
      settlementId: options.settlementId,
      vatRate,
    });
  }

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
    const source = await orderInvoiceCurrency(this.dataSource, orderId);
    return {
      style_no: order.style_no ?? null,
      ...source,
      currency: source.invoice_currency ?? order.currency ?? 'CNY',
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
      if (record?.settlement_scope === 'CROSS_COMPANY') checkPair(Number(record.company_id), Number(record.cost_company_id));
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

  // 只从本公司、同币种、同订单读取。分批结算不能将整单发票重复带入。
  private async wholeOrderInvoice(manager: EntityManager, s: Settlement) {
    if (!s.company_id || s.shipment_ids || s.settlement_scope === 'CROSS_COMPANY') return null;
    const [other] = await manager.query(
      'SELECT id FROM settlement WHERE company_id=? AND order_id=? AND deleted=0 AND id<>? LIMIT 1',
      [s.company_id,s.order_id,s.id || 0]);
    if (other) return null;
    const [row] = await manager.query(
      `SELECT SUM(i.amount) AS total FROM export_invoice_item i JOIN export_invoice e ON e.id=i.invoice_id
       JOIN order_main o ON o.id=i.order_id AND o.company_id=e.company_id AND o.deleted=0
       WHERE e.company_id=? AND i.order_id=? AND e.currency=? AND e.deleted=0`,
      [s.company_id,s.order_id,s.currency]);
    return Number(row?.total) > 0 ? r4(+row.total) : null;
  }

  linkedOrders(query: LinkedOrderQueryDto) {
    return linkedOrders(this.dataSource.manager, query);
  }

  // 本司订单沿用原路径。跨公司合并仅可引用出口发票上明确关联的滔远原单。
  private async sourceOrder(id: number, costId?: number | null, manager?: EntityManager) {
    const options = { where: { ...companyWhere(), id, deleted: 0 } };
    const order = manager ? await manager.findOne(OrderMain, options) : await this.orderRepo.findOne(options);
    if (order || !costId) return order;
    return linkedOrder(manager ?? this.dataSource.manager, id, costId);
  }

  private async isLinked(manager: EntityManager, s: Settlement) {
    if (s.settlement_scope !== 'CROSS_COMPANY') return false;
    const order = await this.sourceOrder(s.order_id, Number(s.cost_company_id), manager);
    if (!order) throw new BadRequestException('无法核实出口发票与原订单的关联，请先核对发票。');
    return Number(order.company_id) === Number(s.cost_company_id);
  }

  async create(dto: CreateSettlementDto, createdBy: number, role?: string): Promise<Settlement> {
    const scope: 'SINGLE' | 'CROSS_COMPANY' = dto.settlement_scope === 'CROSS_COMPANY' ? 'CROSS_COMPANY' : 'SINGLE';
    const costCompanyId = scope === 'CROSS_COMPANY'
      ? (await this.assertCrossCompanyAccess(role, Number(dto.cost_company_id))).costCompanyId : null;
    const order = await this.sourceOrder(dto.order_id, costCompanyId);
    if (!order) throw new NotFoundException(`订单 #${dto.order_id} 不存在`);
    const linked = !!costCompanyId && Number(order.company_id) === costCompanyId;
    if (linked && (dto.shipment_ids?.length || dto.costs?.length || dto.goods_amount_tax != null ||
      dto.material_estimates?.length || dto.cost_sheet || dto.invoice_amount_usd != null || dto.receipt_usd != null ||
      dto.exchange_rate != null)) {
      throw new BadRequestException('滔远原订单按整单同步出货、成本和达泰收汇，请在来源单据中核对。');
    }
    let crossSnapshot: Awaited<ReturnType<SettlementService['loadCrossSnapshot']>> | null = null;
    if (costCompanyId) {
      crossSnapshot = await this.loadCrossSnapshot(order, costCompanyId, {
        styleNo: dto.cross_style_no, contractIds: dto.manual_contract_ids, internalFactoryIds: dto.internal_factory_ids,
      });
      checkInvoiceCurrency(crossSnapshot);
    }

    await checkRia(this.dataSource,dto.order_id,scope,costCompanyId);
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
    const agg = auto
      ? (crossSnapshot ? snapshotAgg(crossSnapshot) : await this.aggregateGoods(order, vatRate))
      : null;
    // 期间费用未填时，从无合同费用对账按款号归集（账实一致）
    const noPeriodInput = dto.freight_fee == null && dto.express_fee == null && dto.sample_fee == null && dto.other_fee == null;
    const aggPeriod = noPeriodInput
      ? (crossSnapshot ? crossSnapshot.totals.period_fees : await this.aggregatePeriodExpense(order))
      : null;

    const pendingLogs: Array<{ field: string; new: any }> = [];
    const settlement = await this.dataSource.transaction(async (manager) => {
      let source = invoiceCurrency([]);
      if(currentCompanyId()) {
        const locked = await manager.query('SELECT id FROM order_main WHERE id=? AND company_id=? AND deleted=0 FOR UPDATE',
          [dto.order_id,linked ? costCompanyId : currentCompanyId()]);
        if (!locked.length) throw new BadRequestException('订单已变更，请刷新');
        source = invoiceCurrency(await checkInvoiceOwnership(manager, dto.order_id, linked));
        if (linked) await guardLinkedCosts(manager, costCompanyId!, crossSnapshot!.cost_rows);
      }
      if (dto.sync_invoice) {
        if (!canAccessCrossCompany(role)) throw new ForbiddenException('仅财务、主管和管理员可同步出口收汇');
        if (crossSnapshot || scopeIds.length || dto.receipt_usd != null || dto.exchange_rate != null || dto.invoice_amount_usd != null)
          throw new BadRequestException('分批、跨公司或手工录入时请单独核对收汇');
      }
      // 同一张订单可先有人民币内销 PO，再追加美元自营 PO。整单自动取数以出口票币种为准。
      // 手录的金额不自动换币。分批手工结算仍由经办人指定币种。
      const autoRevenue = !!crossSnapshot || dto.sync_invoice;
      const manualIncome = dto.invoice_amount_usd != null || dto.receipt_usd != null || dto.exchange_rate != null;
      const selectedCurrency = dto.currency?.trim().toUpperCase();
      if (autoRevenue) {
        checkInvoiceCurrency(source, crossSnapshot?.invoice_currency);
        if (selectedCurrency && (manualIncome || selectedCurrency !== order.currency))
          checkInvoiceCurrency(crossSnapshot ?? source, selectedCurrency);
      }
      const billedCurrency = source.invoice_currency || crossSnapshot?.invoice_currency;
      const currency = (autoRevenue && billedCurrency) || selectedCurrency || billedCurrency || order.currency || 'CNY';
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
      // 退税额：跨公司合并按出口主体退税核销记录（实到优先，其次专票应退合计），其余仍按测算值
      const taxRefund = dto.tax_refund != null
        ? +dto.tax_refund
        : scope === 'CROSS_COMPANY' && crossSnapshot
          ? (crossSnapshot.refunds.total > 0
            ? r4(crossSnapshot.refunds.total)
            : crossSnapshot.refunds.estimated_total > 0
              ? r4(crossSnapshot.refunds.estimated_total)
              : r4(refundableExtax * refundRate / 100))
          : r4(refundableExtax * refundRate / 100);
      const invoiceAmountUsd = scope === 'CROSS_COMPANY' && crossSnapshot && dto.invoice_amount_usd == null
        ? r4(crossSnapshot.revenue.invoice_order_amount_usd)
        : r4(dto.invoice_amount_usd ?? 0);
      const receiptUsd = scope === 'CROSS_COMPANY' && crossSnapshot && dto.receipt_usd == null
        ? r4(crossSnapshot.revenue.receipt_order_amount_usd)
        : r4(dto.receipt_usd ?? 0);
      const exchangeRate = dto.exchange_rate != null
        ? dto.exchange_rate
        : scope === 'CROSS_COMPANY' && crossSnapshot && crossSnapshot.revenue.weighted_receipt_rate != null
          ? crossSnapshot.revenue.weighted_receipt_rate
          : null;

      const draft = manager.create(Settlement, {
        ...companyWhere(),
        settlement_scope: scope,
        cross_options: crossSnapshot ? {
          styleNo: dto.cross_style_no ?? order.style_no ?? '',
          contractIds: dto.manual_contract_ids ?? [],
          internalFactoryIds: crossSnapshot.internal_candidates.filter(item => item.confirmed).map(item => item.id),
          conversion: dto.exchange_rate == null && dto.receipt_usd == null && crossSnapshot.revenue.receipt_order_amount_cny != null
            ? { usd: receiptUsd, rate: Number(exchangeRate), cny: crossSnapshot.revenue.receipt_order_amount_cny } : undefined,
        } : null,
        cost_company_id: costCompanyId,
        settlement_no,
        order_id: dto.order_id,
        style_no: order.style_no ?? null,
        style_name: (order as any).style_name ?? null,
        order_qty: +(order.qty_total ?? 0),
        customer_name: order.middleman_name ?? null,
        shipped_qty: shippedQty,
        shipment_ids: scopeIds.length ? scopeIds.join(',') : null,
        currency,
        exchange_rate: exchangeRate,
        status: SettlementStatus.DRAFT,
        invoice_amount_usd: invoiceAmountUsd,
        receipt_usd: receiptUsd,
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
      const synced: SettlementReceipt[] = [];
      if (linked) synced.push(...this.invoiceShares(manager, crossSnapshot!));
      if (dto.sync_invoice) {
        const total = await this.wholeOrderInvoice(manager,draft);
        if (total != null) {
          draft.invoice_amount_usd = total;
          const sources = await this.exportInvoice.allocatedReceiptsForOrder(dto.order_id,manager);
          for (const r of sources) {
            if (r.currency !== draft.currency || !(r.amount > 0)) continue;
            synced.push(manager.create(SettlementReceipt, {
              amount:r.amount, exchange_rate:r.exchange_rate, receipt_date:r.receipt_date,
              slip_url:r.slip_url, source:'INVOICE', source_receipt_id:r.source_receipt_id,
              invoice_no:r.invoice_no, remark:'按订单份额同步发票收汇',
            }));
          }
          pendingLogs.push({field:'PULL_INVOICE',new:'带入发票金额 ' + total + '，收汇 ' + synced.length + ' 笔'});
        }
      }
      const local = await syncDomestic(manager,draft);
      if(local && ((!local.mixed && dto.receipt_usd) || dto.tax_refund))
        throw new BadRequestException('人民币收入按内销实收自动带入。自营出口的退税请按出口合同另行登记。');
      applyDerived(draft, goodsAmountTax, goodsAmountExtax, synced, financeFeeRate);

      const saved = await manager.save(Settlement, draft);

      if (synced.length) {
        for (const row of synced) row.settlement_id = saved.id;
        await manager.save(SettlementReceipt, synced);
      }
      if (dto.cost_sheet) await this.writeCostSheet(manager, saved.id, dto.order_id, dto.cost_sheet, createdBy);
      if (dto.material_estimates?.length) {
        const report = await loadOrderCosts(manager, dto.order_id);
        const estimates: Estimates = {};
        for (const item of dto.material_estimates) {
          if (estimates[String(item.material_id)]) throw new BadRequestException('预计金额中包含重复材料');
          mergeEstimate(report, estimates, item, createdBy);
        }
        await manager.query('UPDATE settlement SET material_estimates=? WHERE id=?',[JSON.stringify(estimates),saved.id]);
      }

      const costLines = [
        ...manualCosts.map((c) =>
          manager.create(SettlementCost, {
            settlement_id: saved.id,
            cost_name: c.cost_name,
            amount: r4(c.amount),
            has_invoice: c.has_invoice ?? 1,
            tax_rate: c.tax_rate ?? vatRate,
            source: 'MANUAL',
            included: 1,
          }),
        ),
        ...(agg?.autoRows ?? []).map((rw) => manager.create(SettlementCost, { ...toSettlementCostRow(rw as any), settlement_id: saved.id })),
      ];
      if (costLines.length) await manager.save(SettlementCost, costLines);

      // B085：建单时业务/财务手填的期间费用留一条痕（原值空→填的值），「刷新付款汇总」据此认出这是人工定的，不拿归集值覆盖。
      // B084：changeLog.record 不在事务内调用（自带连接池连接），事务提交后再写。
      if (!noPeriodInput) {
        pendingLogs.push(
          { field: 'freight_fee', new: dto.freight_fee },
          { field: 'express_fee', new: dto.express_fee },
          { field: 'sample_fee', new: dto.sample_fee },
          { field: 'other_fee', new: dto.other_fee },
        );
      }

      await recomputeOrderSettled(manager, [saved.order_id]); // #76 F：多了一张草稿结算单 → 不再算结清
      return saved;
    });
    const logs = pendingLogs.filter((d) => d.new != null);
    if (logs.length) await this.changeLog.record('SETTLEMENT', settlement.id, logs, createdBy);
    return settlement;
  }

  async findAll(query: QuerySettlementDto) {
    const { page = 1, size = 20, keyword, status, order_id } = query;
    const base: FindOptionsWhere<Settlement> = {
      ...companyWhere(), ...visibleSettlements(),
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
      this.repo.count({ where: { ...companyWhere(), ...visibleSettlements(), deleted: 0, status: SettlementStatus.DRAFT } }),
      this.repo.count({ where: { ...companyWhere(), ...visibleSettlements(), deleted: 0, profit_ready: 1, net_profit: LessThan(0) as any } }),
      this.repo.count({ where: { ...companyWhere(), ...visibleSettlements(), deleted: 0, needs_recalc: 1 } }),
    ]);
    return { pending, loss, recalc };
  }

  async findOne(id: number, withMaterialCosts = false, role?: string) {
    const settlement = await this.repo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!settlement) throw new NotFoundException(`结算单 #${id} 不存在`);
    const isCross = settlement.settlement_scope === 'CROSS_COMPANY';
    if (isCross) {
      await this.assertCrossCompanyAccess(role, Number(settlement.cost_company_id), settlement.company_id);
    }
    const storedCosts = await this.costRepo.find({ where: { settlement_id: id }, order: { included: 'DESC', id: 'ASC' } });
    const receipts = await this.receiptRepo.find({ where: { settlement_id: id }, order: { receipt_date: 'ASC' } });
    // 上游单据号（关联单据 chip 显示单据号而非裸 ID）：源订单号；订单已删→降级 null（B122 同类：回查要带 deleted:0）
    let order_no: string | null = null;
    let order: OrderMain | null = null;
    if (settlement.order_id) {
      order = await this.sourceOrder(settlement.order_id, isCross ? Number(settlement.cost_company_id) : null);
      order_no = order?.order_no ?? null;
    }
    const linked = isCross && !!order && Number(order.company_id) === Number(settlement.cost_company_id);
    const material_costs = withMaterialCosts && order_no && !linked
      ? await this.dataSource.transaction('REPEATABLE READ', manager => readMaterialCosts(manager, settlement.order_id))
      : undefined;
    const progress = await orderProgress(this.dataSource, settlement.order_id ? [+settlement.order_id] : []);
    const refunds = await this.dataSource.query(`SELECT id,mode,amount,DATE_FORMAT(received_date,'%Y-%m-%d') received_date,
      bank_ref,proof_url,complete FROM settlement_refund_entry WHERE settlement_id=? ORDER BY received_date,id`,[id]);

    let export_company: any = null;
    let cost_company: any = null;
    let cross_company: any = null;
    let costs: any[] = storedCosts;
    if (isCross && order) {
      // 只在跨公司合并结算 + 具备角色/双主体权限时定向读取成本主体资料
      const snapshot = await this.loadCrossSnapshot(order, Number(settlement.cost_company_id), { styleNo: order.style_no ?? undefined, ...settlement.cross_options, settlementId: settlement.id });
      cross_company = snapshot;
      export_company = snapshot.export_company;
      cost_company = snapshot.cost_company;
      const recByNo = new Map<string, any>(snapshot.reconciliations.map((row: any) => [row.reconcile_no, row]));
      costs = storedCosts.map((cost: any) => {
        const rec = cost.reconcile_no ? recByNo.get(String(cost.reconcile_no)) : null;
        return {
          ...cost,
          source_company_id: rec ? Number(rec.source_company_id) : Number(export_company.id),
          source_company_name: rec ? rec.source_company_name : export_company.name,
          source_company_short_name: rec ? rec.source_company_short_name : export_company.short_name,
          internal_transaction: false,
        };
      });
    }
    const detail: any = {
      ...settlement, ...refundFigures(settlement), ...progress.get(+settlement.order_id),
      costs, receipts, refunds, order_no, material_costs, order_company_id: order?.company_id, linked_order: linked,
    };
    if (settlement.cross_options?.domestic && (role===UserRole.ADMIN || role===UserRole.FINANCE)) {
      const sources:DomesticSource[]=[];
      const current=await readLocal(this.dataSource,settlement,sources);
      if(current?.amount_cny===settlement.cross_options.domestic.amount_cny)detail.domestic_receipts=sources;
      else detail.domestic_warning='内销来源已变化，请刷新后重新核对。';
    }
    if (isCross) {
      detail.export_company = export_company;
      detail.cost_company = cost_company;
      detail.cross_company = cross_company;
      detail.export_company_id = settlement.company_id;
      detail.export_company_name = export_company?.name ?? null;
      detail.export_company_short_name = export_company?.short_name ?? null;
      detail.cost_company_name = cost_company?.name ?? null;
      detail.cost_company_short_name = cost_company?.short_name ?? null;
      // 核定前按收汇汇率测算，核定后展示按银行可用人民币计算的最终值，保留原测算字段。
      detail.consolidated_net_profit = detail.final_profit ?? settlement.net_profit;
      detail.net_profit_with_refund = detail.consolidated_net_profit;
      detail.source_companies = [export_company, cost_company].filter(Boolean);
    }
    return detail;
  }

  /** 跨公司合并结算预览：出口主体收入/收汇/退税 + 双主体成本/合同/付款/外部费用（内部往来剔除标记）。 */
  async crossCompanyPreview(
    orderId: number,
    costCompanyId: number,
    role: string | undefined | null,
    options: { styleNo?: string; internalFactoryIds?: number[]; contractIds?: number[] } = {},
  ) {
    const access = await this.assertCrossCompanyAccess(role, costCompanyId);
    const order = await this.sourceOrder(orderId, access.costCompanyId);
    if (!order) throw new NotFoundException(`订单 #${orderId} 不存在`);
    return this.loadCrossSnapshot(order, access.costCompanyId, options);
  }

  /** 一键同步双主体数据：重建 AUTO 成本 + 拉取出口主体收入退税（草稿限定）。 */
  async syncCrossCompany(id: number, options: SyncCrossCompanyDto, userId: number, role?: string) {
    const result = await this.dataSource.transaction(async (manager) => {
      const settlement = await manager.findOne(Settlement, {
        where: { ...companyWhere(), id, deleted: 0 },
        lock: { mode: 'pessimistic_write' },
      });
      if (!settlement) throw new NotFoundException(`结算单 #${id} 不存在`);
      if (settlement.status !== SettlementStatus.DRAFT) {
        throw new BadRequestException('只有草稿状态才可同步双主体数据');
      }
      if (settlement.settlement_scope !== 'CROSS_COMPANY') {
        throw new BadRequestException('仅跨公司合并结算单支持同步双主体数据');
      }
      const costCompanyId = Number(settlement.cost_company_id);
      await this.assertCrossCompanyAccess(role, costCompanyId, settlement.company_id, manager);
      const shipments = await manager.find(OrderShipment, { where: { order_id: settlement.order_id } });
      const scopeIds = (settlement.shipment_ids ?? '').split(',').map(Number).filter(Boolean);
      const scoped = scopeIds.length ? shipments.filter((item) => scopeIds.includes(+item.id)) : shipments;
      settlement.shipped_qty = scoped.reduce((sum, item) => sum + item.qty, 0);
      const order = await this.sourceOrder(settlement.order_id, costCompanyId, manager);
      if (!order) throw new NotFoundException('当前公司未找到该结算单关联订单');
      const previous = settlement.cross_options;
      const selection = {
        styleNo: options.style_no ?? previous?.styleNo ?? order.style_no ?? '',
        contractIds: options.manual_contract_ids ?? previous?.contractIds ?? [],
        internalFactoryIds: options.internal_factory_ids ?? previous?.internalFactoryIds ?? [],
      };
      const snapshot = await this.loadCrossSnapshot(order, costCompanyId, { ...selection, settlementId: settlement.id }, manager);
      settlement.cross_options = {
        ...previous, ...selection,
        internalFactoryIds: snapshot.internal_candidates.filter(item => item.confirmed).map(item => item.id),
      };
      const saved = await this.applyCrossSnapshotToSettlement(manager, settlement, snapshot, {
        syncRevenue: true, preserveManualPeriodFees: true,
      });
      return { saved, snapshot };
    });
    await this.changeLog.record('SETTLEMENT', id, [{
      field: 'CROSS_COMPANY_SYNC',
      new: `同步双主体数据：出口主体 ${result.snapshot.export_company.short_name} / 成本主体 ${result.snapshot.cost_company.short_name}；`
        + `成本 ${result.snapshot.cost_rows.length} 行（内部往来剔除 ${result.snapshot.internal_transactions.length} 项）/ `
        + `实到退税 ${result.snapshot.refunds.total}`,
    }], userId);
    return { settlement: result.saved, cross_company: result.snapshot };
  }

  /** 结算单导出/打印数据接口：透出 settlement_scope、双主体来源标签与合并含退税净利。 */
  async exportData(id: number, role?: string) {
    const detail: any = await this.findOne(id, true, role);
    return {
      ...detail,
      consolidated_net_profit: detail.consolidated_net_profit ?? detail.net_profit,
      net_profit_with_refund: detail.net_profit_with_refund ?? detail.net_profit,
      source_companies: detail.cross_company
        ? [detail.cross_company.export_company, detail.cross_company.cost_company]
        : [],
    };
  }

  // 结算单编辑（草稿限定）：财务两步走——建单后回头补收汇/汇率/发票金额/费用（结算稿B/D 断链修复）
  async update(id: number, dto: UpdateSettlementDto, userId?: number, role?: string): Promise<Settlement> {
    const vatRate = await this.config.getNumber('vat_rate', 13);
    const financeFeeRate = await this.config.getNumber('finance_fee_rate', 7);
    const result = await this.dataSource.transaction(async (manager) => {
      const settlement = await manager.findOne(Settlement, {
        where: { ...companyWhere(), id, deleted: 0 },
        lock: { mode: 'pessimistic_write' },
      });
      if (!settlement) throw new NotFoundException(`结算单 #${id} 不存在`);
      if (settlement.status !== SettlementStatus.DRAFT) {
        throw new BadRequestException('只有草稿状态才可编辑结算单');
      }

      // 结算模式/成本主体（草稿可切换；跨公司合并须角色与双主体校验）
      const currentScope = settlement.settlement_scope === 'CROSS_COMPANY' ? 'CROSS_COMPANY' : 'SINGLE';
      const previousCostCompanyId = settlement.cost_company_id != null ? Number(settlement.cost_company_id) : null;
      const nextScope = dto.settlement_scope !== undefined ? dto.settlement_scope : currentScope;
      let nextCostCompanyId = dto.cost_company_id !== undefined
        ? Number(dto.cost_company_id)
        : previousCostCompanyId;
      if (await this.isLinked(manager, settlement)) {
        if (nextScope !== currentScope || nextCostCompanyId !== previousCostCompanyId)
          throw new BadRequestException('本单关联滔远原订单，请保留跨公司合并和原成本主体。');
        if (dto.receipt_usd !== undefined || dto.invoice_amount_usd !== undefined || dto.exchange_rate !== undefined)
          throw new BadRequestException('请在达泰出口发票中维护收汇，再同步双主体数据。');
      }
      if (nextScope === 'CROSS_COMPANY') {
        const access = await this.assertCrossCompanyAccess(
          role, Number(nextCostCompanyId), settlement.company_id, manager);
        nextCostCompanyId = access.costCompanyId;
        settlement.settlement_scope = 'CROSS_COMPANY';
        settlement.cost_company_id = nextCostCompanyId;
      } else {
        settlement.settlement_scope = 'SINGLE';
        settlement.cost_company_id = null;
      }

      if(dto.settlement_scope!==undefined||dto.cost_company_id!==undefined)await checkRia(manager,settlement.order_id,nextScope,nextCostCompanyId);
      const before = {
        exchange_rate: settlement.exchange_rate, invoice_amount_usd: settlement.invoice_amount_usd,
        receipt_usd: settlement.receipt_usd, freight_fee: settlement.freight_fee, express_fee: settlement.express_fee,
        sample_fee: settlement.sample_fee, other_fee: settlement.other_fee, tax_refund: settlement.tax_refund,
      };
      const sameNumValue = (x: unknown, y: unknown) =>
        (x == null || x === '' ? null : +(x as any)) === (y == null || y === '' ? null : +(y as any));

      // 模式/成本主体切换：彻底清理旧 AUTO 成本快照与跨公司费用，防止残留
      const scopeChanged = currentScope !== nextScope;
      const costCompanyChanged = nextScope === 'CROSS_COMPANY' && currentScope === 'CROSS_COMPANY'
        && Number(previousCostCompanyId) !== Number(nextCostCompanyId);
      const resetFeeFields = new Set<string>();
      let resetCostBaseline = false;
      if (scopeChanged || costCompanyChanged) {
        resetCostBaseline = true;
        settlement.cross_options = null;
        const feeLogs = await manager.find(ChangeLog, {
          where: { biz_type: 'SETTLEMENT', biz_id: id, field: In([...PERIOD_FEE_FIELDS]) },
        });
        const manualFee = new Set(feeLogs.filter(log => !sameNumValue(log.old_value, log.new_value)).map(log => log.field));
        await manager.delete(SettlementCost, { settlement_id: id, source: 'AUTO' });
        if (nextScope === 'SINGLE') {
          const order = await manager.findOne(OrderMain, {
            where: { ...companyWhere(), id: settlement.order_id, deleted: 0 },
          });
          const agg = order ? await this.aggregateGoods(order, vatRate, manager) : { ...EMPTY_AGG, autoRows: [] };
          const aggPeriod = order
            ? await this.aggregatePeriodExpense(order, manager)
            : { freight: 0, express: 0, sample: 0, other: 0 };
          if (agg.autoRows.length) {
            await manager.save(SettlementCost, agg.autoRows.map(row =>
              manager.create(SettlementCost, { ...row, settlement_id: id })));
          }
          settlement.unpaid_goods_tax = agg.unpaidTax;
          settlement.unpaid_count = agg.unpaidCount;
          for (const field of PERIOD_FEE_FIELDS) {
            const dtoValue = (dto as any)[field];
            const untouchedByUser = dtoValue === undefined || sameNumValue(dtoValue, (before as any)[field]);
            if (!untouchedByUser) continue;
            resetFeeFields.add(field);
            if (manualFee.has(field)) continue; // 人工定过的期间费用保留原值
            settlement[field] = (aggPeriod as any)[field.replace('_fee', '')] ?? 0;
          }
        } else {
          // 跨公司切换到另一成本主体：旧成本主体 AUTO 快照/未付/费用全部清空，待重新同步
          settlement.unpaid_goods_tax = 0;
          settlement.unpaid_count = 0;
          for (const field of PERIOD_FEE_FIELDS) {
            const dtoValue = (dto as any)[field];
            const untouchedByUser = dtoValue === undefined || sameNumValue(dtoValue, (before as any)[field]);
            if (!untouchedByUser) continue;
            resetFeeFields.add(field);
            if (manualFee.has(field)) continue;
            settlement[field] = 0;
          }
        }
      }

      const receipts = await manager.find(SettlementReceipt, { where: { settlement_id: id } });
      // B115 同类：后端约定 undefined=不改、null=清空。此前一律 != null 才写，前端把运杂费/退税清空
      // （el-input-number 清空发 null）保存后纹丝不动，只能改成 0。金额列 NOT NULL DEFAULT 0，清空即 0；汇率列可空，清空即 null
      if (dto.receipt_usd !== undefined) {
        if (receipts.length) throw new BadRequestException('已有逐笔收汇记录，收汇总额由记录累计，不可手工覆盖');
        settlement.receipt_usd = r4(dto.receipt_usd ?? 0);
      }
      if (dto.exchange_rate !== undefined) settlement.exchange_rate = dto.exchange_rate == null ? (null as any) : r4(dto.exchange_rate);
      if (dto.invoice_amount_usd !== undefined) settlement.invoice_amount_usd = r4(dto.invoice_amount_usd ?? 0);
      if (dto.freight_fee !== undefined && !resetFeeFields.has('freight_fee')) settlement.freight_fee = r4(dto.freight_fee ?? 0);
      if (dto.express_fee !== undefined && !resetFeeFields.has('express_fee')) settlement.express_fee = r4(dto.express_fee ?? 0);
      if (dto.sample_fee !== undefined && !resetFeeFields.has('sample_fee')) settlement.sample_fee = r4(dto.sample_fee ?? 0);
      if (dto.other_fee !== undefined && !resetFeeFields.has('other_fee')) settlement.other_fee = r4(dto.other_fee ?? 0);
      if (dto.tax_refund !== undefined && settlement.refund_status === 'ESTIMATED') settlement.tax_refund = r4(dto.tax_refund ?? 0);
      if (dto.description !== undefined) settlement.description = dto.description;

      const rows = await manager.find(SettlementCost, { where: { settlement_id: id } });
      let goodsTax = resetCostBaseline ? 0 : +(settlement.goods_amount_tax ?? 0);
      let goodsExtax = resetCostBaseline ? 0 : +(settlement.goods_amount_extax ?? 0);
      if (rows.length) {
        const s = sumCostRows(rows, vatRate);
        if (s.rows) {
          goodsTax = s.tax;
          goodsExtax = s.extax;
        }
      }
      const local = await syncDomestic(manager,settlement);
      if(local && ((!local.mixed && dto.receipt_usd) || (settlement.refund_status==='ESTIMATED' && dto.tax_refund)))
        throw new BadRequestException('人民币收入按内销实收自动带入。自营出口的退税请按出口合同另行登记。');
      applyDerived(settlement, goodsTax, goodsExtax, receipts, financeFeeRate);
      const saved = await manager.save(Settlement, settlement);
      // 改值留痕(P2#21):汇率/发票/收汇/费用/退税 原值→新值；B084 提交后再写 change_log
      const numOrNull = (v: unknown) => (v == null || v === '' ? null : +(v as any));
      const changes = (Object.keys(before) as Array<keyof typeof before>)
        .map((k) => ({ field: String(k), old: numOrNull(before[k]), new: numOrNull((saved as any)[k]) }));
      return { saved, changes };
    });
    await this.changeLog.record('SETTLEMENT', id, result.changes, userId);
    return result.saved;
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
      applyDerived(settlement, s.tax, s.extax, receipts, financeFeeRate);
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
      applyDerived(settlement, s.tax, s.extax, receipts, financeFeeRate);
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
      if (settlement.settlement_scope === 'CROSS_COMPANY') checkPair(Number(settlement.company_id), Number(settlement.cost_company_id));
      if (await this.isLinked(manager, settlement))
        throw new BadRequestException('请在达泰出口发票中登记收汇，再同步双主体数据。');
      if (settlement.status !== SettlementStatus.DRAFT) {
        throw new BadRequestException('只有草稿状态才可添加收汇');
      }

      const local=await syncDomestic(manager,settlement);
      if(local)throw new BadRequestException('内销请登记人民币收款，自营出口请同步对应发票的收汇。');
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
      applyDerived(settlement, goodsTax, goodsExtax, receipts, financeFeeRate);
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
      if (await this.isLinked(manager, settlement))
        throw new BadRequestException('请在达泰出口发票中核对收汇，再同步双主体数据。');
      const row = await manager.findOne(SettlementReceipt, { where: { id: receiptId, settlement_id: id } });
      if (!row) throw new NotFoundException(`收汇记录 #${receiptId} 不存在`);
      await manager.delete(SettlementReceipt, { id: receiptId });

      const receipts = await manager.find(SettlementReceipt, { where: { settlement_id: id } });
      if (!receipts.length) settlement.receipt_usd = 0;
      const costs = await manager.find(SettlementCost, { where: { settlement_id: id } });
      const s = sumCostRows(costs, vatRate);
      const goodsTax = s.rows ? s.tax : +(settlement.goods_amount_tax ?? 0);
      const goodsExtax = s.rows ? s.extax : +(settlement.goods_amount_extax ?? 0);
      applyDerived(settlement, goodsTax, goodsExtax, receipts, financeFeeRate);
      return manager.save(Settlement, settlement);
    });
  }

  /** 跨公司合并结算：按双主体快照重建 AUTO 成本行/期间费用，并回写派生毛利（事务内，不写 changeLog.record） */
  // 按款份额保留每笔收汇的原水单，供最终利润核定按实际可用人民币复核。
  private invoiceShares(manager: EntityManager, snapshot: Awaited<ReturnType<typeof loadCrossCompanySnapshot>>) {
    return snapshot.revenue.receipts.filter(r => r.allocated_amount > 0).map(r =>
      manager.create(SettlementReceipt, {
        amount: r.allocated_amount, exchange_rate: r.exchange_rate, receipt_date: r.receipt_date,
        slip_url: r.slip_url, source: 'INVOICE', source_receipt_id: r.id,
        invoice_no: r.invoice_no, remark: '跨公司合并 · 按订单份额同步发票收汇',
      }));
  }

  private async applyCrossSnapshotToSettlement(
    manager: EntityManager,
    settlement: Settlement,
    snapshot: any,
    options: { syncRevenue?: boolean; preserveManualPeriodFees?: boolean } = {},
  ): Promise<Settlement> {
    checkInvoiceCurrency(snapshot, settlement.currency);
    const vatRate = await this.config.getNumber('vat_rate', 13);
    const refundRate = await this.config.getNumber('export_refund_rate', 13);
    const financeFeeRate = await this.config.getNumber('finance_fee_rate', 7);
    // B085：人工定过的期间费用不被归集值静默覆盖
    const logs = await manager.find(ChangeLog, {
      where: { biz_type: 'SETTLEMENT', biz_id: settlement.id, field: In([...PERIOD_FEE_FIELDS]) },
    });
    const sameNum = (x: unknown, y: unknown) => (x == null || x === '' ? null : +(x as any)) === (y == null || y === '' ? null : +(y as any));
    const manualFee = new Set(logs.filter((l) => !sameNum(l.old_value, l.new_value)).map((l) => l.field));
    if (!manualFee.has('freight_fee')) settlement.freight_fee = snapshot.totals.period_fees.freight;
    if (!manualFee.has('express_fee')) settlement.express_fee = snapshot.totals.period_fees.express;
    if (!manualFee.has('sample_fee')) settlement.sample_fee = snapshot.totals.period_fees.sample;
    if (!manualFee.has('other_fee')) settlement.other_fee = snapshot.totals.period_fees.other;

    await manager.delete(SettlementCost, { settlement_id: settlement.id, source: 'AUTO' });
    if (snapshot.cost_rows.length) {
      await manager.save(SettlementCost, snapshot.cost_rows.map((row: any) =>
        manager.create(SettlementCost, { ...toSettlementCostRow(row), settlement_id: settlement.id })));
    }
    const manualRows = await manager.find(SettlementCost, { where: { settlement_id: settlement.id, source: 'MANUAL' } });
    const manual = sumCostRows(manualRows, vatRate);
    const goodsTax = r4(snapshot.totals.paid_goods_tax + manual.tax);
    const goodsExtax = r4(snapshot.totals.paid_goods_extax + manual.extax);
    settlement.unpaid_goods_tax = snapshot.totals.unpaid_goods_tax;
    settlement.unpaid_count = snapshot.totals.unpaid_count;
    if (settlement.refund_status === 'ESTIMATED') {
      const refundDefault = snapshot.refunds.total > 0 ? snapshot.refunds.total : snapshot.refunds.estimated_total;
      settlement.tax_refund = refundDefault > 0
        ? r4(refundDefault)
        : r4((snapshot.totals.refundable_extax + manual.refundableExtax) * refundRate / 100);
    }
    if (Number(snapshot.order?.company_id) === Number(settlement.cost_company_id)) {
      await guardLinkedCosts(manager, Number(settlement.cost_company_id), snapshot.cost_rows, settlement.id);
      if (snapshot.revenue.invoices.some(inv => inv.currency !== settlement.currency))
        throw new BadRequestException('出口发票与结算币种不一致，请先核实。');
      const shares = this.invoiceShares(manager, snapshot);
      await manager.delete(SettlementReceipt, { settlement_id: settlement.id, source: 'INVOICE' });
      for (const row of shares) row.settlement_id = settlement.id;
      if (shares.length) await manager.save(SettlementReceipt, shares);
      settlement.invoice_amount_usd = snapshot.revenue.invoice_order_amount_usd;
      settlement.receipt_usd = snapshot.revenue.receipt_order_amount_usd;
      settlement.exchange_rate = snapshot.revenue.weighted_receipt_rate;
    } else if (options.syncRevenue) {
      const receipts = await manager.find(SettlementReceipt, { where: { settlement_id: settlement.id } });
      if (!receipts.length) {
        if (snapshot.revenue.invoice_order_amount_usd > 0) {
          settlement.invoice_amount_usd = r4(snapshot.revenue.invoice_order_amount_usd);
        }
        if (snapshot.revenue.receipt_order_amount_usd > 0) {
          settlement.receipt_usd = r4(snapshot.revenue.receipt_order_amount_usd);
        }
        const previous = settlement.cross_options?.conversion;
        if (settlement.exchange_rate == null || (previous && Number(settlement.exchange_rate) === previous.rate)) {
          const revenue = snapshot.revenue;
          settlement.exchange_rate = revenue.weighted_receipt_rate;
          settlement.cross_options = {
            ...settlement.cross_options,
            conversion: revenue.receipt_order_amount_cny == null ? undefined : {
              usd: revenue.receipt_order_amount_usd, rate: revenue.weighted_receipt_rate, cny: revenue.receipt_order_amount_cny,
            },
          };
        }
      }
    }
    const receipts = await manager.find(SettlementReceipt, { where: { settlement_id: settlement.id } });
    await syncDomestic(manager,settlement);
    applyDerived(settlement, goodsTax, goodsExtax, receipts, financeFeeRate);
    settlement.needs_recalc = 0;
    return manager.save(Settlement, settlement);
  }

  // 刷新付款汇总：重取出货件数（随船务更新）+ 按订单重聚合对账付款与期间费用分列，
  // AUTO 快照行整组重建（结算稿D）；期间费用口径同 create（母单 CONFIRMED/PAID 且未删）
  async refreshCost(id: number, userId?: number, role?: string): Promise<Settlement> {
    const vatRate = await this.config.getNumber('vat_rate', 13);
    const refundRate = await this.config.getNumber('export_refund_rate', 13);
    const financeFeeRate = await this.config.getNumber('finance_fee_rate', 7);
    const result = await this.dataSource.transaction(async (manager) => {
      const settlement = await manager.findOne(Settlement, {
        where: { ...companyWhere(), id, deleted: 0 },
        lock: { mode: 'pessimistic_write' },
      });
      if (!settlement) throw new NotFoundException(`结算单 #${id} 不存在`);
      if (settlement.status !== SettlementStatus.DRAFT) {
        throw new BadRequestException('只有草稿状态才可刷新付款汇总');
      }
      if (settlement.settlement_scope === 'CROSS_COMPANY') {
        const costCompanyId = Number(settlement.cost_company_id);
        await this.assertCrossCompanyAccess(role, costCompanyId, settlement.company_id, manager);
        const shipments = await manager.find(OrderShipment, { where: { order_id: settlement.order_id } });
        const scopeIds = (settlement.shipment_ids ?? '').split(',').map(Number).filter(Boolean);
        const scoped = scopeIds.length ? shipments.filter((x) => scopeIds.includes(+x.id)) : shipments;
        settlement.shipped_qty = scoped.reduce((sum, s) => sum + s.qty, 0);
        const order = await this.sourceOrder(settlement.order_id, costCompanyId, manager);
        if (!order) throw new NotFoundException('当前公司未找到该结算单关联订单');
        const snapshot = await this.loadCrossSnapshot(order, costCompanyId, { ...settlement.cross_options, settlementId: settlement.id }, manager);
        const saved = await this.applyCrossSnapshotToSettlement(manager, settlement, snapshot, { preserveManualPeriodFees: true });
        return { saved, log: {
          field: 'RECALC',
          new: `双主体货款${saved.goods_amount_tax}/未付${saved.unpaid_goods_tax}(${saved.unpaid_count}笔)/结算${saved.settle_amount}/净利${saved.net_profit}`,
        } };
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
      await syncDomestic(manager,settlement);
      applyDerived(settlement, goodsTax, goodsExtax, receipts, financeFeeRate);
      settlement.needs_recalc = 0; // 重算完成,清「待重算」软锁(P2#22)
      const saved = await manager.save(Settlement, settlement);
      return { saved, log: {
        field: 'RECALC',
        new: `货款${saved.goods_amount_tax}/未付${saved.unpaid_goods_tax}(${saved.unpaid_count}笔)/结算${saved.settle_amount}/净利${saved.net_profit}`,
      } };
    });
    // B084：changeLog.record 自带连接池连接，必须在事务提交之后调用
    await this.changeLog.record('SETTLEMENT', id, [result.log], userId);
    return result.saved;
  }

  // 红冲重开(P2#22):已确认结算单退回草稿重算;关键数字快照留版本(change_log REOPEN)
  async reopen(id: number, userId?: number, role?: UserRole): Promise<Settlement> {
    const result = await this.dataSource.transaction(async (manager) => {
      const settlement = await manager.findOne(Settlement, {
        where: { ...companyWhere(), id, deleted: 0 },
        lock: { mode: 'pessimistic_write' },
      });
      if (!settlement) throw new NotFoundException(`结算单 #${id} 不存在`);
      if (settlement.settlement_scope === 'CROSS_COMPANY') {
        checkPair(Number(settlement.company_id), Number(settlement.cost_company_id));
      }
      if (role === UserRole.FINANCE && (settlement.settlement_scope !== 'CROSS_COMPANY' || settlement.profit_reviewed_at)) {
        throw new ForbiddenException('财务仅可重开尚未核定最终利润的跨公司结算单');
      }
      if (settlement.status !== SettlementStatus.CONFIRMED) {
        throw new BadRequestException('只有已确认结算单才可红冲重开');
      }
      const log = {
        field: 'REOPEN',
        old: `确认于${settlement.confirmed_at?.toISOString?.().slice(0, 19) ?? settlement.confirmed_at}`,
        new: `版本快照:货款${settlement.goods_amount_tax}/结算${settlement.settle_amount}/毛利${settlement.gross_profit}/净利${settlement.net_profit}/退税${settlement.tax_refund}`,
      };
      settlement.status = SettlementStatus.DRAFT;
      settlement.confirmed_at = null as any;
      settlement.final_profit = null;
      settlement.profit_reviewed_by = null;
      settlement.profit_reviewed_at = null;
      settlement.needs_recalc = 0;
      const saved = await manager.save(Settlement, settlement);
      await recomputeOrderSettled(manager, [settlement.order_id]); // #76 F：红冲重开 → 订单回到未结清
      return { saved, log };
    });
    // B084：changeLog.record 必须在事务提交之后
    await this.changeLog.record('SETTLEMENT', id, [result.log], userId);
    return result.saved;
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
    if (s.settlement_scope === 'CROSS_COMPANY') {
      await checkRefundAccess(manager, userId, Number(s.company_id), Number(s.cost_company_id));
    }
    const entries = await manager.query('SELECT *, DATE_FORMAT(received_date,"%Y-%m-%d") AS day FROM settlement_refund_entry WHERE settlement_id=?',[id]);
    const prior = entries.find(e => e.request_key === dto.request_key);
    if (prior) {
      if (prior.mode === dto.mode && +prior.amount === dto.amount && prior.day === dto.received_date && prior.bank_ref === bank &&
        prior.proof_url === proof && Boolean(prior.complete) === dto.complete) return s;
      throw new ConflictException('此笔登记已保存，请刷新后核对');
    }
    if(s.cross_options?.domestic?.mixed && !proof && !String(bank||'').replace(/\s*\[[^\]]+\]$/,'').trim())
      throw new BadRequestException('请填写银行流水号或上传到账回单。');
    await checkDomesticRefund(manager,s,dto.request_key,bank);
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
    if (s.settlement_scope === 'CROSS_COMPANY') {
      await checkRefundAccess(manager, userId, Number(s.company_id), Number(s.cost_company_id));
    }
    if (s.profit_reviewed_at) {
      throw new BadRequestException('结算单 ' + s.settlement_no + ' 已核定最终净利，请先红冲重开后再撤销核销');
    }
    await manager.query('DELETE FROM settlement_refund_entry WHERE settlement_id=? AND request_key=?', [id, requestKey]);
    // 撤销任何退库分片后，即使另一笔曾标记办结，也必须重新补足再办结。
    if (requestKey.startsWith('tax-match-')) {
      await manager.query("UPDATE settlement_refund_entry SET complete=0 WHERE settlement_id=? AND mode='ACTUAL' AND complete=1", [id]);
    }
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
      const local=await validateDomestic(manager,s);
      const pureDomestic=local && !local.mixed;
      const [snapshot] = await manager.query('SELECT material_snapshot FROM settlement WHERE id=?',[id]);
      const costs = parseJson<any>(snapshot?.material_snapshot,null);
      if (!costs || costs.pending?.length || costs.rows?.some(row => row.confirmed == null || row.gross == null || Math.abs(+row.gross - +row.confirmed) > 0.00005) ||
          !(+s.goods_amount_tax > 0 || +s.freight_fee + +s.express_fee + +s.sample_fee + +s.other_fee > 0)) throw new BadRequestException('请核实成本明细，重新确认结算单');
      const rows = await manager.query(`SELECT a.amount, e.id AS invoice_id, rc.amount AS bank_amount, rc.conversion_amount, rc.available_cny
        FROM settlement_receipt a LEFT JOIN invoice_receipt rc ON rc.id=a.source_receipt_id AND a.source='INVOICE'
        LEFT JOIN export_invoice e ON e.id=rc.invoice_id AND e.deleted=0 AND e.company_id <=> ?
          AND EXISTS (SELECT 1 FROM export_invoice_item i WHERE i.invoice_id=e.id AND i.order_id=?)
        WHERE a.settlement_id=?`, [s.company_id,s.order_id,id]);
      if ((!rows.length && !pureDomestic) || Math.abs(rows.reduce((n,r) => n + +r.amount,0) - +s.receipt_usd) > 0.00005 ||
        rows.some(r => !r.invoice_id || r.available_cny == null || !(+r.bank_amount>0) || +r.conversion_amount < +r.bank_amount)) {
        throw new BadRequestException('请核对逐笔收汇分摊，补全银行实际结汇和可用人民币');
      }
      const invoiceIds = [...new Set<number>(rows.map(r => Number(r.invoice_id)))];
      const progress = (await orderProgress(manager,[+s.order_id],invoiceIds)).get(+s.order_id);
      if (!pureDomestic && (!['已收齐','已结清'].includes(progress?.collection_status) || progress?.conversion_status !== '已结汇')) {
        throw new BadRequestException('请先核清本结算单所分摊出口发票的货款和实际结汇');
      }
      if ((noRefund || pureDomestic) && s.refund_status === 'ESTIMATED' && +s.tax_refund === 0) {
        s.refund_estimate = 0;
        s.refund_status = 'NOT_APPLICABLE';
      }
      if (!['RECEIVED','NOT_APPLICABLE'].includes(s.refund_status)) throw new BadRequestException('请核清退税实到，或确认本单无需退税');
      const [proof] = await manager.query('SELECT COALESCE(SUM(amount),0) AS documented FROM settlement_refund_entry WHERE settlement_id=?',[id]);
      if (+proof.documented !== refundFigures(s).actual_refund) throw new BadRequestException('请补挂历史退税到账凭证');
      const available = (local?.amount_cny || 0) + rows.reduce((n,r) => n + +r.available_cny * +r.amount / +r.bank_amount,0);
      const fees = +s.freight_fee + +s.express_fee + +s.sample_fee + +s.other_fee;
      const feeRate = costs.fee_rate ?? await this.config.getNumber('finance_fee_rate',7);
      s.final_profit = r4(available - +s.goods_amount_extax - fees - r4(available * feeRate / 100) + refundFigures(s).actual_refund);
      s.profit_reviewed_at = new Date();
      s.profit_reviewed_by = userId;
      return manager.save(Settlement,s);
    });
  }

  private async allocationPreview(manager: EntityManager, s: Settlement) {
    if (await this.isLinked(manager, s)) throw new BadRequestException('该单按滔远原订单分摊收汇，请使用「同步双主体数据」。');
    if (!s.shipment_ids) checkInvoiceCurrency(await orderInvoiceCurrency(manager, s.order_id), s.currency);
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
    const invoiceAmount = !Number(s.invoice_amount_usd) ? await this.wholeOrderInvoice(manager,s) : null;
    const revision = createHash('sha256').update(JSON.stringify([used,rows,invoiceAmount])).digest('hex');
    return {rows, revision, historical: ownLegacy.length, invoiceAmount};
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
    const result = await this.dataSource.transaction(async (manager) => {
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
      if (dto.sync_invoice_amount) {
        if (!preview.invoiceAmount || dto.revision !== preview.revision)
          throw new ConflictException('发票或结算范围已变化，请重新核对');
        settlement.invoice_amount_usd = preview.invoiceAmount;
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
      await syncDomestic(manager,settlement);
      applyDerived(settlement, goodsTax, goodsExtax, receipts, financeFeeRate);
      const saved = await manager.save(Settlement, settlement);
      return {
        saved,
        log: {
          field: 'PULL_INVOICE',
          new: `同步 ${allocated.length} 笔发票分摊收汇,合计$${saved.receipt_usd}`,
        },
      };
    });
    // B084：changeLog.record 必须在事务提交之后
    await this.changeLog.record('SETTLEMENT', id, [result.log], userId);
    return result.saved;
  }

  // 款号/订单累计汇总视图(Q18 推荐项):分批结算后看全款累计
  async aggregate(styleNo?: string, orderId?: number) {
    if (!styleNo && !orderId) throw new BadRequestException('请给出 style_no 或 order_id');
    const where: FindOptionsWhere<Settlement> = {
      ...companyWhere(), ...visibleSettlements(),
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

  private async verifyLinkedSources(manager: EntityManager, s: Settlement) {
    if (s.settlement_scope !== 'CROSS_COMPANY') return false;
    const costId = Number(s.cost_company_id);
    const order = await this.sourceOrder(s.order_id, costId, manager);
    if (!order) throw new BadRequestException('出口发票关联已变化，请先核对订单。');
    if (Number(order.company_id) !== costId) return false;
    const ships = await manager.find(OrderShipment, { where:{order_id:s.order_id} });
    const qty = ships.reduce((sum,row) => sum + Number(row.qty), 0);
    if (!qty || qty !== Number(s.shipped_qty))
      throw new BadRequestException('请在滔远补齐成衣实际出货记录，再同步双主体数据。');
    const fresh = await this.loadCrossSnapshot(order,costId,{...s.cross_options,settlementId:s.id},manager);
    await guardLinkedCosts(manager, costId, fresh.cost_rows, s.id);
    const missing = fresh.contracts.filter(c => !c.internal &&
      !fresh.reconciliations.some(r => r.contract_id === c.id && r.include_in_cost));
    if (missing.length) {
      throw new BadRequestException('以下合同缺少已付对账，请核对后再确认：' + missing.map(c => c.contract_no).join('、'));
    }
    const rows = await manager.find(SettlementReceipt,{where:{settlement_id:s.id}});
    const auto = await manager.find(SettlementCost,{where:{settlement_id:s.id,source:'AUTO'}});
    const expected = this.invoiceShares(manager,fresh);
    if (!expected.length || rows.length !== expected.length || expected.some(r => !rows.some(a =>
        a.source === 'INVOICE' && +a.source_receipt_id === +r.source_receipt_id &&
        +a.amount === +r.amount && Number(a.exchange_rate) === Number(r.exchange_rate))) ||
        +s.invoice_amount_usd !== fresh.revenue.invoice_order_amount_usd ||
        +s.receipt_usd !== fresh.revenue.receipt_order_amount_usd ||
        fresh.revenue.invoices.some(i => i.currency !== s.currency) ||
        !fresh.totals.paid_goods_tax || fresh.totals.unpaid_count ||
        auto.length !== fresh.cost_rows.length || fresh.cost_rows.some(row => !auto.some(a =>
          a.reconcile_no === row.reconcile_no && +a.amount === +row.amount && +a.included === +row.included &&
          +a.has_invoice === +row.has_invoice && Number(a.tax_rate) === Number(row.tax_rate)))) {
      throw new BadRequestException('请核对达泰收汇和滔远已付成本，重新同步双主体数据后确认。');
    }
    return true;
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
      const local=await validateDomestic(manager,settlement);
      if(local?.mixed) {
        const sources=await this.exportInvoice.allocatedReceiptsForOrder(+settlement.order_id,manager);
        const direct=sources.filter(r=>local.direct_contracts.includes(r.invoice_no));
        const receipts=await manager.find(SettlementReceipt,{where:{settlement_id:id}});
        if(!direct.length || direct.length!==receipts.length || direct.some(row=>!receipts.some(r=>
            r.source==='INVOICE' && +r.source_receipt_id===+row.source_receipt_id && +r.amount===row.amount &&
            Number(r.exchange_rate)===row.exchange_rate)))
          throw new BadRequestException('请同步自营出口合同的逐笔收汇，核对各款收款后再确认。');
      }
      // 必填闸门（结算稿C/E）：收汇与汇率齐备、毛利/净利已生成才可确认
      if (!settlement.profit_ready) {
        throw new BadRequestException('收汇金额与结算汇率齐备后才可确认（毛利/净利尚未生成，请先编辑补齐）');
      }
      await checkSettlementEvidence(manager,settlement);
      const linked = await this.verifyLinkedSources(manager,settlement);
      const [stored] = await manager.query('SELECT material_estimates,cost_sheet_edits FROM settlement WHERE id=?',[id]);
      const report = linked
        ? await withCompany(Number(settlement.cost_company_id), () => loadOrderCosts(manager, settlement.order_id))
        : await loadSettlementCosts(manager, settlement.order_id, parseJson<Estimates>(stored.material_estimates,{}), true);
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
      if (s.settlement_scope === 'CROSS_COMPANY') checkPair(Number(s.company_id), Number(s.cost_company_id));
      if (s.status !== SettlementStatus.DRAFT) throw new BadRequestException('只有草稿状态的结算单可以删除');
      if (['PARTIAL', 'RECEIVED'].includes(s.refund_status) ||
          (await manager.query('SELECT id FROM settlement_refund_entry WHERE settlement_id=? LIMIT 1', [id])).length) {
        throw new BadRequestException('本单已登记退税到账，请保留结算单及凭证');
      }
      s.deleted = 1;
      await manager.save(Settlement,s);
      await recomputeOrderSettled(manager,[s.order_id]);
    });
  }
}
