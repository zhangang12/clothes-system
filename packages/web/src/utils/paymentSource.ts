export const sourceHeaders = [
  '款号',
  '合同号',
  '发货批次',
  '材料／加工／费用',
  '颜色',
  '定数',
  '实发数',
  '原单价',
  '含税金额',
  '不含税金额',
  '依据',
];
const display = (n: any, digits: number) =>
  n == null ? '—' : Number(n).toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: 4 });
export function sourceRows(group: any): string[][] {
  return group.rows.map((r: any) => [
    r.style_no || '—',
    r.contract_no || group.contract_no || '—',
    r.ship_no || '—',
    r.item_name || '—',
    r.color || '—',
    display(r.ordered, 0),
    display(r.qty, 0),
    display(r.price, 2),
    display(r.amount, 2),
    r.extax == null ? '待核' : Number(r.extax).toFixed(2),
    r.remark || '发货明细',
  ]);
}
export function sourceVoucher(group: any) {
  const invoice = group.repeated_invoice
    ? ['合并开票，见同组首张对账单']
    : [
        group.invoice_parts?.length
          ? group.invoice_parts.map((part: {invoice_no: string; invoice_amount: number}) => `发票 ${part.invoice_no}（${display(part.invoice_amount, 2)}）`).join('、')
          : '发票 ' + (group.invoice_no || '待核实'),
        (group.invoice_group ? '本单开票分摊 ' : '开票金额 ') +
          (group.invoice_amount == null ? '待核实' : display(group.invoice_amount, 2)),
        '开票日期 ' + (group.invoice_date || '待核实'),
      ];
  return [
    group.supplier,
    group.currency || 'CNY',
    '来源对账合计 ' + display(group.total_amount, 2),
    '不含税小计 ' + (group.net == null ? '待核实' : Number(group.net).toFixed(2)),
    ...invoice,
  ]
    .filter(Boolean)
    .join('　');
}
