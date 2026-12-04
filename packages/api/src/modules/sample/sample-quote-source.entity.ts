import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity('sample_quote_source')
@Index('idx_imported_sample', ['sample_id', 'quote_id'])
export class SampleQuoteSource {
  @PrimaryColumn({ type: 'bigint' }) company_id: number;
  @PrimaryColumn({ type: 'bigint' }) quote_id: number;
  @Column({ type: 'bigint' }) sample_id: number;
  @Column({ type: 'tinyint', default: 1 }) created_sample: number;
}
