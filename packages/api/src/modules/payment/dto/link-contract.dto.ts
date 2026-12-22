import { Type } from 'class-transformer';
import { IsInt, Min } from 'class-validator';

// #230/#231（2026-12-22 YSM）：非合同付款补关联合同，保留原付款状态/已付金额/水单/发票
export class LinkPaymentContractDto {
  @Type(() => Number)
  @IsInt({ message: '请选择有效的合同' })
  @Min(1, { message: '请选择有效的合同' })
  contract_id: number;
}
