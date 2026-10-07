import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn } from 'typeorm';

/**
 * 预付款涉及的合同（2026-10 二期，#135 daisy「不同订单号同一家供应商一张付款申请单就行」）。
 * 一笔预付挂多张合同，只记对应关系、不按合同分金额：冲抵本来就按供应商余额走。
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

  @CreateDateColumn()
  created_at: Date;
}
