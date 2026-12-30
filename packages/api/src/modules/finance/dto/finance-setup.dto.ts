import {
  IsArray, IsIn, IsNumber, IsOptional, IsString, Matches, MaxLength, Min, ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import type { FinAccountCategory, FinAuxType, FinBankParserFormat, FinNormalDir } from '@i9/types';

export class CreateFinAccountDto {
  @IsString()
  @Matches(/^\d{6,12}$/, { message: '科目编码须为 6～12 位纯数字' })
  code: string;

  @IsString()
  @MaxLength(80)
  name: string;

  @IsString()
  @Matches(/^\d{4,10}$/, { message: '上级科目编码须为 4～10 位纯数字' })
  parentCode: string;

  @IsIn(['ASSET', 'LIABILITY', 'EQUITY', 'PL'])
  category: FinAccountCategory;

  @IsIn(['DEBIT', 'CREDIT'])
  normalDir: FinNormalDir;

  @IsOptional()
  @IsIn(['NONE', 'BANK', 'CUSTOMER', 'SUPPLIER', 'EMPLOYEE'])
  auxType?: FinAuxType;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  currencyMode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  remark?: string;
}

export class CreateFinBankAccountDto {
  @IsString()
  @Matches(/^1002\d{4}$/, { message: '银行末级科目代码须为 1002 开头的 8 位纯数字' })
  accountCode: string;

  @IsString()
  @MaxLength(100)
  bankName: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  accountNo?: string;

  @IsIn(['CNY', 'USD', 'EUR', 'GBP', 'HKD', 'JPY'])
  currency: string;

  @IsIn(['NJCB', 'CMBC', 'NBCB', 'GENERIC'])
  parserFormat: FinBankParserFormat;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  purpose?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  openingBalance?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  openingRate?: number;
}

export class UpdateFinBankAccountDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  bankName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  accountNo?: string;

  @IsOptional()
  @IsIn(['NJCB', 'CMBC', 'NBCB', 'GENERIC'])
  parserFormat?: FinBankParserFormat;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  purpose?: string;

  @IsOptional()
  @IsIn([0, 1])
  enabled?: number;
}

export class OpeningBalanceLineDto {
  @IsString()
  @Matches(/^\d{4,12}$/)
  accountCode: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  bankAccountId?: number | null;

  @IsOptional()
  @IsIn(['NONE', 'CUSTOMER', 'SUPPLIER', 'EMPLOYEE'])
  counterpartyType?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  counterpartyId?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  counterpartyName?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(3)
  currency?: string;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  origDebit: number;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  origCredit: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  openRate?: number | null;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  debit: number;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  credit: number;
}

export class SaveOpeningBalancesDto {
  @IsString()
  @Matches(/^\d{4}-\d{2}$/, { message: '会计期间格式须为 YYYY-MM' })
  period: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OpeningBalanceLineDto)
  items: OpeningBalanceLineDto[];
}
