import { http } from './index';

export const settlementApi = {
  list: (params?: Record<string, unknown>) =>
    http.get<unknown, any>('/settlements', { params }),
  get: (id: number) =>
    http.get<unknown, any>(`/settlements/${id}`),
  create: (dto: Record<string, unknown>) =>
    http.post<unknown, any>('/settlements', dto),
  update: (id: number, dto: Record<string, unknown>) =>
    http.patch<unknown, any>(`/settlements/${id}`, dto),
  addCost: (id: number, dto: Record<string, unknown>) =>
    http.post<unknown, any>(`/settlements/${id}/costs`, dto),
  removeCost: (id: number, costId: number) =>
    http.delete<unknown, any>(`/settlements/${id}/costs/${costId}`),
  addReceipt: (id: number, dto: Record<string, unknown>) =>
    http.post<unknown, any>(`/settlements/${id}/receipts`, dto),
  removeReceipt: (id: number, receiptId: number) =>
    http.delete<unknown, any>(`/settlements/${id}/receipts/${receiptId}`),
  refreshCost: (id: number) =>
    http.patch<unknown, any>(`/settlements/${id}/refresh-cost`),
  stats: () =>
    http.get<unknown, any>('/settlements/stats'),
  // 从出口发票同步收汇(Q12/Q3)
  receiptAllocation: (id: number) => http.get<unknown,any>(`/settlements/${id}/receipt-allocation`),
  pullInvoiceReceipts: (id: number, dto?: object) => http.patch<unknown,any>(`/settlements/${id}/pull-invoice-receipts`,dto),
  // 款号/订单累计汇总(Q18 分批结算)
  // 建单前预览自动聚合的成本行（#91）
  costPreview: (orderId: number) =>
    http.get<unknown, any>('/settlements/cost-preview', { params: { order_id: orderId } }),
  // 跨公司合并结算：双主体资料预览 / 一键同步 / 导出打印数据
  linkedOrders: (params: { cost_company_id: number; keyword?: string; order_id?: number }) =>
    http.get<unknown, any>('/settlements/linked-orders', { params }),
  crossCompanyPreview: (params: { order_id: number; cost_company_id: number; style_no?: string; contract_ids?: string; internal_factory_ids?: string }) =>
    http.get<unknown, any>('/settlements/cross-company-preview', { params }),
  syncCrossCompany: (id: number, dto: Record<string, unknown> = {}) =>
    http.post<unknown, any>(`/settlements/${id}/sync-cross-company`, dto),
  exportData: (id: number) =>
    http.get<unknown, any>(`/settlements/${id}/export-data`),
  orderCosts: (order: number, settlement?: number) => settlement
    ? http.get<unknown, any>(`/settlements/${settlement}/order-costs`)
    : http.get<unknown, any>('/settlements/order-costs', {params:{order_id:order}}),
  saveSheet: (id: number, dto: object) => http.patch(`/settlements/${id}/cost-sheet`, dto),
  saveEstimate: (settlement: number, dto: Record<string,unknown>) => http.patch<unknown,any>(`/settlements/${settlement}/material-estimate`, dto),
  aggregate: (params: { style_no?: string; order_id?: number }) =>
    http.get<unknown, any>('/settlements/aggregate', { params }),
  refundReceived: (id: number, dto: object) => http.patch<unknown,any>(`/settlements/${id}/refund-received`,dto),
  reviewProfit: (id: number, noRefund: boolean) => http.patch(`/settlements/${id}/review-profit`,{no_refund:noRefund}),
  reopen: (id: number) =>
    http.patch<unknown, any>(`/settlements/${id}/reopen`),
  changeLogs: (id: number) =>
    http.get<unknown, any>('/change-logs', { params: { biz_type: 'SETTLEMENT', biz_id: id } }),
  confirm: (id: number) =>
    http.patch<unknown, any>(`/settlements/${id}/confirm`),
  remove: (id: number) =>
    http.delete(`/settlements/${id}`),
};
