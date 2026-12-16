import { orderLines, readMatrix, key as refKey, OrderHeader, InvoicePoRow } from '../order/order-po-lines';
import { currentInvoiceRefs } from '../order/order-po-refs';
import { InvoiceActor, checkIncomeOwner, invoiceCostCompany, linkedCostCompany, selectedCostCompany } from './invoice-order-scope';
import { unlink } from 'node:fs/promises';
import { orderReceiptShare } from './receipt-share';
import { storedCompanyFile, companyFile } from '../../common/services/company-file-access';
import { CHECK_KINDS, invoiceChecklist, canDeleteArchive } from './invoice-check';
import { FileService } from '../../common/services/file.service';
import { createHash } from 'node:crypto';
import { UserRole, invoiceMoneyProduct, invoiceCollection, InvoiceFeeKind } from '@i9/types';
import { companyWhere, companySql, currentCompanyId } from '../../common/company-scope';
import { Injectable, NotFoundException, BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In, Like, DataSource, DefaultNamingStrategy, EntityManager } from 'typeorm';
import { ExportInvoice } from './export-invoice.entity';
import { ExportInvoiceItem } from './export-invoice-item.entity';
import { InvoiceReceipt } from './invoice-receipt.entity';
import { CreateExportInvoiceDto, UpdateExportInvoiceDto } from './dto/create-export-invoice.dto';
import { ReceiptFeeDto } from './dto/receipt-fee.dto';
import { InvoiceReceiptFee } from './invoice-receipt-fee.entity';
import { confirmedFeeSql, confirmedTotal, paymentPlan, readReceiptFees, reviewReceiptFee } from './receipt-fees';
import { AddReceiptDto, ReceiptConversionDto } from './dto/add-receipt.dto';
import { UpdateInvoiceCustomerDto } from './dto/update-invoice-customer.dto';
import { toLocalDateStr, dateColToStr } from '../../common/utils/local-date';
import { releasedInvoiceNo, isDupInvoiceNoError } from '../reconciliation/invoice-no.util';
import { recomputeOrderSettled, ordersOfInvoice } from '../order/order-settled';

// 部分早期数据库使用 TypeORM 自动生成的索引名，正式 DDL 使用 uk_invoice_no。
const legacyNumberIndex = new DefaultNamingStrategy().indexName('export_invoice', ['invoice_no']);
import {offsets,offsetSql,checkReceiptRoute} from './domestic-offset';
const r4 = (n: number) => +Number(n).toFixed(4);

function receiptWithConversion(receipt: InvoiceReceipt) {
  const { conversion_amount: amount, conversion_rate: rate } = receipt;
  return { ...receipt, conversion_cny: amount != null && rate != null ? invoiceMoneyProduct(amount, rate) : null };
}

function lineDetails(line: { po_no?: string; quantity?: number; unit_price?: number; freight?: number }) {
  return [line.po_no ?? null, line.quantity ?? null, line.unit_price == null ? null : +line.unit_price, line.freight == null ? null : +line.freight];
}

type InvoiceOrderOption = {
  id: string; order_no: string; style_no: string; customer_po: string; bds_order_no?: string;
  matrix_pos: unknown; po_pairs?: unknown; matrix_data?: unknown; order_qty: number; unit_price: number; currency: string;
  customer_id: string | number | null; customer_name: string | null;
};

type RefOrder = OrderHeader & { id: number | string; order_no: string; order_qty: number; matrix_data?: unknown };
const refsSelect = `SELECT o.id,o.order_no,o.qty_total AS order_qty,o.style_no,o.customer_po,o.bds_order_no,o.unit_price,o.currency,mx.matrix_data
    FROM order_main o LEFT JOIN order_size_matrix mx ON mx.order_id=o.id`;

// 备选 PO 带的是订单约定的价格和件数。已开票的单价、开票数量和金额仍取自发票本身。
function references(o: RefOrder) {
  const matrix = readMatrix(o.matrix_data);
  const lines = orderLines({ ...o, qty_total: o.order_qty }, matrix);
  const options = lines.map(({po_no,bds_order_no,order_qty,unit_price,currency}) =>
    ({po_no,bds_order_no,order_qty,unit_price,currency}));
  const project = <T extends InvoicePoRow>(row:T) => currentInvoiceRefs(o, matrix, row, lines);
  const select = (po?:string, bds?:string) => {
    const matched = options.filter(l => (!po || refKey(po) === refKey(l.po_no))
      && (!bds || refKey(bds) === refKey(l.bds_order_no)));
    return matched.length === 1 ? matched[0] : undefined;
  };
  return { options, project, select };
}

// PO 可登记在订单头，也可在不同批次列中登记。

const orderOptionSelect = `SELECT o.id,o.order_no,o.style_no,o.customer_po,o.bds_order_no,o.qty_total AS order_qty,o.unit_price,o.currency,
  o.customer_id, COALESCE(c.name,c.legal_name) AS customer_name,
  mx.matrix_data, JSON_EXTRACT(mx.matrix_data, '$.pos[*].po_no') AS matrix_pos, JSON_EXTRACT(mx.matrix_data, '$.pos') AS po_pairs
  FROM order_main o LEFT JOIN order_size_matrix mx ON mx.order_id=o.id
  LEFT JOIN customer c ON c.id=o.customer_id`;
const matrixPoTable = "JSON_TABLE(mx.matrix_data, '$.pos[*]' COLUMNS(po_no VARCHAR(255) PATH '$.po_no',bds_no VARCHAR(100) PATH '$.bds_order_no')) AS batch";

function bdsForPo(order:InvoiceOrderOption,po=''):string[]{
  const rows=typeof order.po_pairs==='string'?JSON.parse(order.po_pairs):order.po_pairs;
  const key=po.trim().toUpperCase();
  const batches=Array.isArray(rows)?rows:[];
  const exact=batches.filter(r=>!key||String(r?.po_no||'').trim().toUpperCase()===key);
  const numbers=exact.map(r=>String(r?.bds_order_no||'').trim()).filter(Boolean);
  const header=String(order.bds_order_no||'').split(/[,，;；、]+/).map(s=>s.trim()).filter(Boolean);
  if(key&&batches.some(r=>r?.bds_order_no))return [...new Set(numbers)];
  return [...new Set([...numbers,...header])];
}

function orderPoNumbers(order: InvoiceOrderOption): string[] {
  const batches = typeof order.matrix_pos === 'string' ? JSON.parse(order.matrix_pos) : order.matrix_pos;
  return [...new Set([order.customer_po, ...String(order.customer_po || '').split(/[,，、;；\n]+/), ...(Array.isArray(batches) ? batches : [])]
    .map(po => String(po ?? '').trim()).filter(Boolean))];
}
function costPoError(order: InvoiceOrderOption, po: string | null) {
  const norm = (s: string) => String(s ?? '').trim().toUpperCase();
  if (!po || /[,，、;；\n]/.test(po) || !orderPoNumbers(order).map(norm).includes(norm(po))) {
    return '请填写滔远订单中的一个 PO 号，多批 PO 请分行填写';
  }
  const pos = typeof order.po_pairs === 'string' ? JSON.parse(order.po_pairs) : order.po_pairs;
  if (Array.isArray(pos) && pos.some(p => norm(p?.po_no) === norm(po) && p.payment_route && p.payment_route !== 'DIRECT')) {
    return '该 PO 并非达泰直接收汇，请核实收款方式';
  }
  return null;
}

type SettlementUse = { invoice_id: string | number; settlement_no: string };
type InvoiceQuery = Pick<EntityManager, 'query'>;

// 时间戳在存量库只精确到秒；明细 ID 和原始票面值一起校验，同秒内的修改也可识别。
function editVersion(inv: ExportInvoice, lines: ExportInvoiceItem[]): string {
  const snapshot = [inv.id, inv.invoice_no, dateColToStr(inv.invoice_date), inv.currency, inv.total_amount,
    inv.customer_id, inv.customer_name, inv.remark, inv.source_url,
    lines.map(line => [line.id, line.order_id, line.style_no, line.amount])];
  if (inv.etd) snapshot.push(dateColToStr(inv.etd));
  if (inv.deposit_rate != null || lines.some(line => lineDetails(line).some(value => value != null))) {
    snapshot.push(JSON.stringify([inv.deposit_rate, lines.map(lineDetails)]));
  }
  if (lines.some(line => line.bds_order_no != null)) {
    snapshot.push(JSON.stringify(lines.map(line => line.bds_order_no ?? null)));
  }
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}

function blockReason(receiptCount: number, settlement?: SettlementUse): string | null {
  if (receiptCount) return '该发票已有收汇记录，无法修改或删除。请在「详情/收汇」核对。';
  if (settlement) return `结算单 ${settlement.settlement_no} 已引用该发票的收汇记录，请先在结算管理核对。`;
  return null;
}

// B127：'2026-02-30' 这种格式对、日历上不存在的日期，Date 会滚成 03-02，MySQL 严格模式则直接报错 500；
// 回写比对一次即拦下。格式本身由 DTO 的 @Matches 保证，这里再兜一层给接口直调/脚本用
const isValidDateStr = (s: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  return toLocalDateStr(new Date(y, m - 1, d)) === s;
};

// 出口发票/收汇子模块（结算Q12 推荐项）：订单→出口发票→逐笔收汇留痕；
// 拼柜一票多款按款项行金额占比分摊收汇（Q3 推荐项）
@Injectable()
export class ExportInvoiceService {
  constructor(
    @InjectRepository(ExportInvoice) private readonly repo: Repository<ExportInvoice>,
    @InjectRepository(ExportInvoiceItem) private readonly itemRepo: Repository<ExportInvoiceItem>,
    @InjectRepository(InvoiceReceipt) private readonly receiptRepo: Repository<InvoiceReceipt>,
    private readonly dataSource: DataSource,
    private readonly files: FileService,
  ) {}

  async check(id: number, actor: InvoiceActor & {menu_keys?: string[]}) {
    return invoiceChecklist(this.dataSource,await this.findOne(id, actor),actor);
  }

  async archiveCheckDocument(id: number, kind: string, file: Express.Multer.File, actor: InvoiceActor, receiptId?: string) {
    try {
      const receiptProof = kind === '收汇水单' && /^[1-9]\d*$/.test(receiptId || '');
      if ((!CHECK_KINDS.includes(kind) && !receiptProof) || !file) throw new BadRequestException('请选择资料类别和文件');
      return await this.dataSource.transaction(async manager => {
        await this.lockInvoice(manager,id);
        const receipt = receiptProof ? await manager.findOne(InvoiceReceipt,{where:{id:Number(receiptId),invoice_id:id},lock:{mode:'pessimistic_write'}}) : null;
        if (receiptProof && !receipt) throw new NotFoundException('本票下未找到该笔收汇');
        if (receipt?.slip_url) throw new ConflictException('该笔收汇已有原件，请刷新核对');
        const url = this.files.storeCheckDocument(file);
        if (receipt) { receipt.slip_url = url; await manager.save(InvoiceReceipt,receipt); }
        const original = this.files.buildFileInfo(file).originalName;
        const utf8 = Buffer.from(original,'latin1').toString('utf8');
        const name = /[^\x00-\xff]/.test(original) || utf8.includes('�') ? original : utf8;
        await manager.query('INSERT INTO invoice_check_document(invoice_id,kind,file_url,original_name,created_by) VALUES(?,?,?,?,?)',
          [id,kind,url,name.slice(0,255),actor.id]);
        return {url};
      });
    } catch(error) {
      if (file?.path) await unlink(file.path).catch(() => undefined);
      throw error;
    }
  }

  async removeCheckDocument(id: number, docId: number, actor: InvoiceActor) {
    const unusedUrl = await this.dataSource.transaction(async manager => {
      await this.lockInvoice(manager, id);
      const [doc] = await manager.query('SELECT file_url, created_by FROM invoice_check_document WHERE id=? AND invoice_id=? FOR UPDATE', [docId, id]);
      if (!doc) throw new NotFoundException('该归档原件不存在');
      if (!canDeleteArchive(actor, doc.created_by)) throw new ForbiddenException('只能删除本人上传的原件，或由财务、主管、管理员删除');
      const [slip] = await manager.query('SELECT id FROM invoice_receipt WHERE slip_url=? LIMIT 1', [doc.file_url]);
      if (slip) throw new BadRequestException('该文件为收汇水单原件，请在逐笔收汇中维护');
      await manager.query('DELETE FROM invoice_check_document WHERE id=? AND invoice_id=?', [docId, id]);
      const remaining = await manager.query('SELECT id FROM invoice_check_document WHERE file_url=? LIMIT 1', [doc.file_url]);
      return remaining.length ? null : doc.file_url as string;
    });
    const path = unusedUrl && storedCompanyFile(unusedUrl);
    if (path && companyFile(path)?.type === 'check') {
      const target = this.files.resolvePath(path);
      if (target) await unlink(target).catch(() => undefined);
    }
  }

  async costOrderSource(actor: InvoiceActor) {
    return { id: await invoiceCostCompany(this.dataSource, actor) };
  }

  async orderOptions(keyword = '', sourceId?: number, actor?: InvoiceActor) {
    const costId = await selectedCostCompany(this.dataSource, actor, sourceId);
    const search = String(keyword).trim().slice(0, 100), term = '%' + search + '%';
    const batchFilter = search ? ` OR EXISTS (SELECT 1 FROM ${matrixPoTable} WHERE batch.po_no LIKE ? OR batch.bds_no LIKE ?)` : '';
    const rows: InvoiceOrderOption[] = await this.dataSource.query(
      `${orderOptionSelect} WHERE o.deleted=0${costId ? ' AND o.company_id=?' : companySql('o')}
       AND (o.order_no LIKE ? OR o.style_no LIKE ? OR o.customer_po LIKE ? OR o.bds_order_no LIKE ?${batchFilter}) ORDER BY o.id DESC LIMIT 50`,
      [...(costId ? [costId] : []), ...Array(search ? 6 : 4).fill(term)],
    );
    return rows.map(order => {
      const { options, select } = references(order);
      const exact = select(search) || select('',search) || select();
      return { id: order.id, order_no: order.order_no, style_no: order.style_no?.trim(), bds_order_no: exact?.bds_order_no,
        po_options: options, order_qty: exact?.order_qty ?? null,
        unit_price: exact?.unit_price ?? null, currency: exact?.currency ?? null, po_no: exact?.po_no || null,
        customer_id: order.customer_id == null ? null : Number(order.customer_id), customer_name: order.customer_name ?? null };
    });
  }

  async matchImportOrders(items: {order_no: string; po_no?: string; bds_order_no?: string; style_no: string; amount: number | null}[], sourceId?: number, actor?: InvoiceActor) {
    const costId = await selectedCostCompany(this.dataSource, actor, sourceId);
    const norm = (value: string) => String(value || '').trim().toUpperCase();
    const terms = [...new Set(items.flatMap(row => [norm(row.order_no), norm(row.po_no), norm(row.style_no), norm(row.bds_order_no)]).filter(Boolean))];
    const orders: InvoiceOrderOption[] = terms.length ? await this.dataSource.query(
      `${orderOptionSelect} WHERE o.deleted=0${costId ? ' AND o.company_id=?' : companySql('o')}
       AND (o.order_no IN (?) OR o.customer_po IN (?) OR TRIM(o.style_no) IN (?) OR o.bds_order_no IN (?)
         OR EXISTS (SELECT 1 FROM JSON_TABLE(
           CONCAT('[', REPLACE(JSON_QUOTE(REPLACE(REPLACE(REPLACE(COALESCE(o.customer_po,''),'，',','),'、',','),';',',')),',','","'), ']'),
           '$[*]' COLUMNS(po VARCHAR(255) PATH '$')) AS parts WHERE TRIM(parts.po) IN (?))
         OR EXISTS (SELECT 1 FROM ${matrixPoTable} WHERE batch.po_no IN (?) OR batch.bds_no IN (?)))`,
      [...(costId ? [costId] : []), ...Array(7).fill(terms)],
    ) : [];
    const matches = new Map<string, InvoiceOrderOption[]>();
    const poById = new Map(orders.map(order => [order.id, orderPoNumbers(order).map(norm)]));
    for (const order of orders) {
      for (const value of new Set([norm(order.order_no), norm(order.style_no), ...bdsForPo(order).map(norm), ...poById.get(order.id)].filter(Boolean))) {
        const bucket = matches.get(value) || [];
        bucket.push(order);
        matches.set(value, bucket);
      }
    }
    return items.map(row => {
      const number = norm(row.order_no), po = norm(row.po_no), style = norm(row.style_no), bds = norm(row.bds_order_no);
      const candidates = (matches.get(number || po || bds || style) || []).filter(order =>
        (!number || norm(order.order_no) === number || poById.get(order.id).includes(number)) &&
        (!po || poById.get(order.id).includes(po)) && (!bds || bdsForPo(order,po).map(norm).includes(bds)) && (!style || norm(order.style_no) === style));
      const order = candidates.length === 1 && (!costId || (style && !costPoError(candidates[0], po))) ? candidates[0] : null;
      const codes=order?bdsForPo(order,po):[];
      const available = order && references(order);
      const batch = available?.select(po,bds) || available?.select(number) || available?.select();
      return {...row, order_id: order ? Number(order.id) : null, order_label: order?.order_no, order_qty: batch?.order_qty ?? null,
        order_unit_price: batch?.unit_price ?? null, order_currency: batch?.currency ?? null,
        po_options: available?.options, po_no: row.po_no || batch?.po_no || '', style_no: row.style_no || order?.style_no?.trim() || '',
        ...(codes.length===1 && !row.bds_order_no ? { bds_order_no: codes[0] } : {})};
    });
  }

  async create(dto: CreateExportInvoiceDto, createdBy: number, actor?: InvoiceActor) {
    const dup = await this.repo.findOne({ where: { invoice_no: dto.invoice_no, deleted: 0 } });
    if (dup) throw new ConflictException(`出口合同号 ${dto.invoice_no} 已存在`);
    return this.dataSource.transaction(manager => this.saveInvoice(manager, dto, createdBy, actor));
  }

  async update(id: number, dto: UpdateExportInvoiceDto, user: InvoiceActor) {
    return this.dataSource.transaction(async manager => {
      const { invoice, lines, linkedCost } = await this.lockMutable(manager, id, user, dto.edit_version);
      if (linkedCost && dto.order_company_id == null && dto.items.some(item =>
        item.order_id && lines.some(line => +line.order_id === +item.order_id))) {
        throw new BadRequestException('请保留订单所属公司为滔远，或重新选择达泰订单');
      }
      return this.saveInvoice(manager, dto, invoice.created_by, user, invoice, lines);
    });
  }

  private async saveInvoice(manager: EntityManager, dto: CreateExportInvoiceDto, createdBy: number,
    actor?: InvoiceActor, previous?: ExportInvoice, previousLines: ExportInvoiceItem[] = []) {
    if (dto.source_url && !await this.files.isExportInvoiceSource(dto.source_url, manager)) {
      throw new BadRequestException('请选择当前公司的出口发票附件');
    }
    if (!dto.items?.length) throw new BadRequestException('请至少填写一行款项(款号+金额)');
    if (dto.invoice_date && !isValidDateStr(dto.invoice_date)) {
      throw new BadRequestException(`发票日期 ${dto.invoice_date} 不是有效日期`);
    }
    if (dto.etd && !isValidDateStr(dto.etd)) {
      throw new BadRequestException(`ETD 船期 ${dto.etd} 不是有效日期`);
    }
    const depositRate = dto.deposit_rate === undefined ? previous?.deposit_rate ?? null : dto.deposit_rate;
    if (depositRate != null && !(+depositRate > 0 && +depositRate < 100)) {
      throw new BadRequestException('预付款比例须大于 0 且小于 100');
    }
    if (previousLines.some(line => lineDetails(line).some(value => value != null))
      && dto.items.every(line => line.po_no === undefined && line.quantity === undefined && line.unit_price === undefined && line.freight === undefined)) {
      throw new ConflictException('发票含有件数、单价或运费资料，请刷新页面后修改');
    }
    if (previousLines.some(line => line.bds_order_no != null) && dto.items.some(line => line.bds_order_no === undefined)) {
      throw new ConflictException('发票含有 BDS 订单号，请刷新页面后修改');
    }
    const lines = dto.items.map(item => {
      const amount = r4(item.quantity != null && item.unit_price != null ? item.quantity * item.unit_price : item.amount);
      if (!(amount > 0 && amount <= 99999999999.9999)) throw new BadRequestException('款项金额超出有效范围');
      return { order_id: item.order_id ?? null, style_no: item.style_no ?? null, amount,
        po_no: item.po_no?.trim() || null, bds_order_no: item.bds_order_no?.trim() || null,
        quantity: item.quantity ?? null, unit_price: item.unit_price ?? null, freight: item.freight ?? null };
    });
    const totalAmount = r4(lines.reduce((sum, line) => sum + line.amount, 0));
    if (totalAmount > 99999999999.9999) throw new BadRequestException('发票总额超出有效范围');
    const ids = [...new Set(dto.items.map(item => Number(item.order_id)).filter(Boolean))];
    const costId = await selectedCostCompany(manager, actor, dto.order_company_id);
    const linked = new Map<number, RefOrder>();
    if (costId) {
      if (lines.some(line => !line.order_id)) throw new BadRequestException('每一款都需关联滔远订单');
      const orders: InvoiceOrderOption[] = await manager.query(
        `${orderOptionSelect} WHERE o.deleted=0 AND o.company_id=? AND o.id IN (?) ORDER BY o.id FOR UPDATE OF o FOR SHARE OF mx`, [costId, ids]);
      const byId = new Map(orders.map(order => [Number(order.id), order]));
      for (const order of orders) linked.set(+order.id, order);
      const norm = (s: string) => String(s ?? '').trim().toUpperCase();
      for (const [index, line] of lines.entries()) {
        const order = byId.get(Number(line.order_id));
        const prefix = '第 ' + (index + 1) + ' 行';
        if (!order) throw new BadRequestException(prefix + '请选择有效的滔远订单');
        if (!norm(line.style_no) || norm(order.style_no) !== norm(line.style_no)) {
          throw new BadRequestException(prefix + '款号与滔远订单不一致');
        }
        const poError = costPoError(order, line.po_no);
        if (poError) throw new BadRequestException(prefix + poError);
        const bds = bdsForPo(order, line.po_no).map(norm);
        if ((bds.length || line.bds_order_no) && !bds.includes(norm(line.bds_order_no))) {
          throw new BadRequestException(prefix + 'BDS 订单号与所选 PO 不一致');
        }
      }
      await checkIncomeOwner(manager, ids, true);
    } else if (currentCompanyId() && ids.length) {
      const orders: RefOrder[] = await manager.query(
        `${refsSelect} WHERE o.id IN (?) AND o.deleted=0${companySql('o')} ORDER BY o.id FOR UPDATE OF o FOR SHARE OF mx`, [ids]);
      for (const order of orders) linked.set(+order.id, order);
      await checkIncomeOwner(manager, orders.map(order => +order.id), false);
      if (orders.length !== ids.length) {
        const available = new Set(orders.map(order => +order.id));
        // 归类前的旧关联仅可原样保留或移除（包含重复行），不可为失效订单增加金额或新挂一行。
        const key = (line: typeof lines[number] | ExportInvoiceItem) =>
          JSON.stringify([Number(line.order_id), line.style_no || '', r4(+line.amount), ...lineDetails(line), line.bds_order_no ?? null]);
        const retained = previousLines.map(key);
        for (const line of lines.filter(item => item.order_id && !available.has(+item.order_id))) {
          const index = retained.indexOf(key(line));
          if (index < 0) throw new BadRequestException('发票只能关联当前公司已归类的订单');
          retained.splice(index, 1);
        }
      }
    }
    // 校验现用号码；仅在修改同一原行、号码仍与订单相符时保留开票时的原号。
    const sources = new Map(previousLines.map(line => [+line.id, line]));
    let currency = refKey(dto.currency) || refKey(previous?.currency);
    for (const [index, line] of lines.entries()) {
      const sourceId = dto.items[index].source_item_id;
      const original = sources.get(sourceId);
      if (sourceId != null && !original) throw new ConflictException('原发票明细已变化，请刷新后再修改');
      if (original) sources.delete(sourceId);
      const order = linked.get(+line.order_id);
      if (!order) continue;
      const { options, select, project } = references(order);
      const issued = original && +original.order_id === +order.id ? project(original) : null;
      const same = issued && ['po_no','bds_order_no','style_no'].every(k => refKey(issued[k]) === refKey(line[k]));
      const batch = select(line.po_no, line.bds_order_no);
      // 修改备注等非金额信息时，订单后续改价或改币种不能影响开票时的原始金额。
      const unchanged = same && currency === refKey(previous?.currency) && +original.amount === line.amount &&
        ['quantity', 'unit_price', 'freight'].every(field => Number(original[field] ?? 0) === Number(line[field] ?? 0));
      const poCurrency = refKey(batch?.currency);
      if (poCurrency && !unchanged) {
        if (currency && poCurrency !== currency)
          throw new BadRequestException(`第 ${index+1} 行订单币种为 ${poCurrency}，与本票 ${currency} 不同，请按币种分开登记`);
        currency = poCurrency;
      }
      if (same) {
        line.po_no = original.po_no;
        line.bds_order_no = original.bds_order_no;
        line.style_no = original.style_no;
        continue;
      }
      if (line.style_no && order.style_no && refKey(line.style_no) !== refKey(order.style_no))
        throw new BadRequestException(`第 ${index+1} 行款号与所选订单不一致`);
      if (options.some(p => p.po_no) && (!batch || !batch.po_no))
        throw new BadRequestException(`第 ${index+1} 行请核对订单的 PO 号和 BDS 订单号`);
      if (batch?.po_no) line.po_no = batch.po_no;
      if (batch?.bds_order_no) line.bds_order_no = batch.bds_order_no;
      if (order.style_no) line.style_no = order.style_no;
    }
    const oldIds = new Set(previousLines.map(line => Number(line.order_id)).filter(Boolean));
    if (previous) await this.protectOrderLinks(manager, previous, [...oldIds].filter(id=>!ids.includes(id)));
    const sameOrders = ids.length === oldIds.size && ids.every(orderId => oldIds.has(orderId));
    const { customerId, customerName } = await this.resolveCustomer(dto, manager, previous, sameOrders, costId);
    const invoice = manager.create(ExportInvoice, {
      ...previous, ...companyWhere(), invoice_no: dto.invoice_no,
      source_url: dto.source_url === undefined ? previous?.source_url ?? null : dto.source_url || null,
      etd: dto.etd === undefined ? previous?.etd ?? null : dto.etd || null,
      invoice_date: dto.invoice_date || null, currency: currency || 'USD',
      total_amount: totalAmount, deposit_rate: depositRate,
      customer_name: customerName, customer_id: customerId, remark: dto.remark ?? null,
      created_by: createdBy, deleted: 0,
    } as ExportInvoice);
    let saved: ExportInvoice;
    try {
      saved = await manager.save(ExportInvoice, invoice);
    } catch (e) {
      if (isDupInvoiceNoError(e, legacyNumberIndex)) throw new ConflictException(`出口合同号 ${dto.invoice_no} 已存在`);
      throw e;
    }
    if (previous) await manager.delete(ExportInvoiceItem, { invoice_id: saved.id });
    await manager.save(ExportInvoiceItem, lines.map(line => manager.create(ExportInvoiceItem, {
      invoice_id: saved.id, ...line,
    } as ExportInvoiceItem)));
    await recomputeOrderSettled(manager, [...ids, ...previousLines.map(line => line.order_id)]);
    return saved;
  }

  /**
   * #76 E 发票的客户：选了就用（校验存在；抬头没填时用英文全称/名称补上）；没选就看款项行的订单——
   * 都属于同一家客户才带出，跨了几家就留空（按抬头文字归组），不替人猜。
   */
  private async resolveCustomer(dto: CreateExportInvoiceDto, db: InvoiceQuery, previous?: ExportInvoice, sameOrders = false, costId?: number): Promise<{ customerId: number | null; customerName: string | null }> {
    const typed = String(dto.customer_name ?? '').trim();
    if (previous && !previous.customer_id && !dto.customer_id && sameOrders) {
      return { customerId: null, customerName: typed || null };
    }
    const keepCustomer = !!previous?.customer_id && Number(dto.customer_id) === Number(previous.customer_id);
    if (previous && keepCustomer && (typed || !previous.customer_name)) {
      return { customerId: Number(previous.customer_id), customerName: typed || null };
    }
    let customerId: number | null = null;
    if (dto.customer_id) {
      customerId = Number(dto.customer_id);
    } else if (typed) {
      // 抬头客户已填写/识别时，先按抬头客户精确匹配客户档案；未命中则保持 customer_id=null，
      // 绝不拿订单上的中间商 customer_id 硬挂导致「抬头客户」与归属客户错配。
      const matched: any[] = (await db.query(
        'SELECT id FROM customer WHERE deleted = 0 AND (LOWER(TRIM(name)) = LOWER(?) OR LOWER(TRIM(legal_name)) = LOWER(?)) LIMIT 1',
        [typed, typed],
      )) ?? [];
      if (matched.length && matched[0]?.id != null) customerId = Number(matched[0].id);
    } else {
      const orderIds = [...new Set(dto.items.map((it) => Number(it.order_id)).filter((x) => x > 0))];
      if (orderIds.length) {
        const rows: any[] = (await db.query(
          `SELECT DISTINCT customer_id FROM order_main WHERE deleted = 0${costId ? ' AND company_id=?' : companySql()} AND id IN (${orderIds.map(() => '?').join(',')})`, costId ? [costId, ...orderIds] : orderIds)) ?? [];
        if (rows.length === 1 && rows[0].customer_id != null) customerId = Number(rows[0].customer_id);
      }
    }
    if (customerId == null) return { customerId: null, customerName: typed || null };
    const c: any[] = (await db.query('SELECT id, name, legal_name FROM customer WHERE id = ? AND deleted = 0', [customerId])) ?? [];
    if (!c.length) {
      if (previous && keepCustomer) return { customerId, customerName: previous.customer_name || null };
      if (dto.customer_id) throw new BadRequestException(`客户 #${customerId} 不存在`);
      return { customerId: null, customerName: typed || null }; // 订单上的客户已被删：不挂，按抬头文字归组
    }
    return { customerId, customerName: (typed || String(c[0].legal_name || c[0].name || '').trim()).slice(0, 100) || null };
  }

  /**
   * 需求5：只修正出口发票的应收归属客户。
   * - 严格 companyWhere()：只能改当前主体的发票；
   * - 不调用 lockMutable()：已有收汇的发票也能纠偏；
   * - 只写 customer_id（可选同步 customer_name），绝不碰 total_amount/款项行/收汇记录；
   * - 写 change_log 审计留痕，updated_at 由 TypeORM 自动更新。
   */
  async updateCustomer(id: number, dto: UpdateInvoiceCustomerDto, actor?: InvoiceActor) {
    const customerId = Number(dto.customer_id);
    if (!Number.isSafeInteger(customerId) || customerId < 1) throw new BadRequestException('客户参数不合法');
    await this.dataSource.transaction(async manager => {
      const invoice = await manager.findOne(ExportInvoice, {
        where: { ...companyWhere(), id, deleted: 0 },
        lock: { mode: 'pessimistic_write' },
      });
      if (!invoice) throw new NotFoundException(`出口发票 #${id} 不存在`);
      const rows: { id: number; name: string | null; legal_name: string | null }[] = await manager.query(
        'SELECT id,name,legal_name FROM customer WHERE id=? AND deleted=0', [customerId],
      );
      if (!rows.length) throw new BadRequestException(`客户 #${customerId} 不存在`);
      const previousCustomerId = invoice.customer_id;
      invoice.customer_id = customerId;
      if (dto.sync_customer_name) {
        invoice.customer_name = String(rows[0].legal_name || rows[0].name || '').trim().slice(0, 100) || null;
      }
      await manager.save(ExportInvoice, invoice);
      await manager.query(
        'INSERT INTO change_log (biz_type,biz_id,field,old_value,new_value,operator_id) VALUES (?,?,?,?,?,?)',
        ['EXPORT_INVOICE', id, 'customer_id', previousCustomerId == null ? null : String(previousCustomerId), String(customerId), actor?.id ?? null],
      );
    });
    return this.findOne(id, actor);
  }

  async findAll(page = 1, size = 20, keyword?: string, orderId?: number, customerId?: number, customerName?: string, actor?: InvoiceActor) {
    size = Math.min(Math.max(+size || 20, 1), 100); page = Math.max(+page || 1, 1);
    const base = { ...companyWhere(), deleted: 0 } as any;
    if (customerId !== undefined) base.customer_id = customerId; // #76 E：按客户 ID 筛选
    // 按抬头客户精确筛选（与「按客户应收」归组口径完全一致）
    let scopedInvIds: number[] | undefined;
    const cname = String(customerName ?? '').trim();
    if (cname) {
      const rows: Array<{ id: number | string }> = cname === '__EMPTY__'
        ? ((await this.dataSource.query(
          `SELECT id FROM export_invoice WHERE deleted = 0${companySql()} AND (customer_name IS NULL OR TRIM(customer_name) = '') AND customer_id IS NULL`,
        )) ?? [])
        : ((await this.dataSource.query(
          `SELECT id FROM export_invoice WHERE deleted = 0${companySql()} AND LOWER(TRIM(customer_name)) = LOWER(?)`,
          [cname],
        )) ?? []);
      const ids = rows.map((r) => Number(r.id)).filter((n) => n > 0);
      if (!ids.length) return { items: [], total: 0, page, size };
      scopedInvIds = ids;
      base.id = In(ids);
    }
    // 订单→出口发票反查（关联单据 chip）：order_id 挂在款项行(export_invoice_item)上而非发票主表
    // （一票多款），故先取命中该订单的发票 id 再过滤；无命中直接空页，避免 In([]) 全表扫。
    if (orderId !== undefined) {
      if (currentCompanyId() && actor) {
        const costId = await invoiceCostCompany(this.dataSource, actor);
        const visible = await this.dataSource.query('SELECT id FROM order_main WHERE id=? AND deleted=0 AND company_id IN (?)',
          [orderId, costId ? [currentCompanyId(), costId] : [currentCompanyId()]]);
        if (!visible.length) return { items: [], total: 0, page, size };
      }
      const lines = await this.itemRepo.find({ where: { order_id: orderId }, select: ['invoice_id'] });
      let invIds = [...new Set(lines.map((l) => +l.invoice_id))];
      if (scopedInvIds !== undefined) {
        const allow = new Set(scopedInvIds);
        invIds = invIds.filter((id) => allow.has(id));
      }
      if (!invIds.length) return { items: [], total: 0, page, size };
      scopedInvIds = invIds;
      base.id = In(invIds);
    }
    // #216：款号/PO/BDS 订单号都在款项行(export_invoice_item)上，主表没有这些列——
    // 只搜 invoice_no/customer_name 时搜「I27.290.14855」或片段「14855」都出不来。
    // keyword 非空时并行查子表命中发票 id（带公司/订单范围交集，口径与主表分支一致）；
    // 子表查询本身不加公司条件：命中集合只作为 id 过滤，最终仍与 base 里的 company_id 求 AND，不会串主体。
    const kw = String(keyword ?? '').trim();
    if (!kw) {
      const [items, total] = await this.repo.findAndCount({
        where: base, skip: (page - 1) * size, take: size, order: { id: 'DESC' },
      });
      return this.decoratePage(items, total, page, size, actor);
    }
    const like = `%${kw}%`;
    const lineHits = await this.itemRepo.find({
      where: [{ style_no: Like(like) }, { po_no: Like(like) }, { bds_order_no: Like(like) }],
      select: ['invoice_id'],
    });
    // 原编号仍可查。新号只匹配有权看的订单及该票实际关联的 PO，不能带出同单其他批次。
    const owner = currentCompanyId();
    if (owner) {
      const cost = await invoiceCostCompany(this.dataSource, actor);
      const candidates = await this.dataSource.query(
        `SELECT o.id,o.style_no,o.customer_po,o.bds_order_no,mx.matrix_data,
            i.invoice_id,i.style_no AS billed_style,i.po_no,i.bds_order_no AS billed_bds
           FROM export_invoice_item i JOIN export_invoice e ON e.id=i.invoice_id
           JOIN order_main o ON i.order_id=o.id LEFT JOIN order_size_matrix mx ON mx.order_id=o.id
          WHERE e.company_id=? AND e.deleted=0 AND o.deleted=0 AND o.company_id IN (?)
            AND (o.style_no LIKE ? OR o.customer_po LIKE ? OR o.bds_order_no LIKE ?
              OR EXISTS (SELECT 1 FROM ${matrixPoTable} WHERE batch.po_no LIKE ? OR batch.bds_no LIKE ?))`,
        [owner, cost ? [owner, cost] : [owner], ...Array(5).fill(like)]);
      for (const match of candidates) {
        const current = references(match).project({style_no:match.billed_style,po_no:match.po_no,bds_order_no:match.billed_bds});
        if ([current.style_no,current.po_no,current.bds_order_no].some(s => refKey(s).includes(refKey(kw))))
          lineHits.push({invoice_id:match.invoice_id} as ExportInvoiceItem);
      }
    }
    const lineIds = [...new Set(lineHits.map((l) => +l.invoice_id))]
      .filter((id) => scopedInvIds === undefined || scopedInvIds.includes(id));
    const where: any[] = [
      { ...base, invoice_no: Like(like) },
      { ...base, customer_name: Like(like) },
      ...(lineIds.length ? [{ ...base, id: In(lineIds) }] : []),
    ];
    const [items, total] = await this.repo.findAndCount({
      where, skip: (page - 1) * size, take: size, order: { id: 'DESC' },
    });
    return this.decoratePage(items, total, page, size, actor);
  }

  // 先按发票分页，再读取本页的款项和收汇，同一笔结汇只随所属发票返回一次。
  private async decoratePage(items: ExportInvoice[], total: number, page: number, size: number, actor?: InvoiceActor) {
    if (items.length) {
      const ids = items.map((i) => +i.id);
      const [lines, receipts, uses, allFees] = await Promise.all([
        this.itemRepo.find({ where: { invoice_id: In(ids) }, order: { id: 'ASC' } }),
        this.receiptRepo.find({
          where: { invoice_id: In(ids) },
          select: ['id', 'invoice_id', 'receipt_type', 'amount', 'conversion_amount', 'conversion_rate', 'conversion_date', 'available_cny'],
          order: { conversion_date: 'ASC', id: 'ASC' },
        }),
        this.settlementUses(this.dataSource, ids), readReceiptFees(this.dataSource, ids),
      ]);
      const orderView = await this.orderView(lines, currentCompanyId(), actor, false);
      const reductions=await offsets(this.dataSource,ids);
      const customerIds = [...new Set((items as any[]).map(i => Number(i.customer_id)).filter(Boolean))];
      const customerRows: { id: number; name: string | null; legal_name: string | null }[] = customerIds.length
        ? await this.dataSource.query('SELECT id,name,legal_name FROM customer WHERE id IN (?) AND deleted=0', [customerIds])
        : [];
      const customerMap = new Map(customerRows.map(c => [Number(c.id), c]));
      for (const inv of items as any[]) {
        inv.items = lines.filter((l) => +l.invoice_id === +inv.id);
        const customer = customerMap.get(Number(inv.customer_id));
        inv.customer_label = customer ? (customer.name || customer.legal_name || null) : null;
        inv.customer_legal_name = customer?.legal_name ?? null;
        const rs = receipts.filter((rc) => +rc.invoice_id === +inv.id);
        const fees = allFees.filter(f => +f.invoice_id === +inv.id);
        Object.assign(inv, invoiceCollection(+inv.total_amount, r4(rs.reduce((sum, rc) => sum + +rc.amount, 0)), confirmedTotal(fees),reductions.get(+inv.id)));
        inv.receipt_count = rs.length;
        inv.conversions = rs.filter(r => r.conversion_amount != null && r.conversion_rate != null && r.conversion_date)
          .map(r => ({
            id: r.id, receipt_type: r.receipt_type,
            conversion_amount: r.conversion_amount, conversion_rate: r.conversion_rate, conversion_date: r.conversion_date,
            conversion_cny: invoiceMoneyProduct(r.conversion_amount, r.conversion_rate), available_cny: r.available_cny,
          }));
        Object.assign(inv, paymentPlan(inv, rs, fees));
        inv.mutation_block_reason = reductions.has(+inv.id)?'已有内销抵减，请先核对收款':blockReason(rs.length, uses.find(use => +use.invoice_id === +inv.id));
        inv.edit_version = editVersion(inv, inv.items);
        inv.items = inv.items.map(orderView);
        if (inv.items.some(item => item.order_restricted)) {
          inv.order_restricted = true;
          inv.mutation_block_reason = '本票关联其他公司订单，请由有双主体结算权限的财务人员核对';
        }
      }
    }
    return { items, total, page, size };
  }

  // 只补充当前发票已挂的订单资料。无双主体权限时仍可查本司票面，不返回对方订单的 ID、单号和数量。
  private async orderView(items: ExportInvoiceItem[], company: number, actor?: InvoiceActor, detail = true) {
    const ids = [...new Set(items.map(item => Number(item.order_id)).filter(Boolean))];
    const same: RefOrder[] = ids.length ? await this.dataSource.query(
      `${refsSelect} WHERE o.id IN (?) AND o.deleted=0 AND o.company_id <=> ?${companySql('o')}`, [ids, company ?? null],
    ) : [];
    const orders = new Map(same.map(row => [+row.id, row]));
    const outside = new Set<number>();
    if (actor && ids.length && currentCompanyId() && Number(company) === currentCompanyId()) {
      const other: { id: number }[] = await this.dataSource.query(
        'SELECT id FROM order_main WHERE id IN (?) AND deleted=0 AND company_id<>?', [ids, company]);
      for (const row of other) outside.add(+row.id);
    }
    const costId = outside.size ? await invoiceCostCompany(this.dataSource, actor) : null;
    if (costId) {
      const rows: RefOrder[] = await this.dataSource.query(
        `${refsSelect} WHERE o.id IN (?) AND o.deleted=0 AND o.company_id=?`, [[...outside], costId]);
      for (const row of rows) orders.set(+row.id, row);
    }
    const batches = new Map([...orders].map(([id,o]) => [id,references(o)]));
    return (line: ExportInvoiceItem) => {
      const cross = outside.has(+line.order_id);
      const order = orders.get(+line.order_id);
      const restricted = cross && !order;
      const refs = batches.get(+line.order_id);
      const current = refs?.project(line) ?? line;
      const batch = refs?.select(current.po_no,current.bds_order_no);
      return { ...current, ...(detail && refs ? { po_options: refs.options } : {}), ...(restricted ? { order_id: null, order_restricted: true } : {}),
        ...(cross && order ? { order_company_id: costId, order_company_name: '滔远' } : {}),
        // 保留旧接口的整单数量。对应批次缺少分配数据时，不把整单数量重复计到每个 PO。
        order_no: order?.order_no, order_qty: order?.order_qty ?? null, po_order_qty: batch?.order_qty ?? null };
    };
  }

  async findOne(id: number, actor?: InvoiceActor) {
    const inv = await this.repo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!inv) throw new NotFoundException(`出口发票 #${id} 不存在`);
    const [items, receipts, uses, customers, fees] = await Promise.all([
      this.itemRepo.find({ where: { invoice_id: id }, order: { id: 'ASC' } }),
      this.receiptRepo.find({ where: { invoice_id: id }, order: { receipt_date: 'ASC' } }),
      this.settlementUses(this.dataSource, [id]),
      inv.customer_id ? this.dataSource.query('SELECT name,legal_name FROM customer WHERE id=?', [inv.customer_id]) : [],
      readReceiptFees(this.dataSource, [id]),
    ]);
    const lineViews = items.map(await this.orderView(items, inv.company_id, actor));
    const restricted = lineViews.some(line => line.order_restricted);
    const reduction=(await offsets(this.dataSource,[id])).get(id);
    const receipt_total = r4(receipts.reduce((s, rc) => s + +rc.amount, 0));
    return { ...inv, ...paymentPlan(inv, receipts, fees), customer_label: customers[0]?.name || customers[0]?.legal_name || null,
      customer_legal_name: customers[0]?.legal_name ?? null, items: lineViews, order_restricted: restricted,
      receipts: receipts.map(r => ({ ...receiptWithConversion(r), fees: fees.filter(f => +f.receipt_id === +r.id) })),
      ...invoiceCollection(+inv.total_amount, receipt_total, confirmedTotal(fees),reduction),
      mutation_block_reason: restricted ? '本票关联其他公司订单，请由有双主体结算权限的财务人员核对' : reduction?'已有内销收款抵减，请先核对内销记录':blockReason(receipts.length, uses[0]), edit_version: editVersion(inv, items) };
  }

  private settlementUses(db: InvoiceQuery, ids: number[]): Promise<SettlementUse[]> {
    return db.query(
      `SELECT DISTINCT e.id AS invoice_id, s.settlement_no
         FROM export_invoice e
         JOIN settlement_receipt r ON r.invoice_no=e.invoice_no AND r.source='INVOICE'
         JOIN settlement s ON s.id=r.settlement_id AND s.deleted=0 AND s.company_id <=> e.company_id
        WHERE e.id IN (?) AND e.deleted=0${companySql('e')}
        ORDER BY s.settlement_no`, [ids]);
  }

  private async lockInvoice(manager: EntityManager, id: number) {
    const invoice = await manager.findOne(ExportInvoice, {
      where: { ...companyWhere(), id, deleted: 0 }, lock: { mode: 'pessimistic_write' },
    });
    if (!invoice) throw new NotFoundException(`出口发票 #${id} 不存在`);
    return invoice;
  }

  private async lockMutable(manager: EntityManager, id: number, user: InvoiceActor, version?: string) {
    const invoice = await this.lockInvoice(manager, id);
    const linkedCost = await linkedCostCompany(manager, id, user);
    if (user.role === UserRole.BUSINESS && Number(invoice.created_by) !== Number(user.id)) {
      throw new ForbiddenException('业务人员只能修改或删除本人登记的出口发票');
    }
    // 同步收汇在结算单行锁内生成快照；先等此前已开始的同步结束，再读取实际引用。
    await manager.query(
      `SELECT s.id FROM settlement s JOIN export_invoice_item i ON i.order_id=s.order_id
        WHERE i.invoice_id=? AND s.deleted=0${companySql('s')} FOR SHARE`, [id]);
    if((await offsets(manager,[id])).has(id)) throw new BadRequestException('本票已有内销抵减，请先核对内销收款');
    const receiptCount = await manager.count(InvoiceReceipt, { where: { invoice_id: id } });
    const uses = receiptCount ? [] : await this.settlementUses(manager, [id]);
    const reason = blockReason(receiptCount, uses[0]);
    if (reason) throw new BadRequestException(reason);
    const lines = await manager.find(ExportInvoiceItem, { where: { invoice_id: id }, order: { id: 'ASC' } });
    if (version !== undefined && version !== editVersion(invoice, lines)) {
      throw new ConflictException('该发票已被修改，请重新打开后核对');
    }
    return { invoice, lines, linkedCost };
  }

  // 发票变动只使已分摊本票的结算单待重算，来源不清的历史行由经办人核对。
  private async markSettlementsRecalc(manager: EntityManager, invoiceId: number, reviewedOnly = false) {
    await manager.query(`UPDATE settlement s
      JOIN export_invoice_item i ON i.order_id=s.order_id
      JOIN export_invoice e ON e.id=i.invoice_id AND e.company_id <=> s.company_id
      SET s.needs_recalc = 1 WHERE e.id=? AND s.status='CONFIRMED' AND s.deleted=0${companySql('s')}
        ${reviewedOnly ? 'AND s.profit_reviewed_at IS NOT NULL' : ''}
        AND EXISTS (SELECT 1 FROM settlement_receipt a LEFT JOIN invoice_receipt r ON r.id=a.source_receipt_id
          WHERE a.settlement_id=s.id AND a.source='INVOICE' AND a.amount>0
            AND (r.invoice_id=e.id OR (a.source_receipt_id IS NULL AND a.invoice_no=e.invoice_no)))`, [invoiceId]);
  }

  private conversion(dto: ReceiptConversionDto, receiptAmount: number) {
    const amount = dto.conversion_amount ?? null, rate = dto.conversion_rate ?? null;
    const date = dto.conversion_date ?? null, available = dto.available_cny ?? null;
    if ([amount, rate, date, available].some(value => value != null)) {
      if (!(amount > 0 && rate > 0 && date && isValidDateStr(date))) {
        throw new BadRequestException('请同时填写结汇外币金额、汇率和有效的结汇日期');
      }
      if (amount > receiptAmount) throw new BadRequestException('结汇外币金额不能超过本笔收汇金额');
    }
    return { conversion_amount: amount, conversion_rate: rate, conversion_date: date, available_cny: available };
  }

  async updateConversion(id: number, receiptId: number, dto: ReceiptConversionDto, actor?: InvoiceActor) {
    if (dto.conversion_amount === undefined && dto.conversion_rate === undefined && dto.conversion_date === undefined && dto.available_cny === undefined) {
      throw new BadRequestException('请提交要登记或清空的结汇资料');
    }
    return this.dataSource.transaction(async manager => {
      await this.lockInvoice(manager, id);
      await linkedCostCompany(manager, id, actor);
      const receipt = await manager.findOne(InvoiceReceipt, { where: { id: receiptId, invoice_id: id } });
      if (!receipt) throw new NotFoundException('收汇记录不存在');
      const changes = {
        conversion_amount: dto.conversion_amount === undefined ? receipt.conversion_amount : dto.conversion_amount,
        conversion_rate: dto.conversion_rate === undefined ? receipt.conversion_rate : dto.conversion_rate,
        conversion_date: dto.conversion_date === undefined ? receipt.conversion_date : dto.conversion_date,
        available_cny: dto.available_cny === undefined ? receipt.available_cny : dto.available_cny,
      };
      Object.assign(receipt, this.conversion(changes, +receipt.amount));
      await this.markSettlementsRecalc(manager,id,true);
      return receiptWithConversion(await manager.save(InvoiceReceipt, receipt));
    });
  }

  async saveReceiptFee(id: number, receiptId: number, kind: InvoiceFeeKind, dto: ReceiptFeeDto, actor: InvoiceActor) {
    if (!currentCompanyId()) throw new BadRequestException('请选择发票所属公司');
    return this.dataSource.transaction(async manager => {
      const invoice = await this.lockInvoice(manager, id);
      await linkedCostCompany(manager, id, actor);
    if((await offsets(manager,[id])).has(id)) throw new BadRequestException('本票已有内销抵减，请先核对内销收款');
      const fee = await reviewReceiptFee(manager, invoice, receiptId, kind, dto, actor);
      await this.markSettlementsRecalc(manager,id,true);
      await recomputeOrderSettled(manager, await ordersOfInvoice(manager, id));
      return fee;
    });
  }

  // 逐笔收汇登记（多笔多汇率，Q12/Q13）
  async addReceipt(id: number, dto: AddReceiptDto, actor?: InvoiceActor) {
    if (!(+dto.amount > 0)) throw new BadRequestException('收汇金额须大于 0');
    if (!dto.receipt_date) throw new BadRequestException('请选择收汇日期'); // '' 写 DATE NOT NULL 列必 500，前置拦截（举一反三 B9）
    if (!isValidDateStr(dto.receipt_date)) throw new BadRequestException(`收汇日期 ${dto.receipt_date} 不是有效日期`); // B127
    return this.dataSource.transaction(async (manager) => {
      // B048：锁发票行、事务内累计——同一水单登记两次 / 并发双击都拦在「累计收汇 ≤ 发票金额」闸门，
      // 与付款侧超付闸门同口径；此前收汇 2 倍照收，结算同步后金额与毛利跟着虚高
      const inv = await this.lockInvoice(manager, id);
    if((await offsets(manager,[id])).has(id)) throw new BadRequestException('本票已有内销抵减，请先核对内销收款');
      const costId = await linkedCostCompany(manager, id, actor);
      if (inv.company_id && currentCompanyId()) await checkReceiptRoute(manager, id, costId ?? +inv.company_id, false);
      const existed = await manager.find(InvoiceReceipt, { where: { invoice_id: id } });
      const fees = await readReceiptFees(manager, [id]);
      const received = r4(existed.reduce((s, rc) => s + +rc.amount, 0));
      const amount = r4(+dto.amount);
      if (!(amount > 0)) throw new BadRequestException('收汇金额须大于 0');
      const type = dto.receipt_type ?? 'GENERAL';
      if (inv.deposit_rate == null && type !== 'GENERAL') throw new BadRequestException('普通发票请选择普通收汇');
      if (inv.deposit_rate != null) {
        if (type !== 'DEPOSIT' && type !== 'BALANCE') throw new BadRequestException('请选择预付款或尾款');
        const plan = paymentPlan(inv, existed, fees);
        const isDeposit = type === 'DEPOSIT';
        const limit = isDeposit ? plan.deposit_due : plan.balance_due;
        const prior = isDeposit ? plan.deposit_received + plan.deposit_fee : plan.balance_received + plan.balance_fee;
        if (r4(prior + amount) > limit) throw new BadRequestException(`本次收汇超过${isDeposit ? '预付款' : '尾款'}待收金额 ${r4(limit - prior)}`);
      }
      const deducted = confirmedTotal(fees);
      if (deducted > 0 && r4(received + amount + deducted) > +inv.total_amount) {
        throw new BadRequestException('本次收汇超过扣除已确认费用后的待收余额');
      }
      if (received + amount > +inv.total_amount + 0.01) {
        throw new BadRequestException(
          `累计收汇 ${(received + amount).toFixed(2)} 超过发票金额 ${(+inv.total_amount).toFixed(2)}（已收 ${received.toFixed(2)}，本次 ${amount.toFixed(2)}）`,
        );
      }
      const saved = await manager.save(InvoiceReceipt, manager.create(InvoiceReceipt, {
        invoice_id: id,
        amount, receipt_type: type, ...this.conversion(dto, amount),
        exchange_rate: dto.exchange_rate || null, // '' 须归 NULL（举一反三 B9）
        receipt_date: dto.receipt_date,
        slip_url: dto.slip_url ?? null,
        remark: dto.remark ?? null,
      } as any));
      await recomputeOrderSettled(manager, await ordersOfInvoice(manager, id)); // #76 F：收齐了可能就结清了
      await this.markSettlementsRecalc(manager, id);
      return receiptWithConversion(saved);
    });
  }

  async removeReceipt(id: number, receiptId: number, actor?: InvoiceActor) {
    await this.dataSource.transaction(async (manager) => {
      await this.lockInvoice(manager, id);
      await linkedCostCompany(manager, id, actor);
      await manager.query(`SELECT o.id FROM order_main o JOIN export_invoice_item i ON i.order_id=o.id WHERE i.invoice_id=? ORDER BY o.id FOR UPDATE`,[id]);
      const row = await manager.findOne(InvoiceReceipt, { where: { id: receiptId, invoice_id: id } });
      if (!row) throw new NotFoundException(`收汇记录 #${receiptId} 不存在`);
      const fees = (await readReceiptFees(manager, [id])).filter(f => +f.receipt_id === receiptId);
      if (fees.some(f => f.status !== 'VOID')) throw new BadRequestException('该笔收汇已登记扣费，请先撤销扣费再删除收汇');
      const [use] = await manager.query(`SELECT s.settlement_no FROM settlement_receipt a JOIN settlement s ON s.id=a.settlement_id AND s.deleted=0 WHERE a.source_receipt_id=? LIMIT 1 FOR SHARE`,[receiptId]);
      if (use) throw new BadRequestException('该笔收汇已由 '+use.settlement_no+' 分摊，请先在原结算单核对并解除引用');
      if (fees.length) await manager.delete(InvoiceReceiptFee, { receipt_id: receiptId });
      await manager.delete(InvoiceReceipt, { id: receiptId });
      await recomputeOrderSettled(manager, await ordersOfInvoice(manager, id)); // #76 F：删了收汇就不再结清
      await this.markSettlementsRecalc(manager, id); // B049：删收汇同样要给已确认结算单打「待重算」
    });
  }

  // 内销收款以仍在有效出口发票上的本公司订单为依据，最后一条来源不可静默移除。
  private async protectOrderLinks(manager: EntityManager, invoice: ExportInvoice, orderIds: number[]) {
    if (!invoice.company_id || !orderIds.length) return;
    const settlements = await manager.query(
      `SELECT 1 FROM settlement s JOIN order_main o ON o.id=s.order_id
       WHERE s.order_id IN (?) AND s.company_id=? AND s.deleted=0 AND o.company_id<>s.company_id
       LIMIT 1 FOR SHARE`, [orderIds, invoice.company_id]);
    if (settlements.length) throw new BadRequestException('已建立跨公司结算单，请先核对结算单，不能移除原订单关联');
    const linked = await manager.query(
      `SELECT b.id FROM domestic_invoice_order l JOIN domestic_invoice b ON b.id=l.invoice_id
        WHERE b.company_id=? AND l.order_id IN (?) AND NOT EXISTS (
          SELECT 1 FROM export_invoice_item i JOIN export_invoice e ON e.id=i.invoice_id
          WHERE i.order_id=l.order_id AND e.company_id=b.company_id AND e.id<>? AND e.deleted=0
        ) LIMIT 1 FOR SHARE`, [invoice.company_id, orderIds, invoice.id]);
    if (linked.length) throw new BadRequestException('该订单已关联内销发票，请先在内销核对并解除关联');
  }

  async remove(id: number, user: InvoiceActor, version?: string) {
    await this.dataSource.transaction(async manager => {
      const { invoice, lines } = await this.lockMutable(manager, id, user, version);
      await this.protectOrderLinks(manager,invoice,lines.map(line=>Number(line.order_id)).filter(Boolean));
      invoice.deleted = 1;
      invoice.invoice_no = releasedInvoiceNo(invoice.invoice_no, +invoice.id, 50);
      await manager.save(ExportInvoice, invoice);
      await recomputeOrderSettled(manager, lines.map(line => line.order_id));
    });
  }

  /**
   * #76 E 按客户应收：每家（同币种）已开票、已收汇、未收汇，没收齐的发票几张、最早一张的开票日期。
   * 与出口发票列表的「抬头客户」保持一致：抬头客户非空时一律以抬头客户（customer_name，忽略大小写与首尾空格）归组与展示；
   * 仅当抬头客户为空时，才兜底用关联客户档案名（customer_id）或归「未填客户」。币种不同分开，不相加。
   */
  async receivables() {
    const rows: any[] = (await this.dataSource.query(
      `SELECT e.id, e.invoice_date, e.currency, e.total_amount, e.customer_id, e.customer_name, c.name AS cust_name,
              COALESCE((SELECT SUM(r.amount) FROM invoice_receipt r WHERE r.invoice_id = e.id), 0) AS received,
              ${confirmedFeeSql} AS confirmed_fee,${offsetSql} AS domestic_offset
         FROM export_invoice e
         LEFT JOIN customer c ON c.id = e.customer_id
        WHERE e.deleted = 0${companySql('e')}`)) ?? [];
    const by = new Map<string, any>();
    for (const r of rows) {
      const cid = r.customer_id != null ? Number(r.customer_id) : null;
      const title = String(r.customer_name ?? '').trim();
      const label = title || (cid != null ? String(r.cust_name ?? `客户#${cid}`) : '未填客户');
      const currency = String(r.currency ?? 'USD');
      const groupKey = title
        ? `title:${title.toUpperCase()}`
        : (cid != null ? `id:${cid}` : 'empty');
      const key = `${groupKey}\u0001${currency}`;
      let g = by.get(key);
      if (!g) {
        g = {
          customer_id: title ? null : cid,
          customer_name: title || (cid != null ? null : '__EMPTY__'),
          customer: label,
          currency,
          invoice_count: 0, invoiced: 0, received: 0, confirmed_fee: 0, outstanding: 0,
          open_count: 0, oldest_open_date: null as string | null,
        };
        by.set(key, g);
      }
      const total = r4(+r.total_amount);
      const got = r4(+r.received);
      g.invoice_count++;
      g.invoiced = r4(g.invoiced + total);
      g.received = r4(g.received + got);
      const fees = Number(r.confirmed_fee ?? 0);
      const reduction=Number(r.domestic_offset??0);
      const balance = invoiceCollection(total, got, fees,reduction);
      if(reduction)g.domestic_offset=r4((g.domestic_offset||0)+reduction);
      g.confirmed_fee = r4(g.confirmed_fee + fees);
      g.outstanding = r4(g.outstanding + balance.receipt_balance);
      if (!balance.settled) {
        g.open_count++;
        const d = dateColToStr(r.invoice_date); // mysql2 把 DATE 列给成 Date 对象，不能直接 String().slice
        if (d && (!g.oldest_open_date || d < g.oldest_open_date)) g.oldest_open_date = d;
      }
    }
    return [...by.values()]
      .sort((a, b) => b.outstanding - a.outstanding || a.customer.localeCompare(b.customer));
  }

  // 某订单在各发票中的收汇份额(Q3:按该款发票金额占比分摊逐笔收汇)——供结算拉取
  // B125 同类：此前逐款项行 findOne 发票 + find 收汇（N+1），改为一次 In() 取齐
  async allocatedReceiptsForOrder(orderId: number, manager?: EntityManager) {
    const items = manager ? manager.getRepository(ExportInvoiceItem) : this.itemRepo;
    const invoices = manager ? manager.getRepository(ExportInvoice) : this.repo;
    const receipts = manager ? manager.getRepository(InvoiceReceipt) : this.receiptRepo;
    const linked = await items.find({ where: { order_id: orderId } });
    if (!linked.length) return [];
    const ids = [...new Set(linked.map(row => Number(row.invoice_id)))];
    const [docs, payments, siblings] = await Promise.all([
      invoices.find({ where: { ...companyWhere(), id: In(ids), deleted: 0 } }),
      receipts.find({ where: { invoice_id: In(ids) }, order: { receipt_date: 'ASC', id: 'ASC' } }),
      items.find({ where: { invoice_id: In(ids) } }),
    ]);
    return payments.flatMap(rc => {
      const invoice = docs.find(d => +d.id === +rc.invoice_id);
      if (!invoice || !(+invoice.total_amount > 0)) return [];
      const rows = siblings.filter(i => +i.invoice_id === +invoice.id);
      return [{source_receipt_id: +rc.id, invoice_no: invoice.invoice_no, currency: invoice.currency,
        amount: orderReceiptShare(rows, +orderId, +invoice.total_amount, +rc.amount), exchange_rate: rc.exchange_rate == null ? null : +rc.exchange_rate,
        receipt_date: rc.receipt_date, slip_url: rc.slip_url ?? null}];
    });
  }
}
