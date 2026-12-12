import { PartialType } from '@nestjs/swagger';
import { CreatePrepaymentDto } from './create-prepayment.dto';

// #220 预付款编辑调整：允许修改金额、关联合同及分摊、付款日期、款号、备注与未传水单时的工厂/附件；
// 已冲抵或已传水单时的保护校验在 PaymentService.updatePrepayment 内加行锁执行。
export class UpdatePrepaymentDto extends PartialType(CreatePrepaymentDto) {}
