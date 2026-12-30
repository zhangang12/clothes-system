import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';
import { DataSource, In, Repository } from 'typeorm';
import {
  isAdminRole,
  UserRole,
  type FinReimbDetail,
  type FinReimbListResult,
  type FinReimbUploadResult,
} from '@i9/types';
import { currentCompanyId } from '../../common/company-scope';
import { CompanyProfile } from '../company/company-profile.entity';
import { workbookFilename } from '../export-tax/tax-workbook';
import { invoicePython } from '../upload/invoice-ocr';
import { FinBankAccount } from './entities/fin-bank-account.entity';
import { FinBankDispatchLog } from './entities/fin-bank-dispatch-log.entity';
import { FinBankStatement } from './entities/fin-bank-statement.entity';
import { FinInvoiceOriginal } from './entities/fin-invoice-original.entity';
import { FinReimbursement } from './entities/fin-reimbursement.entity';
import { FinReimbursementItem } from './entities/fin-reimbursement-item.entity';
import { FinTaxInvoice } from './entities/fin-tax-invoice.entity';
import { FinVoucher } from './entities/fin-voucher.entity';
import { FinanceSetupService } from './finance-setup.service';
import { FinanceVoucherService, type SystemVoucherLineInput } from './finance-voucher.service';
import { PayMatchReimbursementDto, SaveReimbursementDto } from './dto/finance-reimbursement.dto';

const execFileAsync = promisify(execFile);

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function formatDateTime(d: Date | string | null | undefined): string | null {
  if (!d) return null;
  if (typeof d === 'string') return d;
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

export interface AuthActor {
  id: number;
  role: string;
  realName?: string;
}

@Injectable()
export class FinanceReimbursementService {
  constructor(
    private readonly db: DataSource,
    private readonly setupService: FinanceSetupService,
    private readonly voucherService: FinanceVoucherService,
    @InjectRepository(FinReimbursement) private readonly reimbRepo: Repository<FinReimbursement>,
    @InjectRepository(FinReimbursementItem) private readonly itemRepo: Repository<FinReimbursementItem>,
    @InjectRepository(FinInvoiceOriginal) private readonly origRepo: Repository<FinInvoiceOriginal>,
    @InjectRepository(FinTaxInvoice) private readonly taxInvRepo: Repository<FinTaxInvoice>,
    @InjectRepository(FinVoucher) private readonly voucherRepo: Repository<FinVoucher>,
  ) {}

  private cid(): number {
    return currentCompanyId();
  }

  private canViewAll(actor: AuthActor): boolean {
    return isAdminRole(actor.role) || actor.role === UserRole.FINANCE;
  }

  private async hydrate(companyId: number, rows: FinReimbursement[]): Promise<FinReimbDetail[]> {
    if (rows.length === 0) return [];
    const rIds = rows.map((r) => Number(r.id));
    const items = await this.itemRepo.find({ where: { reimb_id: In(rIds) }, order: { id: 'ASC' } });

    const origIds = [...new Set(items.map((i) => (i.orig_file_id != null ? Number(i.orig_file_id) : 0)).filter((v) => v > 0))];
    const origNameMap = new Map<number, string>();
    if (origIds.length > 0) {
      const origs = await this.origRepo.find({ where: { company_id: companyId, id: In(origIds) } });
      for (const o of origs) origNameMap.set(Number(o.id), o.original_name || '发票原件');
    }

    const vIds = [...new Set(rows.map((r) => (r.voucher_id != null ? Number(r.voucher_id) : 0)).filter((v) => v > 0))];
    const vMap = new Map<number, FinVoucher>();
    if (vIds.length > 0) {
      const vs = await this.voucherRepo.find({ where: { company_id: companyId, id: In(vIds) } });
      for (const v of vs) vMap.set(Number(v.id), v);
    }

    const itemsByReimb = new Map<number, FinReimbursementItem[]>();
    for (const it of items) {
      const rid = Number(it.reimb_id);
      const arr = itemsByReimb.get(rid) ?? [];
      arr.push(it);
      itemsByReimb.set(rid, arr);
    }

    return rows.map((r) => {
      const vch = r.voucher_id != null ? vMap.get(Number(r.voucher_id)) : undefined;
      return {
        id: Number(r.id),
        company_id: Number(r.company_id),
        reimb_no: r.reimb_no,
        applicant_user_id: Number(r.applicant_user_id),
        applicant_name: r.applicant_name,
        department: r.department,
        trip_start: r.trip_start,
        trip_end: r.trip_end,
        submit_date: r.submit_date,
        travel_days: Number(r.travel_days ?? 0),
        subsidy_amount: Number(r.subsidy_amount),
        claim_total: Number(r.claim_total),
        vat_tax_total: Number(r.vat_tax_total),
        status: r.status,
        approver_id: r.approver_id != null ? Number(r.approver_id) : null,
        approved_at: formatDateTime(r.approved_at),
        reject_reason: r.reject_reason,
        pay_bank_statement_id: r.pay_bank_statement_id != null ? Number(r.pay_bank_statement_id) : null,
        pay_date: r.pay_date,
        pay_month: r.pay_month,
        voucher_id: r.voucher_id != null ? Number(r.voucher_id) : null,
        voucherWord: vch?.voucher_word ?? null,
        voucherNo: vch != null ? Number(vch.voucher_no) : null,
        created_at: formatDateTime(r.created_at) ?? '',
        items: (itemsByReimb.get(Number(r.id)) ?? []).map((it) => ({
          id: Number(it.id),
          reimb_id: Number(it.reimb_id),
          zone: it.zone,
          category: it.category,
          account_code: it.account_code,
          route_or_desc: it.route_or_desc,
          is_tax_exempt_subsidy: Number(it.is_tax_exempt_subsidy),
          invoice_no: it.invoice_no,
          invoice_date: it.invoice_date,
          face_amount: Number(it.face_amount),
          claim_amount: Number(it.claim_amount),
          vat_deductible_tax: Number(it.vat_deductible_tax),
          orig_file_id: it.orig_file_id != null ? Number(it.orig_file_id) : null,
          originalName: it.orig_file_id != null ? (origNameMap.get(Number(it.orig_file_id)) ?? null) : null,
          dup_check_status: it.dup_check_status,
        })),
      };
    });
  }

  async list(
    actor: AuthActor,
    query: { scope?: string; status?: string; keyword?: string; page?: number; size?: number },
  ): Promise<FinReimbListResult> {
    const companyId = this.cid();
    await this.setupService.ensureInitialized(companyId);

    const viewAll = this.canViewAll(actor) && query.scope !== 'mine';
    const page = Math.max(1, Number(query.page) || 1);
    const size = Math.min(100, Math.max(1, Number(query.size) || 20));

    const kpiParams: unknown[] = [companyId];
    let kpiOwner = '';
    if (!viewAll) {
      kpiOwner = 'AND applicant_user_id = ?';
      kpiParams.push(actor.id);
    }
    const kRows = await this.db.query(
      `SELECT COUNT(*) AS total_cnt,
              SUM(CASE WHEN status = 'DRAFT' THEN 1 ELSE 0 END) AS draft_cnt,
              SUM(CASE WHEN status = 'SUBMITTED' THEN 1 ELSE 0 END) AS pending_approve_cnt,
              SUM(CASE WHEN status IN ('APPROVED','DEFERRED_NEXT') THEN 1 ELSE 0 END) AS pending_pay_cnt,
              SUM(CASE WHEN status = 'PAID' THEN claim_total ELSE 0 END) AS paid_total,
              SUM(CASE WHEN status = 'DEFERRED_NEXT' THEN 1 ELSE 0 END) AS deferred_cnt
       FROM fin_reimbursement
       WHERE company_id = ? ${kpiOwner}`,
      kpiParams,
    );
    const kr = kRows?.[0] ?? {};

    const qb = this.reimbRepo.createQueryBuilder('r').where('r.company_id = :companyId', { companyId });
    if (!viewAll) qb.andWhere('r.applicant_user_id = :uid', { uid: actor.id });
    if (query.status) qb.andWhere('r.status = :status', { status: query.status });
    if (query.keyword?.trim()) {
      const kw = `%${query.keyword.trim()}%`;
      qb.andWhere('(r.reimb_no LIKE :kw OR r.applicant_name LIKE :kw OR r.department LIKE :kw)', { kw });
    }
    qb.orderBy('r.id', 'DESC').skip((page - 1) * size).take(size);

    const [rows, total] = await qb.getManyAndCount();
    const items = await this.hydrate(companyId, rows);

    return {
      items,
      total,
      page,
      size,
      kpi: {
        totalCount: Number(kr.total_cnt ?? 0),
        draftCount: Number(kr.draft_cnt ?? 0),
        pendingApproveCount: Number(kr.pending_approve_cnt ?? 0),
        pendingPayCount: Number(kr.pending_pay_cnt ?? 0),
        paidTotal: round2(Number(kr.paid_total ?? 0)),
        deferredCount: Number(kr.deferred_cnt ?? 0),
      },
    };
  }

  async getOne(actor: AuthActor, id: number): Promise<FinReimbDetail> {
    const companyId = this.cid();
    const r = await this.reimbRepo.findOne({ where: { id, company_id: companyId } });
    if (!r) throw new NotFoundException('未找到对应的报销单');
    if (!this.canViewAll(actor) && Number(r.applicant_user_id) !== actor.id) {
      throw new ForbiddenException('无权查看他人报销单');
    }
    const [detail] = await this.hydrate(companyId, [r]);
    return detail;
  }

  async create(actor: AuthActor, dto: SaveReimbursementDto): Promise<FinReimbDetail> {
    const companyId = this.cid();
    await this.setupService.ensureInitialized(companyId);

    const id = await this.db.transaction(async (em) => {
      const today = dto.submitDate || new Date().toISOString().slice(0, 10);
      const ym = today.slice(0, 7).replace('-', '');
      const cntRows: Array<{ c: number }> = await em.query(
        `SELECT COUNT(*) AS c FROM fin_reimbursement WHERE company_id = ? AND reimb_no LIKE ?`,
        [companyId, `BX-${ym}-%`],
      );
      const seq = String(Number(cntRows?.[0]?.c ?? 0) + 1).padStart(4, '0');
      const reimbNo = `BX-${ym}-${seq}`;

      const claimTotal = round2(dto.items.reduce((s, it) => s + Number(it.claimAmount || 0), 0));
      const subsidyAmt = round2(
        dto.items.filter((it) => it.isTaxExemptSubsidy === 1).reduce((s, it) => s + Number(it.claimAmount || 0), 0),
      );

      const saved = await em.save(
        FinReimbursement,
        em.create(FinReimbursement, {
          company_id: companyId,
          reimb_no: reimbNo,
          applicant_user_id: actor.id,
          applicant_name: actor.realName || `员工${actor.id}`,
          department: dto.department?.trim() || null,
          trip_start: dto.tripStart || null,
          trip_end: dto.tripEnd || null,
          submit_date: today,
          travel_days: Number(dto.travelDays ?? 0),
          subsidy_amount: subsidyAmt.toFixed(2),
          claim_total: claimTotal.toFixed(2),
          vat_tax_total: '0.00',
          status: 'DRAFT',
        }),
      );

      const lines = dto.items.map((it) =>
        em.create(FinReimbursementItem, {
          reimb_id: Number(saved.id),
          zone: it.zone,
          category: it.category.trim(),
          account_code: it.accountCode.trim(),
          route_or_desc: it.routeOrDesc?.trim() || null,
          is_tax_exempt_subsidy: it.isTaxExemptSubsidy ? 1 : 0,
          invoice_no: it.invoiceNo?.trim() || null,
          invoice_date: it.invoiceDate || null,
          face_amount: round2(it.faceAmount ?? 0).toFixed(2),
          claim_amount: round2(it.claimAmount).toFixed(2),
          vat_deductible_tax: '0.00',
          orig_file_id: null,
          dup_check_status: it.isTaxExemptSubsidy ? 'EXEMPT' : 'PENDING',
        }),
      );
      await em.save(FinReimbursementItem, lines);
      return Number(saved.id);
    });
    return this.getOne(actor, id);
  }

  async update(actor: AuthActor, id: number, dto: SaveReimbursementDto): Promise<FinReimbDetail> {
    const companyId = this.cid();
    await this.db.transaction(async (em) => {
      const reimb = await em.findOne(FinReimbursement, { where: { id, company_id: companyId } });
      if (!reimb) throw new NotFoundException('未找到对应的报销单');
      if (!this.canViewAll(actor) && Number(reimb.applicant_user_id) !== actor.id) {
        throw new ForbiddenException('无权修改他人报销单');
      }
      if (!['DRAFT', 'REJECTED'].includes(reimb.status)) {
        throw new BadRequestException('仅草稿或已驳回报销单允许修改');
      }

      const oldItems = await em.find(FinReimbursementItem, { where: { reimb_id: Number(reimb.id) } });
      const oldById = new Map(oldItems.map((o) => [Number(o.id), o]));

      const claimTotal = round2(dto.items.reduce((s, it) => s + Number(it.claimAmount || 0), 0));
      const subsidyAmt = round2(
        dto.items.filter((it) => it.isTaxExemptSubsidy === 1).reduce((s, it) => s + Number(it.claimAmount || 0), 0),
      );
      reimb.department = dto.department?.trim() || null;
      reimb.trip_start = dto.tripStart || null;
      reimb.trip_end = dto.tripEnd || null;
      if (dto.submitDate) reimb.submit_date = dto.submitDate;
      reimb.travel_days = Number(dto.travelDays ?? 0);
      reimb.subsidy_amount = subsidyAmt.toFixed(2);
      reimb.claim_total = claimTotal.toFixed(2);
      await em.save(FinReimbursement, reimb);

      await em.delete(FinReimbursementItem, { reimb_id: Number(reimb.id) });
      const lines = dto.items.map((it) => {
        const prev = it.id ? oldById.get(Number(it.id)) : undefined;
        return em.create(FinReimbursementItem, {
          reimb_id: Number(reimb.id),
          zone: it.zone,
          category: it.category.trim(),
          account_code: it.accountCode.trim(),
          route_or_desc: it.routeOrDesc?.trim() || null,
          is_tax_exempt_subsidy: it.isTaxExemptSubsidy ? 1 : 0,
          invoice_no: prev?.invoice_no ?? it.invoiceNo?.trim() ?? null,
          invoice_date: prev?.invoice_date ?? it.invoiceDate ?? null,
          face_amount: prev ? prev.face_amount : round2(it.faceAmount ?? 0).toFixed(2),
          claim_amount: round2(it.claimAmount).toFixed(2),
          vat_deductible_tax: '0.00',
          orig_file_id: prev?.orig_file_id ?? null,
          dup_check_status: it.isTaxExemptSubsidy ? 'EXEMPT' : (prev?.dup_check_status ?? 'PENDING'),
        });
      });
      await em.save(FinReimbursementItem, lines);
    });
    return this.getOne(actor, id);
  }

  /** 个人上传报销发票原件并执行四重查重 */
  async uploadInvoice(
    actor: AuthActor,
    reimbId: number,
    itemId: number,
    file: Express.Multer.File | undefined,
  ): Promise<FinReimbUploadResult> {
    const companyId = this.cid();
    if (!file?.path) throw new BadRequestException('请选择待上传的发票原件文件');

    const reimb = await this.reimbRepo.findOne({ where: { id: reimbId, company_id: companyId } });
    if (!reimb) {
      await unlink(file.path).catch(() => undefined);
      throw new NotFoundException('未找到对应的报销单');
    }
    if (!this.canViewAll(actor) && Number(reimb.applicant_user_id) !== actor.id) {
      await unlink(file.path).catch(() => undefined);
      throw new ForbiddenException('无权操作他人报销单');
    }
    if (!['DRAFT', 'REJECTED'].includes(reimb.status)) {
      await unlink(file.path).catch(() => undefined);
      throw new BadRequestException('仅草稿或已驳回报销单允许上传原件');
    }
    const item = await this.itemRepo.findOne({ where: { id: itemId, reimb_id: reimbId } });
    if (!item) {
      await unlink(file.path).catch(() => undefined);
      throw new NotFoundException('未找到对应的报销明细行');
    }

    const buf = await readFile(file.path);
    const hash = createHash('sha256').update(buf).digest('hex');
    const origName = workbookFilename(file.originalname);

    let meta: { invoiceNo?: string | null; isDigital?: boolean; issueDate?: string | null; totalAmount?: number | null };
    try {
      const { stdout } = await execFileAsync(
        invoicePython(),
        [join(__dirname, '../upload/digital-invoice-meta.py'), file.path, origName],
        {
          timeout: 30000,
          maxBuffer: 10 * 1024 * 1024,
          env: { ...process.env, OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1' },
        },
      );
      meta = JSON.parse(stdout);
    } catch {
      await unlink(file.path).catch(() => undefined);
      throw new ServiceUnavailableException('发票原件读取服务异常，请稍后重试');
    }

    const invNo = meta.invoiceNo?.trim() || null;
    if (invNo) {
      // 四重查重 1：本单内查重
      const inDocDup = await this.itemRepo
        .createQueryBuilder('it')
        .where('it.reimb_id = :reimbId AND it.id <> :itemId AND it.invoice_no = :invNo', {
          reimbId,
          itemId,
          invNo,
        })
        .getCount();
      if (inDocDup > 0) {
        await unlink(file.path).catch(() => undefined);
        throw new ConflictException(`发票号码 ${invNo} 已在本报销单其他明细行中使用`);
      }

      // 四重查重 2：历史非作废报销单查重
      const histDup: Array<{ reimb_no: string }> = await this.db.query(
        `SELECT r.reimb_no FROM fin_reimbursement_item ri
         INNER JOIN fin_reimbursement r ON r.id = ri.reimb_id
         WHERE r.company_id = ? AND r.status <> 'VOIDED' AND ri.invoice_no = ? AND ri.id <> ?
         LIMIT 1`,
        [companyId, invNo, itemId],
      );
      if (histDup.length > 0) {
        await unlink(file.path).catch(() => undefined);
        throw new ConflictException(`发票号码 ${invNo} 已在历史报销单 ${histDup[0].reimb_no} 中报销，禁止重复提交`);
      }

      // 四重查重 3：采购发票登记表查重（防采购票混入报销重复入账）
      const purDup: Array<{ invoice_no: string }> = await this.db.query(
        `SELECT invoice_no FROM purchase_invoice_number WHERE invoice_no = ? LIMIT 1`,
        [invNo],
      );
      if (purDup.length > 0) {
        await unlink(file.path).catch(() => undefined);
        throw new ConflictException(`发票号码 ${invNo} 已登记为采购对账发票，不可在员工报销中重复提交`);
      }

      // 四重查重 4：购方主体税号核验
      const taxInv = await this.taxInvRepo.findOne({ where: { company_id: companyId, invoice_no: invNo } });
      if (taxInv?.portal_reconcile_id || taxInv?.usage_type === 'REFUND') {
        await unlink(file.path).catch(() => undefined);
        throw new ConflictException(`发票号码 ${invNo} 已用于供应商对账或出口退税，不可重复报销`);
      }
      if (taxInv?.buyer_tax_no) {
        const company = await this.db.getRepository(CompanyProfile).findOne({
          where: { id: companyId },
          select: ['id', 'tax_no'],
        });
        if (company?.tax_no && company.tax_no.trim().toUpperCase() !== taxInv.buyer_tax_no.trim().toUpperCase()) {
          await unlink(file.path).catch(() => undefined);
          throw new BadRequestException(`发票号码 ${invNo} 的购买方税号与当前主体不一致，请核对报销抬头`);
        }
      }
    }

    const dupOrig = await this.origRepo.findOne({ where: { company_id: companyId, file_hash: hash } });
    let origId: number;
    if (dupOrig) {
      await unlink(file.path).catch(() => undefined);
      origId = Number(dupOrig.id);
    } else {
      const relUrl = relative(process.cwd(), file.path).replace(/\\/g, '/');
      const savedOrig = await this.origRepo.save(
        this.origRepo.create({
          company_id: companyId,
          invoice_no: invNo,
          is_digital: meta.isDigital ? 1 : 0,
          source_type: 'EMPLOYEE_UPLOAD',
          source_ref_id: reimbId,
          file_url: relUrl || file.filename,
          original_name: origName,
          file_hash: hash,
          uploaded_by: actor.id,
        }),
      );
      origId = Number(savedOrig.id);
    }

    item.orig_file_id = origId;
    if (invNo) item.invoice_no = invNo;
    if (meta.issueDate) item.invoice_date = meta.issueDate;
    if (meta.totalAmount != null && meta.totalAmount > 0) item.face_amount = round2(meta.totalAmount).toFixed(2);
    item.dup_check_status = 'PASS';
    await this.itemRepo.save(item);

    return {
      itemId: Number(item.id),
      origFileId: origId,
      invoiceNo: invNo,
      isDigital: Boolean(meta.isDigital),
      issueDate: meta.issueDate ?? null,
      faceAmount: meta.totalAmount ?? null,
      dupCheckStatus: 'PASS',
      dupMessage: invNo ? `四重查重通过，已识别票号 ${invNo}` : '原件已归档（未识别到 20 位数电票号）',
    };
  }

  /** 提交审批（Q-03：非免票明细必须上传有效原件） */
  async submit(actor: AuthActor, id: number): Promise<FinReimbDetail> {
    const companyId = this.cid();
    const reimb = await this.reimbRepo.findOne({ where: { id, company_id: companyId } });
    if (!reimb) throw new NotFoundException('未找到对应的报销单');
    if (!this.canViewAll(actor) && Number(reimb.applicant_user_id) !== actor.id) {
      throw new ForbiddenException('无权提交他人报销单');
    }
    if (!['DRAFT', 'REJECTED'].includes(reimb.status)) {
      throw new BadRequestException('当前状态不允许提交审批');
    }

    const items = await this.itemRepo.find({ where: { reimb_id: Number(reimb.id) } });
    const missing = items.filter((it) => Number(it.is_tax_exempt_subsidy) === 0 && it.orig_file_id == null);
    if (missing.length > 0) {
      throw new BadRequestException(
        `以下非免票明细尚未上传发票原件：${missing.map((m) => m.category).join('、')}，请补传后再提交`,
      );
    }
    reimb.status = 'SUBMITTED';
    reimb.reject_reason = null;
    await this.reimbRepo.save(reimb);
    return this.getOne(actor, id);
  }

  async approve(actor: AuthActor, id: number): Promise<FinReimbDetail> {
    const companyId = this.cid();
    const reimb = await this.reimbRepo.findOne({ where: { id, company_id: companyId } });
    if (!reimb) throw new NotFoundException('未找到对应的报销单');
    if (reimb.status !== 'SUBMITTED') throw new BadRequestException('仅待审批状态报销单允许批准');
    reimb.status = 'APPROVED';
    reimb.approver_id = actor.id;
    reimb.approved_at = new Date();
    await this.reimbRepo.save(reimb);
    return this.getOne(actor, id);
  }

  async reject(actor: AuthActor, id: number, reason: string): Promise<FinReimbDetail> {
    const companyId = this.cid();
    const reimb = await this.reimbRepo.findOne({ where: { id, company_id: companyId } });
    if (!reimb) throw new NotFoundException('未找到对应的报销单');
    if (reimb.status !== 'SUBMITTED') throw new BadRequestException('仅待审批状态报销单允许驳回');
    reimb.status = 'REJECTED';
    reimb.approver_id = actor.id;
    reimb.reject_reason = reason.trim();
    await this.reimbRepo.save(reimb);
    return this.getOne(actor, id);
  }

  /** Q-01：已批准未付报销单转次月处理（不挂应付，不阻断当月结账） */
  async deferNext(actor: AuthActor, id: number): Promise<FinReimbDetail> {
    const companyId = this.cid();
    const reimb = await this.reimbRepo.findOne({ where: { id, company_id: companyId } });
    if (!reimb) throw new NotFoundException('未找到对应的报销单');
    if (reimb.status !== 'APPROVED') throw new BadRequestException('仅已批准待付报销单允许转次月处理');
    reimb.status = 'DEFERRED_NEXT';
    await this.reimbRepo.save(reimb);
    return this.getOne(actor, id);
  }

  /** 核销银行付款流水并按 Q-02 自动拆分已确认抵扣的进项税 */
  async payMatch(actor: AuthActor, id: number, dto: PayMatchReimbursementDto): Promise<FinReimbDetail> {
    const companyId = this.cid();
    await this.db.transaction(async (em) => {
      const reimb = await em.findOne(FinReimbursement, { where: { id, company_id: companyId } });
      if (!reimb) throw new NotFoundException('未找到对应的报销单');
      if (!['APPROVED', 'DEFERRED_NEXT'].includes(reimb.status)) {
        throw new BadRequestException('仅已批准待付或转次月状态的报销单允许核销付款');
      }

      const stmt = await em.findOne(FinBankStatement, { where: { id: dto.bankStatementId, company_id: companyId } });
      if (!stmt) throw new NotFoundException('未找到对应的银行付款流水');
      if (stmt.direction !== 'OUT') throw new BadRequestException('报销付款须选择支出方向流水');
      if (stmt.match_status === 'MATCHED') throw new ConflictException('该银行流水已核销');

      const bank = await em.findOne(FinBankAccount, { where: { id: stmt.bank_account_id, company_id: companyId } });
      if (!bank) throw new NotFoundException('未找到对应的银行账户');

      const claimTotal = round2(Number(reimb.claim_total));
      if (Math.abs(Number(stmt.amount) - claimTotal) > 0.01) {
        throw new BadRequestException(
          `银行流水金额（${Number(stmt.amount).toFixed(2)} 元）与报销总额（${claimTotal.toFixed(2)} 元）不一致`,
        );
      }

      const items = await em.find(FinReimbursementItem, { where: { reimb_id: Number(reimb.id) } });
      const invNos = items.map((i) => i.invoice_no).filter(Boolean) as string[];
      const deductTaxMap = new Map<string, number>();
      if (invNos.length > 0) {
        const taxInvs = await em.find(FinTaxInvoice, {
          where: { company_id: companyId, invoice_no: In(invNos), usage_type: 'DEDUCT' },
        });
        for (const t of taxInvs) deductTaxMap.set(t.invoice_no, round2(Number(t.effective_tax_amount)));
      }

      let vatTotal = 0;
      const expenseByCode = new Map<string, number>();
      for (const it of items) {
        const amt = round2(Number(it.claim_amount));
        const vat = it.invoice_no && deductTaxMap.has(it.invoice_no)
          ? Math.min(amt, deductTaxMap.get(it.invoice_no)!)
          : 0;
        it.vat_deductible_tax = vat.toFixed(2);
        await em.save(FinReimbursementItem, it);

        const expAmt = round2(amt - vat);
        expenseByCode.set(it.account_code, round2((expenseByCode.get(it.account_code) ?? 0) + expAmt));
        vatTotal = round2(vatTotal + vat);
      }

      const summary = dto.summary?.trim() || `${reimb.applicant_name} 报销（${reimb.reimb_no}）`;
      const vLines: SystemVoucherLineInput[] = [];
      for (const [acctCode, expAmt] of expenseByCode.entries()) {
        if (expAmt > 0) {
          vLines.push({ summary, accountCode: acctCode, debit: expAmt, credit: 0 });
        }
      }
      if (vatTotal > 0) {
        vLines.push({ summary: `${summary}（进项税额分离）`, accountCode: '2221010101', debit: vatTotal, credit: 0 });
      }
      vLines.push({
        summary,
        accountCode: bank.account_code,
        bankAccountId: Number(bank.id),
        debit: 0,
        credit: claimTotal,
      });

      const vch = await this.voucherService.createSystemVoucher(em, {
        companyId,
        voucherDate: stmt.tx_date,
        voucherWord: '记',
        memo: summary,
        attachmentCount: items.length,
        sourceType: 'REIMB',
        sourceId: `REIMB-${reimb.id}`,
        editableLines: 1,
        userId: actor.id,
        lines: vLines,
      });

      reimb.status = 'PAID';
      reimb.pay_bank_statement_id = Number(stmt.id);
      reimb.pay_date = stmt.tx_date;
      reimb.pay_month = stmt.tx_date.slice(0, 7);
      reimb.vat_tax_total = vatTotal.toFixed(2);
      reimb.voucher_id = Number(vch.id);
      await em.save(FinReimbursement, reimb);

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
          operator_id: actor.id,
          remark: `核销员工报销 ${reimb.reimb_no}，付款月份 ${reimb.pay_month}`,
        }),
      );
    });
    return this.getOne(actor, id);
  }

  async voidReimb(actor: AuthActor, id: number): Promise<FinReimbDetail> {
    const companyId = this.cid();
    const reimb = await this.reimbRepo.findOne({ where: { id, company_id: companyId } });
    if (!reimb) throw new NotFoundException('未找到对应的报销单');
    if (!this.canViewAll(actor) && Number(reimb.applicant_user_id) !== actor.id) {
      throw new ForbiddenException('无权作废他人报销单');
    }
    if (!['DRAFT', 'REJECTED', 'SUBMITTED'].includes(reimb.status)) {
      throw new BadRequestException('已批准或已付款报销单不允许直接作废');
    }
    reimb.status = 'VOIDED';
    await this.reimbRepo.save(reimb);
    return this.getOne(actor, id);
  }
}
