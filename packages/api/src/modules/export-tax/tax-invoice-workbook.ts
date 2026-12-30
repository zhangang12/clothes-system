import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type {
  TaxInvoiceLinePreview, TaxInvoiceMatchSource, TaxInvoicePreview, TaxInvoiceVoidWarning,
} from '@i9/types';
import type { Cell } from './tax-workbook';

// =============================================================================
// 电子税务局「全量发票查询导出结果」解析（2026-12-09 出口退税三源自动对账 §4.3）
// 纯函数：表头别名 → 金额/税率/日期清洗 → 20 位发票号精度 → 品名归一化 →
// 公司主体过滤 → 应退税额测算 → 合同号抽取 → 幂等/红冲预警。
// =============================================================================

export const INVOICE_HEADER_SCAN = 15;
const MAX_LENGTH = {
  invoiceNo: 40, sellerTaxNo: 30, sellerName: 200, buyerTaxNo: 30, buyerName: 200,
  taxCategoryCode: 30, goodsName: 200, goodsNorm: 120, unit: 30, remark: 500,
} as const;

/** 表头别名（税务导出与各地电子税务局用词略有差异）。 */
const HEADER_ALIASES = {
  digitalNo: ['数电发票号码'],
  invoiceCode: ['发票代码'],
  invoiceNumber: ['发票号码'],
  sellerTaxNo: ['销方识别号', '销方税号'],
  sellerName: ['销方名称'],
  buyerTaxNo: ['购方识别号', '购买方识别号'],
  buyerName: ['购买方名称', '购方名称'],
  issueDate: ['开票日期'],
  taxCategoryCode: ['税收分类编码'],
  goodsName: ['货物或应税劳务名称', '货物名称'],
  unit: ['单位'],
  quantity: ['数量'],
  unitPrice: ['单价'],
  amount: ['金额'],
  taxRate: ['税率'],
  taxAmount: ['税额'],
  totalAmount: ['价税合计'],
  invoiceStatus: ['发票状态'],
  isPositive: ['是否正数发票'],
  remark: ['备注'],
} as const;
type Field = keyof typeof HEADER_ALIASES;

const r2 = (n: number) => +Number(n).toFixed(2);
const text = (v: unknown) => (v == null ? '' : String(v).trim());

/** 金额清洗：去空白/¥/千分位逗号，校验纯数字（非法返回 null，由调用方按行报错）。 */
export function parseMoney(v: unknown): number | null {
  if (v == null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const raw = String(v).trim();
  if (!raw) return null;
  const s = raw.replace(/[¥￥,，\s]/g, '');
  if (!/^-?\d+(?:\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** 税率清洗：13% / 13 / 0.13（Excel 百分比小数）→ 13；免税/不征税/零税率 → 0。 */
export function parseTaxRate(v: unknown): number | null {
  if (v == null) return null;
  const raw = String(v).trim();
  if (!raw) return null;
  if (/免税|不征税|零税率/.test(raw)) return 0;
  const percent = /[%％]/.test(raw);
  const n = parseMoney(raw.replace(/[%％]/g, ''));
  if (n == null) return null;
  if (percent) return r2(n);
  return n > 0 && n < 1 ? r2(n * 100) : n;
}

/** 开票日期清洗：兼容 YYYY-MM-DD / YYYY-MM-DD HH:MM:SS / YYYY/MM/DD，统一截为 YYYY-MM-DD。 */
export function parseInvoiceDate(v: unknown): string | null {
  const raw = text(v);
  const m = raw.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/);
  if (!m) return null;
  const value = m[1] + '-' + m[2].padStart(2, '0') + '-' + m[3].padStart(2, '0');
  const time = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(time.valueOf()) && time.toISOString().slice(0, 10) === value ? value : null;
}

/** 品名归一化：去除税收分类简称前缀（*服装*女上衣 → 女上衣）。 */
export function normalizeGoodsName(raw: string): string {
  return String(raw ?? '').replace(/^\*[^*]+\*/, '').trim();
}

/** 合同号抽取结果；命中 ≥2 个视为 MULTI（进入待人工确认队列）。 */
export interface ContractExtraction {
  contractNo: string | null;
  matchSource: TaxInvoiceMatchSource;
  candidates: string[];
}

/** 提取主合同号（去除分批出口后缀，如 S26DTX0044-1 → S26DTX0044）。 */
export function extractMainContractNo(contractNo: string | null | undefined): string | null {
  const s = String(contractNo ?? '').trim();
  if (!s) return null;
  return s.replace(/-\d+$/, '');
}

/**
 * 从备注抽取出口合同号：优先精确子串匹配本司已有合同号（按长度降序，避免短号误截长号），
 * 未命中时按外销编号规则补充提取并兼容可选的分批后缀（如 -1 / -2）。
 * 命中 1 个 → AUTO_REMARK，≥2 → MULTI（人工确认），0 → UNMATCHED。
 */
export function extractContractNo(remark: string | null | undefined, knownContracts: string[]): ContractExtraction {
  const raw = String(remark ?? '');
  const hits: string[] = [];
  for (const contract of [...knownContracts].filter(Boolean).sort((a, b) => b.length - a.length)) {
    if (!raw.includes(contract)) continue;
    if (hits.some(hit => hit.includes(contract))) continue;
    hits.push(contract);
  }
  if (!hits.length) {
    const fallback = raw.match(/\b[A-Z]\d{2}[A-Z]{2,5}\d{3,6}(?:-\d+)?\b/gi) ?? [];
    for (const value of fallback) {
      const hit = value.toUpperCase();
      if (!hits.includes(hit)) hits.push(hit);
    }
  }
  if (hits.length === 1) return { contractNo: hits[0], matchSource: 'AUTO_REMARK', candidates: hits };
  if (hits.length > 1) return { contractNo: null, matchSource: 'MULTI', candidates: hits };
  return { contractNo: null, matchSource: 'UNMATCHED', candidates: [] };
}

/** 解析后的进项发票明细行（仍为单文件内原始行，未做公司过滤）。 */
export interface InvoiceParsedRow {
  row: number;
  invoiceNo: string;
  lineSeq: number;
  sellerTaxNo: string | null;
  sellerName: string;
  buyerTaxNo: string | null;
  buyerName: string;
  issueDate: string;
  taxCategoryCode: string | null;
  goodsName: string;
  goodsNameNorm: string;
  unit: string | null;
  quantity: number | null;
  unitPrice: number | null;
  amount: number;
  taxRate: number;
  taxAmount: number;
  totalAmount: number;
  invoiceStatus: string;
  isPositive: boolean;
  remark: string | null;
  sourceValues: Record<string, string>;
}

export interface InvoiceGrid {
  filename: string;
  rows: InvoiceParsedRow[];
}

function normalizeStatus(raw: unknown): string {
  const value = text(raw);
  if (!value || value === '正常') return '正常';
  if (value.includes('作废')) return '作废';
  if (value.includes('冲')) return '已红冲';
  return value;
}

function parsePositive(raw: unknown, totalAmount: number): boolean {
  const value = text(raw);
  if (!value) return totalAmount >= 0;
  if (['是', '1', 'true', 'Y', 'y', '正数', '正数发票'].includes(value)) return true;
  if (['否', '0', 'false', 'N', 'n', '负数', '负数发票'].includes(value)) return false;
  throw new BadRequestException('「是否正数发票」列取值无法识别：' + value);
}

/** 定位表头行：前 15 行内同时含发票号与货物名称的一行（允许前面有标题/查询条件行）。 */
function locateHeader(rows: Cell[][]): { headerAt: number; index: Partial<Record<Field, number>> } {
  for (let at = 0; at < Math.min(rows.length, INVOICE_HEADER_SCAN); at++) {
    const header = rows[at].map(v => text(v));
    const index: Partial<Record<Field, number>> = {};
    for (const field of Object.keys(HEADER_ALIASES) as Field[]) {
      const position = header.findIndex((name) => name && HEADER_ALIASES[field].includes(name as never));
      if (position >= 0) index[field] = position;
    }
    if ((index.digitalNo !== undefined || index.invoiceNumber !== undefined) && index.goodsName !== undefined) {
      return { headerAt: at, index };
    }
  }
  throw new BadRequestException('未找到全量发票导出表的表头，请选择电子税务局「全量发票查询导出结果」原文件。');
}

export function parseInvoiceGrid(rows: Cell[][], filename: string): InvoiceGrid {
  const { headerAt, index } = locateHeader(rows);
  const header = rows[headerAt].map(v => text(v));
  const required: Array<[Field, string]> = [
    ['sellerName', '销方名称'], ['buyerName', '购买方名称'], ['issueDate', '开票日期'],
    ['goodsName', '货物或应税劳务名称'], ['amount', '金额'], ['taxRate', '税率'],
    ['taxAmount', '税额'], ['totalAmount', '价税合计'],
  ];
  for (const [field, label] of required) {
    if (index[field] === undefined) throw new BadRequestException('发票导出表缺少「' + label + '」列。');
  }
  const columnCount = Math.max(...rows.slice(headerAt, headerAt + 1).map(row => row.length), 0);
  // 原始行来源值：表头 → 字符串；空表头/重复表头跳过
  const sourceHeaders: Array<{ name: string; at: number }> = [];
  for (let at = 0; at < Math.max(columnCount, header.length); at++) {
    const name = header[at];
    if (!name || sourceHeaders.some(h => h.name === name)) continue;
    sourceHeaders.push({ name, at });
  }
  const seqByInvoice = new Map<string, number>();
  const parsed: InvoiceParsedRow[] = [];
  rows.slice(headerAt + 1).forEach((cells, offset) => {
    const row = headerAt + offset + 2;
    if (cells.every(cell => !text(cell))) return;
    const invalid = (detail: string) => { throw new BadRequestException('第 ' + row + ' 行' + detail); };
    const cellAt = (field: Field) => (index[field] === undefined ? null : cells[index[field] as number] ?? null);
    const digitalCell = cellAt('digitalNo');
    const digital = text(digitalCell);
    if (digital) {
      if (typeof digitalCell !== 'string' || !/^\d{20}$/.test(digital)) {
        invalid('的数电发票号码应为 20 位文本（原表已丢失精度），请使用电子税务局导出的原文件。');
      }
    }
    const numberCell = cellAt('invoiceNumber');
    const number = text(numberCell);
    if (numberCell != null && typeof numberCell === 'number' && !Number.isSafeInteger(numberCell)) {
      invalid('的发票号码已丢失数字精度，请使用电子税务局导出的原文件。');
    }
    const invoiceNo = digital || (text(cellAt('invoiceCode')) + number);
    if (!invoiceNo) invalid('的发票号码为空。');
    if (invoiceNo.length > MAX_LENGTH.invoiceNo) invalid('的发票号码过长。');
    if (!digital && !/^\d+$/.test(invoiceNo)) invalid('的发票号码应为数字（发票代码+发票号码）。');

    const requiredMoney = (field: Field, label: string) => {
      const raw = cellAt(field);
      const value = parseMoney(raw);
      if (value == null) invalid(raw == null || text(raw) === '' ? '的「' + label + '」为空。' : '的「' + label + '」应为数字。');
      return value as number;
    };
    const optionalMoney = (field: Field, label: string) => {
      const raw = cellAt(field);
      if (raw == null || text(raw) === '') return null;
      const value = parseMoney(raw);
      if (value == null) invalid('的「' + label + '」应为数字。');
      return value;
    };
    const rateRaw = cellAt('taxRate');
    const taxRate = parseTaxRate(rateRaw);
    if (taxRate == null) invalid(rateRaw == null || text(rateRaw) === '' ? '的「税率」为空。' : '的「税率」应为百分比数字。');
    const issueDate = parseInvoiceDate(cellAt('issueDate'));
    if (!issueDate) invalid('的开票日期无效。');
    const goodsName = text(cellAt('goodsName'));
    if (!goodsName) invalid('的货物名称为空。');
    if (goodsName.length > MAX_LENGTH.goodsName) invalid('的货物名称过长。');
    const sellerName = text(cellAt('sellerName'));
    if (!sellerName) invalid('的销方名称为空。');
    if (sellerName.length > MAX_LENGTH.sellerName) invalid('的销方名称过长。');
    const buyerName = text(cellAt('buyerName'));
    if (!buyerName) invalid('的购买方名称为空。');
    if (buyerName.length > MAX_LENGTH.buyerName) invalid('的购买方名称过长。');
    const amount = requiredMoney('amount', '金额');
    const taxAmount = requiredMoney('taxAmount', '税额');
    const totalAmount = requiredMoney('totalAmount', '价税合计');
    const sellerTaxNo = text(cellAt('sellerTaxNo')) || null;
    const buyerTaxNo = text(cellAt('buyerTaxNo')) || null;
    if (sellerTaxNo && sellerTaxNo.length > MAX_LENGTH.sellerTaxNo) invalid('的销方识别号过长。');
    if (buyerTaxNo && buyerTaxNo.length > MAX_LENGTH.buyerTaxNo) invalid('的购方识别号过长。');
    if (taxRate < 0 || taxRate > 100) invalid('的税率应在 0~100 之间。');
    const taxCategoryCode = text(cellAt('taxCategoryCode')) || null;
    if (taxCategoryCode && taxCategoryCode.length > MAX_LENGTH.taxCategoryCode) invalid('的税收分类编码过长。');
    const unit = text(cellAt('unit')) || null;
    if (unit && unit.length > MAX_LENGTH.unit) invalid('的单位过长。');
    const remark = text(cellAt('remark')) || null;
    if (remark && remark.length > MAX_LENGTH.remark) invalid('的备注过长。');
    const lineSeq = (seqByInvoice.get(invoiceNo) ?? 0) + 1;
    seqByInvoice.set(invoiceNo, lineSeq);
    const sourceValues: Record<string, string> = {};
    for (const { name, at } of sourceHeaders) sourceValues[name] = text(cells[at]);
    parsed.push({
      row, invoiceNo, lineSeq, sellerTaxNo, sellerName, buyerTaxNo, buyerName, issueDate,
      taxCategoryCode, goodsName, goodsNameNorm: normalizeGoodsName(goodsName) || goodsName,
      unit, quantity: optionalMoney('quantity', '数量'), unitPrice: optionalMoney('unitPrice', '单价'),
      amount, taxRate, taxAmount, totalAmount,
      invoiceStatus: normalizeStatus(cellAt('invoiceStatus')),
      isPositive: parsePositive(cellAt('isPositive'), totalAmount),
      remark, sourceValues,
    });
  });
  if (!parsed.length) throw new BadRequestException('发票导出表只有表头，没有进项发票明细。');
  // D-07：与 tax-declaration.py 的 MAX_ROWS_WIDE 统一为 10,020 行（含表头）口径
  if (parsed.length > 10020) throw new BadRequestException('单个文件最多支持 10,020 行明细，请按季度分段导出。');
  return { filename, rows: parsed };
}

// =============================================================================
// 预览/入库计划（幂等、公司过滤、应退税额、合同号抽取、红冲预警）
// =============================================================================

export interface InvoiceCompanyProfile {
  name: string;
  taxNo: string | null;
}

/** 已入库行（只取计划比对需要的字段，便于单测直接构造）。 */
export interface InvoiceExistingLine {
  invoice_no: string;
  line_seq: number;
  contract_no: string | null;
  match_source: string;
  invoice_status: string;
  is_positive: number | boolean;
  issue_date: string;
  seller_name: string;
  seller_tax_no: string | null;
  buyer_tax_no: string | null;
  buyer_name: string;
  goods_name: string;
  unit: string | null;
  quantity: number | string | null;
  unit_price: number | string | null;
  amount: number | string;
  tax_rate: number | string;
  tax_amount: number | string;
  total_amount: number | string;
  remark: string | null;
}

export interface InvoiceImportContext {
  companyId: number;
  company: InvoiceCompanyProfile;
  /** 系统参数 export_refund_rate（缺省 13） */
  refundRate: number;
  /** 本司已有出口合同号（export_tax_declaration.contract_no ∪ export_invoice.invoice_no） */
  knownContracts: string[];
  /** 已存在核销记录的合同号（负数/红冲预警升级为 HIGH） */
  matchedContracts: string[];
  existing: InvoiceExistingLine[];
}

export interface InvoicePlanRecord extends TaxInvoiceLinePreview {
  companyId: number;
}

export interface InvoiceImportPlan extends TaxInvoicePreview {
  companyId: number;
  records: InvoicePlanRecord[];
}

const foldName = (value: string | null | undefined) => String(value ?? '').replace(/[（）()\s]/g, '').trim();
const foldTaxNo = (value: string | null | undefined) => String(value ?? '').replace(/\s/g, '').toUpperCase();
const moneyKey = (value: unknown, scale: number) => (value == null || value === '' ? null : +Number(value).toFixed(scale));

/** 购买方属于当前登录公司：名称去括号/空格后相等，或税号相等，任一匹配即可。 */
export function belongsToCompany(row: InvoiceParsedRow, company: InvoiceCompanyProfile): boolean {
  const nameMatch = !!company.name && foldName(row.buyerName) === foldName(company.name);
  const taxMatch = !!company.taxNo && !!row.buyerTaxNo && foldTaxNo(row.buyerTaxNo) === foldTaxNo(company.taxNo);
  return nameMatch || taxMatch;
}

function sameContent(prior: InvoiceExistingLine, row: InvoiceParsedRow): boolean {
  return (
    prior.issue_date === row.issueDate &&
    prior.seller_name === row.sellerName &&
    (prior.seller_tax_no ?? null) === row.sellerTaxNo &&
    (prior.buyer_tax_no ?? null) === row.buyerTaxNo &&
    prior.buyer_name === row.buyerName &&
    prior.goods_name === row.goodsName &&
    (prior.unit ?? null) === row.unit &&
    moneyKey(prior.quantity, 5) === moneyKey(row.quantity, 5) &&
    moneyKey(prior.unit_price, 6) === moneyKey(row.unitPrice, 6) &&
    moneyKey(prior.amount, 2) === moneyKey(row.amount, 2) &&
    moneyKey(prior.tax_rate, 2) === moneyKey(row.taxRate, 2) &&
    moneyKey(prior.tax_amount, 2) === moneyKey(row.taxAmount, 2) &&
    moneyKey(prior.total_amount, 2) === moneyKey(row.totalAmount, 2) &&
    prior.invoice_status === row.invoiceStatus &&
    !!Number(prior.is_positive) === row.isPositive &&
    (prior.remark ?? null) === row.remark
  );
}

/**
 * 应退税额测算：仅「正常」正数票参与，min(进项税额, 不含税金额×退税率)。
 * 税务原表的「金额」是 2 位小数，×退税率会带出 ≤1 分的舍入差（如 40300.88×13%=5239.1144 vs 税额 5239.12）；
 * 差额在 1 分内视为同一笔取原表税额，避免把税务已认定的税额少算 1 分。真正的低征税率（如 1%/6%）
 * 与 13% 退税率相差远大于 1 分，仍按 min 取进项税额（即公式的封顶语义）。
 */
export function refundableOf(row: InvoiceParsedRow, refundRate: number): number {
  if (row.invoiceStatus !== '正常' || !row.isPositive) return 0;
  const computed = row.amount * refundRate / 100;
  return r2(Math.abs(row.taxAmount - computed) <= 0.01 ? row.taxAmount : Math.min(row.taxAmount, computed));
}

export function planInvoiceImport(grid: InvoiceGrid, ctx: InvoiceImportContext): InvoiceImportPlan {
  const counts = { total: grid.rows.length, add: 0, update: 0, unchanged: 0, skippedOtherCompany: 0 };
  const sortedContracts = [...ctx.knownContracts].filter(Boolean).sort((a, b) => b.length - a.length);
  const matchedContracts = new Set(ctx.matchedContracts.filter(Boolean));
  const existingMap = new Map(ctx.existing.map(line => [line.invoice_no + '|' + line.line_seq, line]));
  const rows: TaxInvoiceLinePreview[] = [];
  const records: InvoicePlanRecord[] = [];
  const voidWarnings: TaxInvoiceVoidWarning[] = [];
  let autoMatched = 0;
  let pendingMatch = 0;
  let multiMatch = 0;
  const fingerprint = createHash('sha256');
  fingerprint.update(JSON.stringify([ctx.companyId, grid.filename, ctx.refundRate]));

  for (const parsed of grid.rows) {
    if (!belongsToCompany(parsed, ctx.company)) {
      counts.skippedOtherCompany++;
      continue;
    }
    const extracted = extractContractNo(parsed.remark, sortedContracts);
    const prior = existingMap.get(parsed.invoiceNo + '|' + parsed.lineSeq);
    let contractNo = extracted.contractNo;
    let matchSource = extracted.matchSource;
    let existingContractNo: string | null | undefined;
    if (prior?.match_source === 'MANUAL') {
      // 已手工绑定过的行：重导保留人工绑定的合同号与 MANUAL 来源，不覆盖
      contractNo = prior.contract_no;
      matchSource = 'MANUAL';
      existingContractNo = prior.contract_no;
    }
    const contentSame = prior ? sameContent(prior, parsed) : false;
    const bindingSame = !prior || prior.match_source === 'MANUAL' || (prior.contract_no ?? null) === contractNo;
    const action: TaxInvoiceLinePreview['action'] = !prior ? 'add' : contentSame && bindingSame ? 'unchanged' : 'update';
    counts[action]++;
    if (matchSource === 'AUTO_REMARK') autoMatched++;
    else if (matchSource === 'MULTI') multiMatch++;
    else if (matchSource === 'UNMATCHED') pendingMatch++;
    const refundableAmount = refundableOf(parsed, ctx.refundRate);
    const preview: InvoicePlanRecord = {
      companyId: ctx.companyId,
      row: parsed.row, invoiceNo: parsed.invoiceNo, lineSeq: parsed.lineSeq,
      sellerTaxNo: parsed.sellerTaxNo, sellerName: parsed.sellerName,
      buyerTaxNo: parsed.buyerTaxNo, buyerName: parsed.buyerName,
      issueDate: parsed.issueDate, taxCategoryCode: parsed.taxCategoryCode,
      goodsName: parsed.goodsName, goodsNameNorm: parsed.goodsNameNorm, unit: parsed.unit,
      quantity: parsed.quantity, unitPrice: parsed.unitPrice, amount: parsed.amount,
      taxRate: parsed.taxRate, taxAmount: parsed.taxAmount, totalAmount: parsed.totalAmount,
      refundableAmount, invoiceStatus: parsed.invoiceStatus, isPositive: parsed.isPositive,
      remark: parsed.remark, contractNo, matchSource, action,
      existingContractNo,
      sourceValues: parsed.sourceValues,
    };
    rows.push(preview);
    if (action !== 'unchanged') records.push(preview);
    fingerprint.update(JSON.stringify([
      preview.invoiceNo, preview.lineSeq, preview.invoiceStatus, preview.isPositive,
      preview.amount, preview.taxAmount, preview.totalAmount, contractNo, matchSource,
      prior?.match_source ?? null, prior?.contract_no ?? null, prior?.invoice_status ?? null,
    ]));
    // 红冲/作废预警：正常 → 已红冲/作废，或本次新导入即带 已红冲/作废/负数红字票（同发票/同合同已核销则升级 HIGH）
    const severity = (contract: string | null | undefined): TaxInvoiceVoidWarning['severity'] =>
      contract && matchedContracts.has(contract) ? 'HIGH' : 'NORMAL';
    if ((!prior || prior.invoice_status === '正常') && parsed.invoiceStatus !== '正常') {
      voidWarnings.push({
        invoiceNo: parsed.invoiceNo, goodsName: parsed.goodsName, contractNo,
        reason: prior
          ? '发票 ' + parsed.invoiceNo + ' 由「正常」变为「' + parsed.invoiceStatus + '」，对应进项应退税额已不再计入配票。'
          : '发票 ' + parsed.invoiceNo + ' 状态为「' + parsed.invoiceStatus + '」，不参与配票与应退税额测算。',
        severity: severity(contractNo ?? prior?.contract_no),
      });
    }
    if (!parsed.isPositive && (!prior || Number(prior.is_positive) === 1)) {
      voidWarnings.push({
        invoiceNo: parsed.invoiceNo, goodsName: parsed.goodsName, contractNo,
        reason: '发票 ' + parsed.invoiceNo + ' 为负数红字票（is_positive=0），不参与配票与应退税额测算。',
        severity: severity(contractNo),
      });
    }
  }
  if (counts.total > 0 && counts.skippedOtherCompany === counts.total) {
    throw new BadRequestException('表中未找到当前公司作为购买方的进项发票，请核对是否切换了正确的公司主体。');
  }
  return {
    kind: 'invoice', filename: grid.filename, token: fingerprint.digest('hex'),
    rows, counts, autoMatched, pendingMatch, multiMatch, voidWarnings,
    companyId: ctx.companyId, records,
  };
}
