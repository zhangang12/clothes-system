import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

@Entity('fin_vat_tick_batch')
export class FinVatTickBatch {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  company_id: number;

  @Column({ type: 'char', length: 7 })
  period: string;

  @Column({ length: 40 })
  batch_no: string;

  @Column({ type: 'enum', enum: ['EXPORT_TICK', 'IMPORT_CONFIRM'] })
  direction: 'EXPORT_TICK' | 'IMPORT_CONFIRM';

  @Column({ type: 'int', default: 0 })
  total_count: number;

  @Column({ type: 'int', default: 0 })
  tick_yes_count: number;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  tick_yes_tax: string;

  @Column({ type: 'varchar', length: 500, nullable: true })
  file_url: string | null;

  @Column({ type: 'json', nullable: true })
  payload_snapshot: Record<string, unknown> | null;

  @Column({ type: 'bigint', nullable: true })
  created_by: number | null;

  @Column({ type: 'datetime', default: () => 'CURRENT_TIMESTAMP' })
  created_at: Date;
}
