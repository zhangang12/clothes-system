import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class VoidPaymentRequestDto {
  @ApiProperty({ description: '重复付款申请作废原因', maxLength: 300 })
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString({ message: '作废原因须为文字' })
  @IsNotEmpty({ message: '请填写作废原因' })
  @MaxLength(300, { message: '作废原因最多 300 字' })
  reason: string;
}
