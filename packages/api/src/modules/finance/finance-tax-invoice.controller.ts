import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { UserRole } from '@i9/types';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { MenuAccess, MenuGuard } from '../../common/guards/menu.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { FinanceTaxInvoiceService } from './finance-tax-invoice.service';
import {
  ConfirmAcquiredImportDto,
  ConfirmUsageImportDto,
  ExportDeductTickDto,
  ToggleDeductTickDto,
} from './dto/finance-tax-invoice.dto';

const taxExcelUpload = FileInterceptor('file', { limits: { fileSize: 20 * 1024 * 1024, files: 1 } });
const origMultiUpload = FilesInterceptor('files', 30, { limits: { fileSize: 15 * 1024 * 1024, files: 30 } });

function currentPeriod(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

@ApiTags('财务发票与三类抵扣勾选')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, MenuGuard)
@MenuAccess('finance-invoice')
@Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
@Controller('finance/tax-invoices')
export class FinanceTaxInvoiceController {
  constructor(private readonly service: FinanceTaxInvoiceService) {}

  @Get()
  @ApiOperation({ summary: '分页查询财务整票税务发票台账' })
  list(
    @Query('period') period?: string,
    @Query('usageType') usageType?: string,
    @Query('deductRuleClass') deductRuleClass?: string,
    @Query('missingOriginalOnly') missingOriginalOnly?: string,
    @Query('keyword') keyword?: string,
    @Query('page') page?: string,
    @Query('size') size?: string,
  ) {
    return this.service.listInvoices({
      period,
      usageType,
      deductRuleClass: deductRuleClass !== undefined && deductRuleClass !== '' ? Number(deductRuleClass) : undefined,
      missingOriginalOnly: missingOriginalOnly === '1' || missingOriginalOnly === 'true',
      keyword,
      page: page ? Number(page) : undefined,
      size: size ? Number(size) : undefined,
    });
  }

  @Post('import-acquired/preview')
  @UseInterceptors(taxExcelUpload)
  @ApiOperation({ summary: '上传《取得发票表》预览整票去重与门户复用情况' })
  previewAcquired(@UploadedFile() file: Express.Multer.File) {
    return this.service.previewAcquired(file);
  }

  @Post('import-acquired/confirm')
  @ApiOperation({ summary: '确认导入取得表整票数据并建立门户原件复用索引' })
  confirmAcquired(@Body() dto: ConfirmAcquiredImportDto) {
    return this.service.confirmAcquired(dto);
  }

  @Get('deduct-candidates')
  @ApiOperation({ summary: '按三类抵扣规则自动归类本期候选进项发票' })
  deductCandidates(@Query('period') period?: string) {
    return this.service.getDeductCandidates(period || currentPeriod());
  }

  @Patch('deduct-candidates/tick')
  @ApiOperation({ summary: '人工微调发票抵扣勾选状态（是/否）' })
  toggleTick(@Body() dto: ToggleDeductTickDto) {
    return this.service.toggleDeductTick(dto);
  }

  @Post('deduct-candidates/export-xlsx')
  @ApiOperation({ summary: '导出 22 列标准 sheet1《抵扣勾选增值税发票信息.xlsx》' })
  async exportTickXlsx(
    @Body() dto: ExportDeductTickDto,
    @Req() req: any,
    @Res() res: Response,
  ) {
    const { filename, buffer } = await this.service.exportDeductTickXlsx(dto.period, Number(req.user.id));
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
    res.send(buffer);
  }

  @Post('usage-confirm/preview')
  @UseInterceptors(taxExcelUpload)
  @ApiOperation({ summary: '上传《用途确认信息》预览正常抵扣与异常发票' })
  previewUsage(@UploadedFile() file: Express.Multer.File, @Body('period') period?: string) {
    return this.service.previewUsageConfirm(file, period);
  }

  @Post('usage-confirm/confirm')
  @ApiOperation({ summary: '确认回导用途确认信息，生成记-050/记-051 草稿并拆分报销进项税' })
  confirmUsage(@Body() dto: ConfirmUsageImportDto, @Req() req: any) {
    return this.service.confirmUsageImport(dto, Number(req.user.id));
  }

  @Get('batches')
  @ApiOperation({ summary: '查询 22 列勾选表导出与用途确认回导批次记录' })
  batches(@Query('period') period?: string) {
    return this.service.listBatches(period);
  }

  @Get('originals')
  @ApiOperation({ summary: '查询数电发票原件核对汇总与漏传预警列表' })
  originals() {
    return this.service.getOriginalCheck();
  }

  @Post('originals/import')
  @UseInterceptors(origMultiUpload)
  @ApiOperation({ summary: '批量导入 PDF/OFD/XML/图片发票原件并提取 20 位数电号码' })
  importOriginals(@UploadedFiles() files: Express.Multer.File[], @Req() req: any) {
    if (!files || files.length === 0) {
      throw new BadRequestException('请选择待上传的发票原件文件');
    }
    return this.service.importOriginals(files, Number(req.user.id));
  }

  @Post('originals/sync-portal')
  @ApiOperation({ summary: '回溯同步供应商门户已上传的发票原件索引' })
  syncPortal() {
    return this.service.syncPortalOriginals();
  }
}
