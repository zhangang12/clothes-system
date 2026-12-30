import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn } from 'typeorm';
import type { FinAccountCategory, FinAuxType, FinNormalDir } from '@i9/types';

@Entity('fin_account')
export class FinAccount {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  company_id: number;

  @Column({ length: 20 })
  code: string;

  @Column({ length: 80 })
  name: string;

  @Column({ type: 'varchar', length: 20, nullable: true })
  parent_code: string | null;

  @Column({ type: 'enum', enum: ['ASSET', 'LIABILITY', 'EQUITY', 'PL'] })
  category: FinAccountCategory;

  @Column({ type: 'enum', enum: ['DEBIT', 'CREDIT'] })
  normal_dir: FinNormalDir;

  @Column({ type: 'tinyint', default: 1 })
  is_leaf: number;

  @Column({ type: 'enum', enum: ['NONE', 'BANK', 'CUSTOMER', 'SUPPLIER', 'EMPLOYEE'], default: 'NONE' })
  aux_type: FinAuxType;

  @Column({ length: 10, default: 'CNY' })
  currency_mode: string;

  @Column({ type: 'tinyint', default: 1 })
  is_preset: number;

  @Column({ type: 'tinyint', default: 1 })
  enabled: number;

  @Column({ type: 'varchar', length: 200, nullable: true })
  remark: string | null;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}
