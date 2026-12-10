import { IsBoolean, IsInt, IsOptional, Min } from 'class-validator';
import { Type } from 'class-transformer';

/** 需求5：出口发票只修正「应收归属客户」，不碰金额/收汇；updateCustomer 不受收汇锁阻断。 */
export class UpdateInvoiceCustomerDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  customer_id: number;

  @IsOptional()
  @IsBoolean()
  sync_customer_name?: boolean;
}
