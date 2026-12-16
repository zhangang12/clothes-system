import { BadRequestException } from '@nestjs/common';
import { orderLines, OrderHeader, PoDetail, InvoicePoRow } from './order-po-lines';

const text = (v: unknown) => String(v ?? '').trim();
const key = (v: unknown) => text(v).toUpperCase();
const codes = (v: unknown) => text(v).split(/[,，;；、\n]+/).map(text).filter(Boolean);
const distinct = (values: string[]) => [...new Map(values.filter(Boolean).map(s => [key(s), s])).values()];
type Fields = Pick<InvoicePoRow, 'po_no' | 'style_no' | 'bds_order_no'>;
type Correction = { from: Fields; to: Fields };
const refs = (order: OrderHeader, line: Fields): Fields => ({
  style_no: text(order.style_no) || null, po_no: text(line.po_no) || null, bds_order_no: text(line.bds_order_no) || null,
});
const identical = (a: Fields, b: Fields) => a.style_no === b.style_no && a.po_no === b.po_no && a.bds_order_no === b.bds_order_no;
const matches = (a: Fields, b: Fields) => key(a.po_no) === key(b.po_no)
  && (!a.bds_order_no || key(a.bds_order_no) === key(b.bds_order_no))
  && (!a.style_no || key(a.style_no) === key(b.style_no));
const history = (matrix: any): Correction[] => Array.isArray(matrix?.po_corrections) ? matrix.po_corrections : [];

// 仅在本订单内维护经办人明确更正过的对应关系。发票、收汇及结算凭证原值均不重写。
export function alignOrderRefs(before: OrderHeader | null, next: OrderHeader, old: any, input: any, raw = input) {
  const prior = before ? orderLines(before, old) : [];
  const source = input === undefined ? old : input;
  const matrix = { ...source };
  delete matrix.po_corrections;
  const pos: any[] = Array.isArray(source?.pos) ? source.pos.map((p: any) => {
    const copy = { ...p };
    delete copy.original_po_no;
    return copy;
  }) : [];
  if (Array.isArray(source?.pos)) matrix.pos = pos;
  for (const [field, column, limit] of [['customer_po', 'po_no', 255], ['bds_order_no', 'bds_order_no', 100]] as const) {
    const values = (ps: any[]) => distinct(ps.map(p => text(p?.[column])));
    const previous = values(Array.isArray(old?.pos) ? old.pos : []);
    const incoming = values(pos);
    const header = distinct(codes(next[field]));
    const changed = before && text(before[field]) !== text(next[field]);
    if (changed && previous.length && JSON.stringify(previous) === JSON.stringify(incoming)
        && previous.map(key).join() !== header.map(key).join()) {
      if (previous.length !== 1 || header.length > 1 || (column === 'bds_order_no' && prior.length > 1)) {
        throw new BadRequestException('请在尺码数量表中逐列修改 PO 号和 BDS 订单号');
      }
      for (const p of pos) if (text(p[column])) p[column] = header[0] || '';
    } else if (incoming.length && (!before || JSON.stringify(previous) !== JSON.stringify(incoming))) {
      const value = incoming.join(', ');
      if (value.length > limit) throw new BadRequestException('订单汇总的 PO 号或 BDS 订单号过长，请核对');
      next[field] = value;
    } else if (previous.length && !incoming.length && pos.length && column === 'bds_order_no' && !changed) {
      next[field] = null;
    }
  }
  const current = orderLines(next, matrix);
  const byPo = new Map(current.map(line => [key(line.po_no), line]));
  const renamed = new Map<string, string>();
  if (before && Array.isArray(raw?.pos)) raw.pos.forEach((p: any, index: number) => {
    const from = key(p?.original_po_no), to = key(pos[index]?.po_no);
    if (!from || from === to) return;
    if (!to || !prior.some(line => key(line.po_no) === from) || !byPo.has(to)) {
      throw new BadRequestException('原 PO 号已变化，请刷新订单后再更正');
    }
    // 同一个 PO 按目的地拆列时，原号仍在的部分保持原关联。
    if (byPo.has(from)) return;
    if (prior.some(l => key(l.po_no) === to))
      throw new BadRequestException('更正后的 PO 号已用于其他批次，请核对后再保存');
    if (renamed.has(from) && renamed.get(from) !== to)
      throw new BadRequestException('同一原 PO 不能同时更正为两个号码，请核对');
    renamed.set(from, to);
  });
  if (prior.length === 1 && current.length === 1 && prior[0].po_no && current[0].po_no)
    renamed.set(key(prior[0].po_no), key(current[0].po_no));

  const corrections = before ? history(old).map(c => ({ ...c })) : [];
  for (const line of prior) {
    const po = key(line.po_no);
    const target = byPo.get(renamed.get(po) ?? po);
    if (!target) continue;
    const from = refs(before, line), to = refs(next, target);
    if (identical(from, to)) continue;
    for (const c of corrections) if (identical(c.to, from)) c.to = to;
    if (!corrections.some(c => identical(c.from, from))) corrections.push({ from, to });
  }
  const active = corrections.filter(c => !identical(c.from, c.to));
  for (const c of active) {
    if (key(c.from.po_no) !== key(c.to.po_no) && byPo.has(key(c.from.po_no)))
      throw new BadRequestException('该 PO 号已更正并关联原单，不可重复用于另一批次');
  }
  if (active.length) matrix.po_corrections = active;
  return source == null && !active.length ? source : matrix;
}

// 只在已校验公司权限及订单 ID 的范围内调用。不能按款号或数量猜测历史单据归属。
export function currentInvoiceRefs<T extends InvoicePoRow>(order: OrderHeader, matrix: unknown, row: T, lines: PoDetail[])
    : T & { issued_refs?: Fields } {
  const hit = history(matrix).find(c => matches(row, c.from) && lines.some(l => identical(refs(order, l), c.to)));
  const candidate = hit?.to ?? row;
  const matching = lines.filter(l => (!candidate.po_no || key(l.po_no) === key(candidate.po_no)) &&
    (!candidate.bds_order_no || key(l.bds_order_no) === key(candidate.bds_order_no)));
  if (matching.length !== 1 || (candidate.style_no && order.style_no && key(candidate.style_no) !== key(order.style_no))) return row;
  const line = matching[0];
  const current = { style_no: order.style_no || candidate.style_no || null, po_no: line.po_no || null, bds_order_no: line.bds_order_no || null };
  const original = refs(row, row);
  return identical(original, current) ? row : { ...row, ...current, issued_refs: original };
}
