import { IsBoolean, IsNotEmpty, IsString, MaxLength } from 'class-validator';
export class ReturnContractDto {
  @IsString() @IsNotEmpty() @MaxLength(200) reason: string;
  @IsBoolean() cancel_requests: boolean;
}
