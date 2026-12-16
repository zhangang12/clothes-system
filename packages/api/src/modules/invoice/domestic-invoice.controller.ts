import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Request,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { checkIncomeOwner } from './invoice-order-scope';
import { SysConfigService } from '../../common/config/sys-config.service';
import { refreshDomesticDrafts } from '../settlement/domestic-settlement';
import { domesticShares } from './domestic-allocations';
import { balanceSql,guardOffset } from './domestic-offset';
import { receiptOrderColumns, receiptRoute } from './receipt-po';
import {recomputeOrderSettled} from '../order/order-settled';
import { FileInterceptor } from '@nestjs/platform-express';
import { DataSource, EntityManager } from 'typeorm';
import { createHash } from 'node:crypto';
import {
  ValidateNested,
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsOptional,
  IsDateString,
  IsInt,
  IsNumber,
  IsString,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { UserRole } from '@i9/types';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { MenuGuard, MenuAccess } from '../../common/guards/menu.guard';
import { FileService } from '../../common/services/file.service';
import { currentCompanyId } from '../../common/company-scope';
import { readExcelRows } from '../export-tax/tax-workbook';
import { parseInvoiceGrid, type InvoiceParsedRow } from '../export-tax/tax-invoice-workbook';
import { aggregateDomestic, cents, DomesticSource, indexDomesticOrders } from './domestic-invoice';

class ImportProof {
  @IsString() @Matches(/^[0-9a-f]{64}$/) revision: string;
}
class LinkOrdersDto {
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(100)
  @IsInt({ each: true })
  @Min(1, { each: true })
  orders: number[];
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(100)
  @IsInt({ each: true })
  @Min(1, { each: true })
  previous: number[];
}
class ReceiptShareDto {
  @IsInt() @Min(1) order_id: number;
  @IsNumber({maxDecimalPlaces:2}) @Min(0) @Max(9999999999999.99) amount: number;
  @IsOptional() @IsNumber({maxDecimalPlaces:2}) @Min(0) @Max(9999999999.99) offset_usd?: number;
}
class RegisterReceiptDto {
  @IsOptional() @IsArray() @ArrayMaxSize(100) @ValidateNested({each:true}) @Type(()=>ReceiptShareDto)
  order_allocations?: ReceiptShareDto[];
  @IsOptional() @IsInt() @Min(1) export_invoice_id?:number;
  @IsOptional() @IsNumber({maxDecimalPlaces:2}) @Min(0.01) @Max(9999999999.99) offset_usd?:number;
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @Length(1, 100)
  bank_ref: string;
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  received_on: string;
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(9999999999999.99)
  amount: number;
}
function companyId() {
  const id = currentCompanyId();
  if (!id) throw new BadRequestException('请先选择开票公司');
  return id;
}

const upload = FileInterceptor('file', { limits: { fileSize: 20 * 1024 * 1024 } });
const sourcesSql = `SELECT o.id AS order_id,o.order_no,e.id AS export_invoice_id,e.invoice_no,e.currency,${balanceSql} AS outstanding,
  i.style_no,i.po_no,i.bds_order_no,${receiptOrderColumns}
  FROM export_invoice e JOIN export_invoice_item i ON i.invoice_id=e.id
  JOIN order_main o ON o.id=i.order_id AND o.company_id=e.company_id AND o.deleted=0
  LEFT JOIN order_size_matrix mx ON mx.order_id=o.id
  WHERE e.company_id=? AND e.deleted=0
  ORDER BY o.id,e.invoice_no,i.style_no,i.po_no,i.bds_order_no`;

@Controller('domestic-invoices')
@UseGuards(JwtAuthGuard, RolesGuard, MenuGuard)
@MenuAccess('export-invoices')
@Roles(UserRole.ADMIN, UserRole.FINANCE)
export class DomesticInvoiceController {
  constructor(
    private readonly db: DataSource,
    private readonly files: FileService,
    private readonly config: SysConfigService,
  ) {}

  private async refresh(m: EntityManager, orders: number[], user: number) {
    if(!orders.length)return;
    await refreshDomesticDrafts(m,companyId(),orders,await this.config.getNumber('finance_fee_rate',7),user);
    await recomputeOrderSettled(m,orders);
  }

  // 晋江等纯人民币订单可能没有出口发票，按实际 PO 也能登记收款。
  private async sources(m:EntityManager,lock=false) {
    const id=companyId();
    const rows=await m.query(sourcesSql+(lock?' FOR SHARE':''),[id]);
    const local=await m.query(`SELECT o.id AS order_id,o.order_no,NULL AS export_invoice_id,'' invoice_no,'CNY' currency,0 outstanding,o.style_no,
       p.po_no,p.bds_order_no,${receiptOrderColumns} FROM order_main o JOIN order_size_matrix mx ON mx.order_id=o.id
       JOIN JSON_TABLE(mx.matrix_data,'$.pos[*]' COLUMNS(po_no VARCHAR(255) PATH '$.po_no',route VARCHAR(20) PATH '$.payment_route',bds_order_no VARCHAR(100) PATH '$.bds_order_no')) p
       WHERE o.company_id=? AND o.deleted=0 AND p.route IN ('JINJIANG','FEIWU','HAIQI','DOMESTIC') ORDER BY o.id,p.po_no`+(lock?' FOR SHARE OF o,mx':''),[id]);
    // 不同历史开票行可能已更正到同一 PO，按当前编号去重。
    const seen = new Set<string>();
    return rows.concat(local).flatMap(row => {
      const { direct, missing, refs } = receiptRoute(row);
      if (direct || missing) return [];
      const { order_id, order_no, export_invoice_id, invoice_no, currency, outstanding } = row;
      const key = JSON.stringify([order_id, export_invoice_id, refs]);
      if (seen.has(key)) return [];
      seen.add(key);
      return [{ order_id, order_no, export_invoice_id, invoice_no, currency, outstanding, ...refs }];
    });
  }

  @Get()
  async list() {
    const id = companyId();
    const [bills, links, receipts, sources] = await Promise.all([
      this.db.query('SELECT * FROM domestic_invoice WHERE company_id=? ORDER BY issued_on DESC,id DESC', [id]),
      this.db.query(
        `SELECT l.invoice_id,l.order_id FROM domestic_invoice_order l
        JOIN domestic_invoice b ON b.id=l.invoice_id WHERE b.company_id=? ORDER BY l.order_id`,
        [id],
      ),
      this.db.query('SELECT * FROM domestic_receipt WHERE company_id=? ORDER BY received_on DESC,id DESC', [id]),
      this.sources(this.db.manager),
    ]);
    const active = new Set(sources.map((o) => Number(o.order_id)));
    const indexed = (rows: any[]) => {
      const groups = new Map<number, any[]>();
      for (const row of rows) {
        const id = Number(row.invoice_id);
        if (!groups.has(id)) groups.set(id, []);
        groups.get(id)!.push(row);
      }
      return groups;
    };
    const payments = indexed(receipts),
      associations = indexed(links);
    return {
      sources,
      bills: bills.map((b) => {
        const entries = payments.get(+b.id) || [];
        const orders = (associations.get(+b.id) || []).map((l) => +l.order_id);
        const paid = entries.reduce((a, r) => a + (r.voided_at ? 0 : cents(r.amount)), 0);
        return {
          ...b,
          orders,
          invalid: orders.some((o) => !active.has(o)),
          payments: entries.map(r=>({...r,order_allocations:typeof r.order_allocations==='string'
            ? JSON.parse(r.order_allocations) : r.order_allocations})),
          paid: paid / 100,
          balance: (cents(b.amount) - paid) / 100,
        };
      }),
    };
  }

  @Post('preview')
  @UseInterceptors(upload)
  async preview(@UploadedFile() file: Express.Multer.File) {
    return this.plan(this.db.manager, await this.prepare(file), false);
  }

  private async prepare(file: Express.Multer.File) {
    const book = await readExcelRows(file, this.files, 'invoice');
    return parseInvoiceGrid(book.rows, book.filename).rows;
  }

  private async plan(manager: EntityManager, rows: InvoiceParsedRow[], lock: boolean) {
    const id = companyId();
    const [seller] = await manager.query(
      'SELECT name,tax_no FROM company_profile WHERE deleted=0 AND id=?' + (lock ? ' FOR UPDATE' : ''),
      [id],
    );
    if (!seller) throw new BadRequestException('开票公司无效');
    const bills = aggregateDomestic(rows, seller);
    const sources: DomesticSource[] = await this.sources(manager,lock);
    const lookup = indexDomesticOrders(sources);
    const exists = await manager.query(
      'SELECT invoice_no,amount,buyer FROM domestic_invoice WHERE company_id=? AND invoice_no IN (?)',
      [id, bills.map((b) => b.invoice_no)],
    );
    const items = bills.map((b) => {
      const prev = exists.find((r) => r.invoice_no === b.invoice_no);
      const issue =
        b.issue ||
        (prev
          ? cents(prev.amount) === b.cents && prev.buyer === b.buyer
            ? '已登记，跳过'
            : '与已登记发票不符，跳过并核对'
          : '');
      return { ...b, issue, orders: issue ? [] : lookup(b.remark) };
    });
    return {
      items,
      revision: createHash('sha256')
        .update(JSON.stringify([id, items]))
        .digest('hex'),
    };
  }

  @Post('import')
  @UseInterceptors(upload)
  async commit(@UploadedFile() file: Express.Multer.File, @Body() proof: ImportProof, @Request() req: any) {
    const rows = await this.prepare(file);
    return this.db.transaction('READ COMMITTED', async (m) => {
      const { items, revision } = await this.plan(m, rows, true);
      if (revision !== proof.revision) throw new ConflictException('文件、公司或订单已变化，请重新预览');
      let count = 0;
      for (const b of items) {
        if (b.issue) continue;
        const result = await m.query(
          `INSERT INTO domestic_invoice(company_id,invoice_no,buyer,buyer_tax_no,issued_on,amount,remark,created_by)
          VALUES(?,?,?,?,?,?,?,?)`,
          [companyId(), b.invoice_no, b.buyer, b.buyer_tax_no, b.issued_on, b.cents / 100, b.remark, req.user.id],
        );
        await this.writeLinks(m, result.insertId, b.orders, req.user.id);
        count++;
      }
      await this.refresh(m,items.flatMap(b=>b.issue?[]:b.orders),req.user.id);
      return { count };
    });
  }

  private async writeLinks(m: EntityManager, bill: number, orders: number[], user: number) {
    if (!orders.length) return;
    await m.query('SELECT id FROM order_main WHERE company_id=? AND id IN (?) ORDER BY id FOR UPDATE', [companyId(), orders]);
    await checkIncomeOwner(m, orders, false);
    await m.query('INSERT INTO domestic_invoice_order(invoice_id,order_id,linked_by) VALUES ?', [
      orders.map((o) => [bill, o, user]),
    ]);
  }
  private async lock(m: EntityManager, id: number) {
    const [b] = await m.query('SELECT * FROM domestic_invoice WHERE id=? AND company_id=? FOR UPDATE', [
      id,
      companyId(),
    ]);
    if (!b) throw new NotFoundException('未找到本公司的内销发票');
    const orders = await m.query('SELECT order_id FROM domestic_invoice_order WHERE invoice_id=? ORDER BY order_id', [
      id,
    ]);
    return { ...b, orders: orders.map((r) => +r.order_id) };
  }
  @Patch(':id/orders')
  async link(@Param('id', ParseIntPipe) id: number, @Body() dto: LinkOrdersDto, @Request() req: any) {
    return this.db.transaction('READ COMMITTED', async (m) => {
      const bill = await this.lock(m, id);
      if (bill.orders.join(',') !== dto.previous.join(',')) throw new ConflictException('订单关联已变化，请刷新');
      const paid = await m.query('SELECT id FROM domestic_receipt WHERE invoice_id=? AND voided_at IS NULL LIMIT 1', [
        id,
      ]);
      if (paid.length) throw new BadRequestException('已有收款，请先核对并撤销原收款');
      const active = new Set((await this.sources(m,true)).map((r) => +r.order_id));
      if (dto.orders.some((o) => !active.has(o))) throw new BadRequestException('只能选择本公司有效的内销订单或待核对出口订单');
      await m.query('DELETE FROM domestic_invoice_order WHERE invoice_id=?', [id]);
      await this.writeLinks(m, id, dto.orders, req.user.id);
      await this.refresh(m,[...bill.orders,...dto.orders],req.user.id);
      return { id };
    });
  }

  @Post(':id/receipts')
  async receive(@Param('id', ParseIntPipe) id: number, @Body() dto: RegisterReceiptDto, @Request() req: any) {
    return this.db.transaction('READ COMMITTED', async (m) => {
      const bill = await this.lock(m, id);
      if (bill.orders.length) await m.query('SELECT id FROM order_main WHERE company_id=? AND id IN (?) AND deleted=0 ORDER BY id FOR UPDATE',[companyId(),bill.orders]);
      const sourceRows=await this.sources(m);
      const active = new Set(sourceRows.map((r) => +r.order_id));
      if (!bill.orders.length || bill.orders.some((o) => !active.has(o)))
        throw new BadRequestException('请先核实对应出口订单');
      if((dto.export_invoice_id!=null)!==(dto.offset_usd!=null))throw new BadRequestException('请同时选择出口合同号并填写本笔抵减美元金额');
      const shares=domesticShares(dto,bill.orders);
      if(dto.export_invoice_id){
        const selected=sourceRows.filter(x=>+x.export_invoice_id===dto.export_invoice_id);
        if(!selected.length)throw new BadRequestException('本单不属于可抵减的内销业务');
        await guardOffset(m,dto.export_invoice_id,companyId(),bill.orders,dto.offset_usd!,false,shares);
      }
      const prior = await m.query(
        'SELECT bank_ref,amount FROM domestic_receipt WHERE invoice_id=? AND voided_at IS NULL',
        [id],
      );
      if (prior.some((p) => String(p.bank_ref).toUpperCase() === dto.bank_ref.toUpperCase()))
        throw new ConflictException('本票已登记该流水');
      const paid = prior.reduce((n, r) => n + cents(r.amount), 0);
      if (paid + cents(dto.amount) > cents(bill.amount)) throw new BadRequestException('本次收款超出未收余额');
      const result = await m.query(
        `INSERT INTO domestic_receipt(company_id,invoice_id,amount,bank_ref,received_on,created_by,export_invoice_id,offset_usd,order_allocations)
        VALUES(?,?,?,?,?,?,?,?,?)`,
        [companyId(), id, dto.amount, dto.bank_ref, dto.received_on, req.user.id,dto.export_invoice_id??null,dto.offset_usd??null,JSON.stringify(shares)],
      );
      await this.refresh(m,bill.orders,req.user.id);
      return { id: result.insertId };
    });
  }

  @Patch(':id/receipts/:receipt/void')
  async cancel(
    @Param('id', ParseIntPipe) id: number,
    @Param('receipt', ParseIntPipe) receipt: number,
    @Request() req: any,
  ) {
    return this.db.transaction('READ COMMITTED',async (m) => {
      const bill=await this.lock(m, id);
      const [target]=await m.query('SELECT export_invoice_id FROM domestic_receipt WHERE invoice_id=? AND id=? AND company_id=? AND voided_at IS NULL FOR UPDATE',[id,receipt,companyId()]);
      if(target?.export_invoice_id)await guardOffset(m,+target.export_invoice_id,companyId(),bill.orders,0,true);
      const result = await m.query(
        `UPDATE domestic_receipt SET voided_at=NOW(),voided_by=?
        WHERE company_id=? AND invoice_id=? AND id=? AND voided_at IS NULL`,
        [req.user.id, companyId(), id, receipt],
      );
      if (!result.affectedRows) throw new ConflictException('未找到可撤销的收款');
      await this.refresh(m,bill.orders,req.user.id);
      return { id };
    });
  }
}
