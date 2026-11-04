import { IsArray, IsOptional, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { CreateDeductionLineDto } from './create-reconciliation.dto';

// #178 业务复核（11-04 老板拍板）：可带上发完货才知道的扣款；不传 deductions = 只复核不动扣款
export class ReviewReconciliationDto {
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateDeductionLineDto)
  deductions?: CreateDeductionLineDto[];
}
