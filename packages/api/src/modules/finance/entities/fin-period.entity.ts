import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn } from 'typeorm';
import type { FinPeriodStatus } from '@i9/types';

@Entity('fin_period')
export class FinPeriod {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  company_id: number;

  @Column({ type: 'char', length: 7 })
  period: string;

  @Column({ type: 'enum', enum: ['OPEN', 'CLOSED', 'REOPENED'], default: 'OPEN' })
  status: FinPeriodStatus;

  @Column({ type: 'datetime', nullable: true })
  closed_at: Date | null;

  @Column({ type: 'bigint', nullable: true })
  closed_by: number | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  reopen_reason: string | null;

  @Column({ type: 'datetime', nullable: true })
  reopened_at: Date | null;

  @Column({ type: 'bigint', nullable: true })
  reopened_by: number | null;

  @Column({ type: 'json', nullable: true })
  transfer_voucher_ids: number[] | null;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}
