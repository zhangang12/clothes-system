import {
  IsArray,
  IsInt,
  ValidateNested,
  ArrayMaxSize,
  IsString,
  MaxLength,
  IsNumber,
  IsOptional,
  IsPositive,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class OffsetSourceDto {
  @IsInt()
  @IsPositive()
  prepayment_id: number;

  @IsNumber({ maxDecimalPlaces: 4 })
  @IsPositive()
  amount: number;
}

export class SelectOffsetsDto {
  @IsOptional()
  @IsString()
  @MaxLength(60000)
  plan?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => OffsetSourceDto)
  sources?: OffsetSourceDto[];

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  expected_unpaid?: number;
}

export class ReverseOffsetDto {
  @IsString()
  @MaxLength(300)
  reason: string;
}

export class ApprovePaymentRequestDto extends SelectOffsetsDto {
  @ApiPropertyOptional({ description: '冲抵预付金额（覆盖建单时填的；0 = 不冲抵）' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false }, { message: '冲抵金额须为数字' })
  @Min(0, { message: '冲抵金额不能为负数' })
  prepay_offset?: number;
}

// #160：已批准、还没付清的申请，用该厂预付余额抵掉一部分或全部未付
export class PrepayOffsetDto extends SelectOffsetsDto {
  @ApiProperty({ description: '本次用预付冲抵的金额' })
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false }, { message: '冲抵金额须为数字' })
  @IsPositive({ message: '冲抵金额须大于 0' })
  amount: number;
}
