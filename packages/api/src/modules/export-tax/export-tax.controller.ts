import {
  BadRequestException, Body, Controller, DefaultValuePipe, Delete, Get, Param, ParseFloatPipe, ParseIntPipe,
  Patch, Post, Query, Request, UploadedFile, UploadedFiles, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { UserRole } from '@i9/types';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { MenuAccess, MenuGuard } from '../../common/guards/menu.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { FileService } from '../../common/services/file.service';
import { ExportTaxService } from './export-tax.service';
import { ExportTaxInvoiceService } from './export-tax-invoice.service';
import { ExportTaxBankService } from './export-tax-bank.service';
import { ExportTaxReconcileService } from './export-tax-reconcile.service';
import { BindInvoiceContractDto } from './dto/bind-invoice-contract.dto';
import { ConfirmRefundMatchDto } from './dto/confirm-refund-match.dto';
import { SyncMatchSettlementDto } from './dto/sync-match-settlement.dto';
import {
  parseTaxGrid, readExcelRows, readFilingWorkbook, readTaxWorkbook, type AnyTaxKind, type ExcelWorkbook,
} from './tax-workbook';
import { parseInvoiceGrid } from './tax-invoice-workbook';
import { parseBankGrid } from './bank-statement-workbook';

// 统一上传拦截器：单文件 20MB（跨季度全量发票导出常超 10MB；§4.2）
const taxFile = FileInterceptor('file', { limits: { fileSize: 20 * 1024 * 1024, files: 1 } });
const filingFiles = FilesInterceptor('files', 2, { limits: { fileSize: 20 * 1024 * 1024, files: 2 } });

@ApiTags('出口退税')
@ApiBearerAuth()
@Controller('export-tax')
@UseGuards(JwtAuthGuard, RolesGuard, MenuGuard)
@MenuAccess('export-tax')
export class ExportTaxController {
  constructor(
    private readonly service: ExportTaxService,
    private readonly invoices: ExportTaxInvoiceService,
    private readonly banks: ExportTaxBankService,
    private readonly reconcile: ExportTaxReconcileService,
    private readonly files: FileService,
  ) {}

  // ── 现有报关明细（保持向后兼容）──────────────────────────────────────────
  @Get()
  list(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('size', new DefaultValuePipe(20), ParseIntPipe) size: number,
    @Query('keyword') keyword?: string,
    @Query('state') state?: string,
  ) {
    return this.service.list(page, size, keyword, state);
  }

  @Post('preview')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @UseInterceptors(taxFile)
  async preview(@UploadedFile() file: Express.Multer.File) {
    return this.service.preview(await readTaxWorkbook(file, this.files));
  }

  @Post('import')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @UseInterceptors(taxFile)
  async confirm(@UploadedFile() file: Express.Multer.File, @Body('token') token: string, @Request() req: any) {
    return this.service.confirm(await readTaxWorkbook(file, this.files), token, req.user.id);
  }

  // ── 统一三源智能导入（§4.8）──────────────────────────────────────────────
  private async unifiedPreview(book: ExcelWorkbook<AnyTaxKind>) {
    if (book.kind === 'refund_purchase' || book.kind === 'refund_export') {
      throw new BadRequestException(
        '该文件为出口退税明细申报表，请点击页面右上角「退税申报表配水单」同时上传《进货明细申报表》和《出口明细申报表》自动匹配银行流水。',
      );
    }
    if (book.kind === 'declaration') {
      const preview = await this.service.preview(parseTaxGrid(book.rows, book.filename));
      return { kind: 'declaration' as const, filename: book.filename, token: preview.token, preview };
    }
    if (book.kind === 'invoice') {
      const preview = await this.invoices.preview(parseInvoiceGrid(book.rows, book.filename));
      return { kind: 'invoice' as const, filename: book.filename, token: preview.token, preview };
    }
    const preview = await this.banks.preview(parseBankGrid(book.rows, book.filename));
    return { kind: 'bank' as const, filename: book.filename, token: preview.token, preview };
  }

  @Post('refund-filing/preview')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '退税申报表配对预览（上传进货+出口明细申报表，自动汇总出口合同号并匹配银行退库水单）' })
  @UseInterceptors(filingFiles)
  async previewRefundFiling(@UploadedFiles() files: Express.Multer.File[], @Request() req?: any) {
    if (!files || files.length !== 2) {
      throw new BadRequestException('请同时上传两张申报表：《进货明细申报表》和《出口明细申报表》。');
    }
    const books = await Promise.all(files.map(f => readFilingWorkbook(f, this.files)));
    const purchase = books.find(b => b.kind === 'refund_purchase');
    const exportDoc = books.find(b => b.kind === 'refund_export');
    if (!purchase || !exportDoc) {
      throw new BadRequestException('两份文件类型重复，请分别上传一份《进货明细申报表》和一份《出口明细申报表》。');
    }
    return this.reconcile.previewRefundFiling(purchase, exportDoc, req?.user);
  }

  @Post('upload/preview')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '统一三源智能预览（自动识别报关单/全量发票/银行流水，单文件 ≤20MB）' })
  @UseInterceptors(taxFile)
  async uploadPreview(@UploadedFile() file: Express.Multer.File) {
    return this.unifiedPreview(await readExcelRows(file, this.files, 'auto'));
  }

  @Post('upload/confirm')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '统一三源确认入库（带 kind + token 幂等落库）' })
  @UseInterceptors(taxFile)
  async uploadConfirm(
    @UploadedFile() file: Express.Multer.File,
    @Body('kind') kind: string,
    @Body('token') token: string,
    @Request() req: any,
  ) {
    // D-06：kind 必须显式提供且合法，禁止静默回落 declaration（否则发票/流水文件会被误按报关单解析）
    if (!kind || !['declaration', 'invoice', 'bank'].includes(kind)) {
      throw new BadRequestException('请提供导入类型 kind，取值应为 declaration / invoice / bank。');
    }
    const book = await readExcelRows(file, this.files, kind as 'declaration' | 'invoice' | 'bank');
    if (book.kind === 'declaration') {
      return { kind: book.kind, result: await this.service.confirm(parseTaxGrid(book.rows, book.filename), token, req.user.id) };
    }
    if (book.kind === 'invoice') {
      return { kind: book.kind, result: await this.invoices.confirm(parseInvoiceGrid(book.rows, book.filename), token, req.user.id) };
    }
    return { kind: book.kind, result: await this.banks.confirm(parseBankGrid(book.rows, book.filename), token, req.user.id) };
  }

  // ── 退税进项发票（§4.8）───────────────────────────────────────────────────
  @Get('invoices')
  @ApiOperation({ summary: '进项发票分页查询（matchSource 支持逗号分隔多值，如 UNMATCHED,MULTI）' })
  listInvoices(@Query() query: {
    keyword?: string; matchSource?: string; status?: string; page?: string; size?: string;
  }) {
    return this.invoices.list({
      keyword: query.keyword, matchSource: query.matchSource, status: query.status,
      page: query.page == null ? undefined : Number(query.page), size: query.size == null ? undefined : Number(query.size),
    });
  }

  @Patch('invoices/bind-contract')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '批量手工挂接/解除发票行的出口合同号' })
  bindContract(@Body() dto: BindInvoiceContractDto, @Request() req: any) {
    return this.invoices.bindContract(dto.ids, dto.contractNo ?? null, req.user.id);
  }

  // ── 银行退库流水（§4.8）───────────────────────────────────────────────────
  @Get('bank-statements')
  @ApiOperation({ summary: '银行电子退库流水分页查询' })
  listBankStatements(@Query() query: {
    matchStatus?: string; keyword?: string; dateFrom?: string; dateTo?: string; page?: string; size?: string;
  }) {
    return this.banks.list({
      matchStatus: query.matchStatus, keyword: query.keyword, dateFrom: query.dateFrom, dateTo: query.dateTo,
      page: query.page == null ? undefined : Number(query.page), size: query.size == null ? undefined : Number(query.size),
    });
  }

  // ── 三源对账闭环（§4.5）───────────────────────────────────────────────────
  @Get('reconcile')
  @ApiOperation({ summary: '三源对账总览（含顶部汇总统计卡片 summary，经 ResponseInterceptor 透传顶层）' })
  reconcileList(@Query() query: {
    keyword?: string; status?: string; checkStatus?: string; hasSuggestion?: string; page?: string; size?: string;
  }) {
    return this.reconcile.list({
      keyword: query.keyword, status: query.status, checkStatus: query.checkStatus,
      hasSuggestion: query.hasSuggestion,
      page: query.page == null ? undefined : Number(query.page), size: query.size == null ? undefined : Number(query.size),
    });
  }

  @Get('reconcile/detail')
  @ApiOperation({ summary: '单票三源完整明细（?contractNo=...；避免动态路由吞并静态路由）' })
  reconcileDetail(@Query('contractNo') contractNo: string, @Request() req?: any) {
    return this.reconcile.detail(contractNo, req?.user);
  }

  @Get('reconcile/settlement-candidates')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '可回写结算单 + 按货值占比默认分摊' })
  settlementCandidates(
    @Query('contractNo') contractNo: string,
    @Query('amount', new DefaultValuePipe(0), ParseFloatPipe) amount: number,
    @Request() req?: any,
  ) {
    return this.reconcile.settlementCandidates(contractNo, amount, req?.user);
  }

  @Post('reconcile/match')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '确认单票 / 1 对多合并核销（可选同事务回写结算单）' })
  confirmMatch(@Body() dto: ConfirmRefundMatchDto, @Request() req: any) {
    return this.reconcile.match(dto, req.user.id);
  }

  @Post('reconcile/:matchId/sync-settlement')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '事后一键补回写结算单' })
  syncMatchSettlement(
    @Param('matchId', ParseIntPipe) matchId: number,
    @Body() dto: SyncMatchSettlementDto,
    @Request() req: any,
  ) {
    return this.reconcile.syncSettlement(matchId, dto, req.user.id);
  }

  @Delete('reconcile/:matchId')
  @Roles(UserRole.ADMIN, UserRole.FINANCE)
  @ApiOperation({ summary: '安全撤销核销（已核定最终净利时拒绝）' })
  removeMatch(@Param('matchId', ParseIntPipe) matchId: number, @Request() req: any) {
    return this.reconcile.remove(matchId, req.user.id);
  }
}
