import {
  Controller, Get, Post, Delete, Patch, Body, Param, Query,
  ParseIntPipe, UseGuards, Request,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { MenuGuard, MenuAccess } from '../../common/guards/menu.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { UserRole } from '@i9/types';
import { ReconciliationService } from './reconciliation.service';
import { CreateReconciliationDto } from './dto/create-reconciliation.dto';
import { GenerateLaborDto } from './dto/generate-labor.dto';
import { QueryReconciliationDto } from './dto/query-reconciliation.dto';
import { UpdateReconciliationDraftDto } from './dto/update-reconciliation-draft.dto';
import { ReturnContractDto } from './dto/return-contract.dto';
import { ReviewReconciliationDto } from './dto/review-reconciliation.dto';

@ApiTags('对账管理')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, MenuGuard)
@Controller('reconciliations')
export class ReconciliationController {
  constructor(private readonly service: ReconciliationService) {}

  @Post()
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS)
  @ApiOperation({ summary: '创建对账单（含出货明细/无合同费用明细；业务员可建·补充确认v1.1）' })
  create(@Body() dto: CreateReconciliationDto, @Request() req: any) {
    return this.service.create(dto, req.user.id);
  }

  @Post('labor')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS)
  @ApiOperation({ summary: '样衣打样工时对账：勾选多款样衣合并生成工时对账单（同一版师）' })
  generateLabor(@Body() dto: GenerateLaborDto, @Request() req: any) {
    return this.service.generateLabor(dto, req.user.id);
  }

  // 只读接口按「对账管理」菜单授权（B079 同类）：能看见这个菜单的人才能读，不再任何登录账号都能拉全部财务数据；
  // 不收窄 @Roles——版师/打样默认菜单里有对账，那是定过的口径，账号级菜单配置由主管掌握
  @Get()
  @MenuAccess('reconciliations')
  @ApiOperation({ summary: '对账单列表（分页）' })
  findAll(@Query() query: QueryReconciliationDto) {
    return this.service.findAll(query);
  }

  // #171：业务下拉选项。须声明在 :id 之前，否则 'owners' 先被 ParseIntPipe 当 id 拦成 400
  @Get('owners')
  @MenuAccess('reconciliations')
  @ApiOperation({ summary: '对账单的业务员选项（建过对账单的人）' })
  listOwners() {
    return this.service.listOwners();
  }

  @Get('review-inbox')
  @Roles(UserRole.BUSINESS)
  @MenuAccess('reconciliations')
  @ApiOperation({ summary: '归属当前业务员的待复核对账单' })
  reviewInbox(@Request() req: any) {
    return this.service.reviewInbox(req.user.id);
  }

  @Get('approval-inbox')
  @Roles(UserRole.SUPERVISOR)
  @MenuAccess('reconciliations')
  @ApiOperation({ summary: '当前主管可审批的对账单' })
  approvalInbox(@Request() req: any) {
    return this.service.approvalInbox(req.user.id);
  }

  @Get(':id')
  @MenuAccess('reconciliations')
  @ApiOperation({ summary: '对账单详情（含出货明细）' })
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.service.findOne(id);
  }

  @Patch(':id/submit')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS)
  @ApiOperation({ summary: '提交（后台自建单 DRAFT→REVIEWED，提交即算业务复核）' })
  submit(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    return this.service.submit(id, { id: req.user.id });
  }

  // #178（11-04 老板拍板）：业务复核，可加扣款；归属业务员，主管/管理员可代；#234 可附复核备注
  @Patch(':id/review')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.BUSINESS)
  @ApiOperation({ summary: '业务复核（PENDING→REVIEWED，可加扣款与复核备注）' })
  review(@Param('id', ParseIntPipe) id: number, @Body() dto: ReviewReconciliationDto, @Request() req: any) {
    return this.service.review(id, { id: req.user.id, role: req.user.role }, dto.deductions, dto.business_remark);
  }

  // 只有主管能批（老板「领导就是主管」）：只挂 SUPERVISOR，管理员在守卫这一关就过不去；服务里再判复核人≠审批人
  @Patch(':id/confirm')
  @Roles(UserRole.SUPERVISOR)
  @ApiOperation({ summary: '主管审批（REVIEWED→CONFIRMED，复核人不能审批）' })
  confirm(@Param('id', ParseIntPipe) id: number, @Body('over_reason') overReason: string | undefined, @Request() req: any) {
    return this.service.confirm(id, overReason, { id: req.user.id, role: req.user.role });
  }

  @Patch(':id/return-contract')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @MenuAccess('reconciliations')
  @ApiOperation({ summary: '将符合条件的已确认对账单退回原合同，发货批次重新审批' })
  returnContract(@Param('id',ParseIntPipe) id:number,@Body() dto:ReturnContractDto,@Request() req:any) {
    return this.service.returnConfirmed(id,dto.reason,dto.cancel_requests,req.user);
  }

  @Patch(':id/reject')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.BUSINESS)
  @ApiOperation({ summary: '整单退回（→草稿，释放批次）；to_business=true 时主管退回业务（REVIEWED→PENDING）' })
  reject(
    @Param('id', ParseIntPipe) id: number,
    @Body('remark') remark: string | undefined,
    @Body('to_business') toBusiness: boolean | undefined,
    @Request() req: any,
  ) {
    return this.service.reject(id, remark, { id: req.user.id, role: req.user.role }, toBusiness === true);
  }

  // 改草稿（2026-08-11 ZYT：草稿能不能改/删）。只放开非结构性字段——批次与费用行改动
  // 牵扯占用释放与金额重算，风险高收益低，建错了删掉重建更稳
  @Patch(':id')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE, UserRole.BUSINESS)
  @ApiOperation({ summary: '修改草稿态对账单（发票/税率/说明；业务限本人创建的）' })
  updateDraft(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateReconciliationDraftDto, // B068：真 DTO 进全局 ValidationPipe，NaN/越列宽税率在门口拦下
    @Request() req: any,
  ) {
    return this.service.updateDraft(id, dto, { id: req.user.id, role: req.user.role });
  }

  @Delete(':id')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)
  @MenuAccess('reconciliations')
  @ApiOperation({ summary: '删除对账单（草稿状态，逻辑删除）' })
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.service.remove(id);
  }
}
