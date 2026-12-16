import { Test, TestingModule } from '@nestjs/testing';
import { ExportInvoiceService } from '../../invoice/export-invoice.service';
import { ChangeLogService } from '../../../common/changelog/change-log.service';
import { ChangeLog } from '../../../common/changelog/change-log.entity';
import { getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { withCompany } from '../../../common/company-scope';
import { withSettlementAccess } from '../settlement-access';
import { ReconciliationStatus } from '../../reconciliation/reconciliation.entity';
import { DataSource } from 'typeorm';
import { SettlementService } from '../settlement.service';
import { Settlement } from '../settlement.entity';
import { SettlementCost } from '../settlement-cost.entity';
import { SettlementReceipt } from '../settlement-receipt.entity';
import { OrderMain } from '../../order/order-main.entity';
import { OrderShipment } from '../../order/order-shipment.entity';
import { Contract } from '../../contract/contract.entity';
import { Factory } from '../../factory/factory.entity';
import { Reconciliation } from '../../reconciliation/reconciliation.entity';
import { ReconciliationExpenseItem } from '../../reconciliation/reconciliation-expense-item.entity';
import { NumberingService, REDIS_CLIENT } from '../../../common/services/numbering.service';
import { SysConfigService } from '../../../common/config/sys-config.service';
import { SettlementStatus } from '@i9/types';

const mockConfig = { getNumber: jest.fn((_k: string, fb: number) => Promise.resolve(fb)) };
const mockExpenseItemRepo = { find: jest.fn().mockResolvedValue([]) };

const makeSettlement = (overrides = {}): any => ({
  id: 1,
  settlement_no: 'JS-20240101-001',
  order_id: 10,
  status: SettlementStatus.DRAFT,
  shipped_qty: 0,
  exchange_rate: 0,
  receipt_usd: 0,
  invoice_amount_usd: 0,
  goods_amount_tax: 0,
  goods_amount_extax: 0,
  freight_fee: 0,
  express_fee: 0,
  sample_fee: 0,
  other_fee: 0,
  tax_refund: 0,
  refund_status: 'ESTIMATED',
  profit_ready: 1,
  deleted: 0,
  ...overrides,
});

// manager.find/findOne 按实体分流（成本行/收汇行/出货/订单各回各的）
interface ManagerData {
  costs?: any[];
  receipts?: any[];
  shipments?: any[];
  order?: any;
  costRow?: any;
  receiptRow?: any;
  // B084 后 refreshCost 的聚合查询全走 manager：合同/对账/工厂/同款订单/费用明细/留痕
  contracts?: any[];
  recons?: any[];
  factories?: any[];
  orders?: any[];
  expenseItems?: any[];
  changeLogs?: any[];
  qtyRows?: any[];
}
const makeManager = (findOneResult?: any, data: ManagerData = {}) => ({
  create: jest.fn().mockImplementation((_, v) => v),
  save: jest.fn().mockImplementation((_, v) => Promise.resolve(Array.isArray(v) ? v : { ...v, id: 1 })),
  findOne: jest.fn().mockImplementation((entity: any) => {
    if (entity === OrderMain) return Promise.resolve(data.order ?? null);
    if (entity === SettlementCost) return Promise.resolve(data.costRow ?? null);
    if (entity === SettlementReceipt) return Promise.resolve(data.receiptRow ?? null);
    return Promise.resolve(findOneResult);
  }),
  find: jest.fn().mockImplementation((entity: any) => {
    if (entity === SettlementCost) return Promise.resolve(data.costs ?? []);
    if (entity === SettlementReceipt) return Promise.resolve(data.receipts ?? []);
    if (entity === OrderShipment) return Promise.resolve(data.shipments ?? []);
    if (entity === Contract) return Promise.resolve(data.contracts ?? []);
    if (entity === Reconciliation) return Promise.resolve(data.recons ?? []);
    if (entity === Factory) return Promise.resolve(data.factories ?? []);
    if (entity === OrderMain) return Promise.resolve(data.orders ?? []);
    if (entity === ReconciliationExpenseItem) return Promise.resolve(data.expenseItems ?? []);
    if (entity === ChangeLog) return Promise.resolve(data.changeLogs ?? []);
    return Promise.resolve([]);
  }),
  query: jest.fn().mockImplementation(async (sql: string) => {
    if (sql.startsWith('SELECT material_estimates')) return [{material_estimates:null}];
    if (sql.includes('FROM order_main base')) return [{id:10,order_no:'O-10',style_no:'',shipped:0}];
    return data.qtyRows ?? [];
  }),
  delete: jest.fn().mockResolvedValue({}),
});

const mockRepo = {
  create: jest.fn().mockImplementation((v) => v),
  save: jest.fn().mockImplementation((v) => Promise.resolve({ ...v, id: v.id ?? 1 })),
  findOne: jest.fn(),
  findAndCount: jest.fn().mockResolvedValue([[], 0]),
};
const mockCostRepo = {
  create: jest.fn().mockImplementation((v) => v),
  save: jest.fn().mockImplementation((v) => Promise.resolve(Array.isArray(v) ? v : v)),
  find: jest.fn().mockResolvedValue([]),
};
const mockReceiptRepo = {
  create: jest.fn().mockImplementation((v) => v),
  save: jest.fn().mockImplementation((v) => Promise.resolve(v)),
  find: jest.fn().mockResolvedValue([]),
};
const mockOrderRepo = {
  findOne: jest.fn().mockResolvedValue({ id: 10, style_no: 'V27.230', currency: 'USD', deleted: 0 }),
  find: jest.fn().mockResolvedValue([]),
};
const mockShipmentRepo = {
  find: jest.fn().mockResolvedValue([]),
};
const mockContractRepo = {
  find: jest.fn().mockResolvedValue([]),
};
const mockFactoryRepo = {
  find: jest.fn().mockResolvedValue([]),
};
const mockReconcileRepo = {
  find: jest.fn().mockResolvedValue([]),
};
const mockRedis = { eval: jest.fn().mockResolvedValue(1), incr: jest.fn().mockResolvedValue(1) };
const mockDataSource = {
  transaction: jest.fn().mockImplementation((cb) => cb(makeManager())),
  query: jest.fn().mockResolvedValue([]), // 实发数聚合(reconciliation_shipment)
};

const mockChangeLogDep = { record: jest.fn().mockResolvedValue(undefined), list: jest.fn().mockResolvedValue([]) };
const mockExportInvoiceDep = { allocatedReceiptsForOrder: jest.fn().mockResolvedValue([]) };

describe('SettlementService', () => {
  let service: SettlementService;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockDataSource.transaction.mockImplementation((cb) => cb(makeManager()));
    mockOrderRepo.findOne.mockResolvedValue({ id: 10, style_no: 'V27.230', currency: 'USD', deleted: 0 });
    mockOrderRepo.find.mockResolvedValue([]);
    mockShipmentRepo.find.mockResolvedValue([]);
    mockContractRepo.find.mockResolvedValue([]);
    mockReconcileRepo.find.mockResolvedValue([]);
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SettlementService,
        { provide: ChangeLogService, useValue: mockChangeLogDep },
        { provide: ExportInvoiceService, useValue: mockExportInvoiceDep },
        { provide: getRepositoryToken(Settlement), useValue: mockRepo },
        { provide: getRepositoryToken(SettlementCost), useValue: mockCostRepo },
        { provide: getRepositoryToken(SettlementReceipt), useValue: mockReceiptRepo },
        { provide: getRepositoryToken(OrderMain), useValue: mockOrderRepo },
        { provide: getRepositoryToken(OrderShipment), useValue: mockShipmentRepo },
        { provide: getRepositoryToken(Contract), useValue: mockContractRepo },
        { provide: getRepositoryToken(Factory), useValue: mockFactoryRepo },
        { provide: getRepositoryToken(Reconciliation), useValue: mockReconcileRepo },
        { provide: getRepositoryToken(ReconciliationExpenseItem), useValue: mockExpenseItemRepo },
        { provide: SysConfigService, useValue: mockConfig },
        { provide: NumberingService, useValue: new NumberingService(mockRedis as any) },
        { provide: DataSource, useValue: mockDataSource },
        { provide: REDIS_CLIENT, useValue: mockRedis },
      ],
    }).compile();

    service = module.get<SettlementService>(SettlementService);
  });

  it('首个 PO 为人民币，后续 PO 自营出口美元，预览及整单同步按实际发票币种带入', async () => {
    mockOrderRepo.findOne.mockResolvedValue({ id: 10, style_no: 'PO', currency: 'CNY', deleted: 0 });
    const manager = makeManager();
    const invoices = [{ currency: 'USD', company_id: 1 }];
    const query = async (sql: string) => {
      if (sql.includes('SELECT id FROM order_main') && sql.includes('FOR UPDATE')) return [{ id: 10 }];
      if (sql.includes('SELECT e.company_id,e.currency') || sql.includes('SELECT DISTINCT e.currency')) return invoices;
      if (sql.includes('SUM(i.amount) AS total')) return [{ total: 100 }];
      return [];
    };
    manager.query.mockImplementation(query);
    mockDataSource.query.mockImplementation(query);
    mockDataSource.transaction.mockImplementation(cb => cb(manager));
    mockExportInvoiceDep.allocatedReceiptsForOrder.mockResolvedValueOnce([
      { currency: 'USD', invoice_no: 'USD-A', source_receipt_id: 1, amount: 100, exchange_rate: 7 },
    ]);
    const save = () => withCompany(1, () => service.create({ order_id: 10, currency: 'CNY',
      goods_amount_tax: 113, sync_invoice: true }, 1, 'FINANCE'));
    try {
      expect(await withCompany(1, () => service.previewCosts(10))).toMatchObject({ currency: 'USD', invoice_currency: 'USD' });
      expect(await save()).toMatchObject({ currency: 'USD', invoice_amount_usd: 100, receipt_usd: 100, settle_amount: 700 });
      invoices.push({ currency: 'EUR', company_id: 1 });
      await expect(save()).rejects.toThrow('不能合计');
    } finally { mockDataSource.query.mockResolvedValue([]); }
  });

  // UT-SLT-01: full 毛利对比链 —— 结算金额=收汇×汇率, 毛利=结算金额−不含税货款, 财务费7%, 净利=毛利−期间费用−财务费, 保本汇率
  it('UT-SLT-01 computes settle_amount/gross_profit/finance_fee(7%)/net_profit/break-even rates', async () => {
    mockShipmentRepo.find.mockResolvedValueOnce([{ qty: 300 }, { qty: 200 }]); // 出货件数 500
    const dto = {
      order_id: 10,
      goods_amount_tax: 11300, // 不含税=10000
      receipt_usd: 2000,
      exchange_rate: 7, // 结算金额=14000
      invoice_amount_usd: 2500, // 美金单价=5
      freight_fee: 100,
      express_fee: 50,
      sample_fee: 30,
      other_fee: 20, // 期间费用合计=200
      tax_refund: 300,
    };
    const manager = makeManager();
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await service.create(dto as any, 1);
    expect(manager.save.mock.calls[0][1]).toMatchObject({
      style_no: 'V27.230',
      shipped_qty: 500,
      goods_amount_tax: 11300,
      goods_amount_extax: 10000, // 11300/1.13
      cost_per_unit_tax: 22.6, // 11300/500
      cost_per_unit_extax: 20, // 10000/500
      usd_unit_price: 5, // 2500/500
      settle_amount: 14000, // 2000×7
      gross_profit: 4000, // 14000−10000
      finance_fee: 980, // 14000×0.07
      net_profit_ex_refund: 2820, // 4000−200−980
      net_profit: 3120, // 2820+300
      breakeven_rate_tax: 4.52, // 22.6/5
      breakeven_rate_extax: 4, // 20/5
      profit_ready: 1,
    });
    // #76 F：新建一张草稿结算单 → 重算这张订单的「已结清」（草稿在，就不算结清）
    expect(manager.query.mock.calls.some((c: any[]) => /FROM settlement WHERE deleted = 0 AND order_id IN/.test(c[0]) && c[1]?.[0] === 10)).toBe(true);
  });

  // UT-SLT-02: 无收汇/汇率 → 必填闸门(结算稿C/E)：不出误导性负毛利，profit_ready=0
  it('UT-SLT-02 with no receipt/rate → profit gate closes (no misleading negatives)', async () => {
    const dto = { order_id: 10, goods_amount_tax: 1130 };
    const manager = makeManager();
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await service.create(dto as any, 1);
    expect(manager.save.mock.calls[0][1]).toMatchObject({
      goods_amount_extax: 1000,
      settle_amount: 0,
      gross_profit: 0, // 闸门关闭：不写 −1000 误导值
      finance_fee: 0,
      net_profit_ex_refund: 0,
      profit_ready: 0,
    });
  });

  // UT-SLT-11: create throws NotFoundException when order does not exist
  it('UT-SLT-11 create throws NotFoundException for missing order', async () => {
    mockOrderRepo.findOne.mockResolvedValueOnce(null);
    await expect(service.create({ order_id: 999 } as any, 1)).rejects.toThrow(NotFoundException);
  });

  // UT-SLT-12: 成本明细无票计税 —— 有票不含税=含税÷1.13, 无票按含税全额进不含税
  it('UT-SLT-12 cost lines: invoiced ÷1.13, non-invoiced full into ex-tax; currency & qty from order/shipments', async () => {
    mockShipmentRepo.find.mockResolvedValueOnce([{ qty: 300 }, { qty: 200 }]); // 500
    const dto = {
      order_id: 10,
      receipt_usd: 1000,
      exchange_rate: 7,
      costs: [
        { cost_name: '面料', amount: 1130, has_invoice: 1 }, // 不含税 1000
        { cost_name: '现金采购', amount: 500, has_invoice: 0 }, // 无票 → 全额 500
      ],
    };
    const manager = makeManager();
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await service.create(dto as any, 1);
    expect(manager.save.mock.calls[0][1]).toMatchObject({
      currency: 'USD',
      shipped_qty: 500,
      goods_amount_tax: 1630, // 1130+500
      goods_amount_extax: 1500, // 1000 + 500(无票)
      cost_per_unit_extax: 3, // 1500/500
      gross_profit: 5500, // 7000 − 1500
    });
  });

  // UT-SLT-13: 出口退税进含退税净利、不进不含退税净利；均建立在正确基数(毛利−期间费用−财务费)之上
  it('UT-SLT-13 tax_refund into net_profit(含退税) only; base excludes finance fee bug', async () => {
    const dto = { order_id: 10, goods_amount_tax: 11300, receipt_usd: 2000, exchange_rate: 7, tax_refund: 800 };
    const manager = makeManager();
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await service.create(dto as any, 1);
    expect(manager.save.mock.calls[0][1]).toMatchObject({
      finance_fee: 980, // 14000×0.07
      net_profit_ex_refund: 3020, // (14000−10000) − 0 − 980
      net_profit: 3820, // 3020 + 800
    });
  });

  // UT-SLT-14: 无手工成本时自动从对账付款聚合总货款——仅已付款(PAID)计入(结算Q8)
  it('UT-SLT-14 auto-aggregates goods_amount_tax from PAID reconciliations (style fallback)', async () => {
    mockOrderRepo.findOne.mockResolvedValueOnce({ id: 10, style_no: 'V27.230', currency: 'CNY', deleted: 0 });
    mockReconcileRepo.find.mockResolvedValueOnce([
      { reconcile_no: 'DZ-1', total_amount: 11300, status: 'PAID', has_invoice: 1 },
      { reconcile_no: 'DZ-2', total_amount: 2260, status: 'PAID', has_invoice: 1 },
    ]); // 含税合计13560
    const dto = { order_id: 10, receipt_usd: 1000, exchange_rate: 7 };
    const manager = makeManager();
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await service.create(dto as any, 1);
    expect(manager.save.mock.calls[0][1]).toMatchObject({
      goods_amount_tax: 13560,
      goods_amount_extax: 12000, // 13560/1.13
      unpaid_goods_tax: 0,
      unpaid_count: 0,
    });
  });

  // UT-SLT-15: 已确认未付不计入总货款，单独落 unpaid_goods_tax/unpaid_count 灰显（结算Q8）
  it('UT-SLT-15 CONFIRMED-unpaid excluded from goods, tracked as unpaid greyout', async () => {
    mockOrderRepo.findOne.mockResolvedValueOnce({ id: 10, style_no: 'V27.230', currency: 'CNY', deleted: 0 });
    mockReconcileRepo.find.mockResolvedValueOnce([
      { reconcile_no: 'DZ-1', total_amount: 11300, status: 'PAID', has_invoice: 1 },
      { reconcile_no: 'DZ-2', total_amount: 2260, status: 'CONFIRMED', has_invoice: 1 }, // 未付
    ]);
    const dto = { order_id: 10, receipt_usd: 1000, exchange_rate: 7 };
    const manager = makeManager();
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await service.create(dto as any, 1);
    expect(manager.save.mock.calls[0][1]).toMatchObject({
      goods_amount_tax: 11300, // 仅 PAID
      goods_amount_extax: 10000,
      unpaid_goods_tax: 2260,
      unpaid_count: 1,
    });
    // 快照行两条均落库：未付行 included=0
    const costSave = manager.save.mock.calls.find((c: any[]) => c[0] === SettlementCost);
    expect(costSave[1]).toHaveLength(2);
    expect(costSave[1].find((r: any) => r.reconcile_no === 'DZ-2')).toMatchObject({ included: 0, pay_status: 'CONFIRMED', source: 'AUTO' });
  });

  // UT-SLT-16: 成本按【订单】聚合——有合同挂接时按 contract_id 圈对账，杜绝同款多订单重复背（结算Q1）
  it('UT-SLT-16 aggregates by order contracts (not style) when contracts exist', async () => {
    mockOrderRepo.findOne.mockResolvedValueOnce({ id: 10, style_no: 'V27.230', currency: 'CNY', deleted: 0 });
    mockContractRepo.find.mockResolvedValueOnce([{ id: 77 }, { id: 78 }]);
    mockReconcileRepo.find.mockResolvedValueOnce([
      { reconcile_no: 'DZ-9', total_amount: 5650, status: 'PAID', has_invoice: 1 },
    ]);
    const manager = makeManager();
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await service.create({ order_id: 10, receipt_usd: 100, exchange_rate: 7 } as any, 1);
    const where = mockReconcileRepo.find.mock.calls[0][0].where;
    expect(where.contract_id).toBeDefined(); // 圈定本订单合同
    expect(where.style_no).toBeUndefined();
    expect(manager.save.mock.calls[0][1]).toMatchObject({ goods_amount_tax: 5650, goods_amount_extax: 5000 });
  });

  // UT-SLT-03: confirm transitions DRAFT → CONFIRMED
  it('UT-SLT-03 confirm transitions DRAFT→CONFIRMED', async () => {
    const s = makeSettlement({ status: SettlementStatus.DRAFT, profit_ready: 1 });
    const manager = makeManager(s);
    manager.save.mockResolvedValue({ ...s, status: SettlementStatus.CONFIRMED });
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    const result = await service.confirm(1);
    expect(result.status).toBe(SettlementStatus.CONFIRMED);
  });

  // UT-SLT-04: confirm throws if already CONFIRMED
  it('UT-SLT-04 confirm throws BadRequest if already CONFIRMED', async () => {
    const s = makeSettlement({ status: SettlementStatus.CONFIRMED });
    const manager = makeManager(s);
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await expect(service.confirm(1)).rejects.toThrow(BadRequestException);
  });

  // UT-SLT-20: 必填闸门——收汇/汇率不齐(profit_ready=0)不可确认
  it('UT-SLT-20 confirm blocked while profit gate closed (missing receipt/rate)', async () => {
    const s = makeSettlement({ status: SettlementStatus.DRAFT, profit_ready: 0 });
    const manager = makeManager(s);
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await expect(service.confirm(1)).rejects.toThrow(BadRequestException);
  });

  // UT-SLT-05: addCost throws if not DRAFT
  it('UT-SLT-05 addCost throws BadRequest if not DRAFT', async () => {
    const s = makeSettlement({ status: SettlementStatus.CONFIRMED });
    const manager = makeManager(s);
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await expect(service.addCost(1, { cost_name: '运费', amount: 100 })).rejects.toThrow(BadRequestException);
  });

  // UT-SLT-06: addCost recompute —— 用结算单已存的收汇/汇率重算总货款与派生量
  it('UT-SLT-06 addCost recomputes goods total & derived from stored receipt/rate', async () => {
    const s = makeSettlement({ receipt_usd: 1000, exchange_rate: 1, shipped_qty: 0 });
    const manager = makeManager(s, { costs: [{ amount: 1130, has_invoice: 1 }], receipts: [] });
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await service.addCost(1, { cost_name: '面料', amount: 1130, has_invoice: 1 });
    const saveCall = manager.save.mock.calls.find((c: any[]) => c[0] === Settlement);
    expect(saveCall[1]).toMatchObject({
      goods_amount_tax: 1130,
      goods_amount_extax: 1000,
      settle_amount: 1000, // 1000×1
      gross_profit: 0, // 1000−1000
      finance_fee: 70, // 1000×0.07
      net_profit_ex_refund: -70, // 0−0−70
    });
  });

  // UT-SLT-07: remove throws if not DRAFT
  it('UT-SLT-07 remove throws BadRequest if not DRAFT', async () => {
    const s = makeSettlement({ status: SettlementStatus.CONFIRMED });
    const mgr = makeManager(s);
    mockDataSource.transaction.mockImplementationOnce(cb => cb(mgr));
    await expect(service.remove(1)).rejects.toThrow(BadRequestException);
    expect(mgr.save).not.toHaveBeenCalled();
  });

  it.each(['PARTIAL', 'RECEIVED', 'ESTIMATED'])('退税状态 %s 有实到记录时禁止删除草稿', async refund_status => {
    const mgr = makeManager(makeSettlement({ refund_status }));
    if (refund_status === 'ESTIMATED') mgr.query.mockResolvedValueOnce([{ id: 24 }]);
    mockDataSource.transaction.mockImplementationOnce(cb => cb(mgr));
    await expect(service.remove(1)).rejects.toThrow('本单已登记退税到账');
    expect(mgr.save).not.toHaveBeenCalled();
  });

  it('删除跨公司草稿时按当前公司锁单，并复核成本主体权限', async () => {
    const mgr = makeManager(makeSettlement({ company_id: 1, cost_company_id: 3, settlement_scope: 'CROSS_COMPANY' }));
    mockDataSource.transaction.mockImplementation(cb => cb(mgr));
    const remove = (ids: number[]) => withCompany(1, () => withSettlementAccess(new Set(ids), () => service.remove(1)));
    await expect(remove([1])).rejects.toThrow(ForbiddenException);
    expect(mgr.findOne).toHaveBeenCalledWith(Settlement, {
      where: { company_id: 1, id: 1, deleted: 0 }, lock: { mode: 'pessimistic_write' },
    });
    expect(mgr.save).not.toHaveBeenCalled();
    await remove([1, 3]);
    expect(mgr.save).toHaveBeenCalledWith(Settlement, expect.objectContaining({ deleted: 1 }));
  });

  // UT-SLT-08: remove logical-deletes DRAFT settlement
  it('UT-SLT-08 remove logical-deletes a DRAFT settlement', async () => {
    const s = makeSettlement({ status: SettlementStatus.DRAFT });
    const mgr = makeManager(s);
    mockDataSource.transaction.mockImplementationOnce(cb => cb(mgr));
    await service.remove(1);
    expect(mgr.save).toHaveBeenCalledWith(Settlement,expect.objectContaining({ deleted: 1 }));
  });

  // #76 F：结算单确认 / 红冲重开 / 删草稿 都要重算这张订单的「已结清」
  it('UT-SLT-76 confirm / reopen / remove 后重算订单已结清（按结算单的 order_id）', async () => {
    const isSettledCall = (c: any[]) => /FROM settlement WHERE deleted = 0 AND order_id IN/.test(c[0]) && c[1]?.[0] === 10;
    const confirmMgr = makeManager(makeSettlement({ status: SettlementStatus.DRAFT, profit_ready: 1 }));
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(confirmMgr));
    await service.confirm(1);
    expect(confirmMgr.query.mock.calls.some(isSettledCall)).toBe(true);

    const reopenMgr = makeManager(makeSettlement({ status: SettlementStatus.CONFIRMED, confirmed_at: new Date() }));
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(reopenMgr));
    await service.reopen(1, 1);
    expect(reopenMgr.query.mock.calls.some(isSettledCall)).toBe(true);

    const removeMgr = makeManager(makeSettlement({status: SettlementStatus.DRAFT,order_id:10}));
    mockDataSource.transaction.mockImplementationOnce(cb => cb(removeMgr));
    await service.remove(1);
    expect(removeMgr.query.mock.calls.some(isSettledCall)).toBe(true);
  });

  // UT-SLT-09: findOne throws NotFoundException for missing record  // UT-SLT-09: findOne throws NotFoundException for missing record
  it('UT-SLT-09 findOne throws NotFoundException for missing record', async () => {
    mockRepo.findOne.mockResolvedValue(null);
    await expect(service.findOne(99)).rejects.toThrow(NotFoundException);
  });

  // UT-SLT-10: addReceipt stores 逐笔收汇 and累计驱动结算金额重算
  it('UT-SLT-10 addReceipt stores receipt and accumulates receipt_usd', async () => {
    const s = makeSettlement({ status: SettlementStatus.DRAFT, exchange_rate: 7 });
    const manager = makeManager(s, { receipts: [{ amount: 5000 }], costs: [] });
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    const dto = { amount: 5000, receipt_date: '2024-03-01', remark: '首期回款' };
    await service.addReceipt(1, dto as any);
    const receiptSave = manager.save.mock.calls.find((c: any[]) => c[0] === SettlementReceipt);
    expect(receiptSave[1]).toMatchObject({ settlement_id: 1, amount: 5000 });
    const settleSave = manager.save.mock.calls.find((c: any[]) => c[0] === Settlement);
    expect(settleSave[1]).toMatchObject({ receipt_usd: 5000, settle_amount: 35000 }); // 5000×7
  });

  // UT-SLT-17: 逐笔收汇×各自汇率(结算Q2/Q13)——结算金额=Σ(金额×汇率)，头上汇率=加权平均
  it('UT-SLT-17 per-receipt rates: settle=Σ(amount×rate), header rate=weighted average', async () => {
    const s = makeSettlement({ status: SettlementStatus.DRAFT, exchange_rate: null });
    const manager = makeManager(s, {
      receipts: [
        { amount: 1000, exchange_rate: 7 },
        { amount: 500, exchange_rate: 7.2 },
      ],
      costs: [],
    });
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await service.addReceipt(1, { amount: 500, receipt_date: '2024-03-02', exchange_rate: 7.2 } as any);
    const settleSave = manager.save.mock.calls.find((c: any[]) => c[0] === Settlement);
    expect(settleSave[1]).toMatchObject({
      receipt_usd: 1500,
      settle_amount: 10600, // 1000×7 + 500×7.2
      exchange_rate: 7.0667, // 10600/1500 加权平均
      profit_ready: 1,
    });
  });

  // UT-SLT-18: 编辑通道(结算稿B/D断链修复)——草稿可回头补汇率/发票金额并联动重算
  it('UT-SLT-18 update backfills rate/invoice on DRAFT and recomputes', async () => {
    const s = makeSettlement({ status: SettlementStatus.DRAFT, receipt_usd: 2000, goods_amount_tax: 11300, goods_amount_extax: 10000 });
    const manager = makeManager(s, { receipts: [], costs: [] });
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await service.update(1, { exchange_rate: 7, invoice_amount_usd: 2500 } as any);
    const settleSave = manager.save.mock.calls.find((c: any[]) => c[0] === Settlement);
    expect(settleSave[1]).toMatchObject({
      exchange_rate: 7,
      invoice_amount_usd: 2500,
      settle_amount: 14000,
      gross_profit: 4000, // 14000−10000
      profit_ready: 1,
    });
  });

  // UT-SLT-19: 已有逐笔收汇时收汇总额只能由记录累计，禁止手工覆盖
  it('UT-SLT-19 update rejects manual receipt_usd when receipts exist', async () => {
    const s = makeSettlement({ status: SettlementStatus.DRAFT });
    const manager = makeManager(s, { receipts: [{ amount: 100 }] });
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await expect(service.update(1, { receipt_usd: 999 } as any)).rejects.toThrow(BadRequestException);
  });

  // UT-SLT-21: 刷新付款汇总——重取出货件数 + AUTO 快照行整组重建（结算稿D）
  it('UT-SLT-21 refreshCost resyncs shipped_qty and rebuilds AUTO snapshot rows', async () => {
    const s = makeSettlement({ status: SettlementStatus.DRAFT, order_id: 10, receipt_usd: 1000, exchange_rate: 7 });
    const order = { id: 10, style_no: 'V27.230', deleted: 0 };
    // B084 后对账单从事务 manager 取（按款号兜底：无合同）
    const manager = makeManager(s, {
      order, shipments: [{ qty: 60 }, { qty: 40 }], costs: [], receipts: [],
      recons: [{ reconcile_no: 'DZ-3', total_amount: 1130, status: 'PAID', has_invoice: 1 }],
    });
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await service.refreshCost(1);
    expect(manager.delete).toHaveBeenCalledWith(SettlementCost, { settlement_id: 1, source: 'AUTO' });
    const settleSave = manager.save.mock.calls.find((c: any[]) => c[0] === Settlement);
    expect(settleSave[1]).toMatchObject({
      shipped_qty: 100,
      goods_amount_tax: 1130,
      goods_amount_extax: 1000,
    });
  });

  // ===== 2026-09-20 审查 =====
  describe('B084 刷新付款汇总：事务内聚合一律走 manager，不再从连接池借第二条连接', () => {
    it('对账/合同/工厂/费用明细/同款订单/出货全部经 manager.find，注入仓储一次都不碰；实发数 SQL 走 manager.query', async () => {
      const s = makeSettlement({ status: SettlementStatus.DRAFT, order_id: 10 });
      const order = { id: 10, style_no: 'V27.230', deleted: 0 };
      const manager = makeManager(s, {
        order,
        contracts: [{ id: 77 }],
        recons: [{ id: 5, reconcile_no: 'DZ-5', total_amount: 2260, status: 'PAID', has_invoice: 1, factory_id: 9 }],
        factories: [{ id: 9, name: '甲厂', short_name: '甲' }],
        orders: [{ id: 10 }],
      });
      mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
      await service.refreshCost(1);
      const found = manager.find.mock.calls.map((c: any[]) => c[0]);
      for (const e of [Contract, Reconciliation, Factory, OrderMain, OrderShipment]) expect(found).toContain(e);
      expect(manager.query).toHaveBeenCalledWith(expect.stringContaining('reconciliation_shipment'), [[5]]);
      expect(mockContractRepo.find).not.toHaveBeenCalled();
      expect(mockReconcileRepo.find).not.toHaveBeenCalled();
      expect(mockFactoryRepo.find).not.toHaveBeenCalled();
      expect(mockOrderRepo.find).not.toHaveBeenCalled();
      expect(mockShipmentRepo.find).not.toHaveBeenCalled();
      expect(mockDataSource.query).not.toHaveBeenCalled();
      const settleSave = manager.save.mock.calls.find((c: any[]) => c[0] === Settlement);
      expect(settleSave[1]).toMatchObject({ goods_amount_tax: 2260, goods_amount_extax: 2000 });
      const costSave = manager.save.mock.calls.find((c: any[]) => c[0] === SettlementCost);
      expect(costSave[1][0]).toMatchObject({ reconcile_no: 'DZ-5', supplier_name: '甲', source: 'AUTO' });
    });

    it('建单/预览在事务外，仍用注入仓储（行为不变）', async () => {
      mockContractRepo.find.mockResolvedValueOnce([{ id: 54 }]);
      mockReconcileRepo.find.mockResolvedValueOnce([{ id: 1, reconcile_no: 'DZ-1', total_amount: 1130, status: 'PAID', has_invoice: 1 }]);
      const res: any = await service.previewCosts(10);
      expect(res.paid_tax).toBe(1130);
      expect(mockDataSource.query).toHaveBeenCalledWith(expect.stringContaining('reconciliation_shipment'), [[1]]);
    });
  });

  describe('B085 刷新付款汇总不覆盖人工定过的期间费用', () => {
    const arm = (s: any, changeLogs: any[]) => {
      const manager = makeManager(s, {
        order: { id: 10, style_no: 'V27.230', deleted: 0 },
        recons: [], changeLogs,
      });
      mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
      return manager;
    };

    it('财务手填过运杂费 8000（change_log 有 freight_fee 痕）→ 刷新后 8000 保留；其余三项仍按归集值（此处归集为 0）刷新', async () => {
      const s = makeSettlement({ status: SettlementStatus.DRAFT, order_id: 10, freight_fee: 8000, express_fee: 300, sample_fee: 0, other_fee: 50 });
      const manager = arm(s, [{ field: 'freight_fee', old_value: '0', new_value: '8000' }]);
      await service.refreshCost(1);
      const settleSave = manager.save.mock.calls.find((c: any[]) => c[0] === Settlement);
      expect(settleSave[1]).toMatchObject({ freight_fee: 8000, express_fee: 0, sample_fee: 0, other_fee: 0 });
      // 只按这四个字段查留痕，不受 RECALC/REOPEN 等事件行数量影响
      const logQuery = manager.find.mock.calls.find((c: any[]) => c[0] === ChangeLog);
      expect(logQuery[1].where).toMatchObject({ biz_type: 'SETTLEMENT', biz_id: 1 });
    });

    it('没有任何手填痕迹 → 四项照旧全部按归集值刷新（L7-③：作废对账单的费用要能清掉）', async () => {
      const s = makeSettlement({ status: SettlementStatus.DRAFT, order_id: 10, freight_fee: 8000, express_fee: 300 });
      const manager = arm(s, []);
      await service.refreshCost(1);
      const settleSave = manager.save.mock.calls.find((c: any[]) => c[0] === Settlement);
      expect(settleSave[1]).toMatchObject({ freight_fee: 0, express_fee: 0, sample_fee: 0, other_fee: 0 });
    });

    // 2026-09-22 复查：库里读出 "0.0000"、页面回传 0，按字符串比每次编辑都给四项费用留「改过」的痕 → 从此不再随对账刷新
    it('只改备注、四项费用原样回传（库里是 "0.0000"/"300.0000" 字符串）→ 不留费用痕', async () => {
      const s = makeSettlement({ status: SettlementStatus.DRAFT, freight_fee: '0.0000', express_fee: '300.0000', sample_fee: '0.0000', other_fee: '0.0000', exchange_rate: '7.1000' });
      const manager = makeManager(s, { receipts: [], costs: [] });
      mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
      await service.update(1, { description: '补备注', freight_fee: 0, express_fee: 300, sample_fee: 0, other_fee: 0, exchange_rate: 7.1 } as any, 7);
      const diffs: any[] = mockChangeLogDep.record.mock.calls.at(-1)![2];
      const changed = diffs.filter((d) => String(d.old ?? '') !== String(d.new ?? ''));
      expect(changed).toEqual([]);
    });

    it('真改了运杂费 → 留痕，且记的是数值', async () => {
      const s = makeSettlement({ status: SettlementStatus.DRAFT, freight_fee: '0.0000' });
      const manager = makeManager(s, { receipts: [], costs: [] });
      mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
      await service.update(1, { freight_fee: 800 } as any, 7);
      const diffs: any[] = mockChangeLogDep.record.mock.calls.at(-1)![2];
      expect(diffs.find((d) => d.field === 'freight_fee')).toEqual({ field: 'freight_fee', old: 0, new: 800 });
    });

    it('旧版本留下的「0.0000→0」假痕不算人工改过，刷新照常按归集值覆盖', async () => {
      const s = makeSettlement({ status: SettlementStatus.DRAFT, order_id: 10, freight_fee: 8000, express_fee: 300 });
      const manager = arm(s, [
        { field: 'freight_fee', old_value: '0.0000', new_value: '0' },
        { field: 'express_fee', old_value: '300.0000', new_value: '300' },
      ]);
      await service.refreshCost(1);
      const settleSave = manager.save.mock.calls.find((c: any[]) => c[0] === Settlement);
      expect(settleSave[1]).toMatchObject({ freight_fee: 0, express_fee: 0 });
    });

    it('建单时手填的期间费用留痕（字段名=列名），刷新据此认出是人工定的', async () => {
      const manager = makeManager();
      mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
      await service.create({ order_id: 10, freight_fee: 8000, other_fee: 0 } as any, 7);
      expect(mockChangeLogDep.record).toHaveBeenCalledWith('SETTLEMENT', 1,
        [{ field: 'freight_fee', new: 8000 }, { field: 'other_fee', new: 0 }], 7);
    });

    it('建单没填期间费用（走归集）→ 不留痕，刷新时仍可覆盖', async () => {
      const manager = makeManager();
      mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
      await service.create({ order_id: 10, receipt_usd: 100 } as any, 7);
      expect(mockChangeLogDep.record).not.toHaveBeenCalled();
    });
  });

  describe('B020 加成本行：建单直录的总货款不能被第一行成本整个换掉', () => {
    it('无成本行且总货款 50 万 → 先落一条「总货款（建单录入）」手工行，再加运费 1000；Σ行 = 501000', async () => {
      const s = makeSettlement({ status: SettlementStatus.DRAFT, goods_amount_tax: 500000, goods_amount_extax: 442477.8761, receipt_usd: 100000, exchange_rate: 7 });
      // 第一次 find 是「加行前」（空），之后是「加行后」（两行）
      const manager = makeManager(s, { receipts: [] });
      manager.find.mockImplementation((entity: any) => {
        if (entity === SettlementReceipt) return Promise.resolve([]);
        if (entity !== SettlementCost) return Promise.resolve([]);
        const saved = manager.save.mock.calls.filter((c: any[]) => c[0] === SettlementCost).map((c: any[]) => c[1]);
        return Promise.resolve(saved);
      });
      mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
      await service.addCost(1, { cost_name: '运费', amount: 1000, has_invoice: 1 });
      const costSaves = manager.save.mock.calls.filter((c: any[]) => c[0] === SettlementCost).map((c: any[]) => c[1]);
      expect(costSaves).toHaveLength(2);
      expect(costSaves[0]).toMatchObject({ cost_name: '总货款（建单录入）', amount: 500000, has_invoice: 1, tax_rate: 13, source: 'MANUAL', included: 1 });
      expect(costSaves[1]).toMatchObject({ cost_name: '运费', amount: 1000 });
      const settleSave = manager.save.mock.calls.find((c: any[]) => c[0] === Settlement);
      expect(settleSave[1].goods_amount_tax).toBe(501000);           // 而不是 1000
      expect(settleSave[1].goods_amount_extax).toBeCloseTo(501000 / 1.13, 2);
    });

    it('已有成本行（自动聚合/手工）→ 不再另落底数行，Σ行照旧', async () => {
      const s = makeSettlement({ status: SettlementStatus.DRAFT, goods_amount_tax: 1130 });
      const manager = makeManager(s, { costs: [{ amount: 1130, has_invoice: 1, source: 'AUTO', included: 1 }, { amount: 1000, has_invoice: 1 }], receipts: [] });
      mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
      await service.addCost(1, { cost_name: '运费', amount: 1000 });
      const costSaves = manager.save.mock.calls.filter((c: any[]) => c[0] === SettlementCost);
      expect(costSaves).toHaveLength(1);
      expect(costSaves[0][1].cost_name).toBe('运费');
    });

    it('无成本行且总货款为 0（自动聚合一条对账都没有）→ 不落底数行', async () => {
      const s = makeSettlement({ status: SettlementStatus.DRAFT, goods_amount_tax: 0 });
      const manager = makeManager(s, { costs: [], receipts: [] });
      mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
      await service.addCost(1, { cost_name: '运费', amount: 1000 });
      expect(manager.save.mock.calls.filter((c: any[]) => c[0] === SettlementCost)).toHaveLength(1);
    });
  });

  it('B083 实发数聚合 SQL 报错不再被吞掉：建单/预览直接失败，而不是生成一张数量单价全空的单', async () => {
    mockContractRepo.find.mockResolvedValueOnce([{ id: 54 }]);
    mockReconcileRepo.find.mockResolvedValueOnce([{ id: 1, reconcile_no: 'DZ-1', total_amount: 1130, status: 'PAID', has_invoice: 1 }]);
    mockDataSource.query.mockRejectedValueOnce(new Error("Table 'reconciliation_shipment' doesn't exist"));
    await expect(service.previewCosts(10)).rejects.toThrow(/reconciliation_shipment/);
  });

  describe('B115 编辑结算单：null=清空（undefined=不改）', () => {
    it('运杂费/退税传 null → 落 0；汇率传 null → 落 null；没传的字段不动', async () => {
      const s = makeSettlement({ status: SettlementStatus.DRAFT, freight_fee: 8000, tax_refund: 500, exchange_rate: 7, express_fee: 300, receipt_usd: 100 });
      const manager = makeManager(s, { receipts: [], costs: [] });
      mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
      await service.update(1, { freight_fee: null, tax_refund: null, exchange_rate: null } as any);
      const settleSave = manager.save.mock.calls.find((c: any[]) => c[0] === Settlement);
      expect(settleSave[1]).toMatchObject({ freight_fee: 0, tax_refund: 0, exchange_rate: null, express_fee: 300 });
      expect(settleSave[1].profit_ready).toBe(0); // 汇率清掉后利润闸门关上
    });

    it('已有逐笔收汇时 receipt_usd 传 null 同样被拒（清空也是覆盖）', async () => {
      const s = makeSettlement({ status: SettlementStatus.DRAFT });
      const manager = makeManager(s, { receipts: [{ amount: 100 }] });
      mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
      await expect(service.update(1, { receipt_usd: null } as any)).rejects.toThrow(BadRequestException);
    });
  });

  it('B122 详情回查源订单带 deleted:0，已删订单不再带出单号', async () => {
    mockRepo.findOne.mockResolvedValue(makeSettlement({ order_id: 10 }));
    mockOrderRepo.findOne.mockResolvedValue({ id: 10, order_no: 'SO-DELETED', deleted: 1 });
    await service.findOne(1);
    expect(mockOrderRepo.findOne).toHaveBeenLastCalledWith({ where: { id: 10, deleted: 0 } });
  });

  it('B136 历史成本行税率 -100 不再除以 0 写出 Infinity：除数不正按不换算处理', async () => {
    const s = makeSettlement({ status: SettlementStatus.DRAFT, receipt_usd: 100, exchange_rate: 7 });
    const manager = makeManager(s, { costs: [{ amount: 1000, has_invoice: 1, tax_rate: -100 }, { amount: 1130, has_invoice: 1, tax_rate: 13 }], receipts: [] });
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await service.addCost(1, { cost_name: 'x', amount: 1130 });
    const settleSave = manager.save.mock.calls.find((c: any[]) => c[0] === Settlement);
    expect(Number.isFinite(settleSave[1].goods_amount_extax)).toBe(true);
    expect(settleSave[1].goods_amount_extax).toBe(2000); // 1000（不换算）+ 1000
  });

  // ── 关联单据（单据间跳转）：详情带出上游单据号 ──

  // UT-SLT-22: 详情带出源订单号（chip 显示单据号而非裸 ID）
  it('UT-SLT-22 findOne returns order_no of the source order', async () => {
    mockRepo.findOne.mockResolvedValue(makeSettlement({ order_id: 10 }));
    mockOrderRepo.findOne.mockResolvedValue({ id: 10, order_no: 'SO2024010100001', deleted: 0 });
    const res: any = await service.findOne(1);
    expect(res.order_no).toBe('SO2024010100001');
  });

  // UT-SLT-23: 源订单已删 → order_no 降级 null，详情不 500
  it('UT-SLT-23 findOne degrades order_no to null when the source order is gone', async () => {
    mockRepo.findOne.mockResolvedValue(makeSettlement({ order_id: 10 }));
    mockOrderRepo.findOne.mockResolvedValue(null);
    const res: any = await service.findOne(1);
    expect(res.order_no).toBeNull();
  });

  // UT-SLT-24: 期间费用归集读实体 expense_name 正确分列（M1 回归：误读 item_name/fee_name 恒落 other）；
  // 且明细行须圈定 CONFIRMED/PAID 且未删母单（M2 同口径，防软删孤儿行混入）
  it('UT-SLT-24 aggregates period expenses by expense_name keywords into four buckets', async () => {
    mockReconcileRepo.find.mockResolvedValueOnce([
      { id: 55, total_amount: 300, status: 'PAID', description: '季度杂费' },
    ]);
    mockExpenseItemRepo.find.mockResolvedValueOnce([
      { reconcile_id: 55, expense_name: '货代拖运费', amount: 100, style_no: 'V27.230' },
      { reconcile_id: 55, expense_name: '快邮费', amount: 60, style_no: 'V27.230' },
      { reconcile_id: 55, expense_name: '打样费', amount: 40, style_no: 'V27.230' },
    ]);
    const dto = { order_id: 10, goods_amount_tax: 1130, receipt_usd: 100, exchange_rate: 7 };
    const manager = makeManager();
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await service.create(dto as any, 1);
    // 明细行按母单圈定查询（M2：与母单 status/deleted 过滤同口径）
    const itemWhere = mockExpenseItemRepo.find.mock.calls[0][0].where;
    expect(itemWhere.style_no).toBe('V27.230');
    expect(itemWhere.reconcile_id).toBeDefined();
    expect(manager.save.mock.calls[0][1]).toMatchObject({
      freight_fee: 100, // 运杂关键词入运杂列（修复前恒 0 全堆 other）
      express_fee: 60, // 快邮
      sample_fee: 40, // 打样
      other_fee: 100, // 头合计300−行合计200 的整单差额按首单描述兜底入其它
    });
  });


  // ——— #91 建单前预览自动聚合的成本（King：「选了款号 下面啥都没有」）———
  describe('previewCosts', () => {
    // 这一组会把 contract/reconcile 仓储的返回值改成非空；不复位会漏给同文件其它用例
    // （实测：不加这段，全量跑挂 12 条）
    afterEach(() => {
      mockContractRepo.find.mockResolvedValue([]);
      mockReconcileRepo.find.mockResolvedValue([]);
      mockOrderRepo.findOne.mockResolvedValue({ id: 10, style_no: 'V27.230', currency: 'USD', deleted: 0 });
    });

    const recon = (over: any = {}) => ({
      id: 1, reconcile_no: 'DZ-M26DWCP087-001', factory_id: 5, total_amount: 5241.8,
      tax_rate: 13, has_invoice: 1, status: ReconciliationStatus.PAID, deleted: 0, ...over,
    });

    it('UT-PREV-01 把该订单会聚合成的对账行原样列出来', async () => {
      mockContractRepo.find.mockResolvedValue([{ id: 54 }]);
      mockReconcileRepo.find.mockResolvedValue([recon(), recon({ id: 2, reconcile_no: 'DZ-002', total_amount: 4394 })]);
      const res: any = await service.previewCosts(10);
      expect(res.rows).toHaveLength(2);
      expect(res.rows[0]).toMatchObject({ cost_name: '对账 DZ-M26DWCP087-001', amount: 5241.8 });
    });

    it('UT-PREV-02 已确认未付的单独算，不混进成本——口径与保存时完全一致', async () => {
      mockContractRepo.find.mockResolvedValue([{ id: 54 }]);
      mockReconcileRepo.find.mockResolvedValue([
        recon({ total_amount: 1000, status: ReconciliationStatus.PAID }),
        recon({ id: 2, reconcile_no: 'DZ-002', total_amount: 500, status: ReconciliationStatus.CONFIRMED }),
      ]);
      const res: any = await service.previewCosts(10);
      expect(res.paid_tax).toBe(1000);
      expect(res.unpaid_tax).toBe(500);
      expect(res.unpaid_count).toBe(1);
    });

    it('UT-PREV-03 一条对账都没有时给空列表，让界面能说清「为什么是空的」', async () => {
      mockContractRepo.find.mockResolvedValue([]);
      mockReconcileRepo.find.mockResolvedValue([]);
      const res: any = await service.previewCosts(10);
      expect(res.rows).toEqual([]);
      expect(res.paid_tax).toBe(0);
    });

    it('UT-PREV-04 带出订单币种，建单时按它显示货币符号（#90）', async () => {
      mockContractRepo.find.mockResolvedValue([]);
      mockReconcileRepo.find.mockResolvedValue([]);
      const res: any = await service.previewCosts(10);
      expect(res.currency).toBe('USD');
      expect(res.style_no).toBe('V27.230');
    });

    it('UT-PREV-05 订单不存在直接 404，不返回一份空预览让人以为没成本', async () => {
      mockOrderRepo.findOne.mockResolvedValueOnce(null);
      await expect(service.previewCosts(999)).rejects.toThrow(NotFoundException);
    });
  });

  describe('跨水单分片撤销：reverseRefundEntryInTx 状态回退', () => {
    it('删除最后一片 complete=true 后仍有 complete=false 分片 → 回退 PARTIAL，税额按剩余分片重算', async () => {
      const s = makeSettlement({
        refund_status: 'RECEIVED', refund_estimate: 0, tax_refund: 100.01,
        net_profit_ex_refund: 50, net_profit: 150.01, profit_ready: 1,
      });
      const manager = makeManager(s);
      manager.query = jest.fn(async (sql: string) => {
        if (sql.includes('SELECT amount,complete FROM settlement_refund_entry')) {
          return [{ amount: '33.33', complete: 0 }];
        }
        return [];
      });
      await service.reverseRefundEntryInTx(manager as any, 1, 'tax-match-2-100', 7);
      expect(manager.query).toHaveBeenCalledWith(
        'DELETE FROM settlement_refund_entry WHERE settlement_id=? AND request_key=?', [1, 'tax-match-2-100']);
      const saved = manager.save.mock.calls.find((call: any[]) => call[0] === Settlement)![1];
      expect(saved.refund_status).toBe('PARTIAL');
      expect(saved.tax_refund).toBe(33.33);
      expect(saved.net_profit).toBe(83.33);
    });

    it('删除唯一分片后无剩余记录 → 回退 ESTIMATED 并按 refund_estimate 恢复预估税额', async () => {
      const s = makeSettlement({
        refund_status: 'RECEIVED', refund_estimate: 88.88, tax_refund: 100.01,
        net_profit_ex_refund: 50, net_profit: 150.01, profit_ready: 1,
      });
      const manager = makeManager(s);
      manager.query = jest.fn(async () => []);
      await service.reverseRefundEntryInTx(manager as any, 1, 'tax-match-2-100', 7);
      const saved = manager.save.mock.calls.find((call: any[]) => call[0] === Settlement)![1];
      expect(saved.refund_status).toBe('ESTIMATED');
      expect(saved.tax_refund).toBe(88.88);
    });

    it('结算单已核定最终净利时拦截，不删除退税记录', async () => {
      const s = makeSettlement({ profit_reviewed_at: new Date(), refund_status: 'RECEIVED' });
      const manager = makeManager(s);
      manager.query = jest.fn(async () => []);
      await expect(service.reverseRefundEntryInTx(manager as any, 1, 'tax-match-2-100', 7))
        .rejects.toThrow('已核定最终净利');
      expect(manager.query).not.toHaveBeenCalledWith(expect.stringContaining('DELETE FROM settlement_refund_entry'), expect.anything());
    });
  });
});
