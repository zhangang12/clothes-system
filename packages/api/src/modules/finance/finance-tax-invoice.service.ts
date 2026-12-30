import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { DataSource, In, Repository } from 'typeorm';
import type {
  FinAcquiredImportPreview,
  FinAcquiredImportRowPreview,
  FinDeductCandidatesResult,
  FinDeductRuleClass,
  FinInvoiceOriginalItem,
  FinInvoiceUsageType,
  FinOriginalCheckResult,
  FinOriginalSourceType,
  FinTaxInvoiceItem,
  FinTaxInvoiceListResult,
  FinUsageConfirmPreview,
  FinUsageConfirmRowPreview,
  FinVatTickBatchItem,
} from '@i9/types';
import { currentCompanyId } from '../../common/company-scope';
import { FileService } from '../../common/services/file.service';
import { CompanyProfile } from '../company/company-profile.entity';
import { extractContractNo, extractMainContractNo } from '../export-tax/tax-invoice-workbook';
import { workbookFilename } from '../export-tax/tax-workbook';
import { invoicePython } from '../upload/invoice-ocr';
import { FinInvoiceOriginal } from './entities/fin-invoice-original.entity';
import { FinTaxInvoice } from './entities/fin-tax-invoice.entity';
import { FinVatTickBatch } from './entities/fin-vat-tick-batch.entity';
import { FinanceSetupService } from './finance-setup.service';
import { FinanceVoucherService, type SystemVoucherLineInput } from './finance-voucher.service';
import {
  ConfirmAcquiredImportDto,
  ConfirmUsageImportDto,
  ToggleDeductTickDto,
} from './dto/finance-tax-invoice.dto';

const execFileAsync = promisify(execFile);

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function normPartyName(s: string | null | undefined): string {
  return String(s ?? '')
    .trim()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[（(]/g, '(')
    .replace(/[）)]/g, ')')
    .toUpperCase();
}

function formatDateTime(d: Date | string | null | undefined): string {
  if (!d) return '';
  if (typeof d === 'string') return d;
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

function isRiskAbnormal(status?: string | null, riskLevel?: string | null, riskStatus?: string | null): boolean {
  const s = `${status ?? ''} ${riskLevel ?? ''} ${riskStatus ?? ''}`;
  return /作废|红冲|失控|异常|高风险|中风险|疑点/.test(s);
}

function periodStartDate(period: string): string {
  return `${period}-01`;
}

function oneYearPriorDate(period: string): string {
  const y = Number(period.slice(0, 4)) - 1;
  const m = period.slice(5, 7);
  return `${y}-${m}-01`;
}

function periodEndDate(period: string): string {
  const y = Number(period.slice(0, 4));
  const m = Number(period.slice(5, 7));
  const d = new Date(y, m, 0).getDate();
  return `${period}-${String(d).padStart(2, '0')}`;
}

export interface ListTaxInvoicesQuery {
  period?: string;
  usageType?: string;
  deductRuleClass?: number;
  missingOriginalOnly?: boolean;
  keyword?: string;
  page?: number;
  size?: number;
}

@Injectable()
export class FinanceTaxInvoiceService {
  constructor(
    private readonly db: DataSource,
    private readonly files: FileService,
    private readonly setupService: FinanceSetupService,
    private readonly voucherService: FinanceVoucherService,
    @InjectRepository(FinTaxInvoice) private readonly invRepo: Repository<FinTaxInvoice>,
    @InjectRepository(FinInvoiceOriginal) private readonly origRepo: Repository<FinInvoiceOriginal>,
    @InjectRepository(FinVatTickBatch) private readonly batchRepo: Repository<FinVatTickBatch>,
  ) {}

  private cid(): number {
    return currentCompanyId();
  }

  private async runTaxPy<T>(script: string, args: string[]): Promise<T> {
    try {
      const { stdout } = await execFileAsync(
        invoicePython(),
        [join(__dirname, '../upload', script), ...args],
        {
          timeout: 60000,
          maxBuffer: 64 * 1024 * 1024,
          env: { ...process.env, OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1' },
        },
      );
      return JSON.parse(stdout) as T;
    } catch {
      throw new ServiceUnavailableException('税务文件读取程序异常，请稍后重试');
    }
  }

  private async loadPortalIndex(companyId: number): Promise<Map<string, { id: number; reconcileNo: string; invoiceUrl: string | null }>> {
    const map = new Map<string, { id: number; reconcileNo: string; invoiceUrl: string | null }>();
    const rows: Array<{
      id: string | number;
      reconcile_no: string;
      invoice_no: string | null;
      invoice_url: string | null;
      invoice_parts: any;
    }> = await this.db.query(
      `SELECT id, reconcile_no, invoice_no, invoice_url, invoice_parts
       FROM reconciliation
       WHERE company_id = ? AND deleted = 0 AND (invoice_no IS NOT NULL OR invoice_parts IS NOT NULL)`,
      [companyId],
    );
    for (const r of rows ?? []) {
      const rec = { id: Number(r.id), reconcileNo: String(r.reconcile_no), invoiceUrl: r.invoice_url || null };
      if (r.invoice_no) {
        for (const no of String(r.invoice_no).split(/[,，;\s]+/)) {
          const k = no.trim();
          if (k) map.set(k, rec);
        }
      }
      if (r.invoice_parts) {
        try {
          const parts = typeof r.invoice_parts === 'string' ? JSON.parse(r.invoice_parts) : r.invoice_parts;
          if (Array.isArray(parts)) {
            for (const p of parts) {
              const pno = String(p?.invoiceNo ?? p?.invoice_no ?? '').trim();
              if (pno) map.set(pno, { ...rec, invoiceUrl: p?.fileUrl ?? p?.url ?? rec.invoiceUrl });
            }
          }
        } catch { /* 跳过异常 JSON */ }
      }
    }
    return map;
  }

  private async hydrateInvoices(companyId: number, rows: FinTaxInvoice[]): Promise<FinTaxInvoiceItem[]> {
    if (rows.length === 0) return [];
    const nos = [...new Set(rows.map((r) => r.invoice_no))];
    const origMap = new Map<string, FinOriginalSourceType>();
    for (let i = 0; i < nos.length; i += 400) {
      const slice = nos.slice(i, i + 400);
      const origs = await this.origRepo.find({ where: { company_id: companyId, invoice_no: In(slice) } });
      for (const o of origs) {
        if (o.invoice_no && !origMap.has(o.invoice_no)) origMap.set(o.invoice_no, o.source_type);
      }
    }

    const portalIds = [...new Set(rows.map((r) => (r.portal_reconcile_id != null ? Number(r.portal_reconcile_id) : 0)).filter((v) => v > 0))];
    const portalNoMap = new Map<number, string>();
    if (portalIds.length > 0) {
      const recs: Array<{ id: number; reconcile_no: string }> = await this.db.query(
        `SELECT id, reconcile_no FROM reconciliation WHERE id IN (${portalIds.map(() => '?').join(',')})`,
        portalIds,
      );
      for (const r of recs ?? []) portalNoMap.set(Number(r.id), String(r.reconcile_no));
    }

    return rows.map((r) => ({
      id: Number(r.id),
      company_id: Number(r.company_id),
      invoice_no: r.invoice_no,
      invoice_code: r.invoice_code,
      paper_no: r.paper_no,
      is_digital: Number(r.is_digital),
      issue_date: r.issue_date,
      seller_name: r.seller_name,
      seller_tax_no: r.seller_tax_no,
      buyer_name: r.buyer_name,
      buyer_tax_no: r.buyer_tax_no,
      amount: Number(r.amount ?? 0),
      tax_amount: Number(r.tax_amount ?? 0),
      effective_tax_amount: Number(r.effective_tax_amount ?? 0),
      total_amount: Number(r.total_amount ?? 0),
      invoice_type: r.invoice_type,
      biz_type: r.biz_type,
      invoice_status: r.invoice_status,
      risk_level: r.risk_level,
      risk_status: r.risk_status,
      red_lock_flag: r.red_lock_flag,
      contract_no: r.contract_no,
      main_contract_no: r.main_contract_no,
      usage_type: r.usage_type,
      deduct_rule_class: Number(r.deduct_rule_class ?? 0) as FinDeductRuleClass,
      deduct_tick_flag: Number(r.deduct_tick_flag ?? 0),
      deduct_confirmed_period: r.deduct_confirmed_period,
      refund_confirmed_period: r.refund_confirmed_period,
      import_source_flags: r.import_source_flags,
      portal_reconcile_id: r.portal_reconcile_id != null ? Number(r.portal_reconcile_id) : null,
      reimb_id: r.reimb_id != null ? Number(r.reimb_id) : null,
      last_batch_no: r.last_batch_no,
      updated_at: formatDateTime(r.updated_at),
      hasOriginal: origMap.has(r.invoice_no),
      originalSourceType: origMap.get(r.invoice_no) ?? null,
      portalReconcileNo: r.portal_reconcile_id != null ? (portalNoMap.get(Number(r.portal_reconcile_id)) ?? null) : null,
    }));
  }

  async listInvoices(query: ListTaxInvoicesQuery): Promise<FinTaxInvoiceListResult> {
    const companyId = this.cid();
    await this.setupService.ensureInitialized(companyId);

    const page = Math.max(1, Number(query.page) || 1);
    const size = Math.min(200, Math.max(1, Number(query.size) || 40));

    const kpiRows = await this.db.query(
      `SELECT COUNT(*) AS total_cnt,
              SUM(CASE WHEN usage_type = 'DEDUCT' THEN 1 ELSE 0 END) AS deduct_cnt,
              SUM(CASE WHEN usage_type = 'REFUND' THEN 1 ELSE 0 END) AS refund_cnt,
              SUM(CASE WHEN usage_type = 'ABNORMAL' THEN 1 ELSE 0 END) AS abnormal_cnt,
              SUM(CASE WHEN usage_type IN ('UNKNOWN','UNCHECKED') THEN tax_amount ELSE 0 END) AS unconfirmed_tax,
              SUM(CASE WHEN is_digital = 1 AND NOT EXISTS (
                SELECT 1 FROM fin_invoice_original o WHERE o.company_id = fin_tax_invoice.company_id AND o.invoice_no = fin_tax_invoice.invoice_no
              ) THEN 1 ELSE 0 END) AS missing_orig
       FROM fin_tax_invoice
       WHERE company_id = ?`,
      [companyId],
    );
    const kr = kpiRows?.[0] ?? {};

    const qb = this.invRepo.createQueryBuilder('t').where('t.company_id = :companyId', { companyId });
    if (query.period?.trim()) {
      qb.andWhere('DATE_FORMAT(t.issue_date, "%Y-%m") = :period', { period: query.period.trim() });
    }
    if (query.usageType) {
      qb.andWhere('t.usage_type = :usageType', { usageType: query.usageType });
    }
    if (query.deductRuleClass !== undefined && query.deductRuleClass >= 0) {
      qb.andWhere('t.deduct_rule_class = :rc', { rc: query.deductRuleClass });
    }
    if (query.missingOriginalOnly) {
      qb.andWhere(
        `t.is_digital = 1 AND NOT EXISTS (
          SELECT 1 FROM fin_invoice_original o WHERE o.company_id = t.company_id AND o.invoice_no = t.invoice_no
        )`,
      );
    }
    if (query.keyword?.trim()) {
      const kw = `%${query.keyword.trim()}%`;
      qb.andWhere('(t.invoice_no LIKE :kw OR t.seller_name LIKE :kw OR t.contract_no LIKE :kw)', { kw });
    }
    qb.orderBy('t.issue_date', 'DESC').addOrderBy('t.id', 'DESC');
    qb.skip((page - 1) * size).take(size);

    const [rows, total] = await qb.getManyAndCount();
    const items = await this.hydrateInvoices(companyId, rows);

    return {
      items,
      total,
      page,
      size,
      kpi: {
        totalCount: Number(kr.total_cnt ?? 0),
        deductCount: Number(kr.deduct_cnt ?? 0),
        refundCount: Number(kr.refund_cnt ?? 0),
        abnormalCount: Number(kr.abnormal_cnt ?? 0),
        missingDigitalOriginalCount: Number(kr.missing_orig ?? 0),
        unconfirmedTaxTotal: round2(Number(kr.unconfirmed_tax ?? 0)),
      },
    };
  }

  async previewAcquired(file: Express.Multer.File | undefined): Promise<FinAcquiredImportPreview> {
    const companyId = this.cid();
    if (!file?.path) throw new BadRequestException('请选择电子税务局导出的《取得发票表》');

    try {
      const ext = extname(file.path).toLowerCase();
      if (!['.xlsx', '.xls'].includes(ext) || ext !== this.files.detectExt(file.path)) {
        throw new BadRequestException('请上传 .xlsx 或 .xls 格式的原始税务导出文件');
      }
      const filename = workbookFilename(file.originalname);
      const parsed = await this.runTaxPy<{
        error?: string;
        rows?: Array<{
          invoiceNo: string;
          invoiceCode: string | null;
          paperNo: string | null;
          isDigital: boolean;
          issueDate: string;
          sellerName: string | null;
          sellerTaxNo: string | null;
          buyerName: string | null;
          buyerTaxNo: string | null;
          amount: number;
          taxAmount: number;
          totalAmount: number;
          invoiceType: string | null;
          bizType: string | null;
          invoiceStatus: string;
          riskLevel: string | null;
          riskStatus: string | null;
          redLockFlag: string | null;
          remark: string | null;
          lineCount: number;
        }>;
      }>('tax-invoice-general.py', [file.path, 'acquired']);
      if (parsed.error) throw new BadRequestException(parsed.error);
      const rawRows = parsed.rows ?? [];

      const [existing, portalMap] = await Promise.all([
        this.invRepo.find({ where: { company_id: companyId } }),
        this.loadPortalIndex(companyId),
      ]);
      const existMap = new Map(existing.map((e) => [e.invoice_no, e]));

      const rows: FinAcquiredImportRowPreview[] = rawRows.map((r) => {
        const hit = existMap.get(r.invoiceNo);
        const extRes = extractContractNo(r.remark, []);
        const portalHit = portalMap.get(r.invoiceNo);
        let importAction: 'NEW' | 'DUPLICATE' | 'CHANGED' = 'NEW';
        let changeReason: string | null = null;
        if (hit) {
          const sameAmt = Math.abs(Number(hit.total_amount) - r.totalAmount) <= 0.01;
          const sameStatus = hit.invoice_status === r.invoiceStatus;
          if (sameAmt && sameStatus) {
            importAction = 'DUPLICATE';
          } else {
            importAction = 'CHANGED';
            changeReason = !sameStatus
              ? `状态变更：${hit.invoice_status} → ${r.invoiceStatus}`
              : `价税合计变化：${Number(hit.total_amount).toFixed(2)} → ${r.totalAmount.toFixed(2)}`;
          }
        }
        return {
          ...r,
          contractNo: extRes.contractNo,
          mainContractNo: extractMainContractNo(extRes.contractNo),
          importAction,
          changeReason,
          portalReconcileId: portalHit?.id ?? null,
        };
      });

      return {
        filename,
        totalInvoices: rows.length,
        newCount: rows.filter((r) => r.importAction === 'NEW').length,
        duplicateCount: rows.filter((r) => r.importAction === 'DUPLICATE').length,
        changedCount: rows.filter((r) => r.importAction === 'CHANGED').length,
        portalReusedCount: rows.filter((r) => r.portalReconcileId != null).length,
        rows,
      };
    } finally {
      await unlink(file.path).catch(() => undefined);
    }
  }

  async confirmAcquired(dto: ConfirmAcquiredImportDto): Promise<{
    insertedCount: number;
    updatedCount: number;
    skippedDuplicateCount: number;
    portalOrigReusedCount: number;
  }> {
    const companyId = this.cid();
    const portalMap = await this.loadPortalIndex(companyId);
    const batchNo = `ACQ-${Date.now()}`;

    return this.db.transaction(async (em) => {
      const nos = [...new Set(dto.rows.map((r) => r.invoiceNo))];
      const existMap = new Map<string, FinTaxInvoice>();
      for (let i = 0; i < nos.length; i += 400) {
        const slice = nos.slice(i, i + 400);
        const rows = await em.find(FinTaxInvoice, { where: { company_id: companyId, invoice_no: In(slice) } });
        for (const x of rows) existMap.set(x.invoice_no, x);
      }

      let insertedCount = 0;
      let updatedCount = 0;
      let skippedDuplicateCount = 0;
      let portalOrigReusedCount = 0;

      for (const r of dto.rows) {
        const existing = existMap.get(r.invoiceNo);
        const portal = portalMap.get(r.invoiceNo);
        if (existing) {
          const sameAmt = Math.abs(Number(existing.total_amount) - r.totalAmount) <= 0.01;
          const sameStatus = existing.invoice_status === r.invoiceStatus;
          if (sameAmt && sameStatus) {
            skippedDuplicateCount++;
            continue;
          }
          existing.invoice_status = r.invoiceStatus;
          existing.amount = round2(r.amount).toFixed(2);
          existing.tax_amount = round2(r.taxAmount).toFixed(2);
          existing.total_amount = round2(r.totalAmount).toFixed(2);
          existing.risk_level = r.riskLevel ?? existing.risk_level;
          existing.risk_status = r.riskStatus ?? existing.risk_status;
          existing.red_lock_flag = r.redLockFlag ?? existing.red_lock_flag;
          if (isRiskAbnormal(r.invoiceStatus, r.riskLevel, r.riskStatus)) {
            existing.usage_type = 'ABNORMAL';
            existing.deduct_tick_flag = 0;
          }
          existing.last_batch_no = batchNo;
          await em.save(FinTaxInvoice, existing);
          updatedCount++;
          continue;
        }

        const abnormal = isRiskAbnormal(r.invoiceStatus, r.riskLevel, r.riskStatus);
        const saved = await em.save(
          FinTaxInvoice,
          em.create(FinTaxInvoice, {
            company_id: companyId,
            invoice_no: r.invoiceNo,
            invoice_code: r.invoiceCode ?? null,
            paper_no: r.paperNo ?? null,
            is_digital: r.isDigital ? 1 : 0,
            issue_date: r.issueDate,
            seller_name: r.sellerName ?? null,
            seller_tax_no: r.sellerTaxNo ?? null,
            buyer_name: r.buyerName ?? null,
            buyer_tax_no: r.buyerTaxNo ?? null,
            amount: round2(r.amount).toFixed(2),
            tax_amount: round2(r.taxAmount).toFixed(2),
            effective_tax_amount: round2(r.taxAmount).toFixed(2),
            total_amount: round2(r.totalAmount).toFixed(2),
            invoice_type: r.invoiceType ?? null,
            biz_type: r.bizType ?? null,
            invoice_status: r.invoiceStatus || '正常',
            risk_level: r.riskLevel ?? null,
            risk_status: r.riskStatus ?? null,
            red_lock_flag: r.redLockFlag ?? null,
            contract_no: r.contractNo ?? null,
            main_contract_no: r.mainContractNo ?? extractMainContractNo(r.contractNo),
            usage_type: abnormal ? 'ABNORMAL' : 'UNKNOWN',
            deduct_rule_class: 0,
            deduct_tick_flag: 0,
            deduct_confirmed_period: null,
            refund_confirmed_period: null,
            import_source_flags: { sourceFile: dto.filename, acquired: true },
            portal_reconcile_id: portal?.id ?? r.portalReconcileId ?? null,
            reimb_id: null,
            last_batch_no: batchNo,
          }),
        );
        insertedCount++;

        // 同步关联存量出口退税明细行
        await em.query(
          `UPDATE export_tax_invoice_line SET tax_invoice_id = ? WHERE company_id = ? AND invoice_no = ? AND tax_invoice_id IS NULL`,
          [Number(saved.id), companyId, r.invoiceNo],
        );

        // 若供应商门户已上传原件，自动建立 PORTAL_REUSE 原件索引（Q-07）
        if (portal?.invoiceUrl) {
          const hash = createHash('sha256').update(`PORTAL:${companyId}:${r.invoiceNo}:${portal.invoiceUrl}`).digest('hex');
          const dupOrig = await em.findOne(FinInvoiceOriginal, { where: { company_id: companyId, file_hash: hash } });
          if (!dupOrig) {
            await em.save(
              FinInvoiceOriginal,
              em.create(FinInvoiceOriginal, {
                company_id: companyId,
                invoice_no: r.invoiceNo,
                is_digital: r.isDigital ? 1 : 0,
                source_type: 'PORTAL_REUSE',
                source_ref_id: portal.id,
                file_url: portal.invoiceUrl,
                original_name: `门户原件_${portal.reconcileNo}`,
                file_hash: hash,
                uploaded_by: null,
              }),
            );
            portalOrigReusedCount++;
          }
        }
      }

      return { insertedCount, updatedCount, skippedDuplicateCount, portalOrigReusedCount };
    });
  }

  /** 三类抵扣勾选所属期自动归类（1报销付款月 > 2一年内银行流水 > 3系统供应商 > 0留待后期） */
  async getDeductCandidates(period: string): Promise<FinDeductCandidatesResult> {
    const companyId = this.cid();
    await this.setupService.ensureInitialized(companyId);

    const company = await this.db.getRepository(CompanyProfile).findOne({
      where: { id: companyId },
      select: ['id', 'tax_no'],
    });

    const candidates = await this.invRepo
      .createQueryBuilder('t')
      .where('t.company_id = :companyId', { companyId })
      .andWhere("t.usage_type NOT IN ('REFUND','ABNORMAL')")
      .andWhere('t.refund_confirmed_period IS NULL')
      .andWhere("t.invoice_status = '正常'")
      .andWhere('(t.deduct_confirmed_period IS NULL OR t.deduct_confirmed_period = :period)', { period })
      .orderBy('t.issue_date', 'ASC')
      .getMany();

    const startBank = oneYearPriorDate(period);
    const endBank = periodEndDate(period);

    const [reimbRows, bankRows, factoryRows] = await Promise.all([
      this.db.query(
        `SELECT ri.invoice_no, r.id AS reimb_id
         FROM fin_reimbursement_item ri
         INNER JOIN fin_reimbursement r ON r.id = ri.reimb_id
         WHERE r.company_id = ? AND r.status = 'PAID' AND r.pay_month = ? AND ri.invoice_no IS NOT NULL`,
        [companyId, period],
      ),
      this.db.query(
        `SELECT DISTINCT counterparty_name
         FROM fin_bank_statement
         WHERE company_id = ? AND tx_date >= ? AND tx_date <= ? AND counterparty_name IS NOT NULL`,
        [companyId, startBank, endBank],
      ),
      this.db.query(
        `SELECT name, tax_no, tax_no2 FROM factory WHERE deleted = 0`,
      ),
    ]);

    const reimbByInv = new Map<string, number>();
    for (const r of reimbRows ?? []) {
      if (r.invoice_no) reimbByInv.set(String(r.invoice_no).trim(), Number(r.reimb_id));
    }

    const bankPartySet = new Set<string>();
    for (const b of bankRows ?? []) {
      const n = normPartyName(b.counterparty_name);
      if (n) bankPartySet.add(n);
    }

    const factoryTaxSet = new Set<string>();
    const factoryNameSet = new Set<string>();
    for (const f of factoryRows ?? []) {
      if (f.tax_no) factoryTaxSet.add(String(f.tax_no).trim().toUpperCase());
      if (f.tax_no2) factoryTaxSet.add(String(f.tax_no2).trim().toUpperCase());
      const n = normPartyName(f.name);
      if (n) factoryNameSet.add(n);
    }

    const toSave: FinTaxInvoice[] = [];
    for (const inv of candidates) {
      let ruleClass: FinDeductRuleClass = 0;
      const sellerNorm = normPartyName(inv.seller_name);
      const sellerTax = (inv.seller_tax_no ?? '').trim().toUpperCase();

      if (reimbByInv.has(inv.invoice_no)) {
        ruleClass = 1;
        inv.reimb_id = reimbByInv.get(inv.invoice_no)!;
      } else if (sellerNorm && bankPartySet.has(sellerNorm)) {
        ruleClass = 2;
      } else if ((sellerTax && factoryTaxSet.has(sellerTax)) || (sellerNorm && factoryNameSet.has(sellerNorm))) {
        ruleClass = 3;
      }

      const flags = (inv.import_source_flags ?? {}) as Record<string, unknown>;
      const manualTick = Boolean(flags.manualTick);
      let dirty = false;
      if (inv.deduct_rule_class !== ruleClass) {
        inv.deduct_rule_class = ruleClass;
        dirty = true;
      }
      if (!manualTick && !inv.deduct_confirmed_period) {
        const defaultTick = ruleClass > 0 ? 1 : 0;
        if (inv.deduct_tick_flag !== defaultTick) {
          inv.deduct_tick_flag = defaultTick;
          dirty = true;
        }
      }
      if (dirty) toSave.push(inv);
    }

    if (toSave.length > 0) {
      await this.invRepo.save(toSave);
    }

    const items = await this.hydrateInvoices(companyId, candidates);
    const yesItems = items.filter((i) => i.deduct_tick_flag === 1);
    return {
      period,
      buyerTaxNo: company?.tax_no ?? '',
      class1Count: items.filter((i) => i.deduct_rule_class === 1).length,
      class2Count: items.filter((i) => i.deduct_rule_class === 2).length,
      class3Count: items.filter((i) => i.deduct_rule_class === 3).length,
      class0Count: items.filter((i) => i.deduct_rule_class === 0).length,
      tickYesCount: yesItems.length,
      tickYesTax: round2(yesItems.reduce((s, i) => s + i.effective_tax_amount, 0)),
      items,
    };
  }

  async toggleDeductTick(dto: ToggleDeductTickDto): Promise<{ updatedCount: number }> {
    const companyId = this.cid();
    const rows = await this.invRepo.find({ where: { company_id: companyId, id: In(dto.ids.map(Number)) } });
    if (rows.length === 0) throw new NotFoundException('未找到待调整勾选状态的发票');
    for (const r of rows) {
      if (r.usage_type === 'REFUND' || r.usage_type === 'ABNORMAL') {
        continue;
      }
      r.deduct_tick_flag = dto.tickFlag;
      r.import_source_flags = { ...(r.import_source_flags ?? {}), manualTick: true };
    }
    await this.invRepo.save(rows);
    return { updatedCount: rows.length };
  }

  async exportDeductTickXlsx(period: string, userId: number): Promise<{ filename: string; buffer: Buffer }> {
    const companyId = this.cid();
    const data = await this.getDeductCandidates(period);
    const batchNo = `TICK-${period.replace('-', '')}-${Date.now().toString().slice(-6)}`;

    const payloadRows = data.items.map((r) => ({
      tickFlag: r.deduct_tick_flag === 1,
      digitalNo: r.is_digital === 1 ? r.invoice_no : '',
      invoiceCode: r.invoice_code ?? '',
      paperNo: r.paper_no ?? '',
      issueDate: r.issue_date,
      amount: r.amount,
      taxAmount: r.tax_amount,
      effectiveTaxAmount: r.effective_tax_amount,
      buyerTaxNo: r.buyer_tax_no || data.buyerTaxNo,
      sellerName: r.seller_name ?? '',
      sellerTaxNo: r.seller_tax_no ?? '',
      source: '电子发票服务平台',
      invoiceType: r.invoice_type ?? '数电发票（增值税专用发票）',
      invoiceStatus: r.invoice_status,
      redLockFlag: r.red_lock_flag ?? '否',
      domesticProofNo: '',
      bizType: r.biz_type ?? '',
      tickTime: r.deduct_tick_flag === 1 ? `${period}-28` : '',
      riskLevel: r.risk_level ?? '正常',
      riskStatus: r.risk_status ?? '无风险',
      diffDeductFlag: '否',
    }));

    const outPath = join(tmpdir(), `vat-tick-${randomUUID()}.xlsx`);
    try {
      await new Promise<void>((resolve, reject) => {
        const child = execFile(
          invoicePython(),
          [join(__dirname, '../upload/export-vat-tick.py'), outPath],
          {
            timeout: 30000,
            maxBuffer: 10 * 1024 * 1024,
            env: { ...process.env, OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1' },
          },
          (err) => (err ? reject(err) : resolve()),
        );
        child.stdin?.write(JSON.stringify(payloadRows));
        child.stdin?.end();
      });

      const buffer = await readFile(outPath);
      await this.batchRepo.save(
        this.batchRepo.create({
          company_id: companyId,
          period,
          batch_no: batchNo,
          direction: 'EXPORT_TICK',
          total_count: data.items.length,
          tick_yes_count: data.tickYesCount,
          tick_yes_tax: data.tickYesTax.toFixed(2),
          file_url: null,
          payload_snapshot: {
            class1Count: data.class1Count,
            class2Count: data.class2Count,
            class3Count: data.class3Count,
            class0Count: data.class0Count,
          },
          created_by: userId,
        }),
      );

      return {
        filename: `抵扣勾选增值税发票信息_${period.replace('-', '')}.xlsx`,
        buffer,
      };
    } catch {
      throw new ServiceUnavailableException('导出 22 列抵扣勾选表失败，请稍后重试');
    } finally {
      await unlink(outPath).catch(() => undefined);
    }
  }

  async previewUsageConfirm(file: Express.Multer.File | undefined, period?: string): Promise<FinUsageConfirmPreview> {
    const companyId = this.cid();
    if (!file?.path) throw new BadRequestException('请选择电子税务局下载的《用途确认信息》文件');

    try {
      const ext = extname(file.path).toLowerCase();
      if (!['.xlsx', '.xls'].includes(ext) || ext !== this.files.detectExt(file.path)) {
        throw new BadRequestException('请上传 .xlsx 或 .xls 格式的原始文件');
      }
      const filename = workbookFilename(file.originalname);
      const parsed = await this.runTaxPy<{
        error?: string;
        detectedPeriod?: string | null;
        rows?: any[];
        abnormalRows?: any[];
      }>('tax-invoice-general.py', [file.path, 'usage_confirm']);
      if (parsed.error) throw new BadRequestException(parsed.error);

      const usePeriod = period || parsed.detectedPeriod || new Date().toISOString().slice(0, 7);
      const rawRows = parsed.rows ?? [];
      const rawAbn = parsed.abnormalRows ?? [];

      const existInvs = await this.invRepo.find({ where: { company_id: companyId } });
      const existMap = new Map(existInvs.map((x) => [x.invoice_no, x]));

      const reimbRows: Array<{ invoice_no: string; reimb_id: number }> = await this.db.query(
        `SELECT ri.invoice_no, ri.reimb_id
         FROM fin_reimbursement_item ri
         INNER JOIN fin_reimbursement r ON r.id = ri.reimb_id
         WHERE r.company_id = ? AND ri.invoice_no IS NOT NULL`,
        [companyId],
      );
      const reimbMap = new Map(reimbRows.map((r) => [String(r.invoice_no).trim(), Number(r.reimb_id)]));

      const mapRow = (r: any): FinUsageConfirmRowPreview => {
        const hit = existMap.get(r.invoiceNo);
        const reimbId = reimbMap.get(r.invoiceNo) ?? (hit?.reimb_id != null ? Number(hit.reimb_id) : null);
        const issueYm = r.issueDate ? String(r.issueDate).slice(0, 7) : null;
        const isPastPeriod = Boolean(issueYm && issueYm < usePeriod && !reimbId && !hit?.deduct_confirmed_period && hit?.usage_type === 'UNCHECKED');
        return {
          ...r,
          matchedTaxInvoiceId: hit ? Number(hit.id) : null,
          isPastPeriod,
          reimbId,
        };
      };

      const rows = rawRows.map(mapRow);
      const abnormalRows = rawAbn.map(mapRow);
      const deductTaxTotal = round2(rows.reduce((s, r) => s + Number(r.effectiveTaxAmount ?? r.taxAmount ?? 0), 0));
      const pastRows = rows.filter((r) => r.isPastPeriod);

      return {
        filename,
        detectedPeriod: parsed.detectedPeriod ?? usePeriod,
        totalCount: rows.length,
        matchedCount: rows.filter((r) => r.matchedTaxInvoiceId != null).length,
        unmatchedCount: rows.filter((r) => r.matchedTaxInvoiceId == null).length,
        abnormalCount: abnormalRows.length,
        deductTaxTotal,
        pastPeriodCount: pastRows.length,
        pastPeriodTaxTotal: round2(pastRows.reduce((s, r) => s + Number(r.effectiveTaxAmount ?? 0), 0)),
        reimbSplitCount: rows.filter((r) => r.reimbId != null).length,
        rows,
        abnormalRows,
      };
    } finally {
      await unlink(file.path).catch(() => undefined);
    }
  }

  async confirmUsageImport(dto: ConfirmUsageImportDto, userId: number): Promise<{
    confirmedCount: number;
    abnormalCount: number;
    reimbSplitCount: number;
    voucher050Id: number | null;
    voucher051Id: number | null;
  }> {
    const companyId = this.cid();
    const batchNo = `CFM-${dto.period.replace('-', '')}-${Date.now().toString().slice(-6)}`;

    return this.db.transaction(async (em) => {
      let confirmedCount = 0;
      let reimbSplitCount = 0;
      let normalPurchaseTax = 0;
      let pastPeriodTax = 0;
      const impactedReimbIds = new Set<number>();

      for (const r of dto.rows) {
        const effTax = round2(Number(r.effectiveTaxAmount ?? r.taxAmount ?? 0));
        let inv = await em.findOne(FinTaxInvoice, { where: { company_id: companyId, invoice_no: r.invoiceNo } });
        if (inv) {
          inv.usage_type = 'DEDUCT';
          inv.deduct_confirmed_period = dto.period;
          inv.deduct_tick_flag = 1;
          inv.effective_tax_amount = effTax.toFixed(2);
          inv.last_batch_no = batchNo;
          await em.save(FinTaxInvoice, inv);
        } else {
          inv = await em.save(
            FinTaxInvoice,
            em.create(FinTaxInvoice, {
              company_id: companyId,
              invoice_no: r.invoiceNo,
              invoice_code: r.invoiceCode ?? null,
              paper_no: r.paperNo ?? null,
              is_digital: /^\d{20}$/.test(r.invoiceNo) ? 1 : 0,
              issue_date: r.issueDate || periodStartDate(dto.period),
              seller_name: r.sellerName ?? null,
              seller_tax_no: r.sellerTaxNo ?? null,
              amount: round2(r.amount).toFixed(2),
              tax_amount: round2(r.taxAmount).toFixed(2),
              effective_tax_amount: effTax.toFixed(2),
              total_amount: round2(r.amount + r.taxAmount).toFixed(2),
              invoice_type: r.invoiceType ?? null,
              invoice_status: r.invoiceStatus || '正常',
              usage_type: 'DEDUCT',
              deduct_rule_class: 0,
              deduct_tick_flag: 1,
              deduct_confirmed_period: dto.period,
              last_batch_no: batchNo,
            }),
          );
        }
        confirmedCount++;

        // Q-02 报销发票自动拆税
        const updatedReimb: any = await em.query(
          `UPDATE fin_reimbursement_item ri
           INNER JOIN fin_reimbursement rb ON rb.id = ri.reimb_id
           SET ri.vat_deductible_tax = ?
           WHERE rb.company_id = ? AND ri.invoice_no = ?`,
          [effTax.toFixed(2), companyId, r.invoiceNo],
        );
        const affected = Number(updatedReimb?.affectedRows ?? 0);
        if (affected > 0 || r.reimbId) {
          reimbSplitCount++;
          const rs: Array<{ reimb_id: number }> = await em.query(
            `SELECT DISTINCT ri.reimb_id FROM fin_reimbursement_item ri
             INNER JOIN fin_reimbursement rb ON rb.id = ri.reimb_id
             WHERE rb.company_id = ? AND ri.invoice_no = ?`,
            [companyId, r.invoiceNo],
          );
          for (const x of rs ?? []) impactedReimbIds.add(Number(x.reimb_id));
        } else if (r.isPastPeriod) {
          pastPeriodTax = round2(pastPeriodTax + effTax);
        } else {
          normalPurchaseTax = round2(normalPurchaseTax + effTax);
        }
      }

      for (const rid of impactedReimbIds) {
        await em.query(
          `UPDATE fin_reimbursement r
           SET r.vat_tax_total = (SELECT COALESCE(SUM(ri.vat_deductible_tax), 0) FROM fin_reimbursement_item ri WHERE ri.reimb_id = r.id)
           WHERE r.id = ? AND r.company_id = ?`,
          [rid, companyId],
        );
      }

      let abnormalCount = 0;
      for (const ab of dto.abnormalRows ?? []) {
        const hit = await em.findOne(FinTaxInvoice, { where: { company_id: companyId, invoice_no: ab.invoiceNo } });
        if (hit) {
          hit.usage_type = 'ABNORMAL';
          hit.deduct_tick_flag = 0;
          hit.risk_status = ab.riskStatus ?? '异常';
          await em.save(FinTaxInvoice, hit);
        }
        abnormalCount++;
      }

      const totalTax = round2(normalPurchaseTax + pastPeriodTax);
      await em.save(
        FinVatTickBatch,
        em.create(FinVatTickBatch, {
          company_id: companyId,
          period: dto.period,
          batch_no: batchNo,
          direction: 'IMPORT_CONFIRM',
          total_count: confirmedCount + abnormalCount,
          tick_yes_count: confirmedCount,
          tick_yes_tax: totalTax.toFixed(2),
          file_url: null,
          payload_snapshot: { filename: dto.filename, abnormalCount, reimbSplitCount },
          created_by: userId,
        }),
      );

      let voucher050Id: number | null = null;
      if (normalPurchaseTax > 0) {
        const lines050: SystemVoucherLineInput[] = [
          { summary: `${dto.period} 进项发票抵扣确认转出`, accountCode: '2221010101', debit: normalPurchaseTax, credit: 0 },
          { summary: `${dto.period} 结转待抵扣进项税额`, accountCode: '222102', debit: 0, credit: normalPurchaseTax },
        ];
        const v050 = await this.voucherService.createSystemVoucher(em, {
          companyId,
          voucherDate: periodEndDate(dto.period),
          voucherWord: '记',
          memo: `${dto.period} 进项税额抵扣确认转出（记-050 模式）`,
          attachmentCount: 1,
          sourceType: 'VAT_TICK',
          sourceId: `VAT050-${batchNo}`,
          editableLines: 0,
          userId,
          lines: lines050,
        });
        voucher050Id = Number(v050.id);
      }

      let voucher051Id: number | null = null;
      if (pastPeriodTax > 0) {
        const lines051: SystemVoucherLineInput[] = [
          { summary: `${dto.period} 往期跨月补勾进项税额`, accountCode: '2221010101', debit: pastPeriodTax, credit: 0 },
          { summary: `${dto.period} 冲减往期已入费用`, accountCode: '660113', debit: 0, credit: pastPeriodTax },
        ];
        const v051 = await this.voucherService.createSystemVoucher(em, {
          companyId,
          voucherDate: periodEndDate(dto.period),
          voucherWord: '记',
          memo: `${dto.period} 往期跨月补勾进项税调整（记-051 模式，可改科）`,
          attachmentCount: 1,
          sourceType: 'VAT_TICK',
          sourceId: `VAT051-${batchNo}`,
          editableLines: 1,
          userId,
          lines: lines051,
        });
        voucher051Id = Number(v051.id);
      }

      return { confirmedCount, abnormalCount, reimbSplitCount, voucher050Id, voucher051Id };
    });
  }

  async listBatches(period?: string): Promise<FinVatTickBatchItem[]> {
    const companyId = this.cid();
    const where: Record<string, unknown> = { company_id: companyId };
    if (period?.trim()) where.period = period.trim();
    const rows = await this.batchRepo.find({ where, order: { id: 'DESC' } });
    return rows.map((r) => ({
      id: Number(r.id),
      company_id: Number(r.company_id),
      period: r.period,
      batch_no: r.batch_no,
      direction: r.direction,
      total_count: Number(r.total_count),
      tick_yes_count: Number(r.tick_yes_count),
      tick_yes_tax: Number(r.tick_yes_tax),
      file_url: r.file_url,
      payload_snapshot: r.payload_snapshot,
      created_by: r.created_by != null ? Number(r.created_by) : null,
      created_at: formatDateTime(r.created_at),
    }));
  }

  async getOriginalCheck(): Promise<FinOriginalCheckResult> {
    const companyId = this.cid();
    const [digitalInvs, originals] = await Promise.all([
      this.invRepo.find({ where: { company_id: companyId, is_digital: 1 }, order: { issue_date: 'DESC' } }),
      this.origRepo.find({ where: { company_id: companyId }, order: { id: 'DESC' } }),
    ]);

    const origInvSet = new Set(originals.map((o) => o.invoice_no).filter(Boolean) as string[]);
    const missingRaw = digitalInvs.filter((d) => !origInvSet.has(d.invoice_no));
    const missingInvoices = await this.hydrateInvoices(companyId, missingRaw);

    return {
      totalDigitalInvoices: digitalInvs.length,
      matchedOriginalCount: digitalInvs.length - missingRaw.length,
      missingDigitalCount: missingRaw.length,
      portalReusedCount: originals.filter((o) => o.source_type === 'PORTAL_REUSE').length,
      employeeUploadedCount: originals.filter((o) => o.source_type === 'EMPLOYEE_UPLOAD').length,
      finBatchCount: originals.filter((o) => o.source_type === 'FIN_BATCH').length,
      missingInvoices,
      originals: originals.map((o) => ({
        id: Number(o.id),
        company_id: Number(o.company_id),
        invoice_no: o.invoice_no,
        is_digital: Number(o.is_digital),
        source_type: o.source_type,
        source_ref_id: o.source_ref_id != null ? Number(o.source_ref_id) : null,
        file_url: o.file_url,
        original_name: o.original_name,
        file_hash: o.file_hash,
        uploaded_by: o.uploaded_by != null ? Number(o.uploaded_by) : null,
        uploaded_at: formatDateTime(o.uploaded_at),
      })),
    };
  }

  async importOriginals(files: Express.Multer.File[], userId: number): Promise<{
    uploadedCount: number;
    skippedDuplicateCount: number;
    recognizedDigitalCount: number;
  }> {
    const companyId = this.cid();
    if (!files || files.length === 0) throw new BadRequestException('请选择待上传的发票原件文件');

    let uploadedCount = 0;
    let skippedDuplicateCount = 0;
    let recognizedDigitalCount = 0;

    for (const file of files) {
      const buf = await readFile(file.path);
      const hash = createHash('sha256').update(buf).digest('hex');
      const dup = await this.origRepo.findOne({ where: { company_id: companyId, file_hash: hash } });
      if (dup) {
        skippedDuplicateCount++;
        await unlink(file.path).catch(() => undefined);
        continue;
      }

      const origName = workbookFilename(file.originalname);
      const meta = await this.runTaxPy<{
        invoiceNo?: string | null;
        isDigital?: boolean;
      }>('digital-invoice-meta.py', [file.path, origName]);

      const relUrl = relative(process.cwd(), file.path).replace(/\\/g, '/');
      await this.origRepo.save(
        this.origRepo.create({
          company_id: companyId,
          invoice_no: meta.invoiceNo ?? null,
          is_digital: meta.isDigital ? 1 : 0,
          source_type: 'FIN_BATCH',
          source_ref_id: null,
          file_url: relUrl || file.filename,
          original_name: origName,
          file_hash: hash,
          uploaded_by: userId,
        }),
      );
      uploadedCount++;
      if (meta.isDigital && meta.invoiceNo) recognizedDigitalCount++;
    }

    return { uploadedCount, skippedDuplicateCount, recognizedDigitalCount };
  }

  async syncPortalOriginals(): Promise<{ syncedCount: number }> {
    const companyId = this.cid();
    const portalMap = await this.loadPortalIndex(companyId);
    let syncedCount = 0;
    for (const [invNo, rec] of portalMap.entries()) {
      if (!rec.invoiceUrl) continue;
      const hash = createHash('sha256').update(`PORTAL:${companyId}:${invNo}:${rec.invoiceUrl}`).digest('hex');
      const dup = await this.origRepo.findOne({ where: { company_id: companyId, file_hash: hash } });
      if (dup) continue;
      await this.origRepo.save(
        this.origRepo.create({
          company_id: companyId,
          invoice_no: invNo,
          is_digital: /^\d{20}$/.test(invNo) ? 1 : 0,
          source_type: 'PORTAL_REUSE',
          source_ref_id: rec.id,
          file_url: rec.invoiceUrl,
          original_name: `门户原件_${rec.reconcileNo}`,
          file_hash: hash,
          uploaded_by: null,
        }),
      );
      syncedCount++;
    }
    return { syncedCount };
  }
}
