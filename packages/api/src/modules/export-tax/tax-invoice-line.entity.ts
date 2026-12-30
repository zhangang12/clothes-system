import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** 电子税务局全量进项发票明细（2026-12-09 出口退税三源自动对账 · M1/M2）。 */
@Entity('export_tax_invoice_line')
@Index('uk_tax_inv_line', ['company_id', 'invoice_no', 'line_seq'], { unique: true })
@Index('idx_tax_inv_company_contract', ['company_id', 'contract_no'])
@Index('idx_tax_inv_company_date', ['company_id', 'issue_date'])
@Index('idx_tax_inv_company_match', ['company_id', 'match_source'])
export class TaxInvoiceLine {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  company_id: number;

  @Column({ length: 40 })
  invoice_no: string;

  @Column({ type: 'int', default: 1 })
  line_seq: number;

  @Column({ length: 30, nullable: true })
  seller_tax_no: string | null;

  @Column({ length: 200 })
  seller_name: string;

  @Column({ length: 30, nullable: true })
  buyer_tax_no: string | null;

  @Column({ length: 200 })
  buyer_name: string;

  @Column({ type: 'date' })
  issue_date: string;

  @Column({ length: 30, nullable: true })
  tax_category_code: string | null;

  @Column({ length: 200 })
  goods_name: string;

  @Column({ length: 120 })
  goods_name_norm: string;

  @Column({ length: 30, nullable: true })
  unit: string | null;

  @Column({ type: 'decimal', precision: 15, scale: 5, nullable: true })
  quantity: number | null;

  @Column({ type: 'decimal', precision: 15, scale: 6, nullable: true })
  unit_price: number | null;

  @Column({ type: 'decimal', precision: 15, scale: 2 })
  amount: number;

  @Column({ type: 'decimal', precision: 5, scale: 2 })
  tax_rate: number;

  @Column({ type: 'decimal', precision: 15, scale: 2 })
  tax_amount: number;

  @Column({ type: 'decimal', precision: 15, scale: 2 })
  total_amount: number;

  @Column({ type: 'decimal', precision: 15, scale: 2 })
  refundable_amount: number;

  @Column({ length: 20 })
  invoice_status: string;

  @Column({ type: 'tinyint', default: 1 })
  is_positive: number;

  @Column({ length: 500, nullable: true })
  remark: string | null;

  @Column({ length: 100, nullable: true })
  contract_no: string | null;

  @Column({ type: 'bigint', nullable: true })
  tax_invoice_id: number | null;

  @Column({ length: 20, default: 'UNMATCHED' })
  match_source: string;

  @Column({ type: 'json' })
  source_values: Record<string, string>;

  @Column({ length: 255 })
  source_file: string;

  @Column({ type: 'bigint' })
  imported_by: number;

  @Column({ type: 'datetime', default: () => 'CURRENT_TIMESTAMP' })
  imported_at: Date;
}
