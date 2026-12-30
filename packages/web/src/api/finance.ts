import { http, redirectToLogin } from './index';
import { COMPANY_HEADER, currentCompany } from '@/utils/companyScope';
import type {
  FinAccountCategory,
  FinAccountItem,
  FinAcquiredImportPreview,
  FinAcquiredImportRowPreview,
  FinAuxType,
  FinBankAccountItem,
  FinBankBizKind,
  FinBankDispatchLogItem,
  FinBankImportPreview,
  FinBankImportRowPreview,
  FinBankLedgerBook,
  FinBankParserFormat,
  FinBankStatementItem,
  FinBankStatementListResult,
  FinCounterpartyOption,
  FinCounterpartyType,
  FinDashboardOverview,
  FinDeductCandidatesResult,
  FinGeneralLedgerRow,
  FinLeafLedgerBook,
  FinNormalDir,
  FinOpeningBalanceSummary,
  FinOriginalCheckResult,
  FinPartyLedgerBook,
  FinPayrollDeductKind,
  FinPayrollFixedItem,
  FinPayrollOutputsResult,
  FinPayrollRunDetail,
  FinFinancialReportResult,
  FinPeriodChecksResult,
  FinRefundConfirmPreview,
  FinRefundConfirmRowPreview,
  FinRefundFilingBatchItem,
  FinReimbDetail,
  FinReimbListResult,
  FinReimbUploadResult,
  FinReimbZone,
  FinReportKind,
  FinReportSnapshotItem,
  FinTaxInvoiceListResult,
  FinTrialBalanceResult,
  FinUsageConfirmPreview,
  FinUsageConfirmRowPreview,
  FinVatTickBatchItem,
  FinVoucherItem,
  FinVoucherListResult,
  FinYearEndAccrualPreview,
  FxLedgerRangeMode,
} from '@i9/types';

export interface CreateFinAccountPayload {
  code: string;
  name: string;
  parentCode: string;
  category: FinAccountCategory;
  normalDir: FinNormalDir;
  auxType?: FinAuxType;
  currencyMode?: string;
  remark?: string;
}

export interface CreateFinBankPayload {
  accountCode: string;
  bankName: string;
  accountNo?: string;
  currency: string;
  parserFormat: FinBankParserFormat;
  purpose?: string;
  openingBalance?: number;
  openingRate?: number;
}

export interface SaveOpeningLinePayload {
  accountCode: string;
  bankAccountId?: number | null;
  counterpartyType?: string;
  counterpartyId?: number | null;
  counterpartyName?: string | null;
  currency?: string;
  origDebit: number;
  origCredit: number;
  openRate?: number | null;
  debit: number;
  credit: number;
}

const normBank = (b: any): FinBankAccountItem => ({
  ...b,
  id: Number(b.id),
  company_id: Number(b.company_id),
  is_preset: Number(b.is_preset),
  enabled: Number(b.enabled),
  opening_debit: Number(b.opening_debit ?? 0),
  opening_credit: Number(b.opening_credit ?? 0),
  opening_orig_debit: Number(b.opening_orig_debit ?? 0),
  opening_orig_credit: Number(b.opening_orig_credit ?? 0),
  opening_rate: b.opening_rate != null ? Number(b.opening_rate) : null,
});

const normAccount = (a: any): FinAccountItem => ({
  ...a,
  id: Number(a.id),
  company_id: Number(a.company_id),
  is_leaf: Number(a.is_leaf),
  is_preset: Number(a.is_preset),
  enabled: Number(a.enabled),
});

export const financeSetupApi = {
  async overview(period?: string): Promise<FinDashboardOverview> {
    const res: any = await http.get('/finance/setup/overview', { params: period ? { period } : undefined });
    const d = res.data;
    return {
      ...d,
      companyId: Number(d.companyId),
      bankAccounts: (d.bankAccounts ?? []).map(normBank),
    };
  },

  async listAccounts(category?: FinAccountCategory): Promise<FinAccountItem[]> {
    const res: any = await http.get('/finance/setup/accounts', { params: category ? { category } : undefined });
    return (res.data ?? []).map(normAccount);
  },

  async createAccount(payload: CreateFinAccountPayload): Promise<FinAccountItem> {
    const res: any = await http.post('/finance/setup/accounts', payload);
    return normAccount(res.data);
  },

  async listBankAccounts(period?: string): Promise<FinBankAccountItem[]> {
    const res: any = await http.get('/finance/setup/bank-accounts', { params: period ? { period } : undefined });
    return (res.data ?? []).map(normBank);
  },

  async createBankAccount(payload: CreateFinBankPayload): Promise<FinBankAccountItem> {
    const res: any = await http.post('/finance/setup/bank-accounts', payload);
    return normBank(res.data);
  },

  async updateBankAccount(id: number, payload: Partial<CreateFinBankPayload> & { enabled?: number }): Promise<FinBankAccountItem> {
    const res: any = await http.patch(`/finance/setup/bank-accounts/${id}`, payload);
    return normBank(res.data);
  },

  async listOpeningBalances(period?: string): Promise<FinOpeningBalanceSummary> {
    const res: any = await http.get('/finance/setup/opening-balances', { params: period ? { period } : undefined });
    const d = res.data;
    return {
      ...d,
      items: (d.items ?? []).map((x: any) => ({
        ...x,
        id: x.id != null ? Number(x.id) : undefined,
        bank_account_id: x.bank_account_id != null ? Number(x.bank_account_id) : null,
        counterparty_id: x.counterparty_id != null ? Number(x.counterparty_id) : null,
        orig_debit: Number(x.orig_debit ?? 0),
        orig_credit: Number(x.orig_credit ?? 0),
        open_rate: x.open_rate != null ? Number(x.open_rate) : null,
        debit: Number(x.debit ?? 0),
        credit: Number(x.credit ?? 0),
      })),
    };
  },

  async saveOpeningBalances(period: string, items: SaveOpeningLinePayload[]): Promise<FinOpeningBalanceSummary> {
    const res: any = await http.post('/finance/setup/opening-balances', { period, items });
    return res.data;
  },
};

// ============================================================
// Phase 1B：银行流水与出纳协作 API
// ============================================================

export interface MatchBankPayload {
  offsetAccountCode: string;
  summary?: string;
  counterpartyType?: FinCounterpartyType;
  counterpartyId?: number | null;
  counterpartyName?: string | null;
  fxRate?: number | null;
  fxRateSource?: 'SETTLEMENT' | 'MANUAL' | 'NONE';
  feeOrigAmount?: number | null;
  feeAccountCode?: string | null;
}

const normStmt = (r: any): FinBankStatementItem => ({
  ...r,
  id: Number(r.id),
  company_id: Number(r.company_id),
  bank_account_id: Number(r.bank_account_id),
  amount: Number(r.amount ?? 0),
  balance_after: r.balance_after != null ? Number(r.balance_after) : null,
  fx_rate: r.fx_rate != null ? Number(r.fx_rate) : null,
  voucher_id: r.voucher_id != null ? Number(r.voucher_id) : null,
  voucher_no: r.voucher_no != null ? Number(r.voucher_no) : null,
  imported_by: r.imported_by != null ? Number(r.imported_by) : null,
});

const normVoucher = (v: any): FinVoucherItem => ({
  ...v,
  id: Number(v.id),
  company_id: Number(v.company_id),
  voucher_no: Number(v.voucher_no),
  attachment_count: Number(v.attachment_count ?? 0),
  debit_total: Number(v.debit_total ?? 0),
  credit_total: Number(v.credit_total ?? 0),
  editable_lines: Number(v.editable_lines ?? 0),
  is_transfer: Number(v.is_transfer ?? 0),
  reversed_from_id: v.reversed_from_id != null ? Number(v.reversed_from_id) : null,
  created_by: v.created_by != null ? Number(v.created_by) : null,
  posted_by: v.posted_by != null ? Number(v.posted_by) : null,
  lines: (v.lines ?? []).map((ln: any) => ({
    ...ln,
    id: Number(ln.id),
    voucher_id: Number(ln.voucher_id),
    line_no: Number(ln.line_no),
    bank_account_id: ln.bank_account_id != null ? Number(ln.bank_account_id) : null,
    counterparty_id: ln.counterparty_id != null ? Number(ln.counterparty_id) : null,
    orig_amount: Number(ln.orig_amount ?? 0),
    exchange_rate: ln.exchange_rate != null ? Number(ln.exchange_rate) : null,
    debit: Number(ln.debit ?? 0),
    credit: Number(ln.credit ?? 0),
  })),
});

export const financeBankApi = {
  async listStatements(params: {
    period?: string;
    bankAccountId?: number;
    bizKind?: string;
    dispatchStatus?: string;
    matchStatus?: string;
    keyword?: string;
    page?: number;
    size?: number;
  }): Promise<FinBankStatementListResult> {
    const res: any = await http.get('/finance/bank/statements', { params });
    const rawItems = Array.isArray(res.data) ? res.data : (res.data?.items ?? []);
    const meta = Array.isArray(res.data) ? res : (res.data ?? {});
    return {
      items: rawItems.map(normStmt),
      total: Number(meta.total ?? rawItems.length),
      page: Number(meta.page ?? params.page ?? 1),
      size: Number(meta.size ?? params.size ?? 50),
      bankStats: (meta.bankStats ?? []).map((b: any) => ({
        ...b,
        id: Number(b.id),
        opening_cny: Number(b.opening_cny ?? 0),
        opening_orig: Number(b.opening_orig ?? 0),
        current_cny: Number(b.current_cny ?? 0),
        current_orig: Number(b.current_orig ?? 0),
        statement_count: Number(b.statement_count ?? 0),
        unmatched_count: Number(b.unmatched_count ?? 0),
        pushed_count: Number(b.pushed_count ?? 0),
      })),
      summary: {
        totalCount: Number(meta.summary?.totalCount ?? 0),
        matchedCount: Number(meta.summary?.matchedCount ?? 0),
        unmatchedCount: Number(meta.summary?.unmatchedCount ?? 0),
        pushedCount: Number(meta.summary?.pushedCount ?? 0),
        returnedCount: Number(meta.summary?.returnedCount ?? 0),
      },
    };
  },

  async previewImport(file: File, bankAccountId: number, formatOverride?: string): Promise<FinBankImportPreview> {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('bankAccountId', String(bankAccountId));
    if (formatOverride && formatOverride !== 'AUTO') fd.append('formatOverride', formatOverride);
    const res: any = await http.post('/finance/bank/statements/import/preview', fd);
    const d = res.data;
    return {
      ...d,
      bankAccountId: Number(d.bankAccountId),
      rows: (d.rows ?? []).map((r: any) => ({
        ...r,
        amount: Number(r.amount ?? 0),
        balanceAfter: r.balanceAfter != null ? Number(r.balanceAfter) : null,
      })),
    };
  },

  async confirmImport(
    bankAccountId: number,
    filename: string,
    rows: FinBankImportRowPreview[],
  ): Promise<{ insertedCount: number; skippedDuplicateCount: number; bridgedRefundCount: number }> {
    const cleanRows = rows
      .filter((r) => !r.isDuplicate)
      .map((r) => ({
        txDate: r.txDate,
        txTime: r.txTime,
        serialNo: r.serialNo,
        direction: r.direction,
        amount: r.amount,
        balanceAfter: r.balanceAfter,
        counterpartyName: r.counterpartyName,
        counterpartyAccount: r.counterpartyAccount,
        summary: r.summary,
        bizKind: r.bizKind as FinBankBizKind,
        fxPairKey: r.fxPairKey,
      }));
    const res: any = await http.post('/finance/bank/statements/import/confirm', {
      bankAccountId,
      filename,
      rows: cleanRows,
    });
    return res.data;
  },

  async dispatch(statementIds: number[], remark?: string): Promise<{ pushedCount: number }> {
    const res: any = await http.post('/finance/bank/statements/dispatch', { statementIds, remark });
    return res.data;
  },

  async returnStatement(id: number, reason: string): Promise<void> {
    await http.post(`/finance/bank/statements/${id}/return`, { reason });
  },

  async match(id: number, payload: MatchBankPayload): Promise<FinVoucherItem> {
    const res: any = await http.post(`/finance/bank/statements/${id}/match`, payload);
    return normVoucher(res.data);
  },

  async unmatch(id: number): Promise<void> {
    await http.post(`/finance/bank/statements/${id}/unmatch`);
  },

  async logs(id: number): Promise<FinBankDispatchLogItem[]> {
    const res: any = await http.get(`/finance/bank/statements/${id}/logs`);
    return (res.data ?? []).map((x: any) => ({
      ...x,
      id: Number(x.id),
      statement_id: Number(x.statement_id),
      operator_id: Number(x.operator_id),
      target_user_id: x.target_user_id != null ? Number(x.target_user_id) : null,
    }));
  },
};

// ============================================================
// Phase 1B：会计凭证与往来单位 API
// ============================================================

export interface VoucherLinePayload {
  summary: string;
  accountCode: string;
  bankAccountId?: number | null;
  counterpartyType?: FinCounterpartyType;
  counterpartyId?: number | null;
  counterpartyName?: string | null;
  currency?: string;
  origAmount?: number;
  exchangeRate?: number | null;
  debit: number;
  credit: number;
}

export interface SaveVoucherPayload {
  voucherDate: string;
  voucherWord?: string;
  memo: string;
  attachmentCount?: number;
  lines: VoucherLinePayload[];
}

export const financeVoucherApi = {
  async list(params: {
    period?: string;
    status?: string;
    sourceType?: string;
    accountCode?: string;
    keyword?: string;
    page?: number;
    size?: number;
  }): Promise<FinVoucherListResult> {
    const res: any = await http.get('/finance/vouchers', { params });
    const rawItems = Array.isArray(res.data) ? res.data : (res.data?.items ?? []);
    const meta = Array.isArray(res.data) ? res : (res.data ?? {});
    return {
      items: rawItems.map(normVoucher),
      total: Number(meta.total ?? rawItems.length),
      page: Number(meta.page ?? params.page ?? 1),
      size: Number(meta.size ?? params.size ?? 30),
      kpi: {
        totalCount: Number(meta.kpi?.totalCount ?? 0),
        draftCount: Number(meta.kpi?.draftCount ?? 0),
        postedCount: Number(meta.kpi?.postedCount ?? 0),
        reversedCount: Number(meta.kpi?.reversedCount ?? 0),
        postedDebitTotal: Number(meta.kpi?.postedDebitTotal ?? 0),
      },
    };
  },

  async get(id: number): Promise<FinVoucherItem> {
    const res: any = await http.get(`/finance/vouchers/${id}`);
    return normVoucher(res.data);
  },

  async counterparties(keyword?: string): Promise<FinCounterpartyOption[]> {
    const res: any = await http.get('/finance/vouchers/counterparties', {
      params: keyword ? { keyword } : undefined,
    });
    return (res.data ?? []).map((x: any) => ({
      ...x,
      id: Number(x.id),
    }));
  },

  async create(payload: SaveVoucherPayload): Promise<FinVoucherItem> {
    const res: any = await http.post('/finance/vouchers', payload);
    return normVoucher(res.data);
  },

  async update(id: number, payload: Partial<SaveVoucherPayload>): Promise<FinVoucherItem> {
    const res: any = await http.patch(`/finance/vouchers/${id}`, payload);
    return normVoucher(res.data);
  },

  async post(id: number): Promise<FinVoucherItem> {
    const res: any = await http.post(`/finance/vouchers/${id}/post`);
    return normVoucher(res.data);
  },

  async batchPost(ids: number[]): Promise<{ postedCount: number }> {
    const res: any = await http.post('/finance/vouchers/batch-post', { ids });
    return res.data;
  },

  async reverse(id: number, reason: string): Promise<{
    original: FinVoucherItem;
    reversal: FinVoucherItem;
    correction: FinVoucherItem;
  }> {
    const res: any = await http.post(`/finance/vouchers/${id}/reverse`, { reason });
    return {
      original: normVoucher(res.data.original),
      reversal: normVoucher(res.data.reversal),
      correction: normVoucher(res.data.correction),
    };
  },

  async remove(id: number): Promise<void> {
    await http.delete(`/finance/vouchers/${id}`);
  },
};

// ============================================================
// Phase 1B：五页签会计账簿 API
// ============================================================

export const financeLedgerApi = {
  async trialBalance(period: string, includeDraft = false): Promise<FinTrialBalanceResult> {
    const res: any = await http.get('/finance/ledger/trial-balance', {
      params: { period, includeDraft: includeDraft ? '1' : '0' },
    });
    return res.data;
  },

  async general(period: string, includeDraft = false): Promise<FinGeneralLedgerRow[]> {
    const res: any = await http.get('/finance/ledger/general', {
      params: { period, includeDraft: includeDraft ? '1' : '0' },
    });
    return res.data ?? [];
  },

  async banks(
    period: string,
    bankAccountId?: number,
    includeDraft = false,
    rangeMode: FxLedgerRangeMode = 'YTD',
  ): Promise<FinBankLedgerBook[]> {
    const res: any = await http.get('/finance/ledger/banks', {
      params: {
        period,
        ...(bankAccountId ? { bankAccountId } : {}),
        includeDraft: includeDraft ? '1' : '0',
        rangeMode,
      },
    });
    return (res.data ?? []).map((b: any) => ({ ...b, bankAccountId: Number(b.bankAccountId) }));
  },

  async parties(params: {
    period: string;
    accountCode?: string;
    counterpartyType?: string;
    keyword?: string;
    includeDraft?: boolean;
    rangeMode?: FxLedgerRangeMode;
  }): Promise<FinPartyLedgerBook[]> {
    const res: any = await http.get('/finance/ledger/parties', {
      params: {
        period: params.period,
        ...(params.accountCode ? { accountCode: params.accountCode } : {}),
        ...(params.counterpartyType ? { counterpartyType: params.counterpartyType } : {}),
        ...(params.keyword ? { keyword: params.keyword } : {}),
        includeDraft: params.includeDraft ? '1' : '0',
        rangeMode: params.rangeMode ?? 'YTD',
      },
    });
    return (res.data ?? []).map((p: any) => ({
      ...p,
      counterpartyId: p.counterpartyId != null ? Number(p.counterpartyId) : null,
    }));
  },

  async leaf(
    period: string,
    accountCode: string,
    includeDraft = false,
    rangeMode: FxLedgerRangeMode = 'YTD',
  ): Promise<FinLeafLedgerBook> {
    const res: any = await http.get('/finance/ledger/leaf', {
      params: { period, accountCode, includeDraft: includeDraft ? '1' : '0', rangeMode },
    });
    return res.data;
  },

  async exportFxXlsx(params: {
    period: string;
    kind: 'bank' | 'party' | 'leaf';
    bankAccountId?: number;
    accountCode?: string;
    counterpartyType?: string;
    counterpartyId?: number | null;
    counterpartyName?: string;
    includeDraft?: boolean;
    rangeMode?: FxLedgerRangeMode;
  }): Promise<{ blob: Blob; filename: string }> {
    const qs = new URLSearchParams({
      period: params.period,
      kind: params.kind,
      includeDraft: params.includeDraft ? '1' : '0',
      rangeMode: params.rangeMode ?? 'YTD',
    });
    if (params.bankAccountId) qs.set('bankAccountId', String(params.bankAccountId));
    if (params.accountCode) qs.set('accountCode', params.accountCode);
    if (params.counterpartyType) qs.set('counterpartyType', params.counterpartyType);
    if (params.counterpartyId != null) qs.set('counterpartyId', String(params.counterpartyId));
    if (params.counterpartyName) qs.set('counterpartyName', params.counterpartyName);

    const headers: Record<string, string> = {};
    const token = localStorage.getItem('token');
    if (token) headers.Authorization = `Bearer ${token}`;
    if (currentCompany.value) headers[COMPANY_HEADER] = String(currentCompany.value.id);

    const resp = await fetch(`/api/v1/finance/ledger/export-fx-xlsx?${qs.toString()}`, { headers });
    if (resp.status === 401) {
      redirectToLogin();
      throw new Error('登录已过期，请重新登录');
    }
    if (!resp.ok) {
      let msg = '导出复币明细账失败';
      try {
        const j = await resp.json();
        if (j?.msg) msg = j.msg;
      } catch { /* 保持默认提示 */ }
      throw new Error(msg);
    }
    const disposition = resp.headers.get('Content-Disposition') || '';
    const match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
    const filename = match
      ? decodeURIComponent(match[1])
      : `${params.accountCode ?? params.kind}_${params.period}_复币明细账.xlsx`;
    const blob = await resp.blob();
    return { blob, filename };
  },
};

// ============================================================
// Phase 2：税务发票四表、三类抵扣勾选、数电原件与出口退税方案 C API
// ============================================================

export const financeTaxInvoiceApi = {
  async list(params: {
    period?: string;
    usageType?: string;
    deductRuleClass?: number;
    missingOriginalOnly?: boolean;
    keyword?: string;
    page?: number;
    size?: number;
  }): Promise<FinTaxInvoiceListResult> {
    const res: any = await http.get('/finance/tax-invoices', { params });
    const rawItems = Array.isArray(res.data) ? res.data : (res.data?.items ?? []);
    const meta = Array.isArray(res.data) ? res : (res.data ?? {});
    return {
      items: rawItems,
      total: Number(meta.total ?? rawItems.length),
      page: Number(meta.page ?? params.page ?? 1),
      size: Number(meta.size ?? params.size ?? 50),
      kpi: {
        totalCount: Number(meta.kpi?.totalCount ?? 0),
        deductCount: Number(meta.kpi?.deductCount ?? 0),
        refundCount: Number(meta.kpi?.refundCount ?? 0),
        abnormalCount: Number(meta.kpi?.abnormalCount ?? 0),
        missingDigitalOriginalCount: Number(meta.kpi?.missingDigitalOriginalCount ?? 0),
        unconfirmedTaxTotal: Number(meta.kpi?.unconfirmedTaxTotal ?? 0),
      },
    };
  },

  async previewAcquired(file: File): Promise<FinAcquiredImportPreview> {
    const fd = new FormData();
    fd.append('file', file);
    const res: any = await http.post('/finance/tax-invoices/import-acquired/preview', fd);
    return res.data;
  },

  async confirmAcquired(
    filename: string,
    rows: FinAcquiredImportRowPreview[],
  ): Promise<{ insertedCount: number; updatedCount: number; skippedDuplicateCount: number; portalOrigReusedCount: number }> {
    const cleanRows = rows.map((r) => ({
      invoiceNo: r.invoiceNo,
      invoiceCode: r.invoiceCode,
      paperNo: r.paperNo,
      isDigital: r.isDigital,
      issueDate: r.issueDate,
      sellerName: r.sellerName,
      sellerTaxNo: r.sellerTaxNo,
      buyerName: r.buyerName,
      buyerTaxNo: r.buyerTaxNo,
      amount: r.amount,
      taxAmount: r.taxAmount,
      totalAmount: r.totalAmount,
      invoiceType: r.invoiceType,
      bizType: r.bizType,
      invoiceStatus: r.invoiceStatus,
      riskLevel: r.riskLevel,
      riskStatus: r.riskStatus,
      redLockFlag: r.redLockFlag,
      contractNo: r.contractNo,
      mainContractNo: r.mainContractNo,
      importAction: r.importAction,
      portalReconcileId: r.portalReconcileId,
    }));
    const res: any = await http.post('/finance/tax-invoices/import-acquired/confirm', { filename, rows: cleanRows });
    return res.data;
  },

  async deductCandidates(period: string): Promise<FinDeductCandidatesResult> {
    const res: any = await http.get('/finance/tax-invoices/deduct-candidates', { params: { period } });
    return res.data;
  },

  async toggleTick(ids: number[], tickFlag: 0 | 1): Promise<{ updatedCount: number }> {
    const res: any = await http.patch('/finance/tax-invoices/deduct-candidates/tick', { ids, tickFlag });
    return res.data;
  },

  async exportDeductTickXlsx(period: string): Promise<{ blob: Blob; filename: string }> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = localStorage.getItem('token');
    if (token) headers.Authorization = `Bearer ${token}`;
    if (currentCompany.value) headers[COMPANY_HEADER] = String(currentCompany.value.id);

    const resp = await fetch('/api/v1/finance/tax-invoices/deduct-candidates/export-xlsx', {
      method: 'POST',
      headers,
      body: JSON.stringify({ period }),
    });
    if (resp.status === 401) {
      redirectToLogin();
      throw new Error('登录已过期，请重新登录');
    }
    if (!resp.ok) {
      let msg = '导出 22 列抵扣勾选表失败';
      try {
        const j = await resp.json();
        if (j?.msg) msg = j.msg;
      } catch { /* 保持默认提示 */ }
      throw new Error(msg);
    }
    const disposition = resp.headers.get('Content-Disposition') || '';
    const match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
    const filename = match
      ? decodeURIComponent(match[1])
      : `抵扣勾选增值税发票信息_${period.replace('-', '')}.xlsx`;
    return { blob: await resp.blob(), filename };
  },

  async previewUsageConfirm(file: File, period?: string): Promise<FinUsageConfirmPreview> {
    const fd = new FormData();
    fd.append('file', file);
    if (period) fd.append('period', period);
    const res: any = await http.post('/finance/tax-invoices/usage-confirm/preview', fd);
    return res.data;
  },

  async confirmUsageImport(
    period: string,
    filename: string,
    rows: FinUsageConfirmRowPreview[],
    abnormalRows: FinUsageConfirmRowPreview[],
  ): Promise<{
    confirmedCount: number;
    abnormalCount: number;
    reimbSplitCount: number;
    voucher050Id: number | null;
    voucher051Id: number | null;
  }> {
    const pick = (r: FinUsageConfirmRowPreview) => ({
      invoiceNo: r.invoiceNo,
      invoiceCode: r.invoiceCode,
      paperNo: r.paperNo,
      issueDate: r.issueDate,
      sellerName: r.sellerName,
      sellerTaxNo: r.sellerTaxNo,
      amount: r.amount,
      taxAmount: r.taxAmount,
      effectiveTaxAmount: r.effectiveTaxAmount,
      invoiceType: r.invoiceType,
      invoiceStatus: r.invoiceStatus,
      riskLevel: r.riskLevel,
      riskStatus: r.riskStatus,
      isPastPeriod: r.isPastPeriod,
      reimbId: r.reimbId,
    });
    const res: any = await http.post('/finance/tax-invoices/usage-confirm/confirm', {
      period,
      filename,
      rows: rows.map(pick),
      abnormalRows: abnormalRows.map(pick),
    });
    return res.data;
  },

  async listBatches(period?: string): Promise<FinVatTickBatchItem[]> {
    const res: any = await http.get('/finance/tax-invoices/batches', { params: period ? { period } : undefined });
    return res.data ?? [];
  },

  async originalCheck(): Promise<FinOriginalCheckResult> {
    const res: any = await http.get('/finance/tax-invoices/originals');
    return res.data;
  },

  async importOriginals(files: File[]): Promise<{
    uploadedCount: number;
    skippedDuplicateCount: number;
    recognizedDigitalCount: number;
  }> {
    const fd = new FormData();
    for (const f of files) fd.append('files', f);
    const res: any = await http.post('/finance/tax-invoices/originals/import', fd);
    return res.data;
  },

  async syncPortalOriginals(): Promise<{ syncedCount: number }> {
    const res: any = await http.post('/finance/tax-invoices/originals/sync-portal');
    return res.data;
  },
};

export const financeRefundApi = {
  async previewConfirmSheet(file: File): Promise<FinRefundConfirmPreview> {
    const fd = new FormData();
    fd.append('file', file);
    const res: any = await http.post('/finance/refund/confirm-sheet/preview', fd);
    return res.data;
  },

  async confirmSheet(
    period: string,
    filename: string,
    rows: FinRefundConfirmRowPreview[],
  ): Promise<{ updatedCount: number; createdCount: number }> {
    const res: any = await http.post('/finance/refund/confirm-sheet/confirm', {
      period,
      filename,
      rows: rows.map((r) => ({
        kind: r.kind,
        invoiceNo: r.invoiceNo,
        invoiceCode: r.invoiceCode,
        paperNo: r.paperNo,
        issueDate: r.issueDate,
        sellerTaxNo: r.sellerTaxNo,
        sellerName: r.sellerName,
        amount: r.amount,
        taxAmount: r.taxAmount,
        invoiceStatus: r.invoiceStatus,
        riskLevel: r.riskLevel,
        riskStatus: r.riskStatus,
      })),
    });
    return res.data;
  },

  async listBatches(): Promise<FinRefundFilingBatchItem[]> {
    const res: any = await http.get('/finance/refund/filing-batches');
    return res.data ?? [];
  },

  async importFilingPair(files: File[]): Promise<FinRefundFilingBatchItem[]> {
    const fd = new FormData();
    for (const f of files) fd.append('files', f);
    const res: any = await http.post('/finance/refund/filing-batches/import', fd);
    return res.data ?? [];
  },

  async matchBatchCash(batchId: number, bankStatementId: number, summary?: string): Promise<FinVoucherItem> {
    const res: any = await http.post(`/finance/refund/filing-batches/${batchId}/match-cash`, {
      bankStatementId,
      summary,
    });
    return normVoucher(res.data);
  },

  async yearEndPreview(year: string): Promise<FinYearEndAccrualPreview> {
    const res: any = await http.get('/finance/refund/year-end-preview', { params: { year } });
    return res.data;
  },

  async createYearEndAccrual(year: string, customerName?: string, supplierName?: string): Promise<FinVoucherItem> {
    const res: any = await http.post('/finance/refund/year-end-accrual', { year, customerName, supplierName });
    return normVoucher(res.data);
  },
};

// ============================================================
// Phase 3：工资四步倒序核算与员工报销 API
// ============================================================

export const financePayrollApi = {
  async listFixed(): Promise<FinPayrollFixedItem[]> {
    const res: any = await http.get('/finance/payroll/fixed-roster');
    return res.data ?? [];
  },

  async saveFixed(items: Array<{
    empNo: string;
    empName: string;
    idCard?: string;
    department?: string;
    baseSalary: number;
    fixedAllowance?: number;
    estNetSalary: number;
    enabled?: number;
  }>): Promise<FinPayrollFixedItem[]> {
    const res: any = await http.put('/finance/payroll/fixed-roster', { items });
    return res.data ?? [];
  },

  async getRun(period: string): Promise<FinPayrollRunDetail | null> {
    const res: any = await http.get(`/finance/payroll/runs/${period}`);
    return res.data ?? null;
  },

  async cashierConfirm(period: string, items: Array<{ empNo: string; empName: string; netPaidAmount: number }>): Promise<FinPayrollRunDetail> {
    const res: any = await http.post(`/finance/payroll/runs/${period}/cashier-confirm`, { items });
    return res.data;
  },

  async verifyPaid(period: string, bankStatementId: number, summary?: string): Promise<FinPayrollRunDetail> {
    const res: any = await http.post(`/finance/payroll/runs/${period}/verify-paid`, { bankStatementId, summary });
    return res.data;
  },

  async saveSocialFundIit(period: string, taxPeriod: string, items: Array<{
    empNo: string;
    pensionPersonal: number;
    medicalPersonal: number;
    unemployPersonal: number;
    fundPersonal: number;
    iitAmount: number;
    socialUnitAmount: number;
    fundUnitAmount: number;
  }>): Promise<FinPayrollRunDetail> {
    const res: any = await http.post(`/finance/payroll/runs/${period}/social-fund-iit`, { taxPeriod, items });
    return res.data;
  },

  async verifyBankDeduct(period: string, items: Array<{ deductKind: FinPayrollDeductKind; bankStatementId: number }>): Promise<FinPayrollRunDetail> {
    const res: any = await http.post(`/finance/payroll/runs/${period}/verify-bank-deduct`, { items });
    return res.data;
  },

  async settle(period: string): Promise<FinPayrollRunDetail> {
    const res: any = await http.post(`/finance/payroll/runs/${period}/settle`);
    return res.data;
  },

  async outputs(period: string): Promise<FinPayrollOutputsResult> {
    const res: any = await http.get(`/finance/payroll/runs/${period}/outputs`);
    return res.data;
  },

  async exportXlsx(period: string): Promise<{ blob: Blob; filename: string }> {
    const headers: Record<string, string> = {};
    const token = localStorage.getItem('token');
    if (token) headers.Authorization = `Bearer ${token}`;
    if (currentCompany.value) headers[COMPANY_HEADER] = String(currentCompany.value.id);
    const resp = await fetch(`/api/v1/finance/payroll/runs/${period}/export-xlsx`, { headers });
    if (resp.status === 401) {
      redirectToLogin();
      throw new Error('登录已过期，请重新登录');
    }
    if (!resp.ok) throw new Error('导出薪酬三项成果失败');
    return { blob: await resp.blob(), filename: `薪酬三项法定成果_${period.replace('-', '')}.xlsx` };
  },
};

export interface SaveReimbPayload {
  department?: string | null;
  tripStart?: string | null;
  tripEnd?: string | null;
  submitDate?: string;
  travelDays?: number;
  items: Array<{
    id?: number;
    zone: FinReimbZone;
    category: string;
    accountCode: string;
    routeOrDesc?: string | null;
    isTaxExemptSubsidy?: number;
    invoiceNo?: string | null;
    invoiceDate?: string | null;
    faceAmount?: number;
    claimAmount: number;
  }>;
}

export const financeReimburseApi = {
  async list(params: { scope?: string; status?: string; keyword?: string; page?: number; size?: number }): Promise<FinReimbListResult> {
    const res: any = await http.get('/finance/reimbursements', { params });
    const rawItems = Array.isArray(res.data) ? res.data : (res.data?.items ?? []);
    const meta = Array.isArray(res.data) ? res : (res.data ?? {});
    return {
      items: rawItems,
      total: Number(meta.total ?? rawItems.length),
      page: Number(meta.page ?? params.page ?? 1),
      size: Number(meta.size ?? params.size ?? 20),
      kpi: {
        totalCount: Number(meta.kpi?.totalCount ?? 0),
        draftCount: Number(meta.kpi?.draftCount ?? 0),
        pendingApproveCount: Number(meta.kpi?.pendingApproveCount ?? 0),
        pendingPayCount: Number(meta.kpi?.pendingPayCount ?? 0),
        paidTotal: Number(meta.kpi?.paidTotal ?? 0),
        deferredCount: Number(meta.kpi?.deferredCount ?? 0),
      },
    };
  },

  async get(id: number): Promise<FinReimbDetail> {
    const res: any = await http.get(`/finance/reimbursements/${id}`);
    return res.data;
  },

  async create(payload: SaveReimbPayload): Promise<FinReimbDetail> {
    const res: any = await http.post('/finance/reimbursements', payload);
    return res.data;
  },

  async update(id: number, payload: SaveReimbPayload): Promise<FinReimbDetail> {
    const res: any = await http.patch(`/finance/reimbursements/${id}`, payload);
    return res.data;
  },

  async uploadInvoice(reimbId: number, itemId: number, file: File): Promise<FinReimbUploadResult> {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('itemId', String(itemId));
    const res: any = await http.post(`/finance/reimbursements/${reimbId}/upload-invoice`, fd);
    return res.data;
  },

  async submit(id: number): Promise<FinReimbDetail> {
    const res: any = await http.patch(`/finance/reimbursements/${id}/submit`);
    return res.data;
  },

  async approve(id: number): Promise<FinReimbDetail> {
    const res: any = await http.patch(`/finance/reimbursements/${id}/approve`);
    return res.data;
  },

  async reject(id: number, reason: string): Promise<FinReimbDetail> {
    const res: any = await http.patch(`/finance/reimbursements/${id}/reject`, { reason });
    return res.data;
  },

  async deferNext(id: number): Promise<FinReimbDetail> {
    const res: any = await http.patch(`/finance/reimbursements/${id}/defer-next`);
    return res.data;
  },

  async payMatch(id: number, bankStatementId: number, summary?: string): Promise<FinReimbDetail> {
    const res: any = await http.post(`/finance/reimbursements/${id}/pay-match`, { bankStatementId, summary });
    return res.data;
  },

  async voidReimb(id: number): Promise<FinReimbDetail> {
    const res: any = await http.patch(`/finance/reimbursements/${id}/void`);
    return res.data;
  },
};

// ============================================================
// Phase 4：月末结账（Q-10 重开）与电子税务局 6 表财务报表 API
// ============================================================

export const financePeriodApi = {
  async checks(period: string): Promise<FinPeriodChecksResult> {
    const res: any = await http.get('/finance/period/checks', { params: { period } });
    return res.data;
  },

  async close(period: string): Promise<FinPeriodChecksResult> {
    const res: any = await http.post('/finance/period/close', { period });
    return res.data;
  },

  async reopen(period: string, reason: string): Promise<FinPeriodChecksResult> {
    const res: any = await http.post('/finance/period/reopen', { period, reason });
    return res.data;
  },
};

export const financeReportApi = {
  async financial(period: string, kind: FinReportKind = 'MONTH'): Promise<FinFinancialReportResult> {
    const res: any = await http.get('/finance/reports/financial', { params: { period, kind } });
    return res.data;
  },

  async snapshots(period?: string): Promise<FinReportSnapshotItem[]> {
    const res: any = await http.get('/finance/reports/snapshots', {
      params: period ? { period } : undefined,
    });
    return res.data ?? [];
  },

  async exportTaxXlsx(period: string, kind: FinReportKind = 'MONTH'): Promise<{ blob: Blob; filename: string }> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = localStorage.getItem('token');
    if (token) headers.Authorization = `Bearer ${token}`;
    if (currentCompany.value) headers[COMPANY_HEADER] = String(currentCompany.value.id);

    const resp = await fetch('/api/v1/finance/reports/export-tax-xlsx', {
      method: 'POST',
      headers,
      body: JSON.stringify({ period, kind }),
    });
    if (resp.status === 401) {
      redirectToLogin();
      throw new Error('登录已过期，请重新登录');
    }
    if (!resp.ok) {
      let msg = '导出税务局 6 表财务报表失败';
      try {
        const j = await resp.json();
        if (j?.msg) msg = j.msg;
      } catch { /* 保持默认提示 */ }
      throw new Error(msg);
    }
    const disposition = resp.headers.get('Content-Disposition') || '';
    const match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
    const filename = match
      ? decodeURIComponent(match[1])
      : `税局财务报表_${period.replace('-', '')}_${kind}.xlsx`;
    return { blob: await resp.blob(), filename };
  },
};
