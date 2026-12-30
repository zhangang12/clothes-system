import { BadRequestException } from '@nestjs/common';
import { withCompany } from '../../../common/company-scope';
import { FinancePeriodService } from '../finance-period.service';

function createPeriodEnv(opts?: {
  draftCount?: number;
  bankUnmatched?: number;
  refundPending?: number;
  reimbDeferred?: number;
  nextMonthPostedCount?: number;
  balanced?: boolean;
}) {
  const periods: any[] = [];
  const vouchers: any[] = [];
  const voucherLines: any[] = [];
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

  const periodRepo = makeRepo(periods);
  const voucherRepo = makeRepo(vouchers);
  const voucherLineRepo = makeRepo(voucherLines);

  const entityMap = new Map<string, any>([
    ['FinPeriod', periodRepo],
    ['FinVoucher', voucherRepo],
    ['FinVoucherLine', voucherLineRepo],
  ]);

  const counts = {
    draftCount: opts?.draftCount ?? 0,
    bankUnmatched: opts?.bankUnmatched ?? 0,
    refundPending: opts?.refundPending ?? 0,
    reimbDeferred: opts?.reimbDeferred ?? 0,
    nextMonthPostedCount: opts?.nextMonthPostedCount ?? 0,
  };

  const db = {
    query: jest.fn(async (sql: string) => {
      if (sql.includes("status = 'DRAFT'")) return [{ cnt: counts.draftCount }];
      if (sql.includes('fin_bank_statement')) return [{ cnt: counts.bankUnmatched }];
      if (sql.includes('fin_refund_filing_batch')) return [{ cnt: counts.refundPending }];
      if (sql.includes('fin_reimbursement')) return [{ cnt: counts.reimbDeferred }];
      if (sql.includes("status = 'POSTED'")) return [{ cnt: counts.nextMonthPostedCount }];
      return [{ cnt: 0 }];
    }),
    transaction: jest.fn(async (fn: any) =>
      fn({
        findOne: (E: any, o: any) => entityMap.get(E.name).findOne(o),
        create: (E: any, d: any) => entityMap.get(E.name).create(d),
        save: (E: any, d: any) => entityMap.get(E.name).save(d),
        delete: (E: any, w: any) => entityMap.get(E.name).delete(w),
      }),
    ),
  };

  const setupSvc = { ensureInitialized: jest.fn(async () => undefined) };
  const balanced = opts?.balanced ?? true;
  const ledgerSvc = {
    getTrialBalance: jest.fn(async () => ({
      openingBalanced: balanced,
      periodBalanced: balanced,
      endingBalanced: balanced,
      rows: [
        { code: '600101', name: '外销收入', category: 'PL', is_leaf: 1, endingDebit: 0, endingCredit: 10000 },
        { code: '640101', name: '外销成本', category: 'PL', is_leaf: 1, endingDebit: 6000, endingCredit: 0 },
        { code: '660209', name: '办公费', category: 'PL', is_leaf: 1, endingDebit: 500, endingCredit: 0 },
        { code: '410301', name: '本年利润', category: 'EQ', is_leaf: 1, endingDebit: 0, endingCredit: 1000 },
      ],
    })),
  };

  const createdPayloads: any[] = [];
  const voucherSvc = {
    createSystemVoucher: jest.fn(async (_em: any, payload: any) => {
      createdPayloads.push(payload);
      const saved = await voucherRepo.save({
        company_id: payload.companyId,
        voucher_word: payload.voucherWord,
        voucher_no: createdPayloads.length,
        memo: payload.memo,
        status: payload.status,
      });
      for (const ln of payload.lines) {
        await voucherLineRepo.save({ company_id: payload.companyId, voucher_id: saved.id, ...ln });
      }
      return saved;
    }),
  };

  const service = new FinancePeriodService(
    db as any,
    setupSvc as any,
    ledgerSvc as any,
    voucherSvc as any,
    periodRepo as any,
    voucherRepo as any,
  );

  return { service, counts, periods, vouchers, voucherLines, createdPayloads };
}

describe('FinancePeriodService (Phase 4)', () => {
  it('blocks closing when draft vouchers exist', async () => {
    const env = createPeriodEnv({ draftCount: 2 });
    await withCompany(1, async () => {
      const checks = await env.service.getChecks('2026-11');
      expect(checks.canClose).toBe(false);
      await expect(env.service.closePeriod('2026-11', 1)).rejects.toThrow(BadRequestException);
    });
  });

  it('closes regular month creating PL transfer voucher into 410301', async () => {
    const env = createPeriodEnv();
    await withCompany(1, async () => {
      const res = await env.service.closePeriod('2026-11', 9);
      expect(res.status).toBe('CLOSED');
      expect(res.transferVouchers).toHaveLength(1);
      expect(env.createdPayloads[0].voucherWord).toBe('转');
      const line4103 = env.createdPayloads[0].lines.find((l: any) => l.accountCode === '410301');
      expect(line4103).toBeDefined();
      expect(line4103.credit).toBe(3500);
      expect(env.periods.some((p) => p.period === '2026-12' && p.status === 'OPEN')).toBe(true);
    });
  });

  it('closes December creating both PL transfer and year-end retained earnings transfer (410301 to 410406)', async () => {
    const env = createPeriodEnv();
    await withCompany(1, async () => {
      const res = await env.service.closePeriod('2026-12', 9);
      expect(res.status).toBe('CLOSED');
      expect(res.transferVouchers).toHaveLength(2);
      const yrPayload = env.createdPayloads[1];
      expect(yrPayload.voucherWord).toBe('转');
      expect(yrPayload.lines).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ accountCode: '410301', debit: 4500, credit: 0 }),
          expect.objectContaining({ accountCode: '410406', debit: 0, credit: 4500 }),
        ]),
      );
    });
  });

  it('blocks Q-10 reopen when next month has posted vouchers, and allows reopen with reason when zero', async () => {
    const env = createPeriodEnv({ nextMonthPostedCount: 1 });
    await withCompany(1, async () => {
      await env.service.closePeriod('2026-11', 9);
      await expect(env.service.reopenPeriod('2026-11', '   ', 1)).rejects.toThrow(BadRequestException);
      await expect(env.service.reopenPeriod('2026-11', '补录手续费凭证', 1)).rejects.toThrow(BadRequestException);

      env.counts.nextMonthPostedCount = 0;
      const reopened = await env.service.reopenPeriod('2026-11', '补录手续费凭证', 1);
      expect(reopened.status).toBe('REOPENED');
      expect(reopened.reopenReason).toBe('补录手续费凭证');
      expect(reopened.transferVouchers).toHaveLength(0);
      expect(env.vouchers).toHaveLength(0);
      expect(env.voucherLines).toHaveLength(0);
    });
  });
});
