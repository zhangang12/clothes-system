import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

@Entity('fin_refund_filing_line')
export class FinRefundFilingLine {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  batch_id: number;

  @Column({ type: 'bigint' })
  company_id: number;

  @Column({ length: 40 })
  link_no: string;

  @Column({ length: 40 })
  invoice_no: string;

  @Column({ type: 'varchar', length: 100, nullable: true })
  contract_no: string | null;

  @Column({ type: 'varchar', length: 21, nullable: true })
  declaration_no: string | null;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  export_fob_rmb: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  decl_tax_base: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  refundable_tax: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  acq_total_amount: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  acq_tax_amount: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  cost_diff: string;

  @Column({ length: 20, default: 'OK' })
  diff_status: string;
}
