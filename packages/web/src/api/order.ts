import { http } from './index';

export const orderApi = {
  previewPo: (file:File) => {
    const data=new FormData();
    data.append('file',file);
    return http.post<unknown,{data:any}>('/orders/po-preview',data,{timeout:105000});
  },
  revise: (id:number, body:Record<string,unknown>)=>http.post<unknown,{data:any}>(`/orders/${id}/revisions`,body),
  history: (id:number)=>http.get<unknown,{data:any[]}>(`/orders/${id}/revisions`),
  review: (id:number,rid:number,action:'approve'|'cancel')=>http.patch(`/orders/${id}/revisions/${rid}/${action}`),
  list: (params?: Record<string, unknown>) =>
    http.get<unknown, { data: any }>('/orders', { params }),
  get: (id: number) =>
    http.get<unknown, { data: any }>(`/orders/${id}`),
  create: (dto: Record<string, unknown>) =>
    http.post<unknown, { data: any }>('/orders', dto),
  update: (id: number, dto: Record<string, unknown>) =>
    http.put<unknown, { data: any }>(`/orders/${id}`, dto),
  // 非草稿未结清订单保存材料明细（放开已订行编辑，支持合同影响预览与未签合同同步）
  updateMaterials: (
    id: number,
    materials: Array<Record<string, unknown>>,
    expectEmpty = false,
    extra?: { preview?: boolean; token?: string; sync?: number[] },
  ) =>
    http.put<unknown, { data: any }>(`/orders/${id}/materials`, {
      materials,
      ...(expectEmpty && { expect_empty_materials: true }),
      ...(extra?.preview ? { preview: true } : {}),
      ...(extra?.token ? { token: extra.token } : {}),
      ...(extra?.sync ? { sync: extra.sync } : {}),
    }),
  // #176：已生成合同/生产中的订单单独改客户 PO（其余抬头仍锁）
  updateCustomerPo: (id: number, customerPo: string) =>
    http.patch<unknown, { data: { customer_po: string } }>(`/orders/${id}/customer-po`, { customer_po: customerPo }),
  // #177：已生成合同/生产中的订单调整 PO 分配（每个款·色·码合计不变，后端校验）
  updatePoAllocation: (id: number, matrixData: Record<string, unknown>) =>
    http.patch<unknown, { data: { matrix_data: any } }>(`/orders/${id}/po-allocation`, { matrix_data: matrixData }),
  importFromQuote: (id: number, quoteId: number) =>
    http.patch<unknown, { data: any }>(`/orders/${id}/import-quote/${quoteId}`),
  advance: (id: number) =>
    http.patch<unknown, { data: any }>(`/orders/${id}/advance`),
  approve: (id: number) =>
    http.patch<unknown, { data: any }>(`/orders/${id}/approve`),
  // 撤回下单（已下单→草稿，可再编辑；已生成合同起不可撤回）
  revert: (id: number) =>
    http.patch<unknown, { data: any }>(`/orders/${id}/revert`),
  addShipment: (id: number, dto: Record<string, unknown>) =>
    http.post<unknown, { data: any }>(`/orders/${id}/shipments`, dto),
  updateMatrix: (id: number, matrix_data: Record<string, unknown>) =>
    http.patch<unknown, { data: any }>(`/orders/${id}/matrix`, { matrix_data }),
  remove: (id: number) =>
    http.delete(`/orders/${id}`),
  // 在产订单迁移导入(P3#43)
  importBatch: (rows: any[]) =>
    http.post<unknown, any>('/orders/import', { rows }),
  // 复制订单(P3#34):主表+用料+矩阵为新草稿
  copy: (id: number) =>
    http.post<unknown, any>(`/orders/${id}/copy`),
};
