import dayjs from 'dayjs';

/** 将 UTC ISO 时间转换为设备本地时间（YYYY-MM-DD HH:mm） */
export function fmtLocalDateTime(v: unknown): string {
  if (v == null || v === '') return '—';
  const d = dayjs(v as string);
  return d.isValid() ? d.format('YYYY-MM-DD HH:mm') : String(v);
}

/** 将日期或 UTC ISO 时间转换为设备本地日期（YYYY-MM-DD） */
export function fmtLocalDate(v: unknown): string {
  if (v == null || v === '') return '—';
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = dayjs(s);
  return d.isValid() ? d.format('YYYY-MM-DD') : s;
}

/** 数量格式化：去除小数点后多余尾零（如 500.0000 → 500） */
export function fmtQty(v: unknown): string {
  if (v == null || v === '') return '0';
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  return String(Number(n.toFixed(4)));
}

/** 比例格式化：去除 .00 尾零（如 30.00 → 30%） */
export function fmtRatio(v: unknown): string {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n)) return '0%';
  return `${Number(n.toFixed(2))}%`;
}

/** 单价格式化：保留 2 至 4 位有效小数，去除多余尾零 */
export function fmtUnitPrice(v: unknown): string {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n)) return '0.00';
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
}

/** 金额格式化：带币种符号/代码与两位小数 */
export function fmtCurrency(v: unknown, currency?: string | null): string {
  const n = Number(v ?? 0);
  const num = Number.isFinite(n)
    ? n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : '0.00';
  const code = (currency || 'CNY').trim().toUpperCase();
  const sym = code === 'CNY' || code === 'RMB' ? '¥' : code === 'USD' ? '$' : code === 'EUR' ? '€' : `${code} `;
  return `${sym}${num}`;
}

/** 门户合同操作流水动作映射 */
export function logActionLabel(action: string): string {
  const map: Record<string, string> = {
    PUSH: '已推送',
    UNPUSH: '撤销推送',
    STAMP: '供应商盖章',
    PAPER_STAMP: '补传纸质盖章件',
    SHIP: '确认出货',
    SHIP_WITHDRAW: '撤回发货',
    SHIP_APPROVE: '发货审批通过',
    SHIP_REJECT: '发货驳回',
    SHIP_DONE: '标记发货完成',
    RECONCILE: '对账完成',
    RETURN_RECONCILIATION: '对账单退回重对',
    INVOICE: '上传发票',
    INVOICE_ORIGINAL: '补传发票原件',
    REVISE_SUBMIT: '提交变更申请',
    REVISE_APPROVE: '合同明细/单价变更生效',
    REVISE_REJECT: '驳回变更申请',
    REVISE_CANCEL: '撤回变更申请',
  };
  return map[action] ?? action;
}

/** 操作人显示：纯数字内部用户 ID 显示为通用岗位称呼，不泄露内部编号 */
export function formatLogOperator(operator: unknown, operatorType?: string): string {
  const s = String(operator ?? '').trim();
  if (!s) return operatorType === 'SUPPLIER' ? '供应商' : '内部人员';
  if (/^\d+$/.test(s)) return operatorType === 'SUPPLIER' ? '供应商' : '内部业务/审批';
  return s;
}

export const PORTAL_FEEDBACK_OPEN_EVENT = 'datex:portal-feedback-open';
export const PORTAL_FEEDBACK_UNREAD_EVENT = 'datex:portal-feedback-unread';
