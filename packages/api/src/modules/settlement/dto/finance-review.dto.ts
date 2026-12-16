import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNumber, IsOptional, IsPositive, IsString, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';

export class RefundEntryDto {
  @Matches(/^[a-zA-Z0-9-]{8,64}$/) request_key: string;
  @IsIn(['ACTUAL', 'PROOF']) mode: 'ACTUAL' | 'PROOF';
  @IsNumber({ maxDecimalPlaces: 4 }) @IsPositive() @Max(99999999999.9999) amount: number;
  @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({strict: true}) received_date: string;
  @IsOptional() @IsString() @MaxLength(100) bank_ref?: string;
  @IsOptional() @Matches(/^\/api\/v1\/uploads\/file\?p=private%2F[\w%.-]+$/i) @MaxLength(500) proof_url?: string;
  @IsBoolean() complete: boolean;
}

export class AllocationLineDto {
  @IsInt() @IsPositive() source_receipt_id: number;
  @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(99999999999.9999) amount: number;
}

export class AllocateReceiptsDto {
  @IsOptional() @IsBoolean() sync_invoice_amount?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(1000) @ValidateNested({ each: true }) @Type(() => AllocationLineDto)
  lines?: AllocationLineDto[];
  @IsOptional() @Matches(/^[a-f0-9]{64}$/) revision?: string;
}
