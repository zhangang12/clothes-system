import { invoiceCollection } from '@i9/types';
import { companySql } from '../../common/company-scope';
import { confirmedFeeSql } from '../invoice/receipt-fees';
import type { QueryRunnerLike } from '../order/order-settled';
import type { Settlement } from './settlement.entity';

export function conversionStatus(received: number, converted: number) {
  if (received <= 0) return '尚无收汇';
  if (converted <= 0) return '待登记结汇';
  return Math.round((received - converted) * 10000) <= 0 ? '已结汇' : '部分结汇';
}

export async function orderProgress(db: QueryRunnerLike, ids: number[], invoiceIds?: number[]) {
  const progress = new Map<number, {collection_status: string; conversion_status: string}>();
  if (!ids.length || invoiceIds?.length === 0) return progress;
  const rows = await db.query(`SELECT DISTINCT i.order_id,e.id,e.total_amount,${confirmedFeeSql} AS fees,
      COALESCE((SELECT SUM(r.amount) FROM invoice_receipt r WHERE r.invoice_id=e.id),0) AS received,
      COALESCE((SELECT SUM(r.conversion_amount) FROM invoice_receipt r WHERE r.invoice_id=e.id),0) AS converted
    FROM export_invoice_item i JOIN export_invoice e ON i.invoice_id=e.id AND e.deleted=0${companySql('e')}
    JOIN order_main o ON o.id=i.order_id AND o.deleted=0 AND o.company_id <=> e.company_id
    WHERE i.order_id IN (?)${invoiceIds ? ' AND e.id IN (?)' : ''}`, invoiceIds ? [ids,invoiceIds] : [ids]);
  for (const id of ids) {
    const invoices = (rows || []).filter(r => +r.order_id === +id);
    const paid = invoices.map(r => invoiceCollection(+r.total_amount,+r.received,+r.fees));
    const collection = !paid.length ? '待关联出口发票' : paid.every(i => i.settled) ? (paid.some(i => i.confirmed_fee > 0) ? '已结清' : '已收齐') :
      paid.some(i => i.receipt_total > 0) ? '部分收汇' : '待收汇';
    const states = invoices.map(r => conversionStatus(+r.received,+r.converted)).filter(s => s !== '尚无收汇');
    const converted = !states.length ? '尚无收汇' : states.every(s => s === '已结汇') ? '已结汇' : states.every(s => s === '待登记结汇') ? '待登记结汇' : '部分结汇';
    progress.set(+id, {collection_status: collection, conversion_status: converted});
  }
  return progress;
}

export function refundFigures(s: Settlement) {
  const estimated = s.refund_status === 'ESTIMATED' ? Number(s.tax_refund) : s.refund_estimate == null ? null : Number(s.refund_estimate);
  const actual = ['PARTIAL','RECEIVED'].includes(s.refund_status) ? Number(s.tax_refund) : 0;
  return {estimated_refund: estimated, actual_refund: actual,
    estimated_profit: Number(s.profit_ready) && estimated != null ? Number((Number(s.net_profit_ex_refund) + estimated).toFixed(4)) : null,
    final_profit: Number(s.needs_recalc) || !s.profit_reviewed_at ? null : s.final_profit};
}
