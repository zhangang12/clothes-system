import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
import type { FinCounterpartyType } from '@i9/types';

@Entity('fin_voucher_line')
export class FinVoucherLine {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  voucher_id: number;

  @Column({ type: 'bigint' })
  company_id: number;

  @Column({ type: 'char', length: 7 })
  period: string;

  @Column({ type: 'int' })
  line_no: number;

  @Column({ length: 160 })
  summary: string;

  @Column({ length: 20 })
  account_code: string;

  @Column({ type: 'bigint', nullable: true })
  bank_account_id: number | null;

  @Column({ type: 'enum', enum: ['NONE', 'CUSTOMER', 'SUPPLIER', 'EMPLOYEE'], default: 'NONE' })
  counterparty_type: FinCounterpartyType;

  @Column({ type: 'bigint', nullable: true })
  counterparty_id: number | null;

  @Column({ type: 'varchar', length: 120, nullable: true })
  counterparty_name: string | null;

  @Column({ type: 'char', length: 3, default: 'CNY' })
  currency: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  orig_amount: string;

  @Column({ type: 'decimal', precision: 15, scale: 6, nullable: true })
  exchange_rate: string | null;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  debit: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  credit: string;

  @Column({ type: 'varchar', length: 20, nullable: true })
  cash_flow_code: string | null;
}
