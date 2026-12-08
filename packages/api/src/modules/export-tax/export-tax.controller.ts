import {
  Body, Controller, DefaultValuePipe, Get, ParseIntPipe, Post, Query, Request, UploadedFile,
  UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { MenuAccess, MenuGuard } from '../../common/guards/menu.guard';
import { FileService } from '../../common/services/file.service';
import { ExportTaxService } from './export-tax.service';
import { readTaxWorkbook } from './tax-workbook';

const taxFile = FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024, files: 1 } });

@Controller('export-tax')
@UseGuards(JwtAuthGuard, MenuGuard)
@MenuAccess('export-tax')
export class ExportTaxController {
  constructor(private readonly service: ExportTaxService, private readonly files: FileService) {}

  @Get()
  list(@Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('size', new DefaultValuePipe(20), ParseIntPipe) size: number,
    @Query('keyword') keyword?: string, @Query('state') state?: string) {
    return this.service.list(page, size, keyword, state);
  }

  @Post('preview')
  @UseInterceptors(taxFile)
  async preview(@UploadedFile() file: Express.Multer.File) {
    return this.service.preview(await readTaxWorkbook(file, this.files));
  }

  @Post('import')
  @UseInterceptors(taxFile)
  async confirm(@UploadedFile() file: Express.Multer.File, @Body('token') token: string, @Request() req: any) {
    return this.service.confirm(await readTaxWorkbook(file, this.files), token, req.user.id);
  }
}
