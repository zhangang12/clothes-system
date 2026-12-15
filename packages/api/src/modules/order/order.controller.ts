import { ReviseOrderDto } from './order-revision';
import { OrderRevisionService } from './order-revision.service';
import {
  Controller, Get, Post, Put, Delete, Patch, Body, Param, Query,
  ParseIntPipe, UseGuards, Request,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { UserRole } from '@i9/types';
import { OrderService } from './order.service';
import { maskOrder } from '../../common/masking/field-mask';
import { CreateOrderDto, AddShipmentDto } from './dto/create-order.dto';
import { QueryOrderDto } from './dto/query-order.dto';
import { UpdateOrderDto, UpdateMatrixDto, UpdateOrderMaterialsDto, UpdateCustomerPoDto } from './dto/update-order.dto';

@ApiTags('订单管理')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('orders')
export class OrderController {
  constructor(private readonly service: OrderService, private readonly revisions:OrderRevisionService) {}

  @Post(':id/revisions')
  @Roles(UserRole.ADMIN,UserRole.BUSINESS)
  revise(@Param('id',ParseIntPipe) id:number,@Body() dto:ReviseOrderDto,@Request() req:any){
    return this.revisions.revise(id,dto,req.user);
  }

  @Get(':id/revisions')
  @Roles(UserRole.ADMIN,UserRole.BUSINESS,UserRole.SUPERVISOR)
  history(@Param('id',ParseIntPipe) id:number){return this.revisions.history(id);}

  @Patch(':id/revisions/:rid/approve')
  @Roles(UserRole.ADMIN,UserRole.SUPERVISOR)
  accept(@Param('id',ParseIntPipe) id:number,@Param('rid',ParseIntPipe) rid:number,@Request() req:any){
    return this.revisions.review(id,rid,req.user,true);
  }

  @Patch(':id/revisions/:rid/cancel')
  @Roles(UserRole.ADMIN,UserRole.BUSINESS,UserRole.SUPERVISOR)
  cancel(@Param('id',ParseIntPipe) id:number,@Param('rid',ParseIntPipe) rid:number,@Request() req:any){
    return this.revisions.review(id,rid,req.user,false);
  }

  @Post()
  @Roles(UserRole.ADMIN, UserRole.BUSINESS)
  @ApiOperation({ summary: '创建订单' })
  create(@Body() dto: CreateOrderDto, @Request() req: any) {
    return this.service.create(dto, req.user.id);
  }

  @Get()
  @ApiOperation({ summary: '订单列表（分页；版师/打样脱敏对客单价）' })
  async findAll(@Query() query: QueryOrderDto, @Request() req: any) {
    return maskOrder(await this.service.findAll(query, req.user), req.user.role);
  }

  @Get(':id')
  @ApiOperation({ summary: '订单详情（含用料/出货/尺码矩阵；版师/打样脱敏对客单价）' })
  async findOne(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    return maskOrder(await this.service.findOne(id, req.user), req.user.role);
  }

  @Post('import')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: '在产订单迁移导入（CSV 行，external_no 存原单号，P3#43）' })
  importBatch(@Body('rows') rows: Array<Record<string, any>>, @Request() req: any) {
    return this.service.importBatch(rows ?? [], req.user.id);
  }

  @Post(':id/copy')
  @Roles(UserRole.ADMIN, UserRole.BUSINESS)
  @ApiOperation({ summary: '复制订单（主表+用料+矩阵为新草稿，P3#34）' })
  copy(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    return this.service.copy(id, req.user.id);
  }

  @Put(':id')
  @Roles(UserRole.ADMIN, UserRole.BUSINESS)
  @ApiOperation({ summary: '编辑订单（草稿状态）' })
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateOrderDto) {
    return this.service.update(id, dto);
  }

  @Patch(':id/import-quote/:quoteId')
  @Roles(UserRole.ADMIN, UserRole.BUSINESS)
  @ApiOperation({ summary: '从报价一键导入（基础字段+材料明细，快照）' })
  importFromQuote(@Param('id', ParseIntPipe) id: number, @Param('quoteId', ParseIntPipe) quoteId: number) {
    return this.service.importFromQuote(id, quoteId);
  }

  @Patch(':id/advance')
  @Roles(UserRole.ADMIN, UserRole.BUSINESS)
  @ApiOperation({ summary: '推进订单状态（草稿→已下单→…；下单超阈值需先审批）' })
  advanceStatus(@Param('id', ParseIntPipe) id: number) {
    return this.service.advanceStatus(id);
  }

  @Patch(':id/approve')
  @Roles(UserRole.ADMIN, UserRole.SUPERVISOR)
  @ApiOperation({ summary: '主管审批超阈值订单（待审批→已审批）' })
  approve(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    return this.service.approveOrder(id, req.user.id);
  }

  @Patch(':id/revert')
  @Roles(UserRole.ADMIN, UserRole.BUSINESS)
  @ApiOperation({ summary: '撤回下单（已下单→草稿，可再编辑；已生成合同起不可撤回）' })
  revert(@Param('id', ParseIntPipe) id: number) {
    return this.service.revertToDraft(id);
  }

  @Post(':id/shipments')
  @Roles(UserRole.ADMIN, UserRole.BUSINESS)
  @ApiOperation({ summary: '添加出货记录' })
  addShipment(@Param('id', ParseIntPipe) id: number, @Body() dto: AddShipmentDto, @Request() req: any) {
    return this.service.addShipment(id, dto, req.user.id);
  }

  // 10-23 #172（老板拍板 A）：已生成合同/生产中的订单，改还没下合同的材料行；已下合同的行原样保留
  @Put(':id/materials')
  @Roles(UserRole.ADMIN, UserRole.BUSINESS)
  @ApiOperation({ summary: '改订单里还没下合同的材料行（已生成合同/生产中）' })
  updateOpenMaterials(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateOrderMaterialsDto) {
    return this.service.updateOpenMaterials(id, dto.materials);
  }

  // 11-04 #177（老板拍板）：已生成合同/生产中的订单调整 PO 分配（每个款·色·码合计不变）；角色同编辑订单
  @Patch(':id/po-allocation')
  @Roles(UserRole.ADMIN, UserRole.BUSINESS)
  @ApiOperation({ summary: '调整 PO 分配（已生成合同/生产中，款·色·码合计不变）' })
  updatePoAllocation(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateMatrixDto, @Request() req: any) {
    return this.service.updatePoAllocation(id, dto.matrix_data, req.user.id);
  }

  // 10-28 #176（老板拍板 A）：已生成合同/生产中的订单单独改客户 PO（其余抬头仍锁）；角色同编辑订单
  @Patch(':id/customer-po')
  @Roles(UserRole.ADMIN, UserRole.BUSINESS)
  @ApiOperation({ summary: '单独改客户PO（已生成合同/生产中）' })
  updateCustomerPo(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateCustomerPoDto, @Request() req: any) {
    return this.service.updateCustomerPo(id, dto.customer_po, req.user.id);
  }

  @Patch(':id/matrix')
  @Roles(UserRole.ADMIN, UserRole.BUSINESS)
  @ApiOperation({ summary: '更新尺码矩阵' })
  updateMatrix(@Param('id', ParseIntPipe) id: number, @Body() body: UpdateMatrixDto) {
    return this.service.updateMatrix(id, body.matrix_data);
  }

  @Delete(':id')
  @Roles(UserRole.ADMIN, UserRole.BUSINESS)
  @ApiOperation({ summary: '删除订单（草稿状态，逻辑删除）' })
  remove(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    return this.service.remove(id, req.user);
  }
}
