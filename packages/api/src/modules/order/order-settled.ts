import { invoiceCollection } from '@i9/types';
import { confirmedFeeSql } from '../invoice/receipt-fees';
import { companySql } from '../../common/company-scope';

/**
 * #76 订单「已结清」（qiao 第 7 步：「收款齐全，核算成本后此订单完结」；方案 F，老板 10-07 开工）。
 *
 * 口径：挂在这张订单上的出口发票（未删）**张张收齐**（累计收汇加已确认的本公司扣费 ≥ 发票金额 −0.01），且这张订单的结算单（未删）
 * **全部已确认**；两样都至少要有一张。满足就打上 settled_at（已打过的保留原时间），不满足就清掉——
 * 删一笔收汇、红冲重开结算单、新建一张草稿结算单，都会让它回到「未结清」。
 * 不动 order_main.status：「已完成」仍是工厂对账确认后打上的那个意思。
 *
 * 用原生 SQL、只依赖 query()：发票、结算两个模块在各自事务里调，传 EntityManager；事务外传 DataSource。
 */
export interface QueryRunnerLike { query(sql: string, params?: any[]): Promise<any> }

export interface SettledState { orderId: number; settled: boolean }

export async function recomputeOrderSettled(db: QueryRunnerLike, orderIds: Array<number | string | null | undefined>): Promise<SettledState[]> {
  const ids = [...new Set(orderIds.map((x) => Number(x)).filter((x) => Number.isInteger(x) && x > 0))];
  if (!ids.length) return [];
  const ph = ids.map(() => '?').join(',');
  const invRows: any[] = (await db.query(
    `SELECT i.order_id, e.id AS invoice_id, e.total_amount,
            COALESCE((SELECT SUM(r.amount) FROM invoice_receipt r WHERE r.invoice_id = e.id), 0) AS received,
            ${confirmedFeeSql} AS confirmed_fee
       FROM export_invoice_item i
       JOIN export_invoice e ON e.id = i.invoice_id AND e.deleted = 0${companySql('e')}
      WHERE i.order_id IN (${ph})`, ids)) ?? [];
  const stRows: any[] = (await db.query(
    `SELECT order_id, COUNT(*) AS n, SUM(status = 'CONFIRMED') AS confirmed
       FROM settlement WHERE deleted = 0${companySql()} AND order_id IN (${ph}) GROUP BY order_id`, ids)) ?? [];

  const out: SettledState[] = ids.map((id) => {
    const invs = invRows.filter((r) => Number(r.order_id) === id);
    const invoiceOk = invs.length > 0 && invs.every((r) => invoiceCollection(Number(r.total_amount), Number(r.received), Number(r.confirmed_fee ?? 0)).settled);
    const st = stRows.find((r) => Number(r.order_id) === id);
    const settleOk = !!st && Number(st.n) > 0 && Number(st.confirmed) === Number(st.n);
    return { orderId: id, settled: invoiceOk && settleOk };
  });
  const on = out.filter((s) => s.settled).map((s) => s.orderId);
  const off = out.filter((s) => !s.settled).map((s) => s.orderId);
  if (on.length) {
    await db.query(`UPDATE order_main SET settled_at = NOW() WHERE settled_at IS NULL${companySql()} AND id IN (${on.map(() => '?').join(',')})`, on);
  }
  if (off.length) {
    await db.query(`UPDATE order_main SET settled_at = NULL WHERE settled_at IS NOT NULL${companySql()} AND id IN (${off.map(() => '?').join(',')})`, off);
  }
  return out;
}

/** 某张出口发票涉及的订单（款项行上挂的） */
export async function ordersOfInvoice(db: QueryRunnerLike, invoiceId: number): Promise<number[]> {
  const rows: any[] = (await db.query(
    'SELECT DISTINCT order_id FROM export_invoice_item WHERE invoice_id = ? AND order_id IS NOT NULL', [invoiceId])) ?? [];
  return rows.map((r) => Number(r.order_id)).filter((x) => x > 0);
}
