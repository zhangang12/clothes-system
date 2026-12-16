export interface PoPrice {
  unit_price?: number | null;
  currency?: string | null;
}

export interface PoDetail extends PoPrice {
  amount?: number | null;
  po_no: string | null;
  bds_order_no: string | null;
  order_qty: number | null;
  invoice_qty: number | null;
  unmatched?: boolean;
}

export interface OrderHeader extends PoPrice {
  style_no?: string | null;
  customer_po?: string | null;
  bds_order_no?: string | null;
  qty_total?: number | null;
}

export interface InvoicePoRow {
  style_no?: string | null;
  po_no?: string | null;
  bds_order_no?: string | null;
  quantity?: number | null;
}

export const text = (v: unknown) => typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
export const key = (v: unknown) => text(v).toUpperCase();
const split = (value?: string | null) => (value ?? '').split(/[,，;；、\n]+/).map(text).filter(Boolean);
const unique = (codes: string[]) => [...new Map(codes.map(code => [key(code), code])).values()];
export const qty = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;

export type MatrixData = {
  pos?: (InvoicePoRow & PoPrice & { payment_route?: string })[];
  rows?: { qtys?: number[]; po?: string; qty?: number }[];
};
export function readMatrix(data: unknown): MatrixData {
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch { return {}; }
  }
  return (data ?? {}) as MatrixData;
}

// 早期一行只有一个 PO。旧行未随表头更正时，不按排列顺序猜测新旧对应关系。
function normalizeLegacyRows(matrix: MatrixData, header: string[]): MatrixData {
  if (Array.isArray(matrix.pos) && matrix.pos.length) return matrix;
  if (!Array.isArray(matrix.rows) || !matrix.rows.some(row => text(row?.po))) return matrix;
  const pos = matrix.rows.map(row => ({ po_no: text(row?.po) }));
  const codes = new Set(pos.map(row => key(row.po_no)));
  if (header.length && (header.length !== codes.size || header.some(po => !codes.has(key(po))))) return {};
  return { pos, rows: [{ qtys: matrix.rows.map(row => row?.qty) }] };
}

// 一个 PO 可按目的地分成多列。尺码表缺项或与订单总件数不符时，不推算各列件数。
export function orderLines(order: OrderHeader, matrixData: unknown): PoDetail[] {
  const header = unique(split(order.customer_po));
  const matrix = normalizeLegacyRows(readMatrix(matrixData), header);
  const pos = Array.isArray(matrix.pos) ? matrix.pos : [];
  const headerBds = unique(split(order.bds_order_no));
  const hasPo = pos.some(p => text(p?.po_no));
  const hasBds = pos.some(p => text(p?.bds_order_no));
  const fallbackBds = !hasBds && headerBds.length === 1 ? headerBds[0] : null;
  const columns = hasPo || (pos.length && header.length <= 1)
    ? pos.map(p => ({ po: text(p?.po_no) || (!hasPo && header[0]) || '', bds: text(p?.bds_order_no) }))
    : (header.length ? header : ['']).map(po => ({ po, bds: '' }));
  const grouped = new Map<string, { po: string; bds: Set<string>; total: number; price: PoPrice }>();
  const groups = columns.map(({ po, bds }, i) => {
    const group = grouped.get(key(po)) ?? { po, bds: new Set<string>(), total: 0, price: pos[i] ?? {} };
    if (bds) group.bds.add(bds);
    grouped.set(key(po), group);
    return group;
  });

  const total = qty(order.qty_total);
  let sum = 0;
  const complete = (hasPo || header.length <= 1) && Array.isArray(matrix.rows) && matrix.rows.length > 0
    && matrix.rows.every(row => {
      if (!Array.isArray(row?.qtys) || row.qtys.length !== groups.length) return false;
      for (const [index, n] of row.qtys.entries()) {
        if (qty(n) === null) return false;
        groups[index].total += n;
        sum += n;
      }
      return true;
    }) && (total === null || sum === total);

  return [...grouped.values()].map(group => {
    const bds = unique([...group.bds]);
    const order_qty = complete ? group.total : grouped.size === 1 ? total : null;
    // 旧订单没有分 PO 报价，沿用原表头。显式 null 表示价格未填，不能用别的 PO 补价。
    const price = group.price.unit_price === undefined ? order.unit_price : group.price.unit_price;
    const unit_price = price == null ? null : Number(price);
    const currency = key(group.price.currency ?? order.currency) || null;
    const amount = unit_price == null || order_qty == null ? null : priceUnits(unit_price) * order_qty / 10000;
    return {
      ...(currency || unit_price != null ? { unit_price, currency, amount } : {}),
      po_no: group.po || null,
      bds_order_no: bds.length === 1 ? bds[0] : fallbackBds,
      order_qty,
      invoice_qty: 0,
    };
  });
}

export const priceUnits = (price: number) => Math.round(Number(price) * 10000);

export interface PoTotal { currency: string; amount: number | null }

// 与 DECIMAL(15,4) 同精度。缺少分列数量或价格时不把部分金额当总额，未匹配的发票行不计订单额。
export function poTotals(lines: readonly PoDetail[], order?: OrderHeader): PoTotal[] {
  const groups = new Map<string, number | null>();
  for (const line of lines) {
    if (line.unmatched || !line.currency || line.order_qty === 0) continue;
    const last = groups.get(line.currency);
    const sum = last === null || line.unit_price == null || line.order_qty == null
      ? null : (last ?? 0) + priceUnits(line.unit_price) * line.order_qty;
    groups.set(line.currency, sum);
  }
  // 旧表头有总件数、只有一个价格，无法还原各 PO 件数时仍可计算整单合计。
  if (groups.size === 1 && order?.qty_total != null) {
    const quotes = lines.filter(l => !l.unmatched && l.order_qty !== 0);
    const first = quotes[0];
    if (first?.unit_price != null && quotes.every(l => l.unit_price === first.unit_price && l.currency === first.currency))
      groups.set(first.currency, priceUnits(first.unit_price) * order.qty_total);
  }
  return [...groups].map(([currency, sum]) => ({ currency, amount: sum == null ? null : sum / 10000 }));
}
