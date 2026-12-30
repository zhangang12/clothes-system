import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
import type { FinReimbZone } from '@i9/types';

@Entity('fin_reimbursement_item')
export class FinReimbursementItem {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  reimb_id: number;

  @Column({ type: 'enum', enum: ['TRAVEL', 'EXPENSE'] })
  zone: FinReimbZone;

  @Column({ length: 40 })
  category: string;

  @Column({ length: 20 })
  account_code: string;

  @Column({ type: 'varchar', length: 160, nullable: true })
  route_or_desc: string | null;

  @Column({ type: 'tinyint', default: 0 })
  is_tax_exempt_subsidy: number;

  @Column({ type: 'varchar', length: 40, nullable: true })
  invoice_no: string | null;

  @Column({ type: 'date', nullable: true })
  invoice_date: string | null;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  face_amount: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  claim_amount: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  vat_deductible_tax: string;

  @Column({ type: 'bigint', nullable: true })
  orig_file_id: number | null;

  @Column({ length: 20, default: 'PENDING' })
  dup_check_status: string;
}
