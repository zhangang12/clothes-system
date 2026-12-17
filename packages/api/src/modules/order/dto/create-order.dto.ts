import { ValidPoPricing } from '../order-po-pricing';
import { ORDER_SPLIT_MODES } from '@i9/types';
import {
  IsString, IsOptional, IsInt, IsNumber, IsArray, IsDateString,
  MaxLength, Min, ValidateNested, IsIn, IsObject, Validate, ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';
import { IsIdLike } from '../../../common/validators/is-id-like';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateOrderMaterialDto {
  @ApiPropertyOptional({ description: '已有行ID：编辑时回传则原地更新，行ID保持不变（合同侧行级关联依赖它）；不传=新增行' })
  @IsOptional()
  @IsIdLike() // 别改回 @Type(Number)+@IsInt：转成数字后 TypeORM 认不出老行，INSERT 撞主键 500（见 is-id-like.ts）
  id?: number | string;

  @ApiProperty()
  @IsString()
  @MaxLength(100)
  item_name: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) part?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(50) width?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) color?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) composition?: string;
  // 拉链三件套（报价带入，可在用料核算里改）
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(50) puller?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(50) zipper_teeth?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(50) code_band?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) supplier?: string;
  @ApiPropertyOptional({ description: 'NONE/BY_SIZE/BY_COLOR/BY_BOTH/PER_COLOR(按色单行)' }) @IsOptional() @IsIn(ORDER_SPLIT_MODES) split_mode?: string;
  @ApiPropertyOptional({ description: '各码尺寸（仅 BY_SIZE）：{"S":"50","M":"52"}，空=各码同尺寸' }) @IsOptional() @IsObject() size_specs?: Record<string, string>;
  @ApiPropertyOptional({ description: '最终采购量来源，0 自动，1 手填' })
  @IsOptional() @IsIn([0, 1]) final_purchase_manual?: number;
  @ApiPropertyOptional({ description: '手填时必填最终采购量，最多四位小数' })
  @ValidateIf((m, v) => m.final_purchase_manual === 1 || v != null)
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) final_purchase?: number;
  @ApiPropertyOptional({ description: '行内取整覆盖 1=强制取整/0=不取整（缺省按单位自动）' }) @IsOptional() @Type(() => Number) @IsIn([0, 1]) round_up?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(20)
  unit?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  net_usage?: number;

  @ApiPropertyOptional({ example: 5 })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  loss_rate?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  unit_price?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  sort_order?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  quote_item_id?: number;
}

export class CreateOrderDto {
  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  customer_id: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  // 与列宽 varchar(255) 一致。原来写 50：生产有订单的客户 PO 是一长串 PO 号（最长 153 字），
  // 9-21 更新接口接上校验后这些订单一保存就 400（2026-09-22 真库往返测试发现，尚无人撞到）
  @MaxLength(255)
  customer_po?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  bds_order_no?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  quote_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  style_name?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) style_no?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() buyer_id?: number;
  @ApiPropertyOptional({ example: 0, description: '佣金%' }) @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) commission_rate?: number;
  @ApiPropertyOptional({ description: '生产工厂ID' }) @IsOptional() @Type(() => Number) @IsInt() factory_id?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(50) salesperson?: string;
  @ApiPropertyOptional({ description: '整单核算模式 NONE/BY_SIZE/BY_COLOR/BY_BOTH' }) @IsOptional() @IsIn(ORDER_SPLIT_MODES) split_mode?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() att_artwork?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() att_sizechart?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() att_board?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() att_packing?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() att_filling?: string;
  @ApiPropertyOptional({ description: '客人 PO 原件（逗号分隔多份，#76）' }) @IsOptional() @IsString() att_po?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  delivery_date?: string;

  @ApiProperty({ example: 0 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  qty_total: number;

  @ApiPropertyOptional({ example: 'USD' })
  @IsOptional()
  @IsString()
  @MaxLength(5)
  currency?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  unit_price?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  remark?: string;

  @ApiPropertyOptional({ type: [CreateOrderMaterialDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateOrderMaterialDto)
  materials?: CreateOrderMaterialDto[];

  @ApiPropertyOptional({ description: '尺码矩阵 JSON' })
  @IsOptional()
  @IsObject()
  @Validate(ValidPoPricing)
  matrix_data?: Record<string, unknown>;
}

export class AddShipmentDto {
  @ApiProperty()
  @IsDateString()
  shipment_date: string;

  @ApiProperty()
  @IsInt()
  @Min(1)
  qty: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  cartons?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  tracking_no?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  remark?: string;
}
