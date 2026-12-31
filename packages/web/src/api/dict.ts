import { http } from './index';

export interface DictItem { id: number; type: string; label: string; value?: string | null; sort: number }

type DictListRes = { data: DictItem[] };

// 按字典类型合并在途请求并缓存结果，避免表格内多行 DictSelect 同时重复请求同一字典
const listCache = new Map<string, Promise<DictListRes>>();

export function clearDictCache(type?: string): void {
  if (type) listCache.delete(type);
  else listCache.clear();
}

export const dictApi = {
  list: (type: string): Promise<DictListRes> => {
    const key = String(type ?? '');
    const cached = listCache.get(key);
    if (cached) return cached;
    const req = http.get<unknown, DictListRes>('/dicts', { params: { type: key } }).catch((err) => {
      listCache.delete(key);
      throw err;
    });
    listCache.set(key, req);
    return req;
  },
  // 下拉自填的新值自动累积进字典（重复由后端忽略）
  create: async (type: string, label: string, value?: string) => {
    const res = await http.post<unknown, { data: DictItem }>('/dicts', { type, label, value });
    clearDictCache(type);
    return res;
  },
  remove: async (id: number) => {
    const res = await http.delete(`/dicts/${id}`);
    clearDictCache();
    return res;
  },
};
