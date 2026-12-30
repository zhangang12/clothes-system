import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
import type { FinOriginalSourceType } from '@i9/types';

@Entity('fin_invoice_original')
export class FinInvoiceOriginal {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  company_id: number;

  @Column({ type: 'varchar', length: 40, nullable: true })
  invoice_no: string | null;

  @Column({ type: 'tinyint', default: 1 })
  is_digital: number;

  @Column({ type: 'enum', enum: ['FIN_BATCH', 'PORTAL_REUSE', 'EMPLOYEE_UPLOAD'] })
  source_type: FinOriginalSourceType;

  @Column({ type: 'bigint', nullable: true })
  source_ref_id: number | null;

  @Column({ length: 500 })
  file_url: string;

  @Column({ type: 'varchar', length: 255, nullable: true })
  original_name: string | null;

  @Column({ type: 'char', length: 64 })
  file_hash: string;

  @Column({ type: 'bigint', nullable: true })
  uploaded_by: number | null;

  @Column({ type: 'datetime', default: () => 'CURRENT_TIMESTAMP' })
  uploaded_at: Date;
}
