import { http } from './index';

/**
 * #214（2026-12-08 qiao「付款里上传的银行水单可以直接读取银行流水号、日期及金额」）：
 * 后端 POST /payments/ocr-slip（multipart 字段 file，权限同 PAYMENT_SLIP_ROLES，≤20MB 图片/PDF）
 * 返回识别结果，识别不到为 null（绝不编造）。前端只做预填，以人工核对后保存为准。
 */
export interface SlipOcrResult {
  bankSerialNo: string | null;
  txDate: string | null;
  amount: string | null;
  message?: string;
}
/** 水单 OCR 专用：本地识别引擎可能跑几十秒，不能用全局 15s 超时（同上传 B089 的口径） */
export const SLIP_OCR_TIMEOUT_MS = 120_000;
export const paymentSlipApi = {
  ocr: (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return http.post<unknown, { data: SlipOcrResult }>('/payments/ocr-slip', fd, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: SLIP_OCR_TIMEOUT_MS,
    });
  },
};

export interface ContractBalance {
  contract_id: number;
  contract_no: string;
  currency: string;
  contract_amount: number;
  prepaid_amount: number;
  cash_paid_amount: number;
  remaining: number | null;
  reason: string | null;
  /** 需求 3（2026-12-09）：合同定金比例（0~100），创建预付款「按合同定金%」快捷填入用；
   *  老缓存/老接口可能没带，按 0 处理（缺省时不猜比例）。 */
  deposit_ratio?: number;
}
/** 需求 2（2026-12-09）：预付款余额拆解（只读）。工厂合计与指定合同估算分开给，避免「¥124,520 跟单张合同对不上」。 */
export interface PrepayBalanceBreakdownItem {
  applicant?: string;
  id: number;
  /** YYYY-MM-DD（后端已按本地日期格式化） */
  pay_date: string;
  amount: number;
  used_amount: number;
  balance: number;
  /** 关联合同号（可能多张=prepayment_contract 分摊） */
  contract_nos: string[];
  is_multi_contract: boolean;
  remark: string | null;
}
export interface PrepayBalanceBreakdown {
  /** 该工厂全部未冲抵预付款余额合计（跨合同，四位小数口径与 /prepayments/balance 一致） */
  factory_balance: number;
  /** 未冲抵预付款笔数 */
  open_count: number;
  /** 传入 contract_id 时：关联该合同的可用预付估算额；未传为 null */
  contract_balance: number | null;
  items: PrepayBalanceBreakdownItem[];
}
export interface ContractBalanceReport {
  contracts: ContractBalance[];
  group_remaining: number | null;
  unlinked_cash_count?: number;
  issues: { type: 'prepayment' | 'payment'; source_id: number; source_no: string; amount: number; contract_ids: number[] }[];
}
export interface ContractAllocation { contract_id: number; amount: number }
export interface PrepaymentWithAllocations {
  id: number;
  amount: number | string;
  contract_allocations: { contract_id: number; contract_no: string; amount: number | null }[];
  needs_contract_allocation: boolean;
  allocation_note?: string;
  allocated_by_name?: string;
  allocated_at?: string;
}

export const prepaymentApi = {
  contractBalances: (factoryId: number, contractIds: number[], excludePrepaymentId?: number) =>
    http.get<unknown, { data: ContractBalanceReport }>('/payments/prepayments/contract-balances', {
      params: {
        factory_id: factoryId,
        contract_ids: contractIds.join(','),
        ...(excludePrepaymentId != null ? { exclude_prepayment_id: excludePrepaymentId } : {}),
      },
    }),
  confirmAllocations: (id: number, contract_allocations: ContractAllocation[], note: string) =>
    http.post(`/payments/prepayments/${id}/contract-allocations`, { contract_allocations, note }),
  list: (params?: Record<string, unknown>) =>
    http.get<unknown, any>('/payments/prepayments', { params }),
  getBalance: (factoryId: number) =>
    http.get<unknown, any>('/payments/prepayments/balance', { params: { factory_id: factoryId } }),
  /**
   * 需求 2（2026-12-09）：预付款余额拆解（只读，ADMIN/FINANCE/BUSINESS）。
   * 原 /prepayments/balance 仍返回纯数字（一键冲抵用），本接口只给横幅文案与明细浮层用；
   * contract_id 选传——传了才返回 contract_balance（关联该合同的可用预付估算额）。
   */
  getBalanceBreakdown: (factoryId: number, contractId?: number) =>
    http.get<unknown, { data: PrepayBalanceBreakdown }>('/payments/prepayments/balance-breakdown', {
      params: { factory_id: factoryId, ...(contractId != null ? { contract_id: contractId } : {}) },
    }),
  create: (dto: Record<string, unknown>) =>
    http.post<unknown, any>('/payments/prepayments', dto),
  update: (id: number, dto: Record<string, unknown>) =>
    http.put<unknown, any>(`/payments/prepayments/${id}`, dto),
  remove: (id: number) =>
    http.delete<unknown, any>(`/payments/prepayments/${id}`),
  slips: (id: number) => http.get<unknown, any>(`/payments/prepayments/${id}/slips`),
  recognizeSlip: (id: number, key: string) => http.post<unknown,any>(`/payments/prepayments/${id}/slips/${encodeURIComponent(key)}/recognize`,{}, {timeout:115000}),
  saveSlip: (id: number, dto: Record<string, unknown>) => http.post<unknown, any>(`/payments/prepayments/${id}/slips`, dto),
  // #134：给已登记的预付款挂/换银行水单；#214 可带水单流水号（bank_serial_no，选填）
  attachSlip: (id: number, slipUrl: string, bankSerialNo?: string) =>
    http.patch<unknown, any>(`/payments/prepayments/${id}/slip`, {
      slip_url: slipUrl,
      ...(bankSerialNo ? { bank_serial_no: bankSerialNo } : {}),
    }),
  // #145：给已登记的预付款挂/换对账单附件（传空串清除）
  attachStatement: (id: number, statementUrl: string) =>
    http.patch<unknown, any>(`/payments/prepayments/${id}/statement`, { statement_url: statementUrl }),
  // #170：给已登记的预付款挂/换发票（发票号 + 附件；传空串清除）
  attachInvoice: (id: number, dto: { invoice_no: string; invoice_url: string }) =>
    http.patch<unknown, any>(`/payments/prepayments/${id}/invoice`, dto),
};

export interface OffsetSelection {
  plan?: string;
  expected_unpaid: number;
  sources: Array<{ prepayment_id: number; amount: number }>;
}

export const paymentRequestApi = {
  list: (params?: Record<string, unknown>) =>
    http.get<unknown, any>('/payments/requests', { params }),
  create: (dto: Record<string, unknown>) =>
    http.post<unknown, any>('/payments/requests', dto),
  // 改草稿（仅 DRAFT；业务限本人创建的）
  update: (id: number, dto: Record<string, unknown>) =>
    http.patch(`/payments/requests/${id}`, dto),
  offsetOptions: (id:number) => http.get<unknown,any>(`/payments/requests/${id}/offset-options`),
  submit: (id: number, dto?: OffsetSelection) =>
    http.patch<unknown, any>(`/payments/requests/${id}/submit`, dto),
  approve: (id: number, dto?: OffsetSelection & { prepay_offset: number }) =>
    http.patch<unknown, any>(`/payments/requests/${id}/approve`, dto),
  offsetPrepay: (id: number, amount: number, selection: OffsetSelection) =>
    http.patch<unknown, any>(`/payments/requests/${id}/prepay-offset`, { amount, ...selection }),
  reverseOffset: (id: number, offsetId: number, reason: string) =>
    http.patch<unknown, any>(`/payments/requests/${id}/offsets/${offsetId}/reverse`, { reason }),
  reject: (id: number, reason: string) =>
    http.patch<unknown, any>(`/payments/requests/${id}/reject`, { reason }),
  // 分批付款（设计稿 06 v1.1：多次付款累计已付/未付，余额=0 转已付清）
  addRecord: (id: number, dto: Record<string, unknown>) =>
    http.post<unknown, { data: any }>(`/payments/requests/${id}/records`, dto),
  // #167 申请人筛选下拉：提过付款申请的人
  applicants: () =>
    http.get<unknown, { data: Array<{ id: number; name: string }> }>('/payments/requests/applicants'),
  getRecords: (id: number) =>
    http.get<unknown, { data: any[] }>(`/payments/requests/${id}/records`),
  // #151 只读详情（对账单号/合同号/经办人姓名/付款流水）
  getDetail: (id: number) =>
    http.get<unknown, { data: any }>(`/payments/requests/${id}`),
  // #155 已批准/已付款后补传发票（只改发票号与附件）
  attachInvoice: (id: number, dto: { invoice_no?: string; invoice_url?: string }) =>
    http.patch<unknown, any>(`/payments/requests/${id}/invoice`, dto),
  // #214：水单可同时带 bank_serial_no（OCR 预填/手填，选填）
  markPaid: (id: number, slipUrl: string, bankSerialNo?: string) =>
    http.patch<unknown, any>(`/payments/requests/${id}/paid`, {
      slip_url: slipUrl,
      ...(bankSerialNo ? { bank_serial_no: bankSerialNo } : {}),
    }),
  // 只挂水单不记账（#130：业务/船务给已批准/已付款的申请传水单，财务确认付款时自动带入）
  attachSlip: (id: number, slipUrl: string, bankSerialNo?: string) =>
    http.patch<unknown, any>(`/payments/requests/${id}/slip`, {
      slip_url: slipUrl,
      ...(bankSerialNo ? { bank_serial_no: bankSerialNo } : {}),
    }),
  // #230/#231：非合同付款补关联合同（保留原单号、原付款状态、已付金额、水单与发票）
  linkContract: (id: number, contractId: number) =>
    http.patch<unknown, any>(`/payments/requests/${id}/link-contract`, { contract_id: contractId }),
  voidRequest: (id: number, reason: string) =>
    http.patch<unknown, any>(`/payments/requests/${id}/void`, { reason }),
  remove: (id: number) =>
    http.delete(`/payments/requests/${id}`),
  // #135 合并付款：某工厂已确认、还没申请满的对账单（含已申请与剩余）
  payableReconciliations: (factoryId: number) =>
    http.get<unknown, any>('/payments/payable-reconciliations', { params: { factory_id: factoryId } }),
  // ===== #157 明细行 =====
  // 批准后追加一行（非合同付款；追加的行单独审批）
  appendLine: (id: number, dto: Record<string, unknown>) =>
    http.post<unknown, any>(`/payments/requests/${id}/lines`, dto),
  // 撤回批准后追加、还没审批的行
  withdrawLine: (id: number, lineId: number) =>
    http.delete(`/payments/requests/${id}/lines/${lineId}`),
  // 给某一行传/换发票
  attachLineInvoice: (id: number, lineId: number, dto: { invoice_no?: string; invoice_url?: string }) =>
    http.patch<unknown, any>(`/payments/requests/${id}/lines/${lineId}/invoice`, dto),
  // 结束本单（已付清、无待审批行；之后不能再追加）
  close: (id: number) =>
    http.patch<unknown, any>(`/payments/requests/${id}/close`),
  // 工厂往来账单：一次取齐付款申请/实付记录/预付款/对账单+汇总（导出用，避免前端 N+1）
  factoryStatement: (params: { factory_id: number; start_date?: string; end_date?: string }) =>
    http.get<unknown, any>('/payments/factory-statement', { params }),
};
