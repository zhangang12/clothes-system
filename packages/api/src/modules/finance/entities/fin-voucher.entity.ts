import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import type { FinVoucherStatus } from '@i9/types';

@Entity('fin_voucher')
export class FinVoucher {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  company_id: number;

  @Column({ type: 'char', length: 7 })
  period: string;

  @Column({ length: 8, default: '记' })
  voucher_word: string;

  @Column({ type: 'int' })
  voucher_no: number;

  @Column({ type: 'date' })
  voucher_date: string;

  @Column({ length: 160 })
  memo: string;

  @Column({ type: 'int', default: 0 })
  attachment_count: number;

  @Column({ length: 30, default: 'MANUAL' })
  source_type: string;

  @Column({ length: 80 })
  source_id: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  debit_total: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  credit_total: string;

  @Column({ type: 'enum', enum: ['DRAFT', 'POSTED', 'REVERSED'], default: 'DRAFT' })
  status: FinVoucherStatus;

  @Column({ type: 'tinyint', default: 0 })
  editable_lines: number;

  @Column({ type: 'tinyint', default: 0 })
  is_transfer: number;

  @Column({ type: 'bigint', nullable: true })
  reversed_from_id: number | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  reverse_reason: string | null;

  @Column({ type: 'bigint', nullable: true })
  created_by: number | null;

  @Column({ type: 'bigint', nullable: true })
  posted_by: number | null;

  @Column({ type: 'datetime', nullable: true })
  posted_at: Date | null;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}
