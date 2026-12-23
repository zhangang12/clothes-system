import { orderLines, poTotals } from './order-po-lines';
import { orderPricing, approvalAmounts, hasPoPrices, poPricingChanged } from './order-po-pricing';
import { alignOrderRefs } from './order-po-refs';
import { checkPoMeta, impact, poMeta, revisionKey, revisionToken } from './order-revision';
import {
  ContractedMaterialDiff,
  diffContractedMaterial,
  formatMaterialAuditSummary,
  mergeContractedInput,
  preserveUntouchedHistoricalPurchase,
} from './order-material-sync';
import { calcPurchase, resolveFinalPurchase, recalcFinalPurchase } from './purchase';
import { addOrderPoDetails, matrixPoSearch, OrderListActor } from './order-list-po';
export { calcPurchase } from './purchase';
import { sampleCompanyWhere, companyWhere, currentCompanyId, companySql, sharedCompanyWhere } from '../../common/company-scope';
import {
  Injectable, NotFoundException, BadRequestException, ForbiddenException, ConflictException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, FindOptionsWhere, Like, DataSource, EntityManager, Not, In } from 'typeorm';
import { OrderMain } from './order-main.entity';
import { OrderSizeMatrix } from './order-size-matrix.entity';
import { OrderMaterial } from './order-material.entity';
import { OrderShipment } from './order-shipment.entity';
import { Quotation } from '../quote/quotation.entity';
import { QuotationItem } from '../quote/quotation-item.entity';
import { SampleMaterial } from '../sample/sample-material.entity';
import { NumberingService, NUM_PREFIX } from '../../common/services/numbering.service';
import { CustomerService } from '../customer/customer.service';
import { SysConfigService } from '../../common/config/sys-config.service';
import { isAdminRole, UserRole, OrderStatus, QuoteStatus, ApprovalStatus, APPROVAL_THRESHOLD_KEYS, findSplitDupConflicts, perColorRowErrors, matrixColorsOf, colorPiecesOf } from '@i9/types';
import { CreateOrderDto, CreateOrderMaterialDto, AddShipmentDto } from './dto/create-order.dto';
import { UpdateOrderDto } from './dto/update-order.dto';
import { QueryOrderDto } from './dto/query-order.dto';
import { todayLocal } from '../../common/utils/local-date';
import { ChangeLogService } from '../../common/changelog/change-log.service';

const STATUS_TRANSITIONS: Record<OrderStatus, OrderStatus> = {
  [OrderStatus.DRAFT]: OrderStatus.CONFIRMED,
  [OrderStatus.CONFIRMED]: OrderStatus.CONTRACTED,
  [OrderStatus.CONTRACTED]: OrderStatus.PRODUCING,
  [OrderStatus.PRODUCING]: OrderStatus.DONE,
  [OrderStatus.DONE]: OrderStatus.DONE,
};

@Injectable()
export class OrderService {
  constructor(
    @InjectRepository(OrderMain) private readonly orderRepo: Repository<OrderMain>,
    @InjectRepository(OrderSizeMatrix) private readonly matrixRepo: Repository<OrderSizeMatrix>,
    @InjectRepository(OrderMaterial) private readonly materialRepo: Repository<OrderMaterial>,
    @InjectRepository(OrderShipment) private readonly shipmentRepo: Repository<OrderShipment>,
    @InjectRepository(Quotation) private readonly quoteRepo: Repository<Quotation>,
    @InjectRepository(QuotationItem) private readonly quoteItemRepo: Repository<QuotationItem>,
    @InjectRepository(SampleMaterial) private readonly sampleMaterialRepo: Repository<SampleMaterial>,
    private readonly numbering: NumberingService,
    private readonly config: SysConfigService,
    private readonly dataSource: DataSource,
    private readonly customerService: CustomerService,
    private readonly changeLog: ChangeLogService,
  ) {}

  private buildMaterials(
    orderId: number, qtyTotal: number, materials: CreateOrderMaterialDto[], matrixRows: any[],
    prevById?: Map<string, OrderMaterial>,
  ): OrderMaterial[] {
    // 【#120 防线·保存闸】同名材料多行且标了拆分：生成合同时每行都把矩阵拆一遍，行数×组数翻倍
    // （订单 73 因此多签 20.2 万）。前端保存前有同样的提示，但复制订单、API 直写不经过前端——
    // 这里是 create/update/importFromQuote 三条路的共同漏斗，拦一处即全覆盖。
    // 规则与前端、生成合同共用 @i9/types.findSplitDupConflicts（按部位分摊的正当用法会放行）。
    const dup = findSplitDupConflicts(materials.map((m) => ({
      name: m.item_name ?? '', part: m.part ?? '', color: m.color ?? '', mode: m.split_mode ?? 'NONE',
    })));
    if (dup.length) {
      const g = dup[0];
      throw new BadRequestException(
        `材料「${g.name}」第 ${g.rowNos.join('、')} 行重复且标了拆分：${g.reason}。请删掉多余行或改为「不拆」`,
      );
    }
    // 按色单行：颜色必须是矩阵里的颜色，否则该色件数为 0，采购量算成 0 还不报错
    const pcErr = perColorRowErrors(materials.map((m) => ({ color: m.color ?? '', mode: m.split_mode ?? 'NONE' })), matrixColorsOf(matrixRows));
    if (pcErr.length) {
      throw new BadRequestException(`材料明细第 ${pcErr[0].rowNo} 行：${pcErr[0].reason}`);
    }
    return materials.map((m, idx) => {
      const lossRate = m.loss_rate ?? 3;
      const roundOverride = m.round_up == null ? undefined : m.round_up === 1;
      // 按色单行的算量基数是该色件数，不是大货总数（#122：一行只代表一个颜色）
      const pieces = m.split_mode === 'PER_COLOR' ? colorPiecesOf(matrixRows, m.color ?? '') : qtyTotal;
      const { perUnit, total } = calcPurchase(pieces, m.net_usage ?? 0, lossRate, m.unit, roundOverride);
      const final = resolveFinalPurchase(m, m.id ? prevById?.get(String(m.id)) : undefined, total);
      const budget = m.unit_price ? +(final.final_purchase * m.unit_price).toFixed(4) : null;
      return this.materialRepo.create({
        // 带 id 即原地更新（保住行 ID，合同侧 contract_material.order_material_id 才不会悬空）。
        // 【必须 String()】bigint 从库里读出来是字符串，TypeORM save 按严格相等判「行是否已存在」：
        // 给它数字 1669 会认不出库里的 "1669"，当新行 INSERT → Duplicate entry for key PRIMARY（2026-09-21 生产 500）
        ...(m.id ? { id: String(m.id) as any } : {}),
        order_id: orderId, quote_item_id: m.quote_item_id, item_name: m.item_name,
        part: m.part, width: m.width, color: m.color, composition: m.composition, supplier: m.supplier,
        puller: m.puller ?? null, zipper_teeth: m.zipper_teeth ?? null, code_band: m.code_band ?? null,
        split_mode: m.split_mode ?? 'NONE', unit: m.unit, net_usage: m.net_usage, loss_rate: lossRate,
        size_specs: m.size_specs ?? null, // 各码尺寸（仅 BY_SIZE，拉链/织带按码不同尺寸）
        loss_usage: perUnit, qty: pieces, total_purchase: total, ...final,
        round_up: m.round_up ?? null, unit_price: m.unit_price, budget, sort_order: m.sort_order ?? idx,
      });
    });
  }

  private async lockQuoteSource(manager:EntityManager, id:number, scope:ReturnType<typeof sharedCompanyWhere> | ReturnType<typeof companyWhere>) {
    const quote = await manager.findOne(Quotation,{where:{...scope,id,deleted:0},lock:{mode:'pessimistic_write'}});
    if (!quote || quote.status===QuoteStatus.VOID) throw new BadRequestException('来源报价不可用或已作废');
  }

  // 同公司同款在原订单追加 PO。用公司行串行化同款的并发建单，历史重复单仍可在原单编辑。
  private async checkStyle(manager:EntityManager, style?:string, except=0) {
    const company=currentCompanyId(),key=style?.trim();
    if(!company||!key)return;
    await manager.query('SELECT id FROM company_profile WHERE id=? AND deleted=0 FOR UPDATE',[company]);
    const [found]=await manager.query('SELECT order_no FROM order_main WHERE company_id=? AND deleted=0 AND id<>? AND UPPER(TRIM(style_no))=UPPER(?) LIMIT 1 FOR UPDATE',[company,except,key]);
    if(found)throw new BadRequestException('同款已登记在 '+found.order_no+'，请在原订单追加 PO。');
  }

  async create(dto: CreateOrderDto, createdBy: number): Promise<OrderMain> {
    if (currentCompanyId() && dto.quote_id && !await this.quoteRepo.countBy({ id: dto.quote_id, deleted: 0, ...companyWhere() })) {
      throw new BadRequestException('请选择当前公司的报价单');
    }
    checkPoMeta(dto.matrix_data);
    dto = { ...dto };
    dto.matrix_data = alignOrderRefs(null, dto, null, dto.matrix_data);
    const pricing = orderPricing(dto, dto.matrix_data);
    const order_no = await this.numbering.next(NUM_PREFIX.ORDER);
    const today = todayLocal(); // B061：toISOString 是 UTC 日期，北京时间 0–8 点建单会写成昨天（单号却是今天）
    // 中间商默认佣金率带出(P3#36/ORD B8):未显式给佣金时取客户档案默认值
    let commissionRate = dto.commission_rate;
    if (commissionRate == null && dto.customer_id) {
      const [row] = await this.dataSource.query(
        'SELECT commission_rate FROM customer WHERE id = ? AND deleted = 0', [dto.customer_id]);
      if (row?.commission_rate != null) commissionRate = +row.commission_rate;
    }

    return this.dataSource.transaction(async (manager) => {
      await this.checkStyle(manager,dto.style_no);
      if(dto.quote_id) await this.lockQuoteSource(manager,dto.quote_id,companyWhere());
      const order = await manager.save(OrderMain, manager.create(OrderMain, {
        ...companyWhere(),
        order_no, customer_id: dto.customer_id, customer_po: dto.customer_po, bds_order_no: dto.bds_order_no?.trim() || null, quote_id: dto.quote_id,
        style_name: dto.style_name, style_no: dto.style_no, buyer_id: dto.buyer_id,
        delivery_date: dto.delivery_date as any, qty_total: dto.qty_total, ...pricing,
        commission_rate: commissionRate ?? 0, factory_id: dto.factory_id, salesperson: dto.salesperson,
        make_date: today, split_mode: dto.split_mode ?? 'NONE', remark: dto.remark,
        att_artwork: dto.att_artwork, att_sizechart: dto.att_sizechart, att_board: dto.att_board,
        att_packing: dto.att_packing, att_filling: dto.att_filling, att_po: dto.att_po,
        created_by: createdBy, status: OrderStatus.DRAFT,
      }));

      if (dto.matrix_data) {
        await manager.save(OrderSizeMatrix, manager.create(OrderSizeMatrix, { order_id: order.id, matrix_data: dto.matrix_data }));
      }
      if (dto.materials?.length) {
        await manager.save(OrderMaterial, this.buildMaterials(order.id, dto.qty_total, dto.materials, (dto.matrix_data as any)?.rows ?? []));
      }
      return order;
    });
  }

  // 机密客户名称快照遮蔽(P1#18/A2):未授权用户在订单列表/详情看到 🔒(客户属机密单据的延伸)
  private async maskConfidentialNames<T extends { customer_id?: number; buyer_id?: number; middleman_name?: string; buyer_name?: string }>(
    rows: T[], user?: { id: number; role?: string },
  ): Promise<void> {
    if (!user) return;
    const ids = await this.customerService.visibleCustomerIds(user);
    if (ids === null) return; // 管理员全量可见
    const visible = new Set(ids);
    for (const r of rows) {
      if (r.customer_id && !visible.has(+r.customer_id)) r.middleman_name = '🔒 机密' as any;
      if (r.buyer_id && !visible.has(+r.buyer_id)) r.buyer_name = '🔒 机密' as any;
    }
  }

  async findAll(query: QueryOrderDto, user?: OrderListActor) {
    const { page = 1, size = 20, keyword, status, customer_id, quote_id } = query;
    const base: FindOptionsWhere<OrderMain> = {
      ...companyWhere(),
      deleted: 0,
      ...(status !== undefined && { status }),
      ...(customer_id !== undefined && { customer_id }),
      ...(quote_id !== undefined && { quote_id }), // 报价→订单反查（关联单据 chip）
    };
    const searchable = ['order_no', 'customer_po', 'bds_order_no', 'style_no', 'style_name', 'middleman_name', 'buyer_name'];
    const where: FindOptionsWhere<OrderMain> | FindOptionsWhere<OrderMain>[] = keyword
      ? [...searchable.map((f) => ({ ...base, [f]: Like(`%${keyword}%`) })), { ...base, id: matrixPoSearch(keyword) }]
      : base;

    const [items, total] = await this.orderRepo.findAndCount({
      where, skip: (page - 1) * size, take: size, order: { id: 'DESC' },
    });
    // 本人草稿在列表即可看到直接合同或跨单用料引用；删除时在事务内重新检查。
    const deletableDrafts = items.filter(order => order.status === OrderStatus.DRAFT && user
      && (isAdminRole(user.role) || (user.role === UserRole.BUSINESS && Number(order.created_by) === Number(user.id))));
    if (deletableDrafts.length) {
      const ids = deletableDrafts.map(o => o.id);
      const refs: Array<{ order_id: number; contract_no: string }> = await this.dataSource.query(
        `SELECT order_id, contract_no FROM contract WHERE deleted = 0${companySql()} AND order_id IN (?)
         UNION SELECT om.order_id, c.contract_no FROM order_material om
           JOIN contract_material cm ON cm.order_material_id = om.id JOIN contract c ON c.id = cm.contract_id
          WHERE c.deleted = 0${companySql('c')} AND om.order_id IN (?)
         UNION SELECT i.order_id, e.invoice_no FROM export_invoice_item i JOIN export_invoice e ON e.id=i.invoice_id
          WHERE e.deleted=0${companySql('e')} AND i.order_id IN (?)
         UNION SELECT order_id, settlement_no FROM settlement WHERE deleted=0${companySql()} AND order_id IN (?)
         UNION SELECT o.id, '跨公司关联单据' FROM order_main o WHERE o.deleted=0${companySql('o')} AND o.id IN (?)
           AND (EXISTS(SELECT 1 FROM export_invoice_item i JOIN export_invoice e ON e.id=i.invoice_id
                        WHERE i.order_id=o.id AND e.deleted=0 AND e.company_id<>o.company_id)
             OR EXISTS(SELECT 1 FROM settlement s WHERE s.order_id=o.id AND s.deleted=0 AND s.company_id<>o.company_id))`,
        [ids, ids, ids, ids, ids]);
      const blocked = new Map<number, string[]>();
      for (const ref of refs) {
        const id = Number(ref.order_id);
        const numbers = blocked.get(id) ?? [];
        numbers.push(ref.contract_no);
        blocked.set(id, numbers);
      }
      for (const order of deletableDrafts) Object.assign(order, { delete_blocked_by: blocked.get(Number(order.id)) ?? [] });
    }
    await this.maskConfidentialNames(items, user);
    return { items: await addOrderPoDetails(this.dataSource, items, user), total, page, size };
  }

  // 报价被哪些订单引用(P2#20/#23):报价详情显示关联订单号/状态,草稿引用=「占用中」软标记
  async listByQuote(quoteId: number): Promise<Array<{ id: number; order_no: string; status: string }>> {
    const orders = await this.orderRepo.find({
      where: { ...companyWhere(), quote_id: quoteId, deleted: 0 },
      select: ['id', 'order_no', 'status'],
      order: { id: 'DESC' },
    });
    return orders.map((o) => ({ id: o.id, order_no: o.order_no, status: o.status }));
  }

  async findOne(id: number, user?: { id: number; role?: string }) {
    const order = await this.orderRepo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!order) throw new NotFoundException(`订单 #${id} 不存在`);
    await this.maskConfidentialNames([order], user);
    const [matrix, materials, shipments] = await Promise.all([
      this.matrixRepo.findOne({ where: { order_id: id } }),
      this.materialRepo.find({ where: { order_id: id }, order: { sort_order: 'ASC' } }),
      this.shipmentRepo.find({ where: { order_id: id }, order: { shipment_date: 'ASC' } }),
    ]);
    // 变更标记(P2#20):①源报价已变更 ②样衣未实测成单→单耗为预估黄条
    let source_quote_changed = false;
    let usage_estimated = false;
    let quote_no: string | null = null; // 上游单据号（关联单据 chip 显示单据号而非裸 ID）；报价已删→null
    if (order.quote_id) {
      const quote = await this.quoteRepo.findOne({ where: { ...sharedCompanyWhere(), id: order.quote_id, deleted: 0 } }); // B122：已删报价不再被带出
      quote_no = quote?.quote_no ?? null;
      if (quote?.content_updated_at) {
        const baseline = order.quote_synced_at ?? order.created_at;
        source_quote_changed = baseline != null && new Date(quote.content_updated_at) > new Date(baseline);
      }
      if (quote?.sample_id && (!currentCompanyId() || await this.dataSource.getRepository('sample_garment').countBy({ id: quote.sample_id, deleted: 0, ...sampleCompanyWhere() }))) {
        const mats = await this.sampleMaterialRepo.find({ where: { sample_id: quote.sample_id } });
        usage_estimated = mats.length > 0 && mats.some((m) => m.actual_usage == null);
      }
    }
    // 行级「已生成合同」标记（用户反馈 2026-08-03）：订单编辑页据此给材料行上底色 + 「已订」标签，
    // 未标记 = 这条料还没下单。走 contract_material.order_material_id 精确到行，不靠品名猜。
    // 【不管合同挂在哪张订单名下】（2026-11-03）：合同页「选订单款号带入」能把几张订单的料合进一张合同，
    // 合同只挂第一张订单。原来只认挂在本订单名下的合同，其余订单这行显示「未订」，再点生成就重复下单
    // （生产 157 行、54 张订单）。与 B007 删行、#172 锁行、ContractService.contractedOrderMaterialIds 同一口径：
    // 任一未删合同引用了这行就算已订。合同挂在别的订单时带上那张订单号，页面提示「合在哪张订单的合同里」
    const linked: Array<{
      shipped: string | number | null; omid: string | number; contract_id: string | number; contract_no: string;
      order_id: string | number | null; order_no: string | null;
    }> = materials.length
      ? await this.dataSource.query(
        `SELECT cm.order_material_id AS omid, c.id AS contract_id, c.contract_no AS contract_no,
                c.order_id AS order_id, o.order_no AS order_no,
                SUM((SELECT SUM(CASE
                     WHEN si.material_id = cm.id THEN si.qty
                     WHEN si.id IS NULL AND NOT EXISTS
                       (SELECT 1 FROM contract_material alt WHERE alt.contract_id = cm.contract_id AND alt.id <> cm.id)
                       THEN b.qty END)
                  FROM contract_shipment b
                  LEFT JOIN contract_shipment_item si ON si.shipment_id=b.id
                 WHERE b.contract_id=cm.contract_id AND b.approval_status <> 'REJECTED')) AS shipped
           FROM contract_material cm
           JOIN contract c ON c.id = cm.contract_id
           LEFT JOIN order_main o ON o.id = c.order_id${companySql('o')}
          WHERE cm.order_material_id IN (?) AND c.deleted = 0${companySql('c')}
          GROUP BY cm.order_material_id, c.id, c.contract_no, c.order_id, o.order_no`,
        [materials.map((m) => m.id)],
      )
      : [];
    const byMaterial = new Map<string, Array<{ id: number; contract_no: string; order_id: number | null; order_no: string | null }>>();
    // 数量保留四位，按材料行合并各批次及合同。旧多材料批次无行明细时不拆猜。
    const shipped = new Map<string, number>();
    for (const r of linked) {
      const key = String(r.omid);
      if (r.shipped != null) shipped.set(key, (shipped.get(key) ?? 0) + Math.round(Number(r.shipped) * 10000));
      if (!byMaterial.has(key)) byMaterial.set(key, []);
      byMaterial.get(key)!.push({
        id: +r.contract_id, contract_no: r.contract_no,
        order_id: r.order_id == null ? null : +r.order_id, order_no: r.order_no ?? null,
      });
    }
    const materialsWithFlag = materials.map((m) => {
      const contracts = byMaterial.get(String(m.id)) ?? [];
      const units = shipped.get(String(m.id));
      return { ...m, shipped_qty: units == null ? null : units / 10000, contracted: contracts.length > 0, contracts };
    });

    const po_details = orderLines(order, matrix?.matrix_data).map(line => ({ ...line, invoice_qty: null }));
    return {
      ...order, revision_key:revisionKey(order,matrix?.matrix_data), matrix, materials: materialsWithFlag, shipments,
      po_details, po_totals: poTotals(po_details, order),
      source_quote_changed, usage_estimated, quote_no,
    };
  }

  async update(id: number, dto: UpdateOrderDto): Promise<OrderMain> {
    const order = await this.orderRepo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!order) throw new NotFoundException(`订单 #${id} 不存在`);
    if (order.status !== OrderStatus.DRAFT) {
      throw new BadRequestException('只有草稿状态的订单可以编辑');
    }
    checkPoMeta(dto.matrix_data);
    const before = { ...order };
    const changedStyle = dto.style_no!=null && dto.style_no.trim().toUpperCase() !== order.style_no?.trim().toUpperCase();
    const map: Array<[keyof CreateOrderDto, keyof OrderMain]> = [
      ['customer_po', 'customer_po'], ['bds_order_no', 'bds_order_no'], ['style_name', 'style_name'], ['style_no', 'style_no'],
      ['buyer_id', 'buyer_id'], ['qty_total', 'qty_total'], ['currency', 'currency'], ['unit_price', 'unit_price'],
      ['commission_rate', 'commission_rate'], ['factory_id', 'factory_id'], ['salesperson', 'salesperson'],
      ['split_mode', 'split_mode'], ['remark', 'remark'],
      ['att_artwork', 'att_artwork'], ['att_sizechart', 'att_sizechart'], ['att_board', 'att_board'],
      ['att_packing', 'att_packing'], ['att_filling', 'att_filling'], ['att_po', 'att_po'],
    ];
    for (const [k, col] of map) if (dto[k] !== undefined) (order as any)[col] = dto[k];
    if (dto.delivery_date !== undefined) order.delivery_date = dto.delivery_date as any;
    // B052：buyer_name 是快照列，改了 buyer_id 必须同步刷新（与 quote.update 同口径）——
    // 否则列表/详情仍显示旧买家，而机密遮蔽按 buyer_id 判、展示却用 buyer_name，两边对不上
    if (dto.buyer_id !== undefined) {
      if (dto.buyer_id) {
        const [b] = await this.dataSource.query('SELECT name FROM customer WHERE id = ? AND deleted = 0', [dto.buyer_id]);
        if (!b) throw new BadRequestException(`最终买家客户 #${dto.buyer_id} 不存在`);
        order.buyer_name = b.name;
      } else {
        order.buyer_id = null;
        order.buyer_name = null;
      }
    }
    // 编辑会重算金额:清除已有审批状态,避免「审批通过后改高金额再下单」绕过阈值校验
    // B128：审批人/时间一起清，否则显示「未审批」却仍挂着审批人和时间（与 revertToDraft 同口径）
    order.approval_status = ApprovalStatus.NONE;
    order.approved_by = null;
    order.approved_at = null;
    order.content_updated_at = new Date(); // 内容级修改——合同侧「源订单已变更」标记依据(P2#20)

    return this.dataSource.transaction(async (manager) => {
      if(changedStyle)await this.checkStyle(manager,dto.style_no,id);
      const live = await this.lockLiveDraft(manager, id);
      const editRefs = dto.matrix_data !== undefined || ['style_no','customer_po','bds_order_no','currency','unit_price'].some(k => order[k] !== before[k]);
      if (live.updated_at && before.updated_at && +live.updated_at !== +before.updated_at)
        throw new BadRequestException('订单已被修改，请刷新后再保存');
      const mx = await manager.findOne(OrderSizeMatrix, { where: { order_id: id }, lock: { mode: 'pessimistic_write' } });
      const matrix = editRefs ? alignOrderRefs(before, order, mx?.matrix_data, dto.matrix_data) : mx?.matrix_data;
      // 即使只改备注也须按保存的 PO 计算，不能套用表头价格覆盖多币种订单。
      Object.assign(order, orderPricing(order, matrix, { order: before, matrix: mx?.matrix_data, input: dto.matrix_data }));
      if (editRefs && matrix) {
        const record = mx ?? manager.create(OrderSizeMatrix, { order_id: id });
        record.matrix_data = matrix;
        await manager.save(OrderSizeMatrix, record);
      }
      await manager.save(OrderMain, order);
      if (dto.materials !== undefined) {
        // 只删「本次提交里已不存在的行」，其余带 id 原地更新——必须保住 order_material.id：
        // 此前是整表 delete+重插，每存一次订单行 ID 全变，合同侧 contract_material.order_material_id
        // 立刻悬空、订单里的「已订」标记全丢（草稿单生成合同后仍可编辑，这条路径是真实存在的）。
        const existing = await manager.find(OrderMaterial, { where: { order_id: id } });
        if (dto.expect_empty_materials && existing.length) throw new BadRequestException('本单已有其他人补入的材料，请刷新后核对，原材料已保留。');
        await this.saveMaterialRows(manager, id, order.qty_total, existing, dto.materials, matrix?.rows ?? []);
      }
      return order;
    });
  }

  /**
   * 非草稿（未结清）订单保存材料明细（方案 B：已订材料行放开编辑 + 合同影响预览与勾选同步）。
   *  - 允许状态：已下单 / 已生成合同 / 生产中 / 已完成（均须未结清、无待审订单变更）。
   *  - 已订行禁止删除（droppedLocked → 400，保护合同溯源与结算成本链路）。
   *  - 若未改动任何已订行：走快路径直接保存未订行与排序变更，返回 { saved }。
   *  - 若改动了已订行：
   *    - 未传 token（或 preview=true）时只预览不写库，返回 { needs_confirm: true, changed_materials, effects, token }；
   *    - 传入 token 校验通过后，同事务保存全部材料行（保留原 ID）、按勾选 sync 同步未签安全合同的数量/单价/总额、
   *      刷新 content_updated_at、标记已确认结算单待重算，并写入 change_log 与 contract_portal_log。
   */
  async updateOpenMaterials(
    id: number,
    materials: CreateOrderMaterialDto[],
    expectEmpty = false,
    options?: { preview?: boolean; token?: string; sync?: number[]; user?: { id: number; username?: string } },
  ): Promise<any> {
    return this.dataSource.transaction(async (manager) => {
      // 锁订单行：与「生成合同」并发时，别一边按旧行生成合同、一边把这些行改掉或删掉
      const order = await manager.findOne(OrderMain, { where: { ...companyWhere(), id, deleted: 0 }, lock: { mode: 'pessimistic_write' } });
      if (!order) throw new NotFoundException(`订单 #${id} 不存在`);
      if (![OrderStatus.CONFIRMED, OrderStatus.CONTRACTED, OrderStatus.PRODUCING, OrderStatus.DONE].includes(order.status)) {
        throw new BadRequestException('只有已下单、已生成合同、生产中或已完成的订单在这里改材料；草稿订单请直接编辑保存');
      }
      if (order.settled_at) throw new BadRequestException('已结清订单不可修改用料');
      if (order.approval_status === ApprovalStatus.PENDING) throw new BadRequestException('请先处理订单变更审批');
      const existing = await manager.find(OrderMaterial, {
        where: { order_id: id },
        order: { id: 'ASC' },
        lock: { mode: 'pessimistic_write' },
      });
      if (expectEmpty && existing.length) throw new BadRequestException('本单已有其他人补入的材料，请刷新后核对，原材料已保留。');
      const mxRows: any[] = ((await manager.findOne(OrderSizeMatrix, { where: { order_id: id } }))?.matrix_data as any)?.rows ?? [];

      const lockedNos = await this.materialContractNos(manager, existing);
      const byId = new Map(existing.map((r) => [String(r.id), r]));
      const incoming = materials.map((m) => (m.id && byId.has(String(m.id)) ? m : { ...m, id: undefined }));
      const sentIds = new Set(incoming.filter((m) => m.id).map((m) => String(m.id)));
      const droppedLocked = existing.filter((r) => lockedNos.has(String(r.id)) && !sentIds.has(String(r.id)));
      if (droppedLocked.length) {
        const nos = [...new Set(droppedLocked.flatMap((r) => lockedNos.get(String(r.id)) ?? []))];
        throw new BadRequestException(
          `材料「${droppedLocked.map((r) => r.item_name).join('、')}」已生成合同（${nos.join('、')}），不能从订单里删除；如需调整请先处理相关合同`,
        );
      }

      const effective: CreateOrderMaterialDto[] = incoming.map((m, idx) => {
        const r = m.id ? byId.get(String(m.id)) : undefined;
        if (!r || !lockedNos.has(String(r.id))) return m;
        return { ...mergeContractedInput(r, m), sort_order: m.sort_order ?? idx };
      });
      const built = this.buildMaterials(id, order.qty_total, effective, mxRows, byId);
      if (built.some((x) => [x.budget, x.total_purchase, x.final_purchase].some((n) => n != null && Number(n) >= 1e11))) {
        throw new BadRequestException('用料或金额超出范围，请检查订单耗用和单价');
      }

      const isLocked = (r: OrderMaterial) => r.id != null && lockedNos.has(String(r.id));
      const changedContracted: ContractedMaterialDiff[] = [];
      const changedLockedIds = new Set<string>();
      for (let i = 0; i < built.length; i++) {
        const row = built[i];
        if (!isLocked(row)) continue;
        const orig = byId.get(String(row.id))!;
        preserveUntouchedHistoricalPurchase(orig, effective[i], row);
        const diff = diffContractedMaterial(orig, row, lockedNos.get(String(orig.id)) ?? []);
        if (diff) {
          changedContracted.push(diff);
          changedLockedIds.add(String(orig.id));
        }
      }

      // 快路径：未改动任何已订行 → 零额外弹窗，直接保存未订行与排序变更
      if (!changedContracted.length) {
        if (options?.preview) {
          return { needs_confirm: false, changed_materials: [], effects: [], token: null };
        }
        const keep = built.map((r) => r.id).filter((v): v is number => v != null);
        await manager.delete(OrderMaterial, keep.length ? { order_id: id, id: Not(In(keep)) } : { order_id: id });
        const open = built.filter((r) => !isLocked(r));
        await manager.save(OrderMaterial, open);
        for (const r of built.filter(isLocked)) {
          const orig = byId.get(String(r.id))!;
          if (Number(orig.sort_order) !== Number(r.sort_order)) {
            await manager.update(OrderMaterial, { id: orig.id }, { sort_order: r.sort_order });
          }
        }
        return { saved: open.length };
      }

      // 方案 B：已订行发生改动 → 锁定受影响合同，计算合同影响与确认 token
      const changedIdsNum = [...changedLockedIds].map(Number);
      const contracts: any[] = await manager.query(
        `SELECT c.id,c.contract_no,c.portal_status,c.type,c.parent_id,c.currency,c.total_amount,c.updated_at,c.approval_status,
          (c.stamped_at IS NOT NULL OR c.stamp_mode IS NOT NULL OR c.type='SUPPLEMENT' OR c.shipped_qty>0 OR c.snapshot_json IS NOT NULL
           OR EXISTS(SELECT 1 FROM contract_shipment sh WHERE sh.contract_id=c.id)
           OR EXISTS(SELECT 1 FROM reconciliation r WHERE r.contract_id=c.id AND r.deleted=0)
           OR EXISTS(SELECT 1 FROM payment_request p WHERE p.contract_id=c.id AND p.deleted=0)
           OR EXISTS(SELECT 1 FROM prepayment p WHERE p.contract_id=c.id)
           OR EXISTS(SELECT 1 FROM prepayment_contract pc WHERE pc.contract_id=c.id)
          ) AS protected
         FROM contract c
        WHERE c.company_id <=> ? AND c.deleted=0 AND c.status='ACTIVE'
          AND EXISTS(SELECT 1 FROM contract_material cm WHERE cm.contract_id=c.id AND cm.order_material_id IN (?))
        ORDER BY c.id FOR UPDATE`,
        [order.company_id ?? null, changedIdsNum],
      );
      const lines: any[] = contracts.length
        ? await manager.query('SELECT * FROM contract_material WHERE contract_id IN (?) ORDER BY id FOR UPDATE', [
            contracts.map((c: any) => c.id),
          ])
        : [];
      const owners = new Map<string, string>();
      const sharedSources = new Set<string>();
      for (const l of lines) {
        if (l.order_material_id) {
          const prev = owners.get(String(l.order_material_id));
          if (prev && prev !== String(l.contract_id)) {
            sharedSources.add(prev);
            sharedSources.add(String(l.contract_id));
          }
          owners.set(String(l.order_material_id), String(l.contract_id));
        }
      }
      for (const c of contracts) if (sharedSources.has(String(c.id))) c.protected = 1;

      const priceChangedIds = new Set(changedContracted.filter((d) => d.priceChanged).map((d) => String(d.id)));
      const supplierChangedIds = new Set(changedContracted.filter((d) => d.supplierChanged).map((d) => String(d.id)));
      const effects = contracts
        .map((c: any) =>
          impact(
            c,
            lines.filter((l) => +l.contract_id === +c.id),
            built,
            mxRows,
            order.qty_total,
            order.qty_total,
            { syncPrice: true, onlyMaterialIds: changedLockedIds, priceChangedIds, supplierChangedIds },
          ),
        )
        .filter((e): e is NonNullable<typeof e> => Boolean(e));

      const changedSummary = changedContracted.map(({ id: mid, item_name, contracts: cnos, changes }) => ({
        id: mid, item_name, contracts: cnos, changes,
      }));
      const token = revisionToken({ changed: changedSummary, effects }, contracts, lines, existing);
      if (options?.preview || !options?.token) {
        return { needs_confirm: true, changed_materials: changedSummary, effects, token };
      }
      if (options.token !== token) {
        throw new ConflictException('订单材料或相关合同已有变化，请重新核对后再保存');
      }

      const sync = options.sync ?? [];
      if (effects.some((e) => sync.includes(e.id) && e.total >= 1e11)) {
        throw new BadRequestException('合同金额超出范围');
      }
      if (!sync.every((cid) => effects.some((e) => e.id === cid && e.safe))) {
        throw new BadRequestException('所选合同不允许同步，请重新核对');
      }

      const keep = built.map((r) => r.id).filter((v): v is number => v != null);
      await manager.delete(OrderMaterial, keep.length ? { order_id: id, id: Not(In(keep)) } : { order_id: id });
      const toSave = built.filter((r) => !isLocked(r) || changedLockedIds.has(String(r.id)));
      await manager.save(OrderMaterial, toSave);
      for (const r of built.filter((x) => isLocked(x) && !changedLockedIds.has(String(x.id)))) {
        const orig = byId.get(String(r.id))!;
        if (Number(orig.sort_order) !== Number(r.sort_order)) {
          await manager.update(OrderMaterial, { id: orig.id }, { sort_order: r.sort_order });
        }
      }

      const syncedNos: string[] = [];
      const actorId = options.user?.id ?? null;
      const actorName = options.user?.username || (actorId ? String(actorId) : 'system');
      for (const c of effects) {
        if (!sync.includes(c.id)) continue;
        syncedNos.push(c.no);
        for (const line of c.changes) {
          await manager.query(
            'UPDATE contract_material SET qty=?,unit_price=?,amount=? WHERE id=? AND contract_id=?',
            [line.after, line.priceAfter, line.amount, line.id, c.id],
          );
        }
        const recall = c.status === 'PUSHED';
        await manager.query(
          `UPDATE contract SET total_amount=?,revised=IF(?,1,revised),portal_status='DRAFT',approval_status='NONE',approved_at=NULL,approved_by=NULL WHERE id=?`,
          [c.total, recall, c.id],
        );
        await manager.query(
          "INSERT INTO contract_portal_log (contract_id,action,operator,operator_type,remark) VALUES (?,?,?,'INTERNAL',?)",
          [c.id, recall ? 'RECALL' : 'UPDATE', actorName, '按订单 ' + order.order_no + ' 同步材料耗用/单价，待核对后推送'],
        );
        const origContract = contracts.find((x: any) => +x.id === c.id);
        await manager.query(
          "INSERT INTO change_log(biz_type,biz_id,field,old_value,new_value,operator_id) VALUES ('CONTRACT',?,'total_amount',?,?,?)",
          [c.id, String(origContract?.total_amount ?? ''), String(c.total), actorId],
        );
      }

      await manager.update(OrderMain, { id }, { content_updated_at: new Date() });
      await manager.query(
        "UPDATE settlement SET needs_recalc=1 WHERE order_id=? AND company_id <=> ? AND deleted=0 AND status='CONFIRMED'",
        [id, order.company_id ?? null],
      );
      await manager.query(
        "INSERT INTO change_log(biz_type,biz_id,field,old_value,new_value,operator_id) VALUES ('ORDER',?,'已订材料变更',?,?,?)",
        [
          id,
          formatMaterialAuditSummary(changedContracted, 'before'),
          formatMaterialAuditSummary(changedContracted, 'after', syncedNos),
          actorId,
        ],
      );
      return { saved: toSave.length, synced_contracts: syncedNos.length, synced_contract_nos: syncedNos };
    });
  }

  // 另一个订单的合同也可能使用本单的材料行，必须按行查，不按合同抬头查。
  private async materialContractNos(manager: EntityManager, existing: OrderMaterial[]) {
    const linked: Array<{ omid: string | number; contract_no: string }> = existing.length
      ? await manager.query(
        `SELECT DISTINCT cm.order_material_id AS omid, c.contract_no AS contract_no
           FROM contract_material cm
           JOIN contract c ON c.id = cm.contract_id
          WHERE c.deleted = 0 AND cm.order_material_id IN (?)`,
        [existing.map((r) => r.id)],
      )
      : [];
    const lockedNos = new Map<string, string[]>();
    for (const l of linked) {
      const k = String(l.omid);
      lockedNos.set(k, [...(lockedNos.get(k) ?? []), l.contract_no]);
    }
    return lockedNos;
  }

  // 草稿也可能已有合同。两种保存入口统一保护已订行，防止新默认值覆盖已签数量。
  private async saveMaterialRows(
    manager: EntityManager, id: number, qty: number, existing: OrderMaterial[],
    materials: CreateOrderMaterialDto[], mxRows: any[],
  ) {
    const lockedNos = await this.materialContractNos(manager, existing);
    const byId = new Map(existing.map((r) => [String(r.id), r]));
    // 越权守卫：只认本订单的行 ID，其余当新增
    const incoming = materials.map((m) => (m.id && byId.has(String(m.id)) ? m : { ...m, id: undefined }));
    const sentIds = new Set(incoming.filter((m) => m.id).map((m) => String(m.id)));
    const droppedLocked = existing.filter((r) => lockedNos.has(String(r.id)) && !sentIds.has(String(r.id)));
    if (droppedLocked.length) {
      const nos = [...new Set(droppedLocked.flatMap((r) => lockedNos.get(String(r.id)) ?? []))];
      throw new BadRequestException(
        `材料「${droppedLocked.map((r) => r.item_name).join('、')}」已生成合同（${nos.join('、')}），不能从订单里删除；如需调整请先处理相关合同`,
      );
    }
    // 已下合同的行换成库里原值再一起过 buildMaterials：同名拆分重复（#120）、按色单行颜色这些整表校验要连它们一起算
    const effective: CreateOrderMaterialDto[] = incoming.map((m, idx) => {
      const r = m.id ? byId.get(String(m.id)) : undefined;
      if (!r || !lockedNos.has(String(r.id))) return m;
      return {
        id: r.id, quote_item_id: r.quote_item_id ?? undefined, item_name: r.item_name, part: r.part, width: r.width,
        color: r.color, composition: r.composition, supplier: r.supplier, puller: r.puller, zipper_teeth: r.zipper_teeth,
        code_band: r.code_band, split_mode: r.split_mode, size_specs: r.size_specs ?? undefined, unit: r.unit,
        net_usage: r.net_usage == null ? undefined : +r.net_usage, loss_rate: r.loss_rate == null ? undefined : +r.loss_rate,
        final_purchase: r.final_purchase == null ? undefined : +r.final_purchase,
        round_up: r.round_up ?? undefined, unit_price: r.unit_price == null ? undefined : +r.unit_price,
        sort_order: m.sort_order ?? idx,
      } as CreateOrderMaterialDto;
    });
    const built = this.buildMaterials(id, qty, effective, mxRows, byId);
    const isLocked = (r: OrderMaterial) => r.id != null && lockedNos.has(String(r.id));
    const keep = built.map((r) => r.id).filter((v): v is number => v != null);
    await manager.delete(OrderMaterial, keep.length ? { order_id: id, id: Not(In(keep)) } : { order_id: id });
    const open = built.filter((r) => !isLocked(r));
    await manager.save(OrderMaterial, open);
    // 已下合同的行只认排序，其余一个字段都不碰（重算出来的采购量也不写回，合同按当时的量签的）
    for (const r of built.filter(isLocked)) {
      const orig = byId.get(String(r.id))!;
      if (Number(orig.sort_order) !== Number(r.sort_order)) {
        await manager.update(OrderMaterial, { id: orig.id }, { sort_order: r.sort_order });
      }
    }
    return { saved: open.length };
  }

  /**
   * 已生成合同 / 生产中的订单单独改客户 PO（10-28 #176 Nina，老板拍板 A）。
   *
   * 【为什么要有】报价转订单时客户 PO 先用报价单号占位（quote.service 自动建单），没改就生成了合同，
   * 订单抬头随之锁死，占位号一直挂在订单列表、检索和打印上。
   * 仅更正订单 PO 和对应批次编号。合同和对账快照保持原样。
   * 不动其它抬头、不清审批、不刷 content_updated_at，避免合同侧误报「源订单已变更」。
   */
  async updateCustomerPo(id: number, customerPo: string, operatorId?: number): Promise<{ customer_po: string }> {
    const next = String(customerPo ?? '').trim();
    const old = await this.dataSource.transaction(async manager => {
      const order = await manager.findOne(OrderMain, { where: { ...companyWhere(), id, deleted: 0 }, lock: { mode: 'pessimistic_write' } });
      if (!order) throw new NotFoundException(`订单 #${id} 不存在`);
      if (![OrderStatus.CONTRACTED, OrderStatus.PRODUCING, OrderStatus.DONE].includes(order.status) || order.settled_at)
        throw new BadRequestException('只有未结清的已生成合同、生产中或已完成订单在这里单独改客户PO；草稿订单请直接编辑保存');
      if (order.approval_status===ApprovalStatus.PENDING) throw new BadRequestException('请先处理订单变更审批');
      if (!next) throw new BadRequestException('客户PO号不能为空');
      if (order.customer_po === next) return next;
      const mx = await manager.findOne(OrderSizeMatrix, { where: { order_id: id }, lock: { mode: 'pessimistic_write' } });
      const data = alignOrderRefs(order, { ...order, customer_po: next }, mx?.matrix_data, undefined);
      if (data) await manager.save(OrderSizeMatrix, { ...mx, order_id: order.id, matrix_data: data });
      await manager.update(OrderMain, { ...companyWhere(), id: order.id }, { customer_po: next });
      return order.customer_po ?? null;
    });
    if (old !== next) await this.changeLog.record('ORDER', id, [{ field: 'customer_po', old, new: next }], operatorId);
    return { customer_po: next };
  }

  /**
   * 调整 PO 分配（11-04 #177 Nina，老板拍板）：已生成合同/生产中的订单，客人拆 PO 时改尺码数量表。
   * 可以加删 PO 列、改 PO 号/目的地/收货人、在 PO 之间挪数量、复制行改洗标号；同一 PO 号可以占两列。
   * 【每个款·色·码的合计必须不变】用料、合同拆行、金额都只认跨 PO 的合计（PO 号/目的地不参与任何算量），
   * 锁住合计就对它们零影响：不动材料、不清审批、不刷 content_updated_at（别让合同侧误报「源订单已变更」）。
   * 客人连件数也改了，这里不够用，要另议（会牵涉已签合同的差额）。
   */
  async updatePoAllocation(id: number, matrixData: any, operatorId?: number): Promise<{ matrix_data: any }> {
    const result = await this.dataSource.transaction(async (manager) => {
      const order = await manager.findOne(OrderMain, { where: { ...companyWhere(), id, deleted: 0 }, lock: { mode: 'pessimistic_write' } });
      if (!order) throw new NotFoundException(`订单 #${id} 不存在`);
      if (![OrderStatus.CONTRACTED, OrderStatus.PRODUCING, OrderStatus.DONE].includes(order.status)) {
        throw new BadRequestException('只有已生成合同、生产中或已完成的订单在这里调整 PO 分配；草稿订单请直接编辑保存');
      }
      const existing = await manager.findOne(OrderSizeMatrix, { where: { order_id: id } });
      const oldMx: any = existing?.matrix_data ?? { pos: [], rows: [] };
      const txt = (v: unknown) => (v == null ? '' : String(v).trim());
      const pos = Array.isArray(matrixData?.pos) ? matrixData.pos : null;
      const rows = Array.isArray(matrixData?.rows) ? matrixData.rows : null;
      if (!pos?.length || !rows) throw new BadRequestException('尺码数量表格式不对：至少要有一个 PO 列');
      if (order.settled_at) throw new BadRequestException('已结清订单不可调整 PO 分配');
      if (order.approval_status===ApprovalStatus.PENDING) throw new BadRequestException('请先处理订单变更审批');
      const cleanPos = pos.map((p: any, i: number) => {
        const po_no = txt(p?.po_no);
        if (!po_no) throw new BadRequestException(`第 ${i + 1} 个 PO 列没填 PO 号`);
        return { po_no, destination: txt(p?.destination), consignee: txt(p?.consignee), ...poMeta(p) };
      });
      const cleanRows = rows.map((r: any, i: number) => {
        const qtys = Array.isArray(r?.qtys) ? r.qtys.map((q: unknown) => Number(q ?? 0)) : [];
        if (qtys.length !== cleanPos.length || qtys.some((q: number) => !Number.isInteger(q) || q < 0)) {
          throw new BadRequestException(`第 ${i + 1} 行的数量要和 PO 列一一对应，且是不小于 0 的整数`);
        }
        return { style_no: txt(r?.style_no), color: txt(r?.color), article: txt(r?.article), size: txt(r?.size), qtys };
      });
      const totals = (rs: any[]) => {
        const m = new Map<string, number>();
        for (const r of rs ?? []) {
          const sum = (r?.qtys ?? []).reduce((s: number, q: unknown) => s + (Number(q) || 0), 0);
          if (!sum) continue;
          const k = [txt(r?.style_no), txt(r?.color), txt(r?.size)].join(' / ');
          m.set(k, (m.get(k) ?? 0) + sum);
        }
        return m;
      };
      const before = totals(oldMx.rows);
      const after = totals(cleanRows);
      const diffs = [...new Set([...before.keys(), ...after.keys()])]
        .filter((k) => (before.get(k) ?? 0) !== (after.get(k) ?? 0))
        .map((k) => `${k} 原 ${before.get(k) ?? 0} 件，现在 ${after.get(k) ?? 0} 件`);
      if (diffs.length) {
        throw new BadRequestException(
          `调整 PO 分配不能改每个款·色·码的合计：${diffs.slice(0, 3).join('；')}${diffs.length > 3 ? ` 等 ${diffs.length} 处` : ''}`,
        );
      }
      const header = { ...order };
      const next = alignOrderRefs(order, header, oldMx, { ...oldMx, pos: cleanPos, rows: cleanRows }, matrixData);
      orderPricing(header, next, { order, matrix: oldMx, input: matrixData });
      // 调整分配不会走金额审批，跨价、跨币种挪数量或修改报价须使用常规的「保存变更」。
      if ((hasPoPrices(oldMx) || hasPoPrices(next)) && poPricingChanged(order, oldMx, header, next))
        throw new BadRequestException('本次调整涉及 PO 单价、币种或金额，请在订单编辑中保存变更');
      if (order.customer_po !== header.customer_po || order.bds_order_no !== header.bds_order_no) {
        await manager.update(OrderMain, id, { customer_po: header.customer_po, bds_order_no: header.bds_order_no });
      }
      if (existing) {
        existing.matrix_data = next;
        await manager.save(OrderSizeMatrix, existing);
      } else {
        await manager.save(OrderSizeMatrix, manager.create(OrderSizeMatrix, { order_id: id, matrix_data: next }));
      }
      const brief = (mx: any) => (mx?.pos ?? []).map((p: any, i: number) => {
        const q = (mx?.rows ?? []).reduce((s: number, r: any) => s + (Number(r?.qtys?.[i]) || 0), 0);
        return `${txt(p?.po_no) || '（空）'}${txt(p?.destination) ? `·${txt(p.destination)}` : ''} ${q}件`;
      }).join('；');
      return { matrix_data: next, change: { field: 'po_allocation', old: brief(oldMx), new: brief(next) } };
    });
    await this.changeLog.record('ORDER', id, [result.change], operatorId);
    return { matrix_data: result.matrix_data };
  }

  // 从报价一键导入：带出基础字段 + 复制报价明细到材料明细（单件耗用=报价耗用），快照
  async importFromQuote(id: number, quoteId: number): Promise<OrderMain> {
    const order = await this.orderRepo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!order) throw new NotFoundException(`订单 #${id} 不存在`);
    if (order.status !== OrderStatus.DRAFT) throw new BadRequestException('只有草稿状态可从报价导入');
    // 已关联的共享报价可刷新到本公司订单。新选来源仍使用本公司报价。
    const scope = Number(order.quote_id) === quoteId ? sharedCompanyWhere() : companyWhere();
    const quote = await this.quoteRepo.findOne({ where: { ...scope, id: quoteId, deleted: 0 } });
    if (!quote) throw new BadRequestException(`报价单 #${quoteId} 不存在`);
    // A7:仅「已报价」及之后状态的报价可建单;草稿报价禁止
    if (![QuoteStatus.QUOTED, QuoteStatus.ADJUSTING, QuoteStatus.ORDERED].includes(quote.status)) {
      throw new BadRequestException('只能从「已报价」及之后状态的报价建单(草稿报价禁止)');
    }
    const items = await this.quoteItemRepo.find({ where: { quote_id: quoteId }, order: { sort_order: 'ASC' } });

    // 【拦截：已生成合同的订单不许重导】重导走整表 delete+重插，行 ID 全换，
    // contract_material.order_material_id 当场悬空、「已订」标记全丢——生产 cm#41 就是这么来的
    // （订单 32 生成 HT-20260724-001 后重导，合同行指着已删除的 om#221 挂了一个月）。
    // 与 generateFromOrder 的幂等守卫同一哲学：合同已经签在这些材料行上，底下的行不能整表换血。
    const contracts: Array<{ contract_no: string }> = await this.dataSource.query(
      'SELECT contract_no FROM contract WHERE order_id = ? AND deleted = 0', [id]);
    if (contracts.length) {
      throw new BadRequestException(
        `该订单已生成合同（${contracts.map((c) => c.contract_no).join('、')}），重新导入会打断合同与材料行的关联。`
        + '如确需重导，请先删除相关合同',
      );
    }
    // 同理：本订单的料被合进了挂在别的订单名下的合同（11-03），重导一样会让那张合同的行悬空，
    // 新插的行还显示「未订」能再下一次
    const merged = await this.mergedContractNos(id);
    if (merged.length) {
      throw new BadRequestException(
        `该订单的材料已合进别的订单的合同（${merged.join('、')}），重新导入会打断合同与材料行的关联；`
        + '请在订单里直接修改材料行',
      );
    }

    return this.dataSource.transaction(async (manager) => {
      if (!order.style_no) await this.checkStyle(manager,quote.style_no,id);
      await this.lockQuoteSource(manager,quoteId,scope);
      const live = await this.lockLiveDraft(manager, id);
      if (live.updated_at && order.updated_at && +live.updated_at !== +order.updated_at)
        throw new BadRequestException('订单已被修改，请刷新后再导入报价');
      order.quote_id = quoteId;
      order.customer_id = quote.customer_id;
      order.middleman_name = quote.middleman_name;
      order.buyer_id = quote.buyer_id;
      order.buyer_name = quote.buyer_name;
      if (!order.style_no) order.style_no = quote.style_no;
      // 已有分列 PO 报价时，刷新用料不得将客户确认的单价改为人民币报价。
      const mx = await manager.findOne(OrderSizeMatrix, { where: { order_id: id } });
      if (!hasPoPrices(mx?.matrix_data)) {
        order.currency = 'CNY';
        if (quote.rmb_total != null) order.unit_price = +(+quote.rmb_total).toFixed(4);
      }
      Object.assign(order, orderPricing(order, mx?.matrix_data));
      // 图片随单继承(P3#33/ORD C3):报价款图(源自样衣)作订单彩稿候选,已有不覆盖
      if (!order.att_artwork && (quote.image1 || quote.image2)) order.att_artwork = quote.image1 || quote.image2;
      order.approval_status = ApprovalStatus.NONE; // 导入改金额:清审批,避免绕过阈值
      order.approved_by = null; // B128：审批人/时间一起清
      order.approved_at = null;
      order.quote_synced_at = new Date(); // 「源报价已变更」= quote.content_updated_at > 此值(P2#20)
      await manager.save(OrderMain, order);
      // 【重导别清掉拆分设置】split_mode/size_specs 是订单侧的决策，报价里没有对应物，
      // 原来整表重插一律落 NONE——业务设好「按颜色拆」再刷新报价，设置就静默没了。
      // 只在品名两边都唯一时携带（多行同名对不准是谁的设置，宁可不带也不猜）。
      const prevRows = await manager.find(OrderMaterial, { where: { order_id: id } });
      const nameOf = (v: unknown) => String(v ?? '').trim();
      const countBy = (names: string[]) => {
        const m = new Map<string, number>();
        for (const n of names) { if (n) m.set(n, (m.get(n) ?? 0) + 1); }
        return m;
      };
      const prevCount = countBy(prevRows.map((r) => nameOf(r.item_name)));
      const nextCount = countBy(items.map((it) => nameOf(it.item_name)));
      const carry = new Map<string, { split_mode: string; size_specs: Record<string, string> | null }>();
      for (const r of prevRows) {
        const n = nameOf(r.item_name);
        if (n && prevCount.get(n) === 1 && nextCount.get(n) === 1 && (r.split_mode ?? 'NONE') !== 'NONE' && r.split_mode !== 'PER_COLOR') {
          carry.set(n, { split_mode: r.split_mode!, size_specs: r.size_specs ?? null });
        }
      }
      const quoteMx: any[] = (mx?.matrix_data as any)?.rows ?? [];
      await manager.delete(OrderMaterial, { order_id: id });
      const materials = this.buildMaterials(id, order.qty_total, items.map((it) => ({
        item_name: it.item_name, part: it.part, width: it.width, color: it.color, supplier: it.supplier,
        puller: it.puller, zipper_teeth: it.zipper_teeth, code_band: it.code_band,
        // B054：`+x || 默认值` 会把合法的 0 当成没填——客供辅料损耗 0% 被改成 3%、单价 0 元丢成空。只有空/非数才回退
        unit: it.unit, net_usage: +it.quote_usage || 0,
        loss_rate: it.loss_rate == null || !Number.isFinite(+it.loss_rate) ? 3 : +it.loss_rate,
        unit_price: it.rmb_price == null || !Number.isFinite(+it.rmb_price) ? undefined : +it.rmb_price,
        quote_item_id: it.id,
        split_mode: carry.get(nameOf(it.item_name))?.split_mode,
        size_specs: carry.get(nameOf(it.item_name))?.size_specs ?? undefined,
      } as CreateOrderMaterialDto)), quoteMx);
      if (materials.length) await manager.save(OrderMaterial, materials);
      return order;
    });
  }

  // 在产订单迁移导入(P3#43/ORD D10):历史系统在产单批量入库,external_no 存原单号;
  // 客户按名精确匹配(找不到记失败行),状态默认 PRODUCING(在产),可指定 CONFIRMED/CONTRACTED/DONE
  async importBatch(rows: Array<Record<string, any>>, createdBy: number) {
    const failures: Array<{ row: number; reason: string }> = [];
    let ok = 0;
    const ALLOWED = ['CONFIRMED', 'CONTRACTED', 'PRODUCING', 'DONE'];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      try {
        if (!r.customer_name) throw new Error('缺客户名称');
        const [cust] = await this.dataSource.query(
          'SELECT id, name FROM customer WHERE name = ? AND deleted = 0 LIMIT 1', [String(r.customer_name).trim()]);
        if (!cust) throw new Error(`客户「${r.customer_name}」不存在(先在基础资料建档)`);
        const status = ALLOWED.includes(String(r.status ?? '').toUpperCase()) ? String(r.status).toUpperCase() : 'PRODUCING';
        const order_no = await this.numbering.next(NUM_PREFIX.ORDER);
        const qty = +r.qty_total || 0;
        const price = r.unit_price != null && r.unit_price !== '' ? +r.unit_price : null;
        const imported=this.orderRepo.create({
          ...companyWhere(),
          order_no,
          external_no: r.external_no ? String(r.external_no).slice(0, 50) : null,
          customer_id: +cust.id,
          middleman_name: cust.name,
          customer_po: r.customer_po ? String(r.customer_po) : null,
          style_no: r.style_no ? String(r.style_no) : null,
          style_name: r.style_name ? String(r.style_name) : null,
          qty_total: qty,
          currency: r.currency ? String(r.currency).toUpperCase() : 'CNY',
          unit_price: price,
          total_amount: price != null && qty ? +(price * qty).toFixed(4) : null,
          delivery_date: r.delivery_date || null,
          salesperson: r.salesperson ? String(r.salesperson) : null,
          remark: r.remark ? String(r.remark) : '历史迁移导入',
          status,
          created_by: createdBy,
          deleted: 0,
        } as any) as any;
        if(currentCompanyId()&&imported.style_no) {
          await this.dataSource.transaction(async manager=>{
            await this.checkStyle(manager,imported.style_no);
            await manager.save(OrderMain,imported);
          });
        } else await this.orderRepo.save(imported);
        ok++;
      } catch (e: any) {
        failures.push({ row: i + 1, reason: e?.message ?? '未知错误' });
      }
    }
    return { ok, fail: failures.length, failures };
  }

  // 订单复制(P3#34/qc I5):同客户复购/同款改单——复制主表+用料+尺码矩阵为新草稿
  async copy(id: number, createdBy: number): Promise<OrderMain> {
    const src = await this.orderRepo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!src) throw new NotFoundException(`订单 #${id} 不存在`);
    const order_no = await this.numbering.next(NUM_PREFIX.ORDER);
    return this.dataSource.transaction(async (manager) => {
      // B129：制单日期是新单的今天、外部单号（迁移导入的原系统单号）不能重复带出；quote_id 保留（报价→订单是 1:N 关系，
      // 报价详情靠它列出关联订单，清掉属于口径变化，未拍板不动）
      const { id: _id, created_at, updated_at, external_no: _ext, make_date: _md, ...rest } = src as any;
      const matrix = await manager.findOne(OrderSizeMatrix, { where: { order_id: id } });
      // 复制会清除原 PO 号。不同 PO 使用不同报价时，新草稿不能将旧表头价套在全部件数上。
      if (hasPoPrices(matrix?.matrix_data)
          && new Set(orderLines(src, matrix.matrix_data).map(l => l.currency + '/' + l.unit_price)).size > 1) {
        rest.unit_price = null;
        rest.total_amount = null;
      }
      const copy = manager.create(OrderMain, {
        ...companyWhere(),
        ...rest,
        order_no,
        make_date: todayLocal(),
        external_no: null,
        style_no: null, settled_at: null, bds_order_no: null, customer_po: null, att_po:null,
        status: OrderStatus.DRAFT,
        approval_status: ApprovalStatus.NONE,
        approved_by: null, approved_at: null,
        quote_synced_at: null, content_updated_at: null,
        created_by: createdBy,
        deleted: 0,
      });
      const saved = await manager.save(OrderMain, copy);
      const materials = await manager.find(OrderMaterial, { where: { order_id: id } });
      if (materials.length) {
        await manager.save(OrderMaterial, materials.map(({ id: _mid, ...m }: any) =>
          manager.create(OrderMaterial, { ...m, order_id: saved.id })));
      }
      if (matrix) {
        const data: any = matrix.matrix_data;
        const snapshot = data?.pos && data?.rows ? {
          ...data,
          pos: data.pos.map(({ unit_price, currency, ...p }: any) => ({ ...p, po_no:'', bds_order_no:'', payment_route:'' })),
          rows: data.rows.map((r:any) => ({ ...r, style_no:'' })),
        } : data;
        delete snapshot?.po_corrections;
        await manager.save(OrderSizeMatrix, manager.create(OrderSizeMatrix, { order_id: saved.id, matrix_data:snapshot }));
      }
      return saved;
    });
  }

  async advanceStatus(id: number): Promise<OrderMain> {
    const order = await this.orderRepo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!order) throw new NotFoundException(`订单 #${id} 不存在`);
    // D1:仅「下单」(草稿→已下单)为手动动作;已生成合同/生产中/已完成均由下游事件自动回写,不可手改
    if (order.status !== OrderStatus.DRAFT) {
      throw new BadRequestException('订单下单后,状态由下游事件(生成合同/发货/对账)自动推进,不可手动推进');
    }
    const next = STATUS_TRANSITIONS[order.status];
    // 金额阈值审批：下单（草稿→已下单）时订单金额超阈值需主管审批（设计稿 审批矩阵，阈值可配）
    if (order.status === OrderStatus.DRAFT && order.approval_status !== ApprovalStatus.APPROVED) {
      const threshold = await this.config.getNumber(APPROVAL_THRESHOLD_KEYS.ORDER);
      // 佣金>阈值 或 币种=USD 触发审批(P3#36/ORD D7;系统参数,默认0=不启用)
      const commissionThreshold = await this.config.getNumber('approval.order.commission_threshold', 0);
      const usdRequired = await this.config.getNumber('approval.order.usd_required', 0);
      const reasons: string[] = [];
      const matrix = threshold > 0 || usdRequired > 0 ? await this.matrixRepo.findOne({ where: { order_id: id } }) : null;
      const amounts = approvalAmounts(order, matrix?.matrix_data);
      for (const t of amounts) if (threshold > 0 && t.amount > threshold)
        reasons.push(`订单金额 ${t.currency} ${t.amount} 超过审批阈值 ${threshold}`);
      if (commissionThreshold > 0 && +(order.commission_rate ?? 0) > commissionThreshold) {
        reasons.push(`佣金率 ${order.commission_rate}% 超过阈值 ${commissionThreshold}%`);
      }
      if (usdRequired > 0 && amounts.some(t => t.currency === 'USD')) reasons.push('美金订单须审批');
      if (reasons.length) {
        if (order.approval_status !== ApprovalStatus.PENDING) {
          const updated = await this.orderRepo.update({ ...companyWhere(), id, deleted: 0, status: OrderStatus.DRAFT, approval_status: ApprovalStatus.NONE },
            { approval_status: ApprovalStatus.PENDING });
          if (!updated.affected) throw new BadRequestException('订单草稿已删除或审批状态已变更，请刷新后重试');
        }
        throw new BadRequestException(`${reasons.join('；')}，需主管审批后方可下单`);
      }
    }
    const updated = await this.orderRepo.update({ ...companyWhere(), id, deleted: 0, status: OrderStatus.DRAFT, approval_status: order.approval_status }, { status: next });
    if (!updated.affected) throw new BadRequestException('订单草稿已删除或状态已变更，请刷新后重试');
    order.status = next;
    // 下单（→已下单）时反写关联报价「已成单」（设计稿 订单 D2/A8）
    if (next === OrderStatus.CONFIRMED && order.quote_id) {
      await this.quoteRepo.update({ ...companyWhere(), id: order.quote_id }, { status: QuoteStatus.ORDERED });
    }
    return order;
  }

  // 主管审批（超阈值订单）：待审批 → 已审批，放行下单
  async approveOrder(id: number, approverId: number): Promise<OrderMain> {
    const order = await this.orderRepo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!order) throw new NotFoundException(`订单 #${id} 不存在`);
    if (order.approval_status !== ApprovalStatus.PENDING) {
      throw new BadRequestException('该订单无待审批项（未超阈值或已审批）');
    }
    const approval = { approval_status: ApprovalStatus.APPROVED, approved_by: approverId, approved_at: new Date() };
    const updated = await this.orderRepo.update({ ...companyWhere(), id, deleted: 0, status: OrderStatus.DRAFT, approval_status: ApprovalStatus.PENDING }, approval);
    if (!updated.affected) throw new BadRequestException('订单草稿已删除或审批状态已变更，请刷新后重试');
    return Object.assign(order, approval);
  }

  // 已下单撤回（用户反馈：已下单订单需要能改）——已下单→草稿，可再编辑；已生成合同起不可撤回
  async revertToDraft(id: number): Promise<OrderMain> {
    const order = await this.orderRepo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!order) throw new NotFoundException(`订单 #${id} 不存在`);
    if (order.approval_status===ApprovalStatus.PENDING && order.status!==OrderStatus.DRAFT) throw new BadRequestException('请先处理订单变更审批');
    if (order.status === OrderStatus.DRAFT) throw new BadRequestException('订单本就是草稿，可直接编辑');
    if (order.status === OrderStatus.CONTRACTED) {
      // B039（订单侧）：删除合同不回退订单状态，订单会卡在「已生成合同」——按真实存活的合同判，而不是只看状态标签。
      // 名下已没有未删除合同的，视同「下游合同已处理完」放行撤回；还有合同的仍按原口径拦
      const live: Array<{ contract_no: string }> = await this.dataSource.query(
        'SELECT contract_no FROM contract WHERE order_id = ? AND deleted = 0', [id]);
      if (live.length) throw new BadRequestException('已生成合同的订单不可撤回——请先处理下游合同后再操作');
    } else if (order.status !== OrderStatus.CONFIRMED) {
      throw new BadRequestException('已生成合同的订单不可撤回——请先处理下游合同后再操作');
    }
    order.status = OrderStatus.DRAFT;
    // 撤回后可改金额/数量，重新下单须重走阈值审批（与「审批后改金额清审批」同一口径）
    order.approval_status = ApprovalStatus.NONE;
    order.approved_by = null;
    order.approved_at = null;
    const saved = await this.orderRepo.save(order);
    // B130：下单时把报价置「已成单」，撤回后订单是草稿、报价却仍锁着不可编辑。
    // 没有别的非草稿订单还挂在这张报价上时放回「已报价」（只改 ORDERED，客户调整中等状态不动，与 remove 同口径）
    if (order.quote_id) {
      const others = await this.orderRepo.count({
        where: { ...companyWhere(), quote_id: order.quote_id, deleted: 0, id: Not(id), status: Not(OrderStatus.DRAFT) },
      });
      if (!others) {
        await this.quoteRepo.update({ ...companyWhere(), id: order.quote_id, status: QuoteStatus.ORDERED }, { status: QuoteStatus.QUOTED });
      }
    }
    return saved;
  }

  async addShipment(id: number, dto: AddShipmentDto, createdBy: number): Promise<OrderShipment> {
    const order = await this.orderRepo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!order) throw new NotFoundException(`订单 #${id} 不存在`);
    // 发货可在「已生成合同/生产中」进行；已完成为终态不可再发货（设计稿 订单 D1）
    if (order.status !== OrderStatus.CONTRACTED && order.status !== OrderStatus.PRODUCING) {
      throw new BadRequestException('只有已生成合同或生产中状态可以添加出货记录');
    }
    const shipment = await this.shipmentRepo.save(this.shipmentRepo.create({
      order_id: id, shipment_date: dto.shipment_date as any, qty: dto.qty,
      cartons: dto.cartons, tracking_no: dto.tracking_no, remark: dto.remark, created_by: createdBy,
    }));
    // 发货自动驱动订单进入「生产中」（下游事件回写，业务无需手动推进）
    if (order.status === OrderStatus.CONTRACTED) {
      order.status = OrderStatus.PRODUCING;
      await this.orderRepo.save(order);
    }
    return shipment;
  }

  // 尺码数量搭配矩阵独立更新(M9):终态守卫 + 回填 qty_total + 重算材料,保证矩阵/主表/材料三线一致
  async updateMatrix(id: number, matrix_data: Record<string, unknown>): Promise<OrderSizeMatrix> {
    checkPoMeta(matrix_data);
    const order = await this.orderRepo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!order) throw new NotFoundException(`订单 #${id} 不存在`);
    // 状态守卫：只认草稿（2026-11-03 收紧，原来只拦已完成）。
    // 这个接口会按新矩阵改大货总数和金额、清审批，还会把本订单全部材料行重算写库——已下单的单
    // 改大数量就绕过了金额审批（审批只在「草稿→已下单」那一步查），已生成合同的单还会改写已签合同的用料量
    // （#172 定的是已订行原样保留）。网页从没调用过它；已下单的单要改矩阵走「撤回下单→草稿→编辑」
    if (order.status !== OrderStatus.DRAFT) {
      throw new BadRequestException('只有草稿订单可以修改尺码数量矩阵；已下单的请先撤回下单');
    }
    // 矩阵→大货总数:新结构 qtys=各PO数量数组;旧平铺行 qty 单值(口径同合同材料拆行 expandMaterialLines)
    const rows = Array.isArray((matrix_data as any)?.rows) ? ((matrix_data as any).rows as any[]) : null;
    const qtyTotal = rows == null ? null : rows.reduce((s: number, r: any) =>
      s + (Array.isArray(r?.qtys) ? r.qtys.reduce((x: number, n: any) => x + (+n || 0), 0) : (+r?.qty || 0)), 0);

    const qtyChanged = qtyTotal != null && qtyTotal !== +order.qty_total;

    return this.dataSource.transaction(async (manager) => {
      const live = await this.lockLiveDraft(manager, id);
      const existing = await manager.findOne(OrderSizeMatrix, { where: { order_id: id }, lock: { mode: 'pessimistic_write' } });
      if (live.updated_at && order.updated_at && +live.updated_at !== +order.updated_at)
        throw new BadRequestException('订单已被修改，请刷新后再保存');
      const before = { ...order };
      const raw = matrix_data;
      matrix_data = alignOrderRefs(before, order, existing?.matrix_data, matrix_data);
      if (qtyChanged) order.qty_total = qtyTotal;
      Object.assign(order, orderPricing(order, matrix_data, { order: before, matrix: existing?.matrix_data, input: raw }));
      const matrixChanged = JSON.stringify(existing?.matrix_data ?? null) !== JSON.stringify(matrix_data ?? null);
      if (matrixChanged || qtyChanged) {
        // 矩阵内容确有变化才 bump——合同材料拆行直接读矩阵行,属合同侧需感知的内容级修改;
        // 无变化重复提交不 bump,防合同侧「源订单已变更」误报(P2#20)
        if (matrixChanged) order.content_updated_at = new Date();
        if (qtyChanged || poPricingChanged(before, existing?.matrix_data, order, matrix_data)) {
          // 同件数但改价格、币种或在不同价格间调配同样会改变审批依据。
          order.approval_status = ApprovalStatus.NONE;
          order.approved_by = null; // B128：审批人/时间一起清
          order.approved_at = null;
        }
        await manager.save(OrderMain, order);
      }
      // 按色单行的基数是该色件数。总数不变也要检查各色之间的调配。
      if (qtyTotal != null && (qtyChanged || matrixChanged)) {
        // 按既有逻辑重算材料(采购量=大货总数×单件耗用×(1+损耗%),与 buildMaterials 同式)
        const materials = await manager.find(OrderMaterial, { where: { order_id: id }, order: { sort_order: 'ASC' } });
        // B055：按色单行的颜色必须还在矩阵里——矩阵里把「米白」改名「米白色」，该色件数就是 0，
        // total/final 全变 0 还不报错，合同会带出 qty 0 的行。与 buildMaterials 同一份规则（perColorRowErrors）
        const pcErr = perColorRowErrors(
          materials.map((m) => ({ color: m.color ?? '', mode: m.split_mode ?? 'NONE' })), matrixColorsOf(rows ?? []));
        if (pcErr.length) {
          const bad = materials[pcErr[0].rowNo - 1];
          throw new BadRequestException(
            `材料「${bad?.item_name ?? ''}」（按色单行）：${pcErr[0].reason}，请先在订单编辑页改该行颜色或恢复矩阵颜色`,
          );
        }
        const locked = await this.materialContractNos(manager, materials);
        const changed: OrderMaterial[] = [];
        for (const m of materials) {
          if (locked.has(String(m.id))) continue;
          const roundOverride = m.round_up == null ? undefined : m.round_up === 1;
          const lossRate = m.loss_rate == null ? 3 : +m.loss_rate;
          const pieces = m.split_mode === 'PER_COLOR' ? colorPiecesOf(rows ?? [], m.color ?? '') : qtyTotal;
          // 仅改 PO 编号、同色之间调配件数等，不触发旧行进一。
          if (!qtyChanged && m.split_mode !== 'PER_COLOR') continue;
          if (m.qty != null && +m.qty === pieces) continue;
          if (m.qty == null && m.split_mode === 'PER_COLOR' && existing &&
              colorPiecesOf((existing.matrix_data as any)?.rows ?? [], m.color ?? '') === pieces) continue;
          const { perUnit, total } = calcPurchase(pieces, m.net_usage == null ? 0 : +m.net_usage, lossRate, m.unit, roundOverride);
          Object.assign(m, recalcFinalPurchase(m, total));
          m.loss_usage = perUnit;
          m.qty = pieces;
          m.total_purchase = total;
          m.budget = m.unit_price ? +(m.final_purchase * +m.unit_price).toFixed(4) : null;
          changed.push(m);
        }
        if (changed.length) await manager.save(OrderMaterial, changed);
      }
      if (existing) {
        if (!matrixChanged) return existing; // 矩阵无变化:幂等返回,不写库
        existing.matrix_data = matrix_data;
        return manager.save(OrderSizeMatrix, existing);
      }
      return manager.save(OrderSizeMatrix, manager.create(OrderSizeMatrix, { order_id: id, matrix_data }));
    });
  }

  // 页面打开后可能已有同事删单或下单。保存内容、矩阵、导入材料前锁定当前草稿，
  // 防止携带旧 deleted/status 的实体在后一次保存中恢复已删除的单据。
  private async lockLiveDraft(manager: EntityManager, id: number): Promise<OrderMain> {
    const draft = await manager.findOne(OrderMain, {
      where: { ...companyWhere(), id, deleted: 0, status: OrderStatus.DRAFT }, select: ['id','updated_at'], lock: { mode: 'pessimistic_write' },
    });
    if (!draft) throw new BadRequestException('订单草稿已删除或状态已变更，请刷新后重试');
    return draft;
  }

  async remove(id: number, user: { id: number; role: string }): Promise<void> {
    const source = await this.orderRepo.findOneBy({ ...companyWhere(), id, deleted: 0 });
    if (!source) throw new NotFoundException(`订单 #${id} 不存在`);
    await this.dataSource.transaction('READ COMMITTED', async (manager) => {
      // 直接删单与撤回报价统一先锁报价，再锁订单。关联报价有变时须重新检查。
      if (source.quote_id) await manager.findOne(Quotation, { where: { ...companyWhere(), id: source.quote_id }, lock: { mode: 'pessimistic_write' } });
      await this.removeDraft(manager, id, user, source.quote_id);
      if (source.quote_id) {
        const others = await manager.count(OrderMain, { where: { ...companyWhere(), quote_id: source.quote_id, deleted: 0 } });
        if (!others) {
          await manager.update(Quotation, { ...companyWhere(), id: source.quote_id, status: QuoteStatus.ORDERED }, { status: QuoteStatus.QUOTED });
        }
      }
    });
  }

  /** 入口共用同一草稿校验。上层事务负责锁定报价及处理报价状态。 */
  async removeDraft(manager: EntityManager, id: number, user: { id: number; role?: string }, quoteId: number | null): Promise<void> {
    const order = await manager.findOne(OrderMain, { where: { ...companyWhere(), id, deleted: 0 }, lock: { mode: 'pessimistic_write' } });
    if (!order) throw new NotFoundException(`订单 #${id} 不存在`);
    if (Number(order.quote_id ?? 0) !== Number(quoteId ?? 0)) {
      throw new BadRequestException('订单关联报价已变更，请刷新后重试');
    }
    if (!isAdminRole(user.role) && (user.role !== UserRole.BUSINESS || !order.created_by || Number(order.created_by) !== Number(user.id))) {
      throw new ForbiddenException('仅可删除本人创建的订单草稿');
    }
    if (order.status !== OrderStatus.DRAFT) throw new BadRequestException('只有草稿状态的订单可以删除');
    // 合同建单、并单均先锁来源订单。READ COMMITTED 可读到等待订单行锁期间提交的合同。
    const contracts: Array<{ contract_no: string }> = await manager.query(
      'SELECT contract_no FROM contract WHERE order_id = ? AND deleted = 0', [id]);
    if (contracts.length) {
      throw new BadRequestException(
        `该订单已生成合同（${contracts.map((c) => c.contract_no).join('、')}），不能删除；请先删除相关合同`,
      );
    }
    const merged = await this.mergedContractNos(id, manager);
    if (merged.length) {
      throw new BadRequestException(
        `该订单的材料已合进别的订单的合同（${merged.join('、')}），不能删除；如确需删除，请先在这些合同里去掉本订单的材料`,
      );
    }
    const refs = await manager.query(
      `SELECT e.invoice_no FROM export_invoice_item i JOIN export_invoice e ON e.id=i.invoice_id
        WHERE i.order_id=? AND e.deleted=0 LIMIT 1`, [id]);
    if (refs.length) throw new BadRequestException('该订单已关联出口发票，请先核对发票的订单归属，不能删除');
    const settlements = await manager.query('SELECT id FROM settlement WHERE order_id=? AND deleted=0 LIMIT 1', [id]);
    if (settlements.length) throw new BadRequestException('该订单已关联结算单，不能删除');
    order.deleted = 1;
    await manager.save(OrderMain, order);
  }

  /**
   * 引用了本订单材料行、却挂在别的订单名下的未删合同号（合同页跨订单带入的合并合同）。
   * 删单、从报价重导只查「挂在本订单名下的合同」会漏掉这些，合同行就悬空了。
   */
  private async mergedContractNos(id: number, db: DataSource | EntityManager = this.dataSource): Promise<string[]> {
    const rows: Array<{ contract_no: string }> = (await db.query(
      `SELECT DISTINCT c.contract_no AS contract_no
         FROM contract_material cm
         JOIN contract c ON c.id = cm.contract_id
         JOIN order_material om ON om.id = cm.order_material_id
        WHERE om.order_id = ? AND c.deleted = 0 AND (c.order_id IS NULL OR c.order_id <> ?)`,
      [id, id],
    )) ?? [];
    return rows.map((r) => r.contract_no);
  }

  static calcPurchase = calcPurchase;
}
