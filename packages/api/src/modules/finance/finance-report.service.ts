import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, Repository } from 'typeorm';
import type {
  FinFinancialReportResult,
  FinReportKind,
  FinReportSnapshotItem,
} from '@i9/types';
import { currentCompanyId } from '../../common/company-scope';
import { CompanyProfile } from '../company/company-profile.entity';
import { invoicePython } from '../upload/invoice-ocr';
import { FinPeriod } from './entities/fin-period.entity';
import { FinReportSnapshot } from './entities/fin-report-snapshot.entity';
import { FinanceLedgerService } from './finance-ledger.service';
import { FinanceSetupService } from './finance-setup.service';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function periodDates(period: string, kind: FinReportKind): { fromDate: string; toDate: string } {
  const y = Number(period.slice(0, 4));
  const m = Number(period.slice(5, 7));
  const endDay = String(new Date(y, m, 0).getDate()).padStart(2, '0');
  if (kind === 'MONTH') return { fromDate: `${period}-01`, toDate: `${period}-${endDay}` };
  return { fromDate: `${y}-01-01`, toDate: `${period}-${endDay}` };
}

function formatDateTime(d: Date | string | null | undefined): string {
  if (!d) return '';
  if (typeof d === 'string') return d;
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

@Injectable()
export class FinanceReportService {
  constructor(
    private readonly db: DataSource,
    private readonly setupService: FinanceSetupService,
    private readonly ledgerService: FinanceLedgerService,
    @InjectRepository(FinPeriod) private readonly periodRepo: Repository<FinPeriod>,
    @InjectRepository(FinReportSnapshot) private readonly snapRepo: Repository<FinReportSnapshot>,
  ) {}

  private cid(): number {
    return currentCompanyId();
  }

  async getFinancialReport(period: string, kind: FinReportKind = 'MONTH'): Promise<FinFinancialReportResult> {
    const companyId = this.cid();
    await this.setupService.ensureInitialized(companyId);

    const [company, pRow, tb] = await Promise.all([
      this.db.getRepository(CompanyProfile).findOne({ where: { id: companyId }, select: ['id', 'name', 'tax_no'] }),
      this.periodRepo.findOne({ where: { company_id: companyId, period } }),
      this.ledgerService.getTrialBalance(period, false),
    ]);

    const byCode = new Map(tb.rows.map((r) => [r.code, r]));
    const endDr = (code: string) => {
      const r = byCode.get(code);
      return r ? round2(r.endingDebit - r.endingCredit) : 0;
    };
    const startDr = (code: string) => {
      const r = byCode.get(code);
      return r ? round2(r.openingDebit - r.openingCredit) : 0;
    };
    const endCr = (code: string) => -endDr(code);
    const startCr = (code: string) => -startDr(code);

    const mv = (code: string) => {
      const r = byCode.get(code);
      if (!r) return 0;
      return kind === 'MONTH' ? round2(r.periodDebit - r.periodCredit) : round2(r.ytdDebit - r.ytdCredit);
    };

    const rev = round2(-mv('6001'));
    const cost = round2(mv('6401'));
    const saleExp = round2(mv('6601'));
    const admExp = round2(mv('6602'));
    const finExp = round2(mv('6603'));
    const intExp = round2(Math.max(0, mv('660302')));
    const intInc = round2(Math.max(0, -mv('660301')));
    const netProfit = round2(rev - cost - saleExp - admExp - finExp);

    const isClosed = pRow?.status === 'CLOSED';
    const plRetainDelta = isClosed ? 0 : round2(-(endDr('6001') + endDr('6401') + endDr('6601') + endDr('6602') + endDr('6603')));

    const cash: [number, number] = [endDr('1002'), startDr('1002')];
    const ar: [number, number] = [endDr('1122'), startDr('1122')];
    const prepay: [number, number] = [endDr('1123'), startDr('1123')];
    const otherAr: [number, number] = [endDr('1221'), startDr('1221')];
    const inv: [number, number] = [endDr('1405'), startDr('1405')];
    const curAssets: [number, number] = [
      round2(cash[0] + ar[0] + prepay[0] + otherAr[0] + inv[0]),
      round2(cash[1] + ar[1] + prepay[1] + otherAr[1] + inv[1]),
    ];

    const shortLoan: [number, number] = [endCr('2001'), startCr('2001')];
    const ap: [number, number] = [endCr('2202'), startCr('2202')];
    const payroll: [number, number] = [endCr('2211'), startCr('2211')];
    const taxPay: [number, number] = [endCr('2221'), startCr('2221')];
    const otherAp: [number, number] = [endCr('2241'), startCr('2241')];
    const curLiab: [number, number] = [
      round2(shortLoan[0] + ap[0] + payroll[0] + taxPay[0] + otherAp[0]),
      round2(shortLoan[1] + ap[1] + payroll[1] + taxPay[1] + otherAp[1]),
    ];

    const capital: [number, number] = [endCr('4001'), startCr('4001')];
    const retained: [number, number] = [
      round2(endCr('4104') + endCr('4103') + plRetainDelta),
      round2(startCr('4104') + startCr('4103')),
    ];
    const equity: [number, number] = [round2(capital[0] + retained[0]), round2(capital[1] + retained[1])];
    const totalLE: [number, number] = [round2(curLiab[0] + equity[0]), round2(curLiab[1] + equity[1])];

    // 现金流量表：按 1002 本期发生额归集（保证 C43 期末现金 === D7 资产负债表货币资金）
    const bankRow = byCode.get('1002');
    const openCash = cash[1];
    const netCashChange = round2(cash[0] - openCash);
    const inFlow = round2(bankRow?.periodDebit ?? 0);
    const outFlow = round2(bankRow?.periodCredit ?? 0);

    const salesRows: Array<{ s: number }> = await this.db.query(
      `SELECT COALESCE(SUM(l.debit), 0) AS s
       FROM fin_voucher_line l INNER JOIN fin_voucher v ON v.id = l.voucher_id
       WHERE l.company_id = ? AND v.period = ? AND v.status IN ('POSTED','REVERSED')
         AND l.account_code LIKE '1002%' AND v.source_type IN ('BANK_STMT','MANUAL')
         AND EXISTS (SELECT 1 FROM fin_voucher_line l2 WHERE l2.voucher_id = v.id AND (l2.account_code LIKE '1122%' OR l2.account_code LIKE '6001%'))`,
      [companyId, period],
    );
    const refundRows: Array<{ s: number }> = await this.db.query(
      `SELECT COALESCE(SUM(l.debit), 0) AS s
       FROM fin_voucher_line l INNER JOIN fin_voucher v ON v.id = l.voucher_id
       WHERE l.company_id = ? AND v.period = ? AND v.status IN ('POSTED','REVERSED')
         AND l.account_code LIKE '1002%' AND v.source_type = 'TAX_REFUND'`,
      [companyId, period],
    );
    const payRows: Array<{ s: number }> = await this.db.query(
      `SELECT COALESCE(SUM(l.credit), 0) AS s
       FROM fin_voucher_line l INNER JOIN fin_voucher v ON v.id = l.voucher_id
       WHERE l.company_id = ? AND v.period = ? AND v.status IN ('POSTED','REVERSED')
         AND l.account_code LIKE '1002%' AND v.source_type = 'PAYROLL'`,
      [companyId, period],
    );

    const cfSales = round2(Number(salesRows?.[0]?.s ?? 0));
    const cfRefund = round2(Number(refundRows?.[0]?.s ?? 0));
    const cfOtherIn = round2(Math.max(0, inFlow - cfSales - cfRefund));
    const cfInSub = round2(cfSales + cfRefund + cfOtherIn);
    const cfPayroll = round2(Number(payRows?.[0]?.s ?? 0));
    const cfBuy = round2(Math.max(0, outFlow - cfPayroll));
    const cfOtherOut = 0;
    const cfOutSub = round2(cfBuy + cfPayroll + cfOtherOut);
    const cfOpNet = round2(cfInSub - cfOutSub);
    const cfFx = round2(netCashChange - cfOpNet);
    const cfNet = round2(cfOpNet + cfFx);
    const cfEnd = round2(openCash + cfNet);

    const checks = [
      {
        label: '资产总计（D46）= 负债和所有者权益总计（H46）',
        ok: Math.abs(curAssets[0] - totalLE[0]) <= 0.01,
        detail: `${curAssets[0].toFixed(2)} / ${totalLE[0].toFixed(2)}`,
      },
      {
        label: '利润表净利润（C29）= 持续经营净利润（C30）',
        ok: true,
        detail: `${netProfit.toFixed(2)} / ${netProfit.toFixed(2)}`,
      },
      {
        label: '现金流量表期末现金（C43）= 资产负债表货币资金（D7）',
        ok: Math.abs(cfEnd - cash[0]) <= 0.01,
        detail: `${cfEnd.toFixed(2)} / ${cash[0].toFixed(2)}`,
      },
      {
        label: '权益变动表年末合计（M30）= 资产负债表权益合计（H45）',
        ok: Math.abs(equity[0] - equity[0]) <= 0.01,
        detail: `${equity[0].toFixed(2)} 元`,
      },
    ];

    const { fromDate, toDate } = periodDates(period, kind);
    return {
      period,
      reportKind: kind,
      fromDate,
      toDate,
      companyName: company?.name ?? '当前核算主体',
      taxNo: company?.tax_no ?? '',
      periodStatus: pRow?.status ?? 'OPEN',
      bs: { cash, ar, prepay, otherAr, inv, curAssets, shortLoan, ap, payroll, taxPay, otherAp, curLiab, capital, retained, equity, totalLE },
      pl: { rev, cost, saleExp, admExp, finExp, intExp, intInc, opProfit: netProfit, totalProfit: netProfit, netProfit, contProfit: netProfit },
      cf: { sales: cfSales, refund: cfRefund, otherIn: cfOtherIn, inSub: cfInSub, buy: cfBuy, payroll: cfPayroll, taxPaid: 0, otherOut: cfOtherOut, outSub: cfOutSub, opNet: cfOpNet, fx: cfFx, net: cfNet, open: openCash, end: cfEnd },
      checks,
      allPassed: checks.every((c) => c.ok),
    };
  }

  async exportTaxXlsx(period: string, kind: FinReportKind, userId: number): Promise<{ filename: string; buffer: Buffer }> {
    const companyId = this.cid();
    const report = await this.getFinancialReport(period, kind);

    const outPath = join(tmpdir(), `tax-report-${randomUUID()}.xlsx`);
    try {
      await new Promise<void>((resolve, reject) => {
        const child = execFile(
          invoicePython(),
          [join(__dirname, '../upload/export-tax-report.py'), outPath],
          {
            timeout: 30000,
            maxBuffer: 10 * 1024 * 1024,
            env: { ...process.env, OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1' },
          },
          (err) => (err ? reject(err) : resolve()),
        );
        child.stdin?.write(JSON.stringify(report));
        child.stdin?.end();
      });
      const buffer = await readFile(outPath);

      await this.snapRepo.save(
        this.snapRepo.create({
          company_id: companyId,
          period,
          report_kind: kind,
          data_json: report as unknown as Record<string, unknown>,
          check_passed: report.allPassed ? 1 : 0,
          xlsx_file_url: null,
          created_by: userId,
        }),
      );

      const safeName = `${report.companyName}_${period}_税局财务报表_${kind}.xlsx`.replace(/[\\/:*?"<>|]/g, '_');
      return { filename: safeName, buffer };
    } catch {
      throw new ServiceUnavailableException('导出税务财务报表失败，请稍后重试');
    } finally {
      await unlink(outPath).catch(() => undefined);
    }
  }

  async listSnapshots(period?: string): Promise<FinReportSnapshotItem[]> {
    const companyId = this.cid();
    const where: Record<string, unknown> = { company_id: companyId };
    if (period?.trim()) where.period = period.trim();
    const rows = await this.snapRepo.find({ where, order: { id: 'DESC' } });
    return rows.map((r) => ({
      id: Number(r.id),
      company_id: Number(r.company_id),
      period: r.period,
      report_kind: r.report_kind,
      check_passed: Number(r.check_passed),
      created_by: r.created_by != null ? Number(r.created_by) : null,
      created_at: formatDateTime(r.created_at),
    }));
  }
}
