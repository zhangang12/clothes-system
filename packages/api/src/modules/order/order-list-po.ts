import { resolveMenuKeys, UserRole } from '@i9/types';
import { DataSource, Raw } from 'typeorm';
import { companySql, currentCompanyId } from '../../common/company-scope';
import { datexOrderPair } from '../settlement/settlement-access';
import type { OrderMain } from './order-main.entity';
import { buildPoDetails, InvoicePoRow, poTotals } from './order-po-details';

export interface OrderListActor {
  id: number;
  role?: string;
  menu_keys?: string[] | null;
}

// 用 EXISTS 保留整单分页和总数，命中同单的多个 PO 也只返回一张订单。
export function matrixPoSearch(keyword: string) {
  return Raw(alias => `EXISTS (
    SELECT 1 FROM order_size_matrix mx
    JOIN JSON_TABLE(IF(JSON_LENGTH(mx.matrix_data,'$.pos')>0,
      JSON_EXTRACT(mx.matrix_data,'$.pos'),JSON_EXTRACT(mx.matrix_data,'$.rows')), '$[*]' COLUMNS(
      po_no VARCHAR(255) PATH '$.po_no', bds_no VARCHAR(100) PATH '$.bds_order_no', legacy_po VARCHAR(255) PATH '$.po'
    )) AS batch
    WHERE mx.order_id=${alias} AND (batch.po_no LIKE :poKeyword OR batch.bds_no LIKE :poKeyword OR batch.legacy_po LIKE :poKeyword)
  )`, { poKeyword: `%${keyword}%` });
}

interface MatrixRow {
  order_id: number;
  matrix_data: unknown;
  foreign_invoice: number;
}

export async function addOrderPoDetails(db: DataSource, orders: OrderMain[], actor?: OrderListActor) {
  if (!orders.length) return [];
  const company = currentCompanyId();
  const canRead = company && actor?.role && resolveMenuKeys(actor.role, actor.menu_keys).includes('export-invoices');
  // 先判断订单是否被其他公司引用，不载入其他公司的票号、金额或明细。
  const hasForeign = `EXISTS(SELECT 1 FROM export_invoice_item i JOIN export_invoice e ON e.id=i.invoice_id
                        WHERE i.order_id=o.id AND e.deleted=0 AND NOT (e.company_id <=> o.company_id))`;
  const rows: MatrixRow[] = await db.query(
    `SELECT o.id AS order_id,mx.matrix_data,${canRead ? hasForeign : '0'} AS foreign_invoice
       FROM order_main o LEFT JOIN order_size_matrix mx ON mx.order_id=o.id
      WHERE o.deleted=0${companySql('o')} AND o.id IN (?)`,
    [orders.map(order => order.id)]);
  const matrices = new Map(rows.map(row => [Number(row.order_id), row]));
  const invoices = new Map<number, InvoicePoRow[]>();

  if (canRead) {
    const pair = rows.some(row => Number(row.foreign_invoice))
      ? await datexOrderPair(db, { ...actor, role: actor.role as UserRole }) : null;
    // 唯一允许的方向是滔远订单引用达泰开票件数。未授权时不读取跨主体行。
    const exportId = pair?.costId === company ? pair.exportId : null;
    const ids = rows.filter(row => !Number(row.foreign_invoice) || exportId).map(row => row.order_id);
    if (ids.length) {
      const lines: (InvoicePoRow & { order_id: number })[] = await db.query(
        `SELECT i.order_id,i.style_no,i.po_no,i.bds_order_no,i.quantity
           FROM export_invoice_item i JOIN export_invoice e ON e.id=i.invoice_id
           JOIN order_main o ON o.id=i.order_id
          WHERE o.deleted=0${companySql('o')} AND i.order_id IN (?)
            AND e.deleted=0 AND e.company_id IN (?)
          ORDER BY i.order_id,i.id`, [ids, exportId ? [company, exportId] : [company]]);
      for (const row of lines) {
        const id = Number(row.order_id);
        const list = invoices.get(id) ?? [];
        list.push(row);
        invoices.set(id, list);
      }
    }
  }

  return orders.map(order => {
    const id = Number(order.id);
    const matrix = matrices.get(id);
    const visible = canRead && matrix ? invoices.get(id) ?? (Number(matrix.foreign_invoice) ? null : []) : null;
    const po_details = buildPoDetails(order, matrix?.matrix_data, visible);
    return Object.assign(order, { po_details, po_totals: poTotals(po_details, order) });
  });
}
