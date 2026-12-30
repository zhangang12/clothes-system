import { http } from './index';
import type { Contract } from '@i9/types';

export const contractApi = {
  list: (params?: Record<string, unknown>) =>
    http.get<unknown, { data: any }>('/contracts', { params }),
  get: (id: number) =>
    http.get<unknown, { data: any }>(`/contracts/${id}`),
  getLogs: (id: number) =>
    http.get<unknown, { data: any[] }>(`/contracts/${id}/logs`),
  create: (dto: Record<string, unknown>) =>
    http.post<unknown, { data: Contract }>('/contracts', dto),
  // 历史同款价提示(P3#41)
  priceHint: (styleNo: string, itemName?: string) =>
    http.get<unknown, { data: any[] }>('/contracts/price-hint', { params: { style_no: styleNo, ...(itemName ? { item_name: itemName } : {}) } }),
  // 按款号列出合同（对账/付款「搜款号→选合同」，带出工厂）
  byStyle: (styleNo: string) =>
    http.get<unknown, { data: any[] }>('/contracts/by-style', { params: { style_no: styleNo } }),
  // #135 一次搜多个号（订单号/客户PO/款号/合同号，空格或逗号隔开），可限定工厂
  search: (q: string, factoryId?: number) =>
    http.get<unknown, { data: any[] }>('/contracts/search', { params: { q, ...(factoryId ? { factory_id: factoryId } : {}) } }),
  // 按订单材料供应商拆单批量生成材料合同（设计稿 合同 A1 主流程入口）
  // #128 分批下：materialIds 传了就只为这些行生成；不传 = 为尚未下过合同的材料行生成（已下过的后端跳过并在 skipped 报回）
  generateFromOrder: (orderId: number, materialIds?: number[]) =>
    http.post<unknown, { data: { created: number; contracts: any[]; unmatched: string[]; skipped: Array<{ id: number; item_name: string; reason: string }> } }>(
      `/contracts/generate-from-order/${orderId}`, materialIds?.length ? { material_ids: materialIds } : {}),
  update: (id: number, dto: Record<string, unknown>) =>
    http.patch<unknown, { data: Contract }>(`/contracts/${id}`, dto),
  push: (id: number) =>
    http.patch<unknown, { data: Contract }>(`/contracts/${id}/push`),
  // PC 端补传纸质盖章件（留痕并闭环单票核对里的合同签章待办）
  paperStamp: (id: number, dto: { stamp_paper_url: string; remark?: string }) =>
    http.patch<unknown, { data: Contract }>(`/contracts/${id}/paper-stamp`, dto),
  recall: (id: number) =>
    http.patch<unknown, { data: Contract }>(`/contracts/${id}/recall`),
  approve: (id: number) =>
    http.patch<unknown, { data: Contract }>(`/contracts/${id}/approve`),
  // 发货批次业务审批（通过后供应商门户方可勾选该批次对账，设计稿 门户 B2）
  approveShipment: (id: number, sid: number, approve: boolean) =>
    http.patch<unknown, { data: any }>(`/contracts/${id}/shipments/${sid}/approval`, { approve }),
  // 已签合同明细与单价变更（业务提交 → 主管审批生效）
  listRevisions: (id: number) =>
    http.get<unknown, { data: any[] }>(`/contracts/${id}/revisions`),
  submitRevision: (id: number, dto: { reason: string; sync_unreconciled_shipments: boolean; materials: any[] }) =>
    http.post<unknown, { data: any }>(`/contracts/${id}/revisions`, dto),
  approveRevision: (id: number, rid: number, remark?: string) =>
    http.patch<unknown, { data: any }>(`/contracts/${id}/revisions/${rid}/approve`, remark ? { remark } : {}),
  rejectRevision: (id: number, rid: number, remark: string) =>
    http.patch<unknown, { data: any }>(`/contracts/${id}/revisions/${rid}/reject`, { remark }),
  cancelRevision: (id: number, rid: number) =>
    http.patch<unknown, { data: any }>(`/contracts/${id}/revisions/${rid}/cancel`),
  remove: (id: number) =>
    http.delete(`/contracts/${id}`),
};
