import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import type { FinCounterpartyType } from '@i9/types';

export class VoucherLineInputDto {
  @IsString()
  @MaxLength(160)
  summary: string;

  @IsString()
  @Matches(/^\d{4,16}$/, { message: '科目编码应为纯数字' })
  accountCode: string;

  @IsOptional()
  @IsInt()
  bankAccountId?: number | null;

  @IsOptional()
  @IsIn(['NONE', 'CUSTOMER', 'SUPPLIER', 'EMPLOYEE'])
  counterpartyType?: FinCounterpartyType;

  @IsOptional()
  @IsInt()
  counterpartyId?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  counterpartyName?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(3)
  currency?: string;

  @IsOptional()
  @IsNumber()
  origAmount?: number;

  @IsOptional()
  @IsNumber()
  exchangeRate?: number | null;

  @IsNumber()
  debit: number;

  @IsNumber()
  credit: number;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  cashFlowCode?: string | null;
}

export class CreateVoucherDto {
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: '凭证日期格式应为 YYYY-MM-DD' })
  voucherDate: string;

  @IsOptional()
  @IsString()
  @MaxLength(8)
  voucherWord?: string;

  @IsString()
  @MaxLength(160)
  memo: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  attachmentCount?: number;

  @IsArray()
  @ArrayMinSize(2, { message: '记账凭证至少包含两条分录行' })
  @ValidateNested({ each: true })
  @Type(() => VoucherLineInputDto)
  lines: VoucherLineInputDto[];
}

export class UpdateVoucherDto {
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: '凭证日期格式应为 YYYY-MM-DD' })
  voucherDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  memo?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  attachmentCount?: number;

  @IsArray()
  @ArrayMinSize(2, { message: '记账凭证至少包含两条分录行' })
  @ValidateNested({ each: true })
  @Type(() => VoucherLineInputDto)
  lines: VoucherLineInputDto[];
}

export class BatchPostVouchersDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsInt({ each: true })
  ids: number[];
}

export class ReverseVoucherDto {
  @IsString()
  @MaxLength(200)
  reason: string;
}
