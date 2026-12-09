import { Index, Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn } from 'typeorm';
import { ReconcileType, PaymentApprovalStatus } from '@i9/types';

@Entity('payment_request')
@Index('idx_company_id', ['company_id'])
export class PaymentRequest {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint', nullable: true })
  company_id?: number | null;


  @Column({ length: 30, unique: true })
  pr_no: string;

  @Column({ type: 'enum', enum: ReconcileType, default: ReconcileType.CONTRACT })
  type: ReconcileType;

  @Column({ type: 'bigint', nullable: true })
  reconcile_id: number;

  @Column({ type: 'bigint', nullable: true })
  contract_id: number | null;

  @Column({ type: 'bigint' })
  factory_id: number;

  @Column({ type: 'decimal', precision: 15, scale: 4 })
  amount: number;

  @Column({ type: 'decimal', precision: 15, scale: 4, default: 0 })
  prepay_offset: number;

  @Column({ type: 'decimal', precision: 15, scale: 4, nullable: true })
  actual_pay: number;

  // ===== 账期/到期日（设计稿 06 v1.4：账期取合同结算条款；到期日=出货日+账期，临近/逾期高亮）=====
  @Column({ type: 'int', nullable: true })
  account_period_days: number; // 结算账期（合同带入：材料90/加工45，可人工改）

  @Column({ type: 'date', nullable: true })
  due_date: Date; // 到期日 = 出货(最后发货)日 + 账期

  // ===== 分批付款（设计稿 06 v1.1：多次付款自动累计已付/未付，余额=0 整单转已付清）=====
  @Column({ type: 'decimal', precision: 15, scale: 4, default: 0 })
  paid_total: number; // 已付总额（Σ payment_record.amount）

  @Column({ length: 500, nullable: true })
  slip_url: string;

  // #214 银行水单流水号（OCR 预填，人工可改）：付款流水的检索/对账凭证
  @Column({ length: 100, nullable: true })
  bank_serial_no: string | null;

  // 非合同付款的发票（#92 King：「非合同付款可以我们自己上传发票吗？」）。
  // 合同付款的发票挂在对账单上（reconciliation.invoice_no/invoice_url），不重复存这里。
  @Column({ length: 100, nullable: true })
  invoice_no: string;

  @Column({ length: 500, nullable: true })
  invoice_url: string;

  @Column({ length: 100, nullable: true })
  bank_name: string; // 收款银行（无合同付款补字段，P3#40/对账E3）

  @Column({ length: 50, nullable: true })
  bank_account: string; // 收款账号

  // 【宽度须 >= reconciliation.style_no 的 200】建付款申请时从对账单原样带过来，
  // 窄了会 Data too long；截断则「按款号归集」直接失配，等于白做（2026-08-08 King 反馈）
  @Column({ length: 200, nullable: true })
  related_style_no: string; // 相关款号（结算按款号归集：合同付款也带，不再只服务无合同付款）

  @Column({ type: 'bigint', nullable: true })
  paid_by: number;

  @Column({ type: 'datetime', nullable: true })
  slip_uploaded_at: Date;

  @Column({ type: 'enum', enum: PaymentApprovalStatus, default: PaymentApprovalStatus.DRAFT })
  approval_status: PaymentApprovalStatus;

  @Column({ type: 'bigint', nullable: true })
  voided_by: number | null;

  @Column({ type: 'datetime', nullable: true })
  voided_at: Date | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  void_reason: string | null;

  @Column({ type: 'bigint', nullable: true })
  submitted_by: number;

  @Column({ type: 'datetime', nullable: true })
  submitted_at: Date;

  @Column({ type: 'bigint', nullable: true })
  approved_by: number;

  @Column({ type: 'datetime', nullable: true })
  approved_at: Date;

  @Column({ type: 'text', nullable: true })
  reject_reason: string;

  @Column({ type: 'text', nullable: true })
  description: string;

  // ===== 明细行（2026-10 一期 #157）=====
  @Column({ type: 'int', default: 0 })
  pending_line_count: number; // 待审批行数：首次提交=全部行；批准后追加的行另计；>0 进待审批台

  @Column({ type: 'datetime', nullable: true })
  closed_at: Date | null; // 结束本单：之后不能再追加行

  @Column({ type: 'bigint', nullable: true })
  closed_by: number | null;

  @Column({ type: 'bigint' })
  created_by: number;

  @Column({ type: 'tinyint', default: 0 })
  deleted: number;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}
