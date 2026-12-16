import { IsBoolean, IsInt, IsPositive, IsNumber, IsOptional, IsString, IsArray, ValidateNested, ArrayMaxSize, IsIn, Min, Max, MaxLength } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateCostLineDto {
  @ApiProperty({ description: '成本项名称（材料/加工/货代等，来自对账付款）' })
  @IsString()
  cost_name: string;

  @ApiProperty({ description: '含税金额' })
  @IsNumber()
  @IsPositive()
  amount: number;

  @ApiPropertyOptional({ description: '是否有票 1/0（无票按含税全额进不含税，防毛利虚高）', default: 1 })
  @IsOptional()
  @IsIn([0, 1])
  has_invoice?: number;

  // B136 同类：税率 0~100，-100 会除以 0
  @ApiPropertyOptional({ description: '该行税率%（有票按此换不含税，缺省13；0~100）', default: 13 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  tax_rate?: number;
}

export class MaterialEstimateDto {
  @Type(() => Number) @IsInt() @IsPositive() material_id: number;
  @IsOptional() @IsNumber() @Min(0) @Max(99999999999) amount?: number;
  @IsOptional() @IsString() @MaxLength(200) basis?: string;
  @IsOptional() @IsNumber() @Min(0) @Max(100) tax_rate?: number;
}

export class SheetRowDto {
  @IsString() @MaxLength(80) key: string;
  @IsOptional() @IsString() @MaxLength(100) name?: string;
  @IsOptional() @IsNumber({maxDecimalPlaces:4}) @Min(0) @Max(99999999999) usage?: number;
  @IsOptional() @IsNumber({maxDecimalPlaces:4}) @Min(0) @Max(99999999999) ordered?: number;
  @IsOptional() @IsNumber({maxDecimalPlaces:4}) @Min(0) @Max(99999999999) shipped?: number;
  @IsOptional() @IsNumber({maxDecimalPlaces:4}) @Min(0) @Max(99999999999) price?: number;
  @IsOptional() @IsNumber({maxDecimalPlaces:4}) @Min(-99999999999) @Max(99999999999) amount?: number;
  @IsOptional() @IsString() @MaxLength(150) supplier?: string;
}
export class CostSheetDto {
  @IsInt() @Min(0) revision: number;
  @IsOptional() @IsInt() @Min(0) @Max(999999999) shipped_qty?: number;
  @IsArray() @ArrayMaxSize(3000) @ValidateNested({each:true}) @Type(() => SheetRowDto) rows: SheetRowDto[];
}

export class CreateSettlementDto {
  @IsOptional() @IsBoolean() sync_invoice?: boolean;
  @IsOptional() @ValidateNested() @Type(() => CostSheetDto) cost_sheet?: CostSheetDto;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => MaterialEstimateDto)
  material_estimates?: MaterialEstimateDto[];

  // 币种（#90 King：「结算里面的货币符号能选一下吗」）。不传时沿用订单币种，与既有行为一致。
  // 注：invoice_amount_usd / receipt_usd 这两个列名带 usd 是历史命名，存的是**本单币种**的金额，
  // 界面按 currency 显示对应符号；改列名要动表结构，收益不抵风险，故只改显示。
  @ApiPropertyOptional({ description: '结算币种，默认取订单币种' })
  @IsOptional()
  @IsString()
  @MaxLength(5)
  currency?: string;

  @ApiProperty({ description: '订单ID（带出款号/出货件数）' })
  // 订单下拉的值来自列表接口，mysql2 出 BIGINT 是字符串 "123"：不转就 400（8-12 King「新建结算单连点两次 400」即此）。
  // 普通外键列，转数字安全（不参与 TypeORM 主键判定）
  @Type(() => Number)
  @IsInt()
  @IsPositive()
  order_id: number;

  @ApiPropertyOptional({ description: '成本明细（对账付款汇总，含税）；给出则总货款含税=各行合计' })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateCostLineDto)
  costs?: CreateCostLineDto[];

  @ApiPropertyOptional({ description: '总货款(含税)——未提供 costs 明细时直接给汇总值', default: 0 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  goods_amount_tax?: number;

  @ApiPropertyOptional({ description: '发票金额(USD)——用于算美金单价/保本汇率', default: 0 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  invoice_amount_usd?: number;

  @ApiPropertyOptional({ description: '实际收汇金额(USD)——结算金额=收汇×汇率', default: 0 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  receipt_usd?: number;

  @ApiPropertyOptional({ description: '结算汇率（草稿可空，收汇后填）' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  exchange_rate?: number;

  @ApiPropertyOptional({ description: '运杂费（进净利扣减）', default: 0 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  freight_fee?: number;

  @ApiPropertyOptional({ description: '快邮费（国际+国内，进净利扣减）', default: 0 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  express_fee?: number;

  @ApiPropertyOptional({ description: '打样费（进净利扣减）', default: 0 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  sample_fee?: number;

  @ApiPropertyOptional({ description: '其它费用（进净利扣减）', default: 0 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  other_fee?: number;

  @ApiPropertyOptional({ description: '出口退税（含退税净利=净利+退税）', default: 0 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  tax_refund?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  // Q18 分批结算:圈定出货批(每批出货+对应收汇各出一次毛利);空=全量累计
  @ApiPropertyOptional({ description: '圈定出货批ID列表(分批结算)', type: [Number] })
  @IsOptional()
  @IsArray()
  shipment_ids?: number[];

  @ApiPropertyOptional({ description: '结算模式：SINGLE 单主体（默认）/ CROSS_COMPANY 跨公司合并' })
  @IsOptional()
  @IsIn(['SINGLE', 'CROSS_COMPANY'])
  settlement_scope?: 'SINGLE' | 'CROSS_COMPANY';

  @ApiPropertyOptional({ description: '跨公司合并结算的成本主体（company_profile.id）' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsPositive()
  cost_company_id?: number;

  @ApiPropertyOptional({ description: '跨公司合并结算可选：按款号补充匹配成本合同' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  cross_style_no?: string;

  @ApiPropertyOptional({ description: '跨公司合并结算可选：手动勾选补充的成本合同ID', type: [Number] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsInt({ each: true })
  @IsPositive({ each: true })
  manual_contract_ids?: number[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsInt({ each: true })
  @IsPositive({ each: true })
  internal_factory_ids?: number[];
}
