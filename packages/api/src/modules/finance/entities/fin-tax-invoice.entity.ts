import { Column, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import type { FinDeductRuleClass, FinInvoiceUsageType } from '@i9/types';

@Entity('fin_tax_invoice')
export class FinTaxInvoice {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  company_id: number;

  @Column({ length: 40 })
  invoice_no: string;

  @Column({ type: 'varchar', length: 30, nullable: true })
  invoice_code: string | null;

  @Column({ type: 'varchar', length: 30, nullable: true })
  paper_no: string | null;

  @Column({ type: 'tinyint', default: 1 })
  is_digital: number;

  @Column({ type: 'date' })
  issue_date: string;

  @Column({ type: 'varchar', length: 160, nullable: true })
  seller_name: string | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  seller_tax_no: string | null;

  @Column({ type: 'varchar', length: 160, nullable: true })
  buyer_name: string | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  buyer_tax_no: string | null;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  amount: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  tax_amount: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  effective_tax_amount: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  total_amount: string;

  @Column({ type: 'varchar', length: 60, nullable: true })
  invoice_type: string | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  biz_type: string | null;

  @Column({ length: 20, default: '正常' })
  invoice_status: string;

  @Column({ type: 'varchar', length: 20, nullable: true })
  risk_level: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  risk_status: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  red_lock_flag: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  contract_no: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  main_contract_no: string | null;

  @Column({ type: 'enum', enum: ['UNKNOWN', 'DEDUCT', 'REFUND', 'UNCHECKED', 'ABNORMAL'], default: 'UNKNOWN' })
  usage_type: FinInvoiceUsageType;

  @Column({ type: 'tinyint', default: 0 })
  deduct_rule_class: FinDeductRuleClass;

  @Column({ type: 'tinyint', default: 0 })
  deduct_tick_flag: number;

  @Column({ type: 'char', length: 7, nullable: true })
  deduct_confirmed_period: string | null;

  @Column({ type: 'char', length: 7, nullable: true })
  refund_confirmed_period: string | null;

  @Column({ type: 'json', nullable: true })
  import_source_flags: Record<string, unknown> | null;

  @Column({ type: 'bigint', nullable: true })
  portal_reconcile_id: number | null;

  @Column({ type: 'bigint', nullable: true })
  reimb_id: number | null;

  @Column({ type: 'varchar', length: 60, nullable: true })
  last_batch_no: string | null;

  @UpdateDateColumn()
  updated_at: Date;
}
