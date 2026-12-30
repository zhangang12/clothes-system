import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn } from 'typeorm';
import type { FinBankParserFormat } from '@i9/types';

@Entity('fin_bank_account')
export class FinBankAccount {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  company_id: number;

  @Column({ length: 20 })
  account_code: string;

  @Column({ length: 100 })
  bank_name: string;

  @Column({ type: 'varchar', length: 64, nullable: true })
  account_no_masked: string | null;

  @Column({ type: 'char', length: 64, nullable: true })
  account_no_hash: string | null;

  @Column({ type: 'char', length: 3, default: 'CNY' })
  currency: string;

  @Column({ type: 'enum', enum: ['NJCB', 'CMBC', 'NBCB', 'GENERIC'], default: 'GENERIC' })
  parser_format: FinBankParserFormat;

  @Column({ type: 'varchar', length: 120, nullable: true })
  purpose: string | null;

  @Column({ type: 'tinyint', default: 0 })
  is_preset: number;

  @Column({ type: 'tinyint', default: 1 })
  enabled: number;

  @Column({ type: 'bigint', nullable: true })
  created_by: number | null;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}
