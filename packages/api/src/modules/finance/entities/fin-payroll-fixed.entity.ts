import { Column, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

@Entity('fin_payroll_fixed')
export class FinPayrollFixed {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  company_id: number;

  @Column({ length: 30 })
  emp_no: string;

  @Column({ length: 60 })
  emp_name: string;

  @Column({ type: 'char', length: 64, nullable: true })
  id_card_hash: string | null;

  @Column({ type: 'varchar', length: 60, nullable: true })
  department: string | null;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  base_salary: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  fixed_allowance: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  est_net_salary: string;

  @Column({ type: 'tinyint', default: 1 })
  enabled: number;

  @Column({ type: 'bigint', nullable: true })
  updated_by: number | null;

  @UpdateDateColumn()
  updated_at: Date;
}
