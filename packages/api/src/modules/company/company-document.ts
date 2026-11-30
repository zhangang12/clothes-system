import { UserRole, isAdminRole, resolveMenuKeys } from '@i9/types';
import { BadRequestException } from '@nestjs/common';

const factory = '(SELECT f.name FROM factory f WHERE f.id=d.factory_id)';
const edit = [UserRole.BUSINESS];
const finance = [UserRole.BUSINESS, UserRole.FINANCE];

interface DocumentType {
  label: string; menu: string; no: string; party: string; amount: string; status: string;
  roles: UserRole[]; files?: Record<string, string>;
}

export const documentTypes = {
  sample_garment: { label: '样衣', menu: 'samples', no: 'd.sample_no', party: 'd.style_no', amount: 'NULL', status: 'd.status', roles: edit },
  quotation: { label: '客户报价', menu: 'quotes', no: 'd.quote_no', party: 'd.style_no', amount: 'd.rmb_total', status: 'd.status', roles: edit, files: { attachments: '报价附件' } },
  order_main: { label: '订单', menu: 'orders', no: 'd.order_no', party: 'd.style_no', amount: 'd.total_amount', status: 'd.status', roles: edit, files: { att_po: '客户 PO' } },
  contract: { label: '合同', menu: 'contracts', no: 'd.contract_no', party: factory, amount: 'd.total_amount', status: 'd.portal_status', roles: edit, files: { stamp_paper_url: '签章原件' } },
  reconciliation: { label: '对账单', menu: 'reconciliations', no: 'd.reconcile_no', party: `COALESCE(${factory},d.patternmaker_name)`, amount: 'd.total_amount', status: 'd.status', roles: finance, files: { invoice_url: '对账发票' } },
  prepayment: { label: '预付款', menu: 'payments', no: "CONCAT('预付款 #',d.id)", party: factory, amount: 'd.amount', status: "'已登记'", roles: finance, files: { slip_url: '付款水单', invoice_url: '发票', statement_url: '对账附件' } },
  payment_request: { label: '付款申请', menu: 'payments', no: 'd.pr_no', party: factory, amount: 'd.amount', status: 'd.approval_status', roles: finance, files: { slip_url: '付款水单', invoice_url: '发票' } },
  settlement: { label: '结算清单', menu: 'settlements', no: 'd.settlement_no', party: 'd.style_no', amount: 'd.settle_amount', status: 'd.status', roles: finance },
  export_invoice: { label: '出口发票', menu: 'export-invoices', no: 'd.invoice_no', party: 'NULL', amount: 'd.total_amount', status: 'NULL', roles: finance },
  customs_doc: { label: '清关单据', menu: 'ai-tools', no: 'd.title', party: 'd.po_nos', amount: 'NULL', status: 'NULL', roles: edit, files: { packing_url: '箱单', invoice_url: '发票', loading_url: '装柜计划' } },
} satisfies Record<string, DocumentType>;

export type DocumentKind = keyof typeof documentTypes;
export const kinds = Object.keys(documentTypes) as DocumentKind[];
export interface InternalUser { id: number; role: UserRole; menu_keys?: string[] | null }
export interface DocRef { kind: DocumentKind; id: number }
export const typeOf = (kind: DocumentKind): DocumentType => documentTypes[kind];

export function parseKind(kind: string): DocumentKind {
  if (!Object.prototype.hasOwnProperty.call(documentTypes, kind)) throw new BadRequestException('单据类型无效');
  return kind as DocumentKind;
}

export function canRead(kind: DocumentKind, actor: InternalUser) {
  return resolveMenuKeys(actor.role, actor.menu_keys).includes(typeOf(kind).menu);
}

export function canAssign(kind: DocumentKind, actor: InternalUser) {
  return canRead(kind, actor) && (isAdminRole(actor.role) || typeOf(kind).roles.includes(actor.role));
}

export const keyOf = (doc: DocRef) => doc.kind + ':' + doc.id;

export const auditType = (kind: DocumentKind) => kind === 'order_main' ? 'ORDER' : kind === 'quotation' ? 'QUOTE' : kind.toUpperCase();
