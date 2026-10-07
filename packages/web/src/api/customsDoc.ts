import { http } from './index';

// #76 D 清关单据存档（箱单 / 发票 / 装柜计划三份文件 + 参数快照），跟「AI 工具集」菜单同一道授权
export const customsDocApi = {
  list: (params?: { page?: number; size?: number; order_id?: number; keyword?: string }) =>
    http.get<unknown, any>('/customs-docs', { params }),
  get: (id: number) => http.get<unknown, any>(`/customs-docs/${id}`),
  create: (dto: Record<string, unknown>) => http.post<unknown, any>('/customs-docs', dto),
  remove: (id: number) => http.delete(`/customs-docs/${id}`),
};
