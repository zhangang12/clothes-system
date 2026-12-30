import { BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { DataSource, Repository } from 'typeorm';
import {
  FIN_CURRENCY_UNIT,
  type FinBankLedgerBook,
  type FinCnyLedgerRow,
  type FinCounterpartyType,
  type FinGeneralLedgerRow,
  type FinLeafLedgerBook,
  type FinNormalDir,
  type FinPartyLedgerBook,
  type FinTrialBalanceResult,
  type FinTrialBalanceRow,
  type FxLedgerData,
  type FxLedgerMonthGroup,
  type FxLedgerRangeMode,
  type FxLedgerRow,
  type FxLedgerSummary,
} from '@i9/types';
import { currentCompanyId } from '../../common/company-scope';
import { CompanyProfile } from '../company/company-profile.entity';
import { invoicePython } from '../upload/invoice-ocr';
import { FinAccount } from './entities/fin-account.entity';
import { FinBankAccount } from './entities/fin-bank-account.entity';
import { FinOpeningBalance } from './entities/fin-opening-balance.entity';
import { FinanceSetupService } from './finance-setup.service';

const execFileAsync = promisify(execFile);

interface JoinedVoucherLine {
  voucher_id: number;
  voucher_word: string;
  voucher_no: number;
  voucher_date: string;
  period: string;
  line_no: number;
  summary: string;
  account_code: string;
  bank_account_id: number | null;
  counterparty_type: FinCounterpartyType;
  counterparty_id: number | null;
  counterparty_name: string | null;
  currency: string;
  orig_amount: number;
  exchange_rate: number | null;
  debit: number;
  credit: number;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function toCents(n: number): number {
  return Math.round(n * 100);
}

function dirLabel(signed: number, normalDir: FinNormalDir): '借' | '贷' | '平' {
  const c = toCents(signed);
  if (c === 0) return '平';
  if (normalDir === 'DEBIT') return c > 0 ? '借' : '贷';
  return c > 0 ? '贷' : '借';
}

function formatVchNo(word: string, no: number): string {
  return `${word}-${String(no).padStart(3, '0')}`;
}

function weightedRate(cny: number, orig: number): number | null {
  if (Math.abs(orig) < 0.0001) return null;
  return Math.round((cny / orig) * 10000) / 10000;
}

function absWeightedRate(cny: number, orig: number): number | null {
  if (Math.abs(orig) < 0.0001) return null;
  return Math.round((Math.abs(cny) / Math.abs(orig)) * 10000) / 10000;
}

function periodRangeYear(period: string): { year: string; startPeriod: string } {
  const year = period.slice(0, 4);
  return { year, startPeriod: `${year}-01` };
}

function lineOrigParts(ln: JoinedVoucherLine): { debitOrig: number; creditOrig: number; debitRate: number | null; creditRate: number | null } {
  const dCny = Number(ln.debit);
  const cCny = Number(ln.credit);
  const orig = Number(ln.orig_amount);
  const rate = ln.exchange_rate != null ? Number(ln.exchange_rate) : null;
  if (dCny !== 0 || (cCny === 0 && orig !== 0)) {
    const dOrig = orig !== 0 ? (dCny < 0 && orig > 0 ? -orig : orig) : dCny;
    return { debitOrig: dOrig, creditOrig: 0, debitRate: rate ?? absWeightedRate(dCny, dOrig), creditRate: null };
  }
  const cOrig = orig !== 0 ? (cCny < 0 && orig > 0 ? -orig : orig) : cCny;
  return { debitOrig: 0, creditOrig: cOrig, debitRate: null, creditRate: rate ?? absWeightedRate(cCny, cOrig) };
}

function partyKey(accountCode: string, cpType: string, cpId: number | null, cpName: string | null): string {
  const idPart = cpId != null && cpId > 0 ? String(cpId) : `NAME:${(cpName ?? '未指定单位').trim()}`;
  return `${accountCode}|${cpType}|${idPart}`;
}

@Injectable()
export class FinanceLedgerService {
  constructor(
    private readonly db: DataSource,
    private readonly setupService: FinanceSetupService,
    @InjectRepository(FinAccount) private readonly accountRepo: Repository<FinAccount>,
    @InjectRepository(FinBankAccount) private readonly bankRepo: Repository<FinBankAccount>,
    @InjectRepository(FinOpeningBalance) private readonly openRepo: Repository<FinOpeningBalance>,
  ) {}

  private cid(): number {
    return currentCompanyId();
  }

  private async getCompanyName(companyId: number): Promise<string> {
    const c = await this.db.getRepository(CompanyProfile).findOne({ where: { id: companyId }, select: ['id', 'name'] });
    return c?.name ?? '当前核算主体';
  }

  private async resolveTopTitle(companyId: number, accountCode: string): Promise<string> {
    const topCode = accountCode.slice(0, 4);
    const top = await this.accountRepo.findOne({ where: { company_id: companyId, code: topCode } });
    return top ? `${top.code} ${top.name}` : topCode;
  }

  /** 读取本年度截至 period 的建账期初余额记录（优先取 <= period 的最新启用期初） */
  private async loadBaseOpenings(companyId: number, period: string): Promise<{ basePeriod: string | null; rows: FinOpeningBalance[] }> {
    const { year } = periodRangeYear(period);
    const periodRows: Array<{ period: string }> = await this.db.query(
      `SELECT DISTINCT period FROM fin_opening_balance
       WHERE company_id = ? AND period <= ? AND LEFT(period, 4) = ?
       ORDER BY period DESC LIMIT 1`,
      [companyId, period, year],
    );
    let basePeriod = periodRows?.[0]?.period ?? null;
    if (!basePeriod) {
      const anyRow: Array<{ period: string }> = await this.db.query(
        `SELECT DISTINCT period FROM fin_opening_balance
         WHERE company_id = ? AND period <= ?
         ORDER BY period DESC LIMIT 1`,
        [companyId, period],
      );
      basePeriod = anyRow?.[0]?.period ?? null;
    }
    if (!basePeriod) return { basePeriod: null, rows: [] };
    const rows = await this.openRepo.find({ where: { company_id: companyId, period: basePeriod } });
    return { basePeriod, rows };
  }

  /** 读取本年度截至 period 的凭证分录（包含 POSTED 与 REVERSED，保证红字冲销精确抵销） */
  private async loadYearLines(
    companyId: number,
    period: string,
    includeDraft: boolean,
    extraWhere = '',
    extraParams: unknown[] = [],
  ): Promise<JoinedVoucherLine[]> {
    const { startPeriod } = periodRangeYear(period);
    const statusSql = includeDraft ? `('DRAFT','POSTED','REVERSED')` : `('POSTED','REVERSED')`;
    const sql = `
      SELECT l.voucher_id, v.voucher_word, v.voucher_no,
             DATE_FORMAT(v.voucher_date, '%Y-%m-%d') AS voucher_date,
             v.period, l.line_no, l.summary, l.account_code,
             l.bank_account_id, l.counterparty_type, l.counterparty_id, l.counterparty_name,
             l.currency, l.orig_amount, l.exchange_rate, l.debit, l.credit
      FROM fin_voucher_line l
      INNER JOIN fin_voucher v ON v.id = l.voucher_id
      WHERE l.company_id = ?
        AND v.period >= ? AND v.period <= ?
        AND v.status IN ${statusSql}
        ${extraWhere}
      ORDER BY v.voucher_date ASC, v.voucher_no ASC, l.line_no ASC
    `;
    const raw = await this.db.query(sql, [companyId, startPeriod, period, ...extraParams]);
    return (raw ?? []).map((r: any) => ({
      voucher_id: Number(r.voucher_id),
      voucher_word: r.voucher_word,
      voucher_no: Number(r.voucher_no),
      voucher_date: r.voucher_date,
      period: r.period,
      line_no: Number(r.line_no),
      summary: r.summary,
      account_code: r.account_code,
      bank_account_id: r.bank_account_id != null ? Number(r.bank_account_id) : null,
      counterparty_type: r.counterparty_type,
      counterparty_id: r.counterparty_id != null ? Number(r.counterparty_id) : null,
      counterparty_name: r.counterparty_name,
      currency: r.currency,
      orig_amount: Number(r.orig_amount ?? 0),
      exchange_rate: r.exchange_rate != null ? Number(r.exchange_rate) : null,
      debit: Number(r.debit ?? 0),
      credit: Number(r.credit ?? 0),
    }));
  }

  private buildFxLedger(params: {
    topTitle: string;
    subCode: string;
    subName: string;
    currency: string;
    period: string;
    basePeriod: string | null;
    rangeMode: FxLedgerRangeMode;
    companyName: string;
    normalDir: FinNormalDir;
    initOrigSigned: number;
    initCnySigned: number;
    validLines: JoinedVoucherLine[];
  }): FxLedgerData {
    const sign = params.normalDir === 'DEBIT' ? 1 : -1;
    const makeSummary = (dOrig: number, dCny: number, cOrig: number, cCny: number): FxLedgerSummary => ({
      debitOrig: round2(dOrig),
      debitRate: weightedRate(dCny, dOrig),
      debitAmount: round2(dCny),
      creditOrig: round2(cOrig),
      creditRate: weightedRate(cCny, cOrig),
      creditAmount: round2(cCny),
    });

    const isMidYearBase = Boolean(
      params.basePeriod &&
      params.basePeriod.slice(0, 4) === params.period.slice(0, 4) &&
      params.basePeriod.slice(5, 7) !== '01',
    );

    const buildRowsForLines = (
      lines: JoinedVoucherLine[],
      startBalOrig: number,
      startBalCny: number,
    ) => {
      let balOrig = startBalOrig;
      let balCny = startBalCny;
      let pDebitOrig = 0;
      let pDebitCny = 0;
      let pCreditOrig = 0;
      let pCreditCny = 0;

      const rows: FxLedgerRow[] = lines.map((ln) => {
        const p = lineOrigParts(ln);
        pDebitOrig += p.debitOrig;
        pDebitCny += ln.debit;
        pCreditOrig += p.creditOrig;
        pCreditCny += ln.credit;

        balOrig = round2(balOrig + sign * (p.debitOrig - p.creditOrig));
        balCny = round2(balCny + sign * (ln.debit - ln.credit));
        const bDir = dirLabel(balCny, params.normalDir);

        const summary = ln.counterparty_name && !ln.summary.includes(ln.counterparty_name)
          ? `${ln.summary}（${ln.counterparty_name}）`
          : ln.summary;

        return {
          month: ln.voucher_date.slice(5, 7),
          day: ln.voucher_date.slice(8, 10),
          voucherNo: formatVchNo(ln.voucher_word, ln.voucher_no),
          voucherId: ln.voucher_id,
          summary,
          debitOrig: p.debitOrig !== 0 ? round2(p.debitOrig) : null,
          debitRate: p.debitOrig !== 0 ? p.debitRate : null,
          debitAmount: ln.debit !== 0 ? round2(ln.debit) : null,
          creditOrig: p.creditOrig !== 0 ? round2(p.creditOrig) : null,
          creditRate: p.creditOrig !== 0 ? p.creditRate : null,
          creditAmount: ln.credit !== 0 ? round2(ln.credit) : null,
          balanceOrig: bDir === '平' ? null : round2(Math.abs(balOrig)),
          balanceRate: bDir === '平' ? null : absWeightedRate(balCny, balOrig),
          balanceDir: bDir,
          balanceAmount: bDir === '平' ? null : round2(Math.abs(balCny)),
        };
      });

      return { rows, balOrig, balCny, pDebitOrig, pDebitCny, pCreditOrig, pCreditCny };
    };

    if (params.rangeMode === 'MONTH') {
      const priorLines = params.validLines.filter((ln) => ln.period < params.period);
      const periodLines = params.validLines.filter((ln) => ln.period === params.period);
      let ytdDebitOrig = 0;
      let ytdDebitCny = 0;
      let ytdCreditOrig = 0;
      let ytdCreditCny = 0;
      let openOrigSigned = params.initOrigSigned;
      let openCnySigned = params.initCnySigned;

      for (const ln of priorLines) {
        const p = lineOrigParts(ln);
        ytdDebitOrig += p.debitOrig;
        ytdDebitCny += ln.debit;
        ytdCreditOrig += p.creditOrig;
        ytdCreditCny += ln.credit;
        openOrigSigned += sign * (p.debitOrig - p.creditOrig);
        openCnySigned += sign * (ln.debit - ln.credit);
      }
      openOrigSigned = round2(openOrigSigned);
      openCnySigned = round2(openCnySigned);

      const built = buildRowsForLines(periodLines, openOrigSigned, openCnySigned);
      const periodSummary = makeSummary(built.pDebitOrig, built.pDebitCny, built.pCreditOrig, built.pCreditCny);
      const ytdSummary = makeSummary(
        ytdDebitOrig + built.pDebitOrig,
        ytdDebitCny + built.pDebitCny,
        ytdCreditOrig + built.pCreditOrig,
        ytdCreditCny + built.pCreditCny,
      );
      const openDir = dirLabel(openCnySigned, params.normalDir);
      const openingLabel = params.period.slice(5, 7) === '01' ? '上年结转' : '期初余额';
      return {
        topTitle: params.topTitle,
        subCode: params.subCode,
        subName: params.subName,
        currency: params.currency,
        currencyUnit: FIN_CURRENCY_UNIT[params.currency] ?? params.currency,
        yearLabel: `${params.period.slice(0, 4)}年`,
        companyName: params.companyName,
        openingLabel,
        rangeMode: 'MONTH',
        opening: {
          orig: openDir === '平' ? null : round2(Math.abs(openOrigSigned)),
          rate: openDir === '平' ? null : absWeightedRate(openCnySigned, openOrigSigned),
          dir: openDir,
          amount: round2(Math.abs(openCnySigned)),
        },
        rows: built.rows,
        monthGroups: [{ period: params.period, rows: built.rows, periodSummary, ytdSummary }],
        periodSummary,
        ytdSummary,
      };
    }

    // YTD 模式（默认）：自起算期起按月连续列示，每月附本期合计与本年累计
    const openOrigSigned = round2(params.initOrigSigned);
    const openCnySigned = round2(params.initCnySigned);
    const openDir = dirLabel(openCnySigned, params.normalDir);
    const openingLabel = isMidYearBase ? '期初结转' : '上年结转';

    const byPeriod = new Map<string, JoinedVoucherLine[]>();
    for (const ln of params.validLines) {
      const list = byPeriod.get(ln.period);
      if (list) list.push(ln);
      else byPeriod.set(ln.period, [ln]);
    }
    const sortedPeriods = Array.from(byPeriod.keys()).sort();

    let balOrig = openOrigSigned;
    let balCny = openCnySigned;
    let ytdDebitOrig = 0;
    let ytdDebitCny = 0;
    let ytdCreditOrig = 0;
    let ytdCreditCny = 0;

    const allRows: FxLedgerRow[] = [];
    const monthGroups: FxLedgerMonthGroup[] = [];

    if (sortedPeriods.length === 0) {
      const zeroSummary = makeSummary(0, 0, 0, 0);
      monthGroups.push({
        period: params.period,
        rows: [],
        periodSummary: zeroSummary,
        ytdSummary: zeroSummary,
      });
    } else {
      for (const pKey of sortedPeriods) {
        const built = buildRowsForLines(byPeriod.get(pKey)!, balOrig, balCny);
        balOrig = built.balOrig;
        balCny = built.balCny;
        ytdDebitOrig += built.pDebitOrig;
        ytdDebitCny += built.pDebitCny;
        ytdCreditOrig += built.pCreditOrig;
        ytdCreditCny += built.pCreditCny;

        const periodSummary = makeSummary(built.pDebitOrig, built.pDebitCny, built.pCreditOrig, built.pCreditCny);
        const ytdSummary = makeSummary(ytdDebitOrig, ytdDebitCny, ytdCreditOrig, ytdCreditCny);
        allRows.push(...built.rows);
        monthGroups.push({
          period: pKey,
          rows: built.rows,
          periodSummary,
          ytdSummary,
        });
      }
    }

    const targetGroup = monthGroups.find((g) => g.period === params.period);
    const periodSummary = targetGroup ? targetGroup.periodSummary : makeSummary(0, 0, 0, 0);
    const ytdSummary = monthGroups[monthGroups.length - 1].ytdSummary;

    return {
      topTitle: params.topTitle,
      subCode: params.subCode,
      subName: params.subName,
      currency: params.currency,
      currencyUnit: FIN_CURRENCY_UNIT[params.currency] ?? params.currency,
      yearLabel: `${params.period.slice(0, 4)}年`,
      companyName: params.companyName,
      openingLabel,
      rangeMode: 'YTD',
      opening: {
        orig: openDir === '平' ? null : round2(Math.abs(openOrigSigned)),
        rate: openDir === '平' ? null : absWeightedRate(openCnySigned, openOrigSigned),
        dir: openDir,
        amount: round2(Math.abs(openCnySigned)),
      },
      rows: allRows,
      monthGroups,
      periodSummary,
      ytdSummary,
    };
  }

  private buildCnyRows(
    normalDir: FinNormalDir,
    initSigned: number,
    priorLines: JoinedVoucherLine[],
    periodLines: JoinedVoucherLine[],
  ): {
    openDir: '借' | '贷' | '平';
    openBalance: number;
    endDir: '借' | '贷' | '平';
    endBalance: number;
    periodDebit: number;
    periodCredit: number;
    ytdDebit: number;
    ytdCredit: number;
    rows: FinCnyLedgerRow[];
  } {
    const sign = normalDir === 'DEBIT' ? 1 : -1;
    let ytdDebit = 0;
    let ytdCredit = 0;
    let openSigned = initSigned;
    for (const ln of priorLines) {
      ytdDebit += ln.debit;
      ytdCredit += ln.credit;
      openSigned += sign * (ln.debit - ln.credit);
    }
    openSigned = round2(openSigned);

    let bal = openSigned;
    let pDebit = 0;
    let pCredit = 0;
    const rows: FinCnyLedgerRow[] = periodLines.map((ln) => {
      pDebit += ln.debit;
      pCredit += ln.credit;
      bal = round2(bal + sign * (ln.debit - ln.credit));
      return {
        date: ln.voucher_date,
        month: ln.voucher_date.slice(5, 7),
        day: ln.voucher_date.slice(8, 10),
        voucherNo: formatVchNo(ln.voucher_word, ln.voucher_no),
        voucherId: ln.voucher_id,
        summary: ln.summary,
        counterpartyName: ln.counterparty_name,
        debit: round2(ln.debit),
        credit: round2(ln.credit),
        balanceDir: dirLabel(bal, normalDir),
        balance: round2(Math.abs(bal)),
      };
    });

    return {
      openDir: dirLabel(openSigned, normalDir),
      openBalance: round2(Math.abs(openSigned)),
      endDir: dirLabel(bal, normalDir),
      endBalance: round2(Math.abs(bal)),
      periodDebit: round2(pDebit),
      periodCredit: round2(pCredit),
      ytdDebit: round2(ytdDebit + pDebit),
      ytdCredit: round2(ytdCredit + pCredit),
      rows,
    };
  }

  async getTrialBalance(period: string, includeDraft = false): Promise<FinTrialBalanceResult> {
    const companyId = this.cid();
    await this.setupService.ensureInitialized(companyId);

    const accounts = await this.accountRepo.find({ where: { company_id: companyId }, order: { code: 'ASC' } });
    const { basePeriod, rows: openRows } = await this.loadBaseOpenings(companyId, period);
    const lines = await this.loadYearLines(companyId, period, includeDraft);

    const leafMap = new Map<string, { od: number; oc: number; pd: number; pc: number; yd: number; yc: number }>();
    const ensure = (code: string) => {
      let x = leafMap.get(code);
      if (!x) {
        x = { od: 0, oc: 0, pd: 0, pc: 0, yd: 0, yc: 0 };
        leafMap.set(code, x);
      }
      return x;
    };

    for (const o of openRows) {
      const b = ensure(o.account_code);
      b.od += toCents(Number(o.debit));
      b.oc += toCents(Number(o.credit));
    }
    for (const ln of lines) {
      const b = ensure(ln.account_code);
      const dc = toCents(ln.debit);
      const cc = toCents(ln.credit);
      if (!basePeriod || ln.period >= basePeriod) {
        b.yd += dc;
        b.yc += cc;
      }
      if (ln.period < period && (!basePeriod || ln.period >= basePeriod)) {
        b.od += dc;
        b.oc += cc;
      } else if (ln.period === period) {
        b.pd += dc;
        b.pc += cc;
      }
    }

    const levelOf = (code: string, parent: string | null): number => {
      if (!parent) return 0;
      const p = accounts.find((a) => a.code === parent);
      return p ? levelOf(p.code, p.parent_code) + 1 : 0;
    };

    const resultRows: FinTrialBalanceRow[] = accounts.map((a) => {
      let od = 0;
      let oc = 0;
      let pd = 0;
      let pc = 0;
      let yd = 0;
      let yc = 0;

      if (Number(a.is_leaf) === 1) {
        const b = leafMap.get(a.code);
        if (b) {
          od = b.od;
          oc = b.oc;
          pd = b.pd;
          pc = b.pc;
          yd = b.yd;
          yc = b.yc;
        }
      } else {
        for (const [code, b] of leafMap.entries()) {
          if (code.startsWith(a.code) && code !== a.code) {
            od += b.od;
            oc += b.oc;
            pd += b.pd;
            pc += b.pc;
            yd += b.yd;
            yc += b.yc;
          }
        }
      }

      const openNet = od - oc;
      const openingDebit = openNet > 0 ? openNet : 0;
      const openingCredit = openNet < 0 ? -openNet : 0;
      const endNet = openNet + pd - pc;
      const endingDebit = endNet > 0 ? endNet : 0;
      const endingCredit = endNet < 0 ? -endNet : 0;

      return {
        code: a.code,
        name: a.name,
        parent_code: a.parent_code,
        category: a.category,
        normal_dir: a.normal_dir,
        is_leaf: Number(a.is_leaf),
        aux_type: a.aux_type,
        currency_mode: a.currency_mode,
        level: levelOf(a.code, a.parent_code),
        openingDebit: openingDebit / 100,
        openingCredit: openingCredit / 100,
        periodDebit: pd / 100,
        periodCredit: pc / 100,
        ytdDebit: yd / 100,
        ytdCredit: yc / 100,
        endingDebit: endingDebit / 100,
        endingCredit: endingCredit / 100,
      };
    });

    const leafRows = resultRows.filter((r) => r.is_leaf === 1);
    const sum = (fn: (r: FinTrialBalanceRow) => number) =>
      leafRows.reduce((s, r) => s + toCents(fn(r)), 0);

    const totals = {
      openingDebit: sum((r) => r.openingDebit) / 100,
      openingCredit: sum((r) => r.openingCredit) / 100,
      periodDebit: sum((r) => r.periodDebit) / 100,
      periodCredit: sum((r) => r.periodCredit) / 100,
      ytdDebit: sum((r) => r.ytdDebit) / 100,
      ytdCredit: sum((r) => r.ytdCredit) / 100,
      endingDebit: sum((r) => r.endingDebit) / 100,
      endingCredit: sum((r) => r.endingCredit) / 100,
    };

    return {
      period,
      includeDraft,
      openingBalanced: toCents(totals.openingDebit) === toCents(totals.openingCredit),
      periodBalanced: toCents(totals.periodDebit) === toCents(totals.periodCredit),
      endingBalanced: toCents(totals.endingDebit) === toCents(totals.endingCredit),
      totals,
      rows: resultRows,
    };
  }

  async getGeneralLedger(period: string, includeDraft = false): Promise<FinGeneralLedgerRow[]> {
    const tb = await this.getTrialBalance(period, includeDraft);
    return tb.rows
      .filter((r) => r.level === 0)
      .map((r) => {
        const openSigned = r.normal_dir === 'DEBIT'
          ? r.openingDebit - r.openingCredit
          : r.openingCredit - r.openingDebit;
        const endSigned = r.normal_dir === 'DEBIT'
          ? r.endingDebit - r.endingCredit
          : r.endingCredit - r.endingDebit;
        return {
          code: r.code,
          name: r.name,
          category: r.category,
          normal_dir: r.normal_dir,
          openingDir: dirLabel(openSigned, r.normal_dir),
          openingBalance: round2(Math.abs(openSigned)),
          periodDebit: r.periodDebit,
          periodCredit: r.periodCredit,
          ytdDebit: r.ytdDebit,
          ytdCredit: r.ytdCredit,
          endingDir: dirLabel(endSigned, r.normal_dir),
          endingBalance: round2(Math.abs(endSigned)),
        };
      });
  }

  async getBankLedgers(
    period: string,
    bankAccountId?: number,
    includeDraft = false,
    rangeMode: FxLedgerRangeMode = 'YTD',
  ): Promise<FinBankLedgerBook[]> {
    const companyId = this.cid();
    await this.setupService.ensureInitialized(companyId);
    const companyName = await this.getCompanyName(companyId);

    const where: Record<string, unknown> = { company_id: companyId };
    if (bankAccountId) where.id = Number(bankAccountId);
    const banks = await this.bankRepo.find({ where, order: { account_code: 'ASC' } });

    const { basePeriod, rows: openRows } = await this.loadBaseOpenings(companyId, period);
    const allLines = await this.loadYearLines(companyId, period, includeDraft, `AND l.account_code LIKE '1002%'`);

    const books: FinBankLedgerBook[] = [];
    for (const b of banks) {
      const bId = Number(b.id);
      const isFx = b.currency !== 'CNY';
      const bkOpens = openRows.filter((o) => o.account_code === b.account_code || Number(o.bank_account_id) === bId);
      const initCny = bkOpens.reduce((s, o) => s + Number(o.debit) - Number(o.credit), 0);
      const initOrig = bkOpens.reduce((s, o) => s + Number(o.orig_debit) - Number(o.orig_credit), 0);

      const bkLines = allLines.filter((ln) => ln.account_code === b.account_code || ln.bank_account_id === bId);
      const validLines = bkLines.filter((ln) => !basePeriod || ln.period >= basePeriod);
      const priorLines = validLines.filter((ln) => ln.period < period);
      const periodLines = validLines.filter((ln) => ln.period === period);

      if (isFx) {
        const topTitle = await this.resolveTopTitle(companyId, b.account_code);
        const fx = this.buildFxLedger({
          topTitle,
          subCode: b.account_code,
          subName: b.bank_name,
          currency: b.currency,
          period,
          basePeriod,
          rangeMode,
          companyName,
          normalDir: 'DEBIT',
          initOrigSigned: initOrig,
          initCnySigned: initCny,
          validLines,
        });
        const lastRow = fx.rows[fx.rows.length - 1];
        books.push({
          bankAccountId: bId,
          accountCode: b.account_code,
          bankName: b.bank_name,
          currency: b.currency,
          currencyUnit: FIN_CURRENCY_UNIT[b.currency] ?? b.currency,
          isFx: true,
          openingDir: fx.opening.dir,
          openingBalance: fx.opening.amount,
          endingDir: lastRow ? lastRow.balanceDir : fx.opening.dir,
          endingBalance: lastRow ? Number(lastRow.balanceAmount ?? 0) : fx.opening.amount,
          periodDebit: fx.periodSummary.debitAmount,
          periodCredit: fx.periodSummary.creditAmount,
          fxLedger: fx,
        });
        continue;
      }

      const cny = this.buildCnyRows('DEBIT', initCny, priorLines, periodLines);
      books.push({
        bankAccountId: bId,
        accountCode: b.account_code,
        bankName: b.bank_name,
        currency: b.currency,
        currencyUnit: FIN_CURRENCY_UNIT[b.currency] ?? '人民币',
        isFx: false,
        openingDir: cny.openDir,
        openingBalance: cny.openBalance,
        endingDir: cny.endDir,
        endingBalance: cny.endBalance,
        periodDebit: cny.periodDebit,
        periodCredit: cny.periodCredit,
        cnyRows: cny.rows,
      });
    }
    return books;
  }

  async getPartyLedgers(
    period: string,
    opts: {
      accountCode?: string;
      counterpartyType?: string;
      keyword?: string;
      includeDraft?: boolean;
      rangeMode?: FxLedgerRangeMode;
    } = {},
  ): Promise<FinPartyLedgerBook[]> {
    const companyId = this.cid();
    await this.setupService.ensureInitialized(companyId);
    const companyName = await this.getCompanyName(companyId);

    const accounts = await this.accountRepo.find({ where: { company_id: companyId, is_leaf: 1 } });
    const acctMap = new Map(accounts.map((a) => [a.code, a]));

    const { basePeriod, rows: openRows } = await this.loadBaseOpenings(companyId, period);
    const allLines = await this.loadYearLines(
      companyId,
      period,
      Boolean(opts.includeDraft),
      `AND (l.account_code LIKE '1122%' OR l.account_code LIKE '2202%' OR l.account_code LIKE '1123%')`,
    );

    const groups = new Map<string, {
      accountCode: string;
      counterpartyType: FinCounterpartyType;
      counterpartyId: number | null;
      counterpartyName: string;
      initCny: number;
      initOrig: number;
      lines: JoinedVoucherLine[];
    }>();

    const ensureGroup = (accountCode: string, cpType: FinCounterpartyType, cpId: number | null, cpName: string | null) => {
      const name = (cpName ?? '未指定单位').trim();
      const key = partyKey(accountCode, cpType, cpId, name);
      let g = groups.get(key);
      if (!g) {
        g = {
          accountCode,
          counterpartyType: cpType,
          counterpartyId: cpId,
          counterpartyName: name,
          initCny: 0,
          initOrig: 0,
          lines: [],
        };
        groups.set(key, g);
      }
      return g;
    };

    for (const o of openRows) {
      if (o.account_code.startsWith('1122') || o.account_code.startsWith('2202') || o.account_code.startsWith('1123')) {
        const acct = acctMap.get(o.account_code);
        const sign = acct?.normal_dir === 'CREDIT' ? -1 : 1;
        const g = ensureGroup(
          o.account_code,
          (o.counterparty_type as FinCounterpartyType) || 'NONE',
          o.counterparty_id != null ? Number(o.counterparty_id) : null,
          o.counterparty_name,
        );
        g.initCny += sign * (Number(o.debit) - Number(o.credit));
        g.initOrig += sign * (Number(o.orig_debit) - Number(o.orig_credit));
      }
    }

    for (const ln of allLines) {
      const g = ensureGroup(ln.account_code, ln.counterparty_type, ln.counterparty_id, ln.counterparty_name);
      g.lines.push(ln);
    }

    const kw = opts.keyword?.trim().toLowerCase() ?? '';
    const rangeMode: FxLedgerRangeMode = opts.rangeMode === 'MONTH' ? 'MONTH' : 'YTD';
    const books: FinPartyLedgerBook[] = [];

    for (const g of groups.values()) {
      if (opts.accountCode && g.accountCode !== opts.accountCode) continue;
      if (opts.counterpartyType && g.counterpartyType !== opts.counterpartyType) continue;
      if (kw && !g.counterpartyName.toLowerCase().includes(kw) && !g.accountCode.includes(kw)) continue;

      const acct = acctMap.get(g.accountCode);
      const normalDir: FinNormalDir = acct?.normal_dir ?? (g.accountCode.startsWith('2202') ? 'CREDIT' : 'DEBIT');
      const validLines = g.lines.filter((ln) => !basePeriod || ln.period >= basePeriod);
      const fxLine = validLines.find((ln) => ln.currency && ln.currency !== 'CNY');
      const currency = acct?.currency_mode && acct.currency_mode !== 'CNY'
        ? acct.currency_mode
        : (fxLine?.currency ?? acct?.currency_mode ?? 'CNY');
      const isFx = currency !== 'CNY';
      const acctName = acct?.name ?? g.accountCode;

      const priorLines = validLines.filter((ln) => ln.period < period);
      const periodLines = validLines.filter((ln) => ln.period === period);

      if (isFx) {
        const topTitle = await this.resolveTopTitle(companyId, g.accountCode);
        const fx = this.buildFxLedger({
          topTitle,
          subCode: g.accountCode,
          subName: `${acctName}_${g.counterpartyName}`,
          currency,
          period,
          basePeriod,
          rangeMode,
          companyName,
          normalDir,
          initOrigSigned: g.initOrig,
          initCnySigned: g.initCny,
          validLines,
        });
        const lastRow = fx.rows[fx.rows.length - 1];
        books.push({
          accountCode: g.accountCode,
          accountName: acctName,
          counterpartyType: g.counterpartyType,
          counterpartyId: g.counterpartyId,
          counterpartyName: g.counterpartyName,
          currency,
          currencyUnit: FIN_CURRENCY_UNIT[currency] ?? currency,
          isFx: true,
          openingDir: fx.opening.dir,
          openingBalance: fx.opening.amount,
          endingDir: lastRow ? lastRow.balanceDir : fx.opening.dir,
          endingBalance: lastRow ? Number(lastRow.balanceAmount ?? 0) : fx.opening.amount,
          periodDebit: fx.periodSummary.debitAmount,
          periodCredit: fx.periodSummary.creditAmount,
          fxLedger: fx,
        });
      } else {
        const cny = this.buildCnyRows(normalDir, g.initCny, priorLines, periodLines);
        books.push({
          accountCode: g.accountCode,
          accountName: acctName,
          counterpartyType: g.counterpartyType,
          counterpartyId: g.counterpartyId,
          counterpartyName: g.counterpartyName,
          currency,
          currencyUnit: FIN_CURRENCY_UNIT[currency] ?? '人民币',
          isFx: false,
          openingDir: cny.openDir,
          openingBalance: cny.openBalance,
          endingDir: cny.endDir,
          endingBalance: cny.endBalance,
          periodDebit: cny.periodDebit,
          periodCredit: cny.periodCredit,
          cnyRows: cny.rows,
        });
      }
    }

    return books.sort((a, b) => a.accountCode.localeCompare(b.accountCode) || a.counterpartyName.localeCompare(b.counterpartyName, 'zh-CN'));
  }

  async getLeafLedger(
    period: string,
    accountCode: string,
    includeDraft = false,
    rangeMode: FxLedgerRangeMode = 'YTD',
  ): Promise<FinLeafLedgerBook> {
    const companyId = this.cid();
    await this.setupService.ensureInitialized(companyId);
    const companyName = await this.getCompanyName(companyId);

    const acct = await this.accountRepo.findOne({ where: { company_id: companyId, code: accountCode } });
    if (!acct) throw new NotFoundException(`未找到科目 ${accountCode}`);
    if (Number(acct.is_leaf) !== 1) throw new BadRequestException(`科目 ${accountCode} 为上级科目，请选择末级科目查看明细账`);

    const { basePeriod, rows: openRows } = await this.loadBaseOpenings(companyId, period);
    const allLines = await this.loadYearLines(companyId, period, includeDraft, `AND l.account_code = ?`, [accountCode]);

    const sign = acct.normal_dir === 'DEBIT' ? 1 : -1;
    const acctOpens = openRows.filter((o) => o.account_code === accountCode);
    const initCny = acctOpens.reduce((s, o) => s + sign * (Number(o.debit) - Number(o.credit)), 0);
    const initOrig = acctOpens.reduce((s, o) => s + sign * (Number(o.orig_debit) - Number(o.orig_credit)), 0);

    const validLines = allLines.filter((ln) => !basePeriod || ln.period >= basePeriod);
    const priorLines = validLines.filter((ln) => ln.period < period);
    const periodLines = validLines.filter((ln) => ln.period === period);
    const fxLine = validLines.find((ln) => ln.currency && ln.currency !== 'CNY');
    const currency = acct.currency_mode !== 'CNY' ? acct.currency_mode : (fxLine?.currency ?? acct.currency_mode);
    const isFx = currency !== 'CNY';

    if (isFx) {
      const topTitle = await this.resolveTopTitle(companyId, acct.code);
      const fx = this.buildFxLedger({
        topTitle,
        subCode: acct.code,
        subName: acct.name,
        currency,
        period,
        basePeriod,
        rangeMode,
        companyName,
        normalDir: acct.normal_dir,
        initOrigSigned: initOrig,
        initCnySigned: initCny,
        validLines,
      });
      const lastRow = fx.rows[fx.rows.length - 1];
      return {
        accountCode: acct.code,
        accountName: acct.name,
        category: acct.category,
        normalDir: acct.normal_dir,
        currency,
        currencyUnit: FIN_CURRENCY_UNIT[currency] ?? currency,
        isFx: true,
        openingDir: fx.opening.dir,
        openingBalance: fx.opening.amount,
        endingDir: lastRow ? lastRow.balanceDir : fx.opening.dir,
        endingBalance: lastRow ? Number(lastRow.balanceAmount ?? 0) : fx.opening.amount,
        periodDebit: fx.periodSummary.debitAmount,
        periodCredit: fx.periodSummary.creditAmount,
        ytdDebit: fx.ytdSummary.debitAmount,
        ytdCredit: fx.ytdSummary.creditAmount,
        fxLedger: fx,
      };
    }

    const cny = this.buildCnyRows(acct.normal_dir, initCny, priorLines, periodLines);
    return {
      accountCode: acct.code,
      accountName: acct.name,
      category: acct.category,
      normalDir: acct.normal_dir,
      currency: acct.currency_mode,
      currencyUnit: FIN_CURRENCY_UNIT[acct.currency_mode] ?? '人民币',
      isFx: false,
      openingDir: cny.openDir,
      openingBalance: cny.openBalance,
      endingDir: cny.endDir,
      endingBalance: cny.endBalance,
      periodDebit: cny.periodDebit,
      periodCredit: cny.periodCredit,
      ytdDebit: cny.ytdDebit,
      ytdCredit: cny.ytdCredit,
      cnyRows: cny.rows,
    };
  }

  async exportFxXlsx(params: {
    period: string;
    kind: 'bank' | 'party' | 'leaf';
    bankAccountId?: number;
    accountCode?: string;
    counterpartyType?: string;
    counterpartyId?: number;
    counterpartyName?: string;
    includeDraft?: boolean;
    rangeMode?: FxLedgerRangeMode;
  }): Promise<{ filename: string; buffer: Buffer }> {
    const rangeMode: FxLedgerRangeMode = params.rangeMode === 'MONTH' ? 'MONTH' : 'YTD';
    let fxLedger: FxLedgerData | undefined;
    let baseName = '外币明细账';

    if (params.kind === 'bank') {
      if (!params.bankAccountId) throw new BadRequestException('缺少银行账户编号');
      const books = await this.getBankLedgers(params.period, params.bankAccountId, params.includeDraft, rangeMode);
      const book = books[0];
      if (!book?.fxLedger) throw new BadRequestException('所选银行账户不是外币账户，不支持导出复币明细账');
      fxLedger = book.fxLedger;
      baseName = `${book.bankName}_${params.period}_复币明细账`;
    } else if (params.kind === 'party') {
      const books = await this.getPartyLedgers(params.period, {
        accountCode: params.accountCode,
        counterpartyType: params.counterpartyType,
        keyword: params.counterpartyName,
        includeDraft: params.includeDraft,
        rangeMode,
      });
      const book = books.find((b) =>
        (!params.counterpartyId || Number(b.counterpartyId) === Number(params.counterpartyId)) &&
        (!params.counterpartyName || b.counterpartyName === params.counterpartyName) &&
        b.fxLedger,
      );
      if (!book?.fxLedger) throw new BadRequestException('未找到可导出的外币往来明细账');
      fxLedger = book.fxLedger;
      baseName = `${book.counterpartyName}_${book.accountCode}_${params.period}_复币明细账`;
    } else {
      if (!params.accountCode) throw new BadRequestException('缺少末级科目编码');
      const book = await this.getLeafLedger(params.period, params.accountCode, params.includeDraft, rangeMode);
      if (!book.fxLedger) throw new BadRequestException('所选末级科目不是外币科目，不支持导出复币明细账');
      fxLedger = book.fxLedger;
      baseName = `${book.accountCode}_${book.accountName}_${params.period}_复币明细账`;
    }

    const outPath = join(tmpdir(), `fx-ledger-${randomUUID()}.xlsx`);
    try {
      await new Promise<void>((resolve, reject) => {
        const child = execFile(
          invoicePython(),
          [join(__dirname, '../upload/export-fx-ledger.py'), outPath],
          {
            timeout: 30000,
            maxBuffer: 10 * 1024 * 1024,
            env: { ...process.env, OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1' },
          },
          (err) => {
            if (err) reject(err);
            else resolve();
          },
        );
        child.stdin?.write(JSON.stringify(fxLedger));
        child.stdin?.end();
      });
      const buffer = await readFile(outPath);
      const safeName = `${baseName.replace(/[\\/:*?"<>|]/g, '_')}.xlsx`;
      return { filename: safeName, buffer };
    } catch {
      throw new ServiceUnavailableException('导出复币明细账失败，请稍后重试');
    } finally {
      await unlink(outPath).catch(() => undefined);
    }
  }
}
