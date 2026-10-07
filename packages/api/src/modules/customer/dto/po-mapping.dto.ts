import { ArrayMaxSize, IsArray, IsIn, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * #76 客人 PO 的列对应（每家客人 PO 格式不同：第一次导入时人工指定，之后同一客户自动认出）。
 * 存的是**表头文字**，不是列号——客人改版挪了列也照样认得出。
 *  - long：一行一个尺码（有「尺码」列和「数量」列）；
 *  - wide：尺码横排在表头上（S / M / L … 各一列，格子里是件数），sizeHeaders 记下哪些列头是尺码。
 */
export const PO_FIELDS = ['poNo', 'style', 'styleName', 'color', 'article', 'size', 'qty', 'price', 'destination'] as const;
export type PoField = typeof PO_FIELDS[number];

export class SavePoMappingDto {
  @ApiProperty({ enum: ['long', 'wide'] })
  @IsIn(['long', 'wide']) layout: 'long' | 'wide';

  @ApiProperty({ description: '字段 → 表头文字，如 { style: "Style Code", color: "Colour" }' })
  @IsObject() cols: Record<string, string>;

  @ApiPropertyOptional({ description: 'wide 布局下哪些列头是尺码' })
  @IsOptional() @IsArray() @ArrayMaxSize(80)
  @IsString({ each: true }) @MaxLength(100, { each: true })
  sizeHeaders?: string[];
}
