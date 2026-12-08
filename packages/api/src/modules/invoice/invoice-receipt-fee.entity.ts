import { Entity, Column, PrimaryGeneratedColumn, Index } from 'typeorm';
import { InvoiceFeeKind, InvoiceFeePayer, InvoiceFeeStatus, ReceiptFeeRecord } from '@i9/types';

@Entity('invoice_receipt_fee')
@Index('uk_receipt_fee_kind', ['receipt_id', 'fee_type'], { unique: true })
@Index('idx_fee_invoice', ['invoice_id'])
export class InvoiceReceiptFee implements ReceiptFeeRecord {
  @PrimaryGeneratedColumn({ type: 'bigint' }) id: number;
  @Column({ type: 'bigint' }) invoice_id: number;
  @Column({ type: 'bigint' }) receipt_id: number;
  @Column({ type: 'varchar', length: 20 }) fee_type: InvoiceFeeKind;
  @Column({ type: 'decimal', precision: 15, scale: 4 }) amount: number;
  @Column({ type: 'varchar', length: 12 }) payer: InvoiceFeePayer;
  @Column({ type: 'varchar', length: 12 }) status: InvoiceFeeStatus;
  @Column({ type: 'varchar', length: 100, nullable: true }) proof_ref: string | null;
  @Column({ type: 'int', default: 1 }) revision: number;
  @Column({ type: 'bigint' }) updated_by: number;
  @Column({ type: 'datetime', nullable: true }) reviewed_at: Date | null;
}
