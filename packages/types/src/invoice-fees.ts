export const INVOICE_FEE_KINDS = ['BANK_FEE', 'DISCOUNT_INTEREST'] as const;
export type InvoiceFeeKind = typeof INVOICE_FEE_KINDS[number];
export const INVOICE_FEE_LABEL: Record<InvoiceFeeKind, string> = {
  BANK_FEE: '银行手续费', DISCOUNT_INTEREST: '贴现息',
};
export type InvoiceFeePayer = 'UNKNOWN' | 'COMPANY' | 'CUSTOMER';
export type InvoiceFeeStatus = 'PENDING' | 'CONFIRMED' | 'VOID';
export interface ReceiptFeeRecord {
  receipt_id: number | string;
  fee_type: InvoiceFeeKind;
  amount: number | string;
  payer: InvoiceFeePayer;
  status: InvoiceFeeStatus;
  proof_ref: string | null;
  revision: number;
  operator_name?: string;
  reviewed_at?: string | Date | null;
}

export function confirmedCompanyFee(fee: Pick<ReceiptFeeRecord, 'status' | 'payer' | 'amount'>): number {
  return fee.status === 'CONFIRMED' && fee.payer === 'COMPANY' ? Number(fee.amount) : 0;
}

export function invoiceCollection(total: number, received: number, fees: number, domestic = 0) {
  const remaining = Math.max(0, Number((total - received - fees - domestic).toFixed(4)));
  const settled = remaining <= 0.01;
  const status = domestic > 0 ? (settled ? '内销已结清' : '内销部分抵减') : settled ? (fees > 0 ? '已结清' : '已收齐') : (received > 0 ? '部分收汇' : '待收汇');
  return { ...(domestic>0?{domestic_offset:domestic}:{}), confirmed_fee: fees, receipt_total: received, receipt_balance: remaining, collection_status: status, settled };
}
