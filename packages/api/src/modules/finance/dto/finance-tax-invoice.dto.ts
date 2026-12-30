import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export class ConfirmAcquiredInvoiceRowDto {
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

  @IsBoolean()
  isDigital: boolean;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  issueDate: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  sellerName?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  sellerTaxNo?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  buyerName?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  buyerTaxNo?: string | null;

  @IsNumber()
  amount: number;

  @IsNumber()
  taxAmount: number;

  @IsNumber()
  totalAmount: number;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  invoiceType?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  bizType?: string | null;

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

  @IsOptional()
  @IsString()
  @MaxLength(20)
  redLockFlag?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  contractNo?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  mainContractNo?: string | null;

  @IsIn(['NEW', 'DUPLICATE', 'CHANGED'])
  importAction: 'NEW' | 'DUPLICATE' | 'CHANGED';

  @IsOptional()
  @IsInt()
  portalReconcileId?: number | null;
}

export class ConfirmAcquiredImportDto {
  @IsString()
  @MaxLength(255)
  filename: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ConfirmAcquiredInvoiceRowDto)
  rows: ConfirmAcquiredInvoiceRowDto[];
}

export class ToggleDeductTickDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsInt({ each: true })
  ids: number[];

  @IsIn([0, 1])
  tickFlag: 0 | 1;
}

export class ExportDeductTickDto {
  @IsString()
  @Matches(/^\d{4}-\d{2}$/)
  period: string;
}

export class ConfirmUsageRowDto {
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
  @MaxLength(160)
  sellerName?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  sellerTaxNo?: string | null;

  @IsNumber()
  amount: number;

  @IsNumber()
  taxAmount: number;

  @IsNumber()
  effectiveTaxAmount: number;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  invoiceType?: string | null;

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

  @IsOptional()
  @IsBoolean()
  isPastPeriod?: boolean;

  @IsOptional()
  @IsInt()
  reimbId?: number | null;
}

export class ConfirmUsageImportDto {
  @IsString()
  @Matches(/^\d{4}-\d{2}$/)
  period: string;

  @IsString()
  @MaxLength(255)
  filename: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ConfirmUsageRowDto)
  rows: ConfirmUsageRowDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ConfirmUsageRowDto)
  abnormalRows?: ConfirmUsageRowDto[];
}
