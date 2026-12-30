import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import type { FinPeriodCheckItem, FinPeriodChecksResult } from '@i9/types';
import { currentCompanyId } from '../../common/company-scope';
import { FinPeriod } from './entities/fin-period.entity';
import { FinVoucher } from './entities/fin-voucher.entity';
import { FinVoucherLine } from './entities/fin-voucher-line.entity';
import { FinanceLedgerService } from './finance-ledger.service';
import { FinanceSetupService } from './finance-setup.service';
import { FinanceVoucherService, type SystemVoucherLineInput } from './finance-voucher.service';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function nextPeriod(period: string): string {
  const y = Number(period.slice(0, 4));
  const m = Number(period.slice(5, 7));
  if (m === 12) return `${y + 1}-01`;
  return `${y}-${String(m + 1).padStart(2, '0')}`;
}

function lastDayOfPeriod(period: string): string {
  const y = Number(period.slice(0, 4));
  const m = Number(period.slice(5, 7));
  const d = new Date(y, m, 0).getDate();
  return `${period}-${String(d).padStart(2, '0')}`;
}

function formatDateTime(d: Date | string | null | undefined): string | null {
  if (!d) return null;
  if (typeof d === 'string') return d;
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

@Injectable()
export class FinancePeriodService {
  constructor(
    private readonly db: DataSource,
    private readonly setupService: FinanceSetupService,
    private readonly ledgerService: FinanceLedgerService,
    private readonly voucherService: FinanceVoucherService,
    @InjectRepository(FinPeriod) private readonly periodRepo: Repository<FinPeriod>,
    @InjectRepository(FinVoucher) private readonly voucherRepo: Repository<FinVoucher>,
  ) {}

  private cid(): number {
    return currentCompanyId();
  }

  private async countSql(sql: string, params: unknown[]): Promise<number> {
    try {
      const rows = await this.db.query(sql, params);
      return Number(rows?.[0]?.cnt ?? 0);
    } catch {
      return 0;
    }
  }

  async getChecks(period: string): Promise<FinPeriodChecksResult> {
    const companyId = this.cid();
    await this.setupService.ensureInitialized(companyId);

    let pRow = await this.periodRepo.findOne({ where: { company_id: companyId, period } });
    if (!pRow) {
      pRow = await this.periodRepo.save(
        this.periodRepo.create({ company_id: companyId, period, status: 'OPEN' }),
      );
    }

    const nextP = nextPeriod(period);
    const [
      draftCount,
      bankUnmatched,
      refundPending,
      reimbApprovedDeferred,
      nextMonthPostedCount,
      tb,
    ] = await Promise.all([
      this.countSql(`SELECT COUNT(*) AS cnt FROM fin_voucher WHERE company_id = ? AND period = ? AND status = 'DRAFT'`, [companyId, period]),
      this.countSql(`SELECT COUNT(*) AS cnt FROM fin_bank_statement WHERE company_id = ? AND DATE_FORMAT(tx_date, '%Y-%m') = ? AND match_status <> 'MATCHED'`, [companyId, period]),
      this.countSql(`SELECT COUNT(*) AS cnt FROM fin_refund_filing_batch WHERE company_id = ? AND status <> 'MATCHED'`, [companyId]),
      this.countSql(`SELECT COUNT(*) AS cnt FROM fin_reimbursement WHERE company_id = ? AND status IN ('APPROVED','DEFERRED_NEXT')`, [companyId]),
      this.countSql(`SELECT COUNT(*) AS cnt FROM fin_voucher WHERE company_id = ? AND period = ? AND status = 'POSTED'`, [companyId, nextP]),
      this.ledgerService.getTrialBalance(period, false),
    ]);

    const checks: FinPeriodCheckItem[] = [
      {
        key: 'draft_vouchers',
        label: '本期凭证草稿清零',
        ok: draftCount === 0,
        blocking: true,
        detail: draftCount === 0 ? '本期所有凭证均已审核记账' : `尚有 ${draftCount} 张草稿凭证待审核记账`,
        route: '/finance/voucher',
      },
      {
        key: 'bank_unmatched',
        label: '银行流水核销核对',
        ok: bankUnmatched === 0,
        blocking: false,
        detail: bankUnmatched === 0 ? '本期银行流水已全部核销' : `尚有 ${bankUnmatched} 笔流水待核销（可按需复核）`,
        route: '/finance/bank',
      },
      {
        key: 'refund_batches',
        label: '出口退税核准批次状态',
        ok: refundPending === 0,
        blocking: false,
        detail: refundPending === 0 ? '已导入退税批次均已到账核销' : `${refundPending} 个退税批次待国库退库到账`,
        route: '/finance/invoice?tab=refund',
      },
      {
        key: 'reimb_deferred',
        label: '已批准未付报销（Q-01）',
        ok: true,
        blocking: false,
        detail: reimbApprovedDeferred === 0 ? '无跨月待付报销单' : `${reimbApprovedDeferred} 单已批准未付，转次月处理且不阻断当月结账`,
        route: '/finance/reimburse',
      },
      {
        key: 'fx_reval',
        label: '外币月末调汇（Q-08）',
        ok: true,
        blocking: false,
        detail: '已确认月末免自动调汇，有结汇按结汇汇率，无结汇按人工确认汇率',
        route: '/finance/bank',
      },
      {
        key: 'trial_balance',
        label: '总账与明细账试算平衡',
        ok: tb.openingBalanced && tb.periodBalanced && tb.endingBalanced,
        blocking: true,
        detail: tb.openingBalanced && tb.periodBalanced && tb.endingBalanced
          ? '期初、本期发生额与期末借贷均严格平衡'
          : '存在借贷不平衡差额，请先核查凭证与期初余额',
        route: '/finance/ledger',
      },
    ];

    const blockingFail = checks.some((c) => c.blocking && !c.ok);
    const tIds = Array.isArray(pRow.transfer_voucher_ids)
      ? pRow.transfer_voucher_ids.map(Number).filter((x) => x > 0)
      : [];
    const transferVouchers = tIds.length > 0
      ? (await this.voucherRepo.find({ where: { company_id: companyId, id: In(tIds) } })).map((v) => ({
          id: Number(v.id),
          voucherWord: v.voucher_word,
          voucherNo: Number(v.voucher_no),
          memo: v.memo,
        }))
      : [];

    return {
      period,
      status: pRow.status,
      canClose: pRow.status !== 'CLOSED' && !blockingFail,
      canReopen: pRow.status === 'CLOSED' && nextMonthPostedCount === 0,
      nextMonthPostedCount,
      closedAt: formatDateTime(pRow.closed_at),
      reopenReason: pRow.reopen_reason,
      transferVoucherIds: tIds,
      transferVouchers,
      checks,
    };
  }

  async closePeriod(period: string, userId: number): Promise<FinPeriodChecksResult> {
    const companyId = this.cid();
    const state = await this.getChecks(period);
    if (state.status === 'CLOSED') throw new BadRequestException(`会计期间 ${period} 已结账`);
    const blocking = state.checks.filter((c) => c.blocking && !c.ok);
    if (blocking.length > 0) {
      throw new BadRequestException(`尚有以下结账前核查未通过：${blocking.map((b) => b.label).join('、')}`);
    }

    const tb = await this.ledgerService.getTrialBalance(period, false);
    const closeDate = lastDayOfPeriod(period);
    const isDecember = period.slice(5, 7) === '12';

    await this.db.transaction(async (em) => {
      const pRow = await em.findOne(FinPeriod, { where: { company_id: companyId, period } });
      if (!pRow) throw new NotFoundException(`未找到期间 ${period}`);

      const plLeaves = tb.rows.filter((r) => r.is_leaf === 1 && r.category === 'PL');
      const lines: SystemVoucherLineInput[] = [];
      let profitSigned = 0; // 正=盈利（贷方余额大于借方余额）

      for (const r of plLeaves) {
        const netDebit = round2(r.endingDebit - r.endingCredit);
        if (Math.abs(netDebit) < 0.005) continue;
        if (netDebit > 0) {
          lines.push({ summary: `${period} 结转${r.name}`, accountCode: r.code, debit: 0, credit: netDebit });
          profitSigned = round2(profitSigned - netDebit);
        } else {
          const amt = Math.abs(netDebit);
          lines.push({ summary: `${period} 结转${r.name}`, accountCode: r.code, debit: amt, credit: 0 });
          profitSigned = round2(profitSigned + amt);
        }
      }

      const transferIds: number[] = [];
      if (lines.length > 0 && Math.abs(profitSigned) > 0) {
        if (profitSigned > 0) {
          lines.push({ summary: `${period} 净利润转入本年利润`, accountCode: '410301', debit: 0, credit: profitSigned });
        } else {
          lines.push({ summary: `${period} 净亏损转入本年利润`, accountCode: '410301', debit: Math.abs(profitSigned), credit: 0 });
        }
        const v1 = await this.voucherService.createSystemVoucher(em, {
          companyId,
          voucherDate: closeDate,
          voucherWord: '转',
          memo: `${period} 期间损益结转至本年利润`,
          attachmentCount: 0,
          sourceType: 'CLOSE_TRANSFER',
          sourceId: `CLS-PL-${period}-${Date.now()}`,
          isTransfer: 1,
          status: 'POSTED',
          userId,
          lines,
        });
        transferIds.push(Number(v1.id));
      }

      if (isDecember) {
        const r4103 = tb.rows.find((r) => r.code === '410301');
        const yearProfit = round2((r4103 ? r4103.endingCredit - r4103.endingDebit : 0) + profitSigned);
        if (Math.abs(yearProfit) > 0.005) {
          const yLines: SystemVoucherLineInput[] = yearProfit > 0
            ? [
                { summary: `${period.slice(0, 4)} 年末本年利润结转未分配利润`, accountCode: '410301', debit: yearProfit, credit: 0 },
                { summary: `${period.slice(0, 4)} 年末本年利润结转未分配利润`, accountCode: '410406', debit: 0, credit: yearProfit },
              ]
            : [
                { summary: `${period.slice(0, 4)} 年末亏损结转未分配利润`, accountCode: '410406', debit: Math.abs(yearProfit), credit: 0 },
                { summary: `${period.slice(0, 4)} 年末亏损结转未分配利润`, accountCode: '410301', debit: 0, credit: Math.abs(yearProfit) },
              ];
          const v2 = await this.voucherService.createSystemVoucher(em, {
            companyId,
            voucherDate: closeDate,
            voucherWord: '转',
            memo: `${period.slice(0, 4)} 年末结转未分配利润`,
            attachmentCount: 0,
            sourceType: 'CLOSE_TRANSFER',
            sourceId: `CLS-YR-${period}-${Date.now()}`,
            isTransfer: 1,
            status: 'POSTED',
            userId,
            lines: yLines,
          });
          transferIds.push(Number(v2.id));
        }
      }

      pRow.status = 'CLOSED';
      pRow.closed_at = new Date();
      pRow.closed_by = userId;
      pRow.transfer_voucher_ids = transferIds;
      await em.save(FinPeriod, pRow);

      const nextP = nextPeriod(period);
      const nextExists = await em.findOne(FinPeriod, { where: { company_id: companyId, period: nextP } });
      if (!nextExists) {
        await em.save(FinPeriod, em.create(FinPeriod, { company_id: companyId, period: nextP, status: 'OPEN' }));
      }
    });

    return this.getChecks(period);
  }

  /** Q-10：次月尚未存在已记账凭证时，允许填写原因重开上月并移除结转凭证 */
  async reopenPeriod(period: string, reason: string, userId: number): Promise<FinPeriodChecksResult> {
    const companyId = this.cid();
    const cleanReason = reason?.trim();
    if (!cleanReason) throw new BadRequestException('重开会计期间须填写原因');

    const state = await this.getChecks(period);
    if (state.status !== 'CLOSED') throw new BadRequestException(`会计期间 ${period} 当前未处于结账状态`);
    if (state.nextMonthPostedCount > 0) {
      throw new BadRequestException(`次月已存在 ${state.nextMonthPostedCount} 张已记账凭证，禁止重开 ${period}，差错请在次月红冲调整`);
    }

    await this.db.transaction(async (em) => {
      const pRow = await em.findOne(FinPeriod, { where: { company_id: companyId, period } });
      if (!pRow) throw new NotFoundException(`未找到期间 ${period}`);

      const tIds = Array.isArray(pRow.transfer_voucher_ids)
        ? pRow.transfer_voucher_ids.map(Number).filter((x) => x > 0)
        : [];
      if (tIds.length > 0) {
        await em.delete(FinVoucherLine, { company_id: companyId, voucher_id: In(tIds) });
        await em.delete(FinVoucher, { company_id: companyId, id: In(tIds) });
      }

      pRow.status = 'REOPENED';
      pRow.reopen_reason = cleanReason;
      pRow.reopened_at = new Date();
      pRow.reopened_by = userId;
      pRow.transfer_voucher_ids = [];
      await em.save(FinPeriod, pRow);
    });

    return this.getChecks(period);
  }
}
