import { Index, Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn } from 'typeorm';
import { ReconcileType } from '@i9/types';

export enum ReconciliationStatus {
  DRAFT = 'DRAFT',
  PENDING = 'PENDING',   // 待业务复核（供应商门户发起 / 主管退回业务）——归属业务员复核，可加扣款（#178）
  REVIEWED = 'REVIEWED', // 待主管审批（业务已复核；后台自建的提交即到这里）——只有主管能批（#178 老板拍板）
  CONFIRMED = 'CONFIRMED',
  PAID = 'PAID',
}

@Entity('reconciliation')
@Index('idx_company_id', ['company_id'])
export class Reconciliation {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint', nullable: true })
  company_id?: number | null;


  @Column({ length: 30, unique: true })
  reconcile_no: string;

  @Column({ type: 'enum', enum: ReconcileType, default: ReconcileType.CONTRACT })
  type: ReconcileType;

  @Column({ length: 20, nullable: true })
  sub_type: string; // 无合同空白对账单子类型：EXPENSE/CASH_NO_INVOICE/PREPAY（补充确认v1.1）

  @Column({ type: 'bigint', nullable: true })
  contract_id: number;

  @Column({ length: 200, nullable: true })
  style_no: string; // 款号（合同→订单带出，供检索；工时对账多款合并时为「款A 等N款」）

  @Column({ type: 'bigint', nullable: true })
  factory_id: number; // 供应商对账=加工厂/供应商；工时对账无工厂（用 patternmaker_id）

  // 工时对账（LABOR）：版师/打样间为受款方，多款合并
  @Column({ type: 'bigint', nullable: true })
  patternmaker_id: number;

  @Column({ length: 50, nullable: true })
  patternmaker_name: string;

  @Column({ length: 10, default: 'CNY' })
  currency: string; // 工时单价默认 CNY，特殊出口样衣可切币种留痕

  @Column({ length: 20, nullable: true })
  period: string; // 归属账期（如 2026-07，按月合并时填）

  @Column({ type: 'decimal', precision: 15, scale: 4 })
  total_amount: number;

  @Column({ type: 'decimal', precision: 5, scale: 2, nullable: true })
  tax_rate: number;

  @Column({ type: 'decimal', precision: 15, scale: 4, nullable: true })
  tax_amount: number;

  @Column({ length: 100, nullable: true })
  invoice_no: string;

  @Column({ type: 'decimal', precision: 15, scale: 4, nullable: true })
  invoice_amount: number;

  @Column({ type: 'decimal', precision: 15, scale: 4, nullable: true })
  invoice_diff: number;

  @Column({ type: 'text', nullable: true })
  invoice_url: string;

  @Column({ type: 'json', nullable: true })
  invoice_parts: import('@i9/types').PurchaseInvoicePart[] | null;

  @Column({type:'date',nullable:true})
  invoice_date: string;

  // 合并开票组号（2026-10 #135：供应商一张发票开了多张合同的对账单，同组共用发票号）
  @Column({ length: 30, nullable: true })
  invoice_group: string | null;

  @Column({ type: 'tinyint', default: 0 })
  has_invoice: number;

  @Column({ type: 'enum', enum: ReconciliationStatus, default: ReconciliationStatus.DRAFT })
  status: ReconciliationStatus;

  @Column({ type: 'bigint', nullable: true })
  reviewed_by: number | null; // 业务复核人（#178）

  @Column({ type: 'datetime', nullable: true })
  reviewed_at: Date | null;

  @Column({ type: 'bigint', nullable: true })
  confirmed_by: number | null; // 主管审批人（#178；原来不记谁批的）

  @Column({ type: 'datetime', nullable: true })
  confirmed_at: Date;

  @Column({ type: 'varchar', length: 500, nullable: true })
  review_remark: string; // 主管复核批注 / 整单退回原因（补充确认：可逐批批注、整单退回）

  @Column({ type: 'varchar', length: 500, nullable: true })
  business_remark: string | null; // 业务复核备注（#234：复核时说明实发超合同量/差量原因，供主管审批查看）

  @Column({ type: 'varchar', length: 200, nullable: true })
  over_reason: string; // 超发放行原因（对账确认时业务勾选填写留痕,P2#28/补充B3）

  @Column({ type: 'text', nullable: true })
  description: string;

  @Column({ type: 'bigint' })
  created_by: number;

  @Column({ type: 'tinyint', default: 0 })
  deleted: number;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}
