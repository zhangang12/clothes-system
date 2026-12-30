import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
import type { FinRefundBatchStatus } from '@i9/types';

@Entity('fin_refund_filing_batch')
export class FinRefundFilingBatch {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  company_id: number;

  @Column({ type: 'char', length: 6 })
  filing_period: string;

  @Column({ length: 20 })
  batch_no: string;

  @Column({ type: 'int', default: 0 })
  line_count: number;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  refundable_total: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  diff_cost_total: string;

  @Column({ type: 'enum', enum: ['IMPORTED', 'PARTIAL', 'MATCHED'], default: 'IMPORTED' })
  status: FinRefundBatchStatus;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  matched_amount: string;

  @Column({ type: 'bigint', nullable: true })
  cash_voucher_id: number | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  source_file: string | null;

  @Column({ type: 'bigint', nullable: true })
  imported_by: number | null;

  @Column({ type: 'datetime', default: () => 'CURRENT_TIMESTAMP' })
  imported_at: Date;
}
