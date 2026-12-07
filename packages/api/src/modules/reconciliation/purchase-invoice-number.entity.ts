import { Column, Entity, Index, PrimaryColumn } from 'typeorm';
import type { EntityManager } from 'typeorm';

@Entity('purchase_invoice_number')
export class PurchaseInvoiceNumber {
  @PrimaryColumn({ length: 100 })
  invoice_no: string;

  @Index('idx_reconcile_id')
  @Column({ type: 'bigint', nullable: true })
  reconcile_id: number | null;
}

// 对账、门户和付款明细在各自事务内锁同一票号，保证查重与写入之间不会被另一笔登记抢占。
export async function lockPurchaseInvoiceNumber(manager: EntityManager, number: string) {
  await manager.query('INSERT INTO purchase_invoice_number(invoice_no) VALUES (?) ON DUPLICATE KEY UPDATE invoice_no=invoice_no', [number]);
  const rows = await manager.query('SELECT reconcile_id FROM purchase_invoice_number WHERE invoice_no=? FOR UPDATE', [number]);
  return rows?.[0]?.reconcile_id ?? null;
}
