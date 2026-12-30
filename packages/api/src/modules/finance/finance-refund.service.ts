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
import type {
  FinRefundConfirmPreview,
  FinRefundConfirmRowPreview,
  FinRefundFilingBatchItem,
  FinRefundFilingLineItem,
  FinVoucherItem,
  FinYearEndAccrualPreview,
} from '@i9/types';
import { currentCompanyId } from '../../common/company-scope';
import { FileService } from '../../common/services/file.service';
import { CompanyProfile } from '../company/company-profile.entity';
import { pairRefundFilingMultiBatch } from '../export-tax/tax-refund-filing-workbook';
import { readExcelRows, workbookFilename } from '../export-tax/tax-workbook';
import { invoicePython } from '../upload/invoice-ocr';
import { FinBankAccount } from './entities/fin-bank-account.entity';
import { FinBankDispatchLog } from './entities/fin-bank-dispatch-log.entity';
import { FinBankStatement } from './entities/fin-bank-statement.entity';
import { FinRefundFilingBatch } from './entities/fin-refund-filing-batch.entity';
import { FinRefundFilingLine } from './entities/fin-refund-filing-line.entity';
import { FinTaxInvoice } from './entities/fin-tax-invoice.entity';
import { FinVoucher } from './entities/fin-voucher.entity';
import { FinanceSetupService } from './finance-setup.service';
import { FinanceVoucherService, type SystemVoucherLineInput } from './finance-voucher.service';
import { ConfirmRefundSheetDto, MatchRefundBatchCashDto, YearEndAccrualDto } from './dto/finance-refund.dto';

const execFileAsync = promisify(execFile);

const REFUND_CENT_TOL = 0.1;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function formatDateTime(d: Date | string | null | undefined): string {
  if (!d) return '';
  if (typeof d === 'string') return d;
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

@Injectable()
export class FinanceRefundService {
  constructor(
    private readonly db: DataSource,
    private readonly files: FileService,
    private readonly setupService: FinanceSetupService,
    private readonly voucherService: FinanceVoucherService,
    @InjectRepository(FinTaxInvoice) private readonly invRepo: Repository<FinTaxInvoice>,
    @InjectRepository(FinRefundFilingBatch) private readonly batchRepo: Repository<FinRefundFilingBatch>,
    @InjectRepository(FinRefundFilingLine) private readonly lineRepo: Repository<FinRefundFilingLine>,
    @InjectRepository(FinBankStatement) private readonly stmtRepo: Repository<FinBankStatement>,
    @InjectRepository(FinBankAccount) private readonly bankRepo: Repository<FinBankAccount>,
    @InjectRepository(FinVoucher) private readonly voucherRepo: Repository<FinVoucher>,
  ) {}

  private cid(): number {
    return currentCompanyId();
  }

  /** Q-18：预览《出口退税用途确认发票明细》（专票类 15 列 + 缴款书类 6 列） */
  async previewRefundConfirmSheet(file: Express.Multer.File | undefined): Promise<FinRefundConfirmPreview> {
    const companyId = this.cid();
    if (!file?.path) throw new BadRequestException('请选择《出口退税用途确认发票明细》文件');

    try {
      const ext = extname(file.path).toLowerCase();
      if (!['.xlsx', '.xls'].includes(ext) || ext !== this.files.detectExt(file.path)) {
        throw new BadRequestException('请上传 .xlsx 或 .xls 格式的原始税务文件');
      }
      const filename = workbookFilename(file.originalname);
      let parsed: { error?: string; detectedPeriod?: string | null; rows?: any[] };
      try {
        const { stdout } = await execFileAsync(
          invoicePython(),
          [join(__dirname, '../upload/tax-invoice-general.py'), file.path, 'refund_confirm'],
          {
            timeout: 60000,
            maxBuffer: 64 * 1024 * 1024,
            env: { ...process.env, OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1' },
          },
        );
        parsed = JSON.parse(stdout);
      } catch {
        throw new ServiceUnavailableException('退税勾选确认表读取失败，请稍后重试');
      }
      if (parsed.error) throw new BadRequestException(parsed.error);

      const rawRows = parsed.rows ?? [];
      const existInvs = await this.invRepo.find({ where: { company_id: companyId } });
      const existMap = new Map(existInvs.map((x) => [x.invoice_no, x]));

      const rows: FinRefundConfirmRowPreview[] = rawRows.map((r) => ({
        ...r,
        matchedTaxInvoiceId: existMap.get(r.invoiceNo) ? Number(existMap.get(r.invoiceNo)!.id) : null,
      }));
      const riskCount = rows.filter((r) => /异常|作废|红冲|风险/.test(`${r.invoiceStatus ?? ''} ${r.riskLevel ?? ''}`)).length;

      return {
        filename,
        detectedPeriod: parsed.detectedPeriod ?? null,
        specialCount: rows.filter((r) => r.kind === 'SPECIAL').length,
        customsCount: rows.filter((r) => r.kind === 'CUSTOMS').length,
        riskCount,
        totalTax: round2(rows.reduce((s, r) => s + Number(r.taxAmount ?? 0), 0)),
        rows,
      };
    } finally {
      await unlink(file.path).catch(() => undefined);
    }
  }

  async confirmRefundSheet(dto: ConfirmRefundSheetDto): Promise<{ updatedCount: number; createdCount: number }> {
    const companyId = this.cid();
    return this.db.transaction(async (em) => {
      let updatedCount = 0;
      let createdCount = 0;
      for (const r of dto.rows) {
        const isAbnormal = /异常|作废|红冲/.test(r.invoiceStatus || '');
        const exist = await em.findOne(FinTaxInvoice, { where: { company_id: companyId, invoice_no: r.invoiceNo } });
        if (exist) {
          exist.usage_type = isAbnormal ? 'ABNORMAL' : 'REFUND';
          exist.refund_confirmed_period = dto.period;
          exist.deduct_tick_flag = 0; // 严禁再进入进项抵扣勾选表
          await em.save(FinTaxInvoice, exist);
          updatedCount++;
        } else {
          await em.save(
            FinTaxInvoice,
            em.create(FinTaxInvoice, {
              company_id: companyId,
              invoice_no: r.invoiceNo,
              invoice_code: r.invoiceCode ?? null,
              paper_no: r.paperNo ?? null,
              is_digital: /^\d{20}$/.test(r.invoiceNo) ? 1 : 0,
              issue_date: r.issueDate || `${dto.period}-01`,
              seller_name: r.sellerName ?? null,
              seller_tax_no: r.sellerTaxNo ?? null,
              amount: round2(r.amount).toFixed(2),
              tax_amount: round2(r.taxAmount).toFixed(2),
              effective_tax_amount: round2(r.taxAmount).toFixed(2),
              total_amount: round2(r.amount + r.taxAmount).toFixed(2),
              invoice_type: r.kind === 'CUSTOMS' ? '海关进口增值税专用缴款书' : '数电发票（增值税专用发票）',
              invoice_status: r.invoiceStatus || '正常',
              usage_type: isAbnormal ? 'ABNORMAL' : 'REFUND',
              deduct_rule_class: 0,
              deduct_tick_flag: 0,
              refund_confirmed_period: dto.period,
              import_source_flags: { sourceFile: dto.filename, refundConfirmSheet: true },
            }),
          );
          createdCount++;
        }
      }
      return { updatedCount, createdCount };
    });
  }

  /** D-02：多批次导入《进货明细申报表》+《出口明细申报表》并与取得表按数电号比对尾差 */
  async importFilingBatches(uploadedFiles: Express.Multer.File[], userId: number): Promise<FinRefundFilingBatchItem[]> {
    const companyId = this.cid();
    if (!uploadedFiles || uploadedFiles.length !== 2) {
      throw new BadRequestException('请同时上传《进货明细申报表》和《出口明细申报表》两份文件');
    }

    const books = await Promise.all(uploadedFiles.map((f) => readExcelRows(f, this.files, 'auto')));
    const purchase = books.find((b) => b.kind === 'refund_purchase');
    const exportDoc = books.find((b) => b.kind === 'refund_export');
    if (!purchase || !exportDoc) {
      throw new BadRequestException('请分别上传一份《进货明细申报表》和一份《出口明细申报表》');
    }

    const company = await this.db.getRepository(CompanyProfile).findOne({
      where: { id: companyId },
      select: ['id', 'name', 'tax_no'],
    });
    const paired = pairRefundFilingMultiBatch(purchase.rows, exportDoc.rows, {
      name: company?.name,
      taxNo: company?.tax_no,
    });

    const createdIds: number[] = [];
    await this.db.transaction(async (em) => {
      const invs = await em.find(FinTaxInvoice, { where: { company_id: companyId } });
      const invMap = new Map(invs.map((x) => [x.invoice_no, x]));

      const declRows: Array<{ declaration_no: string; source_values: any }> = await em.query(
        `SELECT declaration_no, source_values FROM export_tax_declaration WHERE company_id = ?`,
        [companyId],
      );
      const declFobMap = new Map<string, number>();
      for (const d of declRows ?? []) {
        const sv = typeof d.source_values === 'string' ? JSON.parse(d.source_values) : d.source_values;
        const fob = Number(String(sv?.['人民币离岸价'] ?? 0).replace(/,/g, '')) || 0;
        declFobMap.set(String(d.declaration_no), fob);
      }

      for (const grp of paired.batches) {
        const dup = await em.findOne(FinRefundFilingBatch, {
          where: { company_id: companyId, filing_period: grp.filingPeriod, batch_no: grp.batchNo },
        });
        if (dup) {
          createdIds.push(Number(dup.id));
          continue;
        }

        // 先按 20 位发票号分组汇总申报可退税额，避免单票多行申报导致尾差重复计算
        const refSumByInv = new Map<string, number>();
        for (const ln of grp.lines) {
          refSumByInv.set(ln.invoiceNo, round2((refSumByInv.get(ln.invoiceNo) ?? 0) + ln.refundableAmount));
        }

        const diffByInv = new Map<string, { diff: number; status: string; acqTotal: number; acqTax: number }>();
        let batchDiffTotal = 0;
        for (const [invNo, refTotal] of refSumByInv.entries()) {
          const acq = invMap.get(invNo);
          if (!acq) {
            diffByInv.set(invNo, { diff: 0, status: 'MISSING_ACQ', acqTotal: 0, acqTax: 0 });
            continue;
          }
          const acqTax = Number(acq.tax_amount);
          const acqTotal = Number(acq.total_amount);
          const diff = round2(acqTax - refTotal);
          let status = 'OK';
          if (diff > 0) status = 'DIFF_TO_COST';
          else if (diff < -REFUND_CENT_TOL) status = 'OVER_LIMIT_ALERT';
          else if (diff < 0) status = 'MINOR_NEG_OK';
          diffByInv.set(invNo, { diff, status, acqTotal, acqTax });
          batchDiffTotal = round2(batchDiffTotal + diff);
        }

        const batch = await em.save(
          FinRefundFilingBatch,
          em.create(FinRefundFilingBatch, {
            company_id: companyId,
            filing_period: grp.filingPeriod,
            batch_no: grp.batchNo,
            line_count: grp.lines.length,
            refundable_total: grp.refundableTotal.toFixed(2),
            diff_cost_total: batchDiffTotal.toFixed(2),
            status: 'IMPORTED',
            matched_amount: '0.00',
            cash_voucher_id: null,
            source_file: `${purchase.filename} + ${exportDoc.filename}`.slice(0, 255),
            imported_by: userId,
          }),
        );

        const firstLineByInv = new Set<string>();
        const lineEntities = grp.lines.map((ln) => {
          const dInfo = diffByInv.get(ln.invoiceNo) ?? { diff: 0, status: 'MISSING_ACQ', acqTotal: 0, acqTax: 0 };
          const isFirst = !firstLineByInv.has(ln.invoiceNo);
          firstLineByInv.add(ln.invoiceNo);
          return em.create(FinRefundFilingLine, {
            batch_id: Number(batch.id),
            company_id: companyId,
            link_no: ln.linkNo,
            invoice_no: ln.invoiceNo,
            contract_no: ln.contractNo,
            declaration_no: ln.declarationNo,
            export_fob_rmb: round2(declFobMap.get(ln.declarationNo) ?? 0).toFixed(2),
            decl_tax_base: round2(ln.taxableAmount).toFixed(2),
            refundable_tax: round2(ln.refundableAmount).toFixed(2),
            acq_total_amount: isFirst ? dInfo.acqTotal.toFixed(2) : '0.00',
            acq_tax_amount: isFirst ? dInfo.acqTax.toFixed(2) : '0.00',
            cost_diff: isFirst ? dInfo.diff.toFixed(2) : '0.00',
            diff_status: dInfo.status,
          });
        });
        await em.save(FinRefundFilingLine, lineEntities);
        createdIds.push(Number(batch.id));
      }
    });

    const all = await this.listFilingBatches();
    return all.filter((b) => createdIds.includes(b.id));
  }

  async listFilingBatches(): Promise<FinRefundFilingBatchItem[]> {
    const companyId = this.cid();
    await this.setupService.ensureInitialized(companyId);

    const batches = await this.batchRepo.find({
      where: { company_id: companyId },
      order: { filing_period: 'DESC', batch_no: 'DESC' },
    });
    if (batches.length === 0) return [];

    const bIds = batches.map((b) => Number(b.id));
    const lines = await this.lineRepo.find({ where: { company_id: companyId, batch_id: In(bIds) }, order: { id: 'ASC' } });
    const linesByBatch = new Map<number, FinRefundFilingLineItem[]>();
    for (const l of lines) {
      const bid = Number(l.batch_id);
      const arr = linesByBatch.get(bid) ?? [];
      arr.push({
        id: Number(l.id),
        batch_id: bid,
        company_id: Number(l.company_id),
        link_no: l.link_no,
        invoice_no: l.invoice_no,
        contract_no: l.contract_no,
        declaration_no: l.declaration_no,
        export_fob_rmb: Number(l.export_fob_rmb),
        decl_tax_base: Number(l.decl_tax_base),
        refundable_tax: Number(l.refundable_tax),
        acq_total_amount: Number(l.acq_total_amount),
        acq_tax_amount: Number(l.acq_tax_amount),
        cost_diff: Number(l.cost_diff),
        diff_status: l.diff_status,
      });
      linesByBatch.set(bid, arr);
    }

    const vIds = [...new Set(batches.map((b) => (b.cash_voucher_id != null ? Number(b.cash_voucher_id) : 0)).filter((v) => v > 0))];
    const vMap = new Map<number, FinVoucher>();
    if (vIds.length > 0) {
      const vs = await this.voucherRepo.find({ where: { company_id: companyId, id: In(vIds) } });
      for (const v of vs) vMap.set(Number(v.id), v);
    }

    return batches.map((b) => {
      const bLines = linesByBatch.get(Number(b.id)) ?? [];
      const vch = b.cash_voucher_id != null ? vMap.get(Number(b.cash_voucher_id)) : undefined;
      return {
        id: Number(b.id),
        company_id: Number(b.company_id),
        filing_period: b.filing_period,
        batch_no: b.batch_no,
        line_count: Number(b.line_count),
        refundable_total: Number(b.refundable_total),
        diff_cost_total: Number(b.diff_cost_total),
        status: b.status,
        matched_amount: Number(b.matched_amount),
        cash_voucher_id: b.cash_voucher_id != null ? Number(b.cash_voucher_id) : null,
        voucher_word: vch?.voucher_word ?? null,
        voucher_no: vch != null ? Number(vch.voucher_no) : null,
        source_file: b.source_file,
        imported_by: b.imported_by != null ? Number(b.imported_by) : null,
        imported_at: formatDateTime(b.imported_at),
        hasOverLimit: bLines.some((ln) => ln.diff_status === 'OVER_LIMIT_ALERT'),
        lines: bLines,
      };
    });
  }

  /** 方案 C 退库到账核销（零新增 122105，直接贷记 222102 待抵扣进项税，尾差入 640102 外销成本） */
  async matchBatchCash(batchId: number, dto: MatchRefundBatchCashDto, userId: number): Promise<FinVoucherItem> {
    const companyId = this.cid();
    const voucherId = await this.db.transaction(async (em) => {
      const batch = await em.findOne(FinRefundFilingBatch, { where: { id: batchId, company_id: companyId } });
      if (!batch) throw new NotFoundException('未找到指定的出口退税核准批次');
      if (batch.status === 'MATCHED') {
        throw new ConflictException('该退税申报批次已完成核销制证，请勿重复操作');
      }

      const lines = await em.find(FinRefundFilingLine, { where: { batch_id: Number(batch.id), company_id: companyId } });
      if (lines.some((ln) => ln.diff_status === 'OVER_LIMIT_ALERT')) {
        throw new BadRequestException('该批次存在超过 0.10 元容差的异常负差额发票，请先人工复核后再核销');
      }

      const stmt = await em.findOne(FinBankStatement, { where: { id: dto.bankStatementId, company_id: companyId } });
      if (!stmt) throw new NotFoundException('未找到对应的银行退库流水');
      if (stmt.direction !== 'IN') throw new BadRequestException('仅流入方向的银行流水允许核销出口退税');
      if (stmt.match_status === 'MATCHED') throw new ConflictException('该银行流水已核销，请选择未核销的国库退库流水');

      const bank = await em.findOne(FinBankAccount, { where: { id: stmt.bank_account_id, company_id: companyId } });
      if (!bank) throw new NotFoundException('未找到对应的银行账户信息');

      const actualCash = round2(Number(stmt.amount));
      const target222102 = round2(Number(batch.refundable_total) + Number(batch.diff_cost_total));
      const tailDiff = round2(target222102 - actualCash);
      const summary = dto.summary?.trim() || `收到出口退税款（${batch.filing_period} 第 ${batch.batch_no} 批）`;

      const vLines: SystemVoucherLineInput[] = [
        {
          summary,
          accountCode: bank.account_code,
          bankAccountId: Number(bank.id),
          debit: actualCash,
          credit: 0,
        },
      ];
      if (tailDiff > 0) {
        vLines.push({ summary: `${summary}（退税尾差转成本）`, accountCode: '640102', debit: tailDiff, credit: 0 });
      } else if (tailDiff < 0) {
        vLines.push({ summary: `${summary}（退税尾差冲成本）`, accountCode: '640102', debit: 0, credit: Math.abs(tailDiff) });
      }
      vLines.push({
        summary: `${summary}（冲销待抵扣进项税）`,
        accountCode: '222102',
        debit: 0,
        credit: target222102,
      });

      const vch = await this.voucherService.createSystemVoucher(em, {
        companyId,
        voucherDate: stmt.tx_date,
        voucherWord: '记',
        memo: summary,
        attachmentCount: 1,
        sourceType: 'TAX_REFUND',
        sourceId: `RF-BATCH-${batch.id}`,
        editableLines: 0,
        userId,
        lines: vLines,
      });

      batch.status = 'MATCHED';
      batch.matched_amount = actualCash.toFixed(2);
      batch.cash_voucher_id = Number(vch.id);
      await em.save(FinRefundFilingBatch, batch);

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
          remark: `出口退税方案 C 核销批次 ${batch.filing_period}/${batch.batch_no}，冲销 222102`,
        }),
      );

      return Number(vch.id);
    });

    return this.voucherService.getVoucher(voucherId);
  }

  /** 12 月年末未申报退税关单比对试算（收入按人民币离岸价，成本按已到进项或暂估） */
  async previewYearEndAccrual(year: string): Promise<FinYearEndAccrualPreview> {
    const companyId = this.cid();
    const y = /^\d{4}$/.test(year) ? year : String(new Date().getFullYear());

    const [decls, filedLines, existingVch] = await Promise.all([
      this.db.query(
        `SELECT declaration_no, contract_no, DATE_FORMAT(export_date, '%Y-%m-%d') AS export_date, source_values
         FROM export_tax_declaration
         WHERE company_id = ? AND YEAR(export_date) = ?
         ORDER BY export_date ASC`,
        [companyId, Number(y)],
      ),
      this.db.query(
        `SELECT DISTINCT declaration_no FROM fin_refund_filing_line WHERE company_id = ? AND declaration_no IS NOT NULL`,
        [companyId],
      ),
      this.voucherRepo.findOne({
        where: { company_id: companyId, source_type: 'TAX_REFUND', source_id: `RF-YEAREND-${y}` },
      }),
    ]);

    const filedSet = new Set((filedLines ?? []).map((f: any) => String(f.declaration_no).trim()));
    const undeclared = (decls ?? []).filter((d: any) => !filedSet.has(String(d.declaration_no).trim()));

    const contractNos = [...new Set(undeclared.map((d: any) => String(d.contract_no).trim()).filter(Boolean))];
    const costByContract = new Map<string, { amount: number; supplier: string | null }>();
    if (contractNos.length > 0) {
      const invRows = await this.db.query(
        `SELECT contract_no, SUM(amount) AS amt, MAX(seller_name) AS supplier
         FROM export_tax_invoice_line
         WHERE company_id = ? AND contract_no IN (${contractNos.map(() => '?').join(',')})
         GROUP BY contract_no`,
        [companyId, ...contractNos],
      );
      for (const r of invRows ?? []) {
        costByContract.set(String(r.contract_no), { amount: round2(Number(r.amt ?? 0)), supplier: r.supplier ?? null });
      }
    }

    const items = undeclared.map((d: any) => {
      const sv = typeof d.source_values === 'string' ? JSON.parse(d.source_values) : d.source_values;
      const fobRmb = round2(Number(String(sv?.['人民币离岸价'] ?? 0).replace(/,/g, '')) || 0);
      const matchedCost = costByContract.get(String(d.contract_no));
      return {
        declarationNo: String(d.declaration_no),
        contractNo: String(d.contract_no),
        exportDate: String(d.export_date),
        fobRmb,
        estimatedCost: matchedCost?.amount ?? round2(fobRmb * 0.8),
        supplierName: matchedCost?.supplier ?? null,
      };
    });

    return {
      year: y,
      period: `${y}-12`,
      totalUndeclaredCount: items.length,
      totalFobRmb: round2(items.reduce((s: number, i: any) => s + i.fobRmb, 0)),
      totalEstimatedCost: round2(items.reduce((s: number, i: any) => s + i.estimatedCost, 0)),
      alreadyAccruedVoucherId: existingVch ? Number(existingVch.id) : null,
      items,
    };
  }

  async createYearEndAccrual(dto: YearEndAccrualDto, userId: number): Promise<FinVoucherItem> {
    const companyId = this.cid();
    const preview = await this.previewYearEndAccrual(dto.year);
    if (preview.alreadyAccruedVoucherId) {
      throw new ConflictException(`${dto.year} 年末暂估凭证已生成，请勿重复生成`);
    }
    if (preview.totalUndeclaredCount === 0 || preview.totalFobRmb <= 0) {
      throw new BadRequestException(`${dto.year} 年无待暂估的未申报出口关单`);
    }

    const voucherId = await this.db.transaction(async (em) => {
      const lines: SystemVoucherLineInput[] = [
        {
          summary: `${dto.year} 年末未申报关单确认外销收入`,
          accountCode: '112202',
          counterpartyType: 'CUSTOMER',
          counterpartyName: dto.customerName?.trim() || '年末未申报外销汇总客户',
          currency: 'USD',
          origAmount: round2(preview.totalFobRmb / 7.1),
          exchangeRate: 7.1,
          debit: preview.totalFobRmb,
          credit: 0,
        },
        {
          summary: `${dto.year} 年末未申报关单确认外销收入`,
          accountCode: '600102',
          debit: 0,
          credit: preview.totalFobRmb,
        },
      ];
      if (preview.totalEstimatedCost > 0) {
        lines.push(
          {
            summary: `${dto.year} 年末未申报关单暂估外销成本`,
            accountCode: '640102',
            debit: preview.totalEstimatedCost,
            credit: 0,
          },
          {
            summary: `${dto.year} 年末未申报关单暂估材料应付`,
            accountCode: '220201',
            counterpartyType: 'SUPPLIER',
            counterpartyName: dto.supplierName?.trim() || '年末暂估供应商汇总',
            debit: 0,
            credit: preview.totalEstimatedCost,
          },
        );
      }

      const vch = await this.voucherService.createSystemVoucher(em, {
        companyId,
        voucherDate: `${dto.year}-12-31`,
        voucherWord: '记',
        memo: `${dto.year} 年末未申报退税关单收入确认与成本暂估`,
        attachmentCount: preview.totalUndeclaredCount,
        sourceType: 'TAX_REFUND',
        sourceId: `RF-YEAREND-${dto.year}`,
        editableLines: 1,
        userId,
        lines,
      });
      return Number(vch.id);
    });

    return this.voucherService.getVoucher(voucherId);
  }
}
