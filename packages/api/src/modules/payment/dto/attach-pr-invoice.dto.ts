import { IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

// 已批准/已付款的付款申请补传发票（2026-09-24 #155 YSM：「付款后来发票了，咋不能传系统呢」）；10-01 #163 起待审批也可。
// 只动发票号与发票附件两列，列宽与建单同口径（VARCHAR(100) / VARCHAR(500)）。不传=不改，传空串=清除。
export class AttachPrInvoiceDto {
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
}
