import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

@Entity('fin_bank_dispatch_log')
export class FinBankDispatchLog {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  company_id: number;

  @Column({ type: 'bigint' })
  statement_id: number;

  @Column({ type: 'enum', enum: ['PUSH', 'RETURN', 'MATCH', 'UNMATCH'] })
  action: 'PUSH' | 'RETURN' | 'MATCH' | 'UNMATCH';

  @Column({ type: 'bigint' })
  operator_id: number;

  @Column({ type: 'bigint', nullable: true })
  target_user_id: number | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  remark: string | null;

  @Column({ type: 'datetime', default: () => 'CURRENT_TIMESTAMP' })
  created_at: Date;
}
