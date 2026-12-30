import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, In, Repository } from 'typeorm';
import type {
  FinPayrollDeductKind,
  FinPayrollFixedItem,
  FinPayrollOutputsResult,
  FinPayrollRunDetail,
} from '@i9/types';
import { currentCompanyId } from '../../common/company-scope';
import { CompanyProfile } from '../company/company-profile.entity';
import { invoicePython } from '../upload/invoice-ocr';
import { FinBankAccount } from './entities/fin-bank-account.entity';
import { FinBankDispatchLog } from './entities/fin-bank-dispatch-log.entity';
import { FinBankStatement } from './entities/fin-bank-statement.entity';
import { FinPayrollDeductRecon } from './entities/fin-payroll-deduct-recon.entity';
import { FinPayrollFixed } from './entities/fin-payroll-fixed.entity';
import { FinPayrollItem } from './entities/fin-payroll-item.entity';
import { FinPayrollRun } from './entities/fin-payroll-run.entity';
import { FinVoucher } from './entities/fin-voucher.entity';
import { FinanceSetupService } from './finance-setup.service';
import { FinanceVoucherService, type SystemVoucherLineInput } from './finance-voucher.service';
import {
  CashierConfirmPayrollDto,
  SavePayrollFixedRosterDto,
  SaveSocialFundIitDto,
  VerifyPayrollBankDeductDto,
  VerifyPayrollPaidDto,
} from './dto/finance-payroll.dto';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function formatDateTime(d: Date | string | null | undefined): string | null {
  if (!d) return null;
  if (typeof d === 'string') return d;
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

@Injectable()
export class FinancePayrollService {
  constructor(
    private readonly db: DataSource,
    private readonly setupService: FinanceSetupService,
    private readonly voucherService: FinanceVoucherService,
    @InjectRepository(FinPayrollFixed) private readonly fixedRepo: Repository<FinPayrollFixed>,
    @InjectRepository(FinPayrollRun) private readonly runRepo: Repository<FinPayrollRun>,
    @InjectRepository(FinPayrollItem) private readonly itemRepo: Repository<FinPayrollItem>,
    @InjectRepository(FinPayrollDeductRecon) private readonly reconRepo: Repository<FinPayrollDeductRecon>,
    @InjectRepository(FinBankStatement) private readonly stmtRepo: Repository<FinBankStatement>,
    @InjectRepository(FinBankAccount) private readonly bankRepo: Repository<FinBankAccount>,
    @InjectRepository(FinVoucher) private readonly voucherRepo: Repository<FinVoucher>,
  ) {}

  private cid(): number {
    return currentCompanyId();
  }

  async listFixedRoster(): Promise<FinPayrollFixedItem[]> {
    const companyId = this.cid();
    await this.setupService.ensureInitialized(companyId);
    const rows = await this.fixedRepo.find({ where: { company_id: companyId }, order: { emp_no: 'ASC' } });
    return rows.map((r) => ({
      id: Number(r.id),
      company_id: Number(r.company_id),
      emp_no: r.emp_no,
      emp_name: r.emp_name,
      department: r.department,
      base_salary: Number(r.base_salary),
      fixed_allowance: Number(r.fixed_allowance),
      est_net_salary: Number(r.est_net_salary),
      enabled: Number(r.enabled),
      updated_at: formatDateTime(r.updated_at) ?? '',
    }));
  }

  async saveFixedRoster(dto: SavePayrollFixedRosterDto, userId: number): Promise<FinPayrollFixedItem[]> {
    const companyId = this.cid();
    await this.setupService.ensureInitialized(companyId);
    await this.db.transaction(async (em) => {
      for (const r of dto.items) {
        const empNo = r.empNo.trim();
        const exist = await em.findOne(FinPayrollFixed, { where: { company_id: companyId, emp_no: empNo } });
        const idHash = r.idCard?.trim()
          ? createHash('sha256').update(r.idCard.trim().toUpperCase()).digest('hex')
          : exist?.id_card_hash ?? null;
        if (exist) {
          exist.emp_name = r.empName.trim();
          exist.id_card_hash = idHash;
          exist.department = r.department?.trim() || null;
          exist.base_salary = round2(r.baseSalary).toFixed(2);
          exist.fixed_allowance = round2(r.fixedAllowance ?? 0).toFixed(2);
          exist.est_net_salary = round2(r.estNetSalary).toFixed(2);
          if (r.enabled !== undefined) exist.enabled = r.enabled;
          exist.updated_by = userId;
          await em.save(FinPayrollFixed, exist);
        } else {
          await em.save(
            FinPayrollFixed,
            em.create(FinPayrollFixed, {
              company_id: companyId,
              emp_no: empNo,
              emp_name: r.empName.trim(),
              id_card_hash: idHash,
              department: r.department?.trim() || null,
              base_salary: round2(r.baseSalary).toFixed(2),
              fixed_allowance: round2(r.fixedAllowance ?? 0).toFixed(2),
              est_net_salary: round2(r.estNetSalary).toFixed(2),
              enabled: r.enabled ?? 1,
              updated_by: userId,
            }),
          );
        }
      }
    });
    return this.listFixedRoster();
  }

  async getRunDetail(period: string): Promise<FinPayrollRunDetail | null> {
    const companyId = this.cid();
    await this.setupService.ensureInitialized(companyId);
    const run = await this.runRepo.findOne({ where: { company_id: companyId, period } });
    if (!run) return null;

    const [items, recons] = await Promise.all([
      this.itemRepo.find({ where: { run_id: Number(run.id), company_id: companyId }, order: { emp_no: 'ASC' } }),
      this.reconRepo.find({ where: { run_id: Number(run.id), company_id: companyId } }),
    ]);

    const vIds = [run.pay_voucher_id, run.settle_voucher_id].map((v) => (v != null ? Number(v) : 0)).filter((v) => v > 0);
    const vMap = new Map<number, FinVoucher>();
    if (vIds.length > 0) {
      const vs = await this.voucherRepo.find({ where: { company_id: companyId, id: In(vIds) } });
      for (const v of vs) vMap.set(Number(v.id), v);
    }

    const sIds = recons.map((r) => (r.bank_statement_id != null ? Number(r.bank_statement_id) : 0)).filter((v) => v > 0);
    const sMap = new Map<number, { txDate: string; bankName: string }>();
    if (sIds.length > 0) {
      const stmts = await this.stmtRepo.find({ where: { company_id: companyId, id: In(sIds) } });
      const bIds = [...new Set(stmts.map((s) => Number(s.bank_account_id)))];
      const bks = bIds.length > 0 ? await this.bankRepo.find({ where: { company_id: companyId, id: In(bIds) } }) : [];
      const bkName = new Map(bks.map((b) => [Number(b.id), b.bank_name]));
      for (const s of stmts) {
        sMap.set(Number(s.id), { txDate: s.tx_date, bankName: bkName.get(Number(s.bank_account_id)) ?? '' });
      }
    }

    const payV = run.pay_voucher_id != null ? vMap.get(Number(run.pay_voucher_id)) : undefined;
    const setV = run.settle_voucher_id != null ? vMap.get(Number(run.settle_voucher_id)) : undefined;

    return {
      id: Number(run.id),
      company_id: Number(run.company_id),
      period: run.period,
      status: run.status,
      gross_total: Number(run.gross_total),
      net_paid_total: Number(run.net_paid_total),
      social_personal_total: Number(run.social_personal_total),
      social_unit_total: Number(run.social_unit_total),
      fund_personal_total: Number(run.fund_personal_total),
      fund_unit_total: Number(run.fund_unit_total),
      iit_total: Number(run.iit_total),
      total_cost: Number(run.total_cost),
      cashier_confirmed_at: formatDateTime(run.cashier_confirmed_at),
      pay_bank_statement_id: run.pay_bank_statement_id != null ? Number(run.pay_bank_statement_id) : null,
      pay_voucher_id: run.pay_voucher_id != null ? Number(run.pay_voucher_id) : null,
      payVoucherWord: payV?.voucher_word ?? null,
      payVoucherNo: payV != null ? Number(payV.voucher_no) : null,
      settle_voucher_id: run.settle_voucher_id != null ? Number(run.settle_voucher_id) : null,
      settleVoucherWord: setV?.voucher_word ?? null,
      settleVoucherNo: setV != null ? Number(setV.voucher_no) : null,
      settled_at: formatDateTime(run.settled_at),
      items: items.map((it) => ({
        id: Number(it.id),
        run_id: Number(it.run_id),
        emp_no: it.emp_no,
        emp_name: it.emp_name,
        gross_amount: Number(it.gross_amount),
        pension_personal: Number(it.pension_personal),
        medical_personal: Number(it.medical_personal),
        unemploy_personal: Number(it.unemploy_personal),
        fund_personal: Number(it.fund_personal),
        iit_amount: Number(it.iit_amount),
        net_paid_amount: Number(it.net_paid_amount),
        social_unit_amount: Number(it.social_unit_amount),
        fund_unit_amount: Number(it.fund_unit_amount),
        emp_total_cost: Number(it.emp_total_cost),
        tax_period: it.tax_period,
      })),
      deductRecons: recons.map((rc) => {
        const si = rc.bank_statement_id != null ? sMap.get(Number(rc.bank_statement_id)) : undefined;
        return {
          id: Number(rc.id),
          run_id: Number(rc.run_id),
          deduct_kind: rc.deduct_kind,
          personal_amount: Number(rc.personal_amount),
          unit_amount: Number(rc.unit_amount),
          expected_total: Number(rc.expected_total),
          bank_actual_total: Number(rc.bank_actual_total),
          diff_amount: Number(rc.diff_amount),
          bank_statement_id: rc.bank_statement_id != null ? Number(rc.bank_statement_id) : null,
          bank_name: si?.bankName ?? null,
          bank_tx_date: si?.txDate ?? null,
          status: rc.status,
          verified_at: formatDateTime(rc.verified_at),
        };
      }),
    };
  }

  /** 步骤一：出纳确认当月实际发放工资表 */
  async cashierConfirm(period: string, dto: CashierConfirmPayrollDto, userId: number): Promise<FinPayrollRunDetail> {
    const companyId = this.cid();
    await this.db.transaction(async (em) => {
      let run = await em.findOne(FinPayrollRun, { where: { company_id: companyId, period } });
      if (run && (run.status === 'SETTLED' || run.status === 'PAID_BOOKED' || run.status === 'DEDUCT_VERIFIED')) {
        throw new BadRequestException('该月份工资已进入实发记账或结算阶段，不可覆写实发工资表');
      }
      const netTotal = round2(dto.items.reduce((s, r) => s + Number(r.netPaidAmount || 0), 0));
      if (!run) {
        run = await em.save(
          FinPayrollRun,
          em.create(FinPayrollRun, {
            company_id: companyId,
            period,
            status: 'CASHIER_CONFIRMED',
            net_paid_total: netTotal.toFixed(2),
            gross_total: netTotal.toFixed(2),
            total_cost: netTotal.toFixed(2),
            cashier_confirmed_by: userId,
            cashier_confirmed_at: new Date(),
          }),
        );
      } else {
        run.status = 'CASHIER_CONFIRMED';
        run.net_paid_total = netTotal.toFixed(2);
        run.cashier_confirmed_by = userId;
        run.cashier_confirmed_at = new Date();
        await em.save(FinPayrollRun, run);
      }

      await em.delete(FinPayrollItem, { run_id: Number(run.id) });
      const items = dto.items.map((r) =>
        em.create(FinPayrollItem, {
          run_id: Number(run.id),
          company_id: companyId,
          emp_no: r.empNo.trim(),
          emp_name: r.empName.trim(),
          net_paid_amount: round2(r.netPaidAmount).toFixed(2),
          gross_amount: round2(r.netPaidAmount).toFixed(2),
          emp_total_cost: round2(r.netPaidAmount).toFixed(2),
          pension_personal: '0.00',
          medical_personal: '0.00',
          unemploy_personal: '0.00',
          fund_personal: '0.00',
          iit_amount: '0.00',
          social_unit_amount: '0.00',
          fund_unit_amount: '0.00',
          tax_period: null,
        }),
      );
      await em.save(FinPayrollItem, items);
    });
    return (await this.getRunDetail(period))!;
  }

  /** 步骤二：先按实发金额核对银行代发并生成 记-006（不依赖 记-005） */
  async verifyPaid(period: string, dto: VerifyPayrollPaidDto, userId: number): Promise<FinPayrollRunDetail> {
    const companyId = this.cid();
    await this.db.transaction(async (em) => {
      const run = await em.findOne(FinPayrollRun, { where: { company_id: companyId, period } });
      if (!run) throw new NotFoundException(`未找到 ${period} 实发工资确认记录，请先由出纳确认实发工资`);
      if (run.pay_voucher_id) throw new ConflictException(`${period} 实发工资凭证（记-006 模式）已生成，请勿重复操作`);

      const stmt = await em.findOne(FinBankStatement, { where: { id: dto.bankStatementId, company_id: companyId } });
      if (!stmt) throw new NotFoundException('未找到指定的银行代发流水');
      if (stmt.direction !== 'OUT') throw new BadRequestException('实发工资应选择支出方向的银行代发流水');
      if (stmt.match_status === 'MATCHED') throw new ConflictException('该银行流水已核销，请勿重复关联');

      const bank = await em.findOne(FinBankAccount, { where: { id: stmt.bank_account_id, company_id: companyId } });
      if (!bank) throw new NotFoundException('未找到对应的银行账户');

      const netPaid = round2(Number(run.net_paid_total));
      const stmtAmt = round2(Number(stmt.amount));
      if (Math.abs(stmtAmt - netPaid) > 0.01) {
        throw new BadRequestException(
          `银行实发流水金额（${stmtAmt.toFixed(2)} 元）与出纳确认实发合计（${netPaid.toFixed(2)} 元）不一致`,
        );
      }

      const summary = dto.summary?.trim() || `发放 ${period} 实发工资（记-006 模式）`;
      const lines: SystemVoucherLineInput[] = [
        { summary, accountCode: '221101', debit: netPaid, credit: 0 },
        { summary, accountCode: bank.account_code, bankAccountId: Number(bank.id), debit: 0, credit: netPaid },
      ];
      const vch = await this.voucherService.createSystemVoucher(em, {
        companyId,
        voucherDate: stmt.tx_date,
        voucherWord: '记',
        memo: summary,
        attachmentCount: 1,
        sourceType: 'PAYROLL',
        sourceId: `PAY006-${period}`,
        editableLines: 0,
        userId,
        lines,
      });

      run.status = 'PAID_BOOKED';
      run.pay_bank_statement_id = Number(stmt.id);
      run.pay_voucher_id = Number(vch.id);
      await em.save(FinPayrollRun, run);

      stmt.match_status = 'MATCHED';
      stmt.dispatch_status = 'DONE';
      stmt.voucher_id = Number(vch.id);
      await em.save(FinBankStatement, stmt);
      await em.save(
        FinBankDispatchLog,
        em.create(FinBankDispatchLog, {
          company_id: companyId,
          statement_id: Number(stmt.id),
          action: 'MATCH',
          operator_id: userId,
          remark: `核销 ${period} 实发工资，先生成记-006 模式凭证`,
        }),
      );
    });
    return (await this.getRunDetail(period))!;
  }

  /** 步骤三 A：录入全月社保、公积金及已核定个税（Q-06 拦截跨月旧表与漏人） */
  async saveSocialFundIit(period: string, dto: SaveSocialFundIitDto): Promise<FinPayrollRunDetail> {
    const companyId = this.cid();
    if (dto.taxPeriod !== period) {
      throw new BadRequestException(
        `个税表税款所属期（${dto.taxPeriod}）与当前核算月份（${period}）不一致，已拦截跨月旧表`,
      );
    }

    await this.db.transaction(async (em) => {
      const run = await em.findOne(FinPayrollRun, { where: { company_id: companyId, period } });
      if (!run) throw new NotFoundException(`未找到 ${period} 工资核算批次`);
      if (run.status === 'SETTLED') throw new BadRequestException(`${period} 工资已完成结算，不允许修改扣款数据`);

      const existingItems = await em.find(FinPayrollItem, { where: { run_id: Number(run.id), company_id: companyId } });
      const inputMap = new Map(dto.items.map((x) => [x.empNo.trim(), x]));
      const missing = existingItems.filter((it) => !inputMap.has(it.emp_no));
      if (missing.length > 0) {
        throw new BadRequestException(
          `社保与个税明细缺少在册发薪人员：${missing.map((m) => m.emp_name).join('、')}，请补齐后再保存`,
        );
      }

      let grossTotal = 0;
      let socialPersonalTotal = 0;
      let socialUnitTotal = 0;
      let fundPersonalTotal = 0;
      let fundUnitTotal = 0;
      let iitTotal = 0;
      let totalCost = 0;

      for (const it of existingItems) {
        const inp = inputMap.get(it.emp_no)!;
        const pension = round2(inp.pensionPersonal);
        const medical = round2(inp.medicalPersonal);
        const unemploy = round2(inp.unemployPersonal);
        const fundP = round2(inp.fundPersonal);
        const iit = round2(inp.iitAmount);
        const socialU = round2(inp.socialUnitAmount);
        const fundU = round2(inp.fundUnitAmount);
        const net = round2(Number(it.net_paid_amount));

        const socialP = round2(pension + medical + unemploy);
        const gross = round2(net + socialP + fundP + iit);
        const empCost = round2(gross + socialU + fundU);

        it.pension_personal = pension.toFixed(2);
        it.medical_personal = medical.toFixed(2);
        it.unemploy_personal = unemploy.toFixed(2);
        it.fund_personal = fundP.toFixed(2);
        it.iit_amount = iit.toFixed(2);
        it.social_unit_amount = socialU.toFixed(2);
        it.fund_unit_amount = fundU.toFixed(2);
        it.gross_amount = gross.toFixed(2);
        it.emp_total_cost = empCost.toFixed(2);
        it.tax_period = dto.taxPeriod;
        await em.save(FinPayrollItem, it);

        grossTotal = round2(grossTotal + gross);
        socialPersonalTotal = round2(socialPersonalTotal + socialP);
        socialUnitTotal = round2(socialUnitTotal + socialU);
        fundPersonalTotal = round2(fundPersonalTotal + fundP);
        fundUnitTotal = round2(fundUnitTotal + fundU);
        iitTotal = round2(iitTotal + iit);
        totalCost = round2(totalCost + empCost);
      }

      run.gross_total = grossTotal.toFixed(2);
      run.social_personal_total = socialPersonalTotal.toFixed(2);
      run.social_unit_total = socialUnitTotal.toFixed(2);
      run.fund_personal_total = fundPersonalTotal.toFixed(2);
      run.fund_unit_total = fundUnitTotal.toFixed(2);
      run.iit_total = iitTotal.toFixed(2);
      run.total_cost = totalCost.toFixed(2);
      await em.save(FinPayrollRun, run);
    });

    return (await this.getRunDetail(period))!;
  }

  /** 步骤三 B：核对银行社保医疗、住房公积金实际扣款回单 */
  async verifyBankDeduct(period: string, dto: VerifyPayrollBankDeductDto, userId: number): Promise<FinPayrollRunDetail> {
    const companyId = this.cid();
    await this.db.transaction(async (em) => {
      const run = await em.findOne(FinPayrollRun, { where: { company_id: companyId, period } });
      if (!run) throw new NotFoundException(`未找到 ${period} 工资核算批次`);
      if (run.status === 'SETTLED') throw new BadRequestException(`${period} 工资已完成结算，无需重复核对`);

      const expectedFor = (kind: FinPayrollDeductKind) => {
        if (kind === 'SOCIAL_MEDICAL') {
          const p = round2(Number(run.social_personal_total));
          const u = round2(Number(run.social_unit_total));
          return { p, u, total: round2(p + u) };
        }
        if (kind === 'HOUSING_FUND') {
          const p = round2(Number(run.fund_personal_total));
          const u = round2(Number(run.fund_unit_total));
          return { p, u, total: round2(p + u) };
        }
        const p = round2(Number(run.iit_total));
        return { p, u: 0, total: p };
      };

      for (const item of dto.items) {
        const stmt = await em.findOne(FinBankStatement, { where: { id: item.bankStatementId, company_id: companyId } });
        if (!stmt) throw new NotFoundException('未找到指定的银行扣款流水');
        if (stmt.direction !== 'OUT') throw new BadRequestException('银行扣款核对须选择支出方向流水');

        const exp = expectedFor(item.deductKind);
        const actual = round2(Number(stmt.amount));
        const diff = round2(actual - exp.total);
        const status = Math.abs(diff) <= 0.01 ? 'MATCHED' : 'MISMATCH';

        const exist = await em.findOne(FinPayrollDeductRecon, {
          where: { run_id: Number(run.id), deduct_kind: item.deductKind },
        });
        if (exist) {
          exist.personal_amount = exp.p.toFixed(2);
          exist.unit_amount = exp.u.toFixed(2);
          exist.expected_total = exp.total.toFixed(2);
          exist.bank_actual_total = actual.toFixed(2);
          exist.diff_amount = diff.toFixed(2);
          exist.bank_statement_id = Number(stmt.id);
          exist.status = status;
          exist.verified_by = userId;
          exist.verified_at = new Date();
          await em.save(FinPayrollDeductRecon, exist);
        } else {
          await em.save(
            FinPayrollDeductRecon,
            em.create(FinPayrollDeductRecon, {
              run_id: Number(run.id),
              company_id: companyId,
              deduct_kind: item.deductKind,
              personal_amount: exp.p.toFixed(2),
              unit_amount: exp.u.toFixed(2),
              expected_total: exp.total.toFixed(2),
              bank_actual_total: actual.toFixed(2),
              diff_amount: diff.toFixed(2),
              bank_statement_id: Number(stmt.id),
              status,
              verified_by: userId,
              verified_at: new Date(),
            }),
          );
        }
      }

      const allRecons = await em.find(FinPayrollDeductRecon, { where: { run_id: Number(run.id) } });
      const socialOk = allRecons.some((r) => r.deduct_kind === 'SOCIAL_MEDICAL' && r.status === 'MATCHED');
      const fundOk = allRecons.some((r) => r.deduct_kind === 'HOUSING_FUND' && r.status === 'MATCHED');
      if (socialOk && fundOk && run.pay_voucher_id) {
        run.status = 'DEDUCT_VERIFIED';
        await em.save(FinPayrollRun, run);
      }
    });
    return (await this.getRunDetail(period))!;
  }

  /** 步骤四：扣款双项核平后执行全月结算，生成 记-005 草稿凭证 */
  async settlePayroll(period: string, userId: number): Promise<FinPayrollRunDetail> {
    const companyId = this.cid();
    await this.db.transaction(async (em) => {
      const run = await em.findOne(FinPayrollRun, { where: { company_id: companyId, period } });
      if (!run) throw new NotFoundException(`未找到 ${period} 工资核算批次`);
      if (run.status === 'SETTLED') throw new ConflictException(`${period} 工资已完成结算`);
      if (!run.pay_voucher_id) {
        throw new BadRequestException('请先完成第二步实发工资银行核对并生成记-006 模式凭证');
      }

      const recons = await em.find(FinPayrollDeductRecon, { where: { run_id: Number(run.id) } });
      const socialOk = recons.some((r) => r.deduct_kind === 'SOCIAL_MEDICAL' && r.status === 'MATCHED');
      const fundOk = recons.some((r) => r.deduct_kind === 'HOUSING_FUND' && r.status === 'MATCHED');
      if (!socialOk || !fundOk) {
        throw new BadRequestException('社保医疗与住房公积金银行扣款须全部核对无差额后，方可办理全月结算');
      }

      const gross = round2(Number(run.gross_total));
      const net = round2(Number(run.net_paid_total));
      const socialP = round2(Number(run.social_personal_total));
      const socialU = round2(Number(run.social_unit_total));
      const fundP = round2(Number(run.fund_personal_total));
      const fundU = round2(Number(run.fund_unit_total));
      const iit = round2(Number(run.iit_total));

      const y = Number(period.slice(0, 4));
      const m = Number(period.slice(5, 7));
      const lastDay = `${period}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
      const summary = `${period} 全月薪酬及社保公积金结算（记-005 模式）`;

      const lines: SystemVoucherLineInput[] = [
        { summary: `${period} 计提应发工资`, accountCode: '66020101', debit: gross, credit: 0 },
      ];
      if (socialU > 0) lines.push({ summary: `${period} 单位承担社保`, accountCode: '66020105', debit: socialU, credit: 0 });
      if (fundU > 0) lines.push({ summary: `${period} 单位承担公积金`, accountCode: '66020106', debit: fundU, credit: 0 });

      lines.push({ summary: `${period} 结转应付实发工资`, accountCode: '221101', debit: 0, credit: net });
      if (socialP > 0) lines.push({ summary: `${period} 个人代扣社保`, accountCode: '122102', debit: 0, credit: socialP });
      if (fundP > 0) lines.push({ summary: `${period} 个人代扣公积金`, accountCode: '122103', debit: 0, credit: fundP });
      if (iit > 0) lines.push({ summary: `${period} 个人代扣个税`, accountCode: '122104', debit: 0, credit: iit });
      if (socialU > 0) lines.push({ summary: `${period} 应付单位社保`, accountCode: '224103', debit: 0, credit: socialU });
      if (fundU > 0) lines.push({ summary: `${period} 应付单位公积金`, accountCode: '224104', debit: 0, credit: fundU });

      const vch = await this.voucherService.createSystemVoucher(em, {
        companyId,
        voucherDate: lastDay,
        voucherWord: '记',
        memo: summary,
        attachmentCount: 3,
        sourceType: 'PAYROLL',
        sourceId: `PAY005-${period}`,
        editableLines: 1,
        userId,
        lines,
      });

      run.status = 'SETTLED';
      run.settle_voucher_id = Number(vch.id);
      run.settled_at = new Date();
      await em.save(FinPayrollRun, run);
    });

    return (await this.getRunDetail(period))!;
  }

  async getOutputs(period: string): Promise<FinPayrollOutputsResult> {
    const companyId = this.cid();
    const detail = await this.getRunDetail(period);
    if (!detail) throw new NotFoundException(`未找到 ${period} 工资核算记录`);
    const company = await this.db.getRepository(CompanyProfile).findOne({
      where: { id: companyId },
      select: ['id', 'name'],
    });

    return {
      period,
      companyName: company?.name ?? '当前核算主体',
      payslips: detail.items.map((it) => ({
        empNo: it.emp_no,
        empName: it.emp_name,
        grossAmount: it.gross_amount,
        pensionPersonal: it.pension_personal,
        medicalPersonal: it.medical_personal,
        unemployPersonal: it.unemploy_personal,
        fundPersonal: it.fund_personal,
        iitAmount: it.iit_amount,
        netPaidAmount: it.net_paid_amount,
      })),
      costSheet: detail.items.map((it) => ({
        empNo: it.emp_no,
        empName: it.emp_name,
        grossAmount: it.gross_amount,
        socialUnitAmount: it.social_unit_amount,
        fundUnitAmount: it.fund_unit_amount,
        empTotalCost: it.emp_total_cost,
      })),
      iitSheet: detail.items.map((it) => ({
        empNo: it.emp_no,
        empName: it.emp_name,
        taxPeriod: it.tax_period || period,
        incomeAmount: it.gross_amount,
        pensionPersonal: it.pension_personal,
        medicalPersonal: it.medical_personal,
        unemployPersonal: it.unemploy_personal,
        fundPersonal: it.fund_personal,
        iitAmount: it.iit_amount,
      })),
    };
  }

  async exportOutputsXlsx(period: string): Promise<{ filename: string; buffer: Buffer }> {
    const data = await this.getOutputs(period);
    const outPath = join(tmpdir(), `payroll-${randomUUID()}.xlsx`);
    try {
      await new Promise<void>((resolve, reject) => {
        const child = execFile(
          invoicePython(),
          [join(__dirname, '../upload/export-payroll-outputs.py'), outPath],
          {
            timeout: 30000,
            maxBuffer: 10 * 1024 * 1024,
            env: { ...process.env, OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1' },
          },
          (err) => (err ? reject(err) : resolve()),
        );
        child.stdin?.write(JSON.stringify(data));
        child.stdin?.end();
      });
      const buffer = await readFile(outPath);
      return {
        filename: `薪酬三项法定成果_${period.replace('-', '')}.xlsx`,
        buffer,
      };
    } catch {
      throw new ServiceUnavailableException('导出薪酬三项成果失败，请稍后重试');
    } finally {
      await unlink(outPath).catch(() => undefined);
    }
  }
}
