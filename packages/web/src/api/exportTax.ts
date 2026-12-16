import type {
  BankRefundStatementItem,
  BindInvoiceContractPayload,
  ConfirmRefundMatchPayload,
  ConfirmRefundMatchResult,
  ReconcileDetailResponse,
  ReconcileRow,
  ReconcileSummary,
  RefundFilingMatchMode,
  SettlementCandidatesResponse,
  SyncMatchSettlementPayload,
  TaxDeclarationItem,
  TaxImportKind,
  TaxImportPreview,
  TaxInvoiceLineItem,
  TaxUploadPreviewResponse,
} from '@i9/types';
import { http } from './index';

/** 统一响应包：分页接口经 ResponseInterceptor 展开为 { data: items, total, ...附加字段 } */
export interface PagedResponse<T> {
  data: T[];
  total: number;
  page?: number;
  size?: number;
  /** GET /export-tax/reconcile 顶部 KPI 汇总（缺失时前端按不可用兜底） */
  summary?: ReconcileSummary;
}

function upload(file: File, fields?: Record<string, string | undefined>) {
  const data = new FormData();
  data.append('file', file);
  if (fields) {
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined && value !== null) data.append(key, value);
    }
  }
  return data;
}

/**
 * 出口退税三源（报关单 / 全量进项发票 / 银行电子退库流水）API。
 * 上传类接口超时：预览 60s（跨季度全量发票可超 10MB）；确认入库 120s。
 */
export interface RefundFilingBankCandidate {
  id: number;
  txDate: string;
  bankSerialNo: string;
  creditAmount: number;
  allocatedAmount: number;
  remaining: number;
  matchStatus: string;
  counterpartyName: string | null;
  remark: string | null;
  exactMatch: boolean;
}

export interface RefundFilingContractRow {
  declaredAmount?: number;
  contractNo: string;
  matchedAmount: number;
  lineCount: number;
  linkNos: string[];
  declarationNos: string[];
  invoiceNos: string[];
  alreadyMatched: boolean;
  /** 该合同已核销命中的水单ID（用于多选水单时防重复核销提示） */
  matchedBankIds?: number[];
  hasSettlement: boolean;
  settlementCount: number;
  defaultAllocations: Array<{ settlementId: number; amount: number; complete?: boolean }>;
}

export interface RefundFilingPreviewResponse {
  filingSignature?: string;
  pendingAmount?: number;
  meta: {
    taxNo: string | null;
    taxpayerName: string | null;
    period: string | null;
    batch: string | null;
    declaredTotal: number | null;
  };
  purchaseFilename: string;
  exportFilename: string;
  totalAmount: number;
  lineCount: number;
  contractCount: number;
  recommendedBank: RefundFilingBankCandidate | null;
  /** 多笔水单合并推荐（按瀑布流顺序） */
  recommendedBankStatementIds: number[];
  matchMode: RefundFilingMatchMode;
  matchHint: string;
  bankCandidates: RefundFilingBankCandidate[];
  contracts: RefundFilingContractRow[];
}

export const exportTaxApi = {
  // ── 现有报关单明细（Tab 2，向后兼容） ──────────────────────────────────
  list: (params: { page: number; size: number; keyword?: string; state?: string }) =>
    http.get<unknown, PagedResponse<TaxDeclarationItem>>('/export-tax', { params }),
  preview: (file: File) =>
    http.post<unknown, { data: TaxImportPreview }>('/export-tax/preview', upload(file), { timeout: 60000 }),
  confirm: (file: File, token: string) =>
    http.post<unknown, { data: TaxImportPreview['counts'] }>('/export-tax/import', upload(file, { token }), { timeout: 120000 }),

  // ── 统一三源智能预览 / 确认入库 ───────────────────────────────────────
  uploadPreview: (file: File) =>
    http.post<unknown, { data: TaxUploadPreviewResponse }>('/export-tax/upload/preview', upload(file), { timeout: 60000 }),
  uploadConfirm: (file: File, kind: TaxImportKind, token: string) =>
    http.post<unknown, { data: { kind: TaxImportKind; result: Record<string, number> } }>(
      '/export-tax/upload/confirm', upload(file, { kind, token }), { timeout: 120000 }),
  previewRefundFiling: (files: File[]) => {
    const data = new FormData();
    for (const f of files) data.append('files', f);
    return http.post<unknown, { data: RefundFilingPreviewResponse }>('/export-tax/refund-filing/preview', data, { timeout: 60000 });
  },

  // ── Tab 3 退税进项发票 ────────────────────────────────────────────────
  listInvoices: (params: {
    page: number;
    size: number;
    keyword?: string;
    /** UNMATCHED / MULTI / MANUAL / AUTO_REMARK，后端可能支持逗号分隔（UNMATCHED,MULTI） */
    matchSource?: string;
    status?: string;
  }) => http.get<unknown, PagedResponse<TaxInvoiceLineItem>>('/export-tax/invoices', { params }),
  bindInvoiceContract: (payload: BindInvoiceContractPayload) =>
    http.patch<unknown, { data: { updated: number } }>('/export-tax/invoices/bind-contract', payload),

  // ── Tab 4 银行退库流水 ────────────────────────────────────────────────
  listBankStatements: (params: {
    page: number;
    size: number;
    keyword?: string;
    matchStatus?: string;
    dateFrom?: string;
    dateTo?: string;
  }) => http.get<unknown, PagedResponse<BankRefundStatementItem>>('/export-tax/bank-statements', { params }),

  // ── Tab 1 三源对账闭环 ────────────────────────────────────────────────
  reconcile: (params: {
    page: number;
    size: number;
    keyword?: string;
    /** ReconcileMatchStatus（支持逗号分隔多值） */
    status?: string;
    /** ReconcileInvoiceCheckStatus（支持逗号分隔多值） */
    checkStatus?: string;
    /** '1' = 仅看有银行退库推荐的行（三源对账的「仅看有推荐」快捷筛选） */
    hasSuggestion?: string;
  }) => http.get<unknown, PagedResponse<ReconcileRow>>('/export-tax/reconcile', { params }),
  reconcileDetail: (contractNo: string) =>
    http.get<unknown, { data: ReconcileDetailResponse }>('/export-tax/reconcile/detail', { params: { contractNo } }),
  settlementCandidates: (contractNo: string, amount: number) =>
    http.get<unknown, { data: SettlementCandidatesResponse }>(
      '/export-tax/reconcile/settlement-candidates', { params: { contractNo, amount } }),
  confirmMatch: (payload: ConfirmRefundMatchPayload) =>
    http.post<unknown, { data: ConfirmRefundMatchResult }>('/export-tax/reconcile/match', payload),
  syncMatchSettlement: (matchId: number, payload: SyncMatchSettlementPayload) =>
    http.post<unknown, { data: unknown }>(`/export-tax/reconcile/${matchId}/sync-settlement`, payload),
  revokeMatch: (matchId: number) =>
    http.delete<unknown, { data: unknown }>(`/export-tax/reconcile/${matchId}`),
};
