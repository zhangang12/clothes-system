import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class MarkPaidDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  slip_url: string;

  // #214 水单 OCR 预填的银行流水号（人工可改；不传=不改，传空串=清空）
  @IsOptional()
  @IsString()
  @MaxLength(100)
  bank_serial_no?: string;
}
