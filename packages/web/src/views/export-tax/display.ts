import type { ReconcileInvoiceCheckStatus, ReconcileMatchStatus, ReconcileRow, ReconcileSuggestion } from '@i9/types';

/** 核销弹窗用的银行退库流水摘要（来自 ReconcileSuggestion 或银行流水列表行） */
export interface MatchBank {
  bankStatementId: number;
  bankSerialNo: string;
  txDate: string;
  creditAmount: number;
  remainingAmount: number;
}

/** 核销/补回写弹窗用的合同行摘要（来自对账列表行或三源详情响应） */
export type MatchRow = Pick<ReconcileRow,
  'contractNo' | 'refundableTotal' | 'matchId' | 'matchedAmount' | 'settlementSynced' | 'reconcileStatus' | 'suggestion'> & {
  suggestion: ReconcileSuggestion | null;
};

/**
 * 出口退税工作台的展示口径（金额/数量/状态文案）。
 * 金额列统一 tabular-nums + 千分位 + 两位小数（视觉验收基线）；未知值统一「—」。
 */
export function fmtNumber(value: unknown, digits = 2): string {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** 金额：¥20,424.96（负数 -¥1,000.00） */
export function fmtMoney(value: unknown, digits = 2): string {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return (n < 0 ? '-¥' : '¥') + fmtNumber(Math.abs(n), digits);
}

/** 美元金额：USD 19,800.00（报关明细的美元离岸价，不带人民币符号） */
export function fmtUsd(value: unknown, digits = 2): string {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return 'USD ' + n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** 数量：最多 5 位小数、去尾零 */
export function fmtQty(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString('zh-CN', { maximumFractionDigits: 5 });
}

export function fmtPercent(part: number, total: number): string {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) return '—';
  return (part / total * 100).toFixed(2) + '%';
}

/** 2026-12-09 → 12-09（银行退库列里的短日期） */
export function fmtMonthDay(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  const s = String(value);
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? m[2] + '-' + m[3] : s;
}

export type TagType = 'primary' | 'success' | 'warning' | 'danger' | 'info';

export const INVOICE_CHECK_STATUS: Record<ReconcileInvoiceCheckStatus, { label: string; tag: TagType }> = {
  MATCHED: { label: '一致', tag: 'success' },
  DIFF_WARN: { label: '有差异', tag: 'warning' },
  ABNORMAL_VOID: { label: '含红冲', tag: 'danger' },
  MISSING_INVOICE: { label: '缺发票', tag: 'info' },
  MISSING_DECLARATION: { label: '缺报关单', tag: 'info' },
};

export const RECONCILE_STATUS_LABEL: Record<ReconcileMatchStatus, string> = {
  CLOSED: '已核销',
  MATCHED_PENDING_SYNC: '待回写结算',
  READY_TO_MATCH: '可一键核销',
  INVOICED_WAIT_BANK: '已配票待退库',
  WAIT_INVOICE: '待配票',
};

export function taxStatusTag(status: string): TagType {
  if (status === '已使用') return 'success';
  if (status === '可使用') return 'primary';
  if (status === '部分已使用') return 'warning';
  return 'info';
}

export const BANK_MATCH_STATUS: Record<string, { label: string; tag: TagType }> = {
  UNMATCHED: { label: '未认领', tag: 'info' },
  PARTIAL: { label: '部分核销', tag: 'warning' },
  MATCHED: { label: '已核销', tag: 'success' },
};

export function matchStatusTag(status: string): { label: string; tag: TagType } {
  return BANK_MATCH_STATUS[status] ?? { label: status || '—', tag: 'info' };
}

const REFUND_STATUS: Record<string, string> = {
  ESTIMATED: '待测算',
  PARTIAL: '部分到账',
  RECEIVED: '已到账',
  NOT_APPLICABLE: '不适用',
};
export function refundStatusLabel(status: string | null | undefined): string {
  if (!status) return '—';
  return REFUND_STATUS[status] ?? status;
}

export const DECLARATION_ACTION_LABEL: Record<string, string> = {
  add: '新增',
  update: '更新',
  unchanged: '内容相同',
  older: '保留较新记录',
};
