import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { resolveMenuKeys, UserRole } from '@i9/types';
import type { DataSource, EntityManager } from 'typeorm';
import { currentCompanyId } from '../../common/company-scope';
import { datexOrderPair } from '../settlement/settlement-access';

export type InvoiceActor = { id: number; role: UserRole; menu_keys?: string[] | null };
type Db = DataSource | EntityManager;

// 仅在达泰出口发票内使用，不能作为通用的跨公司查单权限。
export async function invoiceCostCompany(db: Db, actor?: InvoiceActor): Promise<number | null> {
  const current = currentCompanyId();
  if (!current || !actor || !resolveMenuKeys(actor.role, actor.menu_keys ?? null).includes('export-invoices')) return null;
  const pair = await datexOrderPair(db, actor);
  return pair?.exportId === current ? pair.costId : null;
}

export async function selectedCostCompany(db: Db, actor?: InvoiceActor, requested?: number): Promise<number | null> {
  if (requested == null) return null;
  const costId = await invoiceCostCompany(db, actor);
  if (!costId || requested !== costId) throw new ForbiddenException('请在达泰使用有两家公司结算权限的账号关联滔远订单');
  return costId;
}

// 先锁订单再用当前读核查。仅返回是否占用，不返回另一家公司的单号或金额。
export async function checkIncomeOwner(db: EntityManager, ids: number[], cross: boolean) {
  const company = currentCompanyId();
  if (!company || !ids.length) return;
  const other = await db.query(`SELECT 1 FROM export_invoice_item i JOIN export_invoice e ON e.id=i.invoice_id
    WHERE i.order_id IN (?) AND e.deleted=0 AND NOT (e.company_id <=> ?) LIMIT 1 FOR SHARE`, [ids, company]);
  if (other.length) throw new ConflictException('该订单已有其他公司登记的出口发票，请核实收入归属');
  if (!cross) return;
  const local = await db.query('SELECT 1 FROM domestic_invoice_order WHERE order_id IN (?) LIMIT 1 FOR SHARE', [ids]);
  if (local.length) throw new BadRequestException('订单已关联内销发票，请核对收款方式');
  const settled = await db.query(`SELECT 1 FROM settlement WHERE order_id IN (?) AND deleted=0
    AND (NOT (company_id <=> ?) OR status='CONFIRMED' OR profit_reviewed_at IS NOT NULL) LIMIT 1 FOR SHARE`, [ids, company]);
  if (settled.length) throw new ConflictException('订单已由其他公司结算或已确认结算，请先核对原结算单');
}

// 已挂滔远订单的达泰发票，即使提交时移除所有款项关联也须核对原订单的权限。
export async function linkedCostCompany(db: EntityManager, invoiceId: number, actor?: InvoiceActor) {
  const current = currentCompanyId();
  if (!current) return null;
  const others: { company_id: number }[] = await db.query(
    `SELECT o.company_id FROM export_invoice_item i JOIN order_main o ON o.id=i.order_id
     WHERE i.invoice_id=? AND o.deleted=0 AND o.company_id<>? ORDER BY o.id FOR SHARE`, [invoiceId, current]);
  if (!others.length) return null;
  const costId = await invoiceCostCompany(db, actor);
  if (!costId || others.some(o => Number(o.company_id) !== costId)) throw new ForbiddenException('本票关联其他公司订单，请由有双主体结算权限的财务人员核对');
  return costId;
}
