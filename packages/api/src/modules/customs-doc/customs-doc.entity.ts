import { Index, Entity, PrimaryGeneratedColumn, Column, CreateDateColumn } from 'typeorm';

// #76 第四期 D：清关单据存档——箱单 / 发票 / 装柜计划三份文件 + 生成时的抬头参数快照，能回看
@Entity('customs_doc')
@Index('idx_company_id', ['company_id'])
export class CustomsDoc {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint', nullable: true })
  company_id?: number | null;


  @Column({ length: 100 })
  title: string;

  @Column({ type: 'bigint', nullable: true })
  customer_id: number | null;

  @Column({ length: 500, nullable: true })
  packing_url: string | null;

  @Column({ length: 500, nullable: true })
  invoice_url: string | null;

  @Column({ length: 500, nullable: true })
  loading_url: string | null;

  @Column({ type: 'int', default: 0 })
  total_qty: number;

  @Column({ length: 500, nullable: true })
  po_nos: string | null;

  @Column({ type: 'json', nullable: true })
  snapshot: Record<string, unknown> | null;

  @Column({ type: 'bigint', nullable: true })
  created_by: number | null;

  @Column({ type: 'tinyint', default: 0 })
  deleted: number;

  @CreateDateColumn()
  created_at: Date;
}

@Entity('customs_doc_order')
export class CustomsDocOrder {
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: number;

  @Column({ type: 'bigint' })
  doc_id: number;

  @Column({ type: 'bigint' })
  order_id: number;
}
