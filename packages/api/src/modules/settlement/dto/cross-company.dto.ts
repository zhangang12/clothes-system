import { Matches, ArrayMaxSize, IsArray, IsInt, IsOptional, IsPositive, IsString, MaxLength } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class SyncCrossCompanyDto {
  @ApiPropertyOptional({ description: '可选：按款号补充匹配成本合同' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  style_no?: string;

  @ApiPropertyOptional({ description: '可选：手动勾选补充的成本合同ID', type: [Number] })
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

export class LinkedOrderQueryDto {
  @Type(() => Number) @IsInt() @IsPositive()
  cost_company_id: number;

  @IsOptional() @Type(() => Number) @IsInt() @IsPositive()
  order_id?: number;

  @IsOptional() @IsString() @MaxLength(100)
  keyword?: string;
}

export class CrossCompanyPreviewQueryDto {
  @ApiProperty({ description: '本司订单，或本司出口发票已关联的滔远原订单' })
  @Type(() => Number)
  @IsInt()
  @IsPositive()
  order_id: number;

  @ApiProperty({ description: '成本主体（company_profile.id）' })
  @Type(() => Number)
  @IsInt()
  @IsPositive()
  cost_company_id: number;

  @ApiPropertyOptional({ description: '可选：按款号补充匹配成本合同' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  style_no?: string;

  @ApiPropertyOptional({ description: '可选：手动勾选补充的成本合同ID，逗号分隔' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  @Matches(/^[1-9]\d*(,[1-9]\d*){0,199}$/)
  contract_ids?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  @Matches(/^[1-9]\d*(,[1-9]\d*){0,199}$/)
  internal_factory_ids?: string;
}
