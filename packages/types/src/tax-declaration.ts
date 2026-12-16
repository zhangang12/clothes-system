export const TAX_DECLARATION_COLUMNS = [
  '出口货物报关单号', '出口合同号', '出口日期', '数据类型', '征免类型', '申报业务',
  '海关商品代码', '海关商品名称', '监管方式', '成交方式', '成交单位', '成交数量',
  '成交货币', '成交总价', '美元离岸价', '人民币离岸价', '法定单位', '法定出口数量',
  '第二计量单位', '第二单位出口数量', '导入时间',
] as const;

export type TaxColumn = typeof TAX_DECLARATION_COLUMNS[number];
export type TaxSourceValues = Record<TaxColumn, string>;
export type TaxImportAction = 'add' | 'update' | 'unchanged' | 'older';

export interface TaxImportLine {
  row: number;
  declarationNo: string;
  contractNo: string;
  action: TaxImportAction;
  changes: { field: TaxColumn; before: string; after: string }[];
}
export interface TaxImportPreview {
  companyId: number;
  token: string;
  counts: Record<TaxImportAction, number>;
  duplicateRows: number;
  lines: TaxImportLine[];
  /** 报关单重导时「可使用 → 已使用」的状态变更行（前端浅绿高亮） */
  statusChanges?: TaxDeclarationStatusChange[];
}
export interface TaxDeclarationItem {
  declaration_no: string;
  source_values: TaxSourceValues;
  source_file: string;
}

// =============================================================================
// 出口退税三源自动对账与闭环（2026-12-09 Phase 1 + 2）
// =============================================================================

/** 统一三源导入类型：报关单 / 全量进项发票 / 银行对账流水 */
export type TaxImportKind = 'declaration' | 'invoice' | 'bank';

export interface TaxDeclarationStatusChange {
  declarationNo: string;
  contractNo: string;
  /** 原「数据类型」 */
  before: string;
  /** 重导后「数据类型」 */
  after: string;
}

/** 进项发票行解析结果（预览态） */
export interface TaxInvoiceLinePreview {
  row: number;
  invoiceNo: string;
  lineSeq: number;
  sellerTaxNo: string | null;
  sellerName: string;
  buyerTaxNo: string | null;
  buyerName: string;
  issueDate: string;
  taxCategoryCode: string | null;
  goodsName: string;
  goodsNameNorm: string;
  unit: string | null;
  quantity: number | null;
  unitPrice: number | null;
  amount: number;
  taxRate: number;
  taxAmount: number;
  totalAmount: number;
  refundableAmount: number;
  invoiceStatus: string;
  isPositive: boolean;
  remark: string | null;
  contractNo: string | null;
  matchSource: TaxInvoiceMatchSource;
  action: 'add' | 'update' | 'unchanged';
  /** 已存在且原为 MANUAL 绑定时，预览提示保留的原合同号 */
  existingContractNo?: string | null;
  sourceValues: Record<string, string>;
}

export type TaxInvoiceMatchSource = 'AUTO_REMARK' | 'MANUAL' | 'MULTI' | 'UNMATCHED';

export interface TaxInvoiceVoidWarning {
  invoiceNo: string;
  goodsName?: string;
  contractNo?: string | null;
  reason: string;
  severity: 'HIGH' | 'NORMAL';
}

export interface TaxInvoicePreview {
  kind: 'invoice';
  filename: string;
  token: string;
  rows: TaxInvoiceLinePreview[];
  counts: {
    total: number;
    add: number;
    update: number;
    unchanged: number;
    skippedOtherCompany: number;
  };
  autoMatched: number;
  pendingMatch: number;
  multiMatch: number;
  voidWarnings: TaxInvoiceVoidWarning[];
}

/** 进项发票明细（已入库态） */
export interface TaxInvoiceLineItem {
  id: number;
  invoiceNo: string;
  lineSeq: number;
  sellerTaxNo: string | null;
  sellerName: string;
  buyerTaxNo: string | null;
  buyerName: string;
  issueDate: string;
  taxCategoryCode: string | null;
  goodsName: string;
  goodsNameNorm: string;
  unit: string | null;
  quantity: number | string | null;
  unitPrice: number | string | null;
  amount: number | string;
  taxRate: number | string;
  taxAmount: number | string;
  totalAmount: number | string;
  refundableAmount: number | string;
  invoiceStatus: string;
  isPositive: number | boolean;
  remark: string | null;
  contractNo: string | null;
  matchSource: TaxInvoiceMatchSource;
  sourceFile: string;
  importedAt?: string;
}

export interface TaxInvoiceImportResult {
  added: number;
  updated: number;
  skipped: number;
}

/** 银行退库流水解析结果（预览态） */
export interface BankRefundPreviewRow {
  row: number;
  bankSerialNo: string;
  txTime: string;
  txDate: string;
  summary: string | null;
  creditAmount: number;
  counterpartyName: string | null;
  counterpartyAccount: string | null;
  counterpartyBank: string | null;
  remark: string | null;
  sourceValues: Record<string, string>;
}

export interface BankRefundPreview {
  kind: 'bank';
  filename: string;
  token: string;
  rows: BankRefundPreviewRow[];
  counts: {
    scanned: number;
    refund: number;
    add: number;
    duplicate: number;
    skippedNonRefund: number;
  };
}

export interface BankRefundStatementItem {
  id: number;
  bankSerialNo: string;
  txTime: string;
  txDate: string;
  summary: string | null;
  creditAmount: number | string;
  counterpartyName: string | null;
  counterpartyAccount: string | null;
  counterpartyBank: string | null;
  remark: string | null;
  allocatedAmount: number | string;
  matchStatus: 'UNMATCHED' | 'PARTIAL' | 'MATCHED';
  /** 已核销时关联的出口合同号（来自 export_tax_refund_match） */
  contractNos?: string[];
  sourceFile: string;
  importedAt?: string;
}

export interface BankRefundImportResult {
  added: number;
  duplicate: number;
}

/** 统一三源预览返回 */
export interface TaxUploadPreviewResponse {
  kind: TaxImportKind;
  filename: string;
  token: string;
  preview: TaxImportPreview | TaxInvoicePreview | BankRefundPreview;
}

/** 批量手工挂接发票行合同号 */
export interface BindInvoiceContractPayload {
  ids: number[];
  contractNo: string | null;
}

export type ReconcileInvoiceCheckStatus =
  | 'MATCHED' | 'DIFF_WARN' | 'ABNORMAL_VOID' | 'MISSING_INVOICE' | 'MISSING_DECLARATION';
export type ReconcileMatchStatus =
  | 'CLOSED' | 'MATCHED_PENDING_SYNC' | 'READY_TO_MATCH' | 'INVOICED_WAIT_BANK' | 'WAIT_INVOICE';
export type ReconcileSuggestionType = 'EXACT_SINGLE' | 'AMBIGUOUS_SINGLE' | 'MERGE_SUBSET' | 'MANUAL';

export interface ReconcileSuggestionContract {
  contractNo: string;
  refundableTotal: number;
  exportDate: string | null;
}

export interface ReconcileSuggestion {
  type: ReconcileSuggestionType;
  bankStatementId: number;
  bankSerialNo: string;
  txDate: string;
  creditAmount: number;
  /** 流水当前未分配余额 */
  remainingAmount: number;
  contracts: ReconcileSuggestionContract[];
}

export interface ReconcileRow {
  contractNo: string;
  declarationCount: number;
  declaredQty: number;
  declaredUsd: number;
  declaredRmb: number;
  exportDate: string | null;
  taxStatus: '可使用' | '已使用' | '部分已使用' | '无报关单';
  invoiceLineCount: number;
  invoiceCount: number;
  invoicedQty: number;
  invoicedTotalAmount: number;
  refundableTotal: number;
  sellerNames: string[];
  abnormalInvoiceCount: number;
  invoiceCheckStatus: ReconcileInvoiceCheckStatus;
  diffDetails: string[];
  reconcileStatus: ReconcileMatchStatus;
  taxSyncReminder: boolean;
  matchedAmount: number;
  matchedAt: string | null;
  bankSerialNo: string | null;
  settlementSynced: boolean;
  matchId: number | null;
  suggestion: ReconcileSuggestion | null;
}

export interface ReconcileSummary {
  pendingRefundTotal: number;
  readyCount: number;
  unmatchedInvoiceLines: number;
  openBankCount: number;
  openBankTotal: number;
}

export interface ReconcileListResponse {
  items: ReconcileRow[];
  total: number;
  page: number;
  size: number;
  summary: ReconcileSummary;
}

export interface ReconcileDetailDeclaration {
  declarationNo: string;
  contractNo: string;
  exportDate: string;
  goodsName: string;
  quantity: number;
  usdAmount: number;
  rmbAmount: number;
  taxState: string;
  sourceValues: Record<string, string>;
}

export interface ReconcileSyncDetail {
  settlementId: number;
  settlementNo?: string;
  orderId?: number;
  amount: number;
  requestKey?: string;
}

export interface ReconcileDetailMatch {
  pendingFragments?: boolean;
  matchId: number;
  bank: BankRefundStatementItem;
  matchedAmount: number;
  invoiceTaxTotal: number;
  diffAmount: number;
  settlementSynced: boolean;
  syncDetail: ReconcileSyncDetail[];
  remark?: string | null;
  createdAt?: string;
}

export interface SettlementAllocationCandidate {
  settlementId: number;
  settlementNo: string;
  orderId: number | null;
  orderNo: string | null;
  styleNo: string | null;
  orderAmount: number;
  defaultAmount: number;
  refundStatus: string;
  taxRefund: number;
  actualRefund: number;
  profitReviewedAt: string | null;
  writable: boolean;
}

export interface SettlementCandidatesResponse {
  contractNo: string;
  amount: number;
  totalOrderAmount: number;
  hasSettlement: boolean;
  items: SettlementAllocationCandidate[];
}

export interface ReconcileDetailResponse {
  contractNo: string;
  declarations: ReconcileDetailDeclaration[];
  invoices: TaxInvoiceLineItem[];
  matches: ReconcileDetailMatch[];
  /** 与主表同口径的配票校验结论与差异明细 */
  invoiceCheckStatus: ReconcileInvoiceCheckStatus;
  diffDetails: string[];
  settlementCandidates: SettlementAllocationCandidate[];
  totals: {
    declaredQty: number;
    declaredUsd: number;
    declaredRmb: number;
    invoicedQty: number;
    invoicedTotalAmount: number;
    refundableTotal: number;
    matchedAmount: number;
    diffAmount: number;
  };
  suggestion: ReconcileSuggestion | null;
}

export interface SettlementAllocationInput {
  settlementId: number;
  amount: number;
  complete?: boolean;
}

export interface ContractMatchItem {
  declaredAmount?: number;
  contractNo: string;
  matchedAmount: number;
  settlementAllocations?: SettlementAllocationInput[];
}

export type RefundFilingMatchMode = 'SINGLE' | 'MULTI_SAME_DAY' | 'MULTI_SUBSET' | 'NONE';

export interface ConfirmRefundMatchPayload {
  filingSignature?: string;
  /** 旧字段：单笔银行退库流水ID（向后兼容） */
  bankStatementId?: number;
  /** 新字段：多笔银行退库流水合并核销（1~10 笔，Service 内统一归一化去重） */
  bankStatementIds?: number[];
  items: ContractMatchItem[];
  remark?: string;
}

export interface ConfirmRefundMatchResult {
  matchIds: number[];
  settlementSynced: boolean;
  bankMatchStatus: string;
}

export interface SyncMatchSettlementPayload {
  settlementAllocations: SettlementAllocationInput[];
}
