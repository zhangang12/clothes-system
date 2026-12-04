import { createHash } from 'node:crypto';
import { UserRole } from '@i9/types';
import { companyWhere, companySql, currentCompanyId } from '../../common/company-scope';
import { Injectable, NotFoundException, BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In, Like, DataSource, DefaultNamingStrategy, EntityManager } from 'typeorm';
import { ExportInvoice } from './export-invoice.entity';
import { ExportInvoiceItem } from './export-invoice-item.entity';
import { InvoiceReceipt } from './invoice-receipt.entity';
import { CreateExportInvoiceDto, UpdateExportInvoiceDto } from './dto/create-export-invoice.dto';
import { AddReceiptDto } from './dto/add-receipt.dto';
import { toLocalDateStr, dateColToStr } from '../../common/utils/local-date';
import { releasedInvoiceNo, isDupInvoiceNoError } from '../reconciliation/invoice-no.util';
import { recomputeOrderSettled, ordersOfInvoice } from '../order/order-settled';

// 部分早期数据库使用 TypeORM 自动生成的索引名，正式 DDL 使用 uk_invoice_no。
const legacyNumberIndex = new DefaultNamingStrategy().indexName('export_invoice', ['invoice_no']);
const r4 = (n: number) => +Number(n).toFixed(4);

type InvoiceActor = { id: number; role: UserRole };
type SettlementUse = { invoice_id: string | number; settlement_no: string };
type InvoiceQuery = Pick<EntityManager, 'query'>;

// 时间戳在存量库只精确到秒；明细 ID 和原始票面值一起校验，同秒内的修改也可识别。
function editVersion(inv: ExportInvoice, lines: ExportInvoiceItem[]): string {
  const snapshot = [inv.id, inv.invoice_no, dateColToStr(inv.invoice_date), inv.currency, inv.total_amount,
    inv.customer_id, inv.customer_name, inv.remark, inv.source_url,
    lines.map(line => [line.id, line.order_id, line.style_no, line.amount])];
  if (inv.etd) snapshot.push(dateColToStr(inv.etd));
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
  ) {}

  async orderOptions(keyword = '') {
    const term = '%' + String(keyword).trim().slice(0, 100) + '%';
    return this.dataSource.query(
      `SELECT id,order_no,style_no FROM order_main WHERE deleted=0${companySql()}
       AND (order_no LIKE ? OR style_no LIKE ? OR customer_po LIKE ?) ORDER BY id DESC LIMIT 50`,
      [term, term, term],
    );
  }

  async matchImportOrders(items: {order_no: string; style_no: string; amount: number | null}[]) {
    const norm = (value: string) => String(value || '').trim().toUpperCase();
    const terms = [...new Set(items.flatMap(row => [norm(row.order_no), norm(row.style_no)]).filter(Boolean))];
    const orders: {id: string; order_no: string; style_no: string; customer_po: string}[] = terms.length
      ? await this.dataSource.query(
          `SELECT id,order_no,style_no,customer_po FROM order_main WHERE deleted=0${companySql()}
           AND (order_no IN (?) OR customer_po IN (?) OR style_no IN (?))`,
          [terms, terms, terms],
        )
      : [];
    const matches = new Map<string, typeof orders>();
    for (const order of orders) {
      for (const value of new Set([order.order_no, order.customer_po, order.style_no].map(norm).filter(Boolean))) {
        const bucket = matches.get(value) || [];
        bucket.push(order);
        matches.set(value, bucket);
      }
    }
    return items.map(row => {
      const number = norm(row.order_no), style = norm(row.style_no);
      const candidates = (matches.get(number || style) || []).filter(order =>
        (!number || norm(order.order_no) === number || norm(order.customer_po) === number) &&
        (!style || norm(order.style_no) === style));
      const order = candidates.length === 1 ? candidates[0] : null;
      return {...row, order_id: order ? Number(order.id) : null, order_label: order?.order_no, style_no: row.style_no || order?.style_no || ''};
    });
  }

  async create(dto: CreateExportInvoiceDto, createdBy: number) {
    const dup = await this.repo.findOne({ where: { invoice_no: dto.invoice_no, deleted: 0 } });
    if (dup) throw new ConflictException(`发票号 ${dto.invoice_no} 已存在`);
    return this.dataSource.transaction(manager => this.saveInvoice(manager, dto, createdBy));
  }

  async update(id: number, dto: UpdateExportInvoiceDto, user: InvoiceActor) {
    return this.dataSource.transaction(async manager => {
      const { invoice, lines } = await this.lockMutable(manager, id, user, dto.edit_version);
      return this.saveInvoice(manager, dto, invoice.created_by, invoice, lines);
    });
  }

  private async saveInvoice(manager: EntityManager, dto: CreateExportInvoiceDto, createdBy: number,
    previous?: ExportInvoice, previousLines: ExportInvoiceItem[] = []) {
    if (!dto.items?.length) throw new BadRequestException('请至少填写一行款项(款号+金额)');
    if (dto.invoice_date && !isValidDateStr(dto.invoice_date)) {
      throw new BadRequestException(`发票日期 ${dto.invoice_date} 不是有效日期`);
    }
    if (dto.etd && !isValidDateStr(dto.etd)) {
      throw new BadRequestException(`ETD 船期 ${dto.etd} 不是有效日期`);
    }
    const ids = [...new Set(dto.items.map(item => Number(item.order_id)).filter(Boolean))];
    if (currentCompanyId() && ids.length) {
      const orders: { id: number }[] = await manager.query(`SELECT id FROM order_main WHERE id IN (?) AND deleted=0${companySql()} FOR SHARE`, [ids]);
      if (orders.length !== ids.length) {
        const available = new Set(orders.map(order => +order.id));
        // 归类前的旧关联仅可原样保留或移除（包含重复行），不可为失效订单增加金额或新挂一行。
        const key = (line: { order_id?: number; style_no?: string; amount: number }) =>
          JSON.stringify([Number(line.order_id), line.style_no || '', r4(+line.amount)]);
        const retained = previousLines.map(key);
        for (const line of dto.items.filter(item => item.order_id && !available.has(+item.order_id))) {
          const index = retained.indexOf(key(line));
          if (index < 0) throw new BadRequestException('发票只能关联当前公司已归类的订单');
          retained.splice(index, 1);
        }
      }
    }
    const oldIds = new Set(previousLines.map(line => Number(line.order_id)).filter(Boolean));
    const sameOrders = ids.length === oldIds.size && ids.every(orderId => oldIds.has(orderId));
    const { customerId, customerName } = await this.resolveCustomer(dto, manager, previous, sameOrders);
    const invoice = manager.create(ExportInvoice, {
      ...previous, ...companyWhere(), invoice_no: dto.invoice_no,
      source_url: dto.source_url === undefined ? previous?.source_url ?? null : dto.source_url || null,
      etd: dto.etd === undefined ? previous?.etd ?? null : dto.etd || null,
      invoice_date: dto.invoice_date || null, currency: dto.currency ?? previous?.currency ?? 'USD',
      total_amount: r4(dto.items.reduce((sum, item) => sum + r4(+item.amount), 0)),
      customer_name: customerName, customer_id: customerId, remark: dto.remark ?? null,
      created_by: createdBy, deleted: 0,
    } as ExportInvoice);
    let saved: ExportInvoice;
    try {
      saved = await manager.save(ExportInvoice, invoice);
    } catch (e) {
      if (isDupInvoiceNoError(e, legacyNumberIndex)) throw new ConflictException(`发票号 ${dto.invoice_no} 已存在`);
      throw e;
    }
    if (previous) await manager.delete(ExportInvoiceItem, { invoice_id: saved.id });
    await manager.save(ExportInvoiceItem, dto.items.map(it => manager.create(ExportInvoiceItem, {
      invoice_id: saved.id, order_id: it.order_id ?? null, style_no: it.style_no ?? null, amount: r4(+it.amount),
    } as ExportInvoiceItem)));
    await recomputeOrderSettled(manager, [...ids, ...previousLines.map(line => line.order_id)]);
    return saved;
  }

  /**
   * #76 E 发票的客户：选了就用（校验存在；抬头没填时用英文全称/名称补上）；没选就看款项行的订单——
   * 都属于同一家客户才带出，跨了几家就留空（按抬头文字归组），不替人猜。
   */
  private async resolveCustomer(dto: CreateExportInvoiceDto, db: InvoiceQuery, previous?: ExportInvoice, sameOrders = false): Promise<{ customerId: number | null; customerName: string | null }> {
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
    } else {
      const orderIds = [...new Set(dto.items.map((it) => Number(it.order_id)).filter((x) => x > 0))];
      if (orderIds.length) {
        const rows: any[] = (await db.query(
          `SELECT DISTINCT customer_id FROM order_main WHERE deleted = 0${companySql()} AND id IN (${orderIds.map(() => '?').join(',')})`, orderIds)) ?? [];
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

  async findAll(page = 1, size = 20, keyword?: string, orderId?: number, customerId?: number) {
    size = Math.min(Math.max(+size || 20, 1), 100); page = Math.max(+page || 1, 1);
    const base = { ...companyWhere(), deleted: 0 } as any;
    if (customerId !== undefined) base.customer_id = customerId; // #76 E：从「按客户应收」点进来看这家的发票
    // 订单→出口发票反查（关联单据 chip）：order_id 挂在款项行(export_invoice_item)上而非发票主表
    // （一票多款），故先取命中该订单的发票 id 再过滤；无命中直接空页，避免 In([]) 全表扫。
    if (orderId !== undefined) {
      const lines = await this.itemRepo.find({ where: { order_id: orderId }, select: ['invoice_id'] });
      const invIds = [...new Set(lines.map((l) => +l.invoice_id))];
      if (!invIds.length) return { items: [], total: 0, page, size };
      base.id = In(invIds);
    }
    const where = keyword
      ? [{ ...base, invoice_no: Like(`%${keyword}%`) }, { ...base, customer_name: Like(`%${keyword}%`) }]
      : base;
    const [items, total] = await this.repo.findAndCount({
      where, skip: (page - 1) * size, take: size, order: { id: 'DESC' },
    });
    // 附款项行与收汇合计
    if (items.length) {
      const ids = items.map((i) => +i.id);
      const [lines, receipts, uses] = await Promise.all([
        this.itemRepo.find({ where: { invoice_id: In(ids) }, order: { id: 'ASC' } }),
        this.receiptRepo.find({ where: { invoice_id: In(ids) } }),
        this.settlementUses(this.dataSource, ids),
      ]);
      for (const inv of items as any[]) {
        inv.items = lines.filter((l) => +l.invoice_id === +inv.id);
        const rs = receipts.filter((rc) => +rc.invoice_id === +inv.id);
        inv.receipt_total = r4(rs.reduce((s, rc) => s + +rc.amount, 0));
        inv.receipt_count = rs.length;
        inv.mutation_block_reason = blockReason(rs.length, uses.find(use => +use.invoice_id === +inv.id));
        inv.edit_version = editVersion(inv, inv.items);
      }
    }
    return { items, total, page, size };
  }

  async findOne(id: number) {
    const inv = await this.repo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!inv) throw new NotFoundException(`出口发票 #${id} 不存在`);
    const [items, receipts, uses, customers] = await Promise.all([
      this.itemRepo.find({ where: { invoice_id: id }, order: { id: 'ASC' } }),
      this.receiptRepo.find({ where: { invoice_id: id }, order: { receipt_date: 'ASC' } }),
      this.settlementUses(this.dataSource, [id]),
      inv.customer_id ? this.dataSource.query('SELECT name FROM customer WHERE id=?', [inv.customer_id]) : [],
    ]);
    const orderIds = [...new Set(items.map(item => Number(item.order_id)).filter(Boolean))];
    const orderRows: {id: number; order_no: string}[] = orderIds.length ? await this.dataSource.query(
      `SELECT id,order_no FROM order_main WHERE id IN (?) AND deleted=0${companySql()}`, [orderIds],
    ) : [];
    const orderNumbers = new Map(orderRows.map(row => [+row.id, row.order_no]));
    const receipt_total = r4(receipts.reduce((s, rc) => s + +rc.amount, 0));
    return { ...inv, customer_label: customers[0]?.name, items: items.map(line => ({ ...line, order_no: orderNumbers.get(+line.order_id) })), receipts,
      receipt_total, receipt_balance: r4(+inv.total_amount - receipt_total),
      mutation_block_reason: blockReason(receipts.length, uses[0]), edit_version: editVersion(inv, items) };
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
    if (user.role === UserRole.BUSINESS && Number(invoice.created_by) !== Number(user.id)) {
      throw new ForbiddenException('业务人员只能修改或删除本人登记的出口发票');
    }
    // 同步收汇在结算单行锁内生成快照；先等此前已开始的同步结束，再读取实际引用。
    await manager.query(
      `SELECT s.id FROM settlement s JOIN export_invoice_item i ON i.order_id=s.order_id
        WHERE i.invoice_id=? AND s.deleted=0${companySql('s')} FOR SHARE`, [id]);
    const receiptCount = await manager.count(InvoiceReceipt, { where: { invoice_id: id } });
    const uses = receiptCount ? [] : await this.settlementUses(manager, [id]);
    const reason = blockReason(receiptCount, uses[0]);
    if (reason) throw new BadRequestException(reason);
    const lines = await manager.find(ExportInvoiceItem, { where: { invoice_id: id }, order: { id: 'ASC' } });
    if (version !== undefined && version !== editVersion(invoice, lines)) {
      throw new ConflictException('该发票已被修改，请重新打开后核对');
    }
    return { invoice, lines };
  }

  // B049：发票收汇增删后，凡按该发票款项行「同步过发票收汇」的已确认结算单要打「待重算」软锁——
  // 与对账确认 / 付款侧同一口径（P2#22），否则财务删掉一笔重录后结算金额永远停在旧值、列表也不提示
  private async markSettlementsRecalc(manager: EntityManager, invoiceId: number): Promise<void> {
    await manager.query(
      `UPDATE settlement s
         JOIN export_invoice_item i ON i.order_id = s.order_id
          SET s.needs_recalc = 1
        WHERE i.invoice_id = ? AND s.status = 'CONFIRMED' AND s.deleted = 0${companySql('s')}`,
      [invoiceId],
    );
  }

  // 逐笔收汇登记（多笔多汇率，Q12/Q13）
  async addReceipt(id: number, dto: AddReceiptDto) {
    if (!(+dto.amount > 0)) throw new BadRequestException('收汇金额须大于 0');
    if (!dto.receipt_date) throw new BadRequestException('请选择收汇日期'); // '' 写 DATE NOT NULL 列必 500，前置拦截（举一反三 B9）
    if (!isValidDateStr(dto.receipt_date)) throw new BadRequestException(`收汇日期 ${dto.receipt_date} 不是有效日期`); // B127
    return this.dataSource.transaction(async (manager) => {
      // B048：锁发票行、事务内累计——同一水单登记两次 / 并发双击都拦在「累计收汇 ≤ 发票金额」闸门，
      // 与付款侧超付闸门同口径；此前收汇 2 倍照收，结算同步后金额与毛利跟着虚高
      const inv = await this.lockInvoice(manager, id);
      const existed = await manager.find(InvoiceReceipt, { where: { invoice_id: id } });
      const received = r4(existed.reduce((s, rc) => s + +rc.amount, 0));
      const amount = r4(+dto.amount);
      if (received + amount > +inv.total_amount + 0.01) {
        throw new BadRequestException(
          `累计收汇 ${(received + amount).toFixed(2)} 超过发票金额 ${(+inv.total_amount).toFixed(2)}（已收 ${received.toFixed(2)}，本次 ${amount.toFixed(2)}）`,
        );
      }
      const saved = await manager.save(InvoiceReceipt, manager.create(InvoiceReceipt, {
        invoice_id: id,
        amount,
        exchange_rate: dto.exchange_rate || null, // '' 须归 NULL（举一反三 B9）
        receipt_date: dto.receipt_date,
        slip_url: dto.slip_url ?? null,
        remark: dto.remark ?? null,
      } as any));
      await recomputeOrderSettled(manager, await ordersOfInvoice(manager, id)); // #76 F：收齐了可能就结清了
      await this.markSettlementsRecalc(manager, id);
      return saved;
    });
  }

  async removeReceipt(id: number, receiptId: number) {
    await this.dataSource.transaction(async (manager) => {
      await this.lockInvoice(manager, id);
      const row = await manager.findOne(InvoiceReceipt, { where: { id: receiptId, invoice_id: id } });
      if (!row) throw new NotFoundException(`收汇记录 #${receiptId} 不存在`);
      await manager.delete(InvoiceReceipt, { id: receiptId });
      await recomputeOrderSettled(manager, await ordersOfInvoice(manager, id)); // #76 F：删了收汇就不再结清
      await this.markSettlementsRecalc(manager, id); // B049：删收汇同样要给已确认结算单打「待重算」
    });
  }

  async remove(id: number, user: InvoiceActor, version?: string) {
    await this.dataSource.transaction(async manager => {
      const { invoice, lines } = await this.lockMutable(manager, id, user, version);
      invoice.deleted = 1;
      invoice.invoice_no = releasedInvoiceNo(invoice.invoice_no, +invoice.id, 50);
      await manager.save(ExportInvoice, invoice);
      await recomputeOrderSettled(manager, lines.map(line => line.order_id));
    });
  }

  /**
   * #76 E 按客户应收：每家（同币种）已开票、已收汇、未收汇，没收齐的发票几张、最早一张的开票日期。
   * 有客户的按客户归组；没客户的按抬头文字归组（都没有的归「未填客户」）。币种不同分开，不相加。
   */
  async receivables() {
    const rows: any[] = (await this.dataSource.query(
      `SELECT e.id, e.invoice_date, e.currency, e.total_amount, e.customer_id, e.customer_name, c.name AS cust_name,
              COALESCE((SELECT SUM(r.amount) FROM invoice_receipt r WHERE r.invoice_id = e.id), 0) AS received
         FROM export_invoice e
         LEFT JOIN customer c ON c.id = e.customer_id
        WHERE e.deleted = 0${companySql('e')}`)) ?? [];
    const by = new Map<string, any>();
    for (const r of rows) {
      const cid = r.customer_id != null ? Number(r.customer_id) : null;
      const label = cid != null ? String(r.cust_name ?? r.customer_name ?? `客户#${cid}`) : (String(r.customer_name ?? '').trim() || '未填客户');
      const currency = String(r.currency ?? 'USD');
      const key = `${cid != null ? `id:${cid}` : `name:${label}`}\u0001${currency}`;
      let g = by.get(key);
      if (!g) {
        g = { customer_id: cid, customer: label, currency, invoice_count: 0, invoiced: 0, received: 0, outstanding: 0, open_count: 0, oldest_open_date: null as string | null };
        by.set(key, g);
      }
      const total = r4(+r.total_amount);
      const got = r4(+r.received);
      g.invoice_count++;
      g.invoiced = r4(g.invoiced + total);
      g.received = r4(g.received + got);
      if (got < total - 0.01) {
        g.open_count++;
        const d = dateColToStr(r.invoice_date); // mysql2 把 DATE 列给成 Date 对象，不能直接 String().slice
        if (d && (!g.oldest_open_date || d < g.oldest_open_date)) g.oldest_open_date = d;
      }
    }
    return [...by.values()]
      .map((g) => ({ ...g, outstanding: r4(g.invoiced - g.received) }))
      .sort((a, b) => b.outstanding - a.outstanding || a.customer.localeCompare(b.customer));
  }

  // 某订单在各发票中的收汇份额(Q3:按该款发票金额占比分摊逐笔收汇)——供结算拉取
  // B125 同类：此前逐款项行 findOne 发票 + find 收汇（N+1），改为一次 In() 取齐
  async allocatedReceiptsForOrder(orderId: number): Promise<Array<{
    invoice_no: string; amount: number; exchange_rate: number | null; receipt_date: string; slip_url: string | null;
  }>> {
    const lines = await this.itemRepo.find({ where: { order_id: orderId } });
    if (!lines.length) return [];
    const invIds = [...new Set(lines.map((l) => +l.invoice_id))];
    const [invoices, receipts] = await Promise.all([
      this.repo.find({ where: { ...companyWhere(), id: In(invIds), deleted: 0 } }),
      this.receiptRepo.find({ where: { invoice_id: In(invIds) }, order: { receipt_date: 'ASC' } }),
    ]);
    const invById = new Map(invoices.map((i) => [+i.id, i]));
    const out: Array<{ invoice_no: string; amount: number; exchange_rate: number | null; receipt_date: string; slip_url: string | null }> = [];
    for (const line of lines) {
      const inv = invById.get(+line.invoice_id);
      if (!inv || !(+inv.total_amount > 0)) continue;
      const share = +line.amount / +inv.total_amount;
      for (const rc of receipts.filter((r) => +r.invoice_id === +inv.id)) {
        out.push({
          invoice_no: inv.invoice_no,
          amount: r4(+rc.amount * share),
          exchange_rate: rc.exchange_rate != null ? +rc.exchange_rate : null,
          receipt_date: rc.receipt_date,
          slip_url: rc.slip_url ?? null,
        });
      }
    }
    return out;
  }
}
