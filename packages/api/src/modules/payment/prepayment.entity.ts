import { Index, Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn } from 'typeorm';

@Entity('prepayment')
@Index('idx_company_id', ['company_id'])
export class Prepayment {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint', nullable: true })
  company_id?: number | null;


  @Column({ type: 'bigint' })
  factory_id: number;

  @Column({ type: 'bigint', nullable: true })
  contract_id: number;

  @Column({ type: 'decimal', precision: 15, scale: 4 })
  amount: number;

  @Column({ type: 'decimal', precision: 15, scale: 4, default: 0 })
  used_amount: number;

  @Column({ type: 'decimal', precision: 15, scale: 4 })
  balance: number;

  @Column({ type: 'date' })
  pay_date: Date;

  @Column({ type: 'text', nullable: true })
  remark: string;

  @Column({ length: 60, nullable: true })
  style_no: string; // 相关款号（预付登记归集，P3#40/补充C2）

  // 银行水单（2026-09-11 #134 qiao：「预付款水单没地方上传」）。预付也是一笔真实付款，
  // 与付款申请一样要留凭证；建档时可带，也可事后挂（attachPrepaySlip，只写这一列）
  @Column({ length: 500, nullable: true })
  slip_url: string;

  // #214 银行水单流水号（OCR 预填，人工可改）；与 slip_url 同源，水单 revision 明细另存
  @Column({ length: 100, nullable: true })
  bank_serial_no: string | null;

  // 供应商对账单（2026-09-20 #145 daisy：「预付款申请单那里需要加一个可以上传对账单的按钮，
  // 对账单有图片也有 excel 格式」）。多份逗号分隔，与其它附件字段同口径
  @Column({ length: 1000, nullable: true })
  statement_url: string;

  // 发票（2026-10-19 #170 qiao：「预付款上传发票在哪边上传」）。只存凭证、不动金额，
  // 也不进发票号查重：预付的票常和后面对账单上的是同一张，查重会把正常的对账拦住
  @Column({ length: 100, nullable: true })
  invoice_no: string;

  @Column({ length: 1000, nullable: true })
  invoice_url: string;

  @Column({ type: 'bigint', nullable: true })
  allocated_by: number | null;

  @Column({ type: 'datetime', nullable: true })
  allocated_at: Date | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  allocation_note: string | null;

  @Column({ type: 'bigint' })
  created_by: number;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}
