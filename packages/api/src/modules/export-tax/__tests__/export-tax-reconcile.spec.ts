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
  allocateSettlementCandidates, annotateReconcileSuggestions, buildReconcileRows, buildReconcileSummary,
  findSubsetSum, recommendRefundMatches, type BankSource, type DeclarationSource, type InvoiceSource,
  type MatchSource, type ReconcileSource,
} from '../export-tax-reconcile.service';
import { ExportTaxReconcileService } from '../export-tax-reconcile.service';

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
