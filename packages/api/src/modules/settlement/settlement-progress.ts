import { invoiceCollection } from '@i9/types';
import { companySql } from '../../common/company-scope';
import {offsetSql} from '../invoice/domestic-offset';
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
  const rows = await db.query(`SELECT DISTINCT i.order_id,e.id,e.total_amount,${confirmedFeeSql} AS fees,${offsetSql} AS domestic_offset,
      COALESCE((SELECT SUM(r.amount) FROM invoice_receipt r WHERE r.invoice_id=e.id),0) AS received,
      COALESCE((SELECT SUM(r.conversion_amount) FROM invoice_receipt r WHERE r.invoice_id=e.id),0) AS converted
    FROM export_invoice_item i JOIN export_invoice e ON i.invoice_id=e.id AND e.deleted=0${companySql('e')}
    JOIN order_main o ON o.id=i.order_id AND o.deleted=0 AND (o.company_id <=> e.company_id
      OR EXISTS(SELECT 1 FROM settlement s WHERE s.order_id=o.id AND s.company_id=e.company_id
        AND s.deleted=0 AND s.settlement_scope='CROSS_COMPANY' AND s.cost_company_id=o.company_id))
    WHERE i.order_id IN (?)${invoiceIds ? ' AND e.id IN (?)' : ''}`, invoiceIds ? [ids,invoiceIds] : [ids]);
  // 核定外汇时仅校验指定出口票。列表和详情同时核对国内购方付款，不把人民币当结汇。
  const localRows:any[] = invoiceIds ? [] : await db.query(`SELECT l.order_id,b.id,b.amount,
      EXISTS(SELECT 1 FROM order_size_matrix mx
        JOIN JSON_TABLE(mx.matrix_data,'$.pos[*]' COLUMNS(route VARCHAR(20) PATH '$.payment_route')) p
        WHERE mx.order_id=l.order_id AND p.route='DIRECT') AS direct,
      COALESCE((SELECT SUM(r.amount) FROM domestic_receipt r
         WHERE r.company_id=b.company_id AND r.invoice_id=b.id AND r.voided_at IS NULL),0) received
    FROM domestic_invoice_order l JOIN domestic_invoice b ON b.id=l.invoice_id${companySql('b')}
    JOIN order_main o ON o.id=l.order_id AND o.company_id=b.company_id AND o.deleted=0
    WHERE l.order_id IN (?)`,[ids]) ?? [];
  for (const id of ids) {
    const domestic=localRows.filter(r=>+r.order_id===+id);
    const invoices = (rows || []).filter(r => +r.order_id === +id);
    const paid = invoices.map(r => invoiceCollection(+r.total_amount,+r.received,+r.fees,+r.domestic_offset||0));
    const collection = !paid.length ? '待关联出口发票' : paid.every(i => i.settled) ? (paid.some(i => i.confirmed_fee > 0 || i.domestic_offset) ? '已结清' : '已收齐') :
      paid.some(i => i.receipt_total > 0 || i.domestic_offset) ? '部分收汇' : '待收汇';
    const states = invoices.map(r => conversionStatus(+r.received,+r.converted)).filter(s => s !== '尚无收汇');
    const converted = !states.length ? '尚无收汇' : states.every(s => s === '已结汇') ? '已结汇' : states.every(s => s === '待登记结汇') ? '待登记结汇' : '部分结汇';
    if(domestic.length) {
      const complete=domestic.every(r=>+r.received===+r.amount) && paid.every(i=>i.settled);
      const any=domestic.some(r=>+r.received>0) || paid.some(i=>i.receipt_total>0 || i.domestic_offset);
      progress.set(+id, {
        collection_status:complete?'已结清':any?'部分收款':'待收款',
        conversion_status:states.length || domestic.some(r=>Number(r.direct)) ? converted : '无需结汇',
      });
    } else progress.set(+id, {collection_status: collection, conversion_status: converted});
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
