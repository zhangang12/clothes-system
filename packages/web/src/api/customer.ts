import { http } from './index';
import type { Customer, CreateCustomerDto } from '@i9/types';
import type { PageResult } from './factory';

export const customerApi = {
  list: (params?: { page?: number; size?: number; keyword?: string; type?: string; grade?: string; status?: number }) =>
    http.get<unknown, { data: PageResult<Customer> }>('/customers', { params }),
  select: (grade?: string) =>
    http.get<unknown, { data: Customer[] }>('/customers/select', { params: grade ? { grade } : {} }),
  // config.silent：只用来探测「这个客户我能不能用」时传，失败不冒全局红字（见 api/index.ts）
  get: (id: number, config?: Record<string, unknown>) =>
    http.get<unknown, { data: Customer }>(`/customers/${id}`, config as any),
  create: (dto: CreateCustomerDto) =>
    http.post<unknown, { data: Customer }>('/customers', dto),
  importBatch: (rows: any[]) =>
    http.post<unknown, { data: any }>('/customers/import', { rows }),
  update: (id: number, dto: Partial<CreateCustomerDto>) =>
    http.put<unknown, { data: Customer }>(`/customers/${id}`, dto),
  toggleStatus: (id: number) =>
    http.patch<unknown, { data: Customer }>(`/customers/${id}/status`),
  remove: (id: number) =>
    http.delete(`/customers/${id}`),
  // 机密授权（设计稿 01 §D.3：批量授权仅管理员）
  grantBatch: (customer_ids: number[], user_ids: number[], can_edit: boolean, expire_at?: string, remark?: string) =>
    http.post<unknown, { data: any }>('/customers/grants', { customer_ids, user_ids, can_edit, expire_at, remark }),
  getGrants: (id: number) =>
    http.get<unknown, { data: any[] }>(`/customers/${id}/grants`),
  revokeGrant: (id: number, userId: number) =>
    http.delete(`/customers/${id}/grants/${userId}`),
  listUsers: () =>
    http.get<unknown, { data: any[] }>('/auth/users'),
  // #76 客户单据抬头（船务可看，不受机密授权限制；只回抬头几个字段）
  docHeader: (id: number, config?: Record<string, unknown>) =>
    http.get<unknown, { data: any }>(`/customers/${id}/doc-header`, config as any),
  // #76 客人 PO 的列对应：第一次导入时人工指定，按客户记住（存表头文字）
  getPoMapping: (id: number) =>
    http.get<unknown, { data: { po_mapping: any } }>(`/customers/${id}/po-mapping`),
  savePoMapping: (id: number, mapping: { layout: 'long' | 'wide'; cols: Record<string, string>; sizeHeaders?: string[] }) =>
    http.put<unknown, { data: { po_mapping: any } }>(`/customers/${id}/po-mapping`, mapping),
};
