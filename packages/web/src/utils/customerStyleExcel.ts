// #76 客户 × 款号统计导出（真 .xlsx：款号是 I27.230.03929 这种，走 exportDocXlsx 强制文本列，不会被 Excel 截成数字）
import { exportDocXlsx, numCell, type Block } from './docExcel';

export interface CustomerStyleExport {
  customerName: string;
  start?: string;
  end?: string;
  statusText: string;
  rows: Array<{ style_no: string; style_name: string; currency: string; order_count: number; order_nos: string[];
    qty: number; amount: number; unit_price: number; multi_price: boolean; min_price: number; max_price: number }>;
  totals: Array<{ currency: string; qty: number; amount: number; style_count: number }>;
}

/** 单价一栏：各单一致就是那个价；不一致写「均价 x（a~b）」 */
export const priceText = (r: { unit_price: number; multi_price: boolean; min_price: number; max_price: number }): string =>
  r.multi_price ? `均价 ${r.unit_price}（${r.min_price}~${r.max_price}）` : String(r.unit_price);

export function customerStyleBlocks(d: CustomerStyleExport): Block[] {
  const period = d.start || d.end ? `${d.start || '不限'} 至 ${d.end || '不限'}` : '不限';
  return [
    { kind: 'kv', perRow: 3, pairs: [['客户', d.customerName], ['建单日期', period], ['订单状态', d.statusText]] },
    {
      kind: 'table',
      head: ['款号', '款名', '币种', '订单数', '件数', '单价', '金额', '订单号'],
      rows: d.rows.map((r) => [
        r.style_no, r.style_name, r.currency, numCell(r.order_count, '0'), numCell(r.qty, '#,##0'),
        r.multi_price ? priceText(r) : numCell(r.unit_price, '#,##0.00##'), numCell(r.amount), r.order_nos.join('、'),
      ]),
      empty: '没有订单',
    },
    {
      kind: 'table',
      title: '合计（不同币种分开）',
      head: ['币种', '款数', '件数', '金额'],
      rows: d.totals.map((t) => [t.currency, numCell(t.style_count, '0'), numCell(t.qty, '#,##0'), numCell(t.amount)]),
    },
  ];
}

export function exportCustomerStyles(d: CustomerStyleExport): Promise<void> {
  const safe = (s: string) => String(s ?? '').replace(/[\\/:*?"<>|]/g, '-');
  return exportDocXlsx({
    sheetName: '客户款号统计',
    title: `客户款号统计 · ${d.customerName}`,
    filename: `客户款号统计_${safe(d.customerName)}_${d.start || '起'}_${d.end || '今'}.xlsx`,
    blocks: customerStyleBlocks(d),
  });
}
