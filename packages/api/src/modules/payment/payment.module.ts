import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PaymentController } from './payment.controller';
import { PaymentService } from './payment.service';
import { Prepayment } from './prepayment.entity';
import { PaymentRequest } from './payment-request.entity';
import { PaymentRecord } from './payment-record.entity';
import { PaymentRequestLine } from './payment-request-line.entity';
import { PrepaymentContract } from './prepayment-contract.entity';
import { Reconciliation } from '../reconciliation/reconciliation.entity';

@Module({
  imports: [TypeOrmModule.forFeature([Prepayment, PrepaymentContract, PaymentRequest, PaymentRecord, PaymentRequestLine, Reconciliation])],
  controllers: [PaymentController],
  providers: [PaymentService],
  exports: [PaymentService],
})
export class PaymentModule {}
