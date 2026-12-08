import { IsIn, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { InvoiceFeePayer } from '@i9/types';

export class ReceiptFeeDto {
  @IsIn(['PENDING', 'CONFIRMED', 'VOID']) status: 'PENDING' | 'CONFIRMED' | 'VOID';
  @IsInt() @Min(0) revision: number;
  @IsNumber({ maxDecimalPlaces: 4 }) @Min(0.0001) @Max(99999999999.9999) amount: number;
  @IsIn(['UNKNOWN', 'COMPANY', 'CUSTOMER']) payer: InvoiceFeePayer;
  @IsOptional() @IsString() @MaxLength(100) proof_ref?: string;
}
