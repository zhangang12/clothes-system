/**
 * 合并开票（#135 跨合同 + #232/#233 同合同多对账单）：
 * 勾选待开票的对账单（同合同或跨合同均可），发票金额须等于这几张的合计（±¥0.01，与后端同口径）。
 */
export interface InvoiceableContract {
  reconcile_id?: number | null;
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

/** 候选项唯一键：优先使用 reconcile_id（支持同一合同多张对账单），缺省回退 contract_id */
export function invoiceCandidateKey(item: Pick<InvoiceableContract, 'reconcile_id' | 'contract_id'>): number {
  return Number(item.reconcile_id ?? item.contract_id);
}

/** 勾选的对账单金额合计（按分累加，免得浮点尾差） */
export function pickedTotal(list: InvoiceableContract[], picked: number[]): number {
  const set = new Set(picked.map(Number));
  return list
    .filter((c) => set.has(invoiceCandidateKey(c)) && c.selectable)
    .reduce((s, c) => s + Math.round((Number(c.amount) || 0) * 100), 0) / 100;
}

/** 提交前检查，返回要提示的话；没问题返回 null */
export function mergeInvoiceError(input: { picked: number[]; invoiceNo: string; invoiceAmount: string | number; total: number }): string | null {
  if (input.picked.length < 2) return '请至少勾选 2 张对账单';
  if (!String(input.invoiceNo ?? '').trim()) return '请填写发票号';
  const amt = Number(input.invoiceAmount);
  if (!(amt > 0)) return '请填写发票金额';
  if (Math.abs(amt - input.total) > 0.01) return `发票金额 ¥${amt.toFixed(2)} 与所选对账单金额合计 ¥${input.total.toFixed(2)} 不一致`;
  return null;
}
