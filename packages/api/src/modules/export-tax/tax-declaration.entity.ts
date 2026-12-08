import { Column, Entity, Index, PrimaryColumn } from 'typeorm';
import type { TaxSourceValues } from '@i9/types';

@Entity('export_tax_declaration')
@Index('idx_tax_company_contract', ['company_id', 'contract_no'])
@Index('idx_tax_company_date', ['company_id', 'export_date'])
export class TaxDeclaration {
  @PrimaryColumn({ type: 'bigint' }) company_id: number;
  @PrimaryColumn({ length: 21 }) declaration_no: string;
  @Column({ length: 100 }) contract_no: string;
  @Column({ type: 'date' }) export_date: string;
  @Column({ type: 'json' }) source_values: TaxSourceValues;
  @Column({ length: 255 }) source_file: string;
  @Column({ type: 'date', nullable: true }) file_date: string | null;
  @Column({ type: 'bigint' }) imported_by: number;
  @Column({ type: 'datetime', default: () => 'CURRENT_TIMESTAMP' }) imported_at: Date;
}
