/**
 * #76 D 清关单据从订单出（qiao：「根据源文件可生成报关资料和清关资料」——不用再上传一次 PO）。
 *  - 订单上挂了客人 PO 原件（第三期「导入客人 PO」自动挂的）：读原件，材质/性别/HS/条码这些列都在；
 *    同一份 PO 常常含别的订单的款，只留所选订单的款号，丢掉的计入「跳过」让人看得见；
 *  - 没挂原件：用订单的尺码数量表（PO 号 × 款 × 色 × 码 × 件数，单价用订单单价），材质/性别/HS/条码订单上没有，留空待补；
 *  - 抬头按客户资料（第三期的「单据抬头」）带出，只带有值的。
 */
import type { PoLine, SheetScan } from './customsDocs';

export interface OrderForDocs {
  id: number | string;
  order_no: string;
  style_no?: string | null;
  style_name?: string | null;
  unit_price?: number | string | null;
  att_po?: string | null;
  customer_id?: number | string | null;
  buyer_id?: number | string | null;
  matrix?: { matrix_data?: any } | null;
}

export type OrderScan = SheetScan & { fromOrder?: true; styleFilter?: Set<string>; orderNo?: string };

const txt = (v: unknown) => String(v ?? '').trim();

/** 尺码表的行，兼容老的平铺行 {style,color,size,po,qty} → 统一成 {style,color,size,cells:[{po,qty}]} */
function matrixRows(o: OrderForDocs): { style: string; color: string; size: string; cells: { po: string; qty: number }[] }[] {
  const md = o.matrix?.matrix_data ?? {};
  const pos: any[] = Array.isArray(md.pos) ? md.pos : [];
  const rows: any[] = Array.isArray(md.rows) ? md.rows : [];
  const head = txt(o.style_no);
  return rows.map((r) => {
    const style = txt(r?.style_no ?? r?.style) || head;
    const cells = Array.isArray(r?.qtys)
      ? r.qtys.map((q: any, i: number) => ({ po: txt(pos[i]?.po_no), qty: Number(q) || 0 }))
      : [{ po: txt(r?.po), qty: Number(r?.qty) || 0 }];
    return { style, color: txt(r?.color), size: txt(r?.size), cells };
  });
}

/** 这张订单涉及的款号：尺码表里有件数的行的款号；尺码表空就是订单头的款号 */
export function orderStyles(o: OrderForDocs): string[] {
  const out = new Set<string>();
  for (const r of matrixRows(o)) if (r.style && r.cells.some((c) => c.qty > 0)) out.add(r.style);
  if (!out.size && txt(o.style_no)) out.add(txt(o.style_no));
  return [...out];
}

/** 订单尺码表 → PO 明细行（没有原件时用） */
export function orderToPoLines(o: OrderForDocs): PoLine[] {
  const price = Number(o.unit_price) || 0;
  const out: PoLine[] = [];
  matrixRows(o).forEach((r, ri) => {
    for (const c of r.cells) {
      if (!(c.qty > 0)) continue;
      out.push({
        poNo: c.po, style: r.style, styleName: txt(o.style_name), color: r.color,
        composition: '', gender: '', hsCode: '', size: r.size, qty: c.qty, price,
        amount: Math.round(c.qty * price * 100) / 100, barcode: '', srcRow: ri + 1,
      });
    }
  });
  return out;
}

/** 包成一张「工作表」，后面装箱/对账/导出照常走；没有原表，所以不能「核对列」 */
export function orderToScan(o: OrderForDocs): OrderScan {
  const lines = orderToPoLines(o);
  const poNos = [...new Set(lines.map((l) => l.poNo).filter(Boolean))];
  return {
    name: `订单 ${o.order_no}（尺码表）`, rows: [], headerRow: -1, cols: {}, lines, skipped: [], poNos,
    totalQty: lines.reduce((t, l) => t + l.qty, 0), isPerPo: false, fromOrder: true, orderNo: o.order_no,
  };
}

/** 重算一张表的派生字段（行数变了之后） */
function refresh(s: OrderScan): OrderScan {
  s.poNos = [...new Set(s.lines.map((l) => l.poNo).filter(Boolean))];
  s.totalQty = s.lines.reduce((t, l) => t + l.qty, 0);
  return s;
}

/** PO 原件里只留所选订单的款号；丢掉的按「不是所选订单的款号」计入跳过。记下筛选，改列映射重算后再套一次 */
export function filterScanToStyles(s: OrderScan, styles: Set<string>): OrderScan {
  s.styleFilter = styles;
  if (!styles.size) return s;
  const drop = s.lines.filter((l) => !styles.has(l.style));
  if (!drop.length) return s;
  s.lines = s.lines.filter((l) => styles.has(l.style));
  const samples = [...new Set(drop.map((l) => l.style))].slice(0, 3).map((st) => `款号 ${st}`);
  s.skipped = [...s.skipped.filter((k) => k.reason !== '不是所选订单的款号'), { reason: '不是所选订单的款号', count: drop.length, samples }];
  return refresh(s);
}

/** 订单上最后一份 xlsx 原件（PDF/图片读不出件数） */
export function latestXlsxUrl(att?: string | null): string | null {
  const urls = String(att ?? '').split(',').map((u) => u.trim()).filter(Boolean);
  const path = (u: string) => { try { return decodeURIComponent(u.split('?p=')[1] ?? u); } catch { return u; } };
  const xs = urls.filter((u) => /\.xlsx$/i.test(path(u)));
  return xs.length ? xs[xs.length - 1] : null;
}

const firstLine = (v: unknown) => txt(v).split(/\r?\n/).map((s) => s.trim()).find(Boolean) ?? '';

/**
 * 客户资料 → 单据抬头。开票给订单的客户（中间商或直接客户），收货人优先取最终买家的收货人。
 * 只返回有值的字段，没值的不碰界面上原来的。
 */
export function headerPrefill(customer: any | null, buyer: any | null): {
  issuedToPl?: string; issuedToInv?: string; issuedToShort?: string; consignee?: string; buyerCompany?: string;
} {
  const out: Record<string, string> = {};
  if (customer) {
    const name = txt(customer.legal_name) || txt(customer.name);
    const addr = txt(customer.legal_address).split(/\r?\n/).map((s) => s.trim()).filter(Boolean).join(', ');
    if (name) { out.issuedToInv = name; out.buyerCompany = name; out.issuedToPl = [name, addr].filter(Boolean).join('  '); }
    if (txt(customer.name)) out.issuedToShort = txt(customer.name);
  }
  const cons = buyer
    ? (firstLine(buyer.consignee) || txt(buyer.legal_name) || txt(buyer.name))
    : firstLine(customer?.consignee);
  if (cons) out.consignee = cons;
  return out;
}
