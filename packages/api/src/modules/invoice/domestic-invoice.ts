import { BadRequestException } from '@nestjs/common';
import type { InvoiceParsedRow } from '../export-tax/tax-invoice-workbook';

export interface DomesticSource {
  order_id: number;
  order_no: string;
  invoice_no: string;
  style_no: string;
  po_no: string;
  bds_order_no: string;
}
export interface DomesticBill {
  invoice_no: string;
  buyer: string;
  buyer_tax_no: string | null;
  issued_on: string;
  cents: number;
  remark: string;
  issue: string;
}
const clean = (s: unknown) =>
  String(s ?? '')
    .trim()
    .toUpperCase();
export const cents = (n: number | string) => Math.round(Number(n) * 100);

export function aggregateDomestic(rows: InvoiceParsedRow[], company: { name: string; tax_no?: string }) {
  const invoices = new Map<string, DomesticBill>();
  for (const row of rows) {
    if (
      clean(row.sellerName) !== clean(company.name) ||
      (clean(company.tax_no) && clean(row.sellerTaxNo) !== clean(company.tax_no))
    ) {
      throw new BadRequestException('第 ' + row.row + ' 行销方与当前公司不符，请核对公司及开具发票原表');
    }
    const item: DomesticBill = invoices.get(row.invoiceNo) || {
      invoice_no: row.invoiceNo,
      buyer: row.buyerName,
      buyer_tax_no: row.buyerTaxNo,
      issued_on: row.issueDate,
      cents: 0,
      remark: '',
      issue: '',
    };
    if (item.buyer !== row.buyerName || item.buyer_tax_no !== row.buyerTaxNo || item.issued_on !== row.issueDate) {
      throw new BadRequestException('同一发票的购方或开票日期不一致，请核对第 ' + row.row + ' 行');
    }
    if (!row.isPositive || row.invoiceStatus !== '正常') item.issue = '红冲、作废或状态异常，请单独核对';
    if (row.remark && !item.remark.split('\n').includes(row.remark)) {
      item.remark = [item.remark, row.remark].filter(Boolean).join('\n');
      if (item.remark.length > 500)
        throw new BadRequestException('同票备注合计超过 500 字，请核对第 ' + row.row + ' 行');
    }
    item.cents += cents(row.totalAmount);
    invoices.set(row.invoiceNo, item);
  }
  return [...invoices.values()].map((b) => ({ ...b, issue: b.issue || (b.cents > 0 ? '' : '金额非正，请核对') }));
}

// 同一订单多行 PO 合并为一个候选。备注出现多个订单、互相矛盾或无精确编号时，交由经办人选择。
export function indexDomesticOrders(sources: DomesticSource[]) {
  const byCode = new Map<string, Set<number>>();
  for (const row of sources) {
    for (const term of [row.invoice_no, row.order_no, row.style_no, row.po_no, row.bds_order_no]) {
      for (const code of clean(term)
        .split(/[,，;；、\s/]+/)
        .filter(Boolean)) {
        if (!byCode.has(code)) byCode.set(code, new Set());
        byCode.get(code)!.add(+row.order_id);
      }
    }
  }
  return (remark: string) => {
    const ids = new Set<number>();
    const tokens = clean(remark).match(/[A-Z0-9]+(?:[-_.][A-Z0-9]+)*/g) || [];
    for (const token of tokens) {
      const matched = byCode.get(token);
      // 备注列可能列有多笔 PO，仅能识别其中一笔时不应把整票挂到该订单。
      if (!matched && token.length >= 6 && /\d{3}/.test(token)) return [];
      for (const id of matched || []) ids.add(id);
    }
    return ids.size === 1 ? [...ids] : [];
  };
}
