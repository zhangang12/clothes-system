import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@i9/types';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { MenuAccess, MenuGuard } from '../../common/guards/menu.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { FinanceVoucherService } from './finance-voucher.service';
import {
  BatchPostVouchersDto,
  CreateVoucherDto,
  ReverseVoucherDto,
  UpdateVoucherDto,
} from './dto/finance-voucher.dto';

@ApiTags('财务会计凭证')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, MenuGuard)
@Controller('finance/vouchers')
export class FinanceVoucherController {
  constructor(private readonly service: FinanceVoucherService) {}

  @Get()
  @MenuAccess('finance-voucher')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE, UserRole.CASHIER)
  @ApiOperation({ summary: '分页查询记账凭证（附完整分录行与往来名称）' })
  list(
    @Query('period') period?: string,
    @Query('status') status?: string,
    @Query('sourceType') sourceType?: string,
    @Query('accountCode') accountCode?: string,
    @Query('keyword') keyword?: string,
    @Query('page') page?: string,
    @Query('size') size?: string,
  ) {
    return this.service.listVouchers({
      period,
      status,
      sourceType,
      accountCode,
      keyword,
      page: page ? Number(page) : undefined,
      size: size ? Number(size) : undefined,
    });
  }

  @Get('counterparties')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE, UserRole.CASHIER)
  @ApiOperation({ summary: '检索往来单位（客户、供应商与员工主档）' })
  counterparties(@Query('keyword') keyword?: string) {
    return this.service.listCounterparties(keyword);
  }

  @Get(':id')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE, UserRole.CASHIER)
  @ApiOperation({ summary: '查询单张记账凭证详情（用于纸质凭证视图）' })
  getOne(@Param('id', ParseIntPipe) id: number) {
    return this.service.getVoucher(id);
  }

  @Post()
  @MenuAccess('finance-voucher')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '新增手工多行记账凭证' })
  create(@Body() dto: CreateVoucherDto, @Req() req: any) {
    return this.service.createVoucher(dto, Number(req.user.id));
  }

  @Patch(':id')
  @MenuAccess('finance-voucher')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '修改草稿状态记账凭证' })
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateVoucherDto) {
    return this.service.updateVoucher(id, dto);
  }

  @Post('batch-post')
  @MenuAccess('finance-voucher')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '批量审核记账并锁定当期期初余额' })
  batchPost(@Body() dto: BatchPostVouchersDto, @Req() req: any) {
    return this.service.batchPost(dto.ids, Number(req.user.id));
  }

  @Post(':id/post')
  @MenuAccess('finance-voucher')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '审核记账单张凭证并锁定期初余额' })
  post(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.service.postVoucher(id, Number(req.user.id));
  }

  @Post(':id/reverse')
  @MenuAccess('finance-voucher')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '已记账凭证红字冲销（自动生成红字冲销凭证与更正草稿）' })
  reverse(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReverseVoucherDto,
    @Req() req: any,
  ) {
    return this.service.reverseVoucher(id, dto.reason, Number(req.user.id));
  }

  @Delete(':id')
  @MenuAccess('finance-voucher')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '删除手工或更正草稿凭证' })
  async remove(@Param('id', ParseIntPipe) id: number) {
    await this.service.deleteDraftVoucher(id);
    return { deleted: true };
  }
}
