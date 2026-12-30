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
  ValidateNested,
} from 'class-validator';

export class ConfirmRefundSheetRowDto {
  @IsIn(['SPECIAL', 'CUSTOMS'])
  kind: 'SPECIAL' | 'CUSTOMS';

  @IsString()
  @MaxLength(40)
  invoiceNo: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  invoiceCode?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  paperNo?: string | null;

  @IsOptional()
  @IsString()
  issueDate?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  sellerTaxNo?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  sellerName?: string | null;

  @IsNumber()
  amount: number;

  @IsNumber()
  taxAmount: number;

  @IsString()
  @MaxLength(20)
  invoiceStatus: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  riskLevel?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  riskStatus?: string | null;
}

export class ConfirmRefundSheetDto {
  @IsString()
  @Matches(/^\d{4}-\d{2}$/)
  period: string;

  @IsString()
  @MaxLength(255)
  filename: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ConfirmRefundSheetRowDto)
  rows: ConfirmRefundSheetRowDto[];
}

export class MatchRefundBatchCashDto {
  @IsInt()
  bankStatementId: number;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  summary?: string;
}

export class YearEndAccrualDto {
  @IsString()
  @Matches(/^\d{4}$/)
  year: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  customerName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  supplierName?: string;
}
