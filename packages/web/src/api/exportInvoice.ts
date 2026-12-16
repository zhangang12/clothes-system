import type { InvoiceCheckResponse } from '@i9/types';
import { http } from './index';

// 出口发票/收汇子模块(结算Q12):订单→发票→逐笔收汇留痕;拼柜按款项金额占比分摊(Q3)
export const exportInvoiceApi = {
  check: (id: number) => http.get<unknown,{data:InvoiceCheckResponse}>(`/export-invoices/${id}/check`),
  removeCheckDoc: (id: number, docId: number) => http.delete(`/export-invoices/${id}/check/documents/${docId}`),
  archive: (id: number, kind: string, file: File, receiptId?: string) => {
    const data = new FormData(); data.append('kind',kind); if (receiptId) data.append('receipt_id',receiptId); data.append('file',file);
    return http.post(`/export-invoices/${id}/check/documents`,data,{timeout:600000});
  },
  costOrderSource: () => http.get<unknown, {data: {id: number | null}}>('/export-invoices/cost-order-source'),
  importFile: (file: File, order_company_id?: number) => { const data=new FormData(); data.append('file',file); return http.post<unknown,any>('/export-invoices/import',data,{timeout:115000, params:{ order_company_id }}); },
  orderOptions: (keyword:string, order_company_id?: number) => http.get<unknown,any>('/export-invoices/order-options',{params:{keyword, order_company_id}}),
  list: (params?: Record<string, unknown>) =>
    http.get<unknown, any>('/export-invoices', { params }),
  get: (id: number) =>
    http.get<unknown, any>(`/export-invoices/${id}`),
  create: (dto: Record<string, unknown>) =>
    http.post<unknown, any>('/export-invoices', dto),
  update: (id: number, dto: Record<string, unknown>) =>
    http.put<unknown, any>(`/export-invoices/${id}`, dto),
  // 需求5：修正「按客户应收」归属客户（仅 ADMIN/FINANCE；已收汇锁定的发票也允许修正，后端不触碰金额/收汇）
  updateCustomer: (id: number, dto: { customer_id: number; sync_customer_name?: boolean }) =>
    http.patch<unknown, any>(`/export-invoices/${id}/customer`, dto),
  addReceipt: (id: number, dto: Record<string, unknown>) =>
    http.post<unknown, any>(`/export-invoices/${id}/receipts`, dto),
  updateConversion: (id: number, receiptId: number, dto: Record<string, unknown>) =>
    http.patch<unknown, any>(`/export-invoices/${id}/receipts/${receiptId}/conversion`, dto),
  saveFee: (id: number, receiptId: number, kind: string, dto: Record<string, unknown>) =>
    http.put<unknown, any>(`/export-invoices/${id}/receipts/${receiptId}/fees/${kind}`, dto),
  removeReceipt: (id: number, receiptId: number) =>
    http.delete(`/export-invoices/${id}/receipts/${receiptId}`),
  remove: (id: number, version?: string) =>
    http.delete(`/export-invoices/${id}`, { params: { version } }),
  // #76 E 按客户应收：每家（同币种）已开票、已收汇、未收汇
  receivables: () =>
    http.get<unknown, any>('/export-invoices/receivables'),
};
