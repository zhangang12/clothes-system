import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CompanyScopeController, CompanyAssignmentController } from './company-scope.controller';
import { CompanyQueueService } from './company-queue.service';
import { CompanyTransferController } from './company-transfer.controller';
import { CompanyTransferService } from './company-transfer.service';
import { CustomerModule } from '../customer/customer.module';
import { CompanyController } from './company.controller';
import { CompanyService } from './company.service';
import { CompanyProfile } from './company-profile.entity';

@Module({
  imports: [CustomerModule, TypeOrmModule.forFeature([CompanyProfile])],
  controllers: [CompanyController, CompanyScopeController, CompanyAssignmentController, CompanyTransferController],
  providers: [CompanyService, CompanyQueueService, CompanyTransferService],
  exports: [CompanyService],
})
export class CompanyModule {}
