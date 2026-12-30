import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { execFile } from 'node:child_process';
import { unlink } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { promisify } from 'node:util';
import { DataSource, In, Repository } from 'typeorm';
import {
  FIN_BANK_BIZ_LABEL,
  type FinBankBizKind,
  type FinBankCardStat,
  type FinBankDispatchLogItem,
  type FinBankDispatchStatus,
  type FinBankImportPreview,
  type FinBankImportRowPreview,
  type FinBankMatchStatus,
  type FinBankParserFormat,
  type FinBankStatementItem,
  type FinBankStatementListResult,
  type FinVoucherItem,
} from '@i9/types';
import { currentCompanyId } from '../../common/company-scope';
import { FileService } from '../../common/services/file.service';
import { BankRefundStatement } from '../export-tax/bank-refund-statement.entity';
import { workbookFilename } from '../export-tax/tax-workbook';
import { invoicePython } from '../upload/invoice-ocr';
import { FinBankAccount } from './entities/fin-bank-account.entity';
import { FinBankDispatchLog } from './entities/fin-bank-dispatch-log.entity';
import { FinBankStatement } from './entities/fin-bank-statement.entity';
import { FinOpeningBalance } from './entities/fin-opening-balance.entity';
import { FinVoucher } from './entities/fin-voucher.entity';
import { FinVoucherLine } from './entities/fin-voucher-line.entity';
import { FinanceSetupService } from './finance-setup.service';
import { FinanceVoucherService, type SystemVoucherLineInput } from './finance-voucher.service';
import {
  ConfirmBankImportDto,
  DispatchBankStatementsDto,
  MatchBankStatementDto,
  ReturnBankStatementDto,
} from './dto/finance-bank.dto';

const execFileAsync = promisify(execFile);

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function toCents(n: number | string | null | undefined): number {
  return Math.round(Number(n ?? 0) * 100);
}

function stmtKey(serialNo: string, direction: string, amount: number): string {
  return `${serialNo}|${direction}|${round2(amount).toFixed(2)}`;
}

function formatDateTime(d: Date | string | null | undefined): string | null {
  if (!d) return null;
  if (typeof d === 'string') return d;
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

function currentPeriod(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export interface ListBankStatementsQuery {
  period?: string;
  bankAccountId?: number;
  bizKind?: string;
  dispatchStatus?: string;
  matchStatus?: string;
  keyword?: string;
  page?: number;
  size?: number;
}

@Injectable()
export class FinanceBankService {
  constructor(
    private readonly db: DataSource,
    private readonly files: FileService,
    private readonly setupService: FinanceSetupService,
    private readonly voucherService: FinanceVoucherService,
    @InjectRepository(FinBankAccount) private readonly bankRepo: Repository<FinBankAccount>,
    @InjectRepository(FinBankStatement) private readonly stmtRepo: Repository<FinBankStatement>,
    @InjectRepository(FinBankDispatchLog) private readonly logRepo: Repository<FinBankDispatchLog>,
    @InjectRepository(FinVoucher) private readonly voucherRepo: Repository<FinVoucher>,
    @InjectRepository(BankRefundStatement) private readonly refundRepo: Repository<BankRefundStatement>,
  ) {}

  private cid(): number {
    return currentCompanyId();
  }

  async listStatements(query: ListBankStatementsQuery): Promise<FinBankStatementListResult> {
    const companyId = this.cid();
    await this.setupService.ensureInitialized(companyId);

    const period = query.period?.trim() || '';
    const page = Math.max(1, Number(query.page) || 1);
    const size = Math.min(200, Math.max(1, Number(query.size) || 50));

    const banks = await this.bankRepo.find({
      where: { company_id: companyId, enabled: 1 },
      order: { account_code: 'ASC' },
    });
    const bankById = new Map(banks.map((b) => [Number(b.id), b]));

    const openPeriod = period || currentPeriod();
    const opens = await this.db.getRepository(FinOpeningBalance).find({
      where: { company_id: companyId, period: openPeriod },
    });
    const openByBankCode = new Map<string, FinOpeningBalance>();
    for (const o of opens) {
      if (o.account_code.startsWith('1002')) openByBankCode.set(o.account_code, o);
    }

    const statParams: unknown[] = [companyId];
    const statWhere = period ? 'AND DATE_FORMAT(tx_date, "%Y-%m") = ?' : '';
    if (period) statParams.push(period);

    const rawBankAgg: Array<{
      bank_account_id: string | number;
      cnt: string | number;
      unmatched_cnt: string | number;
      pushed_cnt: string | number;
      in_sum: string | number;
      out_sum: string | number;
    }> = await this.db.query(
      `SELECT bank_account_id,
              COUNT(*) AS cnt,
              SUM(CASE WHEN match_status <> 'MATCHED' THEN 1 ELSE 0 END) AS unmatched_cnt,
              SUM(CASE WHEN dispatch_status = 'PUSHED' THEN 1 ELSE 0 END) AS pushed_cnt,
              SUM(CASE WHEN direction = 'IN' THEN amount ELSE 0 END) AS in_sum,
              SUM(CASE WHEN direction = 'OUT' THEN amount ELSE 0 END) AS out_sum
       FROM fin_bank_statement
       WHERE company_id = ? ${statWhere}
       GROUP BY bank_account_id`,
      statParams,
    );
    const aggByBank = new Map<number, (typeof rawBankAgg)[number]>();
    for (const r of rawBankAgg) {
      aggByBank.set(Number(r.bank_account_id), r);
    }

    const bankStats: FinBankCardStat[] = banks.map((b) => {
      const ob = openByBankCode.get(b.account_code);
      const agg = aggByBank.get(Number(b.id));
      const openCny = ob ? Number(ob.debit) - Number(ob.credit) : 0;
      const openOrig = ob ? Number(ob.orig_debit) - Number(ob.orig_credit) : 0;
      const netFlow = agg ? Number(agg.in_sum ?? 0) - Number(agg.out_sum ?? 0) : 0;
      const isFx = b.currency !== 'CNY';
      const openRate = ob?.open_rate != null ? Number(ob.open_rate) : isFx ? 7 : 1;
      const currentOrig = round2(openOrig + netFlow);
      const currentCny = isFx ? round2(openCny + netFlow * openRate) : round2(openCny + netFlow);

      return {
        id: Number(b.id),
        account_code: b.account_code,
        bank_name: b.bank_name,
        account_no_masked: b.account_no_masked,
        currency: b.currency,
        parser_format: b.parser_format,
        purpose: b.purpose,
        opening_cny: round2(openCny),
        opening_orig: round2(openOrig),
        current_cny: currentCny,
        current_orig: isFx ? currentOrig : currentCny,
        statement_count: Number(agg?.cnt ?? 0),
        unmatched_count: Number(agg?.unmatched_cnt ?? 0),
        pushed_count: Number(agg?.pushed_cnt ?? 0),
      };
    });

    const sumParams: unknown[] = [companyId];
    let sumCond = 'company_id = ?';
    if (period) {
      sumCond += ' AND DATE_FORMAT(tx_date, "%Y-%m") = ?';
      sumParams.push(period);
    }
    if (query.bankAccountId) {
      sumCond += ' AND bank_account_id = ?';
      sumParams.push(Number(query.bankAccountId));
    }
    const rawSum = await this.db.query(
      `SELECT COUNT(*) AS total_cnt,
              SUM(CASE WHEN match_status = 'MATCHED' THEN 1 ELSE 0 END) AS matched_cnt,
              SUM(CASE WHEN match_status <> 'MATCHED' THEN 1 ELSE 0 END) AS unmatched_cnt,
              SUM(CASE WHEN dispatch_status = 'PUSHED' THEN 1 ELSE 0 END) AS pushed_cnt,
              SUM(CASE WHEN dispatch_status = 'RETURNED' THEN 1 ELSE 0 END) AS returned_cnt
       FROM fin_bank_statement
       WHERE ${sumCond}`,
      sumParams,
    );
    const sRow = rawSum?.[0] ?? {};

    const qb = this.stmtRepo.createQueryBuilder('s').where('s.company_id = :companyId', { companyId });
    if (period) qb.andWhere('DATE_FORMAT(s.tx_date, "%Y-%m") = :period', { period });
    if (query.bankAccountId) qb.andWhere('s.bank_account_id = :bankAccountId', { bankAccountId: Number(query.bankAccountId) });
    if (query.bizKind) qb.andWhere('s.biz_kind = :bizKind', { bizKind: query.bizKind });
    if (query.dispatchStatus) {
      qb.andWhere('s.dispatch_status = :dispatchStatus', { dispatchStatus: query.dispatchStatus as FinBankDispatchStatus });
    }
    if (query.matchStatus) {
      qb.andWhere('s.match_status = :matchStatus', { matchStatus: query.matchStatus as FinBankMatchStatus });
    }
    if (query.keyword?.trim()) {
      const kw = `%${query.keyword.trim()}%`;
      qb.andWhere('(s.counterparty_name LIKE :kw OR s.summary LIKE :kw OR s.serial_no LIKE :kw)', { kw });
    }

    qb.orderBy('s.tx_date', 'DESC').addOrderBy('s.id', 'DESC');
    qb.skip((page - 1) * size).take(size);
    const [rows, total] = await qb.getManyAndCount();

    const voucherIds = [...new Set(rows.map((r) => (r.voucher_id != null ? Number(r.voucher_id) : 0)).filter((v) => v > 0))];
    const voucherMap = new Map<number, FinVoucher>();
    if (voucherIds.length > 0) {
      const vs = await this.voucherRepo.find({ where: { company_id: companyId, id: In(voucherIds) } });
      for (const v of vs) voucherMap.set(Number(v.id), v);
    }

    const items: FinBankStatementItem[] = rows.map((r) => {
      const bk = bankById.get(Number(r.bank_account_id));
      const vch = r.voucher_id != null ? voucherMap.get(Number(r.voucher_id)) : undefined;
      return {
        id: Number(r.id),
        company_id: Number(r.company_id),
        bank_account_id: Number(r.bank_account_id),
        bank_name: bk?.bank_name ?? '未命名账户',
        bank_account_code: bk?.account_code ?? '',
        tx_date: r.tx_date,
        tx_time: formatDateTime(r.tx_time),
        serial_no: r.serial_no,
        direction: r.direction,
        amount: Number(r.amount),
        currency: r.currency,
        balance_after: r.balance_after != null ? Number(r.balance_after) : null,
        counterparty_name: r.counterparty_name,
        counterparty_account: r.counterparty_account,
        summary: r.summary,
        biz_kind: r.biz_kind,
        fx_pair_key: r.fx_pair_key,
        fx_rate: r.fx_rate != null ? Number(r.fx_rate) : null,
        fx_rate_source: r.fx_rate_source,
        dispatch_status: r.dispatch_status,
        match_status: r.match_status,
        voucher_id: r.voucher_id != null ? Number(r.voucher_id) : null,
        voucher_word: vch?.voucher_word ?? null,
        voucher_no: vch != null ? Number(vch.voucher_no) : null,
        voucher_status: vch?.status ?? null,
        source_file: r.source_file,
        imported_by: r.imported_by != null ? Number(r.imported_by) : null,
        imported_at: formatDateTime(r.imported_at) ?? '',
      };
    });

    return {
      items,
      total,
      page,
      size,
      bankStats,
      summary: {
        totalCount: Number(sRow.total_cnt ?? 0),
        matchedCount: Number(sRow.matched_cnt ?? 0),
        unmatchedCount: Number(sRow.unmatched_cnt ?? 0),
        pushedCount: Number(sRow.pushed_cnt ?? 0),
        returnedCount: Number(sRow.returned_cnt ?? 0),
      },
    };
  }

  async previewImport(
    file: Express.Multer.File | undefined,
    bankAccountId: number,
    formatOverride?: string,
  ): Promise<FinBankImportPreview> {
    const companyId = this.cid();
    const bank = await this.bankRepo.findOne({ where: { id: bankAccountId, company_id: companyId } });
    if (!bank) throw new NotFoundException('未找到指定的银行账户');
    if (!file?.path) throw new BadRequestException('请选择待导入的银行对账单文件');

    try {
      const ext = extname(file.path).toLowerCase();
      if (!['.xlsx', '.xls', '.csv'].includes(ext)) {
        throw new BadRequestException('仅支持 .xlsx、.xls 或 .csv 格式的银行对账单文件');
      }
      if (ext !== '.csv' && ext !== this.files.detectExt(file.path)) {
        throw new BadRequestException('文件实际格式与扩展名不一致，请上传网银导出的原始文件');
      }
      const filename = workbookFilename(file.originalname);
      const hint = formatOverride && ['NJCB', 'CMBC', 'NBCB', 'GENERIC'].includes(formatOverride)
        ? formatOverride
        : 'AUTO';

      let parsed: {
        error?: string;
        detectedFormat?: FinBankParserFormat;
        detectedAccountNo?: string | null;
        rows?: Array<{
          rowNo: number;
          txDate: string;
          txTime: string | null;
          serialNo: string;
          direction: 'IN' | 'OUT';
          amount: number;
          balanceAfter: number | null;
          counterpartyName: string | null;
          counterpartyAccount: string | null;
          summary: string | null;
          bizKind: FinBankBizKind;
          fxPairKey: string | null;
        }>;
      };
      try {
        const { stdout } = await execFileAsync(
          invoicePython(),
          [join(__dirname, '../upload/bank-statement-general.py'), file.path, hint],
          {
            timeout: 60000,
            maxBuffer: 64 * 1024 * 1024,
            env: { ...process.env, OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1' },
          },
        );
        parsed = JSON.parse(stdout);
      } catch {
        throw new ServiceUnavailableException('银行流水读取服务异常，请稍后重试');
      }

      if (parsed.error) throw new BadRequestException(parsed.error);
      const rawRows = parsed.rows ?? [];
      if (rawRows.length === 0) {
        throw new BadRequestException('未读取到有效流水记录，请核对文件内容');
      }

      const serials = [...new Set(rawRows.map((r) => r.serialNo))];
      const existingKeys = new Set<string>();
      for (let i = 0; i < serials.length; i += 400) {
        const slice = serials.slice(i, i + 400);
        const existed = await this.stmtRepo.find({
          where: {
            company_id: companyId,
            bank_account_id: Number(bank.id),
            serial_no: In(slice),
          },
          select: ['serial_no', 'direction', 'amount'],
        });
        for (const e of existed) {
          existingKeys.add(stmtKey(e.serial_no, e.direction, Number(e.amount)));
        }
      }

      const seenInFile = new Set<string>();
      const rows: FinBankImportRowPreview[] = rawRows.map((r) => {
        const key = stmtKey(r.serialNo, r.direction, r.amount);
        const isDuplicate = existingKeys.has(key) || seenInFile.has(key);
        seenInFile.add(key);
        return { ...r, isDuplicate };
      });

      const duplicateCount = rows.filter((r) => r.isDuplicate).length;
      const taxRefundCount = rows.filter((r) => !r.isDuplicate && r.bizKind === 'TAX_REFUND' && r.direction === 'IN').length;

      return {
        filename,
        bankAccountId: Number(bank.id),
        bankName: bank.bank_name,
        currency: bank.currency,
        detectedFormat: parsed.detectedFormat ?? 'GENERIC',
        detectedAccountNo: parsed.detectedAccountNo ?? null,
        totalCount: rows.length,
        newCount: rows.length - duplicateCount,
        duplicateCount,
        taxRefundCount,
        rows,
      };
    } finally {
      await unlink(file.path).catch(() => undefined);
    }
  }

  async confirmImport(dto: ConfirmBankImportDto, userId: number): Promise<{
    insertedCount: number;
    skippedDuplicateCount: number;
    bridgedRefundCount: number;
  }> {
    const companyId = this.cid();
    const bank = await this.bankRepo.findOne({ where: { id: dto.bankAccountId, company_id: companyId } });
    if (!bank) throw new NotFoundException('未找到指定的银行账户');

    return this.db.transaction(async (em) => {
      const serials = [...new Set(dto.rows.map((r) => r.serialNo))];
      const existingKeys = new Set<string>();
      for (let i = 0; i < serials.length; i += 400) {
        const slice = serials.slice(i, i + 400);
        const existed = await em.find(FinBankStatement, {
          where: { company_id: companyId, bank_account_id: Number(bank.id), serial_no: In(slice) },
          select: ['serial_no', 'direction', 'amount'],
        });
        for (const e of existed) {
          existingKeys.add(stmtKey(e.serial_no, e.direction, Number(e.amount)));
        }
      }

      let insertedCount = 0;
      let skippedDuplicateCount = 0;
      let bridgedRefundCount = 0;

      for (const r of dto.rows) {
        const key = stmtKey(r.serialNo, r.direction, r.amount);
        if (existingKeys.has(key)) {
          skippedDuplicateCount++;
          continue;
        }
        existingKeys.add(key);

        const txTime = r.txTime ? new Date(r.txTime.replace(' ', 'T')) : null;
        const saved = await em.save(
          FinBankStatement,
          em.create(FinBankStatement, {
            company_id: companyId,
            bank_account_id: Number(bank.id),
            tx_date: r.txDate,
            tx_time: txTime && !Number.isNaN(txTime.getTime()) ? txTime : null,
            serial_no: r.serialNo,
            direction: r.direction,
            amount: round2(r.amount).toFixed(2),
            currency: bank.currency,
            balance_after: r.balanceAfter != null ? round2(r.balanceAfter).toFixed(2) : null,
            counterparty_name: r.counterpartyName?.trim() || null,
            counterparty_account: r.counterpartyAccount?.trim() || null,
            summary: r.summary?.trim() || null,
            biz_kind: r.bizKind,
            fx_pair_key: r.fxPairKey ?? null,
            fx_rate: null,
            fx_rate_source: 'NONE',
            dispatch_status: 'UNPUSHED',
            match_status: 'UNMATCHED',
            voucher_id: null,
            source_file: dto.filename,
            imported_by: userId,
          }),
        );
        insertedCount++;

        // 电子退库流入自动桥接至存量 bank_refund_statement，避免在出口退税页重复导入
        if (r.bizKind === 'TAX_REFUND' && r.direction === 'IN') {
          const dupByFin = await em.findOne(BankRefundStatement, {
            where: { fin_statement_id: Number(saved.id) },
          });
          const dupBySerial = await em.findOne(BankRefundStatement, {
            where: { company_id: companyId, bank_serial_no: r.serialNo },
          });
          if (!dupByFin && !dupBySerial) {
            const refundTime = txTime && !Number.isNaN(txTime.getTime()) ? txTime : new Date(`${r.txDate}T00:00:00`);
            await em.save(
              BankRefundStatement,
              em.create(BankRefundStatement, {
                company_id: companyId,
                bank_serial_no: r.serialNo,
                tx_time: refundTime,
                tx_date: r.txDate,
                summary: r.summary?.slice(0, 100) || '国库电子退库',
                credit_amount: round2(r.amount),
                counterparty_name: r.counterpartyName?.slice(0, 200) || null,
                counterparty_account: r.counterpartyAccount?.slice(0, 100) || null,
                counterparty_bank: bank.bank_name,
                remark: r.summary?.slice(0, 500) || null,
                fin_statement_id: Number(saved.id),
                allocated_amount: 0,
                match_status: 'UNMATCHED',
                source_values: {
                  来源: '财务银行流水自动桥接',
                  开户银行: bank.bank_name,
                  交易日期: r.txDate,
                  银行流水号: r.serialNo,
                  贷方发生额: round2(r.amount).toFixed(2),
                  对方户名: r.counterpartyName ?? '',
                  摘要: r.summary ?? '',
                },
                source_file: dto.filename,
                imported_by: userId,
              }),
            );
            bridgedRefundCount++;
          }
        }
      }

      return { insertedCount, skippedDuplicateCount, bridgedRefundCount };
    });
  }

  async dispatchStatements(dto: DispatchBankStatementsDto, userId: number): Promise<{ pushedCount: number }> {
    const companyId = this.cid();
    const ids = [...new Set(dto.statementIds.map(Number))];
    return this.db.transaction(async (em) => {
      const rows = await em.find(FinBankStatement, {
        where: { company_id: companyId, id: In(ids) },
      });
      if (rows.length === 0) throw new NotFoundException('未找到待推送的银行流水');
      let pushedCount = 0;
      for (const s of rows) {
        if (s.match_status === 'MATCHED') continue;
        s.dispatch_status = 'PUSHED';
        await em.save(FinBankStatement, s);
        await em.save(
          FinBankDispatchLog,
          em.create(FinBankDispatchLog, {
            company_id: companyId,
            statement_id: Number(s.id),
            action: 'PUSH',
            operator_id: userId,
            target_user_id: dto.targetUserId ?? null,
            remark: dto.remark?.trim() || '推送至出纳核对',
          }),
        );
        pushedCount++;
      }
      if (pushedCount === 0) {
        throw new BadRequestException('所选流水均已完成核销，无需重复推送');
      }
      return { pushedCount };
    });
  }

  async returnStatement(id: number, dto: ReturnBankStatementDto, userId: number): Promise<void> {
    const companyId = this.cid();
    const reason = dto.reason?.trim();
    if (!reason) throw new BadRequestException('退回流水须填写退回原因');

    await this.db.transaction(async (em) => {
      const stmt = await em.findOne(FinBankStatement, { where: { id, company_id: companyId } });
      if (!stmt) throw new NotFoundException('未找到对应的银行流水');
      if (stmt.match_status === 'MATCHED') {
        throw new BadRequestException('该流水已核销生成凭证，如需退回请先撤销核销');
      }
      stmt.dispatch_status = 'RETURNED';
      await em.save(FinBankStatement, stmt);
      await em.save(
        FinBankDispatchLog,
        em.create(FinBankDispatchLog, {
          company_id: companyId,
          statement_id: Number(stmt.id),
          action: 'RETURN',
          operator_id: userId,
          target_user_id: null,
          remark: reason,
        }),
      );
    });
  }

  async matchStatement(id: number, dto: MatchBankStatementDto, userId: number): Promise<FinVoucherItem> {
    const companyId = this.cid();
    const voucherId = await this.db.transaction(async (em) => {
      const stmt = await em.findOne(FinBankStatement, { where: { id, company_id: companyId } });
      if (!stmt) throw new NotFoundException('未找到对应的银行流水');
      if (stmt.match_status === 'MATCHED' && stmt.voucher_id) {
        throw new ConflictException('该银行流水已核销并生成凭证，请勿重复核销');
      }
      const bank = await em.findOne(FinBankAccount, {
        where: { id: stmt.bank_account_id, company_id: companyId },
      });
      if (!bank) throw new NotFoundException('未找到对应银行账户信息');

      const isFx = stmt.currency !== 'CNY';
      const origAmount = round2(Number(stmt.amount));
      const rate = isFx ? Number(dto.fxRate ?? 0) : 1;
      if (isFx && (!Number.isFinite(rate) || rate <= 0)) {
        throw new BadRequestException('外币银行流水核销须填写大于零的记账汇率');
      }
      const feeOrig = stmt.direction === 'IN' && isFx ? round2(Number(dto.feeOrigAmount ?? 0)) : 0;
      const bankCny = isFx ? round2(origAmount * rate) : origAmount;
      const feeCny = feeOrig > 0 ? round2(feeOrig * rate) : 0;
      const grossOrig = round2(origAmount + feeOrig);
      const grossCny = round2(bankCny + feeCny);

      const bizLabel = FIN_BANK_BIZ_LABEL[stmt.biz_kind as FinBankBizKind] ?? '银行收付';
      const lineSummary = dto.summary?.trim() || stmt.summary?.trim() || `${bizLabel}（${stmt.counterparty_name ?? bank.bank_name}）`;

      const lines: SystemVoucherLineInput[] = [];
      if (stmt.direction === 'IN') {
        lines.push({
          summary: lineSummary,
          accountCode: bank.account_code,
          bankAccountId: Number(bank.id),
          counterpartyType: 'NONE',
          currency: stmt.currency,
          origAmount,
          exchangeRate: isFx ? rate : null,
          debit: bankCny,
          credit: 0,
        });
        if (feeCny > 0) {
          lines.push({
            summary: `${lineSummary}（扣付银行手续费）`,
            accountCode: dto.feeAccountCode?.trim() || '660303',
            counterpartyType: 'NONE',
            currency: 'CNY',
            origAmount: feeCny,
            exchangeRate: null,
            debit: feeCny,
            credit: 0,
          });
        }
        lines.push({
          summary: lineSummary,
          accountCode: dto.offsetAccountCode,
          counterpartyType: dto.counterpartyType ?? 'NONE',
          counterpartyId: dto.counterpartyId ?? null,
          counterpartyName: dto.counterpartyName?.trim() || stmt.counterparty_name || null,
          currency: isFx && dto.offsetAccountCode === '112202' ? stmt.currency : 'CNY',
          origAmount: isFx && dto.offsetAccountCode === '112202' ? grossOrig : grossCny,
          exchangeRate: isFx && dto.offsetAccountCode === '112202' ? rate : null,
          debit: 0,
          credit: grossCny,
        });
      } else {
        lines.push({
          summary: lineSummary,
          accountCode: dto.offsetAccountCode,
          counterpartyType: dto.counterpartyType ?? 'NONE',
          counterpartyId: dto.counterpartyId ?? null,
          counterpartyName: dto.counterpartyName?.trim() || stmt.counterparty_name || null,
          currency: isFx && dto.offsetAccountCode === '112202' ? stmt.currency : 'CNY',
          origAmount: isFx && dto.offsetAccountCode === '112202' ? origAmount : bankCny,
          exchangeRate: isFx && dto.offsetAccountCode === '112202' ? rate : null,
          debit: bankCny,
          credit: 0,
        });
        lines.push({
          summary: lineSummary,
          accountCode: bank.account_code,
          bankAccountId: Number(bank.id),
          counterpartyType: 'NONE',
          currency: stmt.currency,
          origAmount,
          exchangeRate: isFx ? rate : null,
          debit: 0,
          credit: bankCny,
        });
      }

      const vch = await this.voucherService.createSystemVoucher(em, {
        companyId,
        voucherDate: stmt.tx_date,
        voucherWord: '记',
        memo: lineSummary.slice(0, 160),
        attachmentCount: 1,
        sourceType: 'BANK_STMT',
        sourceId: `BK-${stmt.id}`,
        editableLines: 0,
        userId,
        lines,
      });

      stmt.match_status = 'MATCHED';
      stmt.dispatch_status = 'DONE';
      stmt.voucher_id = Number(vch.id);
      if (isFx) {
        stmt.fx_rate = rate.toFixed(6);
        stmt.fx_rate_source = dto.fxRateSource && dto.fxRateSource !== 'NONE' ? dto.fxRateSource : 'MANUAL';
      }
      await em.save(FinBankStatement, stmt);

      await em.save(
        FinBankDispatchLog,
        em.create(FinBankDispatchLog, {
          company_id: companyId,
          statement_id: Number(stmt.id),
          action: 'MATCH',
          operator_id: userId,
          target_user_id: null,
          remark: `核销生成 ${vch.voucher_word}-${String(vch.voucher_no).padStart(3, '0')}（${(toCents(bankCny) / 100).toFixed(2)} 元）`,
        }),
      );

      return Number(vch.id);
    });

    return this.voucherService.getVoucher(voucherId);
  }

  async unmatchStatement(id: number, userId: number): Promise<void> {
    const companyId = this.cid();
    await this.db.transaction(async (em) => {
      const stmt = await em.findOne(FinBankStatement, { where: { id, company_id: companyId } });
      if (!stmt) throw new NotFoundException('未找到对应的银行流水');
      if (stmt.match_status !== 'MATCHED' || !stmt.voucher_id) {
        throw new BadRequestException('该银行流水尚未核销');
      }
      const vch = await em.findOne(FinVoucher, {
        where: { id: stmt.voucher_id, company_id: companyId },
      });
      if (vch && vch.status !== 'DRAFT') {
        throw new BadRequestException('关联凭证已记账，不可直接撤销核销，请前往会计凭证页办理红字冲销');
      }
      if (vch) {
        await em.delete(FinVoucherLine, { voucher_id: Number(vch.id) });
        await em.delete(FinVoucher, { id: Number(vch.id) });
      }
      stmt.match_status = 'UNMATCHED';
      stmt.dispatch_status = 'UNPUSHED';
      stmt.voucher_id = null;
      await em.save(FinBankStatement, stmt);
      await em.save(
        FinBankDispatchLog,
        em.create(FinBankDispatchLog, {
          company_id: companyId,
          statement_id: Number(stmt.id),
          action: 'UNMATCH',
          operator_id: userId,
          target_user_id: null,
          remark: '撤销核销并移除未记账草稿凭证',
        }),
      );
    });
  }

  async getDispatchLogs(statementId: number): Promise<FinBankDispatchLogItem[]> {
    const companyId = this.cid();
    const stmt = await this.stmtRepo.findOne({ where: { id: statementId, company_id: companyId } });
    if (!stmt) throw new NotFoundException('未找到对应的银行流水');

    const rows: Array<{
      id: string | number;
      statement_id: string | number;
      action: 'PUSH' | 'RETURN' | 'MATCH' | 'UNMATCH';
      operator_id: string | number;
      operator_name: string | null;
      target_user_id: string | number | null;
      remark: string | null;
      created_at: Date | string;
    }> = await this.db.query(
      `SELECT l.id, l.statement_id, l.action, l.operator_id,
              COALESCE(NULLIF(u.real_name, ''), u.username) AS operator_name,
              l.target_user_id, l.remark, l.created_at
       FROM fin_bank_dispatch_log l
       LEFT JOIN sys_user u ON u.id = l.operator_id
       WHERE l.company_id = ? AND l.statement_id = ?
       ORDER BY l.id DESC`,
      [companyId, statementId],
    );
    return rows.map((r) => ({
      id: Number(r.id),
      statement_id: Number(r.statement_id),
      action: r.action,
      operator_id: Number(r.operator_id),
      operator_name: r.operator_name,
      target_user_id: r.target_user_id != null ? Number(r.target_user_id) : null,
      remark: r.remark,
      created_at: formatDateTime(r.created_at) ?? '',
    }));
  }
}
