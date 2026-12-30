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
import type { FinReimbZone } from '@i9/types';

export class ReimbItemInputDto {
  @IsOptional()
  @IsInt()
  id?: number;

  @IsIn(['TRAVEL', 'EXPENSE'])
  zone: FinReimbZone;

  @IsString()
  @MaxLength(40)
  category: string;

  @IsString()
  @Matches(/^\d{4,16}$/)
  accountCode: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  routeOrDesc?: string | null;

  @IsOptional()
  @IsIn([0, 1])
  isTaxExemptSubsidy?: number;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  invoiceNo?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  invoiceDate?: string | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  faceAmount?: number;

  @IsNumber()
  @Min(0.01)
  claimAmount: number;
}

export class SaveReimbursementDto {
  @IsOptional()
  @IsString()
  @MaxLength(60)
  department?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  tripStart?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  tripEnd?: string | null;

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  submitDate?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  travelDays?: number;

  @IsArray()
  @ArrayMinSize(1, { message: '报销单至少包含一条费用明细' })
  @ValidateNested({ each: true })
  @Type(() => ReimbItemInputDto)
  items: ReimbItemInputDto[];
}

export class RejectReimbursementDto {
  @IsString()
  @MaxLength(200)
  reason: string;
}

export class PayMatchReimbursementDto {
  @IsInt()
  bankStatementId: number;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  summary?: string;
}
