import {
  Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Query, Req, UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@i9/types';
import type { FinAccountCategory } from '@i9/types';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { MenuGuard, MenuAccess } from '../../common/guards/menu.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { FinanceSetupService } from './finance-setup.service';
import {
  CreateFinAccountDto,
  CreateFinBankAccountDto,
  SaveOpeningBalancesDto,
  UpdateFinBankAccountDto,
} from './dto/finance-setup.dto';

@ApiTags('财务账套与基础设置')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, MenuGuard)
@Controller('finance/setup')
export class FinanceSetupController {
  constructor(private readonly service: FinanceSetupService) {}

  @Get('overview')
  @MenuAccess('finance-dashboard')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE, UserRole.CASHIER)
  @ApiOperation({ summary: '财务工作台总览（账套、银行账户与六步核算进度）' })
  overview(@Query('period') period?: string) {
    return this.service.getDashboardOverview(period);
  }

  @Get('accounts')
  @MenuAccess('finance-setup')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '查询达泰现行末级会计科目清册' })
  listAccounts(@Query('category') category?: FinAccountCategory) {
    return this.service.listAccounts(category);
  }

  @Post('accounts')
  @MenuAccess('finance-setup')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '按需扩展下级明细科目（如 2221010102 进项税额-进口）' })
  createAccount(@Body() dto: CreateFinAccountDto) {
    return this.service.createAccount(dto);
  }

  @Get('bank-accounts')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE, UserRole.CASHIER)
  @ApiOperation({ summary: '查询银行账户清单（默认 6 户及自定义扩展户）' })
  listBankAccounts(@Query('period') period?: string) {
    return this.service.listBankAccounts(period);
  }

  @Post('bank-accounts')
  @MenuAccess('finance-setup')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '新增银行账户并同步创建 1002 下末级科目' })
  createBankAccount(@Body() dto: CreateFinBankAccountDto, @Req() req: any) {
    return this.service.createBankAccount(dto, Number(req.user.id));
  }

  @Patch('bank-accounts/:id')
  @MenuAccess('finance-setup')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '更新银行账户信息或启停状态' })
  updateBankAccount(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateFinBankAccountDto,
  ) {
    return this.service.updateBankAccount(id, dto);
  }

  @Get('opening-balances')
  @MenuAccess('finance-setup')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '查询指定期间期初余额（含外币原币与期初折算汇率）' })
  listOpeningBalances(@Query('period') period?: string) {
    return this.service.listOpeningBalances(period);
  }

  @Post('opening-balances')
  @MenuAccess('finance-setup')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '保存期初余额（强制末级科目与借贷平衡校验）' })
  saveOpeningBalances(@Body() dto: SaveOpeningBalancesDto, @Req() req: any) {
    return this.service.saveOpeningBalances(dto, Number(req.user.id));
  }
}
