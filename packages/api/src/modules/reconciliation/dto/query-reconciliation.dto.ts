import { IsEnum, IsInt, IsNumber, IsOptional, Min, Max } from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ReconcileType } from '@i9/types';
import { ReconciliationStatus } from '../reconciliation.entity';

export class QueryReconciliationDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(100)
  size?: number;

  @IsOptional()
  @IsEnum(ReconcileType)
  type?: ReconcileType;

  @IsOptional()
  @IsEnum(ReconciliationStatus)
  status?: ReconciliationStatus;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  factory_id?: number;

  // 单据反查（关联单据 chip）：合同 → 挂在其名下的对账单
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  contract_id?: number;

  @IsOptional()
  keyword?: string;

  // #171 YSM「对账中不能按照业务筛选么」：按业务员筛。对账单的 created_by 就是合同业务员
  //（门户建单时取 contract.created_by，后台建单是本人），口径同 #167 付款申请按申请人筛。
  // 清空下拉发空串：归 undefined 当「不筛」，别 400
  @Transform(({ value }) => (value === '' || value == null ? undefined : Number(value)))
  @IsOptional()
  @IsInt()
  @Min(1)
  created_by?: number;
}
