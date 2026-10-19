import { IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

// 预付款挂/换发票（2026-10-19 #170）。列宽与建档同口径（VARCHAR(100) / VARCHAR(1000)）。
// 与付款申请补传发票（AttachPrInvoiceDto）同语义：不传=不改，传空串=清除
export class AttachPrepayInvoiceDto {
  @ApiPropertyOptional({ description: '发票号' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  invoice_no?: string;

  @ApiPropertyOptional({ description: '发票附件，多份逗号分隔' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  invoice_url?: string;
}
