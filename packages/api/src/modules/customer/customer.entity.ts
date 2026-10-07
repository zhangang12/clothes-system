import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn } from 'typeorm';
import { CustomerGrade, CustomerType } from '@i9/types';

@Entity('customer')
export class Customer {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ length: 20, unique: true })
  customer_no: string;

  @Column({ length: 100 })
  name: string;

  @Column({ length: 50, nullable: true })
  short_name: string;

  @Column({ type: 'enum', enum: CustomerType, default: CustomerType.MIDDLEMAN })
  type: CustomerType;

  // 关联中间商（可空：直接客户没有中间商；存中间商客户ID逗号串）
  @Column({ length: 200, nullable: true })
  related_middleman: string;

  @Column({ length: 50, nullable: true })
  trade_country: string;

  @Column({ length: 50, nullable: true })
  country_region: string;

  @Column({ length: 50, nullable: true })
  city: string;

  @Column({ length: 200, nullable: true })
  homepage: string;

  @Column({ length: 200, nullable: true })
  address: string;

  @Column({ length: 50, nullable: true })
  price_terms: string;

  @Column({ length: 50, nullable: true })
  settlement_method: string;

  @Column({ type: 'enum', enum: CustomerGrade, nullable: true })
  grade: CustomerGrade;

  @Column({ length: 20, nullable: true })
  cooperation_level: string;

  @Column({ length: 50, nullable: true })
  customer_source: string;

  @Column({ type: 'int', nullable: true })
  payment_days: number;

  @Column({ length: 200, nullable: true })
  business_scope: string;

  @Column({ length: 50, nullable: true })
  salesperson: string;

  @Column({ type: 'date', nullable: true })
  develop_date: string;

  @Column({ length: 100, nullable: true })
  spare1: string;

  @Column({ length: 100, nullable: true })
  spare2: string;

  @Column({ length: 100, nullable: true })
  spare3: string;

  @Column({ type: 'text', nullable: true })
  delivery_address: string;

  @Column({ type: 'text', nullable: true })
  front_mark: string;

  @Column({ type: 'text', nullable: true })
  side_mark: string;

  @Column({ type: 'text', nullable: true })
  inner_box_text: string;

  @Column({ type: 'text', nullable: true })
  customer_remark: string;

  @Column({ length: 5, default: 'USD' })
  currency: string;

  @Column({ type: 'tinyint', default: 1 })
  status: number;

  @Column({ type: 'text', nullable: true })
  remark: string;

  // ===== #76 qiao：报关/清关单据要用的抬头资料（她的客户名单里有巴西 CNPJ、乌拉圭 RUT、阿根廷 CUIT）=====
  @Column({ length: 200, nullable: true })
  legal_name: string; // 英文全称（单据抬头；name 常是简称，如 BDS）

  @Column({ type: 'text', nullable: true })
  legal_address: string; // 英文正式地址（多行）

  @Column({ length: 100, nullable: true })
  tax_id: string; // 税号，带前缀原样填（CNPJ 17.574.231/0029-02）

  @Column({ type: 'text', nullable: true })
  consignee: string; // CONSIGNEE（多行）

  @Column({ type: 'text', nullable: true })
  notify_party: string; // NOTIFY PARTY（多行）

  // #76：客人 PO 的列对应（每家 PO 格式不同，第一次导入时人工指定，之后同一客户自动认出）。
  // 存表头文字而不是列号：客人改版挪了列也照样认得出。结构见 customer.service.savePoMapping
  @Column({ type: 'json', nullable: true })
  po_mapping: Record<string, unknown> | null;

  @Column({ type: 'decimal', precision: 5, scale: 2, nullable: true })
  commission_rate: number; // 中间商默认佣金率%（建单带出，P3#36/ORD B8）

  @Column({ type: 'bigint', nullable: true })
  created_by: number;

  @Column({ type: 'tinyint', default: 0 })
  deleted: number;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}
