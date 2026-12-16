import {
  Controller, Get, Post, Delete, Patch, Body, Param, Query, ForbiddenException,
  ParseIntPipe, UseGuards, UseInterceptors, Request,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { MenuGuard, MenuAccess } from '../../common/guards/menu.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { UserRole, PAYMENT_SLIP_ROLES, isAdminRole } from '@i9/types';
import { allowedCostCompanies, SettlementAccessInterceptor } from './settlement-access';
import { SettlementService } from './settlement.service';
import { maskSettlement } from '../../common/masking/field-mask';
import { CreateSettlementDto, MaterialEstimateDto, CostSheetDto } from './dto/create-settlement.dto';
import { AddCostDto } from './dto/add-cost.dto';
import { AddReceiptDto } from './dto/add-receipt.dto';
import { UpdateSettlementDto } from './dto/update-settlement.dto';
import { AllocateReceiptsDto, RefundEntryDto } from './dto/finance-review.dto';
import { QuerySettlementDto } from './dto/query-settlement.dto';
import { CrossCompanyPreviewQueryDto, LinkedOrderQueryDto, SyncCrossCompanyDto } from './dto/cross-company.dto';

// 成本预览（cost-preview）的脱敏（B080）：它不是结算单形状（rows/paid_tax 而非 costs/goods_amount_tax），
// maskSettlement 套不上；口径与之完全一致——非财务/管理不见各供应商对账金额与合计，行名/供应商/单号照给。
const FINANCE_PRIVILEGED = (role: string) => isAdminRole(role) || role === UserRole.FINANCE;
export function maskCostPreview(payload: any, role: string): any {
  if (!payload || typeof payload !== 'object' || FINANCE_PRIVILEGED(role)) return payload;
  (payload.rows ?? []).forEach((r: any) => { if (r && typeof r === 'object') { r.amount = null; r.unit_price = null; } });
  for (const f of ['paid_tax', 'unpaid_tax', 'unpaid_count']) if (f in payload) payload[f] = null;
  return payload;
}

// B079：只读接口此前无任何权限声明（RolesGuard 无声明即放行），版师/打样/船务都能 GET /settlements 拿到净利、毛利率。
// 按「结算清单」菜单授权（MenuGuard，与侧栏同一份 resolveMenuKeys 口径），不收窄 @Roles；价格泄露靠 maskSettlement。
@ApiTags('结算管理')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, MenuGuard)
@UseInterceptors(SettlementAccessInterceptor)
@Controller('settlements')
export class SettlementController {
  constructor(private readonly service: SettlementService) {}

  @Post()
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS, UserRole.SUPERVISOR)
  @ApiOperation({ summary: '创建结算单（含费用明细；出货后业务可建·结算串流程 rec；跨公司合并需财务/管理/主管）' })
  // B081 同类：业务能建单，响应也是完整实体（goods/毛利），与列表/详情对他脱敏的口径不一致，一并过 maskSettlement
  async create(@Body() dto: CreateSettlementDto, @Request() req: any) {
    if (dto.material_estimates?.length && !FINANCE_PRIVILEGED(req.user.role)) throw new ForbiddenException('预计金额仅限财务及管理人员填写');
    return maskSettlement(await this.service.create(dto, req.user.id, req.user.role), req.user.role);
  }

  @Get()
  @MenuAccess('settlements')
  @ApiOperation({ summary: '结算单列表（分页；成本/毛利限财务/管理）' })
  async findAll(@Query() query: QuerySettlementDto, @Request() req: any) {
    const page = maskSettlement(await this.service.findAll(query), req.user.role);
    return { ...page, allowed_cost_company_ids: allowedCostCompanies() };
  }

  @Get('aggregate')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '款号/订单累计汇总视图（分批结算后看全款累计，Q18）' })
  aggregate(@Query('style_no') styleNo?: string, @Query('order_id') orderId?: string) {
    return this.service.aggregate(styleNo || undefined, orderId ? +orderId : undefined);
  }

  // 建单前预览自动聚合的成本行（#91）。只读、不落库；角色与 aggregate 一致。
  @Get('cost-preview')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS, UserRole.SUPERVISOR)
  @ApiOperation({ summary: '新建结算单前预览：该订单会自动聚合成哪些成本行（金额限财务/管理）' })
  async costPreview(@Query('order_id', ParseIntPipe) orderId: number, @Request() req: any) {
    return maskCostPreview(await this.service.previewCosts(orderId), req.user.role);
  }

  @Get('order-costs')
  @MenuAccess('settlements')
  orderCosts(@Query('order_id', ParseIntPipe) id: number, @Request() req: any) {
    return this.service.orderCosts(id, FINANCE_PRIVILEGED(req.user.role), undefined, req.user.role === UserRole.BUSINESS);
  }

  @Get(':id/order-costs')
  @MenuAccess('settlements')
  savedOrderCosts(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    return this.service.orderCosts(0, FINANCE_PRIVILEGED(req.user.role), id, req.user.role === UserRole.BUSINESS);
  }

  @Patch(':id/cost-sheet')
  @MenuAccess('settlements')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS)
  saveCostSheet(@Param('id', ParseIntPipe) id: number, @Body() dto: CostSheetDto, @Request() req: any) {
    return this.service.saveCostSheet(id, dto, req.user.id);
  }

  @Patch(':id/material-estimate')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  saveMaterialEstimate(@Param('id', ParseIntPipe) id: number, @Body() dto: MaterialEstimateDto, @Request() req: any) {
    return this.service.saveMaterialEstimate(id, dto, req.user.id);
  }

  @Get('stats')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '列表徽标统计:待收汇/亏损预警/待重算(P2#26)' })
  stats() {
    return this.service.stats();
  }

  @Get('linked-orders')
  @MenuAccess('settlements')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.SUPERVISOR)
  linkedOrders(@Query() query: LinkedOrderQueryDto) {
    return this.service.linkedOrders(query);
  }

  @Get('cross-company-preview')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.SUPERVISOR)
  @ApiOperation({ summary: '跨公司合并结算预览（出口主体收入退税 + 双主体成本合同；内部往来标记剔除）' })
  crossCompanyPreview(@Query() query: CrossCompanyPreviewQueryDto, @Request() req: any) {
    const contractIds = query.contract_ids
      ? String(query.contract_ids).split(',').map(value => Number(value.trim()))
        .filter(value => Number.isSafeInteger(value) && value > 0)
      : undefined;
    return this.service.crossCompanyPreview(
      Number(query.order_id), Number(query.cost_company_id), req.user.role,
      { styleNo: query.style_no, contractIds, internalFactoryIds: query.internal_factory_ids?.split(',').map(Number) },
    );
  }

  @Get(':id/export-data')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.SUPERVISOR)
  @MenuAccess('settlements')
  @ApiOperation({ summary: '结算单导出/打印数据（含跨公司合并主体来源标签与合并含退税净利）' })
  exportData(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    return this.service.exportData(id, req.user.role);
  }

  @Get(':id')
  @MenuAccess('settlements')
  @ApiOperation({ summary: '结算单详情（含费用/回款；成本/毛利限财务/管理）' })
  async findOne(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    return maskSettlement(await this.service.findOne(id, true, req.user.role), req.user.role);
  }

  @Patch(':id')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.SUPERVISOR)
  @ApiOperation({ summary: '编辑结算单（草稿限定；财务两步走——收汇后补汇率/发票金额/费用）' })
  async update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateSettlementDto, @Request() req: any) {
    return maskSettlement(await this.service.update(id, dto, req.user.id, req.user.role), req.user.role);
  }

  @Post(':id/sync-cross-company')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.SUPERVISOR)
  @ApiOperation({ summary: '一键同步双主体数据（出口主体收入退税 + 成本主体面辅料/加工成本，内部往来剔除）' })
  syncCrossCompany(@Param('id', ParseIntPipe) id: number, @Body() dto: SyncCrossCompanyDto, @Request() req: any) {
    return this.service.syncCrossCompany(id, dto, req.user.id, req.user.role);
  }

  @Patch(':id/reopen')
  @MenuAccess('settlements')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '红冲重开（已确认→草稿重算，版本快照留痕，P2#22）' })
  reopen(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    return this.service.reopen(id, req.user.id, req.user.role);
  }

  @Post(':id/costs')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '添加费用明细' })
  addCost(@Param('id', ParseIntPipe) id: number, @Body() dto: AddCostDto) {
    return this.service.addCost(id, dto);
  }

  @Delete(':id/costs/:costId')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '删除成本行（草稿限定；AUTO 行可由「刷新付款汇总」重建）' })
  removeCost(@Param('id', ParseIntPipe) id: number, @Param('costId', ParseIntPipe) costId: number) {
    return this.service.removeCost(id, costId);
  }

  @Post(':id/receipts')
  @Roles(...PAYMENT_SLIP_ROLES) // #130 老板拍板 B1：业务/船务也可登记回款；删除与结算确认仍归财务/管理员
  @ApiOperation({ summary: '登记回款（可带该笔汇率+银行水单；各笔齐备时结算金额=Σ金额×汇率）' })
  // B081：放给了业务/船务，响应却是完整实体（gross_profit/net_profit/goods_amount_tax），绕过了列表/详情的脱敏
  async addReceipt(@Param('id', ParseIntPipe) id: number, @Body() dto: AddReceiptDto, @Request() req: any) {
    return maskSettlement(await this.service.addReceipt(id, dto), req.user.role);
  }

  @Delete(':id/receipts/:receiptId')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '删除收汇记录（草稿限定）' })
  removeReceipt(@Param('id', ParseIntPipe) id: number, @Param('receiptId', ParseIntPipe) receiptId: number) {
    return this.service.removeReceipt(id, receiptId);
  }

  @Get(':id/receipt-allocation')
  @MenuAccess('settlements')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  allocation(@Param('id', ParseIntPipe) id: number) { return this.service.receiptAllocation(id); }

  @Patch(':id/pull-invoice-receipts')
  @MenuAccess('settlements')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '从出口发票同步收汇（按款项占比分摊逐笔收汇，Q12/Q3）' })
  pullInvoiceReceipts(@Param('id', ParseIntPipe) id: number, @Request() req: any, @Body() dto: AllocateReceiptsDto) {
    return this.service.pullInvoiceReceipts(id, req.user.id, dto);
  }

  @Patch(':id/refresh-cost')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.SUPERVISOR)
  @ApiOperation({ summary: '刷新付款汇总（按款号重算总货款；跨公司合并按双主体重拉）' })
  refreshCost(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    return this.service.refreshCost(id, req.user.id, req.user.role);
  }

  @Patch(':id/refund-received')
  @MenuAccess('settlements')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  refundReceived(@Param('id', ParseIntPipe) id: number, @Body() dto: RefundEntryDto, @Request() req: any) {
    return this.service.refundReceived(id, dto, req.user.id);
  }

  @Patch(':id/review-profit')
  @MenuAccess('settlements')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  reviewProfit(@Param('id', ParseIntPipe) id: number, @Body('no_refund') noRefund: boolean, @Request() req: any) {
    return this.service.reviewProfit(id, noRefund === true, req.user.id);
  }

  @Patch(':id/confirm')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '确认结算单（DRAFT→CONFIRMED）' })
  confirm(@Param('id', ParseIntPipe) id: number) {
    return this.service.confirm(id);
  }

  @Delete(':id')
  @MenuAccess('settlements')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '财务、主管或管理员删除尚未登记退税到账的结算草稿' })
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.service.remove(id);
  }
}
