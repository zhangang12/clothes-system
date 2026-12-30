import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
import type { FinReportKind } from '@i9/types';

@Entity('fin_report_snapshot')
export class FinReportSnapshot {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  company_id: number;

  @Column({ type: 'char', length: 7 })
  period: string;

  @Column({ type: 'enum', enum: ['MONTH', 'QUARTER', 'YEAR'], default: 'MONTH' })
  report_kind: FinReportKind;

  @Column({ type: 'json' })
  data_json: Record<string, unknown>;

  @Column({ type: 'tinyint', default: 1 })
  check_passed: number;

  @Column({ type: 'varchar', length: 500, nullable: true })
  xlsx_file_url: string | null;

  @Column({ type: 'bigint', nullable: true })
  created_by: number | null;

  @Column({ type: 'datetime', default: () => 'CURRENT_TIMESTAMP' })
  created_at: Date;
}
