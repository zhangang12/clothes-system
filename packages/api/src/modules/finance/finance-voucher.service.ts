import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import type {
  FinCounterpartyOption,
  FinCounterpartyType,
  FinVoucherItem,
  FinVoucherLineItem,
  FinVoucherListResult,
  FinVoucherStatus,
} from '@i9/types';
import { currentCompanyId } from '../../common/company-scope';
import { CompanyProfile } from '../company/company-profile.entity';
import { FinAccount } from './entities/fin-account.entity';
import { FinBankAccount } from './entities/fin-bank-account.entity';
import { FinOpeningBalance } from './entities/fin-opening-balance.entity';
import { FinPeriod } from './entities/fin-period.entity';
import { FinVoucher } from './entities/fin-voucher.entity';
import { FinVoucherLine } from './entities/fin-voucher-line.entity';
import { FinanceSetupService } from './finance-setup.service';
import { CreateVoucherDto, UpdateVoucherDto } from './dto/finance-voucher.dto';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function toCents(n: number | string | null | undefined): number {
  return Math.round(Number(n ?? 0) * 100);
}

function formatDateTime(d: Date | string | null | undefined): string | null {
  if (!d) return null;
  if (typeof d === 'string') return d;
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

export interface SystemVoucherLineInput {
  summary: string;
  accountCode: string;
  bankAccountId?: number | null;
  counterpartyType?: FinCounterpartyType;
  counterpartyId?: number | null;
  counterpartyName?: string | null;
  currency?: string;
  origAmount?: number;
  exchangeRate?: number | null;
  debit: number;
  credit: number;
  cashFlowCode?: string | null;
}

export interface SystemVoucherPayload {
  companyId: number;
  voucherDate: string;
  voucherWord?: string;
  memo: string;
  attachmentCount?: number;
  sourceType: string;
  sourceId: string;
  editableLines?: number;
  isTransfer?: number;
  reversedFromId?: number | null;
  status?: FinVoucherStatus;
  allowNegative?: boolean;
  userId: number;
  lines: SystemVoucherLineInput[];
}

export interface ListVouchersQuery {
  period?: string;
  status?: string;
  sourceType?: string;
  accountCode?: string;
  keyword?: string;
  page?: number;
  size?: number;
}

@Injectable()
export class FinanceVoucherService {
  constructor(
    private readonly db: DataSource,
    private readonly setupService: FinanceSetupService,
    @InjectRepository(FinVoucher) private readonly voucherRepo: Repository<FinVoucher>,
    @InjectRepository(FinVoucherLine) private readonly lineRepo: Repository<FinVoucherLine>,
    @InjectRepository(FinAccount) private readonly accountRepo: Repository<FinAccount>,
    @InjectRepository(FinBankAccount) private readonly bankRepo: Repository<FinBankAccount>,
  ) {}

  private cid(): number {
    return currentCompanyId();
  }

  private isPartyAccount(acct: FinAccount): boolean {
    if (acct.aux_type === 'CUSTOMER' || acct.aux_type === 'SUPPLIER') return true;
    return acct.code.startsWith('1122') || acct.code.startsWith('2202') || acct.code.startsWith('1123');
  }

  private async ensurePeriodOpen(em: EntityManager, companyId: number, period: string): Promise<void> {
    let row = await em.findOne(FinPeriod, { where: { company_id: companyId, period } });
    if (!row) {
      row = await em.save(FinPeriod, em.create(FinPeriod, { company_id: companyId, period, status: 'OPEN' }));
    }
    if (row.status === 'CLOSED') {
      throw new BadRequestException(`会计期间 ${period} 已结账，不允许新增、修改或记账凭证`);
    }
  }

  private async validateAndNormalizeLines(
    em: EntityManager,
    companyId: number,
    lines: SystemVoucherLineInput[],
    allowNegative = false,
  ): Promise<{
    debitTotalCents: number;
    creditTotalCents: number;
    normalized: Array<{
      lineNo: number;
      summary: string;
      accountCode: string;
      bankAccountId: number | null;
      counterpartyType: FinCounterpartyType;
      counterpartyId: number | null;
      counterpartyName: string | null;
      currency: string;
      origAmount: number;
      exchangeRate: number | null;
      debit: number;
      credit: number;
      cashFlowCode: string | null;
    }>;
  }> {
    if (!lines || lines.length < 2) {
      throw new BadRequestException('记账凭证至少包含两条分录行');
    }

    const accounts = await em.find(FinAccount, { where: { company_id: companyId } });
    const acctMap = new Map(accounts.map((a) => [a.code, a]));
    const banks = await em.find(FinBankAccount, { where: { company_id: companyId } });
    const bankByCode = new Map(banks.map((b) => [b.account_code, b]));

    let debitTotalCents = 0;
    let creditTotalCents = 0;

    const normalized = lines.map((raw, idx) => {
      const code = raw.accountCode.trim();
      const acct = acctMap.get(code);
      if (!acct) {
        throw new BadRequestException(`第 ${idx + 1} 行科目 ${code} 不存在`);
      }
      if (Number(acct.enabled) !== 1) {
        throw new BadRequestException(`第 ${idx + 1} 行科目 ${code}（${acct.name}）已停用`);
      }
      if (Number(acct.is_leaf) !== 1) {
        throw new BadRequestException(`第 ${idx + 1} 行科目 ${code}（${acct.name}）为上级科目，记账凭证只允许使用末级科目`);
      }

      const dCents = toCents(raw.debit);
      const cCents = toCents(raw.credit);
      if (!allowNegative && (dCents < 0 || cCents < 0)) {
        throw new BadRequestException(`第 ${idx + 1} 行借贷金额不允许为负数，冲销请使用红字冲销功能`);
      }
      if (dCents !== 0 && cCents !== 0) {
        throw new BadRequestException(`第 ${idx + 1} 行不可同时填写借方与贷方金额`);
      }
      if (dCents === 0 && cCents === 0) {
        throw new BadRequestException(`第 ${idx + 1} 行借方与贷方金额不可同时为零`);
      }

      const cpName = raw.counterpartyName?.trim() || null;
      let cpType: FinCounterpartyType = raw.counterpartyType ?? 'NONE';
      if (this.isPartyAccount(acct)) {
        if (!cpName) {
          throw new BadRequestException(`第 ${idx + 1} 行往来科目 ${code}（${acct.name}）必须选择或填写往来单位名称`);
        }
        if (cpType === 'NONE') {
          cpType = acct.code.startsWith('2202') || acct.code.startsWith('1123') ? 'SUPPLIER' : 'CUSTOMER';
        }
      }

      const cur = (raw.currency || 'CNY').toUpperCase();
      const baseCny = dCents !== 0 ? dCents / 100 : cCents / 100;
      let origAmount = baseCny;
      let exchangeRate: number | null = null;

      if (cur !== 'CNY') {
        origAmount = round2(Number(raw.origAmount ?? 0));
        exchangeRate = Number(raw.exchangeRate ?? 0);
        if (toCents(origAmount) === 0 || !Number.isFinite(exchangeRate) || exchangeRate <= 0) {
          throw new BadRequestException(`第 ${idx + 1} 行外币科目（${cur}）须填写原币金额与大于零的汇率`);
        }
        const convertedCents = toCents(origAmount * exchangeRate);
        if (Math.abs(convertedCents - toCents(baseCny)) > 2) {
          throw new BadRequestException(
            `第 ${idx + 1} 行外币折算金额核对不一致（原币 ${origAmount.toFixed(2)} × 汇率 ${exchangeRate} ≠ ${baseCny.toFixed(2)}）`,
          );
        }
      }

      const bankAcct = raw.bankAccountId != null
        ? Number(raw.bankAccountId)
        : bankByCode.get(code)
          ? Number(bankByCode.get(code)!.id)
          : null;

      debitTotalCents += dCents;
      creditTotalCents += cCents;

      return {
        lineNo: idx + 1,
        summary: raw.summary.trim() || '记账分录',
        accountCode: code,
        bankAccountId: bankAcct,
        counterpartyType: cpType,
        counterpartyId: raw.counterpartyId != null ? Number(raw.counterpartyId) : null,
        counterpartyName: cpName,
        currency: cur,
        origAmount: round2(origAmount),
        exchangeRate: exchangeRate != null ? exchangeRate : null,
        debit: dCents / 100,
        credit: cCents / 100,
        cashFlowCode: raw.cashFlowCode?.trim() || null,
      };
    });

    if (debitTotalCents !== creditTotalCents) {
      const diff = (Math.abs(debitTotalCents - creditTotalCents) / 100).toFixed(2);
      throw new BadRequestException(`借贷方合计不平衡，差额 ${diff} 元，请核对后再保存`);
    }
    if (!allowNegative && debitTotalCents <= 0) {
      throw new BadRequestException('凭证借贷合计金额必须大于零');
    }

    return { debitTotalCents, creditTotalCents, normalized };
  }

  /** 供银行、发票、退税、薪酬、报销模块复用的事务内生成凭证方法 */
  async createSystemVoucher(em: EntityManager, payload: SystemVoucherPayload): Promise<FinVoucher> {
    const period = payload.voucherDate.slice(0, 7);
    await this.ensurePeriodOpen(em, payload.companyId, period);

    const word = payload.voucherWord?.trim() || '记';
    const dup = await em.findOne(FinVoucher, {
      where: {
        company_id: payload.companyId,
        source_type: payload.sourceType,
        source_id: payload.sourceId,
      },
    });
    if (dup) {
      throw new ConflictException(`来源单据 ${payload.sourceType}/${payload.sourceId} 已生成凭证，请勿重复生成`);
    }

    const { debitTotalCents, creditTotalCents, normalized } = await this.validateAndNormalizeLines(
      em,
      payload.companyId,
      payload.lines,
      Boolean(payload.allowNegative),
    );

    const seqRows: Array<{ next_no: string | number }> = await em.query(
      `SELECT COALESCE(MAX(voucher_no), 0) + 1 AS next_no
       FROM fin_voucher
       WHERE company_id = ? AND period = ? AND voucher_word = ?
       FOR UPDATE`,
      [payload.companyId, period, word],
    );
    const nextNo = Number(seqRows?.[0]?.next_no ?? 1);
    const status = payload.status ?? 'DRAFT';

    const voucher = await em.save(
      FinVoucher,
      em.create(FinVoucher, {
        company_id: payload.companyId,
        period,
        voucher_word: word,
        voucher_no: nextNo,
        voucher_date: payload.voucherDate,
        memo: payload.memo.trim().slice(0, 160),
        attachment_count: Math.max(0, Number(payload.attachmentCount ?? 0)),
        source_type: payload.sourceType,
        source_id: payload.sourceId,
        debit_total: (debitTotalCents / 100).toFixed(2),
        credit_total: (creditTotalCents / 100).toFixed(2),
        status,
        editable_lines: payload.editableLines ?? 0,
        is_transfer: payload.isTransfer ?? 0,
        reversed_from_id: payload.reversedFromId ?? null,
        reverse_reason: null,
        created_by: payload.userId,
        posted_by: status === 'POSTED' ? payload.userId : null,
        posted_at: status === 'POSTED' ? new Date() : null,
      }),
    );

    const lineEntities = normalized.map((ln) =>
      em.create(FinVoucherLine, {
        voucher_id: Number(voucher.id),
        company_id: payload.companyId,
        period,
        line_no: ln.lineNo,
        summary: ln.summary,
        account_code: ln.accountCode,
        bank_account_id: ln.bankAccountId,
        counterparty_type: ln.counterpartyType,
        counterparty_id: ln.counterpartyId,
        counterparty_name: ln.counterpartyName,
        currency: ln.currency,
        orig_amount: ln.origAmount.toFixed(2),
        exchange_rate: ln.exchangeRate != null ? ln.exchangeRate.toFixed(6) : null,
        debit: ln.debit.toFixed(2),
        credit: ln.credit.toFixed(2),
        cash_flow_code: ln.cashFlowCode,
      }),
    );
    await em.save(FinVoucherLine, lineEntities);

    if (status === 'POSTED') {
      await this.lockOpeningBalances(em, payload.companyId, period);
    }
    return voucher;
  }

  private async lockOpeningBalances(em: EntityManager, companyId: number, period: string): Promise<void> {
    await em
      .createQueryBuilder()
      .update(FinOpeningBalance)
      .set({ locked: 1 })
      .where('company_id = :companyId AND period <= :period AND locked = 0', { companyId, period })
      .execute();
  }

  private async hydrateVouchers(companyId: number, vouchers: FinVoucher[]): Promise<FinVoucherItem[]> {
    if (vouchers.length === 0) return [];
    const vIds = vouchers.map((v) => Number(v.id));

    const [company, accounts, banks, allLines, users] = await Promise.all([
      this.db.getRepository(CompanyProfile).findOne({ where: { id: companyId }, select: ['id', 'name'] }),
      this.accountRepo.find({ where: { company_id: companyId } }),
      this.bankRepo.find({ where: { company_id: companyId } }),
      this.lineRepo.find({ where: { company_id: companyId, voucher_id: In(vIds) }, order: { line_no: 'ASC' } }),
      this.db.query(`SELECT id, COALESCE(NULLIF(real_name, ''), username) AS display_name FROM sys_user`),
    ]);

    const acctMap = new Map(accounts.map((a) => [a.code, a]));
    const bankMap = new Map(banks.map((b) => [Number(b.id), b.bank_name]));
    const userMap = new Map<number, string>();
    for (const u of users ?? []) {
      userMap.set(Number(u.id), String(u.display_name));
    }

    const linesByVch = new Map<number, FinVoucherLineItem[]>();
    for (const ln of allLines) {
      const vId = Number(ln.voucher_id);
      const acct = acctMap.get(ln.account_code);
      const item: FinVoucherLineItem = {
        id: Number(ln.id),
        voucher_id: vId,
        line_no: Number(ln.line_no),
        summary: ln.summary,
        account_code: ln.account_code,
        account_name: acct?.name ?? ln.account_code,
        account_aux_type: acct?.aux_type ?? 'NONE',
        bank_account_id: ln.bank_account_id != null ? Number(ln.bank_account_id) : null,
        bank_name: ln.bank_account_id != null ? (bankMap.get(Number(ln.bank_account_id)) ?? null) : null,
        counterparty_type: ln.counterparty_type,
        counterparty_id: ln.counterparty_id != null ? Number(ln.counterparty_id) : null,
        counterparty_name: ln.counterparty_name,
        currency: ln.currency,
        orig_amount: Number(ln.orig_amount ?? 0),
        exchange_rate: ln.exchange_rate != null ? Number(ln.exchange_rate) : null,
        debit: Number(ln.debit ?? 0),
        credit: Number(ln.credit ?? 0),
        cash_flow_code: ln.cash_flow_code,
      };
      const arr = linesByVch.get(vId) ?? [];
      arr.push(item);
      linesByVch.set(vId, arr);
    }

    return vouchers.map((v) => ({
      id: Number(v.id),
      company_id: Number(v.company_id),
      company_name: company?.name ?? '当前核算主体',
      period: v.period,
      voucher_word: v.voucher_word,
      voucher_no: Number(v.voucher_no),
      voucher_date: v.voucher_date,
      memo: v.memo,
      attachment_count: Number(v.attachment_count ?? 0),
      source_type: v.source_type,
      source_id: v.source_id,
      debit_total: Number(v.debit_total ?? 0),
      credit_total: Number(v.credit_total ?? 0),
      status: v.status,
      editable_lines: Number(v.editable_lines ?? 0),
      is_transfer: Number(v.is_transfer ?? 0),
      reversed_from_id: v.reversed_from_id != null ? Number(v.reversed_from_id) : null,
      reverse_reason: v.reverse_reason,
      created_by: v.created_by != null ? Number(v.created_by) : null,
      created_by_name: v.created_by != null ? (userMap.get(Number(v.created_by)) ?? null) : null,
      posted_by: v.posted_by != null ? Number(v.posted_by) : null,
      posted_by_name: v.posted_by != null ? (userMap.get(Number(v.posted_by)) ?? null) : null,
      posted_at: formatDateTime(v.posted_at),
      created_at: formatDateTime(v.created_at) ?? '',
      updated_at: formatDateTime(v.updated_at) ?? '',
      lines: linesByVch.get(Number(v.id)) ?? [],
    }));
  }

  async listVouchers(query: ListVouchersQuery): Promise<FinVoucherListResult> {
    const companyId = this.cid();
    await this.setupService.ensureInitialized(companyId);

    const period = query.period?.trim() || '';
    const page = Math.max(1, Number(query.page) || 1);
    const size = Math.min(200, Math.max(1, Number(query.size) || 30));

    const kpiParams: unknown[] = [companyId];
    const kpiWhere = period ? 'AND period = ?' : '';
    if (period) kpiParams.push(period);
    const kpiRows = await this.db.query(
      `SELECT COUNT(*) AS total_cnt,
              SUM(CASE WHEN status = 'DRAFT' THEN 1 ELSE 0 END) AS draft_cnt,
              SUM(CASE WHEN status = 'POSTED' THEN 1 ELSE 0 END) AS posted_cnt,
              SUM(CASE WHEN status = 'REVERSED' THEN 1 ELSE 0 END) AS reversed_cnt,
              SUM(CASE WHEN status IN ('POSTED','REVERSED') THEN debit_total ELSE 0 END) AS posted_debit
       FROM fin_voucher
       WHERE company_id = ? ${kpiWhere}`,
      kpiParams,
    );
    const kr = kpiRows?.[0] ?? {};

    const qb = this.voucherRepo.createQueryBuilder('v').where('v.company_id = :companyId', { companyId });
    if (period) qb.andWhere('v.period = :period', { period });
    if (query.status) qb.andWhere('v.status = :status', { status: query.status });
    if (query.sourceType) qb.andWhere('v.source_type = :sourceType', { sourceType: query.sourceType });
    if (query.accountCode?.trim()) {
      qb.andWhere(
        `EXISTS (SELECT 1 FROM fin_voucher_line l WHERE l.voucher_id = v.id AND l.account_code LIKE :ac)`,
        { ac: `${query.accountCode.trim()}%` },
      );
    }
    if (query.keyword?.trim()) {
      const kw = `%${query.keyword.trim()}%`;
      qb.andWhere(
        `(v.memo LIKE :kw OR CONCAT(v.voucher_word, '-', LPAD(v.voucher_no, 3, '0')) LIKE :kw OR EXISTS (
          SELECT 1 FROM fin_voucher_line l WHERE l.voucher_id = v.id AND (l.summary LIKE :kw OR l.counterparty_name LIKE :kw OR l.account_code LIKE :kw)
        ))`,
        { kw },
      );
    }
    qb.orderBy('v.period', 'DESC').addOrderBy('v.voucher_no', 'DESC');
    qb.skip((page - 1) * size).take(size);

    const [rows, total] = await qb.getManyAndCount();
    const items = await this.hydrateVouchers(companyId, rows);

    return {
      items,
      total,
      page,
      size,
      kpi: {
        totalCount: Number(kr.total_cnt ?? 0),
        draftCount: Number(kr.draft_cnt ?? 0),
        postedCount: Number(kr.posted_cnt ?? 0),
        reversedCount: Number(kr.reversed_cnt ?? 0),
        postedDebitTotal: round2(Number(kr.posted_debit ?? 0)),
      },
    };
  }

  async getVoucher(id: number): Promise<FinVoucherItem> {
    const companyId = this.cid();
    const vch = await this.voucherRepo.findOne({ where: { id, company_id: companyId } });
    if (!vch) throw new NotFoundException('未找到对应的记账凭证');
    const [hydrated] = await this.hydrateVouchers(companyId, [vch]);
    return hydrated;
  }

  async listCounterparties(keyword?: string): Promise<FinCounterpartyOption[]> {
    const kw = keyword?.trim() ?? '';
    const like = `%${kw}%`;
    const filterSql = kw ? 'AND (name LIKE ? OR short_name LIKE ? OR customer_no LIKE ?)' : '';
    const fFilterSql = kw ? 'AND (name LIKE ? OR short_name LIKE ? OR factory_no LIKE ?)' : '';
    const uFilterSql = kw ? 'AND (real_name LIKE ? OR username LIKE ?)' : '';

    const [customers, factories, employees] = await Promise.all([
      this.db.query(
        `SELECT id, customer_no AS code, name, short_name, currency
         FROM customer WHERE deleted = 0 AND status = 1 ${filterSql}
         ORDER BY name ASC LIMIT 60`,
        kw ? [like, like, like] : [],
      ),
      this.db.query(
        `SELECT id, factory_no AS code, name, short_name
         FROM factory WHERE deleted = 0 AND status = 1 ${fFilterSql}
         ORDER BY name ASC LIMIT 60`,
        kw ? [like, like, like] : [],
      ),
      this.db.query(
        `SELECT id, username AS code, COALESCE(NULLIF(real_name, ''), username) AS name
         FROM sys_user WHERE status = 1 ${uFilterSql}
         ORDER BY name ASC LIMIT 40`,
        kw ? [like, like] : [],
      ),
    ]);

    return [
      ...(customers ?? []).map((c: any) => ({
        type: 'CUSTOMER' as const,
        id: Number(c.id),
        code: String(c.code ?? ''),
        name: String(c.name),
        shortName: c.short_name ? String(c.short_name) : null,
        currency: String(c.currency ?? 'USD'),
      })),
      ...(factories ?? []).map((f: any) => ({
        type: 'SUPPLIER' as const,
        id: Number(f.id),
        code: String(f.code ?? ''),
        name: String(f.name),
        shortName: f.short_name ? String(f.short_name) : null,
        currency: 'CNY',
      })),
      ...(employees ?? []).map((u: any) => ({
        type: 'EMPLOYEE' as const,
        id: Number(u.id),
        code: String(u.code ?? ''),
        name: String(u.name),
        shortName: null,
        currency: 'CNY',
      })),
    ];
  }

  async createVoucher(dto: CreateVoucherDto, userId: number): Promise<FinVoucherItem> {
    const companyId = this.cid();
    await this.setupService.ensureInitialized(companyId);

    const createdId = await this.db.transaction(async (em) => {
      const vch = await this.createSystemVoucher(em, {
        companyId,
        voucherDate: dto.voucherDate,
        voucherWord: dto.voucherWord || '记',
        memo: dto.memo,
        attachmentCount: dto.attachmentCount ?? 0,
        sourceType: 'MANUAL',
        sourceId: `MAN-${randomUUID().slice(0, 18)}`,
        editableLines: 1,
        userId,
        lines: dto.lines,
      });
      return Number(vch.id);
    });
    return this.getVoucher(createdId);
  }

  async updateVoucher(id: number, dto: UpdateVoucherDto): Promise<FinVoucherItem> {
    const companyId = this.cid();
    await this.db.transaction(async (em) => {
      const vch = await em.findOne(FinVoucher, { where: { id, company_id: companyId } });
      if (!vch) throw new NotFoundException('未找到对应的记账凭证');
      if (vch.status !== 'DRAFT') {
        throw new BadRequestException('仅草稿状态凭证允许修改，已记账凭证请使用红字冲销');
      }

      const nextDate = dto.voucherDate ?? vch.voucher_date;
      const nextPeriod = nextDate.slice(0, 7);
      await this.ensurePeriodOpen(em, companyId, nextPeriod);

      const { debitTotalCents, creditTotalCents, normalized } = await this.validateAndNormalizeLines(
        em,
        companyId,
        dto.lines,
        false,
      );

      vch.voucher_date = nextDate;
      vch.period = nextPeriod;
      if (dto.memo !== undefined) vch.memo = dto.memo.trim().slice(0, 160);
      if (dto.attachmentCount !== undefined) vch.attachment_count = Math.max(0, Number(dto.attachmentCount));
      vch.debit_total = (debitTotalCents / 100).toFixed(2);
      vch.credit_total = (creditTotalCents / 100).toFixed(2);
      await em.save(FinVoucher, vch);

      await em.delete(FinVoucherLine, { voucher_id: Number(vch.id) });
      const lineEntities = normalized.map((ln) =>
        em.create(FinVoucherLine, {
          voucher_id: Number(vch.id),
          company_id: companyId,
          period: nextPeriod,
          line_no: ln.lineNo,
          summary: ln.summary,
          account_code: ln.accountCode,
          bank_account_id: ln.bankAccountId,
          counterparty_type: ln.counterpartyType,
          counterparty_id: ln.counterpartyId,
          counterparty_name: ln.counterpartyName,
          currency: ln.currency,
          orig_amount: ln.origAmount.toFixed(2),
          exchange_rate: ln.exchangeRate != null ? ln.exchangeRate.toFixed(6) : null,
          debit: ln.debit.toFixed(2),
          credit: ln.credit.toFixed(2),
          cash_flow_code: ln.cashFlowCode,
        }),
      );
      await em.save(FinVoucherLine, lineEntities);
    });

    return this.getVoucher(id);
  }

  async postVoucher(id: number, userId: number): Promise<FinVoucherItem> {
    await this.batchPost([id], userId);
    return this.getVoucher(id);
  }

  async batchPost(ids: number[], userId: number): Promise<{ postedCount: number }> {
    const companyId = this.cid();
    const uniqIds = [...new Set(ids.map(Number))];
    return this.db.transaction(async (em) => {
      const rows = await em.find(FinVoucher, { where: { company_id: companyId, id: In(uniqIds) } });
      if (rows.length === 0) throw new NotFoundException('未找到待审核记账的凭证');

      let postedCount = 0;
      const lockedPeriods = new Set<string>();
      for (const v of rows) {
        if (v.status !== 'DRAFT') continue;
        await this.ensurePeriodOpen(em, companyId, v.period);
        v.status = 'POSTED';
        v.posted_by = userId;
        v.posted_at = new Date();
        await em.save(FinVoucher, v);
        lockedPeriods.add(v.period);
        postedCount++;
      }

      if (postedCount === 0) {
        throw new BadRequestException('所选凭证均已记账或已红冲');
      }
      for (const p of lockedPeriods) {
        await this.lockOpeningBalances(em, companyId, p);
      }
      return { postedCount };
    });
  }

  async reverseVoucher(id: number, reason: string, userId: number): Promise<{
    original: FinVoucherItem;
    reversal: FinVoucherItem;
    correction: FinVoucherItem;
  }> {
    const companyId = this.cid();
    const cleanReason = reason?.trim();
    if (!cleanReason) throw new BadRequestException('红字冲销须填写冲销原因');

    const ids = await this.db.transaction(async (em) => {
      const orig = await em.findOne(FinVoucher, { where: { id, company_id: companyId } });
      if (!orig) throw new NotFoundException('未找到对应的记账凭证');
      if (orig.status !== 'POSTED') {
        throw new BadRequestException('仅已记账凭证允许办理红字冲销');
      }
      await this.ensurePeriodOpen(em, companyId, orig.period);

      const origLines = await em.find(FinVoucherLine, {
        where: { voucher_id: Number(orig.id), company_id: companyId },
        order: { line_no: 'ASC' },
      });

      orig.status = 'REVERSED';
      orig.reverse_reason = cleanReason;
      await em.save(FinVoucher, orig);

      const origLabel = `${orig.voucher_word}-${String(orig.voucher_no).padStart(3, '0')}`;
      const revLines: SystemVoucherLineInput[] = origLines.map((ln) => ({
        summary: `红字冲销 ${origLabel}：${ln.summary}`.slice(0, 160),
        accountCode: ln.account_code,
        bankAccountId: ln.bank_account_id != null ? Number(ln.bank_account_id) : null,
        counterpartyType: ln.counterparty_type,
        counterpartyId: ln.counterparty_id != null ? Number(ln.counterparty_id) : null,
        counterpartyName: ln.counterparty_name,
        currency: ln.currency,
        origAmount: -Number(ln.orig_amount ?? 0),
        exchangeRate: ln.exchange_rate != null ? Number(ln.exchange_rate) : null,
        debit: -Number(ln.debit ?? 0),
        credit: -Number(ln.credit ?? 0),
        cashFlowCode: ln.cash_flow_code,
      }));

      const reversal = await this.createSystemVoucher(em, {
        companyId,
        voucherDate: orig.voucher_date,
        voucherWord: orig.voucher_word,
        memo: `红字冲销 ${origLabel}（${cleanReason}）`.slice(0, 160),
        attachmentCount: 0,
        sourceType: 'REVERSE',
        sourceId: `REV-${orig.id}`,
        editableLines: 0,
        reversedFromId: Number(orig.id),
        status: 'POSTED',
        allowNegative: true,
        userId,
        lines: revLines,
      });

      const corLines: SystemVoucherLineInput[] = origLines.map((ln) => ({
        summary: `更正 ${origLabel}：${ln.summary}`.slice(0, 160),
        accountCode: ln.account_code,
        bankAccountId: ln.bank_account_id != null ? Number(ln.bank_account_id) : null,
        counterpartyType: ln.counterparty_type,
        counterpartyId: ln.counterparty_id != null ? Number(ln.counterparty_id) : null,
        counterpartyName: ln.counterparty_name,
        currency: ln.currency,
        origAmount: Number(ln.orig_amount ?? 0),
        exchangeRate: ln.exchange_rate != null ? Number(ln.exchange_rate) : null,
        debit: Number(ln.debit ?? 0),
        credit: Number(ln.credit ?? 0),
        cashFlowCode: ln.cash_flow_code,
      }));

      const correction = await this.createSystemVoucher(em, {
        companyId,
        voucherDate: orig.voucher_date,
        voucherWord: orig.voucher_word,
        memo: `更正 ${origLabel}：${orig.memo}`.slice(0, 160),
        attachmentCount: Number(orig.attachment_count ?? 0),
        sourceType: 'CORRECT',
        sourceId: `COR-${orig.id}`,
        editableLines: 1,
        reversedFromId: Number(orig.id),
        status: 'DRAFT',
        userId,
        lines: corLines,
      });

      return {
        origId: Number(orig.id),
        revId: Number(reversal.id),
        corId: Number(correction.id),
      };
    });

    const [original, reversal, correction] = await Promise.all([
      this.getVoucher(ids.origId),
      this.getVoucher(ids.revId),
      this.getVoucher(ids.corId),
    ]);
    return { original, reversal, correction };
  }

  async deleteDraftVoucher(id: number): Promise<void> {
    const companyId = this.cid();
    await this.db.transaction(async (em) => {
      const vch = await em.findOne(FinVoucher, { where: { id, company_id: companyId } });
      if (!vch) throw new NotFoundException('未找到对应的记账凭证');
      if (vch.status !== 'DRAFT') {
        throw new BadRequestException('仅草稿状态凭证允许删除，已记账凭证请使用红字冲销');
      }
      if (!['MANUAL', 'CORRECT'].includes(vch.source_type)) {
        throw new BadRequestException('该草稿由业务单据生成，请前往对应业务页面撤销核销');
      }
      await em.delete(FinVoucherLine, { voucher_id: Number(vch.id) });
      await em.delete(FinVoucher, { id: Number(vch.id) });
    });
  }
}
