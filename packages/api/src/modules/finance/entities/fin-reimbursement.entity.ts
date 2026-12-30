import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import type { FinReimbStatus } from '@i9/types';

@Entity('fin_reimbursement')
export class FinReimbursement {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  company_id: number;

  @Column({ length: 40 })
  reimb_no: string;

  @Column({ type: 'bigint' })
  applicant_user_id: number;

  @Column({ length: 60 })
  applicant_name: string;

  @Column({ type: 'varchar', length: 60, nullable: true })
  department: string | null;

  @Column({ type: 'date', nullable: true })
  trip_start: string | null;

  @Column({ type: 'date', nullable: true })
  trip_end: string | null;

  @Column({ type: 'date' })
  submit_date: string;

  @Column({ type: 'int', default: 0 })
  travel_days: number;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  subsidy_amount: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  claim_total: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  vat_tax_total: string;

  @Column({
    type: 'enum',
    enum: ['DRAFT', 'SUBMITTED', 'REJECTED', 'APPROVED', 'PAID', 'DEFERRED_NEXT', 'VOIDED'],
    default: 'DRAFT',
  })
  status: FinReimbStatus;

  @Column({ type: 'bigint', nullable: true })
  approver_id: number | null;

  @Column({ type: 'datetime', nullable: true })
  approved_at: Date | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  reject_reason: string | null;

  @Column({ type: 'bigint', nullable: true })
  pay_bank_statement_id: number | null;

  @Column({ type: 'date', nullable: true })
  pay_date: string | null;

  @Column({ type: 'char', length: 7, nullable: true })
  pay_month: string | null;

  @Column({ type: 'bigint', nullable: true })
  voucher_id: number | null;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}
