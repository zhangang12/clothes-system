import { withCompany } from '../../../common/company-scope';
import { PRESET_BANK_ACCOUNTS, PRESET_FIN_ACCOUNTS } from '../finance-presets';
import { FinanceLedgerService } from '../finance-ledger.service';

describe('FinanceLedgerService', () => {
  const accounts = PRESET_FIN_ACCOUNTS.map((a, i) => ({ ...a, id: i + 1, company_id: 1, enabled: 1 }));
  const banks = PRESET_BANK_ACCOUNTS.map((b, i) => ({ ...b, id: i + 1, company_id: 1, enabled: 1 }));

  function createLedgerEnv(openRows: any[], voucherLines: any[]) {
    const db = {
      getRepository: jest.fn(() => ({ findOne: async () => ({ id: 1, name: '测试贸易有限公司' }) })),
      query: jest.fn(async (sql: string) => {
        if (sql.includes('SELECT DISTINCT period FROM fin_opening_balance')) {
          return openRows.length > 0 ? [{ period: openRows[0].period }] : [];
        }
        if (sql.includes('FROM fin_voucher_line l')) {
          return voucherLines;
        }
        return [];
      }),
    };
    const accountRepo = {
      find: jest.fn(async () => accounts),
      findOne: jest.fn(async ({ where }: any) => accounts.find((a) => a.code === where.code) ?? null),
    };
    const bankRepo = {
      find: jest.fn(async ({ where }: any) =>
        banks.filter((b) => !where.id || b.id === Number(where.id)),
      ),
    };
    const openRepo = {
      find: jest.fn(async () => openRows),
    };
    const setup = { ensureInitialized: jest.fn(async () => undefined) };

    return new FinanceLedgerService(db as any, setup as any, accountRepo as any, bankRepo as any, openRepo as any);
  }

  it('computes 14-column FX weighted-average running balance rate and summary rates accurately', async () => {
    const usdBank = banks.find((b) => b.account_code === '10020204')!;
    const svc = createLedgerEnv(
      [
        {
          period: '2026-12',
          account_code: '10020204',
          bank_account_id: usdBank.id,
          counterparty_type: 'NONE',
          counterparty_id: null,
          counterparty_name: null,
          currency: 'USD',
          orig_debit: '1000.00',
          orig_credit: '0.00',
          open_rate: '7.000000',
          debit: '7000.00',
          credit: '0.00',
        },
        {
          period: '2026-12',
          account_code: '400101',
          bank_account_id: null,
          counterparty_type: 'NONE',
          counterparty_id: null,
          counterparty_name: null,
          currency: 'CNY',
          orig_debit: '0.00',
          orig_credit: '7000.00',
          open_rate: null,
          debit: '0.00',
          credit: '7000.00',
        },
      ],
      [
        {
          voucher_id: 1,
          voucher_word: '记',
          voucher_no: 1,
          voucher_date: '2026-12-05',
          period: '2026-12',
          line_no: 1,
          summary: '收汇',
          account_code: '10020204',
          bank_account_id: usdBank.id,
          counterparty_type: 'NONE',
          counterparty_id: null,
          counterparty_name: null,
          currency: 'USD',
          orig_amount: '1000.00',
          exchange_rate: '7.200000',
          debit: '7200.00',
          credit: '0.00',
        },
        {
          voucher_id: 2,
          voucher_word: '记',
          voucher_no: 2,
          voucher_date: '2026-12-10',
          period: '2026-12',
          line_no: 1,
          summary: '结汇',
          account_code: '10020204',
          bank_account_id: usdBank.id,
          counterparty_type: 'NONE',
          counterparty_id: null,
          counterparty_name: null,
          currency: 'USD',
          orig_amount: '500.00',
          exchange_rate: '7.100000',
          debit: '0.00',
          credit: '3550.00',
        },
      ],
    );

    await withCompany(1, async () => {
      const books = await svc.getBankLedgers('2026-12', usdBank.id, false);
      expect(books).toHaveLength(1);
      const fx = books[0].fxLedger!;
      expect(fx.opening.orig).toBe(1000);
      expect(fx.opening.rate).toBe(7);
      expect(fx.opening.amount).toBe(7000);

      // 借入 1000 USD @ 7.20 -> 结余 2000 USD / 14200 CNY -> 7.1000
      expect(fx.rows[0].balanceOrig).toBe(2000);
      expect(fx.rows[0].balanceAmount).toBe(14200);
      expect(fx.rows[0].balanceRate).toBe(7.1);

      // 贷出 500 USD @ 7.10 -> 结余 1500 USD / 10650 CNY -> 7.1000
      expect(fx.rows[1].balanceOrig).toBe(1500);
      expect(fx.rows[1].balanceAmount).toBe(10650);
      expect(fx.rows[1].balanceRate).toBe(7.1);

      expect(fx.periodSummary.debitOrig).toBe(1000);
      expect(fx.periodSummary.debitRate).toBe(7.2);
      expect(fx.periodSummary.creditOrig).toBe(500);
      expect(fx.periodSummary.creditRate).toBe(7.1);
    });
  });

  it('keeps trial balance exact when REVERSED original and negative red-letter reversal offset each other', async () => {
    const svc = createLedgerEnv(
      [
        { period: '2026-12', account_code: '10020101', debit: '1000.00', credit: '0.00', orig_debit: '1000.00', orig_credit: '0.00' },
        { period: '2026-12', account_code: '400101', debit: '0.00', credit: '1000.00', orig_debit: '0.00', orig_credit: '1000.00' },
      ],
      [
        // 原已红冲凭证分录
        { voucher_id: 1, voucher_word: '记', voucher_no: 1, voucher_date: '2026-12-02', period: '2026-12', line_no: 1, summary: '原分录', account_code: '660209', debit: 200, credit: 0, orig_amount: 200, currency: 'CNY', exchange_rate: null, bank_account_id: null, counterparty_type: 'NONE', counterparty_id: null, counterparty_name: null },
        { voucher_id: 1, voucher_word: '记', voucher_no: 1, voucher_date: '2026-12-02', period: '2026-12', line_no: 2, summary: '原分录', account_code: '10020101', debit: 0, credit: 200, orig_amount: 200, currency: 'CNY', exchange_rate: null, bank_account_id: 1, counterparty_type: 'NONE', counterparty_id: null, counterparty_name: null },
        // 红字冲销凭证分录
        { voucher_id: 2, voucher_word: '记', voucher_no: 2, voucher_date: '2026-12-02', period: '2026-12', line_no: 1, summary: '红冲', account_code: '660209', debit: -200, credit: 0, orig_amount: -200, currency: 'CNY', exchange_rate: null, bank_account_id: null, counterparty_type: 'NONE', counterparty_id: null, counterparty_name: null },
        { voucher_id: 2, voucher_word: '记', voucher_no: 2, voucher_date: '2026-12-02', period: '2026-12', line_no: 2, summary: '红冲', account_code: '10020101', debit: 0, credit: -200, orig_amount: -200, currency: 'CNY', exchange_rate: null, bank_account_id: 1, counterparty_type: 'NONE', counterparty_id: null, counterparty_name: null },
      ],
    );

    await withCompany(1, async () => {
      const tb = await svc.getTrialBalance('2026-12', false);
      expect(tb.openingBalanced).toBe(true);
      expect(tb.periodBalanced).toBe(true);
      expect(tb.endingBalanced).toBe(true);
      const bankRow = tb.rows.find((r) => r.code === '10020101')!;
      expect(bankRow.endingDebit).toBe(1000);
      expect(bankRow.periodCredit).toBe(0);
    });
  });

  it('builds continuous multi-month YTD FX groups matching reference weighted rates and supports MONTH mode', async () => {
    const usdBank = banks.find((b) => b.account_code === '10020204')!;
    const svc = createLedgerEnv(
      [
        {
          period: '2026-01',
          account_code: '10020204',
          bank_account_id: usdBank.id,
          counterparty_type: 'NONE',
          counterparty_id: null,
          counterparty_name: null,
          currency: 'USD',
          orig_debit: '0.00',
          orig_credit: '0.00',
          open_rate: null,
          debit: '0.00',
          credit: '0.00',
        },
      ],
      [
        {
          voucher_id: 1, voucher_word: '记', voucher_no: 8, voucher_date: '2026-01-23', period: '2026-01', line_no: 1,
          summary: '外销收汇', account_code: '10020204', bank_account_id: usdBank.id,
          counterparty_type: 'NONE', counterparty_id: null, counterparty_name: null,
          currency: 'USD', orig_amount: '10047.00', exchange_rate: '6.933400', debit: '69659.87', credit: '0.00',
        },
        {
          voucher_id: 2, voucher_word: '记', voucher_no: 12, voucher_date: '2026-01-28', period: '2026-01', line_no: 1,
          summary: '外销收汇', account_code: '10020204', bank_account_id: usdBank.id,
          counterparty_type: 'NONE', counterparty_id: null, counterparty_name: null,
          currency: 'USD', orig_amount: '26960.16', exchange_rate: '6.933400', debit: '186925.57', credit: '0.00',
        },
        {
          voucher_id: 3, voucher_word: '记', voucher_no: 13, voucher_date: '2026-01-28', period: '2026-01', line_no: 1,
          summary: '结汇', account_code: '10020204', bank_account_id: usdBank.id,
          counterparty_type: 'NONE', counterparty_id: null, counterparty_name: null,
          currency: 'USD', orig_amount: '37007.16', exchange_rate: '6.933400', debit: '0.00', credit: '256585.44',
        },
        {
          voucher_id: 4, voucher_word: '记', voucher_no: 12, voucher_date: '2026-02-13', period: '2026-02', line_no: 1,
          summary: '外销收汇', account_code: '10020204', bank_account_id: usdBank.id,
          counterparty_type: 'NONE', counterparty_id: null, counterparty_name: null,
          currency: 'USD', orig_amount: '17675.40', exchange_rate: '6.862900', debit: '121304.50', credit: '0.00',
        },
      ],
    );

    await withCompany(1, async () => {
      const ytdBooks = await svc.getBankLedgers('2026-02', usdBank.id, false, 'YTD');
      const fx = ytdBooks[0].fxLedger!;
      expect(fx.topTitle).toBe('1002 银行存款');
      expect(fx.openingLabel).toBe('上年结转');
      expect(fx.monthGroups).toHaveLength(2);
      expect(fx.monthGroups![0].period).toBe('2026-01');
      expect(fx.monthGroups![0].periodSummary.debitRate).toBe(6.9334);
      expect(fx.monthGroups![0].periodSummary.creditRate).toBe(6.9334);
      expect(fx.monthGroups![1].period).toBe('2026-02');
      expect(fx.monthGroups![1].periodSummary.debitRate).toBe(6.8629);
      expect(fx.monthGroups![1].ytdSummary.debitRate).toBe(6.9106);

      const monthBooks = await svc.getBankLedgers('2026-02', usdBank.id, false, 'MONTH');
      const mFx = monthBooks[0].fxLedger!;
      expect(mFx.openingLabel).toBe('期初余额');
      expect(mFx.monthGroups).toHaveLength(1);
      expect(mFx.monthGroups![0].rows).toHaveLength(1);
      expect(mFx.ytdSummary.debitRate).toBe(6.9106);
    });
  });
});
