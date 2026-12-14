import { BadRequestException } from '@nestjs/common';
import type { Cell } from './tax-workbook';
import { parseMoney } from './bank-statement-workbook';

// =============================================================================
// 外贸企业出口退税申报表解析与配对（进货明细申报表 + 出口明细申报表）
// 两张表由电子税务局按分页打印格式导出，通过「关联号」1 对 1 关联：
//   进货明细申报表提供「关联号 → 进货凭证号 / 可退税额」
//   出口明细申报表提供「关联号 → 出口发票号（即出口合同号）/ 报关单号」
// 按出口发票号汇总后，整批总额直接与银行退库水单（合计数）精确匹配。
// =============================================================================

export interface RefundFilingMeta {
  taxNo: string | null;
  taxpayerName: string | null;
  period: string | null;
  batch: string | null;
  declaredTotal: number | null;
}

export interface RefundPurchaseLine {
  row: number;
  linkNo: string;
  invoiceNo: string;
  sellerTaxNo: string | null;
  invoiceDate: string | null;
  hsCode: string | null;
  goodsName: string | null;
  quantity: number | null;
  taxableAmount: number | null;
  refundRate: number | null;
  refundableAmount: number;
}

export interface RefundExportLine {
  row: number;
  linkNo: string;
  contractNo: string;
  declarationNo: string;
  exportDate: string | null;
  hsCode: string | null;
  goodsName: string | null;
  quantity: number | null;
  fobUsd: number | null;
}

export interface RefundPurchaseGrid {
  filename: string;
  meta: RefundFilingMeta;
  lines: RefundPurchaseLine[];
  totalRefundable: number;
}

export interface RefundExportGrid {
  filename: string;
  meta: RefundFilingMeta;
  lines: RefundExportLine[];
}

export interface PairedRefundContract {
  contractNo: string;
  matchedAmount: number;
  lineCount: number;
  linkNos: string[];
  declarationNos: string[];
  invoiceNos: string[];
}

export interface PairedRefundFiling {
  meta: RefundFilingMeta;
  purchaseFilename: string;
  exportFilename: string;
  totalAmount: number;
  lineCount: number;
  contracts: PairedRefundContract[];
}

const text = (v: unknown) => (v == null ? '' : String(v).trim());
const normHeader = (v: unknown) => text(v).replace(/[\s\u3000\xa0\ufeff]+/g, '').replace(/[（(][^）)]*[）)]$/, '');
const r2 = (n: number) => Math.round(n * 100) / 100;
const normCompanyName = (v: string | null | undefined) =>
  String(v ?? '').trim().replace(/[\s\u3000]+/g, '').replace(/[（(]/g, '(').replace(/[）)]/g, ')');

function extractMeta(rows: Cell[][]): RefundFilingMeta {
  let taxNo: string | null = null;
  let taxpayerName: string | null = null;
  let period: string | null = null;
  let batch: string | null = null;
  let declaredTotal: number | null = null;

  for (const row of rows.slice(0, 12)) {
    for (const cell of row) {
      const s = text(cell);
      if (!s) continue;
      if (!taxNo) {
        const m = s.match(/纳税人识别号(?:（[^）]*）|\([^)]*\))?[：:]\s*([0-9A-Za-z]+)/);
        if (m) taxNo = m[1].trim();
      }
      if (!taxpayerName) {
        const m = s.match(/纳税人名称[：:]\s*(.+)/);
        if (m) taxpayerName = m[1].trim();
      }
      if (!period) {
        const m = s.match(/申报年月[：:]\s*([^\s]+)/);
        if (m) period = m[1].trim();
      }
      if (!batch) {
        const m = s.match(/申报批次[：:]\s*([^\s]+)/);
        if (m) batch = m[1].trim();
      }
      if (declaredTotal == null) {
        const m = s.match(/申报退税额[：:]\s*([0-9,，.]+)/);
        if (m) declaredTotal = parseMoney(m[1]);
      }
    }
  }
  return { taxNo, taxpayerName, period, batch, declaredTotal };
}

function isPurchaseHeaderRow(cells: Cell[]): Record<string, number> | null {
  const normed = cells.map(normHeader);
  const linkNo = normed.indexOf('关联号');
  const invoiceNo = normed.indexOf('进货凭证号');
  const refundableAmount = normed.indexOf('可退税额');
  if (linkNo < 0 || invoiceNo < 0 || refundableAmount < 0) return null;
  return {
    linkNo,
    invoiceNo,
    refundableAmount,
    sellerTaxNo: normed.indexOf('供货方纳税人识别号'),
    invoiceDate: normed.indexOf('开票日期'),
    hsCode: normed.indexOf('出口商品代码'),
    goodsName: normed.indexOf('商品名称'),
    quantity: normed.indexOf('数量'),
    taxableAmount: normed.indexOf('计税金额'),
    refundRate: normed.indexOf('退税率'),
  };
}

function isExportHeaderRow(cells: Cell[]): Record<string, number> | null {
  const normed = cells.map(normHeader);
  const linkNo = normed.indexOf('关联号');
  const contractNo = normed.indexOf('出口发票号');
  const declarationNo = normed.indexOf('出口货物报关单号');
  if (linkNo < 0 || contractNo < 0 || declarationNo < 0) return null;
  return {
    linkNo,
    contractNo,
    declarationNo,
    exportDate: normed.indexOf('出口日期'),
    hsCode: normed.indexOf('出口商品代码'),
    goodsName: normed.indexOf('出口商品名称'),
    quantity: normed.indexOf('出口数量'),
    fobUsd: normed.indexOf('美元离岸价'),
  };
}

/** 跳过打印分页重复的表头、列号行（1,2,3...）、合计行、声明/签章/页码行 */
function isDataLinkNo(val: string): boolean {
  return /^\d{10,30}$/.test(val);
}

export function parseRefundPurchaseGrid(rows: Cell[][], filename: string): RefundPurchaseGrid {
  const meta = extractMeta(rows);
  let cols: Record<string, number> | null = null;
  const lines: RefundPurchaseLine[] = [];

  for (let i = 0; i < rows.length; i++) {
    const cells = rows[i];
    const maybeHeader = isPurchaseHeaderRow(cells);
    if (maybeHeader) {
      cols = maybeHeader;
      continue;
    }
    if (!cols) continue;
    const linkNo = text(cells[cols.linkNo]);
    if (!isDataLinkNo(linkNo)) continue;

    const rowNo = i + 1;
    const invoiceNo = text(cells[cols.invoiceNo]);
    const refundableAmount = parseMoney(cells[cols.refundableAmount]);
    if (refundableAmount == null || !(refundableAmount > 0)) {
      throw new BadRequestException(`进货明细申报表第 ${rowNo} 行（关联号 ${linkNo}）的可退税额无效。`);
    }
    const at = (k: string) => (cols![k] >= 0 ? cells[cols![k]] : null);
    lines.push({
      row: rowNo,
      linkNo,
      invoiceNo,
      sellerTaxNo: text(at('sellerTaxNo')) || null,
      invoiceDate: text(at('invoiceDate')) || null,
      hsCode: text(at('hsCode')) || null,
      goodsName: text(at('goodsName')) || null,
      quantity: parseMoney(at('quantity')),
      taxableAmount: parseMoney(at('taxableAmount')),
      refundRate: parseMoney(at('refundRate')),
      refundableAmount: r2(refundableAmount),
    });
  }

  if (!cols) {
    throw new BadRequestException('未找到《外贸企业出口退税进货明细申报表》表头（需包含关联号、进货凭证号、可退税额）。');
  }
  if (!lines.length) {
    throw new BadRequestException('进货明细申报表中没有有效的退税明细行。');
  }
  const totalRefundable = r2(lines.reduce((s, l) => s + Math.round(l.refundableAmount * 100), 0) / 100);
  if (meta.declaredTotal != null && Math.abs(totalRefundable - meta.declaredTotal) > 0.05) {
    throw new BadRequestException(
      `进货明细可退税额合计 ¥${totalRefundable.toFixed(2)} 与表头申报退税额 ¥${meta.declaredTotal.toFixed(2)} 不一致，请确认文件完整。`,
    );
  }
  return { filename, meta, lines, totalRefundable };
}

export function parseRefundExportGrid(rows: Cell[][], filename: string): RefundExportGrid {
  const meta = extractMeta(rows);
  let cols: Record<string, number> | null = null;
  const lines: RefundExportLine[] = [];

  for (let i = 0; i < rows.length; i++) {
    const cells = rows[i];
    const maybeHeader = isExportHeaderRow(cells);
    if (maybeHeader) {
      cols = maybeHeader;
      continue;
    }
    if (!cols) continue;
    const linkNo = text(cells[cols.linkNo]);
    if (!isDataLinkNo(linkNo)) continue;

    const rowNo = i + 1;
    const contractNo = text(cells[cols.contractNo]);
    if (!contractNo) {
      throw new BadRequestException(`出口明细申报表第 ${rowNo} 行（关联号 ${linkNo}）缺少出口发票号（合同号）。`);
    }
    const at = (k: string) => (cols![k] >= 0 ? cells[cols![k]] : null);
    lines.push({
      row: rowNo,
      linkNo,
      contractNo,
      declarationNo: text(cells[cols.declarationNo]),
      exportDate: text(at('exportDate')) || null,
      hsCode: text(at('hsCode')) || null,
      goodsName: text(at('goodsName')) || null,
      quantity: parseMoney(at('quantity')),
      fobUsd: parseMoney(at('fobUsd')),
    });
  }

  if (!cols) {
    throw new BadRequestException('未找到《外贸企业出口退税出口明细申报表》表头（需包含关联号、出口发票号、出口货物报关单号）。');
  }
  if (!lines.length) {
    throw new BadRequestException('出口明细申报表中没有有效的出口明细行。');
  }
  return { filename, meta, lines };
}

function assertCompanyMatch(meta: RefundFilingMeta, label: string, company?: { name?: string | null; taxNo?: string | null }) {
  if (!company) return;
  const curTax = text(company.taxNo);
  const curName = normCompanyName(company.name);
  if (curTax && meta.taxNo && curTax.toUpperCase() === meta.taxNo.toUpperCase()) return;
  if (curName && meta.taxpayerName && curName !== normCompanyName(meta.taxpayerName)) {
    throw new BadRequestException(
      `${label}归属「${meta.taxpayerName}」，与当前所选公司主体「${company.name}」不一致，请切换公司后再导入。`,
    );
  }
}

export function pairRefundFiling(
  purchase: RefundPurchaseGrid,
  exportDoc: RefundExportGrid,
  company?: { name?: string | null; taxNo?: string | null },
): PairedRefundFiling {
  assertCompanyMatch(purchase.meta, '进货明细申报表', company);
  assertCompanyMatch(exportDoc.meta, '出口明细申报表', company);

  if (purchase.meta.period && exportDoc.meta.period && purchase.meta.period !== exportDoc.meta.period) {
    throw new BadRequestException(
      `两张申报表的申报年月不一致（进货：${purchase.meta.period}，出口：${exportDoc.meta.period}），请上传同一批次的两张表。`,
    );
  }
  if (purchase.meta.batch && exportDoc.meta.batch && purchase.meta.batch !== exportDoc.meta.batch) {
    throw new BadRequestException(
      `两张申报表的申报批次不一致（进货：${purchase.meta.batch}，出口：${exportDoc.meta.batch}），请上传同一批次的两张表。`,
    );
  }

  const exportByLink = new Map<string, RefundExportLine>();
  for (const line of exportDoc.lines) {
    const prev = exportByLink.get(line.linkNo);
    if (prev && prev.contractNo !== line.contractNo) {
      throw new BadRequestException(`出口明细申报表关联号 ${line.linkNo} 对应了多个不同的出口发票号，请核对原表。`);
    }
    if (!prev) exportByLink.set(line.linkNo, line);
  }

  const missingLinks: string[] = [];
  const byContract = new Map<string, { cents: number; lineCount: number; linkNos: string[]; decls: Set<string>; invs: Set<string> }>();

  for (const pLine of purchase.lines) {
    const eLine = exportByLink.get(pLine.linkNo);
    if (!eLine) {
      missingLinks.push(pLine.linkNo);
      continue;
    }
    const key = eLine.contractNo;
    let bucket = byContract.get(key);
    if (!bucket) {
      bucket = { cents: 0, lineCount: 0, linkNos: [], decls: new Set(), invs: new Set() };
      byContract.set(key, bucket);
    }
    bucket.cents += Math.round(pLine.refundableAmount * 100);
    bucket.lineCount += 1;
    bucket.linkNos.push(pLine.linkNo);
    if (eLine.declarationNo) bucket.decls.add(eLine.declarationNo);
    if (pLine.invoiceNo) bucket.invs.add(pLine.invoiceNo);
  }

  if (missingLinks.length) {
    const sample = missingLinks.slice(0, 5).join('、') + (missingLinks.length > 5 ? ` 等 ${missingLinks.length} 条` : '');
    throw new BadRequestException(`进货明细中有 ${missingLinks.length} 条关联号在出口明细中找不到对应记录（${sample}），请确认两张表为同一申报批次。`);
  }

  const contracts: PairedRefundContract[] = [...byContract.entries()].map(([contractNo, b]) => ({
    contractNo,
    matchedAmount: b.cents / 100,
    lineCount: b.lineCount,
    linkNos: b.linkNos,
    declarationNos: [...b.decls],
    invoiceNos: [...b.invs],
  }));

  const totalAmount = contracts.reduce((s, c) => s + Math.round(c.matchedAmount * 100), 0) / 100;

  return {
    meta: {
      taxNo: purchase.meta.taxNo ?? exportDoc.meta.taxNo,
      taxpayerName: purchase.meta.taxpayerName ?? exportDoc.meta.taxpayerName,
      period: purchase.meta.period ?? exportDoc.meta.period,
      batch: purchase.meta.batch ?? exportDoc.meta.batch,
      declaredTotal: purchase.meta.declaredTotal ?? exportDoc.meta.declaredTotal ?? totalAmount,
    },
    purchaseFilename: purchase.filename,
    exportFilename: exportDoc.filename,
    totalAmount,
    lineCount: purchase.lines.length,
    contracts,
  };
}
