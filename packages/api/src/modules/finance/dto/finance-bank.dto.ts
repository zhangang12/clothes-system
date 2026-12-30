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
import type { FinBankBizKind, FinCounterpartyType } from '@i9/types';

export class ConfirmBankImportRowDto {
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  txDate: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  txTime?: string | null;

  @IsString()
  @MaxLength(100)
  serialNo: string;

  @IsIn(['IN', 'OUT'])
  direction: 'IN' | 'OUT';

  @IsNumber()
  @Min(0.01)
  amount: number;

  @IsOptional()
  @IsNumber()
  balanceAfter?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  counterpartyName?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  counterpartyAccount?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  summary?: string | null;

  @IsIn([
    'TAX_REFUND',
    'FX_SETTLE',
    'INTERNAL_TRANSFER',
    'PAYROLL',
    'LOAN_REPAY',
    'INTEREST',
    'FEE',
    'RECEIPT',
    'PAYMENT',
  ])
  bizKind: FinBankBizKind;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  fxPairKey?: string | null;
}

export class ConfirmBankImportDto {
  @IsInt()
  bankAccountId: number;

  @IsString()
  @MaxLength(255)
  filename: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ConfirmBankImportRowDto)
  rows: ConfirmBankImportRowDto[];
}

export class DispatchBankStatementsDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsInt({ each: true })
  statementIds: number[];

  @IsOptional()
  @IsInt()
  targetUserId?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  remark?: string;
}

export class ReturnBankStatementDto {
  @IsString()
  @MaxLength(300)
  reason: string;
}

export class MatchBankStatementDto {
  @IsString()
  @Matches(/^\d{4,16}$/, { message: '对手科目编码应为纯数字' })
  offsetAccountCode: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  summary?: string;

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
  @IsNumber()
  @Min(0.0001)
  fxRate?: number | null;

  @IsOptional()
  @IsIn(['SETTLEMENT', 'MANUAL', 'NONE'])
  fxRateSource?: 'SETTLEMENT' | 'MANUAL' | 'NONE';

  @IsOptional()
  @IsNumber()
  @Min(0)
  feeOrigAmount?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  feeAccountCode?: string | null;
}
