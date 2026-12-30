import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ReviseContractMaterialDto {
  @ApiPropertyOptional({ description: '原合同明细行 ID（不传表示变更中新增行）' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  id?: number;

  @ApiProperty({ description: '品名' })
  @IsString()
  @IsNotEmpty({ message: '明细品名不能为空' })
  @MaxLength(100)
  item_name: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) spec?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(50) puller?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(50) zipper_teeth?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(50) code_band?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20) unit?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) color?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) size?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(50) style_no?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() delivery_date?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) photo_url?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20) qty_source?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) remark?: string;

  @ApiProperty({ description: '变更后单价' })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  unit_price: number;

  @ApiProperty({ description: '变更后数量（必须大于 0）' })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.0001, { message: '明细数量必须大于 0' })
  qty: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  sort_order?: number;
}

export class CreateContractRevisionDto {
  @ApiProperty({ description: '变更原因（必填，最多 300 字）' })
  @IsString()
  @IsNotEmpty({ message: '请填写合同变更原因' })
  @MaxLength(300)
  reason: string;

  @ApiPropertyOptional({ description: '是否同步按新单价重算尚未对账的发货批次（默认 true）', default: true })
  @IsOptional()
  @IsBoolean()
  sync_unreconciled_shipments?: boolean;

  @ApiProperty({ type: [ReviseContractMaterialDto], description: '变更后的完整合同明细列表' })
  @IsArray()
  @ArrayMinSize(1, { message: '合同明细不能为空' })
  @ValidateNested({ each: true })
  @Type(() => ReviseContractMaterialDto)
  materials: ReviseContractMaterialDto[];
}

export class ReviewContractRevisionDto {
  @ApiPropertyOptional({ description: '主管审批说明或驳回原因（驳回时必填）' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  remark?: string;
}
