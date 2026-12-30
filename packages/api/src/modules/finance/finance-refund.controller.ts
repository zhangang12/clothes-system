import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  UploadedFile,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@i9/types';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { MenuAccess, MenuGuard } from '../../common/guards/menu.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { FinanceRefundService } from './finance-refund.service';
import {
  ConfirmRefundSheetDto,
  MatchRefundBatchCashDto,
  YearEndAccrualDto,
} from './dto/finance-refund.dto';

const singleExcel = FileInterceptor('file', { limits: { fileSize: 20 * 1024 * 1024, files: 1 } });
const filingPair = FilesInterceptor('files', 2, { limits: { fileSize: 20 * 1024 * 1024, files: 2 } });

@ApiTags('财务出口退税方案C与年末暂估')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, MenuGuard)
@MenuAccess('finance-invoice')
@Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
@Controller('finance/refund')
export class FinanceRefundController {
  constructor(private readonly service: FinanceRefundService) {}

  @Post('confirm-sheet/preview')
  @UseInterceptors(singleExcel)
  @ApiOperation({ summary: '上传《出口退税用途确认发票明细》预览专票类与缴款书类' })
  previewConfirmSheet(@UploadedFile() file: Express.Multer.File) {
    return this.service.previewRefundConfirmSheet(file);
  }

  @Post('confirm-sheet/confirm')
  @ApiOperation({ summary: '确认退税用途勾选明细并锁定排除抵扣勾选' })
  confirmSheet(@Body() dto: ConfirmRefundSheetDto) {
    return this.service.confirmRefundSheet(dto);
  }

  @Get('filing-batches')
  @ApiOperation({ summary: '查询已导入的出口退税核准申报批次及尾差明细' })
  listBatches() {
    return this.service.listFilingBatches();
  }

  @Post('filing-batches/import')
  @UseInterceptors(filingPair)
  @ApiOperation({ summary: '双表导入进货与出口明细申报表并持久化多批次及尾差比对' })
  importBatches(@UploadedFiles() files: Express.Multer.File[], @Req() req: any) {
    if (!files || files.length !== 2) {
      throw new BadRequestException('请同时上传进货明细申报表与出口明细申报表');
    }
    return this.service.importFilingBatches(files, Number(req.user.id));
  }

  @Post('filing-batches/:id/match-cash')
  @ApiOperation({ summary: '方案 C 核销银行退库流水，直冲 222102 并将尾差记入 640102' })
  matchCash(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: MatchRefundBatchCashDto,
    @Req() req: any,
  ) {
    return this.service.matchBatchCash(id, dto, Number(req.user.id));
  }

  @Get('year-end-preview')
  @ApiOperation({ summary: '12 月年末未申报退税关单收入与成本暂估试算' })
  yearEndPreview(@Query('year') year?: string) {
    return this.service.previewYearEndAccrual(year || String(new Date().getFullYear()));
  }

  @Post('year-end-accrual')
  @ApiOperation({ summary: '生成 12 月年末未申报退税关单暂估草稿凭证' })
  yearEndAccrual(@Body() dto: YearEndAccrualDto, @Req() req: any) {
    return this.service.createYearEndAccrual(dto, Number(req.user.id));
  }
}
