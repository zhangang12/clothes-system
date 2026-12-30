import { Entity, PrimaryGeneratedColumn, Column, UpdateDateColumn } from 'typeorm';

@Entity('fin_opening_balance')
export class FinOpeningBalance {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  company_id: number;

  @Column({ type: 'char', length: 7 })
  period: string;

  @Column({ length: 20 })
  account_code: string;

  @Column({ type: 'bigint', nullable: true })
  bank_account_id: number | null;

  @Column({ length: 16, default: 'NONE' })
  counterparty_type: string;

  @Column({ type: 'bigint', nullable: true })
  counterparty_id: number | null;

  @Column({ type: 'varchar', length: 120, nullable: true })
  counterparty_name: string | null;

  @Column({ type: 'char', length: 3, default: 'CNY' })
  currency: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  orig_debit: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  orig_credit: string;

  @Column({ type: 'decimal', precision: 15, scale: 6, nullable: true })
  open_rate: string | null;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  debit: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  credit: string;

  @Column({ type: 'tinyint', default: 0 })
  locked: number;

  @Column({ type: 'bigint', nullable: true })
  updated_by: number | null;

  @UpdateDateColumn()
  updated_at: Date;
}
