import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm';

@Entity('prepayment_slip_revision')
@Index('uk_prepay_slip_revision', ['prepayment_id', 'slip_key', 'revision'], { unique: true })
export class PrepaymentSlipRevision {
  @PrimaryGeneratedColumn({ type: 'bigint' }) id: number;
  @Column({ type: 'bigint' }) prepayment_id: number;
  @Column({ length: 50 }) slip_key: string;
  @Column({ type: 'int' }) revision: number;
  @Column({ length: 500 }) slip_url: string;
  @Column({ type: 'decimal', precision: 15, scale: 4, nullable: true }) receipt_total: number | null;
  @Column({ type: 'decimal', precision: 15, scale: 4, nullable: true }) allocated_amount: number | null;
  @Column({ type: 'varchar', length: 255, nullable: true }) remark: string | null;
  @Column({ type: 'bigint', nullable: true }) changed_by: number | null;
  @CreateDateColumn({ type: 'datetime' }) created_at: Date;
}
