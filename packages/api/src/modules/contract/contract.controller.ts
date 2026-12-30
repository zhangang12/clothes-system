import {
  Controller, Get, Post, Delete, Patch, Body, Param, Query,
  ParseIntPipe, UseGuards, Request, Optional,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiProperty } from '@nestjs/swagger';
import { IsEnum } from 'class-validator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { MenuGuard, MenuAccess } from '../../common/guards/menu.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { UserRole } from '@i9/types';
import { ContractService } from './contract.service';
import { ContractRevisionService } from './contract-revision.service';
import { maskContract } from '../../common/masking/field-mask';
import { ContractStatus } from './contract.entity';
import { CreateContractDto } from './dto/create-contract.dto';
import { GenerateFromOrderDto } from './dto/generate-from-order.dto';
import { UpdateContractDto } from './dto/update-contract.dto';
import { QueryContractDto } from './dto/query-contract.dto';
import { ApproveShipmentDto } from './dto/approve-shipment.dto';
import { PaperStampContractDto } from './dto/paper-stamp-contract.dto';
import { CreateContractRevisionDto, ReviewContractRevisionDto } from './dto/revise-contract.dto';

// 合同状态更新 DTO（2026-07-19 排查 L6）：status 必须过 class-validator 枚举校验，
// 非法值在入口 400，不再裸打到 MySQL enum 列报 500
export class UpdateContractStatusDto {
  @ApiProperty({ enum: ContractStatus, description: '目标状态（ACTIVE/COMPLETED/CANCELLED）' })
  @IsEnum(ContractStatus)
  status: ContractStatus;
}

@ApiTags('合同管理')
@ApiBearerAuth()
// 只读接口按「合同」菜单授权（B003/B079，2026-09-20 审查）：此前列表/详情/日志三个 GET 无任何角色限制。
// 不用收窄的 @Roles 砍版师/打样（他们默认菜单里有合同，老板定过的口径），价格靠 maskContract 脱敏；
// MenuGuard 认账号级 menu_keys，与侧栏同一套口径（先例 feedback.controller）
@UseGuards(JwtAuthGuard, RolesGuard, MenuGuard)
@Controller('contracts')
export class ContractController {
  constructor(
    private readonly service: ContractService,
    @Optional() private readonly revisions?: ContractRevisionService,
  ) {}

  @Post()
  @Roles(UserRole.ADMIN, UserRole.BUSINESS)
  @ApiOperation({ summary: '创建合同（含材料明细）' })
  create(@Body() dto: CreateContractDto, @Request() req: any) {
    return this.service.create(dto, req.user.id);
  }

  @Post('generate-from-order/:orderId')
  @Roles(UserRole.ADMIN, UserRole.BUSINESS)
  @ApiOperation({ summary: '为订单材料生成材料合同（按供应商拆单；可传 material_ids 分批下，不传=只为尚未下单的行）' })
  generateFromOrder(
    @Param('orderId', ParseIntPipe) orderId: number,
    @Body() dto: GenerateFromOrderDto,
    @Request() req: any,
  ) {
    return this.service.generateFromOrder(orderId, req.user.id, dto?.material_ids);
  }

  // 价格提示/按款号查合同均含供应商成本价（unit_price/total_amount），属脱敏基建覆盖范围
  // （2026-07-19 排查 M3）：补齐 @Roles 挡版师/打样，返回统一过 maskContract 兜底
  @Get('price-hint')
  @Roles(UserRole.ADMIN, UserRole.BUSINESS, UserRole.FINANCE, UserRole.SUPERVISOR)
  @ApiOperation({ summary: '历史同款价格提示（同款号+品名最近合同单价，P3#41）' })
  async priceHint(
    @Query('style_no') styleNo: string,
    @Query('item_name') itemName: string | undefined,
    @Request() req: any,
  ) {
    return maskContract(await this.service.priceHint(styleNo ?? '', itemName), req.user.role);
  }

  @Get('by-style')
  @Roles(UserRole.ADMIN, UserRole.BUSINESS, UserRole.FINANCE, UserRole.SUPERVISOR)
  @ApiOperation({ summary: '按款号列出合同（对账/付款「搜款号→选合同」，带出工厂）' })
  async byStyle(@Query('style_no') styleNo: string, @Request() req: any) {
    return maskContract(await this.service.contractsByStyle(styleNo ?? ''), req.user.role);
  }

  // #135 预付款挑多张合同：一次输多个订单号/PO 号/款号/合同号。与 by-style 同一档角色与脱敏
  @Get('search')
  @Roles(UserRole.ADMIN, UserRole.BUSINESS, UserRole.FINANCE, UserRole.SUPERVISOR)
  @ApiOperation({ summary: '一次搜多个号找合同（订单号/客户PO号/款号/合同号，空格或逗号分隔；可限定工厂）' })
  async searchMulti(@Query('q') q: string, @Query('factory_id') factoryId: string | undefined, @Request() req: any) {
    const fid = Number(factoryId) > 0 ? Number(factoryId) : undefined;
    return maskContract(await this.service.searchContractsMulti(q ?? '', fid), req.user.role);
  }

  @Get()
  @MenuAccess('contracts')
  @ApiOperation({ summary: '合同列表（分页；版师/打样脱敏供应商成本）' })
  async findAll(@Query() query: QueryContractDto, @Request() req: any) {
    return maskContract(await this.service.findAll(query), req.user.role);
  }

  @Get(':id')
  @MenuAccess('contracts')
  @ApiOperation({ summary: '合同详情（含材料明细；版师/打样脱敏供应商成本）' })
  async findOne(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    return maskContract(await this.service.findOne(id), req.user.role);
  }

  // B003：日志里曾把自动开通的门户账号与初始密码写进 remark（service.push 已改为不含密码的文案），
  // 接口本身此前也无任何限制——没有合同菜单的账号（如财务默认菜单）一律 403
  @Get(':id/logs')
  @MenuAccess('contracts')
  @ApiOperation({ summary: '合同门户操作日志' })
  getLogs(@Param('id', ParseIntPipe) id: number) {
    return this.service.getLogs(id);
  }

  @Get(':id/revisions')
  @MenuAccess('contracts')
  @Roles(UserRole.ADMIN, UserRole.BUSINESS, UserRole.FINANCE, UserRole.SUPERVISOR)
  @ApiOperation({ summary: '合同明细/单价变更历史与待审批记录' })
  async listRevisions(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    const list = await this.revisions!.history(id);
    return maskContract(list, req.user.role);
  }

  @Post(':id/revisions')
  @Roles(UserRole.ADMIN, UserRole.BUSINESS)
  @ApiOperation({ summary: '提交已签合同明细/单价变更申请（待主管审批生效）' })
  submitRevision(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateContractRevisionDto,
    @Request() req: any,
  ) {
    return this.revisions!.submit(id, dto, req.user);
  }

  @Patch(':id/revisions/:rid/approve')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR)
  @ApiOperation({ summary: '主管审批通过已签合同明细/单价变更并生效' })
  approveRevision(
    @Param('id', ParseIntPipe) id: number,
    @Param('rid', ParseIntPipe) rid: number,
    @Body() dto: ReviewContractRevisionDto,
    @Request() req: any,
  ) {
    return this.revisions!.approve(id, rid, req.user, dto?.remark);
  }

  @Patch(':id/revisions/:rid/reject')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR)
  @ApiOperation({ summary: '主管驳回待审批的合同变更申请' })
  rejectRevision(
    @Param('id', ParseIntPipe) id: number,
    @Param('rid', ParseIntPipe) rid: number,
    @Body() dto: ReviewContractRevisionDto,
    @Request() req: any,
  ) {
    return this.revisions!.reject(id, rid, req.user, dto?.remark);
  }

  @Patch(':id/revisions/:rid/cancel')
  @Roles(UserRole.ADMIN, UserRole.BUSINESS, UserRole.SUPERVISOR)
  @ApiOperation({ summary: '撤回待审批的合同变更申请（提交人本人或主管/管理员）' })
  cancelRevision(
    @Param('id', ParseIntPipe) id: number,
    @Param('rid', ParseIntPipe) rid: number,
    @Request() req: any,
  ) {
    return this.revisions!.cancel(id, rid, req.user);
  }

  @Patch(':id')
  @Roles(UserRole.ADMIN, UserRole.BUSINESS)
  @ApiOperation({ summary: '编辑合同（草稿全字段可改；推送后仅备注可改，E5 锁定）' })
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateContractDto) {
    return this.service.update(id, dto);
  }

  @Patch(':id/push')
  @Roles(UserRole.ADMIN, UserRole.BUSINESS)
  @ApiOperation({ summary: '推送合同至供应商门户（DRAFT→PUSHED；超阈值需先审批）' })
  push(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    return this.service.push(id, req.user.username);
  }

  @Patch(':id/recall')
  @Roles(UserRole.ADMIN, UserRole.BUSINESS)
  @ApiOperation({ summary: '撤销推送（PUSHED→DRAFT，供应商未盖章前可撤回修改后重推）' })
  recall(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    return this.service.recall(id, req.user.username);
  }

  // 2026-12-09 单票核对闭环 §2.1：PC 端补传纸质盖章件（历史/线下签约合同没有门户电子章，此前无入口可闭环）
  @Patch(':id/paper-stamp')
  @Roles(UserRole.ADMIN, UserRole.BUSINESS)
  @ApiOperation({ summary: 'PC 端补传纸质盖章件（留痕并闭环签章核对）' })
  paperStamp(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PaperStampContractDto,
    @Request() req: any,
  ) {
    return this.service.paperStamp(id, dto, req.user);
  }

  @Patch(':id/approve')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR)
  @ApiOperation({ summary: '主管审批超阈值合同（待审批→已审批）' })
  approve(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    return this.service.approveContract(id, req.user.id);
  }

  @Patch(':id/shipments/:sid/approval')
  @Roles(UserRole.ADMIN, UserRole.BUSINESS, UserRole.SUPERVISOR)
  @ApiOperation({ summary: '审批发货批次（通过后供应商门户方可勾选该批次对账，设计稿 门户 B2）' })
  approveShipment(
    @Param('id', ParseIntPipe) id: number,
    @Param('sid', ParseIntPipe) sid: number,
    @Body() dto: ApproveShipmentDto, // B118：过 DTO 校验，字符串 "false" 在入口 400，不再被当成通过
    @Request() req: any,
  ) {
    return this.service.approveShipment(id, sid, req.user.id, dto.approve !== false);
  }

  @Patch(':id/status')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: '更新合同状态（状态机白名单流转；有对账/付款关联禁止直接作废）' })
  updateStatus(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateContractStatusDto) {
    return this.service.updateStatus(id, dto.status);
  }

  // 10-23 #174 老板拍板「放开」：业务可删自己建的草稿合同（误点「生成合同」能自己撤），管理员不限；归属在 service 里判
  @Delete(':id')
  @Roles(UserRole.ADMIN, UserRole.BUSINESS)
  @ApiOperation({ summary: '删除合同（草稿状态，逻辑删除；业务只能删自己建的）' })
  remove(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    return this.service.remove(id, req.user);
  }
}
