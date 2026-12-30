import { BadRequestException } from '@nestjs/common';
import { withCompany } from '../../../common/company-scope';
import { PRESET_BANK_ACCOUNTS, PRESET_FIN_ACCOUNTS } from '../finance-presets';
import { FinanceVoucherService } from '../finance-voucher.service';

function createVoucherEnv() {
  const accounts = PRESET_FIN_ACCOUNTS.map((a, i) => ({ ...a, id: i + 1, company_id: 1, enabled: 1 }));
  const banks = PRESET_BANK_ACCOUNTS.map((b, i) => ({ ...b, id: i + 1, company_id: 1, enabled: 1 }));
  const periods: any[] = [{ id: 1, company_id: 1, period: '2026-12', status: 'OPEN' }];
  const opens: any[] = [
    { id: 1, company_id: 1, period: '2026-12', account_code: '10020101', debit: '10000.00', credit: '0.00', locked: 0 },
  ];
  const vouchers: any[] = [];
  const lines: any[] = [];
  let seq = 100;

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
          const rec = { ...item, id: seq++, created_at: new Date(), updated_at: new Date() };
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

  const accountRepo = makeRepo(accounts);
  const bankRepo = makeRepo(banks);
  const periodRepo = makeRepo(periods);
  const voucherRepo = makeRepo(vouchers);
  const lineRepo = makeRepo(lines);

  const entityMap = new Map<string, any>([
    ['FinAccount', accountRepo],
    ['FinBankAccount', bankRepo],
    ['FinPeriod', periodRepo],
    ['FinVoucher', voucherRepo],
    ['FinVoucherLine', lineRepo],
  ]);

  const em = {
    find: (E: any, opts: any) => entityMap.get(E.name).find(opts),
    findOne: (E: any, opts: any) => entityMap.get(E.name).findOne(opts),
    create: (E: any, data: any) => entityMap.get(E.name).create(data),
    save: (E: any, data: any) => entityMap.get(E.name).save(data),
    delete: (E: any, where: any) => entityMap.get(E.name).delete(where),
    query: jest.fn(async (sql: string, params: any[]) => {
      if (sql.includes('MAX(voucher_no)')) {
        const [cid, period, word] = params;
        const max = vouchers
          .filter((v) => v.company_id === cid && v.period === period && v.voucher_word === word)
          .reduce((m, v) => Math.max(m, Number(v.voucher_no)), 0);
        return [{ next_no: max + 1 }];
      }
      return [];
    }),
    createQueryBuilder: jest.fn(() => {
      let lockedPeriod = '';
      const qb: any = {
        update: () => qb,
        set: () => qb,
        where: (_sql: string, params: any) => {
          lockedPeriod = params.period;
          return qb;
        },
        execute: async () => {
          for (const o of opens) {
            if (o.period <= lockedPeriod) o.locked = 1;
          }
        },
      };
      return qb;
    }),
  };

  const db = {
    transaction: jest.fn(async (fn: any) => fn(em)),
    getRepository: jest.fn(() => ({ findOne: async () => ({ id: 1, name: '测试核算主体' }) })),
    query: jest.fn(async (sql: string) => {
      if (sql.includes('FROM sys_user')) return [{ id: 1, display_name: '测试财务' }];
      return [];
    }),
  };

  const setup = { ensureInitialized: jest.fn(async () => undefined) };
  const svc = new FinanceVoucherService(
    db as any,
    setup as any,
    voucherRepo as any,
    lineRepo as any,
    accountRepo as any,
    bankRepo as any,
  );

  return { svc, vouchers, lines, opens };
}

describe('FinanceVoucherService', () => {
  it('rejects parent account, unbalanced totals, and missing counterparty on AR/AP accounts', async () => {
    const { svc } = createVoucherEnv();
    await withCompany(1, async () => {
      await expect(
        svc.createVoucher(
          {
            voucherDate: '2026-12-10',
            memo: '上级科目测试',
            lines: [
              { summary: '借方', accountCode: '1002', debit: 100, credit: 0 },
              { summary: '贷方', accountCode: '400101', debit: 0, credit: 100 },
            ],
          },
          1,
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        svc.createVoucher(
          {
            voucherDate: '2026-12-10',
            memo: '不平衡测试',
            lines: [
              { summary: '借方', accountCode: '10020101', debit: 100, credit: 0 },
              { summary: '贷方', accountCode: '400101', debit: 0, credit: 90 },
            ],
          },
          1,
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        svc.createVoucher(
          {
            voucherDate: '2026-12-10',
            memo: '缺往来单位测试',
            lines: [
              { summary: '采购', accountCode: '140501', debit: 500, credit: 0 },
              { summary: '应付', accountCode: '220201', debit: 0, credit: 500 },
            ],
          },
          1,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  it('posts voucher, locks opening balances, and creates red-letter reversal + editable correction on reverse', async () => {
    const { svc, opens } = createVoucherEnv();
    await withCompany(1, async () => {
      const draft = await svc.createVoucher(
        {
          voucherDate: '2026-12-12',
          memo: '采购面料入库',
          attachmentCount: 2,
          lines: [
            { summary: '面料入库', accountCode: '140501', debit: 1000, credit: 0 },
            { summary: '待抵扣税额', accountCode: '222102', debit: 130, credit: 0 },
            {
              summary: '应付供应商',
              accountCode: '220201',
              counterpartyType: 'SUPPLIER',
              counterpartyName: '示例面料供应商',
              debit: 0,
              credit: 1130,
            },
          ],
        },
        1,
      );

      expect(draft.status).toBe('DRAFT');
      expect(draft.voucher_no).toBe(1);
      expect(opens[0].locked).toBe(0);

      const posted = await svc.postVoucher(draft.id, 1);
      expect(posted.status).toBe('POSTED');
      expect(opens[0].locked).toBe(1);

      const rev = await svc.reverseVoucher(posted.id, '往来单位需更正', 1);
      expect(rev.original.status).toBe('REVERSED');
      expect(rev.reversal.status).toBe('POSTED');
      expect(rev.reversal.debit_total).toBe(-1130);
      expect(rev.reversal.lines[0].debit).toBe(-1000);
      expect(rev.correction.status).toBe('DRAFT');
      expect(rev.correction.editable_lines).toBe(1);
      expect(rev.correction.debit_total).toBe(1130);
    });
  });
});
