import { IsNumber, IsOptional, IsPositive, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

// #160（2026-10-07 老板拍板 A）：财务批准时定「冲抵预付多少」。不传 = 沿用建单时填的冲抵（老页面/追加行审批照旧）
export class ApprovePaymentRequestDto {
  @ApiPropertyOptional({ description: '冲抵预付金额（覆盖建单时填的；0 = 不冲抵）' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false }, { message: '冲抵金额须为数字' })
  @Min(0, { message: '冲抵金额不能为负数' })
  prepay_offset?: number;
}

// #160：已批准、还没付清的申请，用该厂预付余额抵掉一部分或全部未付
export class PrepayOffsetDto {
  @ApiProperty({ description: '本次用预付冲抵的金额' })
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false }, { message: '冲抵金额须为数字' })
  @IsPositive({ message: '冲抵金额须大于 0' })
  amount: number;
}
