import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { FileService } from '../../common/services/file.service';
import { SettlementModule } from '../settlement/settlement.module';
import { ExportTaxController } from './export-tax.controller';
import { ExportTaxService } from './export-tax.service';
import { ExportTaxInvoiceService } from './export-tax-invoice.service';
import { ExportTaxBankService } from './export-tax-bank.service';
import { ExportTaxReconcileService } from './export-tax-reconcile.service';

// SysConfigModule / ChangeLogModule 已全局注册；只 import SettlementModule（回写结算单需要其公开事务内方法），
// SettlementModule 不反向依赖本模块，零循环依赖。
@Module({
  imports: [
    SettlementModule,
    MulterModule.registerAsync({
      inject: [FileService],
      useFactory: (files: FileService) => files.getMulterOptions('private'),
    }),
  ],
  controllers: [ExportTaxController],
  providers: [ExportTaxService, ExportTaxInvoiceService, ExportTaxBankService, ExportTaxReconcileService],
  exports: [ExportTaxService, ExportTaxReconcileService],
})
export class ExportTaxModule {}
