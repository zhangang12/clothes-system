import { ArrayMinSize, ArrayMaxSize, IsArray, IsNumber, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';

/**
 * 合并开票（2026-10 #135 daisy「开票是否可以统一开一张呢」）：
 * 供应商勾几张已对账、待开票的合同，填一张发票，系统把发票记到每张对账单上（同一合并开票组），
 * 再给还没申请付款的对账单合成一张付款申请。
 */
export class MergeInvoiceDto {
  // 兼容旧版按合同勾选入参（每张合同恰有一张待开票对账单）
  @IsOptional()
  @IsArray()
  @ArrayMinSize(2, { message: '合并开票请至少勾选 2 张对账单' })
  @ArrayMaxSize(100)
  @Type(() => Number)
  @IsNumber({}, { each: true })
  contract_ids?: number[];

  // #232/#233：新版按对账单勾选入参，同时支持同合同多张对账单与跨合同多张对账单合并开票
  @IsOptional()
  @IsArray()
  @ArrayMinSize(2, { message: '合并开票请至少勾选 2 张对账单' })
  @ArrayMaxSize(100)
  @Type(() => Number)
  @IsNumber({}, { each: true })
  reconcile_ids?: number[];

  @IsString()
  @MaxLength(100)
  invoice_no: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.01)
  invoice_amount: number;

  @IsOptional()
  @IsString()
  @MaxLength(65535)
  invoice_url?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  remark?: string;
}
