import { http } from './index';
import type { Quotation } from '@i9/types';

export const quoteApi = {
  list: (params?: Record<string, unknown>) =>
    http.get<unknown, { data: any }>('/quotes', { params }),
  get: (id: number, config?: Record<string, unknown>) =>
    http.get<unknown, { data: any }>(`/quotes/${id}`, config as any),
  voidCopy: (id:number,restore:boolean,reason:string)=>http.patch(`/quotes/${id}/copy-status/${restore?'restore':'void'}`,{reason}),
  sourceOrders:(id:number)=>http.get<unknown,any>(`/quotes/${id}/source-orders`),
  personalList:(id:number,hide:boolean)=>http.patch(`/quotes/${id}/personal-list/${hide?'hide':'show'}`),
  create: (dto: Record<string, unknown>) =>
    http.post<unknown, { data: Quotation }>('/quotes', dto),
  update: (id: number, dto: Record<string, unknown>) =>
    http.put<unknown, { data: Quotation }>(`/quotes/${id}`, dto),
  importFromSample: (id: number, sampleId: number) =>
    http.patch<unknown, { data: Quotation }>(`/quotes/${id}/import-sample/${sampleId}`),
  submit: (id: number) =>
    http.patch<unknown, { data: Quotation }>(`/quotes/${id}/submit`),
  approve: (id: number) =>
    http.patch<unknown, { data: Quotation }>(`/quotes/${id}/approve`),
  adjust: (id: number) =>
    http.patch<unknown, { data: Quotation }>(`/quotes/${id}/adjust`),
  // 撤回调整（已报价/已成单→客户调整；已成单须关联订单全草稿，草稿单随报价一并软删）
  revert: (id: number) =>
    http.patch<unknown, { data: Quotation }>(`/quotes/${id}/revert`),
  // 报价历史迁移导入(P3#43)
  importBatch: (rows: any[]) =>
    http.post<unknown, any>('/quotes/import', { rows }),
  toContract: (id: number) =>
    http.patch<unknown, { data: Quotation }>(`/quotes/${id}/to-contract`),
  copy: (id: number, withItems = true) =>
    http.post<unknown, { data: Quotation }>(`/quotes/${id}/copy`, { with_items: withItems }),
  /** #219：历史共享报价直接归属当前公司（原单保留；被其他公司订单引用时后端拒绝） */
  claimCompany: (id: number) =>
    http.post<unknown, { data: { id: number; quote_no: string; company_id: number; company_name: string } }>(`/quotes/${id}/claim-company`),
  remove: (id: number) =>
    http.delete(`/quotes/${id}`),
};
