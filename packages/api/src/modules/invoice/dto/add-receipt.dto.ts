import { IsIn, IsNumber, IsOptional, IsPositive, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { DATE_STR_RE } from './create-export-invoice.dto';

export class ReceiptConversionDto {
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4 }) @IsPositive() @Max(99999999999.9999)
  conversion_amount?: number | null;

  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4 }) @IsPositive() @Max(999999.9999)
  conversion_rate?: number | null;

  @IsOptional() @Matches(DATE_STR_RE, { message: '结汇日期格式须为 YYYY-MM-DD' })
  conversion_date?: string | null;

  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(9999999999999.99)
  available_cny?: number | null;
}

// 逐笔收汇登记（B006/B127：此前 @Body() dto: any，日期/金额零校验，非法日期写 DATE 列 500）。
// 字段对齐前端 ExportInvoiceView.receiptForm：exchange_rate / slip_url 为空时前端不发，remark 可为空串
export class AddReceiptDto extends ReceiptConversionDto {
  @IsOptional() @IsIn(['GENERAL', 'DEPOSIT', 'BALANCE'])
  receipt_type?: 'GENERAL' | 'DEPOSIT' | 'BALANCE';

  @Type(() => Number)
  @IsNumber()
  @Max(99999999999.9999)
  @IsPositive({ message: '收汇金额须大于 0' })
  amount: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Max(999999.9999)
  @IsPositive({ message: '汇率须大于 0' }) // B136 同类：无下限的比率字段
  exchange_rate?: number;

  @IsString({ message: '请选择收汇日期' })
  @Matches(DATE_STR_RE, { message: '收汇日期格式须为 YYYY-MM-DD' })
  receipt_date: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  slip_url?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  remark?: string;
}
