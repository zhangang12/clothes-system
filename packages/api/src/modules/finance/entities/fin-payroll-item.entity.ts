import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

@Entity('fin_payroll_item')
export class FinPayrollItem {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  run_id: number;

  @Column({ type: 'bigint' })
  company_id: number;

  @Column({ length: 30 })
  emp_no: string;

  @Column({ length: 60 })
  emp_name: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  gross_amount: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  pension_personal: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  medical_personal: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  unemploy_personal: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  fund_personal: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  iit_amount: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  net_paid_amount: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  social_unit_amount: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  fund_unit_amount: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  emp_total_cost: string;

  @Column({ type: 'char', length: 7, nullable: true })
  tax_period: string | null;
}
