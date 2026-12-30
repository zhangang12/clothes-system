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
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@i9/types';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { MenuAccess, MenuGuard } from '../../common/guards/menu.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { FinanceBankService } from './finance-bank.service';
import {
  ConfirmBankImportDto,
  DispatchBankStatementsDto,
  MatchBankStatementDto,
  ReturnBankStatementDto,
} from './dto/finance-bank.dto';

const bankFileUpload = FileInterceptor('file', { limits: { fileSize: 20 * 1024 * 1024, files: 1 } });

@ApiTags('财务银行流水与出纳协作')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, MenuGuard)
@MenuAccess('finance-bank')
@Controller('finance/bank')
export class FinanceBankController {
  constructor(private readonly service: FinanceBankService) {}

  @Get('statements')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE, UserRole.CASHIER)
  @ApiOperation({ summary: '查询多户银行流水与各账户汇总统计' })
  listStatements(
    @Query('period') period?: string,
    @Query('bankAccountId') bankAccountId?: string,
    @Query('bizKind') bizKind?: string,
    @Query('dispatchStatus') dispatchStatus?: string,
    @Query('matchStatus') matchStatus?: string,
    @Query('keyword') keyword?: string,
    @Query('page') page?: string,
    @Query('size') size?: string,
  ) {
    return this.service.listStatements({
      period,
      bankAccountId: bankAccountId ? Number(bankAccountId) : undefined,
      bizKind,
      dispatchStatus,
      matchStatus,
      keyword,
      page: page ? Number(page) : undefined,
      size: size ? Number(size) : undefined,
    });
  }

  @Post('statements/import/preview')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @UseInterceptors(bankFileUpload)
  @ApiOperation({ summary: '上传银行对账单预览并识别重复行与业务分类' })
  previewImport(
    @UploadedFile() file: Express.Multer.File,
    @Body('bankAccountId') bankAccountId: string,
    @Body('formatOverride') formatOverride?: string,
  ) {
    const id = Number(bankAccountId);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new BadRequestException('请选择有效的目标银行账户');
    }
    return this.service.previewImport(file, id, formatOverride);
  }

  @Post('statements/import/confirm')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '确认导入银行流水并自动桥接国库退税流水至退税模块' })
  confirmImport(@Body() dto: ConfirmBankImportDto, @Req() req: any) {
    return this.service.confirmImport(dto, Number(req.user.id));
  }

  @Post('statements/dispatch')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '单笔或批量将银行流水推送至出纳核对' })
  dispatch(@Body() dto: DispatchBankStatementsDto, @Req() req: any) {
    return this.service.dispatchStatements(dto, Number(req.user.id));
  }

  @Post('statements/:id/return')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE, UserRole.CASHIER)
  @ApiOperation({ summary: '出纳或财务退回银行流水并留存退回原因' })
  async returnStmt(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReturnBankStatementDto,
    @Req() req: any,
  ) {
    await this.service.returnStatement(id, dto, Number(req.user.id));
    return { returned: true };
  }

  @Post('statements/:id/match')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '核销银行流水并自动生成记账凭证草稿' })
  match(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: MatchBankStatementDto,
    @Req() req: any,
  ) {
    return this.service.matchStatement(id, dto, Number(req.user.id));
  }

  @Post('statements/:id/unmatch')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '撤销未记账流水的核销记录并删除草稿凭证' })
  async unmatch(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    await this.service.unmatchStatement(id, Number(req.user.id));
    return { unmatched: true };
  }

  @Get('statements/:id/logs')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE, UserRole.CASHIER)
  @ApiOperation({ summary: '查询银行流水推送、退回与核销协作日志' })
  logs(@Param('id', ParseIntPipe) id: number) {
    return this.service.getDispatchLogs(id);
  }
}
