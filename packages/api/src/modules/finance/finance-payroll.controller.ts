import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { UserRole } from '@i9/types';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { MenuAccess, MenuGuard } from '../../common/guards/menu.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { FinancePayrollService } from './finance-payroll.service';
import {
  CashierConfirmPayrollDto,
  SavePayrollFixedRosterDto,
  SaveSocialFundIitDto,
  VerifyPayrollBankDeductDto,
  VerifyPayrollPaidDto,
} from './dto/finance-payroll.dto';

@ApiTags('财务工资四步倒序核算')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, MenuGuard)
@MenuAccess('finance-wage')
@Controller('finance/payroll')
export class FinancePayrollController {
  constructor(private readonly service: FinancePayrollService) {}

  @Get('fixed-roster')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE, UserRole.CASHIER)
  @ApiOperation({ summary: '查询固定工资维护标准表' })
  listFixed() {
    return this.service.listFixedRoster();
  }

  @Put('fixed-roster')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE, UserRole.CASHIER)
  @ApiOperation({ summary: '保存或更新固定工资维护标准表' })
  saveFixed(@Body() dto: SavePayrollFixedRosterDto, @Req() req: any) {
    return this.service.saveFixedRoster(dto, Number(req.user.id));
  }

  @Get('runs/:period')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE, UserRole.CASHIER)
  @ApiOperation({ summary: '查询指定月份工资核算批次详情' })
  getRun(@Param('period') period: string) {
    return this.service.getRunDetail(period);
  }

  @Post('runs/:period/cashier-confirm')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE, UserRole.CASHIER)
  @ApiOperation({ summary: '步骤一：出纳确认当月实际发放工资表' })
  cashierConfirm(
    @Param('period') period: string,
    @Body() dto: CashierConfirmPayrollDto,
    @Req() req: any,
  ) {
    return this.service.cashierConfirm(period, dto, Number(req.user.id));
  }

  @Post('runs/:period/verify-paid')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '步骤二：核对银行代发回单并先生成记-006 模式实发凭证' })
  verifyPaid(
    @Param('period') period: string,
    @Body() dto: VerifyPayrollPaidDto,
    @Req() req: any,
  ) {
    return this.service.verifyPaid(period, dto, Number(req.user.id));
  }

  @Post('runs/:period/social-fund-iit')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '步骤三 A：录入全月社保、公积金及已核定个税（含跨月拦截）' })
  saveSocialFundIit(@Param('period') period: string, @Body() dto: SaveSocialFundIitDto) {
    return this.service.saveSocialFundIit(period, dto);
  }

  @Post('runs/:period/verify-bank-deduct')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '步骤三 B：核对社保医疗与住房公积金银行扣款回单' })
  verifyBankDeduct(
    @Param('period') period: string,
    @Body() dto: VerifyPayrollBankDeductDto,
    @Req() req: any,
  ) {
    return this.service.verifyBankDeduct(period, dto, Number(req.user.id));
  }

  @Post('runs/:period/settle')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '步骤四：全月工资结算并生成记-005 模式凭证及三项法定成果' })
  settle(@Param('period') period: string, @Req() req: any) {
    return this.service.settlePayroll(period, Number(req.user.id));
  }

  @Get('runs/:period/outputs')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE, UserRole.CASHIER)
  @ApiOperation({ summary: '查询薪酬三项法定成果（工资条、成本表、正常工资薪金所得表）' })
  outputs(@Param('period') period: string) {
    return this.service.getOutputs(period);
  }

  @Get('runs/:period/export-xlsx')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE, UserRole.CASHIER)
  @ApiOperation({ summary: '导出薪酬三项法定成果 Excel 工作簿（.xlsx）' })
  async exportXlsx(@Param('period') period: string, @Res() res: Response) {
    const { filename, buffer } = await this.service.exportOutputsXlsx(period);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
    res.send(buffer);
  }
}
