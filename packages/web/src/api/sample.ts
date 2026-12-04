import { http } from './index';
import type { SampleGarment } from '@i9/types';

export interface QuoteSampleOption {
  id: number; quote_no: string; style_no: string; middleman_name: string; buyer_name: string; shared: boolean;
  sample_id: number | null; sample_no: string | null;
}
export interface QuoteSampleResult {
  quote_id: number; outcome: 'created' | 'existing' | 'failed'; sample_id?: number;
  sample_no?: string; quote_no?: string; style_no?: string; reason?: string;
}

export const sampleApi = {
  quoteOptions: (params: { page: number; size: number; keyword: string }) =>
    http.get<unknown, { data: QuoteSampleOption[]; total: number }>('/samples/from-quotes', { params }),
  importQuotes: (quoteIds: number[]) =>
    http.post<unknown, { data: QuoteSampleResult[] }>('/samples/from-quotes', { quoteIds }, { timeout: 120000 }),
  sourceQuote: (id: number) =>
    http.get<unknown, { data: { id: number; quote_no: string } | null }>(`/samples/${id}/source-quote`),
  list: (params?: Record<string, unknown>) =>
    http.get<unknown, { data: any }>('/samples', { params }),
  get: (id: number) =>
    http.get<unknown, { data: any }>(`/samples/${id}`),
  getVersionHistory: (id: number) =>
    http.get<unknown, { data: any[] }>(`/samples/${id}/versions`),
  create: (dto: Record<string, unknown>) =>
    http.post<unknown, { data: SampleGarment }>('/samples', dto),
  update: (id: number, dto: Record<string, unknown>) =>
    http.put<unknown, { data: SampleGarment }>(`/samples/${id}`, dto),
  // 推送版师 / 填材料寄出单号 → 打样中
  push: (id: number, dto: { patternmakerId?: number; patternmakerName?: string; materialShipNo?: string; materialShipDate?: string | null }) =>
    http.patch<unknown, { data: SampleGarment }>(`/samples/${id}/push`, dto),
  // 版师视图保存：实际耗用/拉链长度/寄回单号/件数/工时单价
  patternmakerSave: (id: number, dto: { materials?: any[]; returnNo?: string; pieceCount?: number; laborUnitPrice?: number; shipRounds?: any[]; feedbackAttachments?: string }) =>
    http.patch<unknown, { data: SampleGarment }>(`/samples/${id}/patternmaker`, dto),
  ship: (id: number, dto: { shipSampleDate?: string } = {}) =>
    http.patch<unknown, { data: SampleGarment }>(`/samples/${id}/ship`, dto),
  // 撤销「已寄出」退回打样中（#95 误点可救）
  undoShip: (id: number) =>
    http.patch<unknown, { data: SampleGarment }>(`/samples/${id}/undo-ship`),
  complete: (id: number) =>
    http.patch<unknown, { data: SampleGarment }>(`/samples/${id}/complete`),
  copy: (id: number) =>
    http.post<unknown, { data: SampleGarment }>(`/samples/${id}/copy`),
  remove: (id: number) =>
    http.delete(`/samples/${id}`),
  // 行级生成采购(样衣稿🟠按钮 B方案):该材料行→无合同费用对账单(打样材料)
  purchaseMaterial: (id: number, materialId: number) =>
    http.post<unknown, any>(`/samples/${id}/materials/${materialId}/purchase`),
  // 废弃(P2#25):不删改废弃,下游留快照;已成单不可废弃
  abandon: (id: number) =>
    http.patch<unknown, any>(`/samples/${id}/abandon`),
  // 历史样衣批量导入（CSV 行）
  importBatch: (rows: any[]) =>
    http.post<unknown, { data: { ok: number; fail: number; failures: Array<{ row: number; reason: string }> } }>('/samples/import', { rows }),
  // 制版师下拉（role=PATTERNMAKER 的内部用户）
  listPatternmakers: () =>
    http.get<unknown, { data: any[] }>('/auth/users', { params: { role: 'PATTERNMAKER' } }),
};
