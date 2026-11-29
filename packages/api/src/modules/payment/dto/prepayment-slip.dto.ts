import { IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

export class PrepaymentSlipDto {
  @Matches(/^(primary|[a-zA-Z0-9_-]{8,50})$/) slip_key: string;
  @IsInt() @Min(0) revision: number;
  @IsString() @MaxLength(500) @Matches(/\S/) slip_url: string;
  @IsNumber({ maxDecimalPlaces: 4 }) @Min(0.0001) @Max(99999999999.9999) receipt_total: number;
  @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(99999999999.9999) allocated_amount: number;
  @IsOptional() @IsString() @MaxLength(255) remark?: string;
}
