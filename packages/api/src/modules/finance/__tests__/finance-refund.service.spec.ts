import { BadRequestException } from '@nestjs/common';
import { withCompany } from '../../../common/company-scope';
import { FinanceRefundService } from '../finance-refund.service';

function createRefundEnv() {
  const invoices: any[] = [];
  const batches: any[] = [];
  const lines: any[] = [];
  const stmts: any[] = [];
  const banks: any[] = [{ id: 1, company_id: 1, account_code: '10020101', bank_name: '南京银行基本户', currency: 'CNY' }];
  const vouchers: any[] = [];
  const logs: any[] = [];
  let seq = 1;

  const matchWhere = (row: any, where: any = {}) =>
    Object.entries(where).every(([k, v]) => {
      if (v && typeof v === 'object' && '_type' in v && (v as any)._type === 'in') {
        return ((v as any)._value as any[]).includes(row[k]);
      }
      return row[k] === v;
    });

  const makeRepo = (store: any[]) => ({
    find: jest.fn(async ({ where }: any = {}) => store.filter((r) => matchWhere(r, where))),
    findOne: jest.fn(async ({ where }: any = {}) => store.find((r) => matchWhere(r, where)) ?? null),
    create: jest.fn((d: any) => ({ ...d })),
    save: jest.fn(async (d: any) => {
      const arr = Array.isArray(d) ? d : [d];
      const out = arr.map((item) => {
        if (!item.id) {
          const rec = { ...item, id: seq++, imported_at: new Date() };
          store.push(rec);
          return rec;
        }
        const idx = store.findIndex((r) => r.id === item.id);
        if (idx >= 0) store[idx] = { ...store[idx], ...item };
        return store[idx] ?? item;
      });
      return Array.isArray(d) ? out : out[0];
    }),
  });

  const invRepo = makeRepo(invoices);
  const batchRepo = makeRepo(batches);
  const lineRepo = makeRepo(lines);
  const stmtRepo = makeRepo(stmts);
  const bankRepo = makeRepo(banks);
  const voucherRepo = makeRepo(vouchers);
  const logRepo = makeRepo(logs);

  const entityMap = new Map<string, any>([
    ['FinTaxInvoice', invRepo],
    ['FinRefundFilingBatch', batchRepo],
    ['FinRefundFilingLine', lineRepo],
    ['FinBankStatement', stmtRepo],
    ['FinBankAccount', bankRepo],
    ['FinVoucher', voucherRepo],
    ['FinBankDispatchLog', logRepo],
  ]);

  const em = {
    find: (E: any, opts: any) => entityMap.get(E.name).find(opts),
    findOne: (E: any, opts: any) => entityMap.get(E.name).findOne(opts),
    create: (E: any, d: any) => entityMap.get(E.name).create(d),
    save: (E: any, d: any) => entityMap.get(E.name).save(d),
  };

  const db = {
    transaction: jest.fn(async (fn: any) => fn(em)),
    query: jest.fn(async (sql: string) => {
      if (sql.includes('FROM export_tax_declaration')) {
        return [
          {
            declaration_no: '230120260000000000001',
            contract_no: 'S26DTX0001',
            export_date: '2026-12-15',
            source_values: { 人民币离岸价: '100000.00' },
          },
        ];
      }
      if (sql.includes('FROM fin_refund_filing_line')) return [];
      if (sql.includes('FROM export_tax_invoice_line')) return [{ contract_no: 'S26DTX0001', amt: 78000, supplier: '示例供应商' }];
      return [];
    }),
  };

  let lastVoucherPayload: any = null;
  const voucherSvc = {
    createSystemVoucher: jest.fn(async (_em: any, payload: any) => {
      lastVoucherPayload = payload;
      const v = await voucherRepo.save({ company_id: 1, voucher_word: '记', voucher_no: 7, status: 'DRAFT' });
      return v;
    }),
    getVoucher: jest.fn(async (id: number) => ({ id, voucher_word: '记', voucher_no: 7, status: 'DRAFT' })),
  };

  const svc = new FinanceRefundService(
    db as any,
    { detectExt: () => '.xlsx' } as any,
    { ensureInitialized: jest.fn(async () => undefined) } as any,
    voucherSvc as any,
    invRepo as any,
    batchRepo as any,
    lineRepo as any,
    stmtRepo as any,
    bankRepo as any,
    voucherRepo as any,
  );

  return { svc, invoices, batches, lines, stmts, getLastPayload: () => lastVoucherPayload };
}

describe('FinanceRefundService', () => {
  it('locks confirmed refund invoices out of VAT deduction ticking (Q-18)', async () => {
    const { svc, invoices } = createRefundEnv();
    invoices.push({
      id: 1, company_id: 1, invoice_no: 'SYN-RF-001', usage_type: 'UNKNOWN', deduct_tick_flag: 1,
    });
    await withCompany(1, async () => {
      const res = await svc.confirmRefundSheet({
        period: '2026-12',
        filename: 'refund_confirm.xlsx',
        rows: [
          {
            kind: 'SPECIAL', invoiceNo: 'SYN-RF-001', amount: 1000, taxAmount: 130, invoiceStatus: '正常',
          },
        ],
      });
      expect(res.updatedCount).toBe(1);
      expect(invoices[0].usage_type).toBe('REFUND');
      expect(invoices[0].deduct_tick_flag).toBe(0);
    });
  });

  it('creates Scheme C voucher crediting 222102 directly (no 122105) and blocks OVER_LIMIT_ALERT batches', async () => {
    const { svc, batches, lines, stmts, getLastPayload } = createRefundEnv();
    batches.push({
      id: 10, company_id: 1, filing_period: '202612', batch_no: '1',
      refundable_total: '1000.00', diff_cost_total: '0.05', status: 'IMPORTED', matched_amount: '0.00',
    });
    lines.push({
      id: 11, batch_id: 10, company_id: 1, invoice_no: 'SYN-RF-001', diff_status: 'DIFF_TO_COST',
    });
    stmts.push({
      id: 20, company_id: 1, bank_account_id: 1, tx_date: '2026-12-20',
      direction: 'IN', amount: '1000.00', match_status: 'UNMATCHED', dispatch_status: 'UNPUSHED',
    });

    await withCompany(1, async () => {
      await svc.matchBatchCash(10, { bankStatementId: 20 }, 1);
      const payload = getLastPayload();
      expect(payload.lines.some((l: any) => l.accountCode === '122105')).toBe(false);
      expect(payload.lines.find((l: any) => l.accountCode === '222102').credit).toBe(1000.05);
      expect(payload.lines.find((l: any) => l.accountCode === '640102').debit).toBe(0.05);
      expect(payload.lines.find((l: any) => l.accountCode === '10020101').debit).toBe(1000);
      expect(batches[0].status).toBe('MATCHED');

      // 超过 0.10 元负差额阻断核销
      batches.push({
        id: 30, company_id: 1, filing_period: '202612', batch_no: '2',
        refundable_total: '1000.00', diff_cost_total: '-5.00', status: 'IMPORTED',
      });
      lines.push({ id: 31, batch_id: 30, company_id: 1, invoice_no: 'SYN-RF-BAD', diff_status: 'OVER_LIMIT_ALERT' });
      await expect(svc.matchBatchCash(30, { bankStatementId: 20 }, 1)).rejects.toThrow(BadRequestException);
    });
  });

  it('previews December year-end undeclared customs declarations', async () => {
    const { svc } = createRefundEnv();
    await withCompany(1, async () => {
      const p = await svc.previewYearEndAccrual('2026');
      expect(p.totalUndeclaredCount).toBe(1);
      expect(p.totalFobRmb).toBe(100000);
      expect(p.totalEstimatedCost).toBe(78000);
    });
  });
});
