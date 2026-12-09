import type { InvoiceFeeKind } from './invoice-fees';

export type CheckStatus = 'done' | 'todo' | 'warn' | 'restricted';
export type CheckAction =
  | { type: 'open_add_receipt' | 'open_items'; label: string }
  | { type: 'open_conversion' | 'upload_receipt_slip'; label: string; receipt_id: number }
  | { type: 'open_fee'; label: string; receipt_id: number; kind?: InvoiceFeeKind }
  | { type: 'open_receipts'; label: string }
  | { type: 'route'; label: string; route: string };

export interface CheckItem {
  key: string;
  title: string;
  scope: string;
  status: CheckStatus;
  state_label: string;
  detail: string;
  owner: string;
  action?: CheckAction;
  // 次操作入口（如「货款收汇」行同时挂「核实扣费」），主 action 保持不变，向后兼容
  secondary_action?: CheckAction;
  files?: string[];
}
export interface CheckStage {
  key: 'collection' | 'conversion' | 'settlement' | 'refund';
  title: string;
  status: CheckStatus;
  summary: string;
  items: CheckItem[];
}
/** 系统内已核验的原件记录（如电子税务局报关单 / 数电进项专票），用于单票核对原件区自动闭环 */
export interface ArchiveLinkedRecord {
  label: string;
  detail: string;
  route: string;
}
export interface ArchiveBucket {
  kind: string;
  required: boolean;
  status: CheckStatus;
  source_files: { name: string; url: string; source: string }[];
  uploaded_docs: { id: number; name: string; url: string; created_by: number | null; can_delete: boolean }[];
  /** 系统核验记录：有记录即可判定该原件桶已完成 */
  linked_records?: ArchiveLinkedRecord[];
}
export interface InvoiceCheckResponse {
  invoice_no: string;
  summary: {
    closed: boolean; business_done: boolean; has_restricted: boolean;
    todo_count: number; headline: string; blockers: string[];
    archive_count: number; archive_required: number; missing_archives: string[];
  };
  stages: CheckStage[];
  archives: ArchiveBucket[];
}
