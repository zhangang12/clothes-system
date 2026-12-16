import 'reflect-metadata';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { of } from 'rxjs';
import { firstValueFrom } from 'rxjs';
import type { DataSource } from 'typeorm';
import { UserRole } from '@i9/types';
import { withCompany } from '../../../common/company-scope';
import { ResponseInterceptor } from '../../../common/interceptors/response.interceptor';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { MenuGuard } from '../../../common/guards/menu.guard';
import type { ChangeLogService } from '../../../common/changelog/change-log.service';
import type { SettlementService } from '../../settlement/settlement.service';
import { invoiceChecklist } from '../../invoice/invoice-check';
import { ExportTaxController } from '../export-tax.controller';
import { ExportTaxInvoiceService } from '../export-tax-invoice.service';
import {
  allocateSettlementCandidates, annotateReconcileSuggestions, apportionInvoiceTax, buildReconcileRows, buildReconcileSummary,
  findSubsetSum, normalizeBankStatementIds, planBankRefundFragments, recommendRefundFilingBanks, recommendRefundMatches,
  splitAllocationsByFragment, type BankSource, type DeclarationSource, type InvoiceSource,
  type MatchSource, type ReconcileSource,
} from '../export-tax-reconcile.service';
import { ExportTaxReconcileService } from '../export-tax-reconcile.service';
import { ConfirmRefundMatchDto } from '../dto/confirm-refund-match.dto';
import * as refundFilingWorkbook from '../tax-refund-filing-workbook';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';

// =============================================================================
// 基准数据：S26DTX0107（2 条报关明细 + 2 行数电进项专票 + 1 笔 ¥20,424.96 电子退库）
// =============================================================================

const DECLARATIONS: DeclarationSource[] = [
  {
    declaration_no: '223120260005228389001', contract_no: 'S26DTX0107', export_date: '2026-11-20',
    source_values: { 成交数量: '3300.00000', 美元离岸价: '19800.00', 人民币离岸价: '132858.00', 数据类型: '可使用', 海关商品名称: '女上衣' },
  },
  {
    declaration_no: '223120260005228389002', contract_no: 'S26DTX0107', export_date: '2026-11-20',
    source_values: { 成交数量: '1012.00000', 美元离岸价: '6780.40', 人民币离岸价: '45496.48', 数据类型: '可使用', 海关商品名称: '男上衣' },
  },
];
const INVOICES: InvoiceSource[] = [
  {
    id: 1, invoice_no: '26322000010192954636', line_seq: 1, contract_no: 'S26DTX0107', match_source: 'AUTO_REMARK',
    seller_tax_no: '91320115MAKPWA2U6U', seller_name: '江苏滔远体育户外用品有限公司',
    buyer_tax_no: '91320102593536520X', buyer_name: '南京达泰服装有限公司', issue_date: '2026-12-04',
    tax_category_code: '1040201110000000000', goods_name: '*服装*女上衣', goods_name_norm: '女上衣', unit: '件',
    quantity: '3300', unit_price: '35.3982300884956', amount: '116814.16', tax_rate: '13.00',
    tax_amount: '15185.84', total_amount: '132000.00', refundable_amount: '15185.84',
    invoice_status: '正常', is_positive: 1, remark: 'S26DTX0107', source_file: '全量发票查询导出结果.xlsx',
  },
  {
    id: 2, invoice_no: '26322000010192954636', line_seq: 2, contract_no: 'S26DTX0107', match_source: 'AUTO_REMARK',
    seller_tax_no: '91320115MAKPWA2U6U', seller_name: '江苏滔远体育户外用品有限公司',
    buyer_tax_no: '91320102593536520X', buyer_name: '南京达泰服装有限公司', issue_date: '2026-12-04',
    tax_category_code: '1040201120000000000', goods_name: '*服装*男上衣', goods_name_norm: '男上衣', unit: '件',
    quantity: '1012', unit_price: '39.8230088495575', amount: '40300.88', tax_rate: '13.00',
    tax_amount: '5239.12', total_amount: '45540.00', refundable_amount: '5239.12',
    invoice_status: '正常', is_positive: 1, remark: 'S26DTX0107', source_file: '全量发票查询导出结果.xlsx',
  },
];
const BANKS: BankSource[] = [{
  id: 9, bank_serial_no: '0121G2991097', tx_date: '2026-12-09', tx_time: '2026-12-09 16:15:04',
  credit_amount: '20424.96', allocated_amount: '0.00', match_status: 'UNMATCHED',
}];
const ROW_INPUT: ReconcileSource = { declarations: DECLARATIONS, invoices: INVOICES, matches: [], banks: BANKS };

function fakeDb(options: {
  declarations?: DeclarationSource[]; invoices?: InvoiceSource[]; matches?: MatchSource[]; banks?: BankSource[];
  extra?: (sql: string, params?: unknown[]) => unknown[] | undefined; manager?: any;
} = {}) {
  const query = jest.fn(async (sql: string, params?: unknown[]) => {
    const extra = options.extra?.(sql, params);
    if (extra !== undefined) return extra;
    if (sql.includes('FROM export_tax_declaration')) return options.declarations ?? [];
    if (sql.includes('FROM export_tax_invoice_line')) return options.invoices ?? [];
    if (sql.includes('FROM export_tax_refund_match')) return options.matches ?? [];
    if (sql.includes('FROM bank_refund_statement')) return options.banks ?? [];
    return [];
  });
  const manager = options.manager ?? { query };
  const db = { query, manager, transaction: jest.fn(async (_iso: string, work: any) => work(manager)) } as unknown as DataSource;
  return { db, query };
}

function reconcileService(db: DataSource, settlements: any = settlementStub(), changeLog: any = { record: jest.fn(async () => undefined) }) {
  return new ExportTaxReconcileService(db, settlements as SettlementService, changeLog as ChangeLogService);
}
function settlementStub() {
  return {
    recordRefundEntryInTx: jest.fn(async () => ({ id: 100 })),
    reverseRefundEntryInTx: jest.fn(async () => ({ id: 100 })),
  };
}

// =============================================================================
// 三源聚合口径（§4.5(1)）
// =============================================================================
describe('三源对账聚合口径（S26DTX0107 基准）', () => {
  it('配票校验 MATCHED：4,312 件 / 应退 20,424.96 / 税务状态 可使用', () => {
    const rows = buildReconcileRows(ROW_INPUT);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      contractNo: 'S26DTX0107', declarationCount: 2, declaredQty: 4312, declaredUsd: 26580.4,
      declaredRmb: 178354.48, exportDate: '2026-11-20', taxStatus: '可使用',
      invoiceLineCount: 2, invoiceCount: 1, invoicedQty: 4312, invoicedTotalAmount: 177540,
      refundableTotal: 20424.96, invoiceCheckStatus: 'MATCHED', diffDetails: [],
      reconcileStatus: 'INVOICED_WAIT_BANK', taxSyncReminder: false, matchedAmount: 0,
    });
  });

  it('1 对 1 精确匹配推荐 EXACT_SINGLE → READY_TO_MATCH', () => {
    const rows = annotateReconcileSuggestions(buildReconcileRows(ROW_INPUT), BANKS);
    expect(rows[0].suggestion).toMatchObject({
      type: 'EXACT_SINGLE', bankStatementId: 9, bankSerialNo: '0121G2991097', txDate: '2026-12-09',
      remainingAmount: 20424.96, contracts: [{ contractNo: 'S26DTX0107', refundableTotal: 20424.96 }],
    });
    expect(rows[0].reconcileStatus).toBe('READY_TO_MATCH');
  });

  it('件数差异 → DIFF_WARN 并给出分品名差异；缺票/缺报关/含红冲分别判定', () => {
    const short = INVOICES.map(row => ({ ...row, quantity: String(Number(row.quantity) - 100) }));
    const diff = buildReconcileRows({ ...ROW_INPUT, invoices: short })[0];
    expect(diff.invoiceCheckStatus).toBe('DIFF_WARN');
    expect(diff.diffDetails.join(' ')).toContain('女上衣：报关 3300 件 vs 发票 3200 件');
    expect(diff.reconcileStatus).toBe('INVOICED_WAIT_BANK');
    expect(buildReconcileRows({ ...ROW_INPUT, invoices: [] })[0].invoiceCheckStatus).toBe('MISSING_INVOICE');
    expect(buildReconcileRows({ ...ROW_INPUT, declarations: [] })[0].invoiceCheckStatus).toBe('MISSING_DECLARATION');
    const abnormal = { ...INVOICES[0], invoice_status: '作废' };
    expect(buildReconcileRows({ ...ROW_INPUT, invoices: [abnormal] })[0].invoiceCheckStatus).toBe('ABNORMAL_VOID');
  });

  it('已核销但待回写 → MATCHED_PENDING_SYNC；回写后 → CLOSED 且税务待重导同步提醒', () => {
    const pending = buildReconcileRows({
      ...ROW_INPUT,
      matches: [{ id: 5, contract_no: 'S26DTX0107', bank_statement_id: 9, matched_amount: '20424.96', invoice_tax_total: '20424.96', diff_amount: '0', settlement_synced: 0 }],
    })[0];
    expect(pending).toMatchObject({ reconcileStatus: 'MATCHED_PENDING_SYNC', settlementSynced: false, matchedAmount: 20424.96 });
    expect(pending.taxSyncReminder).toBe(true);
    const closed = buildReconcileRows({
      ...ROW_INPUT,
      declarations: DECLARATIONS.map(row => ({
        ...row,
        source_values: {
          ...(typeof row.source_values === 'string' ? JSON.parse(row.source_values) : row.source_values),
          数据类型: '已使用',
        },
      })),
      matches: [{ id: 5, contract_no: 'S26DTX0107', bank_statement_id: 9, matched_amount: '20424.96', invoice_tax_total: '20424.96', diff_amount: '0', settlement_synced: 1 }],
    })[0];
    expect(closed).toMatchObject({ reconcileStatus: 'CLOSED', settlementSynced: true, taxStatus: '已使用', taxSyncReminder: false });
  });

  it('对账列表返回顶层 summary（待核销/可一键核销/未认领流水）且支持筛选', async () => {
    const { db } = fakeDb({ declarations: DECLARATIONS, invoices: INVOICES, banks: BANKS });
    const service = reconcileService(db);
    const page = await withCompany(1, () => service.list({ page: 1, size: 20 }));
    expect(page.total).toBe(1);
    expect(page.items[0]).toMatchObject({ contractNo: 'S26DTX0107', reconcileStatus: 'READY_TO_MATCH' });
    expect(page.summary).toEqual({
      pendingRefundTotal: 20424.96, readyCount: 1, unmatchedInvoiceLines: 0, openBankCount: 1, openBankTotal: 20424.96,
    });
    expect((await withCompany(1, () => service.list({ status: 'READY_TO_MATCH' }))).total).toBe(1);
    expect((await withCompany(1, () => service.list({ status: 'CLOSED' }))).total).toBe(0);
    expect((await withCompany(1, () => service.list({ checkStatus: 'MATCHED' }))).total).toBe(1);
    expect((await withCompany(1, () => service.list({ checkStatus: 'MISSING_INVOICE' }))).total).toBe(0);
    expect((await withCompany(1, () => service.list({ hasSuggestion: '1' }))).total).toBe(1);
    expect((await withCompany(1, () => service.list({ keyword: 'S26DTX0107' }))).total).toBe(1);
    expect((await withCompany(1, () => service.list({ keyword: '223120260005228389002' }))).total).toBe(1);
    expect((await withCompany(1, () => service.list({ keyword: '不存在' }))).total).toBe(0);
    await expect(withCompany(1, () => service.list({ status: 'BAD' }))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('单票三源明细返回报关/发票/推荐与合计（无结算单时不伪造候选）', async () => {
    const { db } = fakeDb({ declarations: DECLARATIONS, invoices: INVOICES, banks: BANKS });
    const service = reconcileService(db);
    const detail = await withCompany(1, () => service.detail('S26DTX0107'));
    expect(detail.declarations).toHaveLength(2);
    expect(detail.declarations[0]).toMatchObject({ declarationNo: '223120260005228389001', goodsName: '女上衣', quantity: 3300, taxState: '可使用' });
    expect(detail.invoices).toHaveLength(2);
    expect(detail.invoices[0]).toMatchObject({ invoiceNo: '26322000010192954636', goodsNameNorm: '女上衣', refundableAmount: 15185.84 });
    expect(detail.totals).toMatchObject({ declaredQty: 4312, refundableTotal: 20424.96, matchedAmount: 0 });
    expect(detail.suggestion?.type).toBe('EXACT_SINGLE');
    expect(detail.settlementCandidates).toEqual([]);
    await expect(withCompany(1, () => service.detail('S26DTX9999'))).rejects.toBeInstanceOf(NotFoundException);
  });
});

// =============================================================================
// 1 对多合并退库子集和推荐（§4.5(2)）
// =============================================================================
describe('1 对多合并退库子集和推荐', () => {
  const contract = (contractNo: string, refundableTotal: number, exportDate: string | null = '2026-11-20') =>
    ({ contractNo, refundableTotal, exportDate });
  const bank = (id: number, credit: number, txDate = '2026-12-09'): BankSource =>
    ({ id, bank_serial_no: 'S-' + id, tx_date: txDate, credit_amount: '0.00', allocated_amount: '0.00', match_status: 'UNMATCHED', ...{ credit_amount: credit } } as BankSource);

  it('两票合并退库 50,424.96 精准推荐 MERGE_SUBSET（容差 ≤ 0.01）', () => {
    const suggestions = recommendRefundMatches([bank(1, 50424.96)], [contract('S26DTX0107', 20424.96), contract('S26DTX0108', 30000)]);
    const suggestion = suggestions.get('S26DTX0107');
    expect(suggestion?.type).toBe('MERGE_SUBSET');
    expect(suggestion?.contracts.map(item => item.contractNo).sort()).toEqual(['S26DTX0107', 'S26DTX0108']);
    expect(+suggestion!.contracts.reduce((sum, item) => sum + item.refundableTotal, 0).toFixed(2)).toBe(50424.96);
    expect(suggestions.get('S26DTX0108')?.contracts).toHaveLength(2);
    expect(findSubsetSum([contract('A', 1.01), contract('B', 2.02)], 3.03)).toHaveLength(1);
  });

  it('三票合并退库子集和命中；无精确组合时不推荐', () => {
    const suggestions = recommendRefundMatches([bank(1, 60000)], [
      contract('A', 10000), contract('B', 20000), contract('C', 30000), contract('D', 5000),
    ]);
    expect(suggestions.get('D')).toBeUndefined();
    const merged = suggestions.get('A');
    expect(merged?.type).toBe('MERGE_SUBSET');
    expect(merged?.contracts.map(item => item.contractNo).sort()).toEqual(['A', 'B', 'C']);
    const none = recommendRefundMatches([bank(2, 12345.67)], [contract('A', 10000), contract('B', 5000)]);
    expect(none.size).toBe(0);
  });

  it('同金额多合同 → AMBIGUOUS_SINGLE 返回全部候选；单合同 → EXACT_SINGLE', () => {
    const ambiguous = recommendRefundMatches([bank(1, 20424.96)], [contract('A', 20424.96), contract('B', 20424.96)]);
    expect(ambiguous.get('A')?.type).toBe('AMBIGUOUS_SINGLE');
    expect(ambiguous.get('A')?.contracts).toHaveLength(2);
    const exact = recommendRefundMatches([bank(1, 20424.96)], [contract('A', 20424.96)]);
    expect(exact.get('A')?.type).toBe('EXACT_SINGLE');
  });

  it('到账日早于出口日的合同不参与推荐', () => {
    const suggestions = recommendRefundMatches([bank(1, 20424.96, '2026-11-01')], [contract('A', 20424.96, '2026-11-20')]);
    expect(suggestions.size).toBe(0);
  });

  it('已核销流水不参与推荐（remaining ≤ 0.005）', () => {
    const used = { ...bank(1, 20424.96), allocated_amount: '20424.96' } as BankSource;
    expect(recommendRefundMatches([used], [contract('A', 20424.96)]).size).toBe(0);
  });

  it('候选池超过 30 票时退化为 MANUAL（不自动推荐）', () => {
    const many = Array.from({ length: 31 }, (_, index) => contract('C' + index, 1000));
    expect(recommendRefundMatches([bank(1, 5000)], many).size).toBe(0);
  });
});

// =============================================================================
// 一票多单结算分摊（§4.5(3)）
// =============================================================================
describe('一票多单结算分摊（尾差归最后一项）', () => {
  const candidate = (settlementId: number, orderAmount: number) => ({
    settlementId, settlementNo: 'JS-' + settlementId, orderId: settlementId, orderNo: 'O-' + settlementId,
    styleNo: null, orderAmount, refundStatus: 'ESTIMATED', taxRefund: 0, actualRefund: 0, profitReviewedAt: null,
  });

  it('两单按货值占比分摊且 Σ === 本票核销额（尾差归最后一项）', () => {
    const items = allocateSettlementCandidates([candidate(1, 100000), candidate(2, 50000)], 20424.96);
    expect(items.map(item => item.defaultAmount)).toEqual([13616.64, 6808.32]);
    expect(+items.reduce((sum, item) => sum + item.defaultAmount, 0).toFixed(2)).toBe(20424.96);
    expect(items[1].defaultAmount).toBe(+(20424.96 - 13616.64).toFixed(2));
    expect(items.every(item => item.writable)).toBe(true);
  });

  it('S26DTX0107 按两款实际开票货值分摊，最后一款补足余数',()=>{
    const items=allocateSettlementCandidates([candidate(1,19800),candidate(2,6780.4)],20424.95);
    expect(items.map(r=>r.defaultAmount)).toEqual([15214.75,5210.2]);
  });

  it('达泰发票对应两张滔远原单，只有双主体授权及两张跨公司结算单齐备时才提供分摊', async () => {
    const actor = { id: 9, role: UserRole.FINANCE };
    const orders = [{ id: 220, order_no: 'O-A' }, { id: 221, order_no: 'O-B' }];
    const rows = orders.map(o => ({ id: o.id + 10, order_id: o.id, settlement_scope: 'CROSS_COMPANY', cost_company_id: 2 }));
    let grant = '[1]';
    const linked = jest.fn(() => orders);
    const { db } = fakeDb({ extra: sql => {
      if (sql.includes('FROM export_invoice WHERE invoice_no')) return [{ id: 77 }];
      if (sql.includes('SUM(amount) AS order_amount')) return [
        { order_id: 220, order_amount: 19800 }, { order_id: 221, order_amount: 6780.4 },
      ];
      if (sql.includes('FROM settlement WHERE company_id')) return rows;
      if (sql.includes('FROM company_profile')) return [
        { id: 1, name: '南京达泰服装有限公司' }, { id: 2, name: '江苏滔远体育户外用品有限公司' },
      ];
      if (sql.includes('FROM sys_config')) return [{ cfg_value: grant }];
      if (sql.includes('FROM order_main o')) return linked();
    } });
    const service = reconcileService(db);
    const load = (user?: typeof actor) => withCompany(1, () => service.settlementCandidates('S26DTX0107', 20424.95, user));
    expect((await load()).items).toEqual([]);
    expect((await load(actor)).items).toEqual([]);
    grant = '[1,2]';
    rows[1].cost_company_id = 3;
    expect((await load(actor)).items).toEqual([]);
    expect(linked).not.toHaveBeenCalled();
    rows[1].cost_company_id = 2;
    expect((await load(actor)).items.map(i => [i.orderId, i.defaultAmount])).toEqual([[220, 15214.75], [221, 5210.2]]);
  });

  it('不可覆写状态（RECEIVED / NOT_APPLICABLE）标记 writable=false', () => {
    const items = allocateSettlementCandidates([
      { ...candidate(1, 100), refundStatus: 'RECEIVED' }, { ...candidate(2, 100), refundStatus: 'NOT_APPLICABLE' },
    ], 10);
    expect(items.map(item => item.writable)).toEqual([false, false]);
  });

  it('结算候选接口：按出口发票订单货值占比给默认分摊', async () => {
    const { db } = fakeDb({
      extra: (sql) => {
        if (sql.includes('FROM export_invoice WHERE invoice_no')) return [{ id: 7 }];
        if (sql.includes('FROM export_invoice_item')) return [
          { order_id: 10, order_amount: '100000.00' }, { order_id: 11, order_amount: '50000.00' },
        ];
        if (sql.includes('FROM settlement')) return [
          { id: 100, settlement_no: 'JS-A', order_id: 10, refund_status: 'ESTIMATED', tax_refund: '0.00', profit_reviewed_at: null },
          { id: 101, settlement_no: 'JS-B', order_id: 11, refund_status: 'RECEIVED', tax_refund: '100.00', profit_reviewed_at: '2026-12-09 00:00:00' },
        ];
        if (sql.includes('FROM order_main')) return [
          { id: 10, order_no: 'O-A', style_no: 'ST-A' }, { id: 11, order_no: 'O-B', style_no: 'ST-B' },
        ];
        return undefined;
      },
    });
    const service = reconcileService(db);
    const result = await withCompany(1, () => service.settlementCandidates('S26DTX0107', 20424.96));
    expect(result.hasSettlement).toBe(true);
    expect(result.totalOrderAmount).toBe(150000);
    expect(result.items.map(item => item.defaultAmount)).toEqual([13616.64, 6808.32]);
    expect(+result.items.reduce((sum, item) => sum + item.defaultAmount, 0).toFixed(2)).toBe(20424.96);
    expect(result.items[1]).toMatchObject({ settlementNo: 'JS-B', writable: false });
    expect(result.items[1].profitReviewedAt).toBeTruthy(); // 已核定最终净利 = 不可自动覆写
    const missing = await withCompany(1, () => reconcileService(fakeDb().db).settlementCandidates('NOPE', 100));
    expect(missing).toMatchObject({ hasSettlement: false, items: [] });
    await expect(withCompany(1, () => reconcileService(fakeDb().db).settlementCandidates('X', 0)))
      .rejects.toBeInstanceOf(BadRequestException);
  });
});

// =============================================================================
// 确认核销 / 补回写 / 安全撤销（§4.5(3)(4)）
// =============================================================================
const BANK_ROW = {
  id: 9, bank_serial_no: '0121G2991097', tx_date: '2026-12-09', credit_amount: '20424.96',
  allocated_amount: '0.00', match_status: 'UNMATCHED',
};
const SETTLEMENT_ROW = { id: 100, settlement_no: 'JS-A', order_id: 10, refund_status: 'ESTIMATED' };

function matchFixture(overrides: {
  bank?: any; duplicates?: any[]; orders?: any[]; settlements?: any[]; taxTotal?: number;
} = {}) {
  let savedId = 0;
  const saves: any[] = [];
  const updates: Array<{ sql: string; params: any[] }> = [];
  const manager: any = {
    query: jest.fn(async (sql: string, params: any[] = []) => {
      if (sql.includes('FROM bank_refund_statement') && sql.includes('FOR UPDATE')) {
        return overrides.bank === null ? [] : [overrides.bank ?? BANK_ROW];
      }
      if (sql.includes('FROM export_tax_refund_match WHERE company_id=? AND bank_statement_id=?')) return overrides.duplicates ?? [];
      if (sql.includes('FROM export_invoice e')) return overrides.orders ?? [{ contract_no: 'S26DTX0107', order_id: 10 }];
      if (sql.includes('COALESCE(SUM(refundable_amount)')) return [{ total: overrides.taxTotal ?? 20424.96 }];
      if (sql.includes('FROM settlement')) return overrides.settlements ?? [SETTLEMENT_ROW];
      if (sql.includes('UPDATE bank_refund_statement')) { updates.push({ sql, params }); return []; }
      if (sql.includes('UPDATE export_tax_refund_match')) { updates.push({ sql, params }); return []; }
      return [];
    }),
    create: jest.fn((_entity: any, data: any) => ({ ...data })),
    save: jest.fn(async (_entity: any, data: any) => {
      const row = { ...data, id: data.id ?? ++savedId };
      saves.push(row);
      return row;
    }),
  };
  const db = { transaction: jest.fn(async (_iso: string, work: any) => work(manager)) } as unknown as DataSource;
  return { db, manager, updates, saves };
}

describe('确认核销与结算单原子回写', () => {
  const payload = () => ({
    bankStatementId: 9,
    items: [{
      contractNo: 'S26DTX0107', matchedAmount: 20424.96,
      settlementAllocations: [{ settlementId: 100, amount: 20424.96, complete: true }],
    }],
  });

  it('原子写入核销记录 + 更新流水 + 调用 recordRefundEntryInTx 回写结算单', async () => {
    const { db, manager, updates } = matchFixture();
    const settlements = settlementStub();
    const service = reconcileService(db, settlements);
    const result = await withCompany(1, () => service.match(payload(), 3));
    expect(result).toMatchObject({ matchIds: [1], settlementSynced: true, bankMatchStatus: 'MATCHED' });
    // 先插入核销记录（待回写）→ 回写结算单成功后再回填 settlement_synced=1 与 sync_detail
    const syncedSave = manager.save.mock.calls.find(([, data]: any[]) => data.settlement_synced === 1)?.[1];
    expect(syncedSave).toMatchObject({
      contract_no: 'S26DTX0107', bank_statement_id: 9, matched_amount: 20424.96,
      invoice_tax_total: 20424.96, diff_amount: 0, settlement_synced: 1,
    });
    expect(syncedSave.sync_detail[0]).toMatchObject({ settlement_id: 100, amount: 20424.96, request_key: 'tax-match-1-100' });
    expect(settlements.recordRefundEntryInTx).toHaveBeenCalledTimes(1);
    expect(settlements.recordRefundEntryInTx.mock.calls[0].slice(1, 4)).toEqual([
      100,
      expect.objectContaining({
        request_key: 'tax-match-1-100', mode: 'ACTUAL', amount: 20424.96, received_date: '2026-12-09',
        bank_ref: '0121G2991097 [S26DTX0107]', complete: true,
      }),
      3,
    ]);
    expect(updates.find(item => item.sql.includes('UPDATE bank_refund_statement'))?.params)
      .toEqual([20424.96, 'MATCHED', 9, 1]);
  });

  it('超额分配抛 400', async () => {
    const { db, manager } = matchFixture();
    const service = reconcileService(db);
    await expect(withCompany(1, () => service.match({
      bankStatementId: 9, items: [{ contractNo: 'S26DTX0107', matchedAmount: 30000 }],
    }, 3))).rejects.toMatchObject({ status: 400 });
    expect(manager.save).not.toHaveBeenCalled();
  });

  it('同结算单/同流水重复回写时结算服务 409 向上冒泡（防止重复挂退税流水）', async () => {
    const { db } = matchFixture();
    const settlements = settlementStub();
    settlements.recordRefundEntryInTx.mockRejectedValueOnce(new ConflictException('本单已登记此笔流水或回单'));
    const service = reconcileService(db, settlements);
    await expect(withCompany(1, () => service.match(payload(), 3))).rejects.toMatchObject({ status: 409 });
  });

  it('与流水已核销的合同号重复 → 409；未找到流水 → 404', async () => {
    const { db } = matchFixture({ duplicates: [{ contract_no: 'S26DTX0107' }] });
    const service = reconcileService(db);
    await expect(withCompany(1, () => service.match(payload(), 3))).rejects.toMatchObject({ status: 409 });
    const missing = matchFixture({ bank: null });
    await expect(withCompany(1, () => reconcileService(missing.db).match(payload(), 3))).rejects.toMatchObject({ status: 404 });
  });

  it('无结算单分摊时仅核销并标记待回写（settlement_synced=0）', async () => {
    const { db, updates } = matchFixture({ settlements: [] });
    const service = reconcileService(db);
    const result = await withCompany(1, () => service.match({
      bankStatementId: 9, items: [{ contractNo: 'S26DTX0107', matchedAmount: 20424.96 }],
    }, 3));
    expect(result).toMatchObject({ settlementSynced: false, bankMatchStatus: 'MATCHED' });
    expect(updates.some(item => item.sql.includes('UPDATE export_tax_refund_match'))).toBe(false);
  });
});

describe('补回写与安全撤销', () => {
  const unmatchedMatch = {
    id: 5, contract_no: 'S26DTX0107', bank_statement_id: 9, matched_amount: '20424.96',
    invoice_tax_total: '20424.96', settlement_synced: 0, sync_detail: null,
  };

  it('补回写：settlement_synced 0 → 1 并记录 request_key', async () => {
    const { db, manager, updates } = matchFixture();
    manager.query = jest.fn(async (sql: string, params: any[] = []) => {
      if (sql.includes('FROM export_tax_refund_match WHERE id=? AND company_id=? FOR UPDATE')) return [unmatchedMatch];
      if (sql.includes('FROM bank_refund_statement') && sql.includes('WHERE id=?')) return [BANK_ROW];
      if (sql.includes('FROM export_invoice e')) return [{ contract_no: 'S26DTX0107', order_id: 10 }];
      if (sql.includes('FROM settlement') && sql.includes('WHERE id IN')) return [SETTLEMENT_ROW];
      if (sql.includes('UPDATE export_tax_refund_match')) { updates.push({ sql, params }); return []; }
      return [];
    });
    (db as any).transaction = jest.fn(async (_iso: string, work: any) => work(manager));
    const settlements = settlementStub();
    const service = reconcileService(db, settlements);
    const result = await withCompany(1, () => service.syncSettlement(5, {
      settlementAllocations: [{ settlementId: 100, amount: 20424.96 }],
    }, 3));
    expect(result.settlementSynced).toBe(true);
    expect(settlements.recordRefundEntryInTx).toHaveBeenCalledWith(
      expect.anything(), 100, expect.objectContaining({ request_key: 'tax-match-5-100' }), 3);
    const update = updates.find(item => item.sql.includes('UPDATE export_tax_refund_match'));
    expect(update?.params[0]).toContain('tax-match-5-100');
  });

  it('撤销核销：回退 settlement_refund_entry、扣减流水余额并删除核销记录', async () => {
    const syncedMatch = {
      ...unmatchedMatch, settlement_synced: 1,
      sync_detail: [{ settlement_id: 100, settlement_no: 'JS-A', request_key: 'tax-match-5-100', amount: '20424.96' }],
    };
    const queries: Array<{ sql: string; params: any[] }> = [];
    const { db } = matchFixture();
    const manager = {
      query: jest.fn(async (sql: string, params: any[] = []) => {
        queries.push({ sql, params });
        if (sql.includes('FROM export_tax_refund_match WHERE id=? AND company_id=? FOR UPDATE')) return [syncedMatch];
        if (sql.includes('FROM bank_refund_statement')) return [{ ...BANK_ROW, allocated_amount: '20424.96', match_status: 'MATCHED' }];
        if (sql.includes('FROM settlement WHERE id IN')) return [{ id: 100, settlement_no: 'JS-A', profit_reviewed_at: null }];
        return [];
      }),
    };
    (db as any).transaction = jest.fn(async (_iso: string, work: any) => work(manager));
    const settlements = settlementStub();
    const service = reconcileService(db, settlements);
    const result = await withCompany(1, () => service.remove(5, 3));
    expect(result).toEqual({ removed: true, bankMatchStatus: 'UNMATCHED' });
    expect(settlements.reverseRefundEntryInTx).toHaveBeenCalledWith(
      expect.anything(), 100, 'tax-match-5-100', 3);
    expect(queries.some(item => item.sql.startsWith('DELETE FROM export_tax_refund_match'))).toBe(true);
    const bankUpdate = queries.find(item => item.sql.includes('UPDATE bank_refund_statement'));
    expect(bankUpdate?.params).toEqual([0, 'UNMATCHED', 9, 1]);
  });

  it('已核定最终净利的结算单拦截撤销（400 并点名单号）', async () => {
    const syncedMatch = {
      ...unmatchedMatch, settlement_synced: 1,
      sync_detail: [{ settlement_id: 100, settlement_no: 'JS-A', request_key: 'tax-match-5-100', amount: '20424.96' }],
    };
    const { db } = matchFixture();
    const manager = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('FROM export_tax_refund_match WHERE id=? AND company_id=? FOR UPDATE')) return [syncedMatch];
        if (sql.includes('FROM bank_refund_statement')) return [BANK_ROW];
        if (sql.includes('FROM settlement WHERE id IN')) return [{ id: 100, settlement_no: 'JS-A', profit_reviewed_at: '2026-12-09 08:00:00' }];
        return [];
      }),
    };
    (db as any).transaction = jest.fn(async (_iso: string, work: any) => work(manager));
    const settlements = settlementStub();
    const service = reconcileService(db, settlements);
    await expect(withCompany(1, () => service.remove(5, 3))).rejects.toThrow('结算单 JS-A 已核定最终净利，请先红冲重开后再撤销核销。');
    expect(settlements.reverseRefundEntryInTx).not.toHaveBeenCalled();
  });
});

// =============================================================================
// 单票核对联动（§4.7）与响应封装（Lead 契约 a）
// =============================================================================
describe('单票核对原件区联动', () => {
  it('存在电子税务局报关单与数电进项专票时原件桶自动带出 linked_records 且 done', async () => {
    const invoice: any = {
      id: 1, company_id: 1, invoice_no: 'S26DTX0107', source_url: null, currency: 'USD',
      items: [{ order_id: 2, order_no: 'ORDER', amount: 100 }], receipts: [],
      total_amount: 100, settled: false, receipt_total: 0, receipt_balance: 100, confirmed_fee: 0,
      collection_status: '待收汇',
    };
    const db = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('FROM export_tax_declaration')) return [
          { declaration_no: '223120260005228389001', source_values: { 成交数量: '3300', 美元离岸价: '19800', 数据类型: '已使用' } },
          { declaration_no: '223120260005228389002', source_values: { 成交数量: '1012', 美元离岸价: '6780.40', 数据类型: '已使用' } },
        ];
        if (sql.includes('FROM export_tax_invoice_line')) return [{ line_count: 2, total: '177540.00', refundable: '20424.96' }];
        if (sql.includes('FROM order_main o WHERE')) return [];
        if (sql.includes('FROM settlement s JOIN')) return [];
        if (sql.includes('FROM settlement_receipt a')) return [];
        if (sql.includes('FROM invoice_check_document d')) return [];
        if (sql.includes('FROM settlement_refund_entry')) return [];
        return [];
      }),
    };
    const actor = { id: 3, role: UserRole.FINANCE, menu_keys: ['export-invoices', 'orders', 'contracts', 'settlements'] };
    const sheet = await invoiceChecklist(db as any, invoice, actor);
    const customs = sheet.archives.find(bucket => bucket.kind === '报关单')!;
    const purchase = sheet.archives.find(bucket => bucket.kind === '采购发票')!;
    expect(customs.status).toBe('done');
    expect(customs.linked_records?.[0]).toMatchObject({
      label: '电子税务局报关单（2 条 · 4,312 件）', detail: 'USD 26,580.40 · 状态：已使用',
      route: '/export-tax?tab=declarations&keyword=S26DTX0107',
    });
    expect(purchase.status).toBe('done');
    expect(purchase.linked_records?.[0]).toMatchObject({
      label: '电子税务局数电进项专票（2 行）', detail: '价税合计 ¥177,540.00 · 应退税额 ¥20,424.96',
      route: '/export-tax?tab=invoices&keyword=S26DTX0107',
    });
    expect(sheet.summary.missing_archives).not.toContain('报关单');
    expect(sheet.summary.missing_archives).not.toContain('采购发票');
  });

  it('ResponseInterceptor 分页分支把 summary 透传到顶层且 data/total 契约不变', async () => {
    const interceptor = new ResponseInterceptor();
    const payload = { items: [{ id: 1 }], total: 1, page: 1, size: 20, summary: { readyCount: 1 } };
    const context: any = {};
    const result: any = await firstValueFrom(interceptor.intercept(context, { handle: () => of(payload) } as any));
    expect(result).toEqual({ code: 0, msg: 'ok', data: [{ id: 1 }], total: 1, page: 1, size: 20, summary: { readyCount: 1 } });
  });
});

// =============================================================================
// 权限矩阵与多公司隔离（§4.8 / §6.1）
// =============================================================================
describe('权限矩阵与多公司隔离', () => {
  const reflector = new Reflector();
  const rolesGuard = new RolesGuard(reflector);
  const menuGuard = new MenuGuard(reflector);
  const handler = (name: keyof ExportTaxController) => (ExportTaxController.prototype as any)[name];
  const context = (method: keyof ExportTaxController, user: any) => ({
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
    getHandler: () => handler(method),
    getClass: () => ExportTaxController,
  }) as any;
  const actor = (role: UserRole) => ({ id: 9, role, menu_keys: ['export-tax'] });
  const WRITES: Array<keyof ExportTaxController> = [
    'uploadPreview', 'uploadConfirm', 'preview', 'confirm', 'bindContract', 'confirmMatch',
    'syncMatchSettlement', 'removeMatch', 'settlementCandidates',
  ];
  const READS: Array<keyof ExportTaxController> = ['list', 'listInvoices', 'listBankStatements', 'reconcileList', 'reconcileDetail'];

  it('BUSINESS 调用导入/核销/绑定/撤销全部 403；ADMIN/SUPERVISOR/FINANCE 放行', () => {
    for (const method of WRITES) {
      expect(() => rolesGuard.canActivate(context(method, actor(UserRole.BUSINESS)))).toThrow(ForbiddenException);
      for (const role of [UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE]) {
        expect(rolesGuard.canActivate(context(method, actor(role)))).toBe(true);
      }
    }
  });

  it('只读接口菜单权限：出口退税菜单可读（业务默认可见），无该菜单 403，供应商账号 403', () => {
    const businessDefault = { id: 9, role: UserRole.BUSINESS, menu_keys: null };
    for (const method of READS) {
      expect(menuGuard.canActivate(context(method, businessDefault))).toBe(true);
      expect(() => menuGuard.canActivate(context(method, { ...businessDefault, menu_keys: ['orders'] })))
        .toThrow(ForbiddenException);
      expect(() => menuGuard.canActivate(context(method, { id: 1, type: 'supplier', role: 'SUPPLIER', menu_keys: [] })))
        .toThrow(ForbiddenException);
      expect(() => rolesGuard.canActivate(context(method, { id: 1, type: 'supplier', role: UserRole.BUSINESS })))
        .toThrow(ForbiddenException);
    }
  });

  it('跨公司数据不可见、不可跨公司核销/撤销', async () => {
    const { db } = fakeDb({
      extra: (sql, params) => (sql.includes('WHERE company_id=?') && Number(params?.[0]) !== 1 ? [] : undefined),
    });
    const service = reconcileService(db);
    await expect(withCompany(2, () => service.detail('S26DTX0107'))).rejects.toBeInstanceOf(NotFoundException);
    await expect(withCompany(2, () => service.match({
      bankStatementId: 9, items: [{ contractNo: 'S26DTX0107', matchedAmount: 1 }],
    }, 3))).rejects.toMatchObject({ status: 404 });
  });
});

// =============================================================================
// Lead 契约 b：GET /export-tax/invoices matchSource 逗号多值
// =============================================================================
describe('进项发票列表 matchSource 逗号分隔多值过滤', () => {
  function listDb(captured: Array<{ sql: string; params: unknown[] }>) {
    const query = jest.fn(async (sql: string, params: unknown[] = []) => {
      captured.push({ sql, params });
      if (sql.startsWith('SELECT COUNT(*)')) return [{ total: 0 }];
      return [];
    });
    return { query, manager: { query }, transaction: jest.fn() } as unknown as DataSource;
  }
  const service = (db: DataSource) => new ExportTaxInvoiceService(db, { getNumber: async (_key: string, fallback: number) => fallback } as any);

  it('UNMATCHED,MULTI → IN 查询并展开 PENDING 别名；单值保持兼容', async () => {
    const captured: Array<{ sql: string; params: unknown[] }> = [];
    await withCompany(1, () => service(listDb(captured)).list({ matchSource: 'UNMATCHED,MULTI' }));
    const multi = captured.find(item => item.sql.startsWith('SELECT COUNT(*)'))!;
    expect(multi.sql).toContain('match_source IN (?,?)');
    expect(multi.params).toEqual([1, 'UNMATCHED', 'MULTI']);

    const single: Array<{ sql: string; params: unknown[] }> = [];
    await withCompany(1, () => service(listDb(single)).list({ matchSource: 'MANUAL' }));
    const one = single.find(item => item.sql.startsWith('SELECT COUNT(*)'))!;
    expect(one.sql).toContain('match_source IN (?)');
    expect(one.params).toEqual([1, 'MANUAL']);

    const pending: Array<{ sql: string; params: unknown[] }> = [];
    await withCompany(1, () => service(listDb(pending)).list({ matchSource: 'PENDING' }));
    expect(pending.find(item => item.sql.startsWith('SELECT COUNT(*)'))!.params).toEqual([1, 'UNMATCHED', 'MULTI']);

    await expect(withCompany(1, () => service(listDb([])).list({ matchSource: 'BAD' })))
      .rejects.toBeInstanceOf(BadRequestException);
  });
});

// =============================================================================
// 多笔银行退库水单合并核销（2026-12 退税申报表配水单支持多笔合并）
// =============================================================================
describe('多笔银行退库水单合并核销：推荐算法（全整数分）', () => {
  const cand = (id: number, txDate: string, remaining: number) =>
    ({ id, txDate, remaining, bankSerialNo: 'S-' + id });

  it('真实基准：315,854.91 + 75,922.93 = 391,777.84 → 同日 2 笔 MULTI_SAME_DAY 自动预选', () => {
    const result = recommendRefundFilingBanks(
      [cand(2, '2026-12-09', 75922.93), cand(1, '2026-12-09', 315854.91)],
      391777.84,
    );
    expect(result.mode).toBe('MULTI_SAME_DAY');
    expect(result.ids).toEqual([1, 2]);
    expect(result.hint).toContain('2 笔');
    expect(result.hint).toContain('391777.84');
  });

  it('Tier1 单笔精确匹配优先，同额取最近一笔并提示', () => {
    const result = recommendRefundFilingBanks(
      [cand(1, '2026-12-01', 20424.96), cand(2, '2026-12-09', 20424.96)],
      20424.96,
    );
    expect(result.mode).toBe('SINGLE');
    expect(result.ids).toEqual([2]);
    expect(result.hint).toContain('同额');
  });

  it('Tier2 同日 2~5 笔子集和精确匹配（5 笔也可命中）', () => {
    const result = recommendRefundFilingBanks(
      [cand(1, '2026-12-09', 10), cand(2, '2026-12-09', 20), cand(3, '2026-12-09', 30),
        cand(4, '2026-12-09', 40), cand(5, '2026-12-09', 50)],
      150,
    );
    expect(result.mode).toBe('MULTI_SAME_DAY');
    expect(result.ids).toEqual([1, 2, 3, 4, 5]);
  });

  it('Tier3 最近 25 笔跨日 2~4 笔唯一最优子集；多解与超出最近 25 笔不推荐', () => {
    const unique = recommendRefundFilingBanks([
      cand(1, '2026-12-01', 100), cand(2, '2026-12-02', 200),
    ], 300);
    expect(unique.mode).toBe('MULTI_SUBSET');
    expect(unique.ids).toEqual([1, 2]);

    const ambiguous = recommendRefundFilingBanks([
      cand(1, '2026-12-01', 100), cand(2, '2026-12-02', 200),
      cand(3, '2026-12-01', 150), cand(4, '2026-12-02', 150),
    ], 300);
    expect(ambiguous.mode).toBe('NONE');
    expect(ambiguous.hint).toContain('人工');

    const recent25 = [
      ...Array.from({ length: 25 }, (_, index) => cand(index + 10, '2026-12-0' + ((index % 9) + 1), 1)),
      cand(1, '2020-01-01', 500), cand(2, '2020-01-02', 500),
    ];
    expect(recommendRefundFilingBanks(recent25, 1000).mode).toBe('NONE');
  });

  it('流水ID归一化：新旧字段合并去重、限制 1~10 笔且必须为正整数', () => {
    expect(normalizeBankStatementIds({ bankStatementIds: [2, 2, 1], bankStatementId: 1 })).toEqual([2, 1]);
    expect(() => normalizeBankStatementIds({})).toThrow(BadRequestException);
    expect(() => normalizeBankStatementIds({ bankStatementIds: Array.from({ length: 11 }, (_, i) => i + 1) }))
      .toThrow(BadRequestException);
    expect(() => normalizeBankStatementIds({ bankStatementIds: [1.5] })).toThrow(BadRequestException);
    expect(() => normalizeBankStatementIds({ bankStatementId: 0 })).toThrow(BadRequestException);
  });

  it('瀑布流按 tx_date ASC, id ASC 顺次冲抵，并识别零消耗多余水单', () => {
    const plan = planBankRefundFragments(
      [{ id: 2, txDate: '2026-12-09', remaining: 100 }, { id: 1, txDate: '2026-12-08', remaining: 50 }],
      [{ contractNo: 'A', matchedAmount: 120 }, { contractNo: 'B', matchedAmount: 30 }],
    );
    expect(plan.fragments).toEqual([
      { contractNo: 'A', bankId: 1, amountCents: 5000 },
      { contractNo: 'A', bankId: 2, amountCents: 7000 },
      { contractNo: 'B', bankId: 2, amountCents: 3000 },
    ]);
    expect(plan.unusedBankIds).toEqual([]);

    const extra = planBankRefundFragments(
      [{ id: 1, txDate: '2026-12-09', remaining: 150 }, { id: 2, txDate: '2026-12-09', remaining: 50 }],
      [{ contractNo: 'C', matchedAmount: 100 }],
    );
    expect(extra.unusedBankIds).toEqual([2]);
    expect(extra.fragments).toEqual([{ contractNo: 'C', bankId: 1, amountCents: 10000 }]);

    // 跨日排序：先按交易日升序再按 id 升序；较晚日期的水单若完全未被消耗必须识别为多余水单
    const byDate = planBankRefundFragments(
      [{ id: 1, txDate: '2026-12-10', remaining: 100000 }, { id: 2, txDate: '2026-12-09', remaining: 500000 }],
      [{ contractNo: 'D', matchedAmount: 391777.84 }],
    );
    expect(byDate.fragments).toEqual([{ contractNo: 'D', bankId: 2, amountCents: 39177784 }]);
    expect(byDate.unusedBankIds).toEqual([1]);
  });

  it('分摊拆片：各分片分摊合计精确等于分片金额，仅最后一片携带 complete', () => {
    const fragments = [
      { contractNo: 'C', bankId: 1, amountCents: 31585491 },
      { contractNo: 'C', bankId: 2, amountCents: 7592293 },
    ];
    const split = splitAllocationsByFragment([{
      contractNo: 'C', matchedAmount: 391777.84,
      settlementAllocations: [
        { settlementId: 100, amount: 300000, complete: true },
        { settlementId: 101, amount: 91777.84, complete: true },
      ],
    }], fragments);
    expect(split.get(0)).toEqual([
      { settlementId: 100, amount: 300000, complete: true },
      { settlementId: 101, amount: 15854.91, complete: false },
    ]);
    expect(split.get(1)).toEqual([
      { settlementId: 101, amount: 75922.93, complete: true },
    ]);
    const shares = apportionInvoiceTax(10, [333, 333, 333]);
    expect(shares).toEqual([333, 333, 334]);
    expect(shares.reduce((n, v) => n + v, 0)).toBe(1000);

    // 奇数分尾差：100.01 拆成 33.33 / 66.68，整数分尾差归最后一片，且只有最后一片 complete=true
    const tail = splitAllocationsByFragment([{
      contractNo: 'C', matchedAmount: 100.01,
      settlementAllocations: [{ settlementId: 5, amount: 100.01, complete: true }],
    }], [
      { contractNo: 'C', bankId: 1, amountCents: 3333 },
      { contractNo: 'C', bankId: 2, amountCents: 6668 },
    ]);
    expect(tail.get(0)).toEqual([{ settlementId: 5, amount: 33.33, complete: false }]);
    expect(tail.get(1)).toEqual([{ settlementId: 5, amount: 66.68, complete: true }]);
    expect(tail.get(0)!.reduce((sum, item) => sum + Math.round(item.amount * 100), 0)).toBe(3333);
    expect(tail.get(1)!.reduce((sum, item) => sum + Math.round(item.amount * 100), 0)).toBe(6668);
  });
});

describe('ConfirmRefundMatchDto 多笔水单校验', () => {
  const fieldsOf = async (body: any) =>
    (await validate(plainToInstance(ConfirmRefundMatchDto, body))).map(error => error.property);
  const items = [{ contractNo: 'S26DTX0107', matchedAmount: 100 }];

  it('旧字段 bankStatementId 与新增 bankStatementIds（1~10 整数）均通过', async () => {
    expect(await fieldsOf({ bankStatementId: 9, items })).toEqual([]);
    expect(await fieldsOf({ bankStatementIds: [1, 2], items })).toEqual([]);
    expect(await fieldsOf({ bankStatementIds: [1, 2], bankStatementId: 3, items })).toEqual([]);
  });

  it('空数组 / 超过 10 笔 / 小数 / 字符串均被 class-validator 拦截', async () => {
    expect(await fieldsOf({ bankStatementIds: [], items })).toContain('bankStatementIds');
    expect(await fieldsOf({ bankStatementIds: Array.from({ length: 11 }, (_, i) => i + 1), items }))
      .toContain('bankStatementIds');
    expect(await fieldsOf({ bankStatementIds: [1.5], items })).toContain('bankStatementIds');
    expect(await fieldsOf({ bankStatementIds: ['1'], items })).toContain('bankStatementIds');
  });
});

function multiBankFixture(options: {
  banks: Array<Record<string, any>>;
  settlementRows?: Array<Record<string, any>>;
  invoiceTax?: Record<string, number>;
  orders?: Array<Record<string, any>>;
}) {
  let savedId = 0;
  const saves: Array<Record<string, any>> = [];
  const updates: Array<{ sql: string; params: any[] }> = [];
  const queries: Array<{ sql: string; params: any[] }> = [];
  const manager: any = {
    query: jest.fn(async (sql: string, params: any[] = []) => {
      queries.push({ sql, params });
      if (sql.includes('FROM bank_refund_statement') && sql.includes('FOR UPDATE')) {
        const ids = (Array.isArray(params[0]) ? params[0] : [params[0]]).map(Number);
        return options.banks.filter(bank => ids.includes(Number(bank.id)))
          .sort((a, b) => Number(a.id) - Number(b.id));
      }
      if (sql.includes('FROM export_tax_refund_match WHERE company_id=? AND bank_statement_id=?')) return [];
      if (sql.includes('FROM export_invoice e')) {
        return options.orders ?? [{ contract_no: 'S26DTX0107', order_id: 10 }, { contract_no: 'S26DTX0108', order_id: 11 }];
      }
      if (sql.includes('COALESCE(SUM(refundable_amount)')) {
        const contractNo = String(params[1]);
        return [{ total: options.invoiceTax?.[contractNo] ?? 0 }];
      }
      if (sql.includes('FROM settlement') && sql.includes('WHERE id IN')) {
        const ids = (params[0] as any[]).map(Number);
        return (options.settlementRows ?? []).filter(row => ids.includes(Number(row.id)));
      }
      if (sql.includes('UPDATE bank_refund_statement')) {
        updates.push({ sql, params });
        return [];
      }
      if (sql.includes('UPDATE export_tax_refund_match')) {
        updates.push({ sql, params });
        return [];
      }
      return [];
    }),
    create: jest.fn((_entity: any, data: any) => ({ ...data })),
    save: jest.fn(async (_entity: any, data: any) => {
      const row = { ...data, id: data.id ?? ++savedId };
      saves.push(row);
      return row;
    }),
  };
  const db = {
    transaction: jest.fn(async (_iso: string, work: any) => work(manager)),
  } as unknown as DataSource;
  return { db, manager, saves, updates, queries };
}

describe('确认核销：多笔水单瀑布流与结算拆分回写', () => {
  const B1 = {
    id: 1, bank_serial_no: 'B1', tx_date: '2026-12-09', credit_amount: '315854.91',
    allocated_amount: '0.00', match_status: 'UNMATCHED',
  };
  const B2 = {
    id: 2, bank_serial_no: 'B2', tx_date: '2026-12-09', credit_amount: '75922.93',
    allocated_amount: '0.00', match_status: 'UNMATCHED',
  };

  it('真实基准 391,777.84：拆成 315,854.91 + 75,922.93 两片，结算单分摊精确且不重复入账，B084 日志在事务提交后写', async () => {
    const fixture = multiBankFixture({
      banks: [B1, B2],
      settlementRows: [
        { id: 100, settlement_no: 'JS-A', order_id: 10, refund_status: 'ESTIMATED' },
        { id: 101, settlement_no: 'JS-B', order_id: 10, refund_status: 'ESTIMATED' },
      ],
      invoiceTax: { S26DTX0107: 391777.84 },
    });
    let inTransaction = false;
    (fixture.db as any).transaction = jest.fn(async (_iso: string, work: any) => {
      inTransaction = true;
      try { return await work(fixture.manager); } finally { inTransaction = false; }
    });
    const settlements = settlementStub();
    const changeLog = {
      record: jest.fn(async () => { expect(inTransaction).toBe(false); }),
    };
    const service = reconcileService(fixture.db, settlements, changeLog);
    const result = await withCompany(1, () => service.match({
      bankStatementIds: [2, 1],
      items: [{
        contractNo: 'S26DTX0107', matchedAmount: 391777.84,
        settlementAllocations: [
          { settlementId: 100, amount: 300000, complete: true },
          { settlementId: 101, amount: 91777.84, complete: true },
        ],
      }],
    }, 3));

    expect(result.matchIds).toHaveLength(2);
    expect(result).toMatchObject({ settlementSynced: true, bankMatchStatus: 'MATCHED' });

    const lockQuery = fixture.queries.find(item => item.sql.includes('FROM bank_refund_statement') && item.sql.includes('FOR UPDATE'));
    expect(lockQuery?.sql).toContain('ORDER BY id ASC');
    expect(lockQuery?.sql).toContain('FOR UPDATE');

    const matchRows = new Map<number, any>();
    for (const row of fixture.saves) if (row.contract_no) matchRows.set(Number(row.id), row);
    const fragments = [...matchRows.values()].sort((a, b) => Number(a.bank_statement_id) - Number(b.bank_statement_id));
    expect(fragments.map(row => row.bank_statement_id)).toEqual([1, 2]);
    expect(fragments.map(row => Number(row.matched_amount))).toEqual([315854.91, 75922.93]);
    expect(fragments.reduce((sum, row) => sum + Number(row.matched_amount), 0).toFixed(2)).toBe('391777.84');
    expect(fragments.every(row => row.settlement_synced === 1)).toBe(true);
    expect(fragments.reduce((sum, row) => sum + Number(row.invoice_tax_total), 0).toFixed(2)).toBe('391777.84');

    // 结算单回写：按 settlementId 汇总后精确等于原分摊额；complete 只在每张结算单最后一片为 true
    const calls = settlements.recordRefundEntryInTx.mock.calls.map((call: any[]) => ({
      settlementId: Number(call[1]), dto: call[2],
    }));
    expect(calls).toHaveLength(3);
    const bySettlement = new Map<number, number>();
    for (const call of calls) {
      bySettlement.set(call.settlementId, (bySettlement.get(call.settlementId) ?? 0) + Number(call.dto.amount));
    }
    expect(bySettlement.get(100)).toBe(300000);
    expect(bySettlement.get(101)).toBe(91777.84);
    expect(calls.reduce((sum, call) => sum + Number(call.dto.amount), 0).toFixed(2)).toBe('391777.84');
    expect(new Set(calls.map(call => call.dto.request_key)).size).toBe(3);
    const s100 = calls.filter(call => call.settlementId === 100);
    expect(s100).toHaveLength(1);
    expect(s100[0].dto.complete).toBe(true);
    const s101 = calls.filter(call => call.settlementId === 101);
    expect(s101.map(call => call.dto.complete).sort()).toEqual([false, true]);

    const bankUpdates = fixture.updates.filter(item => item.sql.includes('UPDATE bank_refund_statement'));
    expect(bankUpdates.map(item => item.params)).toEqual([
      [315854.91, 'MATCHED', 1, 1],
      [75922.93, 'MATCHED', 2, 1],
    ]);
    expect(changeLog.record).toHaveBeenCalledTimes(2);
  });

  it('部分核销：水单按瀑布流消耗后状态为 MATCHED / PARTIAL，无结算分摊时仅核销待回写', async () => {
    const fixture = multiBankFixture({
      banks: [
        { id: 1, bank_serial_no: 'B1', tx_date: '2026-12-08', credit_amount: '60.00', allocated_amount: '0.00', match_status: 'UNMATCHED' },
        { id: 2, bank_serial_no: 'B2', tx_date: '2026-12-09', credit_amount: '200.00', allocated_amount: '0.00', match_status: 'UNMATCHED' },
      ],
      invoiceTax: { S26DTX0107: 100 },
    });
    const service = reconcileService(fixture.db);
    const result = await withCompany(1, () => service.match({
      bankStatementIds: [1, 2],
      items: [{ contractNo: 'S26DTX0107', matchedAmount: 100 }],
    }, 3));
    expect(result).toMatchObject({ settlementSynced: false, bankMatchStatus: 'PARTIAL' });
    expect(result.matchIds).toHaveLength(2);
    const bankUpdates = fixture.updates.filter(item => item.sql.includes('UPDATE bank_refund_statement'));
    expect(bankUpdates.map(item => item.params.slice(0, 2))).toEqual([
      [60, 'MATCHED'],
      [40, 'PARTIAL'],
    ]);
    const matchRows = new Map<number, any>();
    for (const row of fixture.saves) if (row.contract_no) matchRows.set(Number(row.id), row);
    expect([...matchRows.values()].map(row => Number(row.matched_amount)).sort((a, b) => a - b)).toEqual([40, 60]);
  });

  it('选中水单存在实际消耗为 0 的多余水单 → 400 拦截且不写任何核销/结算记录', async () => {
    const fixture = multiBankFixture({
      banks: [
        { id: 1, bank_serial_no: 'B1', tx_date: '2026-12-08', credit_amount: '150.00', allocated_amount: '0.00', match_status: 'UNMATCHED' },
        { id: 2, bank_serial_no: 'B2', tx_date: '2026-12-09', credit_amount: '50.00', allocated_amount: '0.00', match_status: 'UNMATCHED' },
      ],
      invoiceTax: { S26DTX0107: 100 },
    });
    const settlements = settlementStub();
    const service = reconcileService(fixture.db, settlements);
    await expect(withCompany(1, () => service.match({
      bankStatementIds: [1, 2],
      items: [{ contractNo: 'S26DTX0107', matchedAmount: 100 }],
    }, 3))).rejects.toThrow('多余水单');
    expect(fixture.manager.save).not.toHaveBeenCalled();
    expect(settlements.recordRefundEntryInTx).not.toHaveBeenCalled();
    expect(fixture.updates).toHaveLength(0);
  });

  it('向后兼容：只传旧字段 bankStatementId 可正常核销；多选列表重复ID自动去重', async () => {
    const fixture = multiBankFixture({
      banks: [{ id: 9, bank_serial_no: 'S9', tx_date: '2026-12-09', credit_amount: '20424.96', allocated_amount: '0.00', match_status: 'UNMATCHED' }],
      invoiceTax: { S26DTX0107: 20424.96 },
    });
    const service = reconcileService(fixture.db);
    const result = await withCompany(1, () => service.match({
      bankStatementIds: [9, 9],
      bankStatementId: 9,
      items: [{ contractNo: 'S26DTX0107', matchedAmount: 20424.96 }],
    }, 3));
    expect(result.matchIds).toHaveLength(1);
    expect(result.bankMatchStatus).toBe('MATCHED');
  });

  it('撤销核销：按 match.bank_statement_id 原路退回该笔水单余额，不影响另一笔分片', async () => {
    const match = {
      id: 6, contract_no: 'S26DTX0107', bank_statement_id: 2, matched_amount: '40.00',
      invoice_tax_total: '40.00', settlement_synced: 0, sync_detail: null,
    };
    const queries: Array<{ sql: string; params: any[] }> = [];
    const fixture = multiBankFixture({ banks: [] });
    const manager = {
      query: jest.fn(async (sql: string, params: any[] = []) => {
        queries.push({ sql, params });
        if (sql.includes('FROM export_tax_refund_match WHERE id=? AND company_id=? FOR UPDATE')) return [match];
        if (sql.includes('FROM bank_refund_statement')) {
          return [{ id: 2, bank_serial_no: 'B2', credit_amount: '200.00', allocated_amount: '40.00' }];
        }
        return [];
      }),
    };
    (fixture.db as any).transaction = jest.fn(async (_iso: string, work: any) => work(manager));
    const service = reconcileService(fixture.db);
    const result = await withCompany(1, () => service.remove(6, 3));
    expect(result).toEqual({ removed: true, bankMatchStatus: 'UNMATCHED' });
    const bankUpdate = queries.find(item => item.sql.includes('UPDATE bank_refund_statement'));
    expect(bankUpdate?.params).toEqual([0, 'UNMATCHED', 2, 1]);
    const lockedBank = queries.find(item => item.sql.includes('FROM bank_refund_statement') && item.sql.includes('FOR UPDATE'));
    expect(lockedBank?.params).toEqual([2, 1]);
  });
});

describe('退税申报表预览接口：多笔水单推荐字段', () => {
  afterEach(() => jest.restoreAllMocks());

  it('真实基准 391,777.84 命中同日两笔 → 返回 recommendedBankStatementIds / matchMode / matchHint / matchedBankIds', async () => {
    jest.spyOn(refundFilingWorkbook, 'parseRefundPurchaseGrid').mockReturnValue({ rows: [] } as any);
    jest.spyOn(refundFilingWorkbook, 'parseRefundExportGrid').mockReturnValue({ rows: [] } as any);
    jest.spyOn(refundFilingWorkbook, 'pairRefundFiling').mockReturnValue({
      meta: { taxNo: '91320102593536520X', taxpayerName: '南京达泰服装有限公司', period: '2026年12月', batch: '002', declaredTotal: 391777.84 },
      purchaseFilename: 'p.xlsx', exportFilename: 'e.xlsx',
      totalAmount: 391777.84, lineCount: 2,
      contracts: [{ contractNo: 'S26DTX0108', matchedAmount: 391777.84, lineCount: 2, linkNos: ['1'], declarationNos: ['2231'], invoiceNos: ['2632'] }],
    } as any);
    const { db } = fakeDb({
      extra: (sql) => {
        if (sql.includes('FROM company_profile')) return [{ name: '南京达泰服装有限公司', tax_no: '91320102593536520X' }];
        if (sql.includes('FROM bank_refund_statement')) return [
          { id: 1, tx_date: '2026-12-09', bank_serial_no: 'B1', credit_amount: '315854.91', allocated_amount: '0.00', match_status: 'UNMATCHED', counterparty_name: null, remark: null },
          { id: 2, tx_date: '2026-12-09', bank_serial_no: 'B2', credit_amount: '75922.93', allocated_amount: '0.00', match_status: 'UNMATCHED', counterparty_name: null, remark: null },
        ];
        if (sql.includes('FROM export_tax_refund_match')) return [];
        if (sql.includes('FROM export_invoice WHERE invoice_no')) return [];
        return undefined;
      },
    });
    const service = reconcileService(db);
    const result: any = await withCompany(1, () => service.previewRefundFiling(
      { rows: [], filename: 'p.xlsx' }, { rows: [], filename: 'e.xlsx' },
    ));
    expect(result.recommendedBankStatementIds).toEqual([1, 2]);
    expect(result.matchMode).toBe('MULTI_SAME_DAY');
    expect(result.matchHint).toContain('2 笔');
    expect(result.matchHint).toContain('391777.84');
    expect(result.recommendedBank).toBeNull();
    expect(result.bankCandidates).toHaveLength(2);
    expect(result.contracts[0]).toMatchObject({ contractNo: 'S26DTX0108', alreadyMatched: false, matchedBankIds: [] });
  });

  it('previewRefundFiling 无推荐水单(NONE)时仍对全部候选水单做防重标记，且不可写(RECEIVED)结算单不自动带出 defaultAllocations', async () => {
    jest.spyOn(refundFilingWorkbook, 'parseRefundPurchaseGrid').mockReturnValue({ rows: [] } as any);
    jest.spyOn(refundFilingWorkbook, 'parseRefundExportGrid').mockReturnValue({ rows: [] } as any);
    jest.spyOn(refundFilingWorkbook, 'pairRefundFiling').mockReturnValue({
      meta: { taxNo: '91320102593536520X', taxpayerName: '南京达泰服装有限公司', period: '2026年12月', batch: '003', declaredTotal: 500 },
      purchaseFilename: 'p.xlsx', exportFilename: 'e.xlsx',
      totalAmount: 500, lineCount: 1,
      contracts: [{ contractNo: 'S26DTX0201', matchedAmount: 500, lineCount: 1, linkNos: ['1'], declarationNos: ['2231'], invoiceNos: ['2632'] }],
    } as any);
    const { db } = fakeDb({
      extra: (sql) => {
        if (sql.includes('FROM company_profile')) return [{ name: '南京达泰服装有限公司', tax_no: '91320102593536520X' }];
        if (sql.includes('FROM bank_refund_statement')) return [
          { id: 9, tx_date: '2026-12-09', bank_serial_no: 'B9', credit_amount: '800.00', allocated_amount: '0.00', match_status: 'UNMATCHED', counterparty_name: null, remark: null },
        ];
        if (sql.includes('FROM export_tax_refund_match')) return [
          { contract_no: 'S26DTX0201', bank_statement_id: 9 },
        ];
        if (sql.includes('FROM export_invoice WHERE invoice_no')) return [{ id: 50 }];
        if (sql.includes('FROM export_invoice_item')) return [{ order_id: 60, order_amount: '1000.00' }];
        if (sql.includes('FROM settlement WHERE company_id')) return [
          { id: 70, settlement_no: 'JS-70', order_id: 60, refund_status: 'RECEIVED', tax_refund: '500.00', profit_reviewed_at: null },
        ];
        if (sql.includes('FROM order_main WHERE id IN')) return [{ id: 60, order_no: 'ORD-60', style_no: 'ST-60' }];
        return undefined;
      },
    });
    const service = reconcileService(db);
    const result: any = await withCompany(1, () => service.previewRefundFiling(
      { rows: [], filename: 'p.xlsx' }, { rows: [], filename: 'e.xlsx' },
    ));
    expect(result.matchMode).toBe('NONE');
    expect(result.contracts[0].matchedBankIds).toEqual([9]);
    expect(result.contracts[0].defaultAllocations).toEqual([]);
  });

  it('match() 按瀑布流实际分片查重：B 合同曾核销水单1但本次只分配到水单2时不误报 409', async () => {
    const fixture = multiBankFixture({
      banks: [
        { id: 1, bank_serial_no: 'B1', tx_date: '2026-12-01', credit_amount: '100.00', allocated_amount: '0.00', match_status: 'UNMATCHED' },
        { id: 2, bank_serial_no: 'B2', tx_date: '2026-12-02', credit_amount: '100.00', allocated_amount: '0.00', match_status: 'UNMATCHED' },
      ],
    });
    const origQuery = fixture.manager.query;
    fixture.manager.query = jest.fn(async (sql: string, params: any[] = []) => {
      if (sql.includes('FROM export_tax_refund_match WHERE company_id=? AND bank_statement_id=? AND contract_no IN (?)')) {
        const [, bankId, contractNos] = params;
        if (Number(bankId) === 1 && Array.isArray(contractNos) && contractNos.includes('C-B')) {
          return [{ contract_no: 'C-B' }];
        }
        return [];
      }
      return origQuery(sql, params);
    });
    const service = reconcileService(fixture.db);
    const res = await withCompany(1, () => service.match({
      bankStatementIds: [1, 2],
      items: [
        { contractNo: 'C-A', matchedAmount: 100 },
        { contractNo: 'C-B', matchedAmount: 100 },
      ],
    }, 3));
    expect(res.matchIds).toHaveLength(2);
    expect(fixture.saves).toEqual([
      expect.objectContaining({ contract_no: 'C-A', bank_statement_id: 1, matched_amount: 100 }),
      expect.objectContaining({ contract_no: 'C-B', bank_statement_id: 2, matched_amount: 100 }),
    ]);
  });
});

describe('申报核销剩余额度', () => {
  it('同日21笔时也能找出最早两笔', () => {
    const banks = Array.from({ length: 21 }, (_, i) => ({
      id: i + 1, txDate: '2026-05-01', remaining: [315854.91, 75922.93][i] ?? 10,
    }));
    expect(recommendRefundFilingBanks(banks, 391777.84).ids).toEqual([1, 2]);
  });
  it('未签名的旧自动核销请求须先重新预览，不能换水单重复提交', async () => {
    const service = reconcileService(matchFixture().db);
    await expect(withCompany(1, () => service.match({
      bankStatementId: 3, remark: '退税申报表自动核销（202605 批次001）',
      items: [{ contractNo: 'A', matchedAmount: 391777.84 }],
    }, 3))).rejects.toThrow('重新上传');
  });
});

describe('分片回写和历史申报表核对', () => {
  it('旧版备注与数字年月归一，同合同不同批次可独立办理', () => {
    const { remainingFilingAmount, filingKey } = require('../refund-filing-state');
    const history = [{ contract_no: 'A', remark: '退税申报表自动核销（2026年5月 批次001）', matched_amount: 75922.93 }];
    const item = { contractNo: 'A', matchedAmount: 391777.84 };
    expect(remainingFilingAmount(filingKey('202605', '1'), item, history)).toBe(315854.91);
    expect(remainingFilingAmount(filingKey('202605', '2'), item, history)).toBe(391777.84);
  });
});
