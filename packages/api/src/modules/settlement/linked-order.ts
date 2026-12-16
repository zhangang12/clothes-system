import { BadRequestException, ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { currentCompanyId } from '../../common/company-scope';
import { OrderMain } from '../order/order-main.entity';
import { checkPair, financePair } from './settlement-access';
import type { LinkedOrderQueryDto } from './dto/cross-company.dto';

// 款号相同不代表同一订单。只认本公司有效发票上明确登记的原单 ID。
async function linkedPair(db: EntityManager, costId: number) {
  const exporter = currentCompanyId()!;
  checkPair(exporter, costId);
  const [a, b] = financePair(await db.query('SELECT id,name FROM company_profile WHERE deleted=0'));
  return a === exporter && b === costId;
}

const sources = `FROM order_main o
  JOIN export_invoice_item i ON i.order_id=o.id
  JOIN export_invoice e ON e.id=i.invoice_id AND e.deleted=0
  WHERE o.deleted=0 AND o.company_id=? AND e.company_id=?`;

export async function linkedOrders(db: EntityManager, q: LinkedOrderQueryDto) {
  if (!await linkedPair(db, q.cost_company_id)) return [];
  const term = q.keyword?.trim() || '';
  const args: any[] = [q.cost_company_id, currentCompanyId()];
  if (q.order_id) args.push(q.order_id);
  if (term) args.push(term);
  return db.query(`SELECT o.id,o.order_no,o.style_no,o.company_id,o.currency,
      COALESCE(NULLIF(o.customer_po,''),GROUP_CONCAT(DISTINCT i.po_no)) AS customer_po,
      COALESCE(NULLIF(o.bds_order_no,''),GROUP_CONCAT(DISTINCT i.bds_order_no)) AS bds_order_no,
      GROUP_CONCAT(DISTINCT e.invoice_no ORDER BY e.invoice_no) AS invoice_nos
    ${sources} ${q.order_id ? 'AND o.id=?' : ''}
    ${term ? "AND LOCATE(?,CONCAT_WS(' ',o.order_no,o.style_no,o.customer_po,o.bds_order_no,i.po_no,i.bds_order_no,e.invoice_no))>0" : ''}
    GROUP BY o.id ORDER BY o.id DESC LIMIT 50`, args);
}

export async function linkedOrder(db: EntityManager, id: number, costId: number) {
  if (!await linkedPair(db, costId)) return null;
  const rows = await db.query(`SELECT o.id ${sources} AND o.id=? LIMIT 1`, [costId,currentCompanyId(),id]);
  return rows.length ? db.findOneBy(OrderMain,{ company_id:costId, id, deleted:0 }) : null;
}

// 订单已锁定，再用当前读检查发票与正在办理的结算，避免两个公司重复算同一笔收入。
export async function checkInvoiceOwnership(db: EntityManager, orderId: number, linked: boolean) {
  const company = currentCompanyId()!;
  const invoices: {company_id: number; currency: string}[] = await db.query(`SELECT e.company_id,e.currency FROM export_invoice_item i
    JOIN export_invoice e ON e.id=i.invoice_id WHERE i.order_id=? AND e.deleted=0 FOR SHARE`, [orderId]);
  if (invoices.some(r => Number(r.company_id) !== company))
    throw new ConflictException('该订单已有其他公司登记的出口发票，请在开票公司办理跨公司合并结算。');
  if (!linked) return invoices;
  if (!invoices.length) throw new BadRequestException('本公司的出口发票已变更，请重新选择订单。');
  const existing = await db.query('SELECT id FROM settlement WHERE order_id=? AND deleted=0 LIMIT 1 FOR SHARE',[orderId]);
  if (existing.length) throw new ConflictException('该订单已有结算单，请打开原结算单同步双主体数据。');
  return invoices;
}

// 跨单补选可能让同一张已付对账进入两张结算。锁住对账再查实际计入行，撤销或删除后可重新选。
export async function guardLinkedCosts(db: EntityManager, costId: number, rows: {
  reconcile_no: string; included: number; amount: number;
}[], settlementId = 0) {
  const paid = rows.filter(r => r.included && r.reconcile_no);
  if (!paid.length) return;
  const companies = [currentCompanyId(), costId];
  const numbers = paid.map(r => r.reconcile_no);
  const source = await db.query(`SELECT id,reconcile_no,total_amount FROM reconciliation
    WHERE company_id IN (?) AND deleted=0 AND status='PAID' AND reconcile_no IN (?)
    ORDER BY id FOR UPDATE`, [companies,numbers]);
  if (source.length !== paid.length || paid.some(r => !source.some(s =>
      s.reconcile_no === r.reconcile_no && +Number(s.total_amount).toFixed(2) === Number(r.amount)))) {
    throw new ConflictException('对账付款已变化，请重新同步双主体数据。');
  }
  const [used] = await db.query(`SELECT sc.reconcile_no,s.settlement_no FROM settlement_cost sc
    JOIN settlement s ON s.id=sc.settlement_id AND s.deleted=0 AND s.company_id IN (?)
    WHERE sc.included=1 AND sc.reconcile_no IN (?) AND s.id<>? LIMIT 1 FOR SHARE`,
    [companies,numbers,settlementId]);
  if (used) throw new ConflictException('对账单 ' + used.reconcile_no + ' 已计入 ' + used.settlement_no + '，不能重复计入。');
}
