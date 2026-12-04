import { IsOptional, IsString, IsNumber, IsNotEmpty, MaxLength } from 'class-validator';

export class UploadInvoiceDto {
  @IsOptional()
  @IsString()
  invoice_no?: string;

  @IsOptional()
  @IsNumber()
  invoice_amount?: number;

  @IsOptional()
  @IsString()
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
  @MaxLength(500)
  invoice_url: string;
}
