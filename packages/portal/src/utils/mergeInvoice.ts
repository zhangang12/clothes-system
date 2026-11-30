/**
 * 合并开票（2026-10 #135 daisy「开票是否可以统一开一张呢」）的页面逻辑：
 * 勾选的合同各有一张待开票对账单，发票金额须等于这几张的合计（±¥0.01，与后端同口径）。
 */
export interface InvoiceableContract {
  contract_id: number;
  company_id?: number;
  company_name?: string;
  contract_no: string;
  style_nos?: string | null;
  reconcile_no?: string | null;
  amount: number | null;
  selectable: boolean;
  reason?: string | null;
}

/** 勾选的合同的对账金额合计（按分累加，免得浮点尾差） */
export function pickedTotal(list: InvoiceableContract[], picked: number[]): number {
  const set = new Set(picked.map(Number));
  return list
    .filter((c) => set.has(Number(c.contract_id)) && c.selectable)
    .reduce((s, c) => s + Math.round((Number(c.amount) || 0) * 100), 0) / 100;
}

/** 提交前检查，返回要提示的话；没问题返回 null */
export function mergeInvoiceError(input: { picked: number[]; invoiceNo: string; invoiceAmount: string | number; total: number }): string | null {
  if (input.picked.length < 2) return '请至少勾选 2 张合同';
  if (!String(input.invoiceNo ?? '').trim()) return '请填写发票号';
  const amt = Number(input.invoiceAmount);
  if (!(amt > 0)) return '请填写发票金额';
  if (Math.abs(amt - input.total) > 0.01) return `发票金额 ¥${amt.toFixed(2)} 与所选合同对账金额合计 ¥${input.total.toFixed(2)} 不一致`;
  return null;
}
