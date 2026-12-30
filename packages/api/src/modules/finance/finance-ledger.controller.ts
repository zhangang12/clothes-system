import { BadRequestException, Controller, Get, Query, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { UserRole } from '@i9/types';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { MenuAccess, MenuGuard } from '../../common/guards/menu.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { FinanceLedgerService } from './finance-ledger.service';

function currentPeriod(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

@ApiTags('财务会计账簿')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, MenuGuard)
@MenuAccess('finance-ledger')
@Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE, UserRole.CASHIER)
@Controller('finance/ledger')
export class FinanceLedgerController {
  constructor(private readonly service: FinanceLedgerService) {}

  @Get('trial-balance')
  @ApiOperation({ summary: '科目余额表（含全部上级汇总与末级科目）' })
  trialBalance(@Query('period') period?: string, @Query('includeDraft') includeDraft?: string) {
    return this.service.getTrialBalance(period || currentPeriod(), includeDraft === '1' || includeDraft === 'true');
  }

  @Get('general')
  @ApiOperation({ summary: '总账（一级四位科目汇总）' })
  general(@Query('period') period?: string, @Query('includeDraft') includeDraft?: string) {
    return this.service.getGeneralLedger(period || currentPeriod(), includeDraft === '1' || includeDraft === 'true');
  }

  @Get('banks')
  @ApiOperation({ summary: '银行分户明细账（外币账户返回 14 列复币格式）' })
  banks(
    @Query('period') period?: string,
    @Query('bankAccountId') bankAccountId?: string,
    @Query('includeDraft') includeDraft?: string,
    @Query('rangeMode') rangeMode?: string,
  ) {
    return this.service.getBankLedgers(
      period || currentPeriod(),
      bankAccountId ? Number(bankAccountId) : undefined,
      includeDraft === '1' || includeDraft === 'true',
      rangeMode === 'MONTH' ? 'MONTH' : 'YTD',
    );
  }

  @Get('parties')
  @ApiOperation({ summary: '往来单位明细账（112202 返回 14 列复币格式）' })
  parties(
    @Query('period') period?: string,
    @Query('accountCode') accountCode?: string,
    @Query('counterpartyType') counterpartyType?: string,
    @Query('keyword') keyword?: string,
    @Query('includeDraft') includeDraft?: string,
    @Query('rangeMode') rangeMode?: string,
  ) {
    return this.service.getPartyLedgers(period || currentPeriod(), {
      accountCode,
      counterpartyType,
      keyword,
      includeDraft: includeDraft === '1' || includeDraft === 'true',
      rangeMode: rangeMode === 'MONTH' ? 'MONTH' : 'YTD',
    });
  }

  @Get('leaf')
  @ApiOperation({ summary: '末级科目明细账（外币科目返回 14 列复币格式）' })
  leaf(
    @Query('period') period?: string,
    @Query('accountCode') accountCode?: string,
    @Query('includeDraft') includeDraft?: string,
    @Query('rangeMode') rangeMode?: string,
  ) {
    if (!accountCode?.trim()) {
      throw new BadRequestException('请选择待查询的末级科目');
    }
    return this.service.getLeafLedger(
      period || currentPeriod(),
      accountCode.trim(),
      includeDraft === '1' || includeDraft === 'true',
      rangeMode === 'MONTH' ? 'MONTH' : 'YTD',
    );
  }

  @Get('export-fx-xlsx')
  @ApiOperation({ summary: '导出 14 列复币式外币明细分类账 Excel（.xlsx）' })
  async exportFxXlsx(
    @Res() res: Response,
    @Query('period') period?: string,
    @Query('kind') kind?: string,
    @Query('bankAccountId') bankAccountId?: string,
    @Query('accountCode') accountCode?: string,
    @Query('counterpartyType') counterpartyType?: string,
    @Query('counterpartyId') counterpartyId?: string,
    @Query('counterpartyName') counterpartyName?: string,
    @Query('includeDraft') includeDraft?: string,
    @Query('rangeMode') rangeMode?: string,
  ) {
    if (kind !== 'bank' && kind !== 'party' && kind !== 'leaf') {
      throw new BadRequestException('导出类别参数应为 bank、party 或 leaf');
    }
    const { filename, buffer } = await this.service.exportFxXlsx({
      period: period || currentPeriod(),
      kind,
      bankAccountId: bankAccountId ? Number(bankAccountId) : undefined,
      accountCode: accountCode?.trim() || undefined,
      counterpartyType: counterpartyType?.trim() || undefined,
      counterpartyId: counterpartyId ? Number(counterpartyId) : undefined,
      counterpartyName: counterpartyName?.trim() || undefined,
      includeDraft: includeDraft === '1' || includeDraft === 'true',
      rangeMode: rangeMode === 'MONTH' ? 'MONTH' : 'YTD',
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
    res.send(buffer);
  }
}
