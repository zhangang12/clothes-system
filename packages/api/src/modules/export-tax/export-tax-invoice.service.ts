import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { TaxInvoiceImportResult, TaxInvoiceLineItem } from '@i9/types';
import { currentCompanyId } from '../../common/company-scope';
import { SysConfigService } from '../../common/config/sys-config.service';
import { TaxInvoiceLine } from './tax-invoice-line.entity';
import {
  planInvoiceImport, type InvoiceCompanyProfile, type InvoiceExistingLine, type InvoiceGrid,
  type InvoiceImportContext, type InvoiceImportPlan, type InvoicePlanRecord,
} from './tax-invoice-workbook';

const MATCH_SOURCES = ['AUTO_REMARK', 'MANUAL', 'MULTI', 'UNMATCHED'];

function activeCompany() {
  const id = currentCompanyId();
  if (!id) throw new BadRequestException('请选择公司主体。');
  return id;
}

/** 预览行 → 入库实体（预览行与实体列解耦，金额类保持 number）。 */
function invoiceRow(row: InvoicePlanRecord, fileName: string, userId: number): Partial<TaxInvoiceLine> {
  return {
    company_id: row.companyId,
    invoice_no: row.invoiceNo,
    line_seq: row.lineSeq,
    seller_tax_no: row.sellerTaxNo ?? null,
    seller_name: row.sellerName,
    buyer_tax_no: row.buyerTaxNo ?? null,
    buyer_name: row.buyerName,
    issue_date: row.issueDate,
    tax_category_code: row.taxCategoryCode ?? null,
    goods_name: row.goodsName,
    goods_name_norm: row.goodsNameNorm,
    unit: row.unit ?? null,
    quantity: row.quantity,
    unit_price: row.unitPrice,
    amount: row.amount,
    tax_rate: row.taxRate,
    tax_amount: row.taxAmount,
    total_amount: row.totalAmount,
    refundable_amount: row.refundableAmount,
    invoice_status: row.invoiceStatus,
    is_positive: row.isPositive ? 1 : 0,
    remark: row.remark ?? null,
    contract_no: row.contractNo ?? null,
    match_source: row.matchSource,
    source_values: row.sourceValues,
    source_file: fileName,
    imported_by: userId,
  };
}

@Injectable()
export class ExportTaxInvoiceService {
  constructor(private readonly db: DataSource, private readonly config: SysConfigService) {}

  /** 当前公司主体 + 已有合同号集合 + 已核销合同 + 已入库行 + 退税率（预览与确认共用，保证 token 可复算）。 */
  async importContext(manager: EntityManager): Promise<InvoiceImportContext> {
    const companyId = activeCompany();
    const [profile] = await manager.query('SELECT name,tax_no FROM company_profile WHERE id=? AND deleted=0', [companyId]);
    if (!profile) throw new BadRequestException('当前公司主体不存在，请重新选择公司。');
    const company: InvoiceCompanyProfile = { name: profile.name, taxNo: profile.tax_no ?? null };
    const contracts: Array<{ contract_no: string }> = await manager.query(
      `SELECT contract_no FROM export_tax_declaration WHERE company_id=? AND contract_no<>''
       UNION SELECT invoice_no FROM export_invoice WHERE company_id <=> ? AND deleted=0 AND invoice_no<>''`,
      [companyId, companyId]);
    const matched: Array<{ contract_no: string }> = await manager.query(
      'SELECT DISTINCT contract_no FROM export_tax_refund_match WHERE company_id=?', [companyId]);
    const existing: InvoiceExistingLine[] = await manager.query(
      `SELECT invoice_no,line_seq,contract_no,match_source,invoice_status,is_positive,issue_date,seller_name,
        seller_tax_no,buyer_tax_no,buyer_name,goods_name,unit,quantity,unit_price,amount,tax_rate,tax_amount,
        total_amount,remark FROM export_tax_invoice_line WHERE company_id=?`, [companyId]);
    return {
      companyId, company,
      refundRate: await this.config.getNumber('export_refund_rate', 13),
      knownContracts: contracts.map(row => row.contract_no).filter(Boolean),
      matchedContracts: matched.map(row => row.contract_no).filter(Boolean),
      existing,
    };
  }

  async preview(grid: InvoiceGrid): Promise<InvoiceImportPlan> {
    return planInvoiceImport(grid, await this.importContext(this.db.manager));
  }

  async confirm(grid: InvoiceGrid, token: string, userId: number): Promise<TaxInvoiceImportResult> {
    const companyId = activeCompany();
    return this.db.transaction('READ COMMITTED', async manager => {
      // 同一公司的导入排队：预览后整批提交，避免两次上传交错覆盖
      await manager.query('SELECT id FROM company_profile WHERE id=? FOR UPDATE', [companyId]);
      const plan = planInvoiceImport(grid, await this.importContext(manager));
      if (!token || token !== plan.token) throw new ConflictException('预览已变更，请重新预览后确认导入。');
      const additions: Array<Partial<TaxInvoiceLine>> = [];
      const updates: Array<Partial<TaxInvoiceLine>> = [];
      for (const record of plan.records) {
        const data = invoiceRow(record, grid.filename, userId);
        if (record.action === 'add') additions.push(data);
        else updates.push(data);
      }
      for (let offset = 0; offset < additions.length; offset += 200) {
        await manager.insert(TaxInvoiceLine, additions.slice(offset, offset + 200));
      }
      for (const data of updates) {
        await manager.update(TaxInvoiceLine, {
          company_id: data.company_id, invoice_no: data.invoice_no, line_seq: data.line_seq,
        }, data);
      }
      return {
        added: additions.length,
        updated: updates.length,
        skipped: plan.counts.unchanged + plan.counts.skippedOtherCompany,
      };
    });
  }

  async list(query: { page?: number; size?: number; keyword?: string; matchSource?: string; status?: string }) {
    const companyId = activeCompany();
    const page = Math.max(1, Math.floor(Number(query.page) || 1));
    const size = Math.min(100, Math.max(1, Math.floor(Number(query.size) || 20)));
    const where = ['company_id = ?'];
    const params: unknown[] = [companyId];
    const keyword = String(query.keyword ?? '').trim();
    if (keyword) {
      where.push('(invoice_no LIKE ? OR seller_name LIKE ? OR goods_name LIKE ? OR contract_no LIKE ?)');
      const like = '%' + keyword + '%';
      params.push(like, like, like, like);
    }
    // matchSource 支持逗号分隔多值（如 UNMATCHED,MULTI → 待挂接队列），单值保持兼容
    const sources = String(query.matchSource ?? '').split(',').map(v => v.trim()).filter(Boolean);
    if (sources.length) {
      const expanded: string[] = [];
      for (const source of sources) {
        if (source === 'PENDING') expanded.push('UNMATCHED', 'MULTI');
        else if (MATCH_SOURCES.includes(source)) expanded.push(source);
        else throw new BadRequestException('matchSource 取值无效：' + source);
      }
      where.push('match_source IN (' + expanded.map(() => '?').join(',') + ')');
      params.push(...[...new Set(expanded)]);
    }
    const status = String(query.status ?? '').trim();
    if (status) {
      if (['ABNORMAL', 'abnormal'].includes(status)) where.push("(invoice_status <> '正常' OR is_positive = 0)");
      else if (/^[\u4e00-\u9fa5A-Za-z]+$/.test(status)) { where.push('invoice_status = ?'); params.push(status); }
      else throw new BadRequestException('status 取值无效。');
    }
    const clause = 'WHERE ' + where.join(' AND ');
    const [countRow] = await this.db.query('SELECT COUNT(*) AS total FROM export_tax_invoice_line ' + clause, params);
    const rows = await this.db.query(
      `SELECT id,invoice_no,line_seq,seller_tax_no,seller_name,buyer_tax_no,buyer_name,
        DATE_FORMAT(issue_date,'%Y-%m-%d') AS issue_date,tax_category_code,goods_name,goods_name_norm,unit,
        quantity,unit_price,amount,tax_rate,tax_amount,total_amount,refundable_amount,invoice_status,is_positive,
        remark,contract_no,match_source,source_file,
        DATE_FORMAT(imported_at,'%Y-%m-%d %H:%i:%s') AS imported_at
       FROM export_tax_invoice_line ` + clause +
      ' ORDER BY issue_date DESC, invoice_no ASC, line_seq ASC LIMIT ? OFFSET ?',
      [...params, size, (page - 1) * size]);
    return { items: rows.map(this.toItem), total: Number(countRow?.total ?? 0), page, size };
  }

  private toItem(row: Record<string, any>): TaxInvoiceLineItem {
    return {
      id: Number(row.id), invoiceNo: row.invoice_no, lineSeq: Number(row.line_seq),
      sellerTaxNo: row.seller_tax_no ?? null, sellerName: row.seller_name,
      buyerTaxNo: row.buyer_tax_no ?? null, buyerName: row.buyer_name,
      issueDate: String(row.issue_date).slice(0, 10), taxCategoryCode: row.tax_category_code ?? null,
      goodsName: row.goods_name, goodsNameNorm: row.goods_name_norm, unit: row.unit ?? null,
      quantity: row.quantity == null ? null : Number(row.quantity),
      unitPrice: row.unit_price == null ? null : Number(row.unit_price),
      amount: Number(row.amount), taxRate: Number(row.tax_rate), taxAmount: Number(row.tax_amount),
      totalAmount: Number(row.total_amount), refundableAmount: Number(row.refundable_amount),
      invoiceStatus: row.invoice_status, isPositive: Number(row.is_positive),
      remark: row.remark ?? null, contractNo: row.contract_no ?? null, matchSource: row.match_source,
      sourceFile: row.source_file,
      importedAt: row.imported_at ? new Date(row.imported_at).toISOString() : undefined,
    } as TaxInvoiceLineItem;
  }

  /** 批量手工挂接/解除出口合同号：仅允许操作当前公司的行，MANUAL 绑定不被重导覆盖。 */
  async bindContract(ids: number[], contractNo: string | null, userId: number) {
    const companyId = activeCompany();
    if (!Array.isArray(ids) || !ids.length) throw new BadRequestException('请选择要挂接的发票行。');
    const normalized = contractNo == null ? null : String(contractNo).trim();
    if (normalized !== null && (!normalized || normalized.length > 100)) throw new BadRequestException('出口合同号长度应为 1~100 个字符。');
    return this.db.transaction(async manager => {
      const found: Array<{ id: number }> = await manager.query(
        'SELECT id FROM export_tax_invoice_line WHERE company_id=? AND id IN (?)', [companyId, ids]);
      if (found.length !== ids.length) throw new NotFoundException('部分发票行不存在或不属于当前公司主体。');
      const matchSource = normalized ? 'MANUAL' : 'UNMATCHED';
      await manager.query(
        'UPDATE export_tax_invoice_line SET contract_no=?, match_source=? WHERE company_id=? AND id IN (?)',
        [normalized, matchSource, companyId, ids]);
      return { updated: ids.length, contractNo: normalized, matchSource };
    });
  }
}
