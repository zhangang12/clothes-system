import { Body, Controller, Get, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsString, Matches, MaxLength } from 'class-validator';
import { UserRole } from '@i9/types';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { MenuAccess, MenuGuard } from '../../common/guards/menu.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { FinancePeriodService } from './finance-period.service';

class ClosePeriodDto {
  @IsString()
  @Matches(/^\d{4}-\d{2}$/)
  period: string;
}

class ReopenPeriodDto {
  @IsString()
  @Matches(/^\d{4}-\d{2}$/)
  period: string;

  @IsString()
  @MaxLength(200)
  reason: string;
}

function currentPeriod(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

@ApiTags('财务月末结账与重开')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, MenuGuard)
@MenuAccess('finance-close')
@Controller('finance/period')
export class FinancePeriodController {
  constructor(private readonly service: FinancePeriodService) {}

  @Get('checks')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '执行结账前六项核查并查询期间状态' })
  checks(@Query('period') period?: string) {
    return this.service.getChecks(period || currentPeriod());
  }

  @Post('close')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '执行月末结账并自动生成损益结转凭证' })
  close(@Body() dto: ClosePeriodDto, @Req() req: any) {
    return this.service.closePeriod(dto.period, Number(req.user.id));
  }

  @Post('reopen')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '次月未记账时重开上月会计期间（Q-10）' })
  reopen(@Body() dto: ReopenPeriodDto, @Req() req: any) {
    return this.service.reopenPeriod(dto.period, dto.reason, Number(req.user.id));
  }
}
