import {
  Controller, Get, Post, Put, Delete, Patch, Body, Param, Query,
  BadRequestException, ParseIntPipe, DefaultValuePipe, UseGuards, Request,
  UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiConsumes } from '@nestjs/swagger';
import { writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { MenuGuard, MenuAccess } from '../../common/guards/menu.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { UserRole, PAYMENT_SLIP_ROLES } from '@i9/types';
import { FileService } from '../../common/services/file.service';
import { readPaymentReceipt, readBankSlip } from '../upload/invoice-ocr';
import { PaymentService } from './payment.service';
import { ConfirmContractAllocationsDto, CreatePrepaymentDto } from './dto/create-prepayment.dto';
import { UpdatePrepaymentDto } from './dto/update-prepayment.dto';
import { CreatePaymentRequestDto } from './dto/create-payment-request.dto';
import { UpdatePaymentRequestDto } from './dto/update-payment-request.dto';
import { VoidPaymentRequestDto } from './dto/void-payment-request.dto';
import { LinkPaymentContractDto } from './dto/link-contract.dto';
import { AddPaymentRecordDto } from './dto/add-payment-record.dto';
import { AttachPrepayStatementDto } from './dto/attach-prepay-statement.dto';
import { AttachPrepayInvoiceDto } from './dto/attach-prepay-invoice.dto';
import { AttachPrInvoiceDto } from './dto/attach-pr-invoice.dto';
import { PrLineDto, AttachLineInvoiceDto } from './dto/pr-line.dto';
import { PrepaymentSlipDto } from './dto/prepayment-slip.dto';
import { MarkPaidDto } from './dto/mark-paid.dto';
import { ApprovePaymentRequestDto, PrepayOffsetDto, SelectOffsetsDto, ReverseOffsetDto } from './dto/prepay-offset.dto';
import { QueryPaymentRequestDto } from './dto/query-payment-request.dto';
import { QueryFactoryStatementDto } from './dto/query-factory-statement.dto';

// B079：只读接口此前无任何权限声明（RolesGuard 无声明即放行），任何内部账号都能拉全部付款申请（含供应商银行账号）。
// 按「付款管理」菜单授权（MenuGuard，与侧栏同一份 resolveMenuKeys 口径）：看得见这个菜单的人才能调它的读取接口，
// 不用收窄 @Roles 去砍版师/打样默认菜单里的付款（那是老板定过的口径）。
@ApiTags('付款管理')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard, MenuGuard)
@Controller('payments')
export class PaymentController {
  constructor(private readonly service: PaymentService, private readonly files: FileService) {}

  // ——— Prepayment ———
  // 与「创建付款申请」同一档放开到业务（2026-08-22 用户拍板）：登记一笔预付本身是发起动作，
  // 而这笔钱要真花出去，仍须走付款申请并由管理员/财务审批（冲抵就发生在 approve 那一步），
  // 所以业务能登记、但动不了钱。审批/实付/删除维持只给管理员与财务。
  @Post('prepayments')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS)
  @ApiOperation({ summary: '创建预付款（管理员/主管/财务/业务）' })
  createPrepayment(@Body() dto: CreatePrepaymentDto, @Request() req: any) {
    return this.service.createPrepayment(dto, req.user.id);
  }

  // #220 王玲「预付款无法更改调整」：允许编辑调整（经办人可改本人，财务/主管/管理员可改任意）
  @Put('prepayments/:id')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS)
  @ApiOperation({ summary: '编辑调整预付款（经办人本人 / 财务 / 主管 / 管理员）' })
  updatePrepayment(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdatePrepaymentDto, @Request() req: any) {
    return this.service.updatePrepayment(id, dto, req.user);
  }

  // #220 删除误录预付款（仅未冲抵且未传水单）
  @Delete('prepayments/:id')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS)
  @ApiOperation({ summary: '删除未冲抵且未传水单的预付款（经办人本人 / 财务 / 主管 / 管理员）' })
  deletePrepayment(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    return this.service.deletePrepayment(id, req.user);
  }

  // #214 qiao「付款里上传的银行水单可以直接读取银行流水号、日期及金额」：
  // multipart 原文件只用于识别、不落盘（落盘仍走各单据自己的挂水单接口），避免产生孤儿附件。
  // 20MB 上限由 PaymentModule 的 MulterModule（memoryStorage）把关，图片+PDF 白名单在这里再判一次；
  // 识别不到返回 null（绝不编造），只有识别服务超时/忙时才带 message 提示人工填写。
  @Post('ocr-slip')
  @Roles(...PAYMENT_SLIP_ROLES)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: '识别银行水单：银行流水号 / 交易日期 / 金额（图片或 PDF，≤20MB）' })
  @UseInterceptors(FileInterceptor('file'))
  async ocrSlip(@UploadedFile() file: Express.Multer.File) {
    if (!file?.buffer?.length) throw new BadRequestException('请选择要识别的银行水单（图片或 PDF）');
    const mime = String(file.mimetype || '').toLowerCase();
    const name = String(file.originalname || '');
    const ext = (name.match(/\.(png|jpe?g|webp|pdf)$/i)?.[0] || '').toLowerCase();
    const allowed = /^(image\/(png|jpe?g|webp)|application\/pdf)$/.test(mime) || !!ext;
    if (!allowed) throw new BadRequestException('仅支持 PNG/JPG/WEBP 图片或 PDF 格式的银行水单');
    const suffix = ext || (mime === 'application/pdf' ? '.pdf' : '.png');
    const temp = join(tmpdir(), `bank-slip-${randomUUID()}${suffix}`);
    await writeFile(temp, file.buffer);
    try {
      return await readBankSlip(temp);
    } finally {
      await unlink(temp).catch(() => undefined);
    }
  }

  @Post('prepayments/:id/contract-allocations')
  @MenuAccess('payments')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '按原始凭证核实历史合并预付款的合同分摊' })
  confirmContractAllocations(@Param('id', ParseIntPipe) id: number, @Body() dto: ConfirmContractAllocationsDto, @Request() req: any) {
    return this.service.confirmContractAllocations(id, dto, req.user.id);
  }

  @Get('prepayments')
  @MenuAccess('payments')
  @ApiOperation({ summary: '预付款列表' })
  findPrepayments(
    @Query('factory_id') factoryId?: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number = 1,
    @Query('size', new DefaultValuePipe(20), ParseIntPipe) size: number = 20,
  ) {
    return this.service.findPrepayments(factoryId ? Number(factoryId) : undefined, page, size);
  }

  // 跟着创建一起放开：能登记预付却看不到余额，登记完就是一笔糊涂账
  // #134：预付款挂水单（只写附件，不动金额）。范围与付款申请挂水单同一份 PAYMENT_SLIP_ROLES
  @Patch('prepayments/:id/slip')
  @Roles(...PAYMENT_SLIP_ROLES)
  @ApiOperation({ summary: '给预付款挂/换银行水单（不改金额与余额）' })
  attachPrepaySlip(@Param('id', ParseIntPipe) id: number, @Body() dto: MarkPaidDto, @Request() req: any) {
    return this.service.attachPrepaySlip(id, dto.slip_url, req.user.id, dto.bank_serial_no);
  }

  @Get('prepayments/:id/slips')
  @MenuAccess('payments')
  getPrepaymentSlips(@Param('id', ParseIntPipe) id: number) {
    return this.service.getPrepaymentSlips(id);
  }

  @Post('prepayments/:id/slips/:key/recognize')
  @MenuAccess('payments')
  @Roles(...PAYMENT_SLIP_ROLES)
  async recognizeSlip(@Param('id', ParseIntPipe) id: number, @Param('key') key: string) {
    const {items} = await this.service.getPrepaymentSlips(id);
    const row = items.find(i => i.slip_key === key);
    const url = row?.slip_url || '';
    if (!/^\/api\/v1\/uploads\/file\?p=(?:private|misc)%2F\d{4}%2F\d{2}%2F[a-f\d-]{36}\.(?:png|jpe?g|webp|pdf)$/i.test(url)) {
      throw new BadRequestException('请重新上传可读取的银行回单');
    }
    const path = this.files.resolvePath(decodeURIComponent(url.split('?p=')[1]));
    if (!path) throw new BadRequestException('未找到已登记的水单原件，请重新上传');
    return {url,...await readPaymentReceipt(path)};
  }

  @Post('prepayments/:id/slips')
  @MenuAccess('payments')
  @Roles(...PAYMENT_SLIP_ROLES)
  savePrepaymentSlipDetail(@Param('id', ParseIntPipe) id: number, @Body() dto: PrepaymentSlipDto, @Request() req: any) {
    return this.service.savePrepaymentSlipDetail(id, dto, req.user.id);
  }

  // #145：预付款挂对账单附件（图片/PDF/Excel，可多份）。与挂水单同一批角色
  @Patch('prepayments/:id/statement')
  @Roles(...PAYMENT_SLIP_ROLES)
  @ApiOperation({ summary: '给预付款挂/换对账单附件（不改金额与余额；传空串可清除）' })
  attachPrepayStatement(@Param('id', ParseIntPipe) id: number, @Body() dto: AttachPrepayStatementDto) {
    return this.service.attachPrepayStatement(id, dto.statement_url ?? '');
  }

  // #170：预付款挂/换发票（发票号 + 附件）。与挂水单、对账单同一批角色
  @Patch('prepayments/:id/invoice')
  @Roles(...PAYMENT_SLIP_ROLES)
  @ApiOperation({ summary: '给预付款挂/换发票（不改金额与余额；不传不改，传空串清除）' })
  attachPrepayInvoice(@Param('id', ParseIntPipe) id: number, @Body() dto: AttachPrepayInvoiceDto) {
    return this.service.attachPrepayInvoice(id, dto);
  }

  @Get('prepayments/contract-balances')
  @MenuAccess('payments')
  @ApiOperation({ summary: '按合同查询可登记的预付款余额' })
  getContractPrepaymentBalances(
    @Query('factory_id', ParseIntPipe) factoryId: number,
    @Query('contract_ids') ids: string,
    @Query('exclude_prepayment_id') excludePrepaymentId?: string,
  ) {
    if (typeof ids !== 'string' || !/^[1-9]\d*(,[1-9]\d*)*$/.test(ids)) {
      throw new BadRequestException('请选择有效的合同');
    }
    let excludeId: number | undefined;
    if (excludePrepaymentId != null && excludePrepaymentId !== '') {
      if (!/^[1-9]\d*$/.test(excludePrepaymentId)) throw new BadRequestException('预付款参数不合法');
      excludeId = Number(excludePrepaymentId);
    }
    return this.service.getContractPrepaymentBalances(factoryId, ids.split(',').map(Number), excludeId);
  }

  @Get('prepayments/balance-breakdown')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS)
  @ApiOperation({ summary: '预付款余额拆解（工厂合计 + 指定合同估算，只读）' })
  getPrepayBalanceBreakdown(
    @Query('factory_id', ParseIntPipe) factoryId: number,
    @Query('contract_id') contractId?: string,
  ) {
    if (contractId != null && contractId !== '') {
      if (!/^[1-9]\d*$/.test(contractId)) throw new BadRequestException('合同参数不合法');
      return this.service.getPrepayBalanceBreakdown(factoryId, Number(contractId));
    }
    return this.service.getPrepayBalanceBreakdown(factoryId);
  }

  @Get('prepayments/balance')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS)
  @ApiOperation({ summary: '查询工厂预付款余额（管理员/主管/财务/业务）' })
  getPrepayBalance(@Query('factory_id', ParseIntPipe) factoryId: number) {
    return this.service.getAvailablePrepayBalance(factoryId);
  }

  // ——— Payment Request ———
  @Post('requests')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS)
  @ApiOperation({ summary: '创建付款申请（业务可发起无合同付款，P3#40/对账E3）' })
  createPaymentRequest(@Body() dto: CreatePaymentRequestDto, @Request() req: any) {
    return this.service.createPaymentRequest(dto, req.user.id);
  }

  // #135 合并付款：挑对账单（某工厂已确认、还没申请满的）。与建单同一档角色
  @Get('payable-reconciliations')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS)
  @ApiOperation({ summary: '某工厂可申请付款的对账单（已确认、未申请满；含已申请与剩余金额）' })
  findPayableReconciliations(@Query('factory_id', ParseIntPipe) factoryId: number) {
    return this.service.findPayableReconciliations(factoryId);
  }

  @Get('requests')
  @MenuAccess('payments')
  @ApiOperation({ summary: '付款申请列表（工厂+申请日期组合检索；reconcile_id 可按对账单反查）' })
  // 散参收为 DTO：原 10 个 Query 参数散落无校验，收敛后 forbidNonWhitelisted 生效，
  // 但日期/状态字段用 @IsString() 宽松校验——前端清空筛选项时发出空串 ''（不通过 IsDateString/IsEnum）
  findPaymentRequests(@Query() query: QueryPaymentRequestDto) {
    return this.service.findPaymentRequests(query);
  }

  // #167 申请人筛选的下拉选项。与列表同一道菜单授权；要在 requests/:id 之前声明
  @Get('requests/applicants')
  @MenuAccess('payments')
  @ApiOperation({ summary: '提过付款申请的人（申请人筛选下拉，#167）' })
  listApplicants() {
    return this.service.listApplicants();
  }

  // 工厂账单（2026-08-11 qiao）。**不额外加 @Roles**：内容与本页两个 Tab 列表逐字段一致，
  // 只是按工厂汇到一起，没有新增任何暴露面；加了反而让业务看不到导出按钮、又来一条"找不到入口"。
  @Get('factory-statement')
  @MenuAccess('payments')
  @ApiOperation({ summary: '工厂账单：某工厂的付款申请/实付记录/预付款/对账单 + 汇总（导出用）' })
  getFactoryStatement(@Query() query: QueryFactoryStatementDto) {
    return this.service.getFactoryStatement(query.factory_id, query.start_date, query.end_date);
  }

  @Patch('requests/:id/submit')
  @MenuAccess('payments')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS)
  @ApiOperation({ summary: '提交付款申请（默认不冲抵）' })
  submitPaymentRequest(@Param('id', ParseIntPipe) id: number, @Request() req: any, @Body() dto: SelectOffsetsDto) {
    return this.service.submitPaymentRequest(id, req.user, dto);
  }

  @Patch('requests/:id/approve')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '审批通过（PENDING→APPROVED）+ 冲抵预付款；已批准的单上有追加行时只审这些行' })
  approvePaymentRequest(@Param('id', ParseIntPipe) id: number, @Body() dto: ApprovePaymentRequestDto, @Request() req: any) {
    return this.service.approvePaymentRequest(id, req.user.id, dto?.prepay_offset, dto);
  }

  // #160：已批准、未付清的申请用该厂预付余额冲抵（不记付款流水；抵完即已付）
  @Patch('requests/:id/prepay-offset')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '已批准未付清的付款申请用预付冲抵（#160）' })
  offsetWithPrepay(@Param('id', ParseIntPipe) id: number, @Body() dto: PrepayOffsetDto, @Request() req: any) {
    return this.service.offsetWithPrepay(id, dto.amount, req.user.id, dto);
  }

  @Get('requests/:id/offset-options')
  @MenuAccess('payments')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS)
  offsetOptions(@Param('id', ParseIntPipe) id: number) {
    return this.service.offsetOptions(id);
  }

  @Patch('requests/:id/offsets/:offsetId/reverse')
  @MenuAccess('payments')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS)
  @ApiOperation({ summary: '撤销指定的预付冲抵，原路返还余额' })
  reverseOffset(@Param('id', ParseIntPipe) id: number, @Param('offsetId', ParseIntPipe) offsetId: number,
    @Body() dto: ReverseOffsetDto, @Request() req: any) {
    return this.service.reverseOffset(id, offsetId, dto.reason, req.user);
  }

  @Patch('requests/:id/reject')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '驳回付款申请（PENDING→REJECTED）；已批准的单上有追加行时只驳回这些行' })
  rejectPaymentRequest(
    @Param('id', ParseIntPipe) id: number,
    @Request() req: any,
    @Body('reason') reason: string,
  ) {
    return this.service.rejectPaymentRequest(id, req.user.id, reason);
  }

  @Post('requests/:id/records')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '分批付款登记（多次付款自动累计已付/未付，余额=0 整单转已付清，设计稿 06 v1.1）' })
  addRecord(@Param('id', ParseIntPipe) id: number, @Body() dto: AddPaymentRecordDto, @Request() req: any) {
    return this.service.addPaymentRecord(id, dto, req.user.id);
  }

  @Get('requests/:id/records')
  @MenuAccess('payments')
  @ApiOperation({ summary: '付款申请的分批付款记录' })
  getRecords(@Param('id', ParseIntPipe) id: number) {
    return this.service.getPaymentRecords(id);
  }

  // #151：只读详情。与列表同一道菜单授权（看得见「付款管理」就能看详情），不另加 @Roles
  @Get('requests/:id')
  @MenuAccess('payments')
  @ApiOperation({ summary: '付款申请只读详情（对账单号/合同号/经办人姓名/付款流水）' })
  getRequestDetail(@Param('id', ParseIntPipe) id: number) {
    return this.service.getPaymentRequestDetail(id);
  }

  // #155：已批准/已付款的申请补传发票（10-01 #163 起待审批也可）。范围与挂水单相同（PAYMENT_SLIP_ROLES，前端按钮共用）
  @Patch('requests/:id/invoice')
  @Roles(...PAYMENT_SLIP_ROLES)
  @ApiOperation({ summary: '给已批准/已付款的申请补传发票（只改发票号与附件）' })
  attachInvoice(@Param('id', ParseIntPipe) id: number, @Body() dto: AttachPrInvoiceDto) {
    return this.service.attachInvoice(id, dto);
  }

  // ===== #157 明细行（qiao：一张付款申请里每月加一行费用）=====
  // 追加：建单人与财务/管理员（service 判归属）；业务能进这个口，跟「建单」同一档
  @Post('requests/:id/lines')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS)
  @ApiOperation({ summary: '批准后追加一行费用（非合同付款；追加的行单独审批）' })
  appendLine(@Param('id', ParseIntPipe) id: number, @Body() dto: PrLineDto, @Request() req: any) {
    return this.service.appendLine(id, dto, { id: req.user.id, role: req.user.role });
  }

  @Delete('requests/:id/lines/:lineId')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS)
  @ApiOperation({ summary: '撤回批准后追加、还没审批的行（追加人本人或财务/管理员）' })
  withdrawLine(@Param('id', ParseIntPipe) id: number, @Param('lineId', ParseIntPipe) lineId: number, @Request() req: any) {
    return this.service.withdrawLine(id, lineId, { id: req.user.id, role: req.user.role });
  }

  // 行发票与单头补传发票同一范围（PAYMENT_SLIP_ROLES）
  @Patch('requests/:id/lines/:lineId/invoice')
  @Roles(...PAYMENT_SLIP_ROLES)
  @ApiOperation({ summary: '给某一行传/换发票（只改这一行的发票号与附件）' })
  attachLineInvoice(@Param('id', ParseIntPipe) id: number, @Param('lineId', ParseIntPipe) lineId: number, @Body() dto: AttachLineInvoiceDto) {
    return this.service.attachLineInvoice(id, lineId, dto);
  }

  @Patch('requests/:id/close')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '结束本单（已付清、无待审批行；之后不能再追加）' })
  closeRequest(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    return this.service.closeRequest(id, req.user.id);
  }

  // #130 起业务/船务可传水单，范围与前端按钮共用 PAYMENT_SLIP_ROLES。
  // 2026-10-12 #166 老板拍板「乙」：已批准的单传水单即按未付余额付清（补付款记录、整单转已付款）；已付款的只换水单
  @Patch('requests/:id/slip')
  @Roles(...PAYMENT_SLIP_ROLES)
  @ApiOperation({ summary: '传银行水单：已批准的按未付余额付清并转已付款；已付款的只换水单（#166）' })
  attachSlip(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: MarkPaidDto,
    @Request() req: any,
  ) {
    return this.service.attachSlip(id, dto.slip_url, req.user.id, dto.bank_serial_no);
  }

  @Patch('requests/:id/paid')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '标记已付款（APPROVED→PAID），上传水单' })
  markPaid(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: MarkPaidDto,
    @Request() req: any,
  ) {
    return this.service.markPaid(id, dto.slip_url, req.user.id, dto.bank_serial_no);
  }

  // 改草稿（2026-08-10 King：非合同付款草稿建错了没法调）。放行 BUSINESS 但**只能改自己建的**，
  // 业务可同时提交本人草稿，审批沿用财务权限
  @Patch('requests/:id')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS)
  @ApiOperation({ summary: '修改草稿态付款申请（仅 DRAFT；业务限本人创建的）' })
  updatePaymentRequest(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdatePaymentRequestDto,
    @Request() req: any,
  ) {
    return this.service.updatePaymentRequest(id, dto, { id: req.user.id, role: req.user.role });
  }

  // #230/#231（2026-12-22 YSM）：非合同付款补关联合同，保留原付款状态/已付金额/水单与发票
  @Patch('requests/:id/link-contract')
  @MenuAccess('payments')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS)
  @ApiOperation({ summary: '非合同付款补关联合同（保留原付款状态/已付金额/水单/发票）' })
  linkContract(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: LinkPaymentContractDto,
    @Request() req: any,
  ) {
    return this.service.linkPaymentRequestContract(id, dto.contract_id, { id: req.user.id, role: req.user.role });
  }

  @Patch('requests/:id/void')
  @MenuAccess('payments')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '财务、主管或管理员作废已批准且无付款、水单或冲抵的重复申请' })
  voidRequest(@Param('id', ParseIntPipe) id: number, @Body() dto: VoidPaymentRequestDto, @Request() req: any) {
    return this.service.voidRequest(id, dto.reason, req.user);
  }

  // #152（2026-09-24）：从仅管理员放开到财务/业务；业务限本人创建的草稿（service 把关）
  @Delete('requests/:id')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS)
  @ApiOperation({ summary: '删除付款申请（仅草稿，逻辑删除；业务限本人创建的）' })
  removePaymentRequest(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    return this.service.removePaymentRequest(id, { id: req.user.id, role: req.user.role });
  }
}
