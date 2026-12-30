import { withCompany } from '../../../common/company-scope';
import { FinanceReportService } from '../finance-report.service';

describe('FinanceReportService (Phase 4)', () => {
  function createEnv(periodStatus: 'OPEN' | 'CLOSED' = 'OPEN') {
    const tbRows = [
      { code: '1002', openingDebit: 50000, openingCredit: 0, periodDebit: 12000, periodCredit: 4000, ytdDebit: 22000, ytdCredit: 14000, endingDebit: 58000, endingCredit: 0 },
      { code: '1122', openingDebit: 20000, openingCredit: 0, periodDebit: 0, periodCredit: 10000, ytdDebit: 0, ytdCredit: 10000, endingDebit: 10000, endingCredit: 0 },
      { code: '1123', openingDebit: 0, openingCredit: 0, periodDebit: 0, periodCredit: 0, ytdDebit: 0, ytdCredit: 0, endingDebit: 0, endingCredit: 0 },
      { code: '1221', openingDebit: 0, openingCredit: 0, periodDebit: 0, periodCredit: 0, ytdDebit: 0, ytdCredit: 0, endingDebit: 0, endingCredit: 0 },
      { code: '1405', openingDebit: 0, openingCredit: 0, periodDebit: 0, periodCredit: 0, ytdDebit: 0, ytdCredit: 0, endingDebit: 0, endingCredit: 0 },
      { code: '2001', openingDebit: 0, openingCredit: 0, periodDebit: 0, periodCredit: 0, ytdDebit: 0, ytdCredit: 0, endingDebit: 0, endingCredit: 0 },
      { code: '2202', openingDebit: 0, openingCredit: 10000, periodDebit: 0, periodCredit: 0, ytdDebit: 0, ytdCredit: 0, endingDebit: 0, endingCredit: 10000 },
      { code: '2211', openingDebit: 0, openingCredit: 0, periodDebit: 0, periodCredit: 0, ytdDebit: 0, ytdCredit: 0, endingDebit: 0, endingCredit: 0 },
      { code: '2221', openingDebit: 0, openingCredit: 0, periodDebit: 0, periodCredit: 0, ytdDebit: 0, ytdCredit: 0, endingDebit: 0, endingCredit: 0 },
      { code: '2241', openingDebit: 0, openingCredit: 0, periodDebit: 0, periodCredit: 0, ytdDebit: 0, ytdCredit: 0, endingDebit: 0, endingCredit: 0 },
      { code: '4001', openingDebit: 0, openingCredit: 50000, periodDebit: 0, periodCredit: 0, ytdDebit: 0, ytdCredit: 0, endingDebit: 0, endingCredit: 50000 },
      { code: '4103', openingDebit: 0, openingCredit: 0, periodDebit: 0, periodCredit: 0, ytdDebit: 0, ytdCredit: 0, endingDebit: 0, endingCredit: 0 },
      { code: '4104', openingDebit: 0, openingCredit: 10000, periodDebit: 0, periodCredit: 0, ytdDebit: 0, ytdCredit: 0, endingDebit: 0, endingCredit: 10000 },
      { code: '6001', openingDebit: 0, openingCredit: 0, periodDebit: 0, periodCredit: 10000, ytdDebit: 0, ytdCredit: 15000, endingDebit: 0, endingCredit: 10000 },
      { code: '6401', openingDebit: 0, openingCredit: 0, periodDebit: 4000, periodCredit: 0, ytdDebit: 6000, ytdCredit: 0, endingDebit: 4000, endingCredit: 0 },
      { code: '6601', openingDebit: 0, openingCredit: 0, periodDebit: 1000, periodCredit: 0, ytdDebit: 1000, ytdCredit: 0, endingDebit: 1000, endingCredit: 0 },
      { code: '6602', openingDebit: 0, openingCredit: 0, periodDebit: 500, periodCredit: 0, ytdDebit: 500, ytdCredit: 0, endingDebit: 500, endingCredit: 0 },
      { code: '6603', openingDebit: 0, openingCredit: 0, periodDebit: 2500, periodCredit: 0, ytdDebit: 2500, ytdCredit: 0, endingDebit: 2500, endingCredit: 0 },
      { code: '660302', openingDebit: 0, openingCredit: 0, periodDebit: 2500, periodCredit: 0, ytdDebit: 2500, ytdCredit: 0, endingDebit: 2500, endingCredit: 0 },
      { code: '660301', openingDebit: 0, openingCredit: 0, periodDebit: 0, periodCredit: 0, ytdDebit: 0, ytdCredit: 0, endingDebit: 0, endingCredit: 0 },
    ];
    // 资产 62000 + 10000 = 72000，负债 10000 + 权益(50000 + 10000 + 净利润 2000) = 72000
    tbRows[0].endingDebit = 62000;
    tbRows[0].periodDebit = 16000;

    const db = {
      getRepository: jest.fn(() => ({
        findOne: jest.fn(async () => ({ id: 1, name: '测试核算主体', tax_no: '91320000TEST000000' })),
      })),
      query: jest.fn(async (sql: string) => {
        if (sql.includes("source_type IN ('BANK_STMT','MANUAL')")) return [{ s: 10000 }];
        if (sql.includes("source_type = 'TAX_REFUND'")) return [{ s: 2000 }];
        if (sql.includes("source_type = 'PAYROLL'")) return [{ s: 3000 }];
        return [{ s: 0 }];
      }),
    };
    const setupSvc = { ensureInitialized: jest.fn(async () => undefined) };
    const ledgerSvc = { getTrialBalance: jest.fn(async () => ({ rows: tbRows })) };
    const periodRepo = { findOne: jest.fn(async () => ({ period: '2026-12', status: periodStatus })) };
    const snapRepo = {
      find: jest.fn(async () => [
        { id: '7', company_id: '1', period: '2026-12', report_kind: 'MONTH', check_passed: '1', created_by: '3', created_at: new Date('2026-12-30T08:00:00Z') },
      ]),
      create: jest.fn((d: any) => d),
      save: jest.fn(async (d: any) => d),
    };

    return new FinanceReportService(
      db as any,
      setupSvc as any,
      ledgerSvc as any,
      periodRepo as any,
      snapRepo as any,
    );
  }

  it('computes BS, PL, CF figures and passes all four reconciliation checks', async () => {
    const svc = createEnv('OPEN');
    await withCompany(1, async () => {
      const rep = await svc.getFinancialReport('2026-12', 'MONTH');
      expect(rep.fromDate).toBe('2026-12-01');
      expect(rep.toDate).toBe('2026-12-31');
      expect(rep.bs.curAssets[0]).toBe(72000);
      expect(rep.bs.totalLE[0]).toBe(72000);
      expect(rep.pl.rev).toBe(10000);
      expect(rep.pl.netProfit).toBe(2000);
      expect(rep.pl.contProfit).toBe(2000);
      expect(rep.cf.sales).toBe(10000);
      expect(rep.cf.refund).toBe(2000);
      expect(rep.cf.payroll).toBe(3000);
      expect(rep.cf.end).toBe(62000);
      expect(rep.allPassed).toBe(true);
    });
  });

  it('uses YTD dates and movements for YEAR reports and maps snapshots cleanly', async () => {
    const svc = createEnv('OPEN');
    await withCompany(1, async () => {
      const rep = await svc.getFinancialReport('2026-12', 'YEAR');
      expect(rep.fromDate).toBe('2026-01-01');
      expect(rep.toDate).toBe('2026-12-31');
      expect(rep.pl.rev).toBe(15000);
      expect(rep.pl.cost).toBe(6000);
      expect(rep.pl.netProfit).toBe(5000);

      const snaps = await svc.listSnapshots('2026-12');
      expect(snaps[0].id).toBe(7);
      expect(snaps[0].check_passed).toBe(1);
      expect(snaps[0].created_at).toBe('2026-12-30 08:00:00');
    });
  });
});
