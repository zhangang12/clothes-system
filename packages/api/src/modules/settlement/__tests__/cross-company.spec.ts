import {shareCents} from '../cross-company';
it('按票分摊，尾差归最后一款，退税不多记一分',()=>{
  expect([0,1,2].map(i=>shareCents(100,[1,1,1],i))).toEqual([33,33,34]);
  expect([0,1].map(i=>shareCents(2042495,[1980000,678040],i))).toEqual([1521475,521020]);
});
import 'reflect-metadata';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SettlementStatus, UserRole } from '@i9/types';
import { withCompany } from '../../../common/company-scope';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { SettlementController } from '../settlement.controller';
import { SettlementService } from '../settlement.service';
import { Settlement } from '../settlement.entity';
import { SettlementCost } from '../settlement-cost.entity';
import { OrderMain } from '../../order/order-main.entity';
import {
  canAccessCrossCompany, loadCrossCompanySnapshot, matchInternalProfile, possibleInternalProfile, normalizeCompanyName,
} from '../cross-company';

import { defaultGrantCompanies, financePair, settlementGrants, withSettlementAccess } from '../settlement-access';

function withGrants<T>(action: () => T) {
  return withCompany(1, () => withSettlementAccess(new Set([1, 2, 3]), action));
}

describe('合并结算按账号授权', () => {
  it('财务只匹配两家指定的公司全称，第三家公司、重名或缺失均不扩大范围', () => {
    expect(financePair([...PROFILES, { id: 3, name: '新达泰供应商' }])).toEqual([1, 2]);
    expect(financePair([PROFILES[0]])).toEqual([]);
    expect(financePair([...PROFILES, { ...PROFILES[0], id: 4 }])).toEqual([]);
  });

  it('不以可切换的公司数量代替双主体授权，仅接受有效的授权主体', () => {
    expect(settlementGrants('ADMIN', [1, 2]).size).toBe(0);
    expect(settlementGrants('FINANCE', [1, 2], 'bad').size).toBe(0);
    expect(settlementGrants('BUSINESS', [1, 2], '[1,2]').size).toBe(0);
    expect([...settlementGrants('FINANCE', [1, 2], '[1,3]')]).toEqual([1]);
    expect([...settlementGrants('SUPERVISOR', [1, 2, 3], '[1,2]')]).toEqual([1, 2]);
  });

  it('未配置账号授权时：默认两公司全称优先；全称未匹配时不开放其他主体，业务角色仍无权限', () => {
    expect(defaultGrantCompanies('ADMIN', PROFILES)).toEqual([1, 2]);
    expect(defaultGrantCompanies('FINANCE', PROFILES)).toEqual([1, 2]);
    expect(defaultGrantCompanies('SUPERVISOR', PROFILES)).toEqual([1, 2]);
    expect(defaultGrantCompanies('FINANCE', [PROFILES[0], { id: 3, name: '其他公司' }])).toEqual([]);
    expect(defaultGrantCompanies('ADMIN', [])).toEqual([]);
    expect(defaultGrantCompanies('BUSINESS', PROFILES)).toEqual([]);
  });
  it('未进入授权上下文的调用不得跨主体查询', async () => {
    const { service } = makeService();
    await expect(withCompany(1, () => service.crossCompanyPreview(100, 2, UserRole.FINANCE)))
      .rejects.toBeInstanceOf(ForbiddenException);
  });
});

// =============================================================================
// 跨公司合并结算基准：南京达泰（出口/收汇/退税） + 江苏滔远（面辅料/加工）
// =============================================================================
const PROFILES = [
  { id: 1, name: '南京达泰服装有限公司', short_name: '达泰', tax_no: '91320102593536520X' },
  { id: 2, name: '江苏滔远体育户外用品有限公司', short_name: '滔远', tax_no: '91320707MAD2WKC75Y' },
];

const CONTRACTS = [
  {
    id: 10, contract_no: 'HT-INT-001', type: 'PROCESS', total_amount: '50000.00', company_id: 1,
    factory_id: 9, order_id: 100, style_nos: 'I27.230.03929', status: 'ACTIVE',
    supplier_name: '江苏滔远体育户外用品有限公司', supplier_short_name: '滔远', supplier_tax_no: '91320707MAD2WKC75Y',
  },
  {
    id: 11, contract_no: 'HT-MAT-001', type: 'MATERIAL', total_amount: '221299.35', company_id: 2,
    factory_id: 20, order_id: 100, style_nos: 'I27.230.03929', status: 'ACTIVE',
    supplier_name: '杭州面料有限公司', supplier_short_name: '杭州面料', supplier_tax_no: 'EXTERNAL-MAT',
  },
  {
    id: 12, contract_no: 'HT-PROC-001', type: 'PROCESS', total_amount: '158585.00', company_id: 2,
    factory_id: 21, order_id: 100, style_nos: 'I27.230.03929', status: 'ACTIVE',
    supplier_name: '苏州加工厂', supplier_short_name: '苏州加工', supplier_tax_no: 'EXTERNAL-PROC',
  },
];

const RECONCILIATIONS = [
  {
    id: 100, reconcile_no: 'DZ-INT-001', contract_id: 10, type: 'CONTRACT', status: 'PAID',
    total_amount: '50000.00', tax_rate: '13.00', has_invoice: 1, company_id: 1,
    style_no: 'I27.230.03929', invoice_no: 'FP-INT', description: '内部加工', qty: '0',
    supplier_name: '江苏滔远体育户外用品有限公司', supplier_short_name: '滔远',
    supplier_tax_no: '91320707MAD2WKC75Y', contract_no: 'HT-INT-001',
  },
  {
    id: 101, reconcile_no: 'DZ-MAT-001', contract_id: 11, type: 'CONTRACT', status: 'PAID',
    total_amount: '221299.35', tax_rate: '13.00', has_invoice: 1, company_id: 2,
    style_no: 'I27.230.03929', invoice_no: 'FP-MAT', description: '面辅料对账', qty: '0',
    supplier_name: '杭州面料有限公司', supplier_short_name: '杭州面料',
    supplier_tax_no: 'EXTERNAL-MAT', contract_no: 'HT-MAT-001',
  },
  {
    id: 102, reconcile_no: 'DZ-PROC-001', contract_id: 12, type: 'CONTRACT', status: 'PAID',
    total_amount: '158585.00', tax_rate: '13.00', has_invoice: 1, company_id: 2,
    style_no: 'I27.230.03929', invoice_no: 'FP-PROC', description: '加工费对账', qty: '0',
    supplier_name: '苏州加工厂', supplier_short_name: '苏州加工',
    supplier_tax_no: 'EXTERNAL-PROC', contract_no: 'HT-PROC-001',
  },
  {
    id: 103, reconcile_no: 'DZ-UNPAID-001', contract_id: 11, type: 'CONTRACT', status: 'CONFIRMED',
    total_amount: '10000.00', tax_rate: '13.00', has_invoice: 1, company_id: 2,
    style_no: 'I27.230.03929', invoice_no: 'FP-UNPAID', description: '未付面辅料', qty: '0',
    supplier_name: '杭州面料有限公司', supplier_short_name: '杭州面料',
    supplier_tax_no: 'EXTERNAL-MAT', contract_no: 'HT-MAT-001',
  },
];

const EXTERNAL_FEES = [
  {
    id: 201, reconcile_no: 'DZ-FEE-001', status: 'PAID', total_amount: '3000.00', tax_rate: '6.00',
    has_invoice: 0, company_id: 2, style_no: 'I27.230.03929', description: '拖车费', sub_type: 'EXPENSE',
    supplier_name: '货代公司', supplier_short_name: '货代', supplier_tax_no: 'EXT-FEE',
  },
  {
    id: 202, reconcile_no: 'DZ-FEE-INT', status: 'PAID', total_amount: '1000.00', tax_rate: null,
    has_invoice: 0, company_id: 1, style_no: 'I27.230.03929', description: '内部运输', sub_type: 'EXPENSE',
    supplier_name: '江苏滔远体育户外用品有限公司', supplier_short_name: '滔远',
    supplier_tax_no: '91320707MAD2WKC75Y',
  },
];

const PAYMENTS = [
  {
    id: 301, pr_no: 'PR-INT-001', type: 'CONTRACT', contract_id: 10, reconcile_id: 100,
    amount: '50000.00', prepay_offset: '0.00', actual_pay: '50000.00', paid_total: '50000.00',
    approval_status: 'PAID', company_id: 1, factory_name: '江苏滔远体育户外用品有限公司',
    factory_short_name: '滔远', factory_tax_no: '91320707MAD2WKC75Y',
  },
  {
    id: 302, pr_no: 'PR-MAT-001', type: 'CONTRACT', contract_id: 11, reconcile_id: 101,
    amount: '221299.35', prepay_offset: '0.00', actual_pay: '221299.35', paid_total: '221299.35',
    approval_status: 'PAID', company_id: 2, factory_name: '杭州面料有限公司',
    factory_short_name: '杭州面料', factory_tax_no: 'EXTERNAL-MAT',
  },
];

const INVOICES = [{
  id: 7, invoice_no: 'S26DTX0108', total_amount: '61856.75', currency: 'USD', invoice_date: '2026-11-20',
  company_id: 1, receipt_total: '59940.09', conversion_total: '59940.09', available_cny: '400000.00',
  confirmed_fee: '1916.66', order_amount: '61856.75',
}];
const RECEIPTS = [{
  id: 501, invoice_id: 7, invoice_no: 'S26DTX0108', amount: '59940.09', receipt_date: '2026-12-01',
  exchange_rate: '7.10', conversion_amount: '59940.09', conversion_rate: '7.10',
  available_cny: '400000.00', slip_url: null,
}];
const RECEIPT_FEES = [{
  id: 601, invoice_id: 7, invoice_no: 'S26DTX0108', receipt_id: 501, fee_type: 'DISCOUNT',
  amount: '1916.66', payer: 'COMPANY', status: 'CONFIRMED', receipt_date: '2026-12-01',
}];
const REFUND_MATCHES = [{
  id: 701, contract_no: 'S26DTX0108', bank_statement_id: 1, matched_amount: '47372.34',
  invoice_tax_total: '47372.35', diff_amount: '-0.01', settlement_synced: 1,
  bank_serial_no: 'BANK-001', tx_date: '2026-12-09',
}];
const TAX_INVOICES = [{
  id: 801, invoice_no: '26322000010268210191', line_seq: 1, contract_no: 'S26DTX0108',
  seller_name: '江苏滔远体育户外用品有限公司', seller_tax_no: '91320707MAD2WKC75Y',
  buyer_name: '南京达泰服装有限公司', buyer_tax_no: '91320102593536520X',
  goods_name: '成衣', quantity: 4525, amount: '364402.65', tax_rate: '13.00',
  tax_amount: '47372.35', total_amount: '411775.00', refundable_amount: '47372.35',
  invoice_status: '正常', is_positive: 1, issue_date: '2026-12-07',
}];

function snapshotQuery(sql: string): any[] {
  if (sql.includes('FROM company_profile')) return PROFILES;
  if (sql.includes('FROM contract c')) return CONTRACTS;
  if (sql.includes('FROM reconciliation r') && sql.includes("r.type='CONTRACT'")) return RECONCILIATIONS;
  if (sql.includes('FROM reconciliation r') && sql.includes("r.type='NO_CONTRACT'")) return EXTERNAL_FEES;
  if (sql.includes('FROM reconciliation_expense_item')) return [];
  if (sql.includes('FROM payment_request pr')) return PAYMENTS;
  if (sql.includes('FROM export_invoice e') && sql.includes('GROUP BY e.id')) return INVOICES;
  if (sql.includes('FROM invoice_receipt r')) return RECEIPTS;
  if (sql.includes('FROM invoice_receipt_fee f')) return RECEIPT_FEES;
  if (sql.includes('FROM export_tax_refund_match')) return REFUND_MATCHES;
  if (sql.includes('FROM export_tax_invoice_line')) return TAX_INVOICES;
  return [];
}

const ORDER = {
  id: 100, order_no: 'O-20260901-001', style_no: 'I27.230.03929', currency: 'USD',
  company_id: 1, qty_total: 4525, middleman_name: '客户',
};

function makeSnapshotManager() {
  return { query: jest.fn(async (sql: string) => snapshotQuery(sql)) };
}

function makeService() {
  const repo = { findOne: jest.fn(), find: jest.fn(), findAndCount: jest.fn() };
  const costRepo = { find: jest.fn().mockResolvedValue([]), save: jest.fn(), create: jest.fn() };
  const receiptRepo = { find: jest.fn().mockResolvedValue([]) };
  const orderRepo = { findOne: jest.fn().mockResolvedValue(ORDER), find: jest.fn() };
  const shipmentRepo = { find: jest.fn().mockResolvedValue([]) };
  const contractRepo = { find: jest.fn() };
  const factoryRepo = { find: jest.fn() };
  const reconcileRepo = { find: jest.fn() };
  const expenseRepo = { find: jest.fn() };
  const numbering = { nextWithSegment: jest.fn(async () => 'JS-I27.230.03929-001') };
  const config = { getNumber: jest.fn(async (_key: string, fallback: number) => fallback) };
  const changeLog = { record: jest.fn(async () => undefined), list: jest.fn() };
  const exportInvoice = { allocatedReceiptsForOrder: jest.fn(async () => []) };
  const manager = makeSnapshotManager();
  const dataSource = {
    query: jest.fn(async (sql: string, params?: any[]) => {
      if (sql.includes('FROM company_profile')) {
        const ids = (params ?? []).flatMap((value: any) => Array.isArray(value) ? value : [value]).map(Number);
        // 默认双主体都存在；测试可通过 dataSource.profiles 覆盖
        const profiles = (dataSource as any).profiles ?? PROFILES;
        return ids.length ? profiles.filter((p: any) => ids.includes(Number(p.id))) : profiles;
      }
      return [];
    }),
    manager,
    transaction: jest.fn(async (work: any) => work(manager)),
  };
  const service = new SettlementService(
    repo as any, costRepo as any, receiptRepo as any, orderRepo as any, shipmentRepo as any,
    contractRepo as any, factoryRepo as any, reconcileRepo as any, expenseRepo as any,
    numbering as any, config as any, changeLog as any, exportInvoice as any, dataSource as any,
  );
  return { service, repo, costRepo, receiptRepo, orderRepo, shipmentRepo, numbering, config, changeLog, dataSource, manager };
}

describe('跨公司合并结算：内部主体识别与双主体快照', () => {
  it('跨公司按实际发票币种显示，出现多种出口币种时保留各票但不汇总外币', async () => {
    const { service, manager, orderRepo } = makeService();
    orderRepo.findOne.mockResolvedValue({ ...ORDER, currency: 'CNY' });
    const load = () => withGrants(() => service.crossCompanyPreview(100, 2, UserRole.FINANCE));
    expect(await load()).toMatchObject({ invoice_currency: 'USD', order: { currency: 'USD' },
      revenue: { invoice_order_amount_usd: 61856.75, receipt_order_amount_usd: 59940.09 } });
    manager.query.mockImplementation(async sql => sql.includes('FROM export_invoice e') && sql.includes('GROUP BY e.id')
      ? [...INVOICES, { ...INVOICES[0], id: 8, invoice_no: 'X-EUR', currency: 'EUR' }] : snapshotQuery(sql));
    const preview = await load();
    expect(preview.currency_issue).toContain('EUR、USD');
    expect(preview.revenue.invoices).toHaveLength(2);
    for (const totals of [preview.totals, preview.revenue]) {
      expect(totals).toMatchObject({ invoice_order_amount_usd: null, receipt_order_amount_usd: null,
        weighted_receipt_rate: null, confirmed_fee_allocated: null });
    }
    await expect(withGrants(() => service.create({
      order_id: 100, settlement_scope: 'CROSS_COMPANY', cost_company_id: 2,
    }, 7, UserRole.FINANCE))).rejects.toThrow('不能合计');
  });

  it('缺税号的名称不再自动抵消；角色仅 ADMIN/FINANCE/SUPERVISOR 可跨主体', () => {
    expect(normalizeCompanyName('江苏滔远体育户外用品有限公司')).toBe(normalizeCompanyName(' 江苏滔远体育户外用品有限公司 '));
    expect(matchInternalProfile({ name: '南京达泰服装有限公司' }, PROFILES)).toBeNull();
    expect(matchInternalProfile({ name: '滔远', tax_no: null }, PROFILES)).toBeNull();
    expect(matchInternalProfile({ name: '杭州面料有限公司', tax_no: 'EXTERNAL-MAT' }, PROFILES)).toBeNull();
    expect(canAccessCrossCompany(UserRole.ADMIN)).toBe(true);
    expect(canAccessCrossCompany(UserRole.FINANCE)).toBe(true);
    expect(canAccessCrossCompany(UserRole.SUPERVISOR)).toBe(true);
    expect(canAccessCrossCompany(UserRole.BUSINESS)).toBe(false);
    expect(canAccessCrossCompany('BUSINESS')).toBe(false);
  });

  it('内部工厂识别：无税号时简称仅供核对，通名不误杀', () => {
    const profiles = [{ id: 2, name: '江苏滔远服装有限公司', short_name: null, tax_no: null }];
    expect(possibleInternalProfile({ name: '滔远', tax_no: null }, profiles)?.id).toBe(2);
    expect(possibleInternalProfile({ name: '江苏滔远', tax_no: null }, profiles)?.id).toBe(2);
    expect(possibleInternalProfile({ name: '滔远服装', tax_no: null }, profiles)?.id).toBe(2);
    expect(possibleInternalProfile({ name: '服装', tax_no: null }, profiles)).toBeNull();
    expect(possibleInternalProfile({ name: '贸易有限公司', tax_no: null }, profiles)).toBeNull();
    expect(possibleInternalProfile({ name: '江苏服装有限公司', tax_no: null }, profiles)).toBeNull();
  });

  it('拉取达泰收入/收汇/扣费/退税 + 滔远面辅料/加工成本；内部往来合同/对账/付款/费用剔除，内部退税专票保留核验', async () => {
    const manager = makeSnapshotManager();
    const snapshot: any = await loadCrossCompanySnapshot(manager as any, {
      order: ORDER, exportCompanyId: 1, costCompanyId: 2, vatRate: 13,
    });
    expect(snapshot.export_company).toMatchObject({ id: 1, short_name: '达泰' });
    expect(snapshot.cost_company).toMatchObject({ id: 2, short_name: '滔远' });

    // 合同：达泰→滔远的内部加工合同识别为内部往来；滔远的材料/加工合同来源为主体 2
    expect(snapshot.contracts).toHaveLength(3);
    expect(snapshot.contracts.find((row: any) => row.id === 10)).toMatchObject({
      internal: true, internal_transaction: true, source_company_short_name: '达泰',
    });
    expect(snapshot.contracts.find((row: any) => row.id === 11)).toMatchObject({
      internal: false, source_company_id: 2, source_company_short_name: '滔远', type: 'MATERIAL',
    });

    // 成本明细：仅非内部往来的滔远对账进入合并成本；内部 5 万被剔除，不重复计成本
    const costNos = snapshot.cost_rows.map((row: any) => row.reconcile_no);
    expect(costNos).not.toContain('DZ-INT-001');
    expect(costNos).toEqual(expect.arrayContaining(['DZ-MAT-001', 'DZ-PROC-001', 'DZ-UNPAID-001']));
    expect(snapshot.cost_rows.every((row: any) => row.source_company_id === 2 && row.source_company_short_name === '滔远')).toBe(true);
    expect(snapshot.totals.paid_goods_tax).toBe(379884.35); // 221299.35 + 158585.00，内部 50000 未计入
    expect(snapshot.totals.paid_goods_extax).toBeCloseTo(379884.35 / 1.13, 4);
    expect(snapshot.totals.unpaid_goods_tax).toBe(10000);
    expect(snapshot.totals.unpaid_count).toBe(1);
    expect(snapshot.totals.period_fees).toEqual({ freight: 3000, express: 0, sample: 0, other: 0 });

    // 收入/收汇/扣费/退税取出口主体达泰
    expect(snapshot.revenue).toMatchObject({
      invoice_order_amount_usd: 61856.75, receipt_order_amount_usd: 59940.09,
      available_cny_allocated: 400000, confirmed_fee_allocated: 1916.66, weighted_receipt_rate: 7.1,
    });
    expect(snapshot.revenue.receipts[0]).toMatchObject({
      id: 501, amount: 59940.09, source_company_id: 1, source_company_short_name: '达泰',
    });
    expect(snapshot.revenue.fees[0]).toMatchObject({ id: 601, fee_type: 'DISCOUNT', amount: 1916.66 });
    expect(snapshot.refunds.total).toBe(47372.34);
    expect(snapshot.refunds.estimated_total).toBe(47372.35);
    expect(snapshot.refunds.matches[0]).toMatchObject({ contract_no: 'S26DTX0108', bank_serial_no: 'BANK-001' });

    // 内部往来清单 + 保留展示滔远开给达泰的退税专票（不计成本、供退税核验）
    expect(snapshot.internal_transactions.map((row: any) => row.kind)).toEqual(
      expect.arrayContaining(['CONTRACT', 'RECONCILIATION', 'PAYMENT', 'EXTERNAL_FEE', 'TAX_INVOICE']),
    );
    expect(snapshot.tax_invoices).toHaveLength(1);
    expect(snapshot.tax_invoices[0]).toMatchObject({
      invoice_no: '26322000010268210191', source_company_id: 2, source_company_short_name: '滔远',
      internal: true, internal_transaction: true, purpose: 'refund_verification', exclude_from_cost: true,
      seller_name: '江苏滔远体育户外用品有限公司', buyer_name: '南京达泰服装有限公司',
    });
    expect(snapshot.payments.find((row: any) => row.id === 301)).toMatchObject({ internal: true, internal_transaction: true });
    expect(snapshot.payments.find((row: any) => row.id === 302)).toMatchObject({ internal: false });
    expect(snapshot.external_fees.rows.find((row: any) => row.id === 202)).toMatchObject({ internal: true });
    expect(snapshot.external_fees.total).toBe(3000);
  });

  it('style_no 仅按款号生成候选合同，不静默计入成本，并标记已被其他结算单引用', async () => {
    const candidateContract = {
      ...CONTRACTS[1], id: 13, contract_no: 'HT-OTHER-001', order_id: 200,
      supplier_name: '杭州面料有限公司', supplier_tax_no: 'EXTERNAL-MAT',
    };
    const queries: Array<{ sql: string; params: any[] }> = [];
    const manager = {
      query: jest.fn(async (sql: string, params: any[] = []) => {
        queries.push({ sql, params });
        if (sql.includes('FROM contract c')) return [...CONTRACTS, candidateContract];
        if (sql.includes('FROM settlement_cost sc')) return [
          { contract_id: 13, settlement_no: 'JS-OTHER-001' },
          { contract_id: 11, settlement_no: 'JS-OTHER-002' },
        ];
        return snapshotQuery(sql);
      }),
    };
    const byStyle = await loadCrossCompanySnapshot(manager as any, {
      order: ORDER, exportCompanyId: 1, costCompanyId: 2, styleNo: 'I27.230.03929', vatRate: 13,
    });
    expect(byStyle.contracts.map((row: any) => row.id)).not.toContain(13);
    expect(byStyle.contracts.find((row: any) => row.id === 11).referenced_by_settlements).toEqual(['JS-OTHER-002']);
    expect((byStyle as any).candidate_contracts).toEqual([expect.objectContaining({
      id: 13, contract_no: 'HT-OTHER-001', order_id: 200,
      selection_source: 'STYLE_NO_CANDIDATE', requires_manual_confirmation: true,
      referenced_by_settlements: ['JS-OTHER-001'],
    })]);
    expect((byStyle as any).candidate_contracts[0].candidate_reason).toContain('需人工勾选确认');
    const reconQuery = queries.find(query => query.sql.includes("r.type='CONTRACT'"));
    expect(reconQuery?.params?.[2]).toEqual([10, 11, 12]); // 候选合同 13 不参与对账成本拉取

    // 人工勾选候选合同后才进入 contracts，且标注 MANUAL
    const manual = await loadCrossCompanySnapshot(manager as any, {
      order: ORDER, exportCompanyId: 1, costCompanyId: 2, styleNo: 'I27.230.03929', contractIds: [13], vatRate: 13,
    });
    expect(manual.contracts.find((row: any) => row.id === 13)).toMatchObject({
      selection_source: 'MANUAL', referenced_by_settlements: ['JS-OTHER-001'],
    });
    expect((manual as any).candidate_contracts).toEqual([]);
  });

  it('草稿从 CROSS_COMPANY 切回 SINGLE：彻底清理跨公司 AUTO 成本/未付/费用并重算单主体', async () => {
    const { service, dataSource, changeLog } = makeService();
    const settlement: any = {
      id: 5, order_id: 100, company_id: 1, status: SettlementStatus.DRAFT,
      settlement_scope: 'CROSS_COMPANY', cost_company_id: 2,
      freight_fee: 3000, express_fee: 500, sample_fee: 0, other_fee: 0,
      receipt_usd: 0, exchange_rate: null, refund_status: 'ESTIMATED', tax_refund: 0,
      goods_amount_tax: 379884.35, goods_amount_extax: 336180.8407,
      unpaid_goods_tax: 10000, unpaid_count: 1, profit_ready: 0, deleted: 0,
    };
    const deletes: any[] = [];
    const saves: Array<{ entity: any; row: any }> = [];
    const manager: any = {
      findOne: jest.fn(async (entity: any) => entity === Settlement ? settlement : (entity === OrderMain ? ORDER : null)),
      find: jest.fn(async (entity: any) => {
        if (entity === SettlementCost) return [{ id: 9, amount: 100, has_invoice: 1, tax_rate: 13, source: 'MANUAL', included: 1 }];
        if (entity === OrderMain) return [];
        return [];
      }),
      delete: jest.fn(async (entity: any, criteria: any) => { deletes.push({ entity, criteria }); return {}; }),
      save: jest.fn(async (entity: any, data: any) => {
        const rows = Array.isArray(data) ? data : [data];
        const out = rows.map((row: any) => entity === Settlement ? { ...row, id: 5 } : row);
        saves.push(...out.map((row: any) => ({ entity, row })));
        return Array.isArray(data) ? out : out[0];
      }),
      create: jest.fn((_entity: any, data: any) => ({ ...data })),
      query: jest.fn(async () => []),
    };
    (dataSource as any).transaction = jest.fn(async (work: any) => work(manager));
    const saved: any = await withGrants(() => service.update(5, {
      settlement_scope: 'SINGLE', freight_fee: 3000, express_fee: 500, sample_fee: 0, other_fee: 0,
    } as any, 7, UserRole.FINANCE));
    expect(deletes).toContainEqual({ entity: SettlementCost, criteria: { settlement_id: 5, source: 'AUTO' } });
    expect(saved).toMatchObject({
      settlement_scope: 'SINGLE', cost_company_id: null,
      freight_fee: 0, express_fee: 0, unpaid_goods_tax: 0, unpaid_count: 0,
      goods_amount_tax: 100,
    });
    expect(saved.goods_amount_tax).not.toBe(379884.35);
    expect(changeLog.record).toHaveBeenCalled();
  });

  it('草稿更换成本主体：清空旧成本主体 AUTO 快照/未付/费用，待重新同步', async () => {
    const { service, dataSource } = makeService();
    (dataSource as any).profiles = [
      ...PROFILES, { id: 3, name: '其他成本主体有限公司', short_name: '其他', tax_no: null },
    ];
    const settlement: any = {
      id: 5, order_id: 100, company_id: 1, status: SettlementStatus.DRAFT,
      settlement_scope: 'CROSS_COMPANY', cost_company_id: 2,
      freight_fee: 3000, express_fee: 500, sample_fee: 0, other_fee: 0,
      receipt_usd: 0, exchange_rate: null, refund_status: 'ESTIMATED', tax_refund: 0,
      goods_amount_tax: 379884.35, goods_amount_extax: 336180.8407,
      unpaid_goods_tax: 10000, unpaid_count: 1, profit_ready: 0, deleted: 0,
    };
    const deletes: any[] = [];
    const manager: any = {
      findOne: jest.fn(async (entity: any) => entity === Settlement ? settlement : (entity === OrderMain ? ORDER : null)),
      find: jest.fn(async () => []),
      delete: jest.fn(async (entity: any, criteria: any) => { deletes.push({ entity, criteria }); return {}; }),
      save: jest.fn(async (entity: any, data: any) => entity === Settlement ? { ...data, id: 5 } : data),
      create: jest.fn((_entity: any, data: any) => ({ ...data })),
      query: jest.fn(async (sql: string, params: any[] = []) => {
        if (sql.includes('FROM company_profile')) {
          const ids = (params ?? []).flatMap((value: any) => Array.isArray(value) ? value : [value]).map(Number);
          return [...PROFILES, { id: 3, name: '其他成本主体有限公司', short_name: '其他', tax_no: null }]
            .filter(profile => ids.includes(Number(profile.id)));
        }
        return [];
      }),
    };
    (dataSource as any).transaction = jest.fn(async (work: any) => work(manager));
    const saved: any = await withGrants(() => service.update(5, {
      cost_company_id: 3, freight_fee: 3000, express_fee: 500, sample_fee: 0, other_fee: 0,
    } as any, 7, UserRole.FINANCE));
    expect(deletes).toContainEqual({ entity: SettlementCost, criteria: { settlement_id: 5, source: 'AUTO' } });
    expect(saved).toMatchObject({
      settlement_scope: 'CROSS_COMPANY', cost_company_id: 3,
      freight_fee: 0, express_fee: 0, unpaid_goods_tax: 0, unpaid_count: 0, goods_amount_tax: 0,
    });
  });

  it('无跨主体权限 / 主体非法：BUSINESS 403，同主体 400，双主体不存在 403', async () => {
    const { service, dataSource } = makeService();
    await expect(withGrants(() => service.crossCompanyPreview(100, 2, UserRole.BUSINESS)))
      .rejects.toBeInstanceOf(ForbiddenException);
    await expect(withGrants(() => service.create(
      { order_id: 100, settlement_scope: 'CROSS_COMPANY', cost_company_id: 2 } as any, 7, UserRole.BUSINESS)))
      .rejects.toBeInstanceOf(ForbiddenException);
    await expect(withGrants(() => service.crossCompanyPreview(100, 1, UserRole.FINANCE)))
      .rejects.toBeInstanceOf(BadRequestException);
    (dataSource as any).profiles = [PROFILES[0]];
    await expect(withGrants(() => service.crossCompanyPreview(100, 2, UserRole.FINANCE)))
      .rejects.toBeInstanceOf(ForbiddenException);
  });

  it('跨公司建单：自动写入双主体成本（内部往来剔除）并取达泰收入/退税，结算模式落库', async () => {
    const { service, orderRepo, dataSource } = makeService();
    const saves: Array<{ entity: string; row: any }> = [];
    const manager: any = {
      create: jest.fn((entity: any, data: any) => ({ ...data, __entity: entity?.name })),
      save: jest.fn(async (entity: any, data: any) => {
        const rows = Array.isArray(data) ? data : [data];
        const out = rows.map((row: any) => {
          const saved = entity?.name === 'Settlement' ? { ...row, id: 1 } : row;
          saves.push({ entity: entity?.name, row: saved });
          return saved;
        });
        return Array.isArray(data) ? out : out[0];
      }),
      find: jest.fn(async () => []),
      query: jest.fn(async (sql:string) => sql.includes('SELECT id FROM order_main') && sql.includes('FOR UPDATE') ? [{id:ORDER.id}] : []),
    };
    (dataSource as any).transaction = jest.fn(async (work: any) => work(manager));
    orderRepo.findOne.mockResolvedValue(ORDER);

    const result: any = await withGrants(() => service.create({
      order_id: 100, settlement_scope: 'CROSS_COMPANY', cost_company_id: 2,
    } as any, 7, UserRole.FINANCE));

    expect(result).toMatchObject({
      settlement_scope: 'CROSS_COMPANY', cost_company_id: 2,
      goods_amount_tax: 379884.35, goods_amount_extax: expect.closeTo(379884.35 / 1.13, 3),
      unpaid_goods_tax: 10000, unpaid_count: 1,
      invoice_amount_usd: 61856.75, receipt_usd: 59940.09, exchange_rate: 7.1,
      tax_refund: 47372.34, freight_fee: 3000,
    });
    const costRows = saves.filter(item => item.entity === 'SettlementCost').map(item => item.row);
    expect(costRows).toHaveLength(3);
    expect(costRows.map(row => row.reconcile_no)).toEqual(expect.arrayContaining(['DZ-MAT-001', 'DZ-PROC-001', 'DZ-UNPAID-001']));
    expect(costRows.some(row => row.reconcile_no === 'DZ-INT-001')).toBe(false);
    expect(costRows.some(row => Number(row.amount) === 50000)).toBe(false);
    const totalSaved = costRows.filter(row => Number(row.included) === 1)
      .reduce((sum, row) => sum + Number(row.amount), 0);
    expect(+totalSaved.toFixed(2)).toBe(379884.35); // 不重复计入内部往来
  });

  it('导出/详情数据接口透出 settlement_scope、双主体来源标签与合并含退税净利；BUSINESS 查看 403', async () => {
    const { service, repo, costRepo, receiptRepo, orderRepo, dataSource } = makeService();
    orderRepo.findOne.mockResolvedValue({ ...ORDER, order_no: null });
    const settlement = {
      id: 5, settlement_no: 'JS-X', order_id: 100, company_id: 1,
      settlement_scope: 'CROSS_COMPANY', cost_company_id: 2, status: 'DRAFT',
      goods_amount_tax: 379884.35, net_profit: 12345.67, profit_ready: 1,
      refund_status: 'ESTIMATED', deleted: 0,
    };
    repo.findOne.mockResolvedValue(settlement);
    costRepo.find.mockResolvedValue([
      { id: 1, settlement_id: 5, reconcile_no: 'DZ-MAT-001', cost_name: '对账 DZ-MAT-001', amount: 221299.35, included: 1 },
      { id: 2, settlement_id: 5, reconcile_no: 'DZ-PROC-001', cost_name: '对账 DZ-PROC-001', amount: 158585, included: 1 },
    ]);
    receiptRepo.find.mockResolvedValue([]);
    (dataSource as any).query.mockImplementation(async (sql: string, params?: any[]) => {
      if (sql.includes('FROM company_profile')) {
        const ids = (params ?? []).flatMap((value: any) => Array.isArray(value) ? value : [value]).map(Number);
        return PROFILES.filter(p => ids.includes(p.id));
      }
      return [];
    });

    const detail: any = await withGrants(() => service.exportData(5, UserRole.FINANCE));
    expect(detail).toMatchObject({
      settlement_scope: 'CROSS_COMPANY', cost_company_id: 2,
      export_company_name: '南京达泰服装有限公司', export_company_short_name: '达泰',
      cost_company_name: '江苏滔远体育户外用品有限公司', cost_company_short_name: '滔远',
      consolidated_net_profit: 12345.67, net_profit_with_refund: 12345.67,
    });
    expect(detail.costs).toEqual([
      expect.objectContaining({
        reconcile_no: 'DZ-MAT-001', source_company_id: 2, source_company_name: '江苏滔远体育户外用品有限公司',
        source_company_short_name: '滔远',
      }),
      expect.objectContaining({
        reconcile_no: 'DZ-PROC-001', source_company_id: 2, source_company_short_name: '滔远',
      }),
    ]);
    expect(detail.source_companies.map((company: any) => company.short_name)).toEqual(['达泰', '滔远']);
    expect(detail.cross_company.internal_transactions.length).toBeGreaterThan(0);
    await expect(withGrants(() => service.findOne(5, true, UserRole.BUSINESS)))
      .rejects.toBeInstanceOf(ForbiddenException);
  });

  it('控制器跨公司接口角色矩阵：BUSINESS 403，ADMIN/FINANCE/SUPERVISOR 放行', () => {
    const reflector = new Reflector();
    const rolesGuard = new RolesGuard(reflector);
    const handler = (name: keyof SettlementController) => (SettlementController.prototype as any)[name];
    const context = (method: keyof SettlementController, user: any) => ({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handler(method),
      getClass: () => SettlementController,
    }) as any;
    const actor = (role: UserRole) => ({ id: 9, role, menu_keys: ['settlements'] });
    for (const method of ['crossCompanyPreview', 'syncCrossCompany', 'exportData'] as Array<keyof SettlementController>) {
      expect(() => rolesGuard.canActivate(context(method, actor(UserRole.BUSINESS)))).toThrow(ForbiddenException);
      for (const role of [UserRole.ADMIN, UserRole.FINANCE, UserRole.SUPERVISOR]) {
        expect(rolesGuard.canActivate(context(method, actor(role)))).toBe(true);
      }
    }
  });

  it('一票多单按本订单金额占比分摊实到退税与预估退税；外部费用按单归桶且同款多单按出货量分摊；0元收汇不产生 NaN 汇率', async () => {
    const manager = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('FROM company_profile')) return PROFILES;
        if (sql.includes('FROM export_invoice e')) {
          return [{
            id: 901, invoice_no: 'DT26-MULTI', total_amount: '1000.00', currency: 'USD',
            invoice_date: '2026-12-05', company_id: 1,
            receipt_total: '1000.00', conversion_total: '1000.00', available_cny: '7000.00', confirmed_fee: '100.00',
            order_amount: '600.00',
          }];
        }
        if (sql.includes('FROM invoice_receipt r')) {
          return [{ id: 1, invoice_id: 901, amount: '0.00', receipt_date: '2026-12-06', exchange_rate: '7.1000', conversion_amount: null, conversion_rate: null, available_cny: null, slip_url: null, invoice_no: 'DT26-MULTI' }];
        }
        if (sql.includes('FROM export_tax_refund_match m')) {
          return [{ id: 11, contract_no: 'DT26-MULTI', bank_statement_id: 21, matched_amount: '1000.00', invoice_tax_total: '1000.00', diff_amount: '0.00', settlement_synced: 1, bank_serial_no: 'BK-1', tx_date: '2026-12-10' }];
        }
        if (sql.includes('FROM export_tax_invoice_line')) {
          return [{ id: 31, invoice_no: 'INV-1', line_seq: 1, contract_no: 'DT26-MULTI', seller_name: '外部面料厂', seller_tax_no: '91320000EXT', buyer_name: '南京达泰服装有限公司', buyer_tax_no: '91320102593536520X', goods_name: '面料', quantity: 100, amount: 10000, tax_rate: 13, tax_amount: 1300, total_amount: 11300, refundable_amount: '1300.00', invoice_status: '正常', is_positive: 1, issue_date: '2026-12-01' }];
        }
        if (sql.includes("r.type='NO_CONTRACT'")) {
          return [
            { id: 501, reconcile_no: 'DZ-F1', status: 'PAID', total_amount: '100.00', tax_rate: 0, has_invoice: 0, style_no: 'ST-2601', description: '海运运费', company_id: 2, supplier_name: '货代A', supplier_short_name: null, supplier_tax_no: null },
            { id: 502, reconcile_no: 'DZ-F2', status: 'PAID', total_amount: '200.00', tax_rate: 0, has_invoice: 0, style_no: 'ST-2601', description: 'DHL快邮费', company_id: 2, supplier_name: '快递B', supplier_short_name: null, supplier_tax_no: null },
          ];
        }
        if (sql.includes('FROM order_main WHERE deleted=0 AND company_id IN')) {
          return [{ id: 100 }, { id: 101 }];
        }
        if (sql.includes('FROM order_shipment WHERE order_id IN')) {
          return [{ order_id: 100, qty: 250 }, { order_id: 101, qty: 750 }];
        }
        return [];
      }),
    };
    const snapshot = await loadCrossCompanySnapshot(manager as any, {
      order: ORDER, exportCompanyId: 1, costCompanyId: 2, vatRate: 13,
    });
    expect(snapshot.refunds.total).toBe(600);
    expect(snapshot.refunds.estimated_total).toBe(780);
    expect(snapshot.revenue.weighted_receipt_rate).toBeNull();
    // 100 运费 * 25% = 25，200 快邮费 * 25% = 50（各自按自身单据 description 归桶，且按出货量 250/1000 分摊）
    expect(snapshot.external_fees.buckets).toEqual({ freight: 25, express: 50, sample: 0, other: 0 });
    expect(snapshot.external_fees.total).toBe(75);
  });
});

describe('跨公司结算核验', () => {
  it('按订单分摊每笔收汇后再折算，不能按两张整票平均汇率反乘', async () => {
    const db = { query: async (sql: string) => {
      if (sql.includes('GROUP BY e.id')) return [100, 1000].map((order_amount, i) =>
        ({ ...INVOICES[0], id: i + 1, order_amount, total_amount: 1000, receipt_total: 1000 }));
      if (sql.includes('FROM invoice_receipt r')) return [6, 7].map((exchange_rate, i) =>
        ({ ...RECEIPTS[0], invoice_id: i + 1, amount: 1000, exchange_rate }));
      return snapshotQuery(sql);
    }};
    const snap = await loadCrossCompanySnapshot(db as any, { order: ORDER, exportCompanyId: 1, costCompanyId: 2, vatRate: 13 });
    expect(snap.revenue.receipt_order_amount_usd).toBe(1100);
    expect(snap.revenue.receipt_order_amount_cny).toBe(7600);
    expect(snap.revenue.weighted_receipt_rate).toBe(6.9091);
  });

  it('名称相近但税号不同的供应商保留成本，缺税号时只抵消人工确认的单位', async () => {
    const db = { query: async (sql: string) => {
      if (sql.includes('FROM contract c') || sql.includes("r.type='CONTRACT'")) {
        return snapshotQuery(sql).map(r => ({ ...r, supplier_name: '苏州新达泰拉链有限公司',
          supplier_short_name: '达泰', supplier_tax_no: (r.contract_id ?? r.id) === 12 ? null : 'EXTERNAL',
          factory_id: (r.contract_id ?? r.id) === 12 ? 21 : 20 }));
      }
      return snapshotQuery(sql);
    }};
    const params = { order: ORDER, exportCompanyId: 1, costCompanyId: 2, vatRate: 13 };
    const before = await loadCrossCompanySnapshot(db as any, params);
    expect(before.internal_candidates.map(c => c.id)).toEqual([21]);
    expect(before.totals.paid_goods_tax).toBe(429884.35);
    const after = await loadCrossCompanySnapshot(db as any, { ...params, internalFactoryIds: [20, 21] });
    expect(after.totals.paid_goods_tax).toBe(271299.35);
  });
});
