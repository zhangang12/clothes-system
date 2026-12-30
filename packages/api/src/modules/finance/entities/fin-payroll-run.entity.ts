import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import type { FinPayrollRunStatus } from '@i9/types';

@Entity('fin_payroll_run')
export class FinPayrollRun {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  company_id: number;

  @Column({ type: 'char', length: 7 })
  period: string;

  @Column({
    type: 'enum',
    enum: ['DRAFT', 'CASHIER_CONFIRMED', 'PAID_BOOKED', 'DEDUCT_VERIFIED', 'SETTLED'],
    default: 'DRAFT',
  })
  status: FinPayrollRunStatus;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  gross_total: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  net_paid_total: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  social_personal_total: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  social_unit_total: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  fund_personal_total: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  fund_unit_total: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  iit_total: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  total_cost: string;

  @Column({ type: 'bigint', nullable: true })
  cashier_confirmed_by: number | null;

  @Column({ type: 'datetime', nullable: true })
  cashier_confirmed_at: Date | null;

  @Column({ type: 'bigint', nullable: true })
  pay_bank_statement_id: number | null;

  @Column({ type: 'bigint', nullable: true })
  pay_voucher_id: number | null;

  @Column({ type: 'bigint', nullable: true })
  settle_voucher_id: number | null;

  @Column({ type: 'datetime', nullable: true })
  settled_at: Date | null;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}
