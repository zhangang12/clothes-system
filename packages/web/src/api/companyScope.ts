import { http } from './index';
import type { CompanyOption } from '@/utils/companyScope';

export const pendingKinds = {
  sample_garment: { label: '样衣', menu: 'samples' },
  quotation: { label: '报价单', menu: 'quotes' },
  order_main: { label: '订单', menu: 'orders' },
  contract: { label: '合同', menu: 'contracts' },
  reconciliation: { label: '对账单', menu: 'reconciliations' },
  payment_request: { label: '付款申请', menu: 'payments' },
  prepayment: { label: '预付款', menu: 'payments' },
  settlement: { label: '结算单', menu: 'settlements' },
  export_invoice: { label: '出口发票', menu: 'export-invoices' },
  customs_doc: { label: '清关单据', menu: 'ai-tools' },
} as const;
export type PendingKind = keyof typeof pendingKinds;
export const classificationOptions = Object.entries(pendingKinds).filter(([kind]) => kind !== 'sample_garment' && kind !== 'quotation');
export interface PendingDoc {
  kind: PendingKind;
  id: number | string;
  no: string;
  label: string;
  party?: string | null;
  partyLabel?: string | null;
  styleNo?: string | null;
  customerPo?: string | null;
  businessDate?: string | null;
  dateLabel?: string | null;
  creatorName?: string | null;
  currency?: string | null;
  amount?: string | number | null;
  status?: string | null;
}
interface LinkedDoc extends Pick<PendingDoc, 'kind' | 'id' | 'no' | 'label'> {
  companyId: number | string | null;
  companyName?: string | null;
  shared?: boolean;
}
export interface DocumentFile { name: string; url: string }
export interface ContractEvidence {
  state: 'single' | 'mixed' | 'partial' | 'unknown' | 'none' | 'restricted';
  summary: string;
  contracts: { id: number; no: string; companyName: string | null; paths: string[]; files: DocumentFile[] }[];
}
export interface PendingDetail extends PendingDoc {
  facts: { label: string; value: string }[];
  contractEvidence: ContractEvidence;
  sources: LinkedDoc[];
  related: LinkedDoc[];
  files: DocumentFile[];
  canAssign: boolean;
  reason?: string;
  evidence?: string;
  needsNote?: boolean;
}
export interface AssignmentEntry { operator: string; time: string; description: string }
export type TransferDocument = Pick<PendingDoc, 'kind' | 'id' | 'label' | 'no'>;
export interface TransferPreview {
  fromCompany: CompanyOption;
  toCompany: CompanyOption;
  canKeepOrderCompany?: boolean;
  retainedOrders?: string[];
  retainedInvoices?: string[];
  documents: TransferDocument[];
  blockers: string[];
  version: string;
}
export interface TransferSource {
  id: number | string;
  company_id?: number | string | null;
  created_by?: number | string | null;
}
export const companyScopeApi = {
  previewTransfer: (kind: PendingKind, id: number | string, companyId: number, keepOrderCompany?: boolean) =>
    http.post<unknown, {data: TransferPreview}>(`/company-scope/${kind}/${id}/transfer-preview`, { companyId, keepOrderCompany }),
  transfer: (kind: PendingKind, id: number | string, companyId: number, version: string, note?: string, keepOrderCompany?: boolean) =>
    http.post<unknown, {data: {count: number}}>(`/company-scope/${kind}/${id}/transfer`, { companyId, version, note, keepOrderCompany }),
  history: (kind: PendingKind, id: number | string) =>
    http.get<unknown, {data: AssignmentEntry[]}>(`/company-assignments/${kind}/${id}`),
  options: () => http.get<unknown, {data: CompanyOption[]}>('/company-scope/options'),
  pending: (params: {page: number; size: number; kind?: PendingKind; keyword?: string}) =>
    http.get<unknown, {data: PendingDoc[]; total: number}>('/company-scope/pending', {params}),
  detail: ({kind, id}: Pick<PendingDoc, 'kind' | 'id'>) =>
    http.get<unknown, {data: PendingDetail}>(`/company-scope/pending/${kind}/${id}`),
  assign: ({kind, id}: PendingDoc, companyId: number, note?: string) =>
    http.post<unknown, {data: {assignedCount: number}}>(`/company-scope/pending/${kind}/${id}/assign`, {companyId, note}),
};
