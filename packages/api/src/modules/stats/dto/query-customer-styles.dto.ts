import { IsInt, IsOptional, IsString, Matches, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

// #76 客户 × 款号统计的查询条件
export class QueryCustomerStylesDto {
  @ApiProperty({ description: '客户 id（中间商或直接客户；订单的客户或最终买家是它都算）' })
  @Type(() => Number) @IsInt() @Min(1) customer_id: number;

  @ApiPropertyOptional({ description: '建单日期起 YYYY-MM-DD' })
  @IsOptional() @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: '开始日期格式须为 YYYY-MM-DD' }) start?: string;

  @ApiPropertyOptional({ description: '建单日期止 YYYY-MM-DD（含当天）' })
  @IsOptional() @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: '结束日期格式须为 YYYY-MM-DD' }) end?: string;

  @ApiPropertyOptional({ description: '订单状态，逗号分隔；不传 = 全部' })
  @IsOptional() @IsString() status?: string;
}
