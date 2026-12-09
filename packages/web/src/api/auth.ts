import { http } from './index';

export const authApi = {
  // 本人改密（内部用户与供应商共用，后端按 token type 分流）
  changePassword: (dto: { old_password: string; new_password: string }) =>
    http.patch<unknown, any>('/auth/change-password', dto),

  // ── 账号管理（管理员+主管；主管服务端限指派非管理角色）：内部用户 ──
  // #213：keyword 同时匹配姓名 / 工号（身份证号）/ 用户名（后端实现，前端只传不拼查询串）
  adminListUsers: (params?: { keyword?: string }) =>
    http.get<unknown, any>('/auth/admin/users', { params: params?.keyword ? { keyword: params.keyword } : undefined }),
  createUser: (dto: { username: string; real_name: string; role: string; password: string; menuKeys?: string[] | null; employee_id_card?: string }) =>
    http.post<unknown, any>('/auth/admin/users', dto),
  // employee_id_card 只有 ADMIN 能写（后端非 ADMIN 传该字段直接 403）：前端仅在管理员编辑时按需带上，
  // 未修改时不传，避免把已有工号清空。
  updateUser: (id: number, dto: { real_name?: string; role?: string; status?: number; menuKeys?: string[] | null; employee_id_card?: string }) =>
    http.patch<unknown, any>(`/auth/admin/users/${id}`, dto),
  resetUserPassword: (id: number, new_password: string) =>
    http.patch<unknown, any>(`/auth/admin/users/${id}/password`, { new_password }),

  // ── 账号管理：供应商门户账号 ──
  adminListSuppliers: () => http.get<unknown, any>('/auth/admin/suppliers'),
  resetSupplierPassword: (id: number, new_password: string) =>
    http.patch<unknown, any>(`/auth/admin/suppliers/${id}/password`, { new_password }),
  updateSupplier: (id: number, status: number) =>
    http.patch<unknown, any>(`/auth/admin/suppliers/${id}`, { status }),
};
