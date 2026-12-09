import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** 三源退税核销关联记录：一笔银行退库流水 × 一个出口合同号（2026-12-09 出口退税三源自动对账 · M1/M4）。 */
@Entity('export_tax_refund_match')
@Index('uk_tax_match_bank_contract', ['company_id', 'bank_statement_id', 'contract_no'], { unique: true })
@Index('idx_tax_match_company_contract', ['company_id', 'contract_no'])
export class TaxRefundMatch {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  company_id: number;

  @Column({ length: 100 })
  contract_no: string;

  @Column({ type: 'bigint' })
  bank_statement_id: number;

  @Column({ type: 'decimal', precision: 15, scale: 2 })
  matched_amount: number;

  @Column({ type: 'decimal', precision: 15, scale: 2 })
  invoice_tax_total: number;

  @Column({ type: 'decimal', precision: 15, scale: 2, default: 0 })
  diff_amount: number;

  @Column({ type: 'tinyint', default: 0 })
  settlement_synced: number;

  @Column({ type: 'json', nullable: true })
  sync_detail: unknown;

  @Column({ length: 300, nullable: true })
  remark: string | null;

  @Column({ type: 'bigint' })
  created_by: number;

  @Column({ type: 'datetime', default: () => 'CURRENT_TIMESTAMP' })
  created_at: Date;
}
