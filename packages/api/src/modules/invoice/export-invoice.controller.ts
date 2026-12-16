import {
  Controller, Get, Post, Put, Patch, Delete, Body, Param, Query, UploadedFile, UseInterceptors,
  ParseIntPipe, DefaultValuePipe, UseGuards, Request,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { FileService } from '../../common/services/file.service';
import { readExportInvoice } from '../upload/invoice-ocr';
import { MenuGuard, MenuAccess } from '../../common/guards/menu.guard';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { UserRole, PAYMENT_SLIP_ROLES, InvoiceFeeKind } from '@i9/types';
import { ExportInvoiceService } from './export-invoice.service';
import { CreateExportInvoiceDto, UpdateExportInvoiceDto, InvoiceOrderQueryDto, OrderCompanyDto } from './dto/create-export-invoice.dto';
import { ReceiptFeeDto } from './dto/receipt-fee.dto';
import { AddReceiptDto, ReceiptConversionDto } from './dto/add-receipt.dto';
import { UpdateInvoiceCustomerDto } from './dto/update-invoice-customer.dto';

@ApiTags('出口发票')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('export-invoices')
export class ExportInvoiceController {
  constructor(private readonly service: ExportInvoiceService, private readonly files: FileService) {}

  @Post('import')
  @UseGuards(MenuGuard) @MenuAccess('export-invoices')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS)
  @UseInterceptors(FileInterceptor('file',{limits:{fileSize:20 * 1024 * 1024}}))
  async importSource(@UploadedFile() file: Express.Multer.File, @Query() query: OrderCompanyDto, @Request() req: any) {
    const source_url = this.files.storeExportInvoice(file);
    const result = await readExportInvoice(file.path);
    const items = await this.service.matchImportOrders(result.items || [], query.order_company_id, req.user);
    return { ...result, items, source_url };
  }

  @Get('cost-order-source')
  @UseGuards(MenuGuard) @MenuAccess('export-invoices')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  costOrderSource(@Request() req: any) { return this.service.costOrderSource(req.user); }

  @Get('order-options')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS)
  orderOptions(@Query() query: InvoiceOrderQueryDto, @Request() req: any) {
    return this.service.orderOptions(query.keyword, query.order_company_id, req.user);
  }

  @Post()
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS)
  @ApiOperation({ summary: '登记出口发票（一票多款款项行，结算Q12）' })
  create(@Body() dto: CreateExportInvoiceDto, @Request() req: any) { // B047：真 DTO，出口合同号必填/限长在门口拦
    return this.service.create(dto, req.user.id, req.user);
  }

  @Put(':id')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS)
  @ApiOperation({ summary: '修改出口发票及款项行' })
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateExportInvoiceDto, @Request() req: any) {
    return this.service.update(id, dto, req.user);
  }

  @Get()
  @ApiOperation({ summary: '出口发票列表（含款项行/收汇合计；order_id 可按订单反查）' })
  findAll(
    @Request() req: any,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('size', new DefaultValuePipe(20), ParseIntPipe) size: number,
    @Query('keyword') keyword?: string,
    @Query('order_id') orderId?: string,
    @Query('customer_id') customerId?: string,
    @Query('customer_name') customerName?: string,
  ) {
    return this.service.findAll(
      page,
      size,
      keyword,
      orderId ? Number(orderId) : undefined,
      customerId ? Number(customerId) : undefined,
      customerName, req.user,
    );
  }

  // #76 E 按客户应收（已开票 / 已收汇 / 未收汇）。要在 :id 之前声明
  @Get('receivables')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '按客户应收汇总：每家（同币种）已开票、已收汇、未收汇（#76）' })
  receivables() {
    return this.service.receivables();
  }

  @Get(':id/check')
  @UseGuards(MenuGuard) @MenuAccess('export-invoices')
  check(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    return this.service.check(id,req.user);
  }

  @Post(':id/check/documents')
  @UseGuards(MenuGuard) @MenuAccess('export-invoices')
  @Roles(...PAYMENT_SLIP_ROLES)
  @UseInterceptors(FileInterceptor('file'))
  archive(@Param('id', ParseIntPipe) id: number, @Body('kind') kind: string, @Body('receipt_id') receiptId: string | undefined, @UploadedFile() file: Express.Multer.File, @Request() req: any) {
    return this.service.archiveCheckDocument(id,kind,file,req.user,receiptId);
  }

  @Delete(':id/check/documents/:docId')
  @UseGuards(MenuGuard) @MenuAccess('export-invoices')
  @Roles(...PAYMENT_SLIP_ROLES)
  removeDocument(@Param('id', ParseIntPipe) id: number, @Param('docId', ParseIntPipe) docId: number, @Request() req: any) {
    return this.service.removeCheckDocument(id, docId, req.user);
  }

  @Get(':id')
  @ApiOperation({ summary: '出口发票详情（款项行+逐笔收汇+差额）' })
  findOne(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    return this.service.findOne(id, req.user);
  }

  @Post(':id/receipts')
  @Roles(...PAYMENT_SLIP_ROLES) // #130：页面早就给业务留了「登记收汇」按钮，后端却只放财务——点了必 403，这里对齐
  @ApiOperation({ summary: '登记逐笔收汇（多笔多汇率+水单，结算Q12/Q13）' })
  addReceipt(@Param('id', ParseIntPipe) id: number, @Body() dto: AddReceiptDto, @Request() req: any) { // B006/B127：不再 any 绕过校验
    return this.service.addReceipt(id, dto, req.user);
  }

  @Put(':id/receipts/:receiptId/fees/:kind')
  @Roles(...PAYMENT_SLIP_ROLES)
  @UseGuards(MenuGuard) @MenuAccess('export-invoices')
  @ApiOperation({ summary: '登记、财务核实或撤销一笔收汇的扣费' })
  saveReceiptFee(@Param('id', ParseIntPipe) id: number, @Param('receiptId', ParseIntPipe) receiptId: number,
    @Param('kind') kind: InvoiceFeeKind, @Body() dto: ReceiptFeeDto, @Request() req: any) {
    return this.service.saveReceiptFee(id, receiptId, kind, dto, req.user);
  }

  @Patch(':id/receipts/:receiptId/conversion')
  @Roles(...PAYMENT_SLIP_ROLES)
  @ApiOperation({ summary: '补登或更正本笔收汇的结汇资料' })
  updateConversion(@Param('id', ParseIntPipe) id: number, @Param('receiptId', ParseIntPipe) receiptId: number, @Body() dto: ReceiptConversionDto, @Request() req: any) {
    return this.service.updateConversion(id, receiptId, dto, req.user);
  }

  @Delete(':id/receipts/:receiptId')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '删除收汇记录' })
  removeReceipt(@Param('id', ParseIntPipe) id: number, @Param('receiptId', ParseIntPipe) receiptId: number, @Request() req: any) {
    return this.service.removeReceipt(id, receiptId, req.user);
  }

  // 需求5：已收汇发票纠偏「应收归属客户」，不受收汇锁阻断；仅改客户归属，不碰金额/收汇
  @Patch(':id/customer')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '修改出口发票归属客户（仅 ADMIN/FINANCE；不触碰金额与收汇）' })
  updateCustomer(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateInvoiceCustomerDto, @Request() req: any) {
    return this.service.updateCustomer(id, dto, req.user);
  }

  @Delete(':id')
  @Roles(UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS)
  @ApiOperation({ summary: '删除发票（无收汇时，逻辑删除）' })
  remove(@Param('id', ParseIntPipe) id: number, @Query('version') version: string | undefined, @Request() req: any) {
    return this.service.remove(id, req.user, version);
  }
}
