import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** 银行对账单里精准筛出的电子退库流水（2026-12-09 出口退税三源自动对账 · M1/M2）。 */
@Entity('bank_refund_statement')
@Index('uk_bank_refund_serial', ['company_id', 'bank_serial_no'], { unique: true })
@Index('idx_bank_refund_company_status', ['company_id', 'match_status', 'tx_date'])
export class BankRefundStatement {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  company_id: number;

  @Column({ length: 100 })
  bank_serial_no: string;

  @Column({ type: 'datetime' })
  tx_time: Date;

  @Column({ type: 'date' })
  tx_date: string;

  @Column({ length: 100, nullable: true })
  summary: string | null;

  @Column({ type: 'decimal', precision: 15, scale: 2 })
  credit_amount: number;

  @Column({ length: 200, nullable: true })
  counterparty_name: string | null;

  @Column({ length: 100, nullable: true })
  counterparty_account: string | null;

  @Column({ length: 200, nullable: true })
  counterparty_bank: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  remark: string | null;

  @Column({ type: 'bigint', nullable: true })
  fin_statement_id: number | null;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  allocated_amount: number;

  @Column({ length: 20, default: 'UNMATCHED' })
  match_status: string;

  @Column({ type: 'json' })
  source_values: Record<string, string>;

  @Column({ length: 255 })
  source_file: string;

  @Column({ type: 'bigint' })
  imported_by: number;

  @Column({ type: 'datetime', default: () => 'CURRENT_TIMESTAMP' })
  imported_at: Date;
}
