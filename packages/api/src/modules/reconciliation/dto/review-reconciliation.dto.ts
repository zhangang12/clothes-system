import { IsArray, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { CreateDeductionLineDto } from './create-reconciliation.dto';

// #178 业务复核（11-04 老板拍板）：可带上发完货才知道的扣款；不传 deductions = 只复核不动扣款
// #234：可附业务复核备注（如实发超合同数量的原因说明），供主管审批查看
export class ReviewReconciliationDto {
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateDeductionLineDto)
  deductions?: CreateDeductionLineDto[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  business_remark?: string;
}
