import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
import type { FinBankDispatchStatus, FinBankMatchStatus, FinFxRateSource } from '@i9/types';

@Entity('fin_bank_statement')
export class FinBankStatement {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  company_id: number;

  @Column({ type: 'bigint' })
  bank_account_id: number;

  @Column({ type: 'date' })
  tx_date: string;

  @Column({ type: 'datetime', nullable: true })
  tx_time: Date | null;

  @Column({ length: 100 })
  serial_no: string;

  @Column({ type: 'enum', enum: ['IN', 'OUT'] })
  direction: 'IN' | 'OUT';

  @Column({ type: 'decimal', precision: 15, scale: 2 })
  amount: string;

  @Column({ type: 'char', length: 3, default: 'CNY' })
  currency: string;

  @Column({ type: 'decimal', precision: 15, scale: 2, nullable: true })
  balance_after: string | null;

  @Column({ type: 'varchar', length: 160, nullable: true })
  counterparty_name: string | null;

  @Column({ type: 'varchar', length: 80, nullable: true })
  counterparty_account: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  summary: string | null;

  @Column({ type: 'varchar', length: 30, nullable: true })
  biz_kind: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  fx_pair_key: string | null;

  @Column({ type: 'decimal', precision: 15, scale: 6, nullable: true })
  fx_rate: string | null;

  @Column({ type: 'enum', enum: ['SETTLEMENT', 'MANUAL', 'NONE'], default: 'NONE' })
  fx_rate_source: FinFxRateSource;

  @Column({ type: 'enum', enum: ['UNPUSHED', 'PUSHED', 'RETURNED', 'DONE'], default: 'UNPUSHED' })
  dispatch_status: FinBankDispatchStatus;

  @Column({ type: 'enum', enum: ['UNMATCHED', 'PARTIAL', 'MATCHED'], default: 'UNMATCHED' })
  match_status: FinBankMatchStatus;

  @Column({ type: 'bigint', nullable: true })
  voucher_id: number | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  source_file: string | null;

  @Column({ type: 'bigint', nullable: true })
  imported_by: number | null;

  @Column({ type: 'datetime', default: () => 'CURRENT_TIMESTAMP' })
  imported_at: Date;
}
