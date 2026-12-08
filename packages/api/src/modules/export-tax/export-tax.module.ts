import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { FileService } from '../../common/services/file.service';
import { ExportTaxController } from './export-tax.controller';
import { ExportTaxService } from './export-tax.service';

@Module({
  imports: [MulterModule.registerAsync({
    inject: [FileService],
    useFactory: (files: FileService) => files.getMulterOptions('private'),
  })],
  controllers: [ExportTaxController],
  providers: [ExportTaxService],
})
export class ExportTaxModule {}
