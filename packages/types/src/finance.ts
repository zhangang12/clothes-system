// ============================================================
// DATEX 财务总账与业务核算模块共享类型定义
// ============================================================

export type FinAccountCategory = 'ASSET' | 'LIABILITY' | 'EQUITY' | 'PL';
export type FinNormalDir = 'DEBIT' | 'CREDIT';
export type FinAuxType = 'NONE' | 'BANK' | 'CUSTOMER' | 'SUPPLIER' | 'EMPLOYEE';
export type FinPeriodStatus = 'OPEN' | 'CLOSED' | 'REOPENED';
export type FinBankParserFormat = 'NJCB' | 'CMBC' | 'NBCB' | 'GENERIC';
export type FinCurrency = 'CNY' | 'USD' | 'EUR' | 'GBP' | 'HKD' | 'JPY';

export interface FinAccountItem {
  id: number;
  company_id: number;
  code: string;
  name: string;
  parent_code: string | null;
  category: FinAccountCategory;
  normal_dir: FinNormalDir;
  is_leaf: number;
  aux_type: FinAuxType;
  currency_mode: string;
  is_preset: number;
  enabled: number;
  remark: string | null;
}

export interface FinBankAccountItem {
  id: number;
  company_id: number;
  account_code: string;
  bank_name: string;
  account_no_masked: string | null;
  currency: FinCurrency | string;
  parser_format: FinBankParserFormat;
  purpose: string | null;
  is_preset: number;
  enabled: number;
  opening_debit: number;
  opening_credit: number;
  opening_orig_debit: number;
  opening_orig_credit: number;
  opening_rate: number | null;
}

export interface FinOpeningBalanceItem {
  id?: number;
  period: string;
  account_code: string;
  account_name?: string;
  category?: FinAccountCategory;
  normal_dir?: FinNormalDir;
  aux_type?: FinAuxType;
  bank_account_id: number | null;
  counterparty_type: string;
  counterparty_id: number | null;
  counterparty_name: string | null;
  currency: string;
  orig_debit: number;
  orig_credit: number;
  open_rate: number | null;
  debit: number;
  credit: number;
  locked?: number;
}

export interface FinOpeningBalanceSummary {
  period: string;
  locked: boolean;
  totalDebit: number;
  totalCredit: number;
  diff: number;
  balanced: boolean;
  items: FinOpeningBalanceItem[];
}

export interface FinDashboardStep {
  code: string;
  title: string;
  desc: string;
  route: string;
  status: 'done' | 'active' | 'pending';
  metric: string;
}

export interface FinDashboardOverview {
  companyId: number;
  companyName: string;
  period: string;
  periodStatus: FinPeriodStatus;
  accountCount: number;
  leafAccountCount: number;
  bankAccountCount: number;
  openingBalanced: boolean;
  openingLocked: boolean;
  openingDebitTotal: number;
  openingCreditTotal: number;
  bankTotalCny: number;
  bankAccounts: FinBankAccountItem[];
  steps: FinDashboardStep[];
  pendingCounts: {
    bankUnmatched: number;
    voucherDrafts: number;
    reimbPending: number;
    refundBatches: number;
  };
}

/** 14 列复币式外币明细分类账（严格对齐标准 A～N 合并表头样表） */
export interface FxLedgerRow {
  month: string;
  day: string;
  voucherNo: string;
  voucherId?: number | null;
  summary: string;
  debitOrig: number | null;
  debitRate: number | null;
  debitAmount: number | null;
  creditOrig: number | null;
  creditRate: number | null;
  creditAmount: number | null;
  balanceOrig: number | null;
  balanceRate: number | null;
  balanceDir: '借' | '贷' | '平';
  balanceAmount: number | null;
}

export interface FxLedgerSummary {
  debitOrig: number;
  debitRate: number | null;
  debitAmount: number;
  creditOrig: number;
  creditRate: number | null;
  creditAmount: number;
}

export type FxLedgerRangeMode = 'YTD' | 'MONTH';

export interface FxLedgerMonthGroup {
  period: string;
  rows: FxLedgerRow[];
  periodSummary: FxLedgerSummary;
  ytdSummary: FxLedgerSummary;
}

export interface FxLedgerData {
  topTitle: string;
  subCode: string;
  subName: string;
  currency: string;
  currencyUnit: string;
  yearLabel: string;
  companyName: string;
  openingLabel?: string;
  rangeMode?: FxLedgerRangeMode;
  opening: {
    orig: number | null;
    rate: number | null;
    dir: '借' | '贷' | '平';
    amount: number;
  };
  rows: FxLedgerRow[];
  monthGroups?: FxLedgerMonthGroup[];
  periodSummary: FxLedgerSummary;
  ytdSummary: FxLedgerSummary;
}

export const FIN_ACCOUNT_CATEGORY_LABEL: Record<FinAccountCategory, string> = {
  ASSET: '资产',
  LIABILITY: '负债',
  EQUITY: '所有者权益',
  PL: '损益',
};

export const FIN_BANK_FORMAT_LABEL: Record<FinBankParserFormat, string> = {
  NJCB: '南京银行格式',
  CMBC: '民生银行格式',
  NBCB: '宁波银行格式',
  GENERIC: '通用标准格式',
};

export const FIN_CURRENCY_UNIT: Record<string, string> = {
  CNY: '人民币',
  USD: '美元',
  EUR: '欧元',
  GBP: '英镑',
  HKD: '港元',
  JPY: '日元',
};

// ============================================================
// Phase 1B：银行流水与出纳协作
// ============================================================

export type FinBankBizKind =
  | 'TAX_REFUND'
  | 'FX_SETTLE'
  | 'INTERNAL_TRANSFER'
  | 'PAYROLL'
  | 'LOAN_REPAY'
  | 'INTEREST'
  | 'FEE'
  | 'RECEIPT'
  | 'PAYMENT';

export type FinBankDispatchStatus = 'UNPUSHED' | 'PUSHED' | 'RETURNED' | 'DONE';
export type FinBankMatchStatus = 'UNMATCHED' | 'PARTIAL' | 'MATCHED';
export type FinFxRateSource = 'SETTLEMENT' | 'MANUAL' | 'NONE';

export interface FinBankStatementItem {
  id: number;
  company_id: number;
  bank_account_id: number;
  bank_name: string;
  bank_account_code: string;
  tx_date: string;
  tx_time: string | null;
  serial_no: string;
  direction: 'IN' | 'OUT';
  amount: number;
  currency: string;
  balance_after: number | null;
  counterparty_name: string | null;
  counterparty_account: string | null;
  summary: string | null;
  biz_kind: FinBankBizKind | string | null;
  fx_pair_key: string | null;
  fx_rate: number | null;
  fx_rate_source: FinFxRateSource;
  dispatch_status: FinBankDispatchStatus;
  match_status: FinBankMatchStatus;
  voucher_id: number | null;
  voucher_word: string | null;
  voucher_no: number | null;
  voucher_status: FinVoucherStatus | null;
  source_file: string | null;
  imported_by: number | null;
  imported_at: string;
}

export interface FinBankCardStat {
  id: number;
  account_code: string;
  bank_name: string;
  account_no_masked: string | null;
  currency: string;
  parser_format: FinBankParserFormat;
  purpose: string | null;
  opening_cny: number;
  opening_orig: number;
  current_cny: number;
  current_orig: number;
  statement_count: number;
  unmatched_count: number;
  pushed_count: number;
}

export interface FinBankStatementListResult {
  items: FinBankStatementItem[];
  total: number;
  page: number;
  size: number;
  bankStats: FinBankCardStat[];
  summary: {
    totalCount: number;
    matchedCount: number;
    unmatchedCount: number;
    pushedCount: number;
    returnedCount: number;
  };
}

export interface FinBankImportRowPreview {
  rowNo: number;
  txDate: string;
  txTime: string | null;
  serialNo: string;
  direction: 'IN' | 'OUT';
  amount: number;
  balanceAfter: number | null;
  counterpartyName: string | null;
  counterpartyAccount: string | null;
  summary: string | null;
  bizKind: FinBankBizKind;
  fxPairKey: string | null;
  isDuplicate: boolean;
}

export interface FinBankImportPreview {
  filename: string;
  bankAccountId: number;
  bankName: string;
  currency: string;
  detectedFormat: FinBankParserFormat;
  detectedAccountNo: string | null;
  totalCount: number;
  newCount: number;
  duplicateCount: number;
  taxRefundCount: number;
  rows: FinBankImportRowPreview[];
}

export interface FinBankDispatchLogItem {
  id: number;
  statement_id: number;
  action: 'PUSH' | 'RETURN' | 'MATCH' | 'UNMATCH';
  operator_id: number;
  operator_name: string | null;
  target_user_id: number | null;
  remark: string | null;
  created_at: string;
}

export const FIN_BANK_BIZ_LABEL: Record<FinBankBizKind, string> = {
  TAX_REFUND: '国库退税',
  FX_SETTLE: '结汇售汇',
  INTERNAL_TRANSFER: '内部划转',
  PAYROLL: '薪资代发',
  LOAN_REPAY: '归还贷款',
  INTEREST: '银行结息',
  FEE: '银行手续费',
  RECEIPT: '常规收款',
  PAYMENT: '常规付款',
};

export const FIN_BANK_DISPATCH_LABEL: Record<FinBankDispatchStatus, string> = {
  UNPUSHED: '待推送',
  PUSHED: '已推送出纳',
  RETURNED: '出纳退回',
  DONE: '已完成',
};

export const FIN_BANK_MATCH_LABEL: Record<FinBankMatchStatus, string> = {
  UNMATCHED: '待核销',
  PARTIAL: '部分核销',
  MATCHED: '已核销',
};

// ============================================================
// Phase 1B：会计凭证与往来单位
// ============================================================

export type FinVoucherStatus = 'DRAFT' | 'POSTED' | 'REVERSED';
export type FinCounterpartyType = 'NONE' | 'CUSTOMER' | 'SUPPLIER' | 'EMPLOYEE';

export interface FinCounterpartyOption {
  type: Exclude<FinCounterpartyType, 'NONE'>;
  id: number;
  code: string;
  name: string;
  shortName: string | null;
  currency: string;
}

export interface FinVoucherLineItem {
  id: number;
  voucher_id: number;
  line_no: number;
  summary: string;
  account_code: string;
  account_name: string;
  account_aux_type: FinAuxType;
  bank_account_id: number | null;
  bank_name: string | null;
  counterparty_type: FinCounterpartyType;
  counterparty_id: number | null;
  counterparty_name: string | null;
  currency: string;
  orig_amount: number;
  exchange_rate: number | null;
  debit: number;
  credit: number;
  cash_flow_code: string | null;
}

export interface FinVoucherItem {
  id: number;
  company_id: number;
  company_name: string;
  period: string;
  voucher_word: string;
  voucher_no: number;
  voucher_date: string;
  memo: string;
  attachment_count: number;
  source_type: string;
  source_id: string;
  debit_total: number;
  credit_total: number;
  status: FinVoucherStatus;
  editable_lines: number;
  is_transfer: number;
  reversed_from_id: number | null;
  reverse_reason: string | null;
  created_by: number | null;
  created_by_name: string | null;
  posted_by: number | null;
  posted_by_name: string | null;
  posted_at: string | null;
  created_at: string;
  updated_at: string;
  lines: FinVoucherLineItem[];
}

export interface FinVoucherListResult {
  items: FinVoucherItem[];
  total: number;
  page: number;
  size: number;
  kpi: {
    totalCount: number;
    draftCount: number;
    postedCount: number;
    reversedCount: number;
    postedDebitTotal: number;
  };
}

export const FIN_VOUCHER_STATUS_LABEL: Record<FinVoucherStatus, string> = {
  DRAFT: '草稿',
  POSTED: '已记账',
  REVERSED: '已红冲',
};

export const FIN_VOUCHER_SOURCE_LABEL: Record<string, string> = {
  MANUAL: '手工凭证',
  BANK_STMT: '银行流水',
  REVERSE: '红字冲销',
  CORRECT: '更正凭证',
  VAT_TICK: '进项抵扣',
  TAX_REFUND: '出口退税',
  PAYROLL: '薪酬核算',
  REIMB: '员工报销',
  CLOSE_TRANSFER: '期末结转',
};

// ============================================================
// Phase 1B：五页签会计账簿
// ============================================================

export interface FinTrialBalanceRow {
  code: string;
  name: string;
  parent_code: string | null;
  category: FinAccountCategory;
  normal_dir: FinNormalDir;
  is_leaf: number;
  aux_type: FinAuxType;
  currency_mode: string;
  level: number;
  openingDebit: number;
  openingCredit: number;
  periodDebit: number;
  periodCredit: number;
  ytdDebit: number;
  ytdCredit: number;
  endingDebit: number;
  endingCredit: number;
}

export interface FinTrialBalanceResult {
  period: string;
  includeDraft: boolean;
  openingBalanced: boolean;
  periodBalanced: boolean;
  endingBalanced: boolean;
  totals: {
    openingDebit: number;
    openingCredit: number;
    periodDebit: number;
    periodCredit: number;
    ytdDebit: number;
    ytdCredit: number;
    endingDebit: number;
    endingCredit: number;
  };
  rows: FinTrialBalanceRow[];
}

export interface FinGeneralLedgerRow {
  code: string;
  name: string;
  category: FinAccountCategory;
  normal_dir: FinNormalDir;
  openingDir: '借' | '贷' | '平';
  openingBalance: number;
  periodDebit: number;
  periodCredit: number;
  ytdDebit: number;
  ytdCredit: number;
  endingDir: '借' | '贷' | '平';
  endingBalance: number;
}

export interface FinCnyLedgerRow {
  date: string;
  month: string;
  day: string;
  voucherNo: string;
  voucherId: number;
  summary: string;
  counterpartyName: string | null;
  debit: number;
  credit: number;
  balanceDir: '借' | '贷' | '平';
  balance: number;
}

export interface FinBankLedgerBook {
  bankAccountId: number;
  accountCode: string;
  bankName: string;
  currency: string;
  currencyUnit: string;
  isFx: boolean;
  openingDir: '借' | '贷' | '平';
  openingBalance: number;
  endingDir: '借' | '贷' | '平';
  endingBalance: number;
  periodDebit: number;
  periodCredit: number;
  cnyRows?: FinCnyLedgerRow[];
  fxLedger?: FxLedgerData;
}

export interface FinPartyLedgerBook {
  accountCode: string;
  accountName: string;
  counterpartyType: FinCounterpartyType;
  counterpartyId: number | null;
  counterpartyName: string;
  currency: string;
  currencyUnit: string;
  isFx: boolean;
  openingDir: '借' | '贷' | '平';
  openingBalance: number;
  endingDir: '借' | '贷' | '平';
  endingBalance: number;
  periodDebit: number;
  periodCredit: number;
  cnyRows?: FinCnyLedgerRow[];
  fxLedger?: FxLedgerData;
}

export interface FinLeafLedgerBook {
  accountCode: string;
  accountName: string;
  category: FinAccountCategory;
  normalDir: FinNormalDir;
  currency: string;
  currencyUnit: string;
  isFx: boolean;
  openingDir: '借' | '贷' | '平';
  openingBalance: number;
  endingDir: '借' | '贷' | '平';
  endingBalance: number;
  periodDebit: number;
  periodCredit: number;
  ytdDebit: number;
  ytdCredit: number;
  cnyRows?: FinCnyLedgerRow[];
  fxLedger?: FxLedgerData;
}

// ============================================================
// Phase 2：税务发票四表、三类抵扣勾选、数电原件与出口退税方案 C
// ============================================================

export type FinInvoiceUsageType = 'UNKNOWN' | 'DEDUCT' | 'REFUND' | 'UNCHECKED' | 'ABNORMAL';
export type FinDeductRuleClass = 0 | 1 | 2 | 3;
export type FinOriginalSourceType = 'FIN_BATCH' | 'PORTAL_REUSE' | 'EMPLOYEE_UPLOAD';
export type FinRefundBatchStatus = 'IMPORTED' | 'PARTIAL' | 'MATCHED';

export interface FinTaxInvoiceItem {
  id: number;
  company_id: number;
  invoice_no: string;
  invoice_code: string | null;
  paper_no: string | null;
  is_digital: number;
  issue_date: string;
  seller_name: string | null;
  seller_tax_no: string | null;
  buyer_name: string | null;
  buyer_tax_no: string | null;
  amount: number;
  tax_amount: number;
  effective_tax_amount: number;
  total_amount: number;
  invoice_type: string | null;
  biz_type: string | null;
  invoice_status: string;
  risk_level: string | null;
  risk_status: string | null;
  red_lock_flag: string | null;
  contract_no: string | null;
  main_contract_no: string | null;
  usage_type: FinInvoiceUsageType;
  deduct_rule_class: FinDeductRuleClass;
  deduct_tick_flag: number;
  deduct_confirmed_period: string | null;
  refund_confirmed_period: string | null;
  import_source_flags: Record<string, unknown> | null;
  portal_reconcile_id: number | null;
  reimb_id: number | null;
  last_batch_no: string | null;
  updated_at: string;
  hasOriginal: boolean;
  originalSourceType: FinOriginalSourceType | null;
  portalReconcileNo: string | null;
}

export interface FinTaxInvoiceListResult {
  items: FinTaxInvoiceItem[];
  total: number;
  page: number;
  size: number;
  kpi: {
    totalCount: number;
    deductCount: number;
    refundCount: number;
    abnormalCount: number;
    missingDigitalOriginalCount: number;
    unconfirmedTaxTotal: number;
  };
}

export interface FinAcquiredImportRowPreview {
  invoiceNo: string;
  invoiceCode: string | null;
  paperNo: string | null;
  isDigital: boolean;
  issueDate: string;
  sellerName: string | null;
  sellerTaxNo: string | null;
  buyerName: string | null;
  buyerTaxNo: string | null;
  amount: number;
  taxAmount: number;
  totalAmount: number;
  invoiceType: string | null;
  bizType: string | null;
  invoiceStatus: string;
  riskLevel: string | null;
  riskStatus: string | null;
  redLockFlag: string | null;
  contractNo: string | null;
  mainContractNo: string | null;
  remark: string | null;
  lineCount: number;
  importAction: 'NEW' | 'DUPLICATE' | 'CHANGED';
  changeReason: string | null;
  portalReconcileId: number | null;
}

export interface FinAcquiredImportPreview {
  filename: string;
  totalInvoices: number;
  newCount: number;
  duplicateCount: number;
  changedCount: number;
  portalReusedCount: number;
  rows: FinAcquiredImportRowPreview[];
}

export interface FinDeductCandidatesResult {
  period: string;
  buyerTaxNo: string;
  class1Count: number;
  class2Count: number;
  class3Count: number;
  class0Count: number;
  tickYesCount: number;
  tickYesTax: number;
  items: FinTaxInvoiceItem[];
}

export interface FinUsageConfirmRowPreview {
  invoiceNo: string;
  invoiceCode: string | null;
  paperNo: string | null;
  issueDate: string | null;
  sellerName: string | null;
  sellerTaxNo: string | null;
  amount: number;
  taxAmount: number;
  effectiveTaxAmount: number;
  invoiceType: string | null;
  invoiceStatus: string;
  tickTime: string | null;
  riskLevel: string | null;
  riskStatus: string | null;
  matchedTaxInvoiceId: number | null;
  isPastPeriod: boolean;
  reimbId: number | null;
}

export interface FinUsageConfirmPreview {
  filename: string;
  detectedPeriod: string | null;
  totalCount: number;
  matchedCount: number;
  unmatchedCount: number;
  abnormalCount: number;
  deductTaxTotal: number;
  pastPeriodCount: number;
  pastPeriodTaxTotal: number;
  reimbSplitCount: number;
  rows: FinUsageConfirmRowPreview[];
  abnormalRows: FinUsageConfirmRowPreview[];
}

export interface FinVatTickBatchItem {
  id: number;
  company_id: number;
  period: string;
  batch_no: string;
  direction: 'EXPORT_TICK' | 'IMPORT_CONFIRM';
  total_count: number;
  tick_yes_count: number;
  tick_yes_tax: number;
  file_url: string | null;
  payload_snapshot: Record<string, unknown> | null;
  created_by: number | null;
  created_at: string;
}

export interface FinInvoiceOriginalItem {
  id: number;
  company_id: number;
  invoice_no: string | null;
  is_digital: number;
  source_type: FinOriginalSourceType;
  source_ref_id: number | null;
  file_url: string;
  original_name: string | null;
  file_hash: string;
  uploaded_by: number | null;
  uploaded_at: string;
}

export interface FinOriginalCheckResult {
  totalDigitalInvoices: number;
  matchedOriginalCount: number;
  missingDigitalCount: number;
  portalReusedCount: number;
  employeeUploadedCount: number;
  finBatchCount: number;
  missingInvoices: FinTaxInvoiceItem[];
  originals: FinInvoiceOriginalItem[];
}

export interface FinRefundConfirmRowPreview {
  kind: 'SPECIAL' | 'CUSTOMS';
  invoiceNo: string;
  invoiceCode: string | null;
  paperNo: string | null;
  issueDate: string | null;
  sellerTaxNo: string | null;
  sellerName: string | null;
  amount: number;
  taxAmount: number;
  tickTime: string | null;
  invoiceStatus: string;
  riskLevel: string | null;
  riskStatus: string | null;
  matchedTaxInvoiceId: number | null;
}

export interface FinRefundConfirmPreview {
  filename: string;
  detectedPeriod: string | null;
  specialCount: number;
  customsCount: number;
  riskCount: number;
  totalTax: number;
  rows: FinRefundConfirmRowPreview[];
}

export interface FinRefundFilingLineItem {
  id: number;
  batch_id: number;
  company_id: number;
  link_no: string;
  invoice_no: string;
  contract_no: string | null;
  declaration_no: string | null;
  export_fob_rmb: number;
  decl_tax_base: number;
  refundable_tax: number;
  acq_total_amount: number;
  acq_tax_amount: number;
  cost_diff: number;
  diff_status: string;
}

export interface FinRefundFilingBatchItem {
  id: number;
  company_id: number;
  filing_period: string;
  batch_no: string;
  line_count: number;
  refundable_total: number;
  diff_cost_total: number;
  status: FinRefundBatchStatus;
  matched_amount: number;
  cash_voucher_id: number | null;
  voucher_word: string | null;
  voucher_no: number | null;
  source_file: string | null;
  imported_by: number | null;
  imported_at: string;
  hasOverLimit: boolean;
  lines?: FinRefundFilingLineItem[];
}

export interface FinYearEndAccrualItem {
  declarationNo: string;
  contractNo: string;
  exportDate: string;
  fobRmb: number;
  estimatedCost: number;
  supplierName: string | null;
}

export interface FinYearEndAccrualPreview {
  year: string;
  period: string;
  totalUndeclaredCount: number;
  totalFobRmb: number;
  totalEstimatedCost: number;
  alreadyAccruedVoucherId: number | null;
  items: FinYearEndAccrualItem[];
}

export const FIN_USAGE_TYPE_LABEL: Record<FinInvoiceUsageType, string> = {
  UNKNOWN: '待归类',
  DEDUCT: '已确认抵扣',
  REFUND: '出口退税',
  UNCHECKED: '暂不勾选',
  ABNORMAL: '异常拦截',
};

export const FIN_DEDUCT_CLASS_LABEL: Record<FinDeductRuleClass, string> = {
  0: '未命中（留待后期）',
  1: '第一类 · 报销付款月',
  2: '第二类 · 近一年银行流水',
  3: '第三类 · 系统供应商',
};

export const FIN_ORIG_SOURCE_LABEL: Record<FinOriginalSourceType, string> = {
  FIN_BATCH: '财务批量导入',
  PORTAL_REUSE: '门户原件复用',
  EMPLOYEE_UPLOAD: '报销个人上传',
};

export const FIN_REFUND_BATCH_STATUS_LABEL: Record<FinRefundBatchStatus, string> = {
  IMPORTED: '待核销到账',
  PARTIAL: '部分核销',
  MATCHED: '已核销制证',
};

// ============================================================
// Phase 3：工资四步倒序核算与员工报销
// ============================================================

export type FinPayrollRunStatus =
  | 'DRAFT'
  | 'CASHIER_CONFIRMED'
  | 'PAID_BOOKED'
  | 'DEDUCT_VERIFIED'
  | 'SETTLED';

export type FinPayrollDeductKind = 'SOCIAL_MEDICAL' | 'HOUSING_FUND' | 'IIT';

export interface FinPayrollFixedItem {
  id: number;
  company_id: number;
  emp_no: string;
  emp_name: string;
  department: string | null;
  base_salary: number;
  fixed_allowance: number;
  est_net_salary: number;
  enabled: number;
  updated_at: string;
}

export interface FinPayrollItemDto {
  id: number;
  run_id: number;
  emp_no: string;
  emp_name: string;
  gross_amount: number;
  pension_personal: number;
  medical_personal: number;
  unemploy_personal: number;
  fund_personal: number;
  iit_amount: number;
  net_paid_amount: number;
  social_unit_amount: number;
  fund_unit_amount: number;
  emp_total_cost: number;
  tax_period: string | null;
}

export interface FinPayrollDeductReconItem {
  id: number;
  run_id: number;
  deduct_kind: FinPayrollDeductKind;
  personal_amount: number;
  unit_amount: number;
  expected_total: number;
  bank_actual_total: number;
  diff_amount: number;
  bank_statement_id: number | null;
  bank_name?: string | null;
  bank_tx_date?: string | null;
  status: 'MATCHED' | 'MISMATCH';
  verified_at: string | null;
}

export interface FinPayrollRunDetail {
  id: number;
  company_id: number;
  period: string;
  status: FinPayrollRunStatus;
  gross_total: number;
  net_paid_total: number;
  social_personal_total: number;
  social_unit_total: number;
  fund_personal_total: number;
  fund_unit_total: number;
  iit_total: number;
  total_cost: number;
  cashier_confirmed_at: string | null;
  pay_bank_statement_id: number | null;
  pay_voucher_id: number | null;
  payVoucherWord: string | null;
  payVoucherNo: number | null;
  settle_voucher_id: number | null;
  settleVoucherWord: string | null;
  settleVoucherNo: number | null;
  settled_at: string | null;
  items: FinPayrollItemDto[];
  deductRecons: FinPayrollDeductReconItem[];
}

export interface FinPayrollOutputsResult {
  period: string;
  companyName: string;
  payslips: Array<{
    empNo: string;
    empName: string;
    grossAmount: number;
    pensionPersonal: number;
    medicalPersonal: number;
    unemployPersonal: number;
    fundPersonal: number;
    iitAmount: number;
    netPaidAmount: number;
  }>;
  costSheet: Array<{
    empNo: string;
    empName: string;
    grossAmount: number;
    socialUnitAmount: number;
    fundUnitAmount: number;
    empTotalCost: number;
  }>;
  iitSheet: Array<{
    empNo: string;
    empName: string;
    taxPeriod: string;
    incomeAmount: number;
    pensionPersonal: number;
    medicalPersonal: number;
    unemployPersonal: number;
    fundPersonal: number;
    iitAmount: number;
  }>;
}

export const FIN_PAYROLL_STATUS_LABEL: Record<FinPayrollRunStatus, string> = {
  DRAFT: '待确认实发',
  CASHIER_CONFIRMED: '出纳已确认实发',
  PAID_BOOKED: '已记记-006实发',
  DEDUCT_VERIFIED: '扣款双项已核平',
  SETTLED: '已完成全月结算',
};

export const FIN_PAYROLL_DEDUCT_LABEL: Record<FinPayrollDeductKind, string> = {
  SOCIAL_MEDICAL: '社保与医疗扣款',
  HOUSING_FUND: '住房公积金扣款',
  IIT: '个人所得税扣缴',
};

export type FinReimbStatus =
  | 'DRAFT'
  | 'SUBMITTED'
  | 'REJECTED'
  | 'APPROVED'
  | 'PAID'
  | 'DEFERRED_NEXT'
  | 'VOIDED';

export type FinReimbZone = 'TRAVEL' | 'EXPENSE';

export interface FinReimbItemDto {
  id: number;
  reimb_id: number;
  zone: FinReimbZone;
  category: string;
  account_code: string;
  route_or_desc: string | null;
  is_tax_exempt_subsidy: number;
  invoice_no: string | null;
  invoice_date: string | null;
  face_amount: number;
  claim_amount: number;
  vat_deductible_tax: number;
  orig_file_id: number | null;
  originalName?: string | null;
  dup_check_status: string;
}

export interface FinReimbDetail {
  id: number;
  company_id: number;
  reimb_no: string;
  applicant_user_id: number;
  applicant_name: string;
  department: string | null;
  trip_start: string | null;
  trip_end: string | null;
  submit_date: string;
  travel_days: number;
  subsidy_amount: number;
  claim_total: number;
  vat_tax_total: number;
  status: FinReimbStatus;
  approver_id: number | null;
  approverName?: string | null;
  approved_at: string | null;
  reject_reason: string | null;
  pay_bank_statement_id: number | null;
  pay_date: string | null;
  pay_month: string | null;
  voucher_id: number | null;
  voucherWord: string | null;
  voucherNo: number | null;
  created_at: string;
  items: FinReimbItemDto[];
}

export interface FinReimbListResult {
  items: FinReimbDetail[];
  total: number;
  page: number;
  size: number;
  kpi: {
    totalCount: number;
    draftCount: number;
    pendingApproveCount: number;
    pendingPayCount: number;
    paidTotal: number;
    deferredCount: number;
  };
}

export interface FinReimbUploadResult {
  itemId: number;
  origFileId: number;
  invoiceNo: string | null;
  isDigital: boolean;
  issueDate: string | null;
  faceAmount: number | null;
  dupCheckStatus: string;
  dupMessage: string;
}

export const FIN_REIMB_STATUS_LABEL: Record<FinReimbStatus, string> = {
  DRAFT: '草稿',
  SUBMITTED: '待审批',
  REJECTED: '已驳回',
  APPROVED: '已批准待付',
  PAID: '已付款核销',
  DEFERRED_NEXT: '转次月处理',
  VOIDED: '已作废',
};

export const FIN_REIMB_EXPENSE_CATEGORIES: Array<{ label: string; accountCode: string; zone: FinReimbZone }> = [
  { label: '差旅交通及住宿', accountCode: '660113', zone: 'TRAVEL' },
  { label: '出差补贴（免票）', accountCode: '660113', zone: 'TRAVEL' },
  { label: '运输及仓储费', accountCode: '660115', zone: 'EXPENSE' },
  { label: '样品费', accountCode: '660116', zone: 'EXPENSE' },
  { label: '检测费', accountCode: '660117', zone: 'EXPENSE' },
  { label: '快递费', accountCode: '660118', zone: 'EXPENSE' },
  { label: '报关费', accountCode: '660119', zone: 'EXPENSE' },
  { label: '办公费', accountCode: '660209', zone: 'EXPENSE' },
  { label: '市内交通费', accountCode: '66020906', zone: 'EXPENSE' },
];

// ============================================================
// Phase 4：月末结账（Q-10 重开）与电子税务局 6 表财务报表
// ============================================================

export type FinReportKind = 'MONTH' | 'QUARTER' | 'YEAR';

export interface FinPeriodCheckItem {
  key: string;
  label: string;
  ok: boolean;
  blocking: boolean;
  detail: string;
  route: string;
}

export interface FinPeriodChecksResult {
  period: string;
  status: FinPeriodStatus;
  canClose: boolean;
  canReopen: boolean;
  nextMonthPostedCount: number;
  closedAt: string | null;
  reopenReason: string | null;
  transferVoucherIds: number[];
  transferVouchers: Array<{ id: number; voucherWord: string; voucherNo: number; memo: string }>;
  checks: FinPeriodCheckItem[];
}

export interface FinFinancialReportResult {
  period: string;
  reportKind: FinReportKind;
  fromDate: string;
  toDate: string;
  companyName: string;
  taxNo: string;
  periodStatus: FinPeriodStatus;
  bs: {
    cash: [number, number];
    ar: [number, number];
    prepay: [number, number];
    otherAr: [number, number];
    inv: [number, number];
    curAssets: [number, number];
    shortLoan: [number, number];
    ap: [number, number];
    payroll: [number, number];
    taxPay: [number, number];
    otherAp: [number, number];
    curLiab: [number, number];
    capital: [number, number];
    retained: [number, number];
    equity: [number, number];
    totalLE: [number, number];
  };
  pl: {
    rev: number;
    cost: number;
    saleExp: number;
    admExp: number;
    finExp: number;
    intExp: number;
    intInc: number;
    opProfit: number;
    totalProfit: number;
    netProfit: number;
    contProfit: number;
  };
  cf: {
    sales: number;
    refund: number;
    otherIn: number;
    inSub: number;
    buy: number;
    payroll: number;
    taxPaid: number;
    otherOut: number;
    outSub: number;
    opNet: number;
    fx: number;
    net: number;
    open: number;
    end: number;
  };
  checks: Array<{ label: string; ok: boolean; detail: string }>;
  allPassed: boolean;
}

export interface FinReportSnapshotItem {
  id: number;
  company_id: number;
  period: string;
  report_kind: FinReportKind;
  check_passed: number;
  created_by: number | null;
  created_at: string;
}

export const FIN_REPORT_KIND_LABEL: Record<FinReportKind, string> = {
  MONTH: '月报（当月）',
  QUARTER: '季报（本年累计）',
  YEAR: '年报（全套五表及附注）',
};
