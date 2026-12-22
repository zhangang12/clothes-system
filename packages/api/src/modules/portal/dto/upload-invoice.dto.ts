import { ArrayMinSize, IsArray, IsOptional, IsString, IsNumber, IsNotEmpty, IsPositive, Max, MaxLength, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

class InvoicePartDto {
  @IsString() @IsNotEmpty() @MaxLength(100)
  invoice_no: string;

  @IsNumber({ maxDecimalPlaces: 4 }) @IsPositive() @Max(99999999999.9999)
  invoice_amount: number;

  @IsOptional() @IsString() @MaxLength(65535)
  invoice_url?: string;
}

export class UploadInvoiceDto {
  // #232/#233：同一合同存在多张待开票对账单时，可指定本次开票的对账单 ID
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @IsPositive()
  reconcile_id?: number;

  @IsOptional() @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => InvoicePartDto)
  invoices?: InvoicePartDto[];

  @IsOptional()
  @IsString()
  @MaxLength(100)
  invoice_no?: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 }) @IsPositive() @Max(99999999999.9999)
  invoice_amount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(65535)
  invoice_url?: string;

  @IsOptional()
  @IsString()
  remark?: string;
}

export class SupplementInvoiceDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  invoice_no: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(65535)
  invoice_url: string;
}
