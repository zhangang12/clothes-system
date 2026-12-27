import { http } from './index';

export const portalContractApi = {
  list: (params?: Record<string, unknown>) =>
    http.get<unknown, { data: any }>('/portal/contracts', { params }),
  get: (id: number) =>
    http.get<unknown, { data: any }>(`/portal/contracts/${id}`),
  stamp: (id: number, agreed = true, paper_url?: string) =>
    http.patch<unknown, { data: any }>(`/portal/contracts/${id}/stamp`, { agreed, ...(paper_url ? { paper_url } : {}) }),
  confirmShip: (id: number, dto: { qty?: number; remark?: string; force?: boolean; express_company?: string; express_no?: string; attach_url?: string } = {}) =>
    http.patch<unknown, { data: any }>(`/portal/contracts/${id}/ship`, dto),
  // 我要对账：勾选已审批发货批次生成对账单并推业务复核（设计稿 05 §C）
  createReconcile: (id: number, shipment_ids: number[]) =>
    http.patch<unknown, { data: any }>(`/portal/contracts/${id}/reconcile`, { shipment_ids }),
  uploadInvoice: (id: number, dto: { reconcile_id?: number; invoices?: import('@i9/types').PurchaseInvoicePart[]; invoice_no?: string; invoice_amount?: number; invoice_url?: string; remark?: string }) =>
    http.patch(`/portal/contracts/${id}/invoice`, dto),
  supplementInvoice: (contractId: number, recId: number, invoice_no: string, invoice_url: string) =>
    http.patch('/portal/contracts/' + contractId + '/reconciliations/' + recId + '/invoice-original', { invoice_no, invoice_url }),
  // 跨合同合并发货(P3#29):同供应商勾多张合同,一套物流,明细分摊各合同
  mergeShip: (dto: {
    express_company: string; express_no: string; attach_url?: string; ship_address?: string; remark?: string;
    entries: Array<{ contract_id: number; qty?: number }>;
  }) => http.post<unknown, { data: any }>('/portal/contracts/merge-ship', dto),
  // #135 + #232/#233 合并开票：支持勾选同一合同或多张合同的待开票对账单，一张发票合成一张付款申请
  invoiceable: () =>
    http.get<unknown, { data: any[] }>('/portal/contracts/invoiceable'),
  mergeInvoice: (dto: { reconcile_ids?: number[]; contract_ids?: number[]; invoice_no: string; invoice_amount: number; invoice_url?: string; remark?: string }) =>
    http.post<unknown, { data: any }>('/portal/contracts/merge-invoice', dto),
  // 发货完成（门户C3）：宣布后开票即闭环「已完成」
  shipDone: (id: number) =>
    http.patch<unknown, { data: any }>(`/portal/contracts/${id}/ship-done`),
  // 撤回发货批次（门户B3）：未被对账占用前可撤
  withdrawShipment: (id: number, sid: number) =>
    http.delete(`/portal/contracts/${id}/shipments/${sid}`),
};

export interface PortalProfile {
  account: string;
  factory_id: number;
  factory_name: string;
  seal_url: string | null;
}

/** #236 供应商工厂资料与电子章管理 */
export const portalProfileApi = {
  get: () => http.get<unknown, { data: PortalProfile }>('/portal/profile'),
  updateSeal: (seal_url: string | null) =>
    http.patch<unknown, { data: { factory_id: number; factory_name: string; seal_url: string | null } }>('/portal/profile/seal', { seal_url }),
};
