import { withCompany } from '../../../common/company-scope';
import { PRESET_BANK_ACCOUNTS } from '../finance-presets';
import { FinanceBankService } from '../finance-bank.service';

function createBankEnv() {
  const banks = PRESET_BANK_ACCOUNTS.map((b, i) => ({ ...b, id: i + 1, company_id: 1, enabled: 1 }));
  const stmts: any[] = [];
  const logs: any[] = [];
  const refunds: any[] = [];
  const vouchers: any[] = [];
  const vLines: any[] = [];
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
          const rec = { ...item, id: seq++ };
          store.push(rec);
          return rec;
        }
        const idx = store.findIndex((r) => r.id === item.id);
        if (idx >= 0) store[idx] = { ...store[idx], ...item };
        return store[idx] ?? item;
      });
      return Array.isArray(d) ? out : out[0];
    }),
    delete: jest.fn(async (where: any) => {
      for (let i = store.length - 1; i >= 0; i--) {
        if (matchWhere(store[i], where)) store.splice(i, 1);
      }
    }),
  });

  const bankRepo = makeRepo(banks);
  const stmtRepo = makeRepo(stmts);
  const logRepo = makeRepo(logs);
  const refundRepo = makeRepo(refunds);
  const voucherRepo = makeRepo(vouchers);
  const lineRepo = makeRepo(vLines);

  const entityMap = new Map<string, any>([
    ['FinBankAccount', bankRepo],
    ['FinBankStatement', stmtRepo],
    ['FinBankDispatchLog', logRepo],
    ['BankRefundStatement', refundRepo],
    ['FinVoucher', voucherRepo],
    ['FinVoucherLine', lineRepo],
  ]);

  const em = {
    find: (E: any, opts: any) => entityMap.get(E.name).find(opts),
    findOne: (E: any, opts: any) => entityMap.get(E.name).findOne(opts),
    create: (E: any, d: any) => entityMap.get(E.name).create(d),
    save: (E: any, d: any) => entityMap.get(E.name).save(d),
    delete: (E: any, where: any) => entityMap.get(E.name).delete(where),
  };

  const db = { transaction: jest.fn(async (fn: any) => fn(em)) };
  const files = { detectExt: jest.fn(() => '.xlsx') };
  const setup = { ensureInitialized: jest.fn(async () => undefined) };

  let lastVoucherPayload: any = null;
  const voucherSvc = {
    createSystemVoucher: jest.fn(async (_em: any, payload: any) => {
      lastVoucherPayload = payload;
      const v = await voucherRepo.save({
        company_id: payload.companyId,
        voucher_word: '记',
        voucher_no: 1,
        status: 'DRAFT',
      });
      return v;
    }),
    getVoucher: jest.fn(async (id: number) => ({ id, voucher_word: '记', voucher_no: 1, status: 'DRAFT' })),
  };

  const svc = new FinanceBankService(
    db as any,
    files as any,
    setup as any,
    voucherSvc as any,
    bankRepo as any,
    stmtRepo as any,
    logRepo as any,
    voucherRepo as any,
    refundRepo as any,
  );

  return { svc, stmts, logs, refunds, vouchers, getLastPayload: () => lastVoucherPayload };
}

describe('FinanceBankService', () => {
  it('deduplicates imported rows and bridges incoming TAX_REFUND into bank_refund_statement', async () => {
    const { svc, stmts, refunds } = createBankEnv();
    await withCompany(1, async () => {
      const res = await svc.confirmImport(
        {
          bankAccountId: 1,
          filename: 'sample_njcb.xlsx',
          rows: [
            {
              txDate: '2026-12-08',
              serialNo: 'SYN-TX-001',
              direction: 'IN',
              amount: 25000,
              counterpartyName: '示例国库经收处',
              summary: '电子退库 出口退税',
              bizKind: 'TAX_REFUND',
            },
            {
              txDate: '2026-12-08',
              serialNo: 'SYN-TX-001',
              direction: 'IN',
              amount: 25000,
              counterpartyName: '示例国库经收处',
              summary: '电子退库 出口退税',
              bizKind: 'TAX_REFUND',
            },
          ],
        },
        1,
      );
      expect(res.insertedCount).toBe(1);
      expect(res.skippedDuplicateCount).toBe(1);
      expect(res.bridgedRefundCount).toBe(1);
      expect(stmts).toHaveLength(1);
      expect(refunds).toHaveLength(1);
      expect(refunds[0].fin_statement_id).toBe(stmts[0].id);
    });
  });

  it('creates 3-line FX receipt voucher with bank fee, supports dispatch/return, and unmatches draft', async () => {
    const { svc, stmts, logs, vouchers, getLastPayload } = createBankEnv();
    await withCompany(1, async () => {
      await svc.confirmImport(
        {
          bankAccountId: 5, // 宁波银行美元户
          filename: 'sample_usd.xlsx',
          rows: [
            {
              txDate: '2026-12-10',
              serialNo: 'SYN-USD-001',
              direction: 'IN',
              amount: 1000,
              counterpartyName: 'EXAMPLE BUYER LTD',
              summary: '外销收汇',
              bizKind: 'RECEIPT',
            },
          ],
        },
        1,
      );
      const id = stmts[0].id;
      await svc.dispatchStatements({ statementIds: [id], remark: '核对水单' }, 1);
      expect(stmts[0].dispatch_status).toBe('PUSHED');
      await svc.returnStatement(id, { reason: '待补收汇水单' }, 2);
      expect(stmts[0].dispatch_status).toBe('RETURNED');

      await svc.matchStatement(
        id,
        {
          offsetAccountCode: '112202',
          counterpartyType: 'CUSTOMER',
          counterpartyName: 'EXAMPLE BUYER LTD',
          fxRate: 7.2,
          fxRateSource: 'MANUAL',
          feeOrigAmount: 20,
        },
        1,
      );
      const payload = getLastPayload();
      expect(payload.lines).toHaveLength(3);
      expect(payload.lines[0].debit).toBe(7200);
      expect(payload.lines[1].accountCode).toBe('660303');
      expect(payload.lines[1].debit).toBe(144);
      expect(payload.lines[2].accountCode).toBe('112202');
      expect(payload.lines[2].credit).toBe(7344);
      expect(payload.lines[2].origAmount).toBe(1020);
      expect(stmts[0].match_status).toBe('MATCHED');

      await svc.unmatchStatement(id, 1);
      expect(stmts[0].match_status).toBe('UNMATCHED');
      expect(stmts[0].voucher_id).toBeNull();
      expect(vouchers).toHaveLength(0);
      expect(logs.map((l) => l.action)).toEqual(['PUSH', 'RETURN', 'MATCH', 'UNMATCH']);
    });
  });
});
