import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn } from 'typeorm';

/** 明细行审批状态。首次提交/审批随单头整单走；批准后追加的行（added_after_approval=1）单独审批 */
export enum PrLineStatus {
  DRAFT = 'DRAFT',
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
}

/** 行类型：费用行（无合同付款）/ 对账单行 / 合同货款（未挂对账单的合同付款） */
export enum PrLineType {
  EXPENSE = 'EXPENSE',
  RECONCILE = 'RECONCILE',
  CONTRACT = 'CONTRACT',
}

/**
 * 付款申请明细行（2026-10 一期）。
 * #157 qiao「付款管理里边可以一张表格里边反复添加付款申请吗」：同一收款方每月一笔国际快递费，
 * 想在一张单上每月加一行、付一笔、挂一张发票。单头 amount = 未驳回、未删除的行合计。
 * 也是 #135（多张对账单合成一张付款申请）的底座。
 */
@Entity('payment_request_line')
export class PaymentRequestLine {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  pr_id: number;

  @Column({ type: 'int', default: 1 })
  line_no: number;

  @Column({ length: 20, default: PrLineType.EXPENSE })
  line_type: string;

  @Column({ type: 'bigint', nullable: true })
  reconcile_id: number | null;

  @Column({ length: 200, nullable: true })
  expense_name: string | null;

  @Column({ length: 20, nullable: true })
  period: string | null;

  @Column({ length: 200, nullable: true })
  style_no: string | null;

  @Column({ type: 'decimal', precision: 15, scale: 4 })
  amount: number;

  @Column({ length: 100, nullable: true })
  invoice_no: string | null;

  @Column({ length: 500, nullable: true })
  invoice_url: string | null;

  @Column({ length: 255, nullable: true })
  remark: string | null;

  @Column({ type: 'enum', enum: PrLineStatus, default: PrLineStatus.DRAFT })
  line_status: PrLineStatus;

  @Column({ length: 500, nullable: true })
  reject_reason: string | null;

  @Column({ type: 'tinyint', default: 0 })
  added_after_approval: number;

  @Column({ type: 'bigint' })
  created_by: number;

  @Column({ type: 'bigint', nullable: true })
  approved_by: number | null;

  @Column({ type: 'datetime', nullable: true })
  approved_at: Date | null;

  @Column({ type: 'tinyint', default: 0 })
  deleted: number;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}

/** 单头只有一个金额时（合同付款 / 未按行填的申请），由单头生成那唯一一行。建单、门户开票自动建单共用 */
export function singleLineOf(
  pr: { id: number; type: string; reconcile_id?: number | null; amount: number; description?: string | null; related_style_no?: string | null; created_by: number },
  status: PrLineStatus,
): Partial<PaymentRequestLine> {
  return {
    pr_id: pr.id,
    line_no: 1,
    line_type: pr.reconcile_id ? PrLineType.RECONCILE : (pr.type === 'CONTRACT' ? PrLineType.CONTRACT : PrLineType.EXPENSE),
    reconcile_id: pr.reconcile_id ?? null,
    expense_name: pr.type === 'NO_CONTRACT' ? (String(pr.description ?? '').trim().slice(0, 200) || null) : null,
    style_no: pr.related_style_no ?? null,
    amount: +pr.amount,
    line_status: status,
    created_by: pr.created_by,
  };
}
