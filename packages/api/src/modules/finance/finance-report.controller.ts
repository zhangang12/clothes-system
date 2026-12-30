import { Body, Controller, Get, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Matches } from 'class-validator';
import type { Response } from 'express';
import { UserRole, type FinReportKind } from '@i9/types';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { MenuAccess, MenuGuard } from '../../common/guards/menu.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { FinanceReportService } from './finance-report.service';

class ExportTaxReportDto {
  @IsString()
  @Matches(/^\d{4}-\d{2}$/)
  period: string;

  @IsOptional()
  @IsIn(['MONTH', 'QUARTER', 'YEAR'])
  kind?: FinReportKind;
}

function currentPeriod(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

@ApiTags('财务报表与税局6表导出')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, MenuGuard)
@MenuAccess('finance-report')
@Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
@Controller('finance/reports')
export class FinanceReportController {
  constructor(private readonly service: FinanceReportService) {}

  @Get('financial')
  @ApiOperation({ summary: '查询资产负债表、利润表、现金流量表及四大勾稽结果' })
  financial(@Query('period') period?: string, @Query('kind') kind?: FinReportKind) {
    return this.service.getFinancialReport(period || currentPeriod(), kind || 'MONTH');
  }

  @Get('snapshots')
  @ApiOperation({ summary: '查询历史报表导出快照' })
  snapshots(@Query('period') period?: string) {
    return this.service.listSnapshots(period);
  }

  @Post('export-tax-xlsx')
  @ApiOperation({ summary: '导出电子税务局 6 表标准财务报表模板（.xlsx）' })
  async exportTaxXlsx(@Body() dto: ExportTaxReportDto, @Req() req: any, @Res() res: Response) {
    const { filename, buffer } = await this.service.exportTaxXlsx(dto.period, dto.kind || 'MONTH', Number(req.user.id));
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
    res.send(buffer);
  }
}
