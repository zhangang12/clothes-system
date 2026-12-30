import { BadRequestException, ConflictException } from '@nestjs/common';
import { FinanceSetupService } from '../finance-setup.service';
import { PRESET_BANK_ACCOUNTS, PRESET_FIN_ACCOUNTS } from '../finance-presets';
import { withCompany } from '../../../common/company-scope';

function createMockEnv() {
  const accounts: any[] = [];
  const banks: any[] = [];
  const periods: any[] = [];
  const opens: any[] = [];
  let seq = 1;

  const makeRepo = (store: any[]) => ({
    count: jest.fn(async ({ where }: any = {}) =>
      store.filter((r) => Object.entries(where || {}).every(([k, v]) => r[k] === v)).length,
    ),
    find: jest.fn(async ({ where }: any = {}) =>
      store.filter((r) => Object.entries(where || {}).every(([k, v]) => r[k] === v)),
    ),
    findOne: jest.fn(async ({ where }: any = {}) =>
      store.find((r) => Object.entries(where || {}).every(([k, v]) => r[k] === v)) ?? null,
    ),
    create: jest.fn((data: any) => ({ ...data })),
    save: jest.fn(async (data: any) => {
      const list = Array.isArray(data) ? data : [data];
      const out = list.map((item) => {
        if (!item.id) {
          const rec = { ...item, id: seq++ };
          store.push(rec);
          return rec;
        }
        const idx = store.findIndex((r) => r.id === item.id);
        if (idx >= 0) store[idx] = { ...store[idx], ...item };
        return store[idx] ?? item;
      });
      return Array.isArray(data) ? out : out[0];
    }),
    update: jest.fn(async (where: any, patch: any) => {
      for (const r of store) {
        if (Object.entries(where).every(([k, v]) => r[k] === v)) Object.assign(r, patch);
      }
    }),
    delete: jest.fn(async (where: any) => {
      for (let i = store.length - 1; i >= 0; i--) {
        if (Object.entries(where).every(([k, v]) => store[i][k] === v)) store.splice(i, 1);
      }
    }),
  });

  const accountRepo = makeRepo(accounts);
  const bankRepo = makeRepo(banks);
  const periodRepo = makeRepo(periods);
  const openRepo = makeRepo(opens);

  const entityMap = new Map<any, any>([
    ['FinAccount', accountRepo],
    ['FinBankAccount', bankRepo],
    ['FinPeriod', periodRepo],
    ['FinOpeningBalance', openRepo],
  ]);

  const em = {
    count: (E: any, opts: any) => entityMap.get(E.name).count(opts),
    findOne: (E: any, opts: any) => entityMap.get(E.name).findOne(opts),
    create: (E: any, data: any) => entityMap.get(E.name).create(data),
    save: (E: any, data: any) => entityMap.get(E.name).save(data),
    update: (E: any, where: any, patch: any) => entityMap.get(E.name).update(where, patch),
    delete: (E: any, where: any) => entityMap.get(E.name).delete(where),
  };

  const db = {
    transaction: jest.fn(async (fn: any) => fn(em)),
    getRepository: jest.fn(() => ({ findOne: async () => ({ id: 1, name: '南京达泰服装有限公司' }) })),
    query: jest.fn(async () => [{ cnt: 0 }]),
  };

  const svc = new FinanceSetupService(
    db as any,
    accountRepo as any,
    bankRepo as any,
    periodRepo as any,
    openRepo as any,
  );

  return { svc, accounts, banks, periods, opens };
}

describe('FinanceSetupService', () => {
  it('initializes preset accounts without 122105 and with 6 bank accounts', async () => {
    const { svc, accounts, banks } = createMockEnv();
    await withCompany(1, async () => {
      await svc.ensureInitialized(1);
    });
    expect(accounts.length).toBe(PRESET_FIN_ACCOUNTS.length);
    expect(banks.length).toBe(PRESET_BANK_ACCOUNTS.length);
    expect(accounts.some((a) => a.code === '122105')).toBe(false);
    expect(accounts.some((a) => a.code === '222102')).toBe(true);
    expect(accounts.some((a) => a.code === '140501')).toBe(true);
    expect(accounts.some((a) => a.code === '2221010101')).toBe(true);
  });

  it('creates custom bank account atomically and rejects duplicate codes', async () => {
    const { svc, accounts, banks } = createMockEnv();
    await withCompany(1, async () => {
      const added = await svc.createBankAccount(
        {
          accountCode: '10020109',
          bankName: '招商银行研发专户',
          accountNo: '1234567890123456',
          currency: 'CNY',
          parserFormat: 'GENERIC',
          purpose: '专款核算',
        },
        7,
      );
      expect(added.account_code).toBe('10020109');
      expect(added.account_no_masked).toBe('1234 **** **** 3456');
      expect(accounts.some((a) => a.code === '10020109' && a.aux_type === 'BANK')).toBe(true);
      expect(banks.some((b) => b.account_code === '10020109')).toBe(true);

      await expect(
        svc.createBankAccount(
          {
            accountCode: '10020109',
            bankName: '重复账户',
            currency: 'CNY',
            parserFormat: 'GENERIC',
          },
          7,
        ),
      ).rejects.toThrow(ConflictException);
    });
  });

  it('rejects creating 122105 and validates balanced leaf-only opening balances', async () => {
    const { svc } = createMockEnv();
    await withCompany(1, async () => {
      await expect(
        svc.createAccount({
          code: '122105',
          name: '应收出口退税',
          parentCode: '1221',
          category: 'ASSET',
          normalDir: 'DEBIT',
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        svc.saveOpeningBalances(
          {
            period: '2027-01',
            items: [{ accountCode: '1002', origDebit: 100, origCredit: 0, debit: 100, credit: 0 }],
          },
          1,
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        svc.saveOpeningBalances(
          {
            period: '2027-01',
            items: [{ accountCode: '10020101', origDebit: 100, origCredit: 0, debit: 100, credit: 0 }],
          },
          1,
        ),
      ).rejects.toThrow(BadRequestException);

      const res = await svc.saveOpeningBalances(
        {
          period: '2027-01',
          items: [
            { accountCode: '10020101', origDebit: 1000, origCredit: 0, debit: 1000, credit: 0 },
            { accountCode: '222102', origDebit: 200, origCredit: 0, debit: 200, credit: 0 },
            { accountCode: '400101', origDebit: 0, origCredit: 1200, debit: 0, credit: 1200 },
          ],
        },
        1,
      );
      expect(res.balanced).toBe(true);
      expect(res.totalDebit).toBe(1200);
      expect(res.totalCredit).toBe(1200);
    });
  });
});
