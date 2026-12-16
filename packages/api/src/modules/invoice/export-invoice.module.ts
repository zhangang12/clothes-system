import { MulterModule } from '@nestjs/platform-express';
import { FileService } from '../../common/services/file.service';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ExportInvoice } from './export-invoice.entity';
import { ExportInvoiceItem } from './export-invoice-item.entity';
import { InvoiceReceipt } from './invoice-receipt.entity';
import { ExportInvoiceService } from './export-invoice.service';
import { DomesticInvoiceController } from './domestic-invoice.controller';
import { ExportInvoiceController } from './export-invoice.controller';

@Module({
  imports: [MulterModule.registerAsync({inject:[FileService],useFactory:(files:FileService)=>files.getMulterOptions('private')}), TypeOrmModule.forFeature([ExportInvoice, ExportInvoiceItem, InvoiceReceipt])],
  controllers: [ExportInvoiceController, DomesticInvoiceController],
  providers: [ExportInvoiceService],
  exports: [ExportInvoiceService],
})
export class ExportInvoiceModule {}
