import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PaymentController } from './payment.controller';
import { PaymentService } from './payment.service';
import { PrepaymentSlipRevision } from './prepayment-slip-revision.entity';
import { Prepayment } from './prepayment.entity';
import { PaymentRequest } from './payment-request.entity';
import { PaymentRecord } from './payment-record.entity';
import { PaymentRequestLine } from './payment-request-line.entity';
import { PrepaymentContract } from './prepayment-contract.entity';
import { Reconciliation } from '../reconciliation/reconciliation.entity';

@Module({
  imports: [
    // #214 水单 OCR：原文件只在内存里过一遍（≤20MB），识别完即弃，不产生孤儿附件
    MulterModule.register({ storage: memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 1 } }),
    TypeOrmModule.forFeature([PrepaymentSlipRevision, Prepayment, PrepaymentContract, PaymentRequest, PaymentRecord, PaymentRequestLine, Reconciliation]),
  ],
  controllers: [PaymentController],
  providers: [PaymentService],
  exports: [PaymentService],
})
export class PaymentModule {}
