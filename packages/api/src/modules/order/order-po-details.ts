import { OrderHeader, PoDetail, InvoicePoRow, readMatrix, orderLines, key, text, qty } from './order-po-lines';
import { currentInvoiceRefs } from './order-po-refs';
export * from './order-po-lines';

// 仅接收按订单 ID 及权限筛选后的有效发票。null 表示无权读取，空数组表示确实没有开票。
export function buildPoDetails(
  order: OrderHeader, matrixData: unknown, invoiceRows: readonly InvoicePoRow[] | null = [],
): PoDetail[] {
  const matrix = readMatrix(matrixData);
  const lines = orderLines(order, matrix);
  if (!invoiceRows) return lines.map(line => ({ ...line, invoice_qty: null }));
  const unmatched = new Map<string, PoDetail>();
  for (const originalRow of invoiceRows) {
    const row = currentInvoiceRefs(order, matrix, originalRow, lines);
    const po = key(row.po_no), bds = key(row.bds_order_no);
    const differentStyle = key(row.style_no) && key(order.style_no) && key(row.style_no) !== key(order.style_no);
    const hits = differentStyle ? [] : lines.filter(line =>
      (!po || key(line.po_no) === po) && (!bds || key(line.bds_order_no) === bds));
    let line: PoDetail;
    if (hits.length === 1) {
      line = hits[0];
    } else {
      const identifier = JSON.stringify([po, bds]);
      line = unmatched.get(identifier) ?? {
        po_no: text(row.po_no) || null, bds_order_no: text(row.bds_order_no) || null,
        order_qty: null, invoice_qty: 0, unmatched: true,
      };
      unmatched.set(identifier, line);
    }
    const amount = qty(row.quantity);
    line.invoice_qty = amount === null || line.invoice_qty === null ? null : line.invoice_qty + amount;
  }
  return [...lines, ...unmatched.values()];
}
