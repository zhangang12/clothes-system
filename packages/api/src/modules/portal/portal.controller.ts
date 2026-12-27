import {
  Controller, Get, Patch, Post, Delete, Body, Param, Query,
  ParseIntPipe, DefaultValuePipe, UseGuards, Request,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { SupplierGuard } from '../../common/guards/supplier.guard';
import { PortalService } from './portal.service';
import { ConfirmShipDto } from './dto/confirm-ship.dto';
import { MergeShipDto } from './dto/merge-ship.dto';
import { MergeInvoiceDto } from './dto/merge-invoice.dto';
import { CreateReconcileDto } from './dto/create-reconcile.dto';
import { SupplementInvoiceDto, UploadInvoiceDto } from './dto/upload-invoice.dto';
import { StampDto } from './dto/stamp.dto';
import { UpdateSealDto } from './dto/update-seal.dto';

@ApiTags('供应商门户')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, SupplierGuard)
@Controller('portal/contracts')
export class PortalController {
  constructor(private readonly service: PortalService) {}

  @Get()
  @ApiOperation({ summary: '门户合同列表（供应商视角）' })
  getContracts(
    @Request() req: any,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('size', new DefaultValuePipe(20), ParseIntPipe) size: number,
    @Query('portal_status') portalStatus?: string,
  ) {
    return this.service.getContracts(req.user.factory_id, page, size, portalStatus);
  }

  // #135 合并开票：可开票的合同（已对账、恰有一张待开票的对账单）。须在 ':id' 之前声明
  @Get('invoiceable')
  @ApiOperation({ summary: '可合并开票的合同（已对账、有一张待开票对账单）' })
  listInvoiceable(@Request() req: any) {
    return this.service.listInvoiceable(req.user.factory_id);
  }

  @Post('merge-invoice')
  @ApiOperation({ summary: '合并开票：一张发票开多张合同的对账单，合成一张付款申请' })
  mergeInvoice(@Request() req: any, @Body() dto: MergeInvoiceDto) {
    return this.service.mergeInvoice(req.user.username, req.user.factory_id, dto);
  }

  @Get(':id')
  @ApiOperation({ summary: '合同详情（含材料明细和操作日志）' })
  getContract(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    return this.service.getContract(id, req.user.factory_id);
  }

  @Patch(':id/stamp')
  @ApiOperation({ summary: '供应商盖章（须勾选同意条款；PUSHED→STAMPED，锁定快照）' })
  stamp(@Param('id', ParseIntPipe) id: number, @Body() dto: StampDto, @Request() req: any) {
    return this.service.stamp(id, req.user.username, req.user.factory_id, dto.agreed, dto.paper_url);
  }

  @Post('merge-ship')
  @ApiOperation({ summary: '跨合同合并发货：勾多张合同一套物流，明细分摊各合同（P3#29/门户C2）' })
  mergeShip(@Body() dto: MergeShipDto, @Request() req: any) {
    return this.service.mergeShip(req.user.username, req.user.factory_id, dto as any);
  }

  @Patch(':id/ship')
  @ApiOperation({ summary: '确认出货（STAMPED→SHIPPING）' })
  confirmShipping(
    @Param('id', ParseIntPipe) id: number,
    @Request() req: any,
    @Body() dto: ConfirmShipDto,
  ) {
    return this.service.confirmShipping(id, req.user.username, req.user.factory_id, dto);
  }

  @Patch(':id/ship-done')
  @ApiOperation({ summary: '发货完成：供应商宣布本合同发货全部完成（开票后闭环到已完成，门户C3）' })
  shipDone(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    return this.service.shipDone(id, req.user.username, req.user.factory_id);
  }

  @Delete(':id/shipments/:sid')
  @ApiOperation({ summary: '撤回发货批次（未被对账占用前；累计发货量回退，门户B3）' })
  withdrawShipment(
    @Param('id', ParseIntPipe) id: number,
    @Param('sid', ParseIntPipe) sid: number,
    @Request() req: any,
  ) {
    return this.service.withdrawShipment(id, sid, req.user.username, req.user.factory_id);
  }

  @Patch(':id/reconcile')
  @ApiOperation({ summary: '我要对账：勾选已审批发货批次自动生成对账单并推业务复核（设计稿 05 §C）' })
  createReconcile(
    @Param('id', ParseIntPipe) id: number,
    @Request() req: any,
    @Body() dto: CreateReconcileDto,
  ) {
    return this.service.createReconcile(id, req.user.username, req.user.factory_id, dto);
  }

  @Patch(':id/reconciliations/:recId/invoice-original')
  supplementInvoice(
    @Param('id', ParseIntPipe) id: number, @Param('recId', ParseIntPipe) recId: number,
    @Request() req: any, @Body() dto: SupplementInvoiceDto,
  ) {
    return this.service.supplementInvoice(id, recId, req.user.username, req.user.factory_id, dto);
  }

  @Patch(':id/invoice')
  @ApiOperation({ summary: '上传增值税发票（记录日志）' })
  uploadInvoice(
    @Param('id', ParseIntPipe) id: number,
    @Request() req: any,
    @Body() dto: UploadInvoiceDto,
  ) {
    return this.service.uploadInvoice(id, req.user.username, req.user.factory_id, dto);
  }
}

/** #236 供应商门户个人与工厂配置（自助上传/更换本厂电子章） */
@ApiTags('供应商门户')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, SupplierGuard)
@Controller('portal/profile')
export class PortalProfileController {
  constructor(private readonly service: PortalService) {}

  @Get()
  @ApiOperation({ summary: '获取当前供应商所属工厂资料与电子章配置' })
  getProfile(@Request() req: any) {
    return this.service.getProfile(req.user.factory_id, req.user.username);
  }

  @Patch('seal')
  @ApiOperation({ summary: '上传或更新本厂电子章（盖章后自动贴入合同 PDF 落款）' })
  updateSeal(@Request() req: any, @Body() dto: UpdateSealDto) {
    return this.service.updateSeal(req.user.factory_id, dto.seal_url);
  }
}
