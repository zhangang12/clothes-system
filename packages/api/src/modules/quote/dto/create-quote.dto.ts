import {
  IsString, IsOptional, IsInt, IsNumber, IsArray, MaxLength, Min, Max, ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateQuoteItemDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) part?: string;
  @ApiProperty({ example: '32S 全棉府绸' }) @IsString() @MaxLength(100) itemName: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) width?: string;
  // 拉链三件套：样衣→报价→订单→合同 整条链带下去（2026-08-08 供应商合同要按真实版式各自成列）
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(50) puller?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(50) zipperTeeth?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(50) codeBand?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) color?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) supplier?: string;
  // #218 来源样衣材料行 id（从样衣导入时写入，供应商双向同步的精确关联键）
  @ApiPropertyOptional({ description: '来源样衣材料行 id' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) sampleMaterialId?: number | null;
  @ApiPropertyOptional({ example: '米' }) @IsOptional() @IsString() @MaxLength(20) unit?: string;
  @ApiPropertyOptional({ example: 1.2 }) @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) quoteUsage?: number;
  @ApiPropertyOptional({ example: 28.5 }) @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) rmbPrice?: number;
  @ApiPropertyOptional({ example: 3, description: '损耗% 默认3' }) @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100) lossRate?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) remark?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() sortOrder?: number;
}

export class CreateQuoteFeeDto {
  @ApiProperty({ example: '加工费' }) @IsString() @MaxLength(100) feeName: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) rmbPrice?: number;
  @ApiPropertyOptional({ example: 1 }) @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) quoteUsage?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() sortOrder?: number;
}

export class CreateQuoteDto {
  // 可空（2026-08-04）：直接客户没有中间商。service 按 中间商→客户→最终买家 兜底，三者全无才 400
  @ApiPropertyOptional({ description: '中间商客户ID（可空；与 buyerId 至少给一个）' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) middlemanId?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() customerId?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() inquiryDate?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() sampleId?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() buyerId?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) styleNo?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(50) middlemanContact?: string;
  @ApiPropertyOptional({ example: 'USD' }) @IsOptional() @IsString() @MaxLength(5) currency?: string;
  @ApiPropertyOptional({ example: 7.1, description: '汇率 >0' }) @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4 }) @Min(0.0001) exchangeRate?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(50) tradeCountry?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(50) settlementMethod?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(50) priceTerms?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(50) salesperson?: string;
  @ApiPropertyOptional({ example: 0, description: '利润率%' }) @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(99.99,{ message:'利润率应为 0 至 99.99%' }) profitRate?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) quoteQty?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(255) image1?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(255) image2?: string;
  // #161/#162 附件资料（逗号分隔多份 URL，只存档）；空串 = 清空
  @ApiPropertyOptional({ description: '附件资料 URL，逗号分隔多份（只存档）' }) @IsOptional() @IsString() @MaxLength(3000) attachments?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() totalRemark?: string;

  @ApiPropertyOptional({ type: [CreateQuoteItemDto] })
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => CreateQuoteItemDto)
  items?: CreateQuoteItemDto[];

  @ApiPropertyOptional({ type: [CreateQuoteFeeDto] })
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => CreateQuoteFeeDto)
  fees?: CreateQuoteFeeDto[];
}
