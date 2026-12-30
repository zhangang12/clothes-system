import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
import type { FinPayrollDeductKind } from '@i9/types';

@Entity('fin_payroll_deduct_recon')
export class FinPayrollDeductRecon {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  run_id: number;

  @Column({ type: 'bigint' })
  company_id: number;

  @Column({ type: 'enum', enum: ['SOCIAL_MEDICAL', 'HOUSING_FUND', 'IIT'] })
  deduct_kind: FinPayrollDeductKind;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  personal_amount: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  unit_amount: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  expected_total: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  bank_actual_total: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  diff_amount: string;

  @Column({ type: 'bigint', nullable: true })
  bank_statement_id: number | null;

  @Column({ type: 'enum', enum: ['MATCHED', 'MISMATCH'], default: 'MISMATCH' })
  status: 'MATCHED' | 'MISMATCH';

  @Column({ type: 'bigint', nullable: true })
  verified_by: number | null;

  @Column({ type: 'datetime', nullable: true })
  verified_at: Date | null;
}
