import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn } from 'typeorm';

/**
 * 预付款涉及的合同（2026-10 二期，#135 daisy「不同订单号同一家供应商一张付款申请单就行」）。
 * 一笔登记可归属多张合同。未核实的历史分摊额为空，冲抵仍按供应商余额处理。
 * prepayment.contract_id 仍写第一张，老页面与导出照旧可读。
 */
@Entity('prepayment_contract')
export class PrepaymentContract {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  prepayment_id: number;

  @Column({ type: 'bigint' })
  contract_id: number;

  @Column({ type: 'decimal', precision: 15, scale: 4, nullable: true })
  allocated_amount: number | null;

  @CreateDateColumn()
  created_at: Date;
}
