import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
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
import { FinanceReimbursementService, type AuthActor } from './finance-reimbursement.service';
import {
  PayMatchReimbursementDto,
  RejectReimbursementDto,
  SaveReimbursementDto,
} from './dto/finance-reimbursement.dto';

const origUpload = FileInterceptor('file', { limits: { fileSize: 15 * 1024 * 1024, files: 1 } });

function toActor(req: any): AuthActor {
  return {
    id: Number(req.user.id),
    role: String(req.user.role),
    realName: req.user.realName || req.user.real_name || req.user.username,
  };
}

@ApiTags('财务员工报销与四重查重')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, MenuGuard)
@MenuAccess('finance-reimburse')
@Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
@Controller('finance/reimbursements')
export class FinanceReimbursementController {
  constructor(private readonly service: FinanceReimbursementService) {}

  @Get()
  @ApiOperation({ summary: '分页查询员工报销单（普通员工仅可见本人单据）' })
  list(
    @Req() req: any,
    @Query('scope') scope?: string,
    @Query('status') status?: string,
    @Query('keyword') keyword?: string,
    @Query('page') page?: string,
    @Query('size') size?: string,
  ) {
    return this.service.list(toActor(req), {
      scope,
      status,
      keyword,
      page: page ? Number(page) : undefined,
      size: size ? Number(size) : undefined,
    });
  }

  @Get(':id')
  @ApiOperation({ summary: '查询报销单详情' })
  getOne(@Req() req: any, @Param('id', ParseIntPipe) id: number) {
    return this.service.getOne(toActor(req), id);
  }

  @Post()
  @ApiOperation({ summary: '新建双区员工报销草稿单' })
  create(@Req() req: any, @Body() dto: SaveReimbursementDto) {
    return this.service.create(toActor(req), dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: '修改草稿或已驳回员工报销单' })
  update(
    @Req() req: any,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SaveReimbursementDto,
  ) {
    return this.service.update(toActor(req), id, dto);
  }

  @Post(':id/upload-invoice')
  @UseInterceptors(origUpload)
  @ApiOperation({ summary: '个人上传报销发票原件并执行四重查重' })
  uploadInvoice(
    @Req() req: any,
    @Param('id', ParseIntPipe) id: number,
    @Body('itemId') itemId: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    const itId = Number(itemId);
    if (!Number.isSafeInteger(itId) || itId <= 0) {
      throw new BadRequestException('请指定对应的报销明细行');
    }
    return this.service.uploadInvoice(toActor(req), id, itId, file);
  }

  @Patch(':id/submit')
  @ApiOperation({ summary: '提交报销审批（非免票明细须上传发票原件）' })
  submit(@Req() req: any, @Param('id', ParseIntPipe) id: number) {
    return this.service.submit(toActor(req), id);
  }

  @Patch(':id/approve')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '审批通过报销单' })
  approve(@Req() req: any, @Param('id', ParseIntPipe) id: number) {
    return this.service.approve(toActor(req), id);
  }

  @Patch(':id/reject')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '驳回报销单' })
  reject(
    @Req() req: any,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RejectReimbursementDto,
  ) {
    return this.service.reject(toActor(req), id, dto.reason);
  }

  @Patch(':id/defer-next')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '已批准未付报销单转次月处理（Q-01 不阻断当月结账）' })
  deferNext(@Req() req: any, @Param('id', ParseIntPipe) id: number) {
    return this.service.deferNext(toActor(req), id);
  }

  @Post(':id/pay-match')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @ApiOperation({ summary: '核销银行付款流水并按 Q-02 自动拆分已确认抵扣进项税' })
  payMatch(
    @Req() req: any,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PayMatchReimbursementDto,
  ) {
    return this.service.payMatch(toActor(req), id, dto);
  }

  @Patch(':id/void')
  @ApiOperation({ summary: '作废草稿/驳回/待审报销单' })
  voidReimb(@Req() req: any, @Param('id', ParseIntPipe) id: number) {
    return this.service.voidReimb(toActor(req), id);
  }
}
