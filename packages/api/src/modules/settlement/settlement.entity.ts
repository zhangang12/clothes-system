import { Index, Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn } from 'typeorm';
import { SettlementStatus } from '@i9/types';

@Entity('settlement')
@Index('idx_company_id', ['company_id'])
export class Settlement {
  @Column({ type: 'json', nullable: true, select: false, insert: false, update: false })
  cost_sheet_edits: Record<string, unknown>;

  @Column({ type: 'json', nullable: true, select: false, insert: false, update: false })
  material_estimates: Record<string, unknown>;

  @Column({ type: 'json', nullable: true, select: false, insert: false, update: false })
  material_snapshot: Record<string, unknown>;

  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'bigint', nullable: true })
  company_id?: number | null;

  /** 结算范围：SINGLE=单主体（默认） / CROSS_COMPANY=跨公司合并（出口主体+成本主体） */
  @Column({ length: 20, default: 'SINGLE' })
  settlement_scope: string;

  /** 跨公司合并结算的成本主体（company_profile.id）；单主体为空 */
  @Column({ type: 'bigint', nullable: true })
  cost_company_id: number | null;

  @Column({ type: 'json', nullable: true })
  cross_options?: {
    styleNo?: string;
    contractIds?: number[];
    internalFactoryIds?: number[];
    domestic?: {
      amount_cny: number;
      complete: boolean;
      mixed: boolean;
      invoice_count: number;
      issue?: string;
      direct_contracts: string[];
    };
    conversion?: { usd: number; rate: number; cny: number };
  } | null;

  @Column({ length: 30, unique: true })
  settlement_no: string;

  @Column()
  order_id: number;

  @Column({ length: 60, nullable: true })
  style_no?: string; // 款号（核算口径，来自订单）

  @Column({ length: 200, nullable: true })
  style_name?: string; // 品名（建单时从订单带出，结算稿A/P2#26）

  @Column({ type: 'int', default: 0 })
  order_qty: number; // 订单数量（建单时从订单带出，与出货件数对照）

  @Column({ type: 'int', default: 0 })
  shipped_qty: number; // 出货件数（汇总自船务 order_shipment；圈定批次时=所选批次合计）

  @Column({ length: 255, nullable: true })
  shipment_ids?: string; // 圈定的出货批ID(逗号分隔;空=全量累计)——Q18 分批结算

  @Column({ length: 5, default: 'CNY' })
  currency: string;

  @Column({ type: 'decimal', precision: 10, scale: 4, nullable: true })
  exchange_rate?: number; // 结算汇率

  @Column({ type: 'enum', enum: SettlementStatus, default: SettlementStatus.DRAFT })
  status: SettlementStatus;

  // ── 成本明细（对账付款汇总）──
  @Column({ type: 'decimal', precision: 15, scale: 4, default: 0 })
  goods_amount_tax: number; // 总货款(含税)

  @Column({ type: 'decimal', precision: 15, scale: 4, default: 0 })
  goods_amount_extax: number; // 总货款(不含税)=含税÷1.13（无票行按含税全额）

  @Column({ type: 'decimal', precision: 15, scale: 4, nullable: true })
  cost_per_unit_tax?: number; // 成本单价(含税)=总货款含税÷出货件数

  @Column({ type: 'decimal', precision: 15, scale: 4, nullable: true })
  cost_per_unit_extax?: number; // 成本单价(不含税)

  // ── 财务收汇 ──
  @Column({ type: 'decimal', precision: 15, scale: 4, default: 0 })
  invoice_amount_usd: number; // 发票金额(USD)

  @Column({ type: 'decimal', precision: 15, scale: 4, default: 0 })
  receipt_usd: number; // 实际收汇金额(USD)

  @Column({ type: 'decimal', precision: 15, scale: 4, nullable: true })
  usd_unit_price?: number; // 美金单价=发票金额÷出货件数

  // ── 期间费用（进净利扣减）──
  @Column({ type: 'decimal', precision: 15, scale: 4, default: 0 })
  freight_fee: number; // 运杂费

  @Column({ type: 'decimal', precision: 15, scale: 4, default: 0 })
  express_fee: number; // 快邮费（国际+国内）

  @Column({ type: 'decimal', precision: 15, scale: 4, default: 0 })
  sample_fee: number; // 打样费

  @Column({ type: 'decimal', precision: 15, scale: 4, default: 0 })
  other_fee: number; // 其它费用

  // ── 毛利对比（自动）──
  @Column({ type: 'decimal', precision: 15, scale: 4, default: 0 })
  settle_amount: number; // 结算金额(RMB)=实际收汇×结算汇率

  @Column({ type: 'decimal', precision: 15, scale: 4, default: 0 })
  finance_fee: number; // 财务及管理费=结算金额×7%

  @Column({ type: 'decimal', precision: 15, scale: 4, default: 0 })
  gross_profit: number; // 毛利=结算金额−总货款不含税

  @Column({ type: 'decimal', precision: 8, scale: 2, nullable: true })
  gross_margin?: number; // 毛利率%

  @Column({ type: 'decimal', precision: 10, scale: 4, nullable: true })
  breakeven_rate_tax?: number; // 保本汇率(含税)=成本单价含税÷美金单价

  @Column({ type: 'decimal', precision: 10, scale: 4, nullable: true })
  breakeven_rate_extax?: number; // 保本汇率(不含税)

  @Column({ type: 'decimal', precision: 15, scale: 4, default: 0 })
  unpaid_goods_tax: number; // 已确认未付对账金额(含税)——不计入总货款，灰显「未付·不计入」

  @Column({ type: 'int', default: 0 })
  unpaid_count: number; // 已确认未付对账笔数

  @Column({ type: 'tinyint', default: 0 })
  profit_ready: number; // 1=收汇与汇率齐备，毛利/净利可信（缺值不出误导性负毛利）

  @Column({ type: 'tinyint', default: 0 })
  needs_recalc: number; // 1=已确认后上游(对账/付款)变更,待重算(软锁提示,P2#22)

  @Column({ type: 'decimal', precision: 15, scale: 4, default: 0 })
  tax_refund: number; // 出口退税（可退税不含税采购额×退税率，自动测算）

  @Column({ type: 'decimal', precision: 15, scale: 4, nullable: true }) refund_estimate: number | null;
  @Column({ type: 'decimal', precision: 15, scale: 4, nullable: true }) final_profit: number | null;
  @Column({ type: 'bigint', nullable: true }) profit_reviewed_by: number | null;
  @Column({ type: 'datetime', nullable: true }) profit_reviewed_at: Date | null;

  @Column({ length: 20, default: 'ESTIMATED' })
  refund_status: string; // 退税状态：ESTIMATED 预估 / RECEIVED 到账

  @Column({ length: 100, nullable: true })
  customer_name: string; // 中间商客户（利润按客户维度汇总用，创建时从订单带出）

  @Column({ type: 'decimal', precision: 15, scale: 4, default: 0 })
  net_profit: number; // 净利(含退税)=净利+退税

  @Column({ type: 'decimal', precision: 15, scale: 4, default: 0 })
  net_profit_ex_refund: number; // 净利(不含退税)=毛利−期间费用−财务费

  // ── 兼容旧列（revenue=结算金额, total_cost=总货款含税, cost_per_unit=不含税成本单价）──
  @Column({ type: 'decimal', precision: 15, scale: 4, default: 0 })
  revenue: number;

  @Column({ type: 'decimal', precision: 15, scale: 4, default: 0 })
  total_cost: number;

  @Column({ type: 'decimal', precision: 15, scale: 4, nullable: true })
  cost_per_unit?: number;

  @Column({ nullable: true })
  description?: string;

  @Column({ nullable: true })
  created_by?: number;

  @Column({ nullable: true, type: 'datetime' })
  confirmed_at?: Date;

  @Column({ type: 'tinyint', default: 0 })
  deleted: number;

  @CreateDateColumn()
  created_at: Date;

  @UpdateDateColumn()
  updated_at: Date;
}
