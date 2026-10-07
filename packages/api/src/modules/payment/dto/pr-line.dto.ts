import { IsNumber, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** 付款申请费用明细行（#157）：建单/改草稿时按行填，批准后「追加一行」也用它 */
export class PrLineDto {
  @ApiProperty({ description: '费用名称，如 国际快递费' })
  @IsString()
  @MaxLength(200)
  expense_name: string;

  @ApiPropertyOptional({ description: '费用所属月份，如 2026-07' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  period?: string;

  @ApiPropertyOptional({ description: '相关款号' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  style_no?: string;

  @ApiProperty({ description: '本行金额' })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.01)
  amount: number;

  @ApiPropertyOptional({ description: '发票号' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  invoice_no?: string;

  @ApiPropertyOptional({ description: '发票附件，多份逗号分隔' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  invoice_url?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  remark?: string;
}

/** 给某一行传/换发票（不动金额与状态）。不传=不改，传空串=清除 */
export class AttachLineInvoiceDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) invoice_no?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) invoice_url?: string;
}

/** #135 合并付款：挑一张对账单、本次申请多少（默认填剩余未申请额） */
export class ReconcileLineDto {
  @ApiProperty({ description: '对账单 id' })
  @Type(() => Number)
  @IsNumber()
  reconcile_id: number;

  @ApiProperty({ description: '本次申请金额' })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.01)
  amount: number;
}
