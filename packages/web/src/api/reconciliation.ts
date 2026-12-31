import { http } from './index';

export interface ApprovalItem {
  id: number | string;
  reconcile_no: string;
  style_no: string | null;
  reviewed_at: string | null;
  updated_at?: string | null;
}

export const OPEN_APPROVAL_DETAIL = 'i9:open-approval-detail';
export const APPROVAL_CHANGED = 'i9:reconciliation-approval-changed';

function notifyApprovalChanged<T>(response: T): T {
  window.dispatchEvent(new Event(APPROVAL_CHANGED));
  return response;
}

export const reconciliationApi = {
  reviewInbox: () =>
    http.get<unknown, { data: ApprovalItem[] }>('/reconciliations/review-inbox', { silent: true, silentProgress: true } as any),
  approvalInbox: () =>
    http.get<unknown, { data: ApprovalItem[] }>('/reconciliations/approval-inbox', { silent: true, silentProgress: true } as any),
  list: (params?: Record<string, unknown>) =>
    http.get<unknown, any>('/reconciliations', { params }),
  // #171 业务下拉选项（建过对账单的业务员）。附加信息：拉不到不弹红字，下拉空着
  owners: () =>
    http.get<unknown, { data: Array<{ id: number; name: string }> }>('/reconciliations/owners', { silent: true } as any),
  get: (id: number) =>
    http.get<unknown, any>(`/reconciliations/${id}`),
  create: (dto: Record<string, unknown>) =>
    http.post<unknown, any>('/reconciliations', dto),
  // 样衣打样工时对账：勾选多款样衣（同一版师）合并生成工时对账单
  generateLabor: (sampleIds: number[]) =>
    http.post<unknown, any>('/reconciliations/labor', { sampleIds }),
  // 改草稿：只放开发票/税率/说明（结构性的批次费用行请删掉重建）
  updateDraft: (id: number, dto: Record<string, unknown>) =>
    http.patch(`/reconciliations/${id}`, dto),
  submit: (id: number) =>
    http.patch<unknown, any>(`/reconciliations/${id}/submit`).then(notifyApprovalChanged),
  confirm: (id: number, overReason?: string) =>
    http.patch<unknown, any>(`/reconciliations/${id}/confirm`, overReason ? { over_reason: overReason } : {}).then(notifyApprovalChanged),
  // #178：toBusiness=true 是主管「退回业务」（回到待业务复核，批次不释放）
  reject: (id: number, remark?: string, toBusiness = false) =>
    http.patch<unknown, any>(`/reconciliations/${id}/reject`, toBusiness ? { remark, to_business: true } : { remark }).then(notifyApprovalChanged),
  // #178 业务复核：deductions 不传 = 只复核不动扣款；传了就整组替换扣款行；#234 可附复核备注
  review: (id: number, deductions?: Array<Record<string, unknown>>, businessRemark?: string) => {
    const body: Record<string, unknown> = {};
    if (deductions) body.deductions = deductions;
    if (businessRemark !== undefined) body.business_remark = businessRemark;
    return http.patch<unknown, any>(`/reconciliations/${id}/review`, body).then(notifyApprovalChanged);
  },
  returnContract: (id:number, reason:string, cancel_requests:boolean) => http.patch<unknown,any>(`/reconciliations/${id}/return-contract`,{reason,cancel_requests}).then(notifyApprovalChanged),
  remove: (id: number) =>
    http.delete(`/reconciliations/${id}`),
};
