import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'crypto';
import { DataSource, Repository } from 'typeorm';
import type {
  FinAccountCategory,
  FinAccountItem,
  FinBankAccountItem,
  FinDashboardOverview,
  FinOpeningBalanceSummary,
} from '@i9/types';
import { currentCompanyId } from '../../common/company-scope';
import { CompanyProfile } from '../company/company-profile.entity';
import { FinAccount } from './entities/fin-account.entity';
import { FinBankAccount } from './entities/fin-bank-account.entity';
import { FinOpeningBalance } from './entities/fin-opening-balance.entity';
import { FinPeriod } from './entities/fin-period.entity';
import { PRESET_BANK_ACCOUNTS, PRESET_FIN_ACCOUNTS } from './finance-presets';
import {
  CreateFinAccountDto,
  CreateFinBankAccountDto,
  SaveOpeningBalancesDto,
  UpdateFinBankAccountDto,
} from './dto/finance-setup.dto';

function toCents(val: number | string | null | undefined): number {
  return Math.round(Number(val ?? 0) * 100);
}

function maskAccountNo(raw?: string | null): string | null {
  const s = (raw ?? '').replace(/\s+/g, '');
  if (!s) return null;
  if (s.length <= 8) return `****${s.slice(-4)}`;
  return `${s.slice(0, 4)} **** **** ${s.slice(-4)}`;
}

function hashAccountNo(raw?: string | null): string | null {
  const s = (raw ?? '').replace(/\s+/g, '').toUpperCase();
  if (!s) return null;
  return createHash('sha256').update(s).digest('hex');
}

function currentYearMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

@Injectable()
export class FinanceSetupService {
  constructor(
    private readonly db: DataSource,
    @InjectRepository(FinAccount) private readonly accountRepo: Repository<FinAccount>,
    @InjectRepository(FinBankAccount) private readonly bankRepo: Repository<FinBankAccount>,
    @InjectRepository(FinPeriod) private readonly periodRepo: Repository<FinPeriod>,
    @InjectRepository(FinOpeningBalance) private readonly openRepo: Repository<FinOpeningBalance>,
  ) {}

  private cid(): number {
    return currentCompanyId();
  }

  /** 首次访问主体账套时，初始化标准末级科目、默认银行账户及当月会计期间 */
  async ensureInitialized(companyId = this.cid()): Promise<void> {
    const existingCount = await this.accountRepo.count({ where: { company_id: companyId } });
    if (existingCount > 0) return;

    await this.db.transaction(async (em) => {
      const check = await em.count(FinAccount, { where: { company_id: companyId } });
      if (check > 0) return;

      const acctRows = PRESET_FIN_ACCOUNTS.map((a) =>
        em.create(FinAccount, {
          company_id: companyId,
          code: a.code,
          name: a.name,
          parent_code: a.parent_code,
          category: a.category,
          normal_dir: a.normal_dir,
          is_leaf: a.is_leaf,
          aux_type: a.aux_type,
          currency_mode: a.currency_mode,
          is_preset: 1,
          enabled: 1,
          remark: a.remark ?? null,
        }),
      );
      await em.save(FinAccount, acctRows);

      const bankRows = PRESET_BANK_ACCOUNTS.map((b) =>
        em.create(FinBankAccount, {
          company_id: companyId,
          account_code: b.account_code,
          bank_name: b.bank_name,
          account_no_masked: null,
          account_no_hash: null,
          currency: b.currency,
          parser_format: b.parser_format,
          purpose: b.purpose,
          is_preset: 1,
          enabled: 1,
          created_by: null,
        }),
      );
      await em.save(FinBankAccount, bankRows);

      const period = currentYearMonth();
      const existsPeriod = await em.findOne(FinPeriod, { where: { company_id: companyId, period } });
      if (!existsPeriod) {
        await em.save(
          FinPeriod,
          em.create(FinPeriod, { company_id: companyId, period, status: 'OPEN' }),
        );
      }
    });
  }

  async listAccounts(category?: FinAccountCategory): Promise<FinAccountItem[]> {
    const companyId = this.cid();
    await this.ensureInitialized(companyId);
    const where: Record<string, unknown> = { company_id: companyId };
    if (category) where.category = category;
    const rows = await this.accountRepo.find({ where, order: { code: 'ASC' } });
    return rows.map((r) => ({
      ...r,
      id: Number(r.id),
      company_id: Number(r.company_id),
      is_leaf: Number(r.is_leaf),
      is_preset: Number(r.is_preset),
      enabled: Number(r.enabled),
    }));
  }

  async createAccount(dto: CreateFinAccountDto): Promise<FinAccountItem> {
    const companyId = this.cid();
    await this.ensureInitialized(companyId);

    if (dto.code === '122105') {
      throw new BadRequestException('系统不单独设立 122105 科目，出口退税认证进项请统一计入「222102 待抵扣进项税」核算');
    }
    if (!dto.code.startsWith(dto.parentCode) || dto.code === dto.parentCode) {
      throw new BadRequestException('下级科目编码必须以上级科目编码为前缀');
    }

    const parent = await this.accountRepo.findOne({ where: { company_id: companyId, code: dto.parentCode } });
    if (!parent) {
      throw new BadRequestException(`未找到上级科目 ${dto.parentCode}`);
    }
    const dup = await this.accountRepo.findOne({ where: { company_id: companyId, code: dto.code } });
    if (dup) {
      throw new ConflictException(`科目编码 ${dto.code} 已存在`);
    }

    return this.db.transaction(async (em) => {
      if (parent.is_leaf === 1) {
        await em.update(FinAccount, { id: parent.id }, { is_leaf: 0 });
      }
      const created = await em.save(
        FinAccount,
        em.create(FinAccount, {
          company_id: companyId,
          code: dto.code.trim(),
          name: dto.name.trim(),
          parent_code: dto.parentCode,
          category: dto.category,
          normal_dir: dto.normalDir,
          is_leaf: 1,
          aux_type: dto.auxType ?? 'NONE',
          currency_mode: (dto.currencyMode || 'CNY').toUpperCase(),
          is_preset: 0,
          enabled: 1,
          remark: dto.remark?.trim() || null,
        }),
      );
      return {
        ...created,
        id: Number(created.id),
        company_id: Number(created.company_id),
        is_leaf: Number(created.is_leaf),
        is_preset: Number(created.is_preset),
        enabled: Number(created.enabled),
      };
    });
  }

  async listBankAccounts(period = currentYearMonth()): Promise<FinBankAccountItem[]> {
    const companyId = this.cid();
    await this.ensureInitialized(companyId);
    const banks = await this.bankRepo.find({ where: { company_id: companyId }, order: { account_code: 'ASC' } });
    const opens = await this.openRepo.find({
      where: { company_id: companyId, period },
    });
    const openByCode = new Map<string, FinOpeningBalance>();
    for (const o of opens) {
      if (o.account_code.startsWith('1002')) openByCode.set(o.account_code, o);
    }

    return banks.map((b) => {
      const ob = openByCode.get(b.account_code);
      return {
        id: Number(b.id),
        company_id: Number(b.company_id),
        account_code: b.account_code,
        bank_name: b.bank_name,
        account_no_masked: b.account_no_masked,
        currency: b.currency,
        parser_format: b.parser_format,
        purpose: b.purpose,
        is_preset: Number(b.is_preset),
        enabled: Number(b.enabled),
        opening_debit: ob ? Number(ob.debit) : 0,
        opening_credit: ob ? Number(ob.credit) : 0,
        opening_orig_debit: ob ? Number(ob.orig_debit) : 0,
        opening_orig_credit: ob ? Number(ob.orig_credit) : 0,
        opening_rate: ob?.open_rate != null ? Number(ob.open_rate) : null,
      };
    });
  }

  async createBankAccount(dto: CreateFinBankAccountDto, userId: number): Promise<FinBankAccountItem> {
    const companyId = this.cid();
    await this.ensureInitialized(companyId);

    const code = dto.accountCode.trim();
    const cur = dto.currency.toUpperCase();
    const dupBank = await this.bankRepo.findOne({ where: { company_id: companyId, account_code: code } });
    const dupAcct = await this.accountRepo.findOne({ where: { company_id: companyId, code } });
    if (dupBank || dupAcct) {
      throw new ConflictException(`银行末级科目代码 ${code} 已存在`);
    }

    const parentCode = cur === 'CNY' ? '100201' : '100202';
    const created = await this.db.transaction(async (em) => {
      const bank = await em.save(
        FinBankAccount,
        em.create(FinBankAccount, {
          company_id: companyId,
          account_code: code,
          bank_name: dto.bankName.trim(),
          account_no_masked: maskAccountNo(dto.accountNo),
          account_no_hash: hashAccountNo(dto.accountNo),
          currency: cur,
          parser_format: dto.parserFormat,
          purpose: dto.purpose?.trim() || '自定义新增银行账户',
          is_preset: 0,
          enabled: 1,
          created_by: userId,
        }),
      );

      await em.save(
        FinAccount,
        em.create(FinAccount, {
          company_id: companyId,
          code,
          name: dto.bankName.trim(),
          parent_code: parentCode,
          category: 'ASSET',
          normal_dir: 'DEBIT',
          is_leaf: 1,
          aux_type: 'BANK',
          currency_mode: cur,
          is_preset: 0,
          enabled: 1,
          remark: dto.purpose?.trim() || '自定义新增银行账户',
        }),
      );

      const openingAmt = Number(dto.openingBalance ?? 0);
      if (openingAmt > 0) {
        const period = currentYearMonth();
        const isFx = cur !== 'CNY';
        const rate = isFx ? Number(dto.openingRate || 7) : null;
        const cnyAmt = isFx && rate ? Math.round(openingAmt * rate * 100) / 100 : openingAmt;
        await em.save(
          FinOpeningBalance,
          em.create(FinOpeningBalance, {
            company_id: companyId,
            period,
            account_code: code,
            bank_account_id: Number(bank.id),
            counterparty_type: 'NONE',
            counterparty_id: null,
            counterparty_name: null,
            currency: cur,
            orig_debit: openingAmt.toFixed(2),
            orig_credit: '0.00',
            open_rate: rate != null ? rate.toFixed(6) : null,
            debit: cnyAmt.toFixed(2),
            credit: '0.00',
            locked: 0,
            updated_by: userId,
          }),
        );
      }

      return bank;
    });

    const list = await this.listBankAccounts();
    return list.find((b) => b.id === Number(created.id))!;
  }

  async updateBankAccount(id: number, dto: UpdateFinBankAccountDto): Promise<FinBankAccountItem> {
    const companyId = this.cid();
    const bank = await this.bankRepo.findOne({ where: { id, company_id: companyId } });
    if (!bank) throw new NotFoundException('未找到对应银行账户');

    await this.db.transaction(async (em) => {
      if (dto.bankName !== undefined) bank.bank_name = dto.bankName.trim();
      if (dto.accountNo !== undefined) {
        bank.account_no_masked = maskAccountNo(dto.accountNo);
        bank.account_no_hash = hashAccountNo(dto.accountNo);
      }
      if (dto.parserFormat !== undefined) bank.parser_format = dto.parserFormat;
      if (dto.purpose !== undefined) bank.purpose = dto.purpose.trim() || null;
      if (dto.enabled !== undefined) bank.enabled = dto.enabled;
      await em.save(FinBankAccount, bank);

      if (dto.bankName !== undefined || dto.enabled !== undefined) {
        await em.update(
          FinAccount,
          { company_id: companyId, code: bank.account_code },
          {
            ...(dto.bankName !== undefined ? { name: bank.bank_name } : {}),
            ...(dto.enabled !== undefined ? { enabled: dto.enabled } : {}),
          },
        );
      }
    });

    const list = await this.listBankAccounts();
    return list.find((b) => b.id === Number(id))!;
  }

  async listOpeningBalances(period = currentYearMonth()): Promise<FinOpeningBalanceSummary> {
    const companyId = this.cid();
    await this.ensureInitialized(companyId);

    const accounts = await this.accountRepo.find({
      where: { company_id: companyId, is_leaf: 1, enabled: 1 },
      order: { code: 'ASC' },
    });
    const saved = await this.openRepo.find({ where: { company_id: companyId, period } });
    const savedByCode = new Map<string, FinOpeningBalance[]>();
    for (const s of saved) {
      const arr = savedByCode.get(s.account_code) ?? [];
      arr.push(s);
      savedByCode.set(s.account_code, arr);
    }
    const locked = saved.some((s) => Number(s.locked) === 1);

    const items = accounts
      .filter((a) => a.category !== 'PL')
      .flatMap((a) => {
        const rows = savedByCode.get(a.code);
        if (rows?.length) {
          return rows.map((r) => ({
            id: Number(r.id),
            period: r.period,
            account_code: r.account_code,
            account_name: a.name,
            category: a.category,
            normal_dir: a.normal_dir,
            aux_type: a.aux_type,
            bank_account_id: r.bank_account_id != null ? Number(r.bank_account_id) : null,
            counterparty_type: r.counterparty_type,
            counterparty_id: r.counterparty_id != null ? Number(r.counterparty_id) : null,
            counterparty_name: r.counterparty_name,
            currency: r.currency,
            orig_debit: Number(r.orig_debit),
            orig_credit: Number(r.orig_credit),
            open_rate: r.open_rate != null ? Number(r.open_rate) : null,
            debit: Number(r.debit),
            credit: Number(r.credit),
            locked: Number(r.locked),
          }));
        }
        return [
          {
            period,
            account_code: a.code,
            account_name: a.name,
            category: a.category,
            normal_dir: a.normal_dir,
            aux_type: a.aux_type,
            bank_account_id: null,
            counterparty_type: 'NONE',
            counterparty_id: null,
            counterparty_name: null,
            currency: a.currency_mode,
            orig_debit: 0,
            orig_credit: 0,
            open_rate: a.currency_mode !== 'CNY' ? 7 : null,
            debit: 0,
            credit: 0,
            locked: locked ? 1 : 0,
          },
        ];
      });

    const totalDebitCents = items.reduce((s, r) => s + toCents(r.debit), 0);
    const totalCreditCents = items.reduce((s, r) => s + toCents(r.credit), 0);
    const diffCents = totalDebitCents - totalCreditCents;

    return {
      period,
      locked,
      totalDebit: totalDebitCents / 100,
      totalCredit: totalCreditCents / 100,
      diff: diffCents / 100,
      balanced: diffCents === 0,
      items,
    };
  }

  async saveOpeningBalances(dto: SaveOpeningBalancesDto, userId: number): Promise<FinOpeningBalanceSummary> {
    const companyId = this.cid();
    await this.ensureInitialized(companyId);

    const existingLocked = await this.openRepo.count({
      where: { company_id: companyId, period: dto.period, locked: 1 },
    });
    if (existingLocked > 0) {
      throw new BadRequestException('该会计期间期初余额已锁定（已存在记账凭证），不允许修改');
    }

    const leafAccounts = await this.accountRepo.find({
      where: { company_id: companyId, is_leaf: 1 },
    });
    const leafMap = new Map(leafAccounts.map((a) => [a.code, a]));

    let totalDebitCents = 0;
    let totalCreditCents = 0;
    for (const line of dto.items) {
      const acct = leafMap.get(line.accountCode);
      if (!acct) {
        throw new BadRequestException(`科目 ${line.accountCode} 不是有效末级科目，期初余额只允许录入末级科目`);
      }
      if (line.debit > 0 && line.credit > 0) {
        throw new BadRequestException(`科目 ${line.accountCode} 不允许同时填写借方与贷方期初余额`);
      }
      totalDebitCents += toCents(line.debit);
      totalCreditCents += toCents(line.credit);
    }

    if (totalDebitCents !== totalCreditCents) {
      const diff = (Math.abs(totalDebitCents - totalCreditCents) / 100).toFixed(2);
      throw new BadRequestException(`期初借贷不平衡，差额 ${diff} 元，请核对后再保存`);
    }

    await this.db.transaction(async (em) => {
      await em.delete(FinOpeningBalance, { company_id: companyId, period: dto.period });
      const nonZero = dto.items.filter(
        (l) => toCents(l.debit) > 0 || toCents(l.credit) > 0 || toCents(l.origDebit) > 0 || toCents(l.origCredit) > 0,
      );
      if (nonZero.length > 0) {
        const entities = nonZero.map((l) =>
          em.create(FinOpeningBalance, {
            company_id: companyId,
            period: dto.period,
            account_code: l.accountCode,
            bank_account_id: l.bankAccountId ?? null,
            counterparty_type: l.counterpartyType ?? 'NONE',
            counterparty_id: l.counterpartyId ?? null,
            counterparty_name: l.counterpartyName?.trim() || null,
            currency: (l.currency || leafMap.get(l.accountCode)?.currency_mode || 'CNY').toUpperCase(),
            orig_debit: l.origDebit.toFixed(2),
            orig_credit: l.origCredit.toFixed(2),
            open_rate: l.openRate != null ? l.openRate.toFixed(6) : null,
            debit: l.debit.toFixed(2),
            credit: l.credit.toFixed(2),
            locked: 0,
            updated_by: userId,
          }),
        );
        await em.save(FinOpeningBalance, entities);
      }
    });

    return this.listOpeningBalances(dto.period);
  }

  async getDashboardOverview(period = currentYearMonth()): Promise<FinDashboardOverview> {
    const companyId = this.cid();
    await this.ensureInitialized(companyId);

    const [company, accounts, banks, openSummary, periodRow] = await Promise.all([
      this.db.getRepository(CompanyProfile).findOne({ where: { id: companyId }, select: ['id', 'name'] }),
      this.accountRepo.find({ where: { company_id: companyId, enabled: 1 } }),
      this.listBankAccounts(period),
      this.listOpeningBalances(period),
      this.periodRepo.findOne({ where: { company_id: companyId, period } }),
    ]);

    const countQuery = async (sql: string, params: unknown[]): Promise<number> => {
      try {
        const rows = await this.db.query(sql, params);
        return Number(rows?.[0]?.cnt ?? 0);
      } catch {
        return 0;
      }
    };

    const [bankUnmatched, voucherDrafts, reimbPending, refundBatches] = await Promise.all([
      countQuery(`SELECT COUNT(*) AS cnt FROM fin_bank_statement WHERE company_id = ? AND match_status <> 'MATCHED'`, [companyId]),
      countQuery(`SELECT COUNT(*) AS cnt FROM fin_voucher WHERE company_id = ? AND status = 'DRAFT'`, [companyId]),
      countQuery(`SELECT COUNT(*) AS cnt FROM fin_reimbursement WHERE company_id = ? AND status IN ('SUBMITTED','APPROVED')`, [companyId]),
      countQuery(`SELECT COUNT(*) AS cnt FROM fin_refund_filing_batch WHERE company_id = ?`, [companyId]),
    ]);
    const [voucherPosted, taxInvoiceTotal] = await Promise.all([
      countQuery(`SELECT COUNT(*) AS cnt FROM fin_voucher WHERE company_id = ? AND status = 'POSTED'`, [companyId]),
      countQuery(`SELECT COUNT(*) AS cnt FROM fin_tax_invoice WHERE company_id = ?`, [companyId]),
    ]);

    const bankTotalCents = banks.reduce((s, b) => s + toCents(b.opening_debit) - toCents(b.opening_credit), 0);

    return {
      companyId,
      companyName: company?.name ?? '当前主体',
      period,
      periodStatus: periodRow?.status ?? 'OPEN',
      accountCount: accounts.length,
      leafAccountCount: accounts.filter((a) => Number(a.is_leaf) === 1).length,
      bankAccountCount: banks.length,
      openingBalanced: openSummary.balanced,
      openingLocked: openSummary.locked,
      openingDebitTotal: openSummary.totalDebit,
      openingCreditTotal: openSummary.totalCredit,
      bankTotalCny: bankTotalCents / 100,
      bankAccounts: banks,
      pendingCounts: {
        bankUnmatched,
        voucherDrafts,
        reimbPending,
        refundBatches,
      },
      steps: [
        { code: '01', title: '银行流水对账', desc: '导入银行对账单、出纳核对与外币汇率登记', route: '/finance/bank', status: bankUnmatched > 0 ? 'active' : 'pending', metric: bankUnmatched > 0 ? `待核销 ${bankUnmatched} 笔` : '待导入流水' },
        { code: '02', title: '发票与进项抵扣', desc: '导入取得发票去重、导出 22 列抵扣勾选清单', route: '/finance/invoice', status: taxInvoiceTotal > 0 ? 'active' : 'pending', metric: taxInvoiceTotal > 0 ? `在册 ${taxInvoiceTotal} 张` : '待导入发票' },
        { code: '03', title: '出口退税核销', desc: '核准申报批次尾差比对、退税到账核销与年末暂估', route: '/finance/invoice?tab=refund', status: refundBatches > 0 ? 'active' : 'pending', metric: refundBatches > 0 ? `已登记 ${refundBatches} 批` : '待导入申报表' },
        { code: '04', title: '工资与员工报销', desc: '先登记实发工资、扣款核平后结算及报销付款入账', route: '/finance/wage', status: reimbPending > 0 ? 'active' : 'pending', metric: reimbPending > 0 ? `报销待办 ${reimbPending} 单` : '按月办理' },
        { code: '05', title: '凭证审核与账簿', desc: '记账凭证审核打印、总账明细账与复币外币账簿', route: '/finance/voucher', status: voucherDrafts > 0 ? 'active' : voucherPosted > 0 ? 'done' : 'pending', metric: voucherDrafts > 0 ? `草稿 ${voucherDrafts} 张` : voucherPosted > 0 ? `已记账 ${voucherPosted} 张` : '待填制凭证' },
        { code: '06', title: '月末结账与报表', desc: '结账前核查、损益结转与税务财务报表导出', route: '/finance/close', status: periodRow?.status === 'CLOSED' ? 'done' : 'pending', metric: periodRow?.status === 'CLOSED' ? '已结账' : '待结账' },
      ],
    };
  }
}
