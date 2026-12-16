import { sampleCompanyWhere, companyWhere, companySql, currentCompanyId, sharedCompanyWhere } from '../../common/company-scope';
import { UserRole } from '@i9/types';
import {
  Injectable, NotFoundException, BadRequestException, Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, FindOptionsWhere, Like, In, IsNull, Raw, And, Not, Between, MoreThanOrEqual, LessThanOrEqual, DataSource, EntityManager } from 'typeorm';
import { Quotation } from './quotation.entity';
import { QuotationItem } from './quotation-item.entity';
import { QuotationFee } from './quotation-fee.entity';
import { Customer } from '../customer/customer.entity';
import { SampleGarment } from '../sample/sample-garment.entity';
import { SampleMaterial } from '../sample/sample-material.entity';
import { NumberingService, NUM_PREFIX } from '../../common/services/numbering.service';
import { CustomerService } from '../customer/customer.service';
import { ChangeLogService } from '../../common/changelog/change-log.service';
import { OrderService } from '../order/order.service';
import { OrderMain } from '../order/order-main.entity';
import { CreateOrderDto } from '../order/dto/create-order.dto';
import { SysConfigService } from '../../common/config/sys-config.service';
import { QuoteStatus, SampleStatus, DEFAULT_QUOTE_FEES, ApprovalStatus, APPROVAL_THRESHOLD_KEYS, OrderStatus, QUOTE_EDITABLE_STATUSES, SAMPLE_EDITABLE_STATUSES } from '@i9/types';
import { CreateQuoteDto, CreateQuoteItemDto, CreateQuoteFeeDto } from './dto/create-quote.dto';
import { UpdateQuoteDto } from './dto/update-quote.dto';
import { QueryQuoteDto } from './dto/query-quote.dto';
import { todayLocal } from '../../common/utils/local-date';

// 业务日期取本地日历日(B061)：原来 toISOString() 是 UTC，北京时间 00:00–08:00 建单「单号是今天、询价日期是昨天」
const today = () => todayLocal();
const r4 = (n: number) => +n.toFixed(4);
import {quotePrice} from '@i9/types';

// #218 供应商双向同步的匹配键：品名+部位（历史无 sample_material_id 时的降级匹配）
const normText = (v: unknown): string => String(v ?? '').trim();
const itemKey = (name: unknown, part: unknown): string => `${normText(name)}\u0001${normText(part)}`;

// 含损金额 = 人民币单价 × 报价耗用 × (1 + 损耗%)（客户报价设计稿公式）
export function calcLossAmount(rmbPrice = 0, usage = 0, lossRate = 0): number {
  return rmbPrice * usage * (1 + lossRate / 100);
}

@Injectable()
export class QuoteService {
  private readonly logger = new Logger(QuoteService.name);

  constructor(
    @InjectRepository(Quotation) private readonly quoteRepo: Repository<Quotation>,
    @InjectRepository(QuotationItem) private readonly itemRepo: Repository<QuotationItem>,
    @InjectRepository(QuotationFee) private readonly feeRepo: Repository<QuotationFee>,
    @InjectRepository(Customer) private readonly customerRepo: Repository<Customer>,
    @InjectRepository(SampleGarment) private readonly sampleRepo: Repository<SampleGarment>,
    @InjectRepository(SampleMaterial) private readonly sampleMaterialRepo: Repository<SampleMaterial>,
    private readonly customerService: CustomerService,
    private readonly changeLog: ChangeLogService,
    private readonly orderService: OrderService,
    private readonly numbering: NumberingService,
    private readonly config: SysConfigService,
    private readonly dataSource: DataSource,
  ) {}

  private buildItems(quoteId: number, items: CreateQuoteItemDto[], rate: number): QuotationItem[] {
    return items.map((it, idx) => {
      const rmb = +it.rmbPrice || 0;
      const usage = +it.quoteUsage || 0;
      const loss = it.lossRate ?? 3;
      return this.itemRepo.create({
        quote_id: quoteId, sort_order: it.sortOrder ?? idx,
        part: it.part, item_name: it.itemName, width: it.width, color: it.color, supplier: it.supplier,
        sample_material_id: it.sampleMaterialId ?? null, // #218 供应商双向同步的精确关联键
        puller: it.puller ?? null, zipper_teeth: it.zipperTeeth ?? null, code_band: it.codeBand ?? null,
        unit: it.unit, quote_usage: it.quoteUsage, rmb_price: it.rmbPrice,
        usd_price: rate > 0 ? r4(rmb / rate) : null,
        loss_rate: loss, loss_amount: r4(calcLossAmount(rmb, usage, loss)), remark: it.remark,
      });
    });
  }

  private buildFees(quoteId: number, fees: CreateQuoteFeeDto[], rate: number): QuotationFee[] {
    return fees.map((f, idx) => {
      const rmb = +f.rmbPrice || 0;
      return this.feeRepo.create({
        quote_id: quoteId, sort_order: f.sortOrder ?? idx, fee_name: f.feeName,
        rmb_price: f.rmbPrice, usd_price: rate > 0 ? r4(rmb / rate) : null,
        quote_usage: f.quoteUsage ?? 1,
      });
    });
  }

  // 报价合计 = (含损金额合计 + 费用合计) ÷ (1 - 利润率%)
  private calcTotals(items: QuotationItem[], fees: QuotationFee[], rate: number, profitRate: number) {
    const itemsSum = items.reduce((s, i) => s + (+i.loss_amount || 0), 0);
    const feesSum = fees.reduce((s, f) => s + (+f.rmb_price || 0) * (+f.quote_usage || 0), 0);
    const totals=quotePrice(itemsSum,feesSum,profitRate,rate);
    if(!totals || Number(totals.usd_total)>=1e11) throw new BadRequestException('请核对报价金额、汇率和利润率，利润率须小于 100%');
    return totals;
  }

  private async persistTotals(manager: EntityManager, quote: Quotation, items: QuotationItem[], fees: QuotationFee[]) {
    const totals = this.calcTotals(items, fees, +(quote.exchange_rate ?? 0), +(quote.profit_rate ?? 0));
    quote.rmb_total = totals.rmb_total;
    quote.usd_total = totals.usd_total;
    await manager.update(Quotation, quote.id, totals);
  }

  // 建/改报价引用的客户必须对当前用户可见(B062)：不可见与「不存在」同一响应(同 customer.service.assertVisible 口径)，
  // 否则无授权业务循环 POST {middlemanId:N} 就能按「不存在/成功」两种响应枚举出机密客户 id
  private async assertCustomerVisible(customerId: number, user: { id: number; role?: string } | undefined, label: string): Promise<void> {
    this.checkCustomerAccess(customerId, await this.customerService.visibleCustomerIds(user), label);
  }

  private checkCustomerAccess(customerId: number, visible: number[] | null, label: string) {
    if (visible !== null && !visible.map(Number).includes(+customerId)) {
      // 2026-09-21 Amanda 选了别人建的样衣（挂在她没被授权的 DATEX 下）建报价，原提示「客户 #31 不存在」让人摸不着头脑。
      // 改成说清出路；「不存在或未授权」并列，不向未授权者确认该客户存在（防枚举口径不变）
      throw new BadRequestException(`${label} #${customerId} 不存在或未授权给你：客户资料需主管在「客户管理」里授权后才能用于报价`);
    }
  }

  private async checkSampleCompany(sampleId?: number): Promise<void> {
    if (currentCompanyId() && sampleId && !await this.sampleRepo.existsBy({ id: sampleId, deleted: 0, ...sampleCompanyWhere() })) {
      throw new BadRequestException('请选择当前公司的样衣');
    }
  }

  async create(dto: CreateQuoteDto, createdBy: number, user?: { id: number; role?: string }): Promise<Quotation> {
    // 中间商可空（2026-08-04 反馈，同客户资料 #05）：直接客户没有中间商。
    // 但 quotation.customer_id 是 NOT NULL，单子总得挂客户 → 按 中间商 → 客户 → 最终买家 依次兜底
    // （与 2026-07-27 订单/样衣「中间商全链可空」同口径）。三者全无才拒绝。
    await this.checkSampleCompany(dto.sampleId);
    const middlemanId = dto.middlemanId ?? dto.customerId ?? dto.buyerId;
    if (!middlemanId) throw new BadRequestException('中间商与最终买家至少填一个');
    const middleman = await this.customerRepo.findOne({ where: { id: middlemanId, deleted: 0 } });
    if (!middleman) throw new BadRequestException(`客户 #${middlemanId} 不存在`);
    await this.assertCustomerVisible(middlemanId, user, '客户');
    let buyerName: string | undefined; let buyerNo: string | undefined;
    if (dto.buyerId) {
      const buyer = await this.customerRepo.findOne({ where: { id: dto.buyerId, deleted: 0 } });
      // 买家不存在原来是静默落一个悬空 buyer_id；要让「不可见」与「不存在」同响应，两者都得拒(与 update 同口径)
      if (!buyer) throw new BadRequestException(`最终买家客户 #${dto.buyerId} 不存在`);
      await this.assertCustomerVisible(dto.buyerId, user, '最终买家客户');
      buyerName = buyer.name; buyerNo = buyer.customer_no;
    }
    // 没有中间商时不要把买家名写进 middleman_name（列表「中间商」列会显示成买家，误导）
    const middlemanName = (dto.middlemanId ?? dto.customerId) ? middleman.name : undefined;
    const quote_no = await this.numbering.next(NUM_PREFIX.QUOTATION);
    const rate = dto.exchangeRate ?? 1;
    // 费用明细新建自动带 6 行
    const feeDtos: CreateQuoteFeeDto[] = dto.fees?.length
      ? dto.fees
      : DEFAULT_QUOTE_FEES.map((name, i) => ({ feeName: name, quoteUsage: 1, sortOrder: i }));

    return this.dataSource.transaction(async (manager) => {
      const quote = await manager.save(Quotation, manager.create(Quotation, {
        ...companyWhere(),
        quote_no, inquiry_date: dto.inquiryDate ?? today(), sample_id: dto.sampleId,
        customer_id: middlemanId, middleman_name: middlemanName,
        buyer_id: dto.buyerId, buyer_name: buyerName, buyer_no: buyerNo,
        style_no: dto.styleNo, middleman_contact: dto.middlemanContact,
        currency: dto.currency ?? 'USD', exchange_rate: rate,
        trade_country: dto.tradeCountry, settlement_method: dto.settlementMethod, price_terms: dto.priceTerms,
        salesperson: dto.salesperson, profit_rate: dto.profitRate ?? 0, quote_qty: dto.quoteQty,
        image1: dto.image1, image2: dto.image2, attachments: dto.attachments, total_remark: dto.totalRemark,
        status: QuoteStatus.DRAFT, created_by: createdBy, deleted: 0,
      }));
      const items = dto.items?.length ? this.buildItems(quote.id, dto.items, rate) : [];
      const fees = this.buildFees(quote.id, feeDtos, rate);
      if (items.length) await manager.save(QuotationItem, items);
      await manager.save(QuotationFee, fees);
      await this.persistTotals(manager, quote, items, fees);
      // #218 方向A：报价保存 → 回写关联样衣的材料供应商（样衣锁定则不动，响应里提示）
      const supplierSync = await this.syncSuppliersToSample(manager, quote, items, user);
      return Object.assign(quote, { supplierSync });
    });
  }

  async findAll(query: QueryQuoteDto, user?: { id: number; role?: string }, excludeVoid = false) {
    const {
      page = 1, size = 20, keyword, status, customer_id,
      quote_no, style_no, middleman_name, buyer_name, salesperson, inquiry_start, inquiry_end,
    } = query;
    // 客户机密行级过滤（设计稿 01：非授权用户在报价中不可见该客户）：
    // 中间商(customer_id)或最终买家(buyer_id)任一指向不可见客户 → 整单隐藏
    const visibleIds = await this.customerService.visibleCustomerIds(user);
    const secretCond: FindOptionsWhere<Quotation> = {};
    if (visibleIds !== null) {
      const set = visibleIds.length ? visibleIds.map(Number) : [0];
      Object.assign(secretCond, {
        customer_id: In(set),
        buyer_id: Raw((a) => `(${a} IS NULL OR ${a} IN (${set.join(',')}))`),
      });
    }
    // 查询参数 customer_id 必须与机密可见集求交集(H4):不可见客户 → 强制空结果(In([0])),绝不用原值覆盖 secretCond
    let customerCond: FindOptionsWhere<Quotation> = {};
    if (customer_id !== undefined) {
      const allowed = visibleIds === null || visibleIds.map(Number).includes(+customer_id);
      customerCond = { customer_id: allowed ? customer_id : In([0]) };
    }
    // 询价日期范围（起/止均含）
    const inquiryCond = inquiry_start && inquiry_end
      ? Between(inquiry_start, inquiry_end)
      : inquiry_start ? MoreThanOrEqual(inquiry_start)
      : inquiry_end ? LessThanOrEqual(inquiry_end)
      : undefined;
    // 高级筛选条件必须进 base：keyword 时 where 是 OR 数组，每个分支都要 AND 上这些条件
    const scope = query.scope === 'shared' ? { company_id: IsNull() } : sharedCompanyWhere();
    const base: FindOptionsWhere<Quotation> = {
      ...(query.scope === 'owned' ? companyWhere() : scope),
      deleted: 0,
      ...secretCond,
      ...(query.list_view && user && currentCompanyId() && { id: Raw(alias => `${query.list_view === 'hidden' ? '' : 'NOT '}EXISTS (SELECT 1 FROM quote_user_hidden h WHERE h.quote_id=${alias} AND h.user_id=:hiddenUser AND h.company_id=:hiddenCompany)`, { hiddenUser: user.id, hiddenCompany: currentCompanyId() }) }),
      ...(excludeVoid ? { status: Not(QuoteStatus.VOID) } : status !== undefined ? { status } : query.list_view === 'daily' && !keyword && !quote_no ? { status: Not(QuoteStatus.VOID) } : {}),
      ...customerCond,
      ...(quote_no && { quote_no: Like(`%${quote_no}%`) }),
      ...(style_no && { style_no: Like(`%${style_no}%`) }),
      ...(middleman_name && { middleman_name: Like(`%${middleman_name}%`) }),
      ...(buyer_name && { buyer_name: Like(`%${buyer_name}%`) }),
      ...(salesperson && { salesperson: Like(`%${salesperson}%`) }),
      ...(inquiryCond && { inquiry_date: inquiryCond }),
    };
    // 智能搜索：报价单号/中间商/最终买家/客户款号/业务员（设计稿 §B）
    const searchable = ['quote_no', 'middleman_name', 'buyer_name', 'style_no', 'salesperson'] as const;
    // 关键词分支与同名高级筛选要同时成立(B063)：原来 [f]: Like(keyword) 直接顶掉 base 里同名的高级筛选，
    // 「款号=A」+ 搜索框「B」会返回款号不是 A 的单据
    const advanced: Record<(typeof searchable)[number], string | undefined> = { quote_no, style_no, middleman_name, buyer_name, salesperson };
    const where: FindOptionsWhere<Quotation> | FindOptionsWhere<Quotation>[] = keyword
      ? searchable.map((f) => ({
        ...base,
        [f]: advanced[f] ? And(Like(`%${advanced[f]}%`), Like(`%${keyword}%`)) : Like(`%${keyword}%`),
      }))
      : base;

    const [items, total] = await this.quoteRepo.findAndCount({
      where, skip: (page - 1) * size, take: size, order: { id: 'DESC' },
    });
    return { items, total, page, size };
  }

  async findOne(id: number, user?: { id: number; role?: string }) {
    const quote = await this.quoteRepo.findOne({ where: { ...sharedCompanyWhere(), id, deleted: 0 } });
    if (!quote) throw new NotFoundException(`报价单 #${id} 不存在`);
    await this.assertVisible(quote, user);
    const [items, fees] = await Promise.all([
      this.itemRepo.find({ where: { quote_id: id }, order: { sort_order: 'ASC' } }),
      this.feeRepo.find({ where: { quote_id: id }, order: { sort_order: 'ASC' } }),
    ]);
    // 关联订单/被引用列表 + 草稿订单「占用中」软标记(P2#20/#23,ORD A8/A6)
    const relatedOrders = await this.orderService.listByQuote(id);
    const occupied_by_draft = relatedOrders.some((o) => o.status === 'DRAFT');
    // 行级标记(P2#20):耗用偏离样衣实测「已偏离样衣」/样衣未实测「单耗为预估」
    let outItems: any[] = items;
    if (quote.sample_id && (!currentCompanyId() || await this.sampleRepo.countBy({ id: quote.sample_id, deleted: 0, ...sampleCompanyWhere() }))) {
      const mats = await this.sampleMaterialRepo.find({
        where: { sample_id: quote.sample_id }, order: { sort_order: 'ASC', id: 'ASC' },
      });
      // 【同名多行按出现顺序一一对应】(2026-09-20 #144 EVA：「从样品直接生成的报价单，为什么会出现偏离提醒？」)
      // 原来是 name → 单条 的 Map，同名多行只留最后一条：样衣里「5号尼龙反装闭口cm葫芦头」两行(2条/1条)，
      // 报价照搬也是两行(2/1)，第一行 2 却被拿去和最后那条 1 比，于是数量明明一致却标「已偏离样衣」。
      // 与合同侧 linkOrderMaterials 同一口径：按出现顺序配对，样衣侧行数不够就不猜、不标。
      const byName = new Map<string, typeof mats>();
      for (const m of mats) {
        const k = String(m.item_name || '').trim();
        if (!k) continue;
        if (!byName.has(k)) byName.set(k, [] as typeof mats);
        byName.get(k)!.push(m);
      }
      const seen = new Map<string, number>();
      outItems = items.map((it) => {
        const k = String(it.item_name || '').trim();
        const list = byName.get(k);
        if (!list?.length) return it;
        const idx = seen.get(k) ?? 0;
        seen.set(k, idx + 1);
        const m = list[idx];
        if (!m) return it;
        const sampleUsage = m.actual_usage != null ? +m.actual_usage : (m.qty != null ? +m.qty : null);
        return {
          ...it,
          usage_is_estimate: m.actual_usage == null, // 样衣未实测→单耗为预估
          deviated_from_sample: sampleUsage != null && Math.abs(+it.quote_usage - sampleUsage) > 1e-6,
          sample_usage: sampleUsage,
        };
      });
    }
    return { ...quote, items: outItems, fees, related_orders: relatedOrders, occupied_by_draft };
  }

  // 机密可见性断言(H6):所有写操作与 findOne 同一防线——中间商/最终买家任一不可见 → 与「不存在」同响应(防探测,不抛 403 暴露存在性)
  private async assertVisible(quote: Quotation, user?: { id: number; role?: string }): Promise<void> {
    this.checkQuoteAccess(quote, await this.customerService.visibleCustomerIds(user));
  }

  canReadQuote(quote: Quotation, visibleIds: number[] | null) {
    if (visibleIds === null) return true;
    const allowed = new Set(visibleIds.map(Number));
    return (!quote.customer_id || allowed.has(+quote.customer_id)) && (!quote.buyer_id || allowed.has(+quote.buyer_id));
  }

  private checkQuoteAccess(quote: Quotation, visibleIds: number[] | null) {
    if (!this.canReadQuote(quote, visibleIds)) throw new NotFoundException(`报价单 #${quote.id} 不存在`);
  }

  async update(id: number, dto: UpdateQuoteDto, user?: { id: number; role?: string }): Promise<Quotation> {
    const visibleIds = await this.customerService.visibleCustomerIds(user);
    const saved = await this.dataSource.transaction(async manager => {
      const quote = await this.lockEditableQuote(manager, id, visibleIds);
      if (quote.company_id === null) {
        // 存量报价可能曾关联单一公司的样衣。沿用原值可保存其他资料，新关联须选共享样衣。
        if (dto.sampleId !== undefined && String(dto.sampleId) !== String(quote.sample_id)) {
          const sample = dto.sampleId == null ? null : await this.sampleForEdit(manager, quote, dto.sampleId);
          quote.sample_no = sample?.sample_no ?? null;
        }
      } else if (currentCompanyId() && dto.sampleId) {
        await this.sampleForEdit(manager, quote, dto.sampleId);
      }
      const map: Array<[keyof CreateQuoteDto, keyof Quotation]> = [
        ['inquiryDate', 'inquiry_date'], ['sampleId', 'sample_id'],
        ['styleNo', 'style_no'], ['middlemanContact', 'middleman_contact'], ['currency', 'currency'],
        ['exchangeRate', 'exchange_rate'], ['tradeCountry', 'trade_country'],
        ['settlementMethod', 'settlement_method'], ['priceTerms', 'price_terms'], ['salesperson', 'salesperson'],
        ['profitRate', 'profit_rate'], ['quoteQty', 'quote_qty'], ['image1', 'image1'], ['image2', 'image2'],
        ['attachments', 'attachments'], ['totalRemark', 'total_remark'],
      ];
      // 改值留痕(P2#21):汇率/利润率/数量 原值→新值
      const before = { exchange_rate: quote.exchange_rate, profit_rate: quote.profit_rate, quote_qty: quote.quote_qty };
      for (const [k, col] of map) if (dto[k] !== undefined) (quote as any)[col] = dto[k];
      // 客户变更联动刷新名称/编号快照（用户反馈：编辑页改了最终客户，列表仍显示旧名称——buyer_name 是快照列）
      if (dto.middlemanId !== undefined) {
        quote.customer_id = dto.middlemanId as any;
        if (dto.middlemanId) {
          const m = await manager.findOne(Customer, { where: { id: dto.middlemanId, deleted: 0 } });
          if (!m) throw new BadRequestException(`中间商客户 #${dto.middlemanId} 不存在`);
          this.checkCustomerAccess(dto.middlemanId, visibleIds, '中间商客户'); // B062
          quote.middleman_name = m.name;
        }
      }
      if (dto.buyerId !== undefined) {
        quote.buyer_id = (dto.buyerId ?? null) as any;
        if (dto.buyerId) {
          const b = await manager.findOne(Customer, { where: { id: dto.buyerId, deleted: 0 } });
          if (!b) throw new BadRequestException(`最终买家客户 #${dto.buyerId} 不存在`);
          this.checkCustomerAccess(dto.buyerId, visibleIds, '最终买家客户'); // B062
          quote.buyer_name = b.name;
          quote.buyer_no = b.customer_no;
        } else {
          quote.buyer_name = null as any;
          quote.buyer_no = null as any;
        }
      }
      // 编辑会重算金额:清除已有审批状态,避免「审批通过后改高金额再提交」绕过阈值校验
      quote.approval_status = ApprovalStatus.NONE;
      quote.content_updated_at = new Date(); // 内容级修改——下游订单「源报价已变更」标记依据(P2#20)
      const rate = +quote.exchange_rate;
      const rateChanged = dto.exchangeRate !== undefined && +before.exchange_rate !== rate;

      await manager.save(Quotation, quote);
      // 事务内一律走 manager(B084 同类)：用 this.xxxRepo 会再从连接池借一条连接，多人同时保存会互相等到超时
      let items: QuotationItem[] = await manager.find(QuotationItem, { where: { quote_id: id } });
      let fees: QuotationFee[] = await manager.find(QuotationFee, { where: { quote_id: id } });
      if (dto.items !== undefined) {
        await manager.delete(QuotationItem, { quote_id: id });
        items = this.buildItems(id, dto.items, rate);
        if (items.length) await manager.save(QuotationItem, items);
      } else if (rateChanged) {
        // 只改汇率不重发明细(B064)：旧明细的美金单价仍按旧汇率算，合计却按新汇率——PDF 上明细美金之和 ≠ 美金合计
        for (const it of items) {
          it.usd_price = rate > 0 ? r4((+it.rmb_price || 0) / rate) : (null as any);
          await manager.update(QuotationItem, it.id, { usd_price: it.usd_price });
        }
      }
      if (dto.fees !== undefined) {
        await manager.delete(QuotationFee, { quote_id: id });
        fees = this.buildFees(id, dto.fees, rate);
        if (fees.length) await manager.save(QuotationFee, fees);
      } else if (rateChanged) {
        for (const f of fees) {
          f.usd_price = rate > 0 ? r4((+f.rmb_price || 0) / rate) : (null as any);
          await manager.update(QuotationFee, f.id, { usd_price: f.usd_price });
        }
      }
      await this.persistTotals(manager, quote, items, fees);
      // #218 方向A：报价保存 → 回写关联样衣的材料供应商（样衣锁定则不动，响应里提示）
      const supplierSync = await this.syncSuppliersToSample(manager, quote, items, user);
      return { quote, before, supplierSync };
    });
    const { quote, before, supplierSync } = saved;
    await this.changeLog.record('QUOTE', id, (Object.keys(before) as Array<keyof typeof before>)
      .map(k => ({ field: k, old: before[k], new: quote[k] })), user?.id);
    return Object.assign(quote, { supplierSync });
  }

  private async sampleForEdit(manager: EntityManager, quote: Quotation, sampleId: number) {
    const shared = quote.company_id === null;
    const sample = await manager.findOne(SampleGarment, {
      where: { id: sampleId, deleted: 0, ...(shared ? { company_id: IsNull() } : sampleCompanyWhere()) },
    });
    if (!sample) throw new BadRequestException(shared ? '共享报价请选择历史共享样衣' : '请选择当前公司的样衣');
    return sample;
  }

  async lockForSampleImport(manager: EntityManager, id: number, visibleIds: number[] | null) {
    const quote = await this.lockQuote(manager, id, sharedCompanyWhere());
    this.checkQuoteAccess(quote, visibleIds);
    if (quote.status === QuoteStatus.VOID) throw new BadRequestException('报价已作废');
    return quote;
  }

  private async lockEditableQuote(manager: EntityManager, id: number, visibleIds: number[] | null) {
    // 只在资料编辑时接受共享原单。主管审批、删除和转单仍按各自的主体范围处理。
    const quote = await this.lockQuote(manager, id, sharedCompanyWhere());
    this.checkQuoteAccess(quote, visibleIds);
    if (!QUOTE_EDITABLE_STATUSES.includes(quote.status)) {
      throw new BadRequestException('只有草稿/客户调整状态的报价单可以编辑');
    }
    return quote;
  }

  // 从样衣导入：材料明细 → 报价明细（部位/品名/门幅/颜色/供应商/耗用），独立快照
  async importFromSample(id: number, sampleId: number, user?: { id: number; role?: string }): Promise<Quotation> {
    const visibleIds = await this.customerService.visibleCustomerIds(user);
    return this.dataSource.transaction(async manager => {
      const quote = await this.lockEditableQuote(manager, id, visibleIds);
      const sample = await this.sampleForEdit(manager, quote, sampleId);
      const materials = await manager.find(SampleMaterial, { where: { sample_id: sampleId }, order: { sort_order: 'ASC', id: 'ASC' } });
      const rate = +quote.exchange_rate;
      quote.sample_id = sampleId;
      quote.sample_no = sample.sample_no;
      if (!quote.style_no) quote.style_no = sample.style_no;
      // 图片随单继承(P3#33/TRI G1):样衣款图带到报价,已有不覆盖。
      // 样衣图片槽已改多值(图片+附件逗号分隔),报价单图取槽内【第一张图片】。
      const firstImg = (s?: string) => (s || '').split(',').map((x) => x.trim())
        .filter(Boolean).find((u) => /\.(png|jpe?g|webp|gif)$/i.test(u));
      if (!quote.image1 && firstImg(sample.image1)) quote.image1 = firstImg(sample.image1);
      if (!quote.image2 && (firstImg(sample.image2) || firstImg(sample.image3))) quote.image2 = firstImg(sample.image2) || firstImg(sample.image3);
      if (quote.company_id === null) quote.content_updated_at = new Date();
      quote.approval_status = ApprovalStatus.NONE; // 导入改金额:清审批,避免绕过阈值
      await manager.save(Quotation, quote);
      await manager.delete(QuotationItem, { quote_id: id });
      const items = this.buildItems(id, materials.map((m) => ({
        part: m.part, itemName: m.item_name, width: m.width, color: m.colors,
        supplier: m.supplier_name, sampleMaterialId: m.id != null ? Number(m.id) : undefined, // #218 保留来源行，供供应商双向同步
        unit: m.unit, quoteUsage: +m.actual_usage || +m.qty || 0, lossRate: 3,
        // 拉链三件套随材料一路带下去，别让版师在样衣上填的东西到报价就断了
        puller: m.puller, zipperTeeth: m.zipper_teeth, codeBand: m.code_band,
      } as CreateQuoteItemDto)), rate);
      if (items.length) await manager.save(QuotationItem, items);
      const fees = await manager.find(QuotationFee, { where: { quote_id: id } }); // 事务内走 manager(B084 同类)
      await this.persistTotals(manager, quote, items, fees);
      return quote;
    });
  }

  // 样衣材料修改→同步未成单报价（总览走查P1#11/TRI A5/ORD C8，已拍板）：
  // 按品名匹配保留议价（人民币单价/损耗率/单位/备注沿用原行），耗用/颜色/供应商等随样衣刷新；
  // 已成单(ORDERED)报价不动；金额变化清审批（同 importFromSample 语义）。
  // 传入 manager 时在调用方的事务里跑(B075)：样衣保存与报价同步同生共死，不再出现「样衣已改、报价改了一半、接口 500」
  async syncFromSample(sampleId: number, manager?: EntityManager): Promise<number> {
    // 只有在「从报价导入」中实际确认过的样衣与报价保留独立快照；浏览候选不建立关联。
    const where: FindOptionsWhere<Quotation> = {
      ...companyWhere(), sample_id: sampleId, deleted: 0,
      id: Raw(alias => `NOT EXISTS (SELECT 1 FROM sample_quote_source src WHERE src.quote_id = ${alias} AND src.sample_id = :sourceSample)`, { sourceSample: sampleId }),
    };
    const quotes = manager ? await manager.find(Quotation, { where }) : await this.quoteRepo.find({ where });
    const targets = quotes.filter((q) => q.status !== QuoteStatus.ORDERED);
    if (!targets.length) return 0;
    const matOpts = { where: { sample_id: sampleId }, order: { sort_order: 'ASC' as const, id: 'ASC' as const } };
    const materials = manager
      ? await manager.find(SampleMaterial, matOpts)
      : await this.sampleMaterialRepo.find(matOpts);
    const run = async (m: EntityManager) => {
      for (const quote of targets) await this.syncOneQuote(m, quote, materials);
    };
    if (manager) await run(manager);
    else await this.dataSource.transaction(run);
    return targets.length;
  }

  private async syncOneQuote(manager: EntityManager, quote: Quotation, materials: SampleMaterial[]): Promise<void> {
    const rate = +quote.exchange_rate;
    const oldItems = await manager.find(QuotationItem, { where: { quote_id: quote.id }, order: { sort_order: 'ASC', id: 'ASC' } });
    // 【同名多行按出现顺序一一对应】(B016，与 findOne 的 #144 修法同一范式)：原来 name→单条 Map 只留最后一条，
    // 样衣两行同名拉链、版师改实耗触发同步后，报价第一行拿到的是最后一行的 rmb_price/loss_rate/unit/remark，谈好的价被覆盖。
    // 样衣侧第 N 个同名行配报价侧第 N 个同名行；报价侧不够就当新行(不继承议价)。
    const byName = new Map<string, QuotationItem[]>();
    for (const i of oldItems) {
      const k = String(i.item_name || '').trim();
      if (!k) continue;
      if (!byName.has(k)) byName.set(k, []);
      byName.get(k)!.push(i);
    }
    const seen = new Map<string, number>();
    const matched = new Set<QuotationItem>();
    // 【三处数据丢失修复】（2026-09-22 真库往返测试发现，批次前的代码就是这样）：
    // 只是把样衣打开原样保存，约 50 张关联报价的明细被改——①样衣没填用量时报价用量被写成 0、金额归零；
    // ②报价里单独加的行（如客人要求加的拉链）被整行删掉；③报价行上的拉链三件套被清空。
    // 修法只「多保留数据」，不改同步本身的口径：样衣有实耗用实耗、有预估用预估（与原来一致），
    // 两者都没有时保留报价原用量；配不上样衣行的报价行原样留在后面；三件套沿用报价行上的值。
    const synced: CreateQuoteItemDto[] = materials.map((m) => {
      const k = String(m.item_name || '').trim();
      const idx = seen.get(k) ?? 0;
      seen.set(k, idx + 1);
      const old = k ? byName.get(k)?.[idx] : undefined;
      if (old) matched.add(old);
      const sampleUsage = +m.actual_usage > 0 ? +m.actual_usage : (+m.qty > 0 ? +m.qty : null);
      return {
        part: m.part, itemName: m.item_name, width: m.width, color: m.colors,
        // #218：QUOTED（已报价）是发给客户的历史快照——材料同步保留其它字段，但供应商不覆盖
        // （供应商的双向同步只允许 DRAFT/ADJUSTING，见 syncSupplierFromSample）。
        supplier: quote.status === QuoteStatus.QUOTED ? old?.supplier : m.supplier_name,
        sampleMaterialId: m.id != null ? Number(m.id) : undefined,
        quoteUsage: sampleUsage ?? (old ? +old.quote_usage : 0),
        rmbPrice: old ? +old.rmb_price : undefined,
        lossRate: old != null ? +old.loss_rate : 3,
        unit: old?.unit, remark: old?.remark,
        puller: old?.puller ?? undefined, zipperTeeth: old?.zipper_teeth ?? undefined, codeBand: old?.code_band ?? undefined,
      } as CreateQuoteItemDto;
    });
    const quoteOnly: CreateQuoteItemDto[] = oldItems.filter((i) => !matched.has(i)).map((i) => ({
      part: i.part, itemName: i.item_name, width: i.width, color: i.color, supplier: i.supplier,
      sampleMaterialId: i.sample_material_id != null ? Number(i.sample_material_id) : undefined,
      quoteUsage: i.quote_usage as any, rmbPrice: i.rmb_price as any, lossRate: i.loss_rate != null ? +i.loss_rate : 3,
      unit: i.unit, remark: i.remark,
      puller: i.puller ?? undefined, zipperTeeth: i.zipper_teeth ?? undefined, codeBand: i.code_band ?? undefined,
    } as CreateQuoteItemDto));
    const items = this.buildItems(quote.id, [...synced, ...quoteOnly], rate);
    // 没有任何变化就一行都不写：拍板口径是「金额变化才清审批」，原来每次保存样衣都清审批、整表重建
    const sig = (r: any) => [r.item_name, r.part, r.width, r.color, r.supplier, r.unit, r.remark, r.puller, r.zipper_teeth, r.code_band]
      .map((v) => String(v ?? '')).concat([r.quote_usage, r.rmb_price, r.loss_rate].map((v) => (v == null || v === '' ? '' : String(+v)))).join('|');
    if (items.length === oldItems.length && items.every((it, i) => sig(it) === sig(oldItems[i]))) return;
    await manager.delete(QuotationItem, { quote_id: quote.id });
    if (items.length) await manager.save(QuotationItem, items);
    const fees = await manager.find(QuotationFee, { where: { quote_id: quote.id } });
    quote.approval_status = ApprovalStatus.NONE;
    await manager.save(Quotation, quote);
    await this.persistTotals(manager, quote, items, fees);
  }

  /**
   * #218 方向A（报价保存 → 样衣）：把报价明细的供应商回写到关联样衣的材料行。
   *
   * 状态锁：样衣仅在 PENDING/SAMPLING（SAMPLE_EDITABLE_STATUSES）可改；寄样/完成/成单等锁定态
   * 一律不写，返回 { sampleLocked: true, synced: 0 } 由前端轻提示「报价已保存；关联样衣已锁定，未回写样衣供应商」，
   * 不报错、不改历史数据。未关联样衣 / 样衣不在当前主体 / 调用者没有样衣编辑权时不做任何事（不返回该字段）。
   *
   * 匹配规则：quotation_item.sample_material_id 精确匹配；历史数据没有该键时降级「品名+部位」唯一匹配，
   * 不唯一就跳过——同名多行的材料宁可不同步，也不猜错行把别人的供应商改掉。
   *
   * 回写内容：sample_material.supplier_name + 用工厂档案（名称/编号精确匹配）解析出的 supplier_id；
   * 档案里匹配不到时只写名称并把旧 supplier_id 清空（留着旧 id 会指向另一家工厂）。
   */
  private async syncSuppliersToSample(
    manager: EntityManager,
    quote: Quotation,
    items: QuotationItem[],
    user?: { id: number; role?: string },
  ): Promise<{ sampleLocked: boolean; synced: number } | undefined> {
    const sampleId = Number(quote.sample_id ?? 0);
    if (!sampleId) return undefined;
    // 样衣编辑端点 @Roles(ADMIN, BUSINESS)；报价编辑也是同一档，其余角色（脚本直调）不回写
    if (user?.role && ![UserRole.ADMIN, UserRole.BUSINESS].includes(user.role as UserRole)) return undefined;
    const sample = await manager.findOne(SampleGarment, {
      where: { id: sampleId, deleted: 0, ...sampleCompanyWhere() },
    });
    if (!sample) return undefined;
    if (!SAMPLE_EDITABLE_STATUSES.includes(sample.status)) return { sampleLocked: true, synced: 0 };
    const materials = await manager.find(SampleMaterial, {
      where: { sample_id: sampleId }, order: { sort_order: 'ASC', id: 'ASC' },
    });
    if (!materials.length) return { sampleLocked: false, synced: 0 };
    const byId = new Map<number, SampleMaterial>();
    const byKey = new Map<string, SampleMaterial[]>();
    for (const m of materials) {
      byId.set(Number(m.id), m);
      const key = itemKey(m.item_name, m.part);
      byKey.set(key, [...(byKey.get(key) ?? []), m]);
    }
    const changes = new Map<number, { supplier_name: string; supplier_id: number | null }>();
    // 同一张报价里供应商名通常只有几家，按名字缓存档案查询，避免逐行查工厂表
    const factoryCache = new Map<string, number | null>();
    for (const item of items) {
      const supplier = normText(item.supplier);
      if (!supplier) continue; // 报价行没填供应商 → 不回写，更不清空样衣已有供应商
      let target: SampleMaterial | undefined;
      if (item.sample_material_id) target = byId.get(Number(item.sample_material_id));
      if (!target) {
        const candidates = byKey.get(itemKey(item.item_name, item.part));
        if (!candidates || candidates.length !== 1) continue; // 不唯一：跳过不猜
        target = candidates[0];
      }
      // 名称已一致且已有 supplier_id：无需写库；名称一致但缺 id 时补写 id
      if (normText(target.supplier_name) === supplier && target.supplier_id != null) continue;
      if (!factoryCache.has(supplier)) factoryCache.set(supplier, await this.matchSupplierFactoryId(manager, supplier));
      changes.set(Number(target.id), { supplier_name: supplier, supplier_id: factoryCache.get(supplier)! });
    }
    for (const [id, patch] of changes) await manager.update(SampleMaterial, { id }, patch);
    return { sampleLocked: false, synced: changes.size };
  }

  /** 供应商名称 → 工厂档案 id：按名称/工厂编号/展示编号精确匹配；匹配不到返回 null（只写名称）。 */
  private async matchSupplierFactoryId(manager: EntityManager, supplier: string): Promise<number | null> {
    const rows: Array<{ id: any }> = await manager.query(
      `SELECT id FROM factory WHERE deleted = 0 AND (name = ? OR factory_no = ? OR display_no = ?)
        ORDER BY (name = ?) DESC, id ASC LIMIT 1`,
      [supplier, supplier, supplier, supplier],
    );
    return rows?.length ? Number(rows[0].id) : null;
  }

  /**
   * #218/#215 方向B（样衣保存 → 草稿报价）：样衣材料供应商变更后，把引用该样衣的
   * **可编辑报价**（QUOTE_EDITABLE_STATUSES = DRAFT/ADJUSTING）明细行的 supplier 刷新成样衣当前供应商。
   *
   * QUOTED（已报价）/ORDERED（已成单）报价是历史快照：where 里只取 DRAFT/ADJUSTING，绝不静默覆盖。
   * 匹配 sample_material_id 精确 → 降级「品名+部位」唯一匹配（不唯一跳过）；降级命中的行顺手补上
   * sample_material_id，修复样衣材料行重建后留下的断链。返回被更新的报价单数量（供前端提示）。
   */
  async syncSupplierFromSample(sampleId: number, manager?: EntityManager): Promise<number> {
    const where: FindOptionsWhere<Quotation> = {
      ...sharedCompanyWhere(), sample_id: sampleId, deleted: 0,
      status: In([QuoteStatus.DRAFT, QuoteStatus.ADJUSTING]),
    };
    const quotes: Quotation[] = manager ? await manager.find(Quotation, { where }) : await this.quoteRepo.find({ where });
    if (!quotes.length) return 0;
    const matOpts = { where: { sample_id: sampleId }, order: { sort_order: 'ASC' as const, id: 'ASC' as const } };
    const materials: SampleMaterial[] = manager
      ? await manager.find(SampleMaterial, matOpts)
      : await this.sampleMaterialRepo.find(matOpts);
    if (!materials.length) return 0;
    const byId = new Map<number, SampleMaterial>();
    const byKey = new Map<string, SampleMaterial[]>();
    for (const m of materials) {
      byId.set(Number(m.id), m);
      const key = itemKey(m.item_name, m.part);
      byKey.set(key, [...(byKey.get(key) ?? []), m]);
    }
    const run = async (m: EntityManager) => {
      let synced = 0;
      for (const quote of quotes) {
        const items: QuotationItem[] = await m.find(QuotationItem, { where: { quote_id: quote.id } });
        let changed = 0;
        for (const item of items) {
          let target: SampleMaterial | undefined;
          let fromFallback = false;
          if (item.sample_material_id) target = byId.get(Number(item.sample_material_id));
          if (!target) {
            const candidates = byKey.get(itemKey(item.item_name, item.part));
            if (!candidates || candidates.length !== 1) continue; // 不唯一：跳过不猜
            target = candidates[0];
            fromFallback = true;
          }
          const nextSupplier = normText(target.supplier_name) || null;
          const patch: Partial<QuotationItem> = {};
          if (normText(item.supplier) !== normText(nextSupplier)) patch.supplier = nextSupplier as any;
          if (fromFallback && Number(item.sample_material_id ?? 0) !== Number(target.id)) patch.sample_material_id = Number(target.id);
          if (!Object.keys(patch).length) continue;
          await m.update(QuotationItem, { id: item.id }, patch);
          changed++;
        }
        if (changed) synced++;
      }
      return synced;
    };
    return manager ? run(manager) : this.dataSource.transaction(run);
  }

  // 保存/发出报价：草稿 → 已报价
  async submitQuote(id: number, user?: { id: number; role?: string }): Promise<Quotation> {
    const quote = await this.quoteRepo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!quote) throw new NotFoundException(`报价单 #${id} 不存在`);
    await this.assertVisible(quote, user);
    if (![QuoteStatus.DRAFT, QuoteStatus.ADJUSTING].includes(quote.status)) {
      throw new BadRequestException('只有草稿/客户调整状态可发出报价');
    }
    // 金额阈值审批：报价合计超阈值需主管审批后方可发出（设计稿 审批矩阵，阈值可配）
    // 利润率下限审批(P3#42/qc D8;系统参数 quote.min_profit_rate,默认0=不启用)
    if (quote.approval_status !== ApprovalStatus.APPROVED) {
      const threshold = await this.config.getNumber(APPROVAL_THRESHOLD_KEYS.QUOTE);
      const minProfit = await this.config.getNumber('quote.min_profit_rate', 0);
      const reasons: string[] = [];
      if (threshold > 0 && +quote.rmb_total > threshold) reasons.push(`报价金额 ${quote.rmb_total} 超过审批阈值 ${threshold}`);
      if (minProfit > 0 && +(quote.profit_rate ?? 0) < minProfit) {
        reasons.push(`利润率 ${quote.profit_rate ?? 0}% 低于下限 ${minProfit}%`);
      }
      if (reasons.length) {
        if (quote.approval_status !== ApprovalStatus.PENDING) {
          await this.guardedQuoteUpdate(quote,{ approval_status: ApprovalStatus.PENDING });
        }
        throw new BadRequestException(`${reasons.join('；')}，需主管审批后方可发出报价`);
      }
    }
    return this.guardedQuoteUpdate(quote,{status:QuoteStatus.QUOTED});
  }

  // 主管审批（超阈值报价）：待审批 → 已审批，放行报价
  async approveQuote(id: number, approverId: number, user?: { id: number; role?: string }): Promise<Quotation> {
    const quote = await this.quoteRepo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!quote) throw new NotFoundException(`报价单 #${id} 不存在`);
    await this.assertVisible(quote, user); // 同为写操作，与 H6 其他端点同一防线
    if (quote.approval_status !== ApprovalStatus.PENDING) {
      throw new BadRequestException('该报价无待审批项（未超阈值或已审批）');
    }
    if (quote.status === QuoteStatus.VOID) throw new BadRequestException('该报价已作废');
    return this.guardedQuoteUpdate(quote,{approval_status:ApprovalStatus.APPROVED,approved_by:approverId,approved_at:new Date()});
  }

  private async guardedQuoteUpdate(quote: Quotation, patch: Partial<Quotation>) {
    const result = await this.quoteRepo.update({ ...companyWhere(), id:quote.id, deleted:0, status:quote.status, approval_status:quote.approval_status }, patch as any);
    if (!result.affected) throw new BadRequestException('报价状态已改变，请刷新后办理');
    return Object.assign(quote,patch);
  }

  // 状态流转统一在事务内加行锁后再判断再写(B065，同 payment.service markPaid 范式)：
  // 原来「先查后 save」无锁，两人(或双击)同时操作同一张单都能过状态判断，后写的把先写的字段(含 approval_status)盖回去
  private async lockQuote(manager: EntityManager, id: number, scope: FindOptionsWhere<Quotation> = companyWhere()): Promise<Quotation> {
    const quote = await manager.findOne(Quotation, { where: { ...scope, id, deleted: 0 }, lock: { mode: 'pessimistic_write' } });
    if (!quote) throw new NotFoundException(`报价单 #${id} 不存在`);
    return quote;
  }

  // 客户调整：已报价 → 客户调整
  async voidCopy(id: number, restore: boolean, reason: string, user: {id:number; role?:string}) {
    if (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 240) throw new BadRequestException('请填写作废或恢复依据（最多240字）');
    return this.dataSource.transaction(async manager => {
      const quote = await this.lockQuote(manager, id);
      await this.assertVisible(quote, user);
      const from = restore ? QuoteStatus.VOID : QuoteStatus.ADJUSTING;
      if (quote.status !== from) throw new BadRequestException('报价状态已改变，请刷新后办理');
      const [linked] = await manager.query('SELECT o.id FROM order_main o WHERE o.quote_id=? AND (o.deleted=0 OR EXISTS (SELECT 1 FROM contract c WHERE c.order_id=o.id AND c.deleted=0)) LIMIT 1', [id]);
      if (linked) throw new BadRequestException('报价已关联订单或合同，请保留原单');
      quote.status = restore ? QuoteStatus.ADJUSTING : QuoteStatus.VOID;
      await manager.save(Quotation, quote);
      await manager.query('INSERT INTO change_log (biz_type,biz_id,field,old_value,new_value,operator_id) VALUES (?,?,?,?,?,?)',
        ['QUOTE', id, '副本归档', from, (restore ? '恢复：' : '作废：') + reason.trim(), user.id]);
      return quote;
    });
  }

  async quoteLinks(id: number, user: {id:number; role?:string}) {
    const quote = await this.quoteRepo.findOne({where:{...sharedCompanyWhere(), id, deleted:0}});
    if (!quote) throw new NotFoundException('报价不存在');
    await this.assertVisible(quote, user);
    return this.dataSource.query(`SELECT o.id order_id,o.order_no,c.id contract_id,c.contract_no FROM order_main o LEFT JOIN contract c ON c.order_id=o.id AND c.deleted=0${companySql('c')} WHERE o.quote_id=? AND o.deleted=0${companySql('o')} ORDER BY o.id,c.id`, [id]);
  }

  async personalList(id:number, hide:boolean, user:{id:number;role?:string}) {
    const active=currentCompanyId();
    if (!active) throw new BadRequestException('请先选择公司');
    const links=await this.quoteLinks(id,user);
    if (hide && !links.length && !await this.quoteRepo.countBy({id,deleted:0,status:QuoteStatus.ORDERED,...sharedCompanyWhere()})) throw new BadRequestException('该报价尚未成单');
    if(hide) await this.dataSource.query('INSERT IGNORE INTO quote_user_hidden (quote_id,company_id,user_id) VALUES (?,?,?)',[id,active,user.id]);
    else await this.dataSource.query('DELETE FROM quote_user_hidden WHERE quote_id=? AND company_id=? AND user_id=?',[id,active,user.id]);
    return {hidden:hide};
  }

  async adjust(id: number, user?: { id: number; role?: string }): Promise<Quotation> {
    const pre = await this.quoteRepo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!pre) throw new NotFoundException(`报价单 #${id} 不存在`);
    await this.assertVisible(pre, user); // 可见性走事务外(查的是客户授权表)，事务里只留锁行+改状态
    return this.dataSource.transaction(async (manager) => {
      const quote = await this.lockQuote(manager, id);
      if (quote.status !== QuoteStatus.QUOTED) {
        throw new BadRequestException('只有已报价状态可转客户调整');
      }
      quote.status = QuoteStatus.ADJUSTING;
      return manager.save(Quotation, quote);
    });
  }

  // 撤回调整（用户反馈）：已报价→客户调整；已成单→关联订单全为草稿时随报价一并软删后回客户调整；
  // 有已下单/已生成合同等非草稿订单则报出单号拦截（可先在订单管理中「撤回」回草稿后再来）。重新发出须重走阈值审批。
  async revert(id: number, user: { id: number; role?: string }): Promise<Quotation> {
    const pre = await this.quoteRepo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!pre) throw new NotFoundException(`报价单 #${id} 不存在`);
    await this.assertVisible(pre, user);
    return this.dataSource.transaction('READ COMMITTED', async (manager) => {
      const quote = await this.lockQuote(manager, id);
      if (quote.status === QuoteStatus.QUOTED) {
        quote.status = QuoteStatus.ADJUSTING;
        quote.approval_status = ApprovalStatus.NONE;
        return manager.save(Quotation, quote);
      }
      if (quote.status !== QuoteStatus.ORDERED) {
        throw new BadRequestException('只有已报价/已成单状态可撤回调整');
      }
      const orders = await manager.find(OrderMain, { where: { ...companyWhere(), quote_id: id, deleted: 0 }, order: { id: 'ASC' } });
      const nonDraft = orders.filter((o) => o.status !== OrderStatus.DRAFT);
      if (nonDraft.length) {
        throw new BadRequestException(
          `关联订单 ${nonDraft.map((o) => o.order_no).join('、')} 已下单或已生成合同——请先在订单管理中「撤回」回草稿后再撤回报价`,
        );
      }
      for (const order of orders) await this.orderService.removeDraft(manager, order.id, user, id);
      quote.status = QuoteStatus.ADJUSTING;
      quote.approval_status = ApprovalStatus.NONE;
      return manager.save(Quotation, quote);
    });
  }

  // 转销售合同：已报价/客户调整 → 已成单；关联样衣自动置已成单（B1）；并自动生成订单草稿（含报价明细导入）
  async toContract(id: number, userId: number, user?: { id: number; role?: string }) {
    const quote = await this.quoteRepo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!quote) throw new NotFoundException(`报价单 #${id} 不存在`);
    await this.assertVisible(quote, user);
    if (![QuoteStatus.QUOTED, QuoteStatus.ADJUSTING].includes(quote.status)) {
      throw new BadRequestException('只有已报价/客户调整状态才可转销售合同');
    }
    // L4:先建订单+导入报价材料,全部成功后才在单个事务内翻转已成单/联动样衣;
    // 中途失败报价保持原状态可整体重试,杜绝「报价已成单但订单缺失且无法重试」
    // 自动建订单：create 必填仅 customer_id/qty_total；customer_po 暂无客户 PO，用报价单号占位（订单草稿可改）
    const order = await this.orderService.create({
      quote_id: id,
      customer_id: quote.customer_id,
      customer_po: quote.quote_no,
      style_no: quote.style_no ?? undefined,
      buyer_id: quote.buyer_id ?? undefined,
      salesperson: quote.salesperson ?? undefined,
      currency: quote.currency ?? undefined,
      // 报价数量不导入订单(总览走查P1#12/ORD A2 决议):留空强制在尺码矩阵补录,矩阵合计回填大货总数
      qty_total: 0,
    } as CreateOrderDto, userId);
    try {
      // 报价明细 → 订单材料明细（快照；importFromQuote 会带出中间商/买家等基础字段）
      await this.orderService.importFromQuote(order.id, id);
      // 状态变更+关联样衣联动同一事务（原来与建单分属多事务,现已收敛为收尾单事务）
      const saved = await this.dataSource.transaction(async (manager) => {
        // 并发守卫(B017)：上面的状态检查在事务外，连点/两人同时点都能过、各建一张订单。
        // 翻状态前锁行重查：只放行第一个；后到的在这里报错，走下面的补偿删掉自己刚建的草稿订单
        const fresh = await this.lockQuote(manager, id);
        if (![QuoteStatus.QUOTED, QuoteStatus.ADJUSTING].includes(fresh.status)) {
          throw new BadRequestException('该报价已被转为销售合同（或状态已变化），请刷新后查看');
        }
        fresh.status = QuoteStatus.ORDERED;
        const s = await manager.save(Quotation, fresh);
        if (fresh.sample_id) {
          await manager.update(SampleGarment, { ...sampleCompanyWhere(), id: fresh.sample_id, deleted: 0 }, { status: SampleStatus.ORDERED });
        }
        return s;
      });
      return { ...saved, order_id: order.id, order_no: order.order_no };
    } catch (e) {
      // 补偿:后续步骤失败则删除刚建的草稿订单,报价仍原状态,可整体重试
      // 补偿本身失败要留日志(B133)：原来 .catch(()=>{}) 吞掉，孤儿订单占着报价、业务重试报「已有订单」却查不到原因
      await this.orderService.remove(order.id, { id: userId, role: UserRole.BUSINESS }).catch((err: any) => this.logger.error(
        `转销售合同补偿失败：报价 #${id} 自动建的草稿订单 #${order.id}(${order.order_no}) 未能删除，需人工处理：${err?.message ?? err}`,
      ));
      throw e;
    }
  }

  // 报价历史导入(P3#43/TRI J2):历史报价批量入库(仅主表要点:款号/客户/币种/汇率/合计),
  // 状态默认 QUOTED;客户按名精确匹配
  async importBatch(rows: Array<Record<string, any>>, createdBy: number) {
    const failures: Array<{ row: number; reason: string }> = [];
    let ok = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      try {
        if (!r.customer_name) throw new Error('缺客户名称');
        const [cust] = await this.dataSource.query(
          'SELECT id, name FROM customer WHERE name = ? AND deleted = 0 LIMIT 1', [String(r.customer_name).trim()]);
        if (!cust) throw new Error(`客户「${r.customer_name}」不存在(先在基础资料建档)`);
        // exchange_rate 列 NOT NULL DEFAULT 1(B066)：空汇率原来写 null → 严格模式报错被 catch 成「未知错误」整行丢弃；
        // 空则落默认 1，填了但不是正数就明说原因
        const rateRaw = r.exchange_rate;
        const rate = rateRaw == null || rateRaw === '' ? 1 : +rateRaw;
        if (!Number.isFinite(rate) || rate <= 0) throw new Error(`汇率「${rateRaw}」不是有效的正数`);
        const quote_no = await this.numbering.next(NUM_PREFIX.QUOTATION);
        await this.quoteRepo.save(this.quoteRepo.create({
          ...companyWhere(),
          quote_no,
          customer_id: +cust.id,
          middleman_name: cust.name,
          style_no: r.style_no ? String(r.style_no) : null,
          inquiry_date: r.inquiry_date || null,
          currency: r.currency ? String(r.currency).toUpperCase() : 'USD',
          exchange_rate: rate,
          quote_qty: +r.quote_qty || 0,
          rmb_total: r.rmb_total != null && r.rmb_total !== '' ? +r.rmb_total : null,
          usd_total: r.usd_total != null && r.usd_total !== '' ? +r.usd_total : null,
          salesperson: r.salesperson ? String(r.salesperson) : null,
          total_remark: r.remark ? String(r.remark) : '历史迁移导入',
          status: QuoteStatus.QUOTED,
          created_by: createdBy,
          deleted: 0,
        } as any) as any);
        ok++;
      } catch (e: any) {
        failures.push({ row: i + 1, reason: e?.message ?? '未知错误' });
      }
    }
    return { ok, fail: failures.length, failures };
  }

  // 复制：withItems=true 含明细/费用；false 仅复制基本信息（设计稿：复制可选是否带明细）
  async copy(id: number, createdBy: number, withItems = true, user?: { id: number; role?: string }): Promise<Quotation> {
    const src = await this.findOne(id, user); // findOne 内含机密可见性 404 防探测(H6)
    // 原报价保留历史快照。已删除或属另一家公司的样衣不作为新报价的关联来源。
    const keepSample = !currentCompanyId() || !src.sample_id || src.company_id !== null
      || await this.sampleRepo.existsBy({ ...sampleCompanyWhere(), id: src.sample_id, deleted: 0 });
    const quote_no = await this.numbering.next(NUM_PREFIX.QUOTATION);
    const rate = +src.exchange_rate;
    return this.dataSource.transaction(async (manager) => {
      const quote = await manager.save(Quotation, manager.create(Quotation, {
        ...companyWhere(),
        quote_no, inquiry_date: today(), sample_id: keepSample ? src.sample_id : undefined, sample_no: keepSample ? src.sample_no : undefined,
        customer_id: src.customer_id, middleman_name: src.middleman_name, buyer_id: src.buyer_id,
        buyer_name: src.buyer_name, buyer_no: src.buyer_no, style_no: src.style_no,
        middleman_contact: src.middleman_contact,
        currency: src.currency, exchange_rate: src.exchange_rate, trade_country: src.trade_country,
        settlement_method: src.settlement_method, price_terms: src.price_terms, salesperson: src.salesperson,
        profit_rate: src.profit_rate, quote_qty: src.quote_qty,
        image1: src.image1, image2: src.image2, attachments: src.attachments, total_remark: src.total_remark,
        status: QuoteStatus.DRAFT,
        created_by: createdBy, deleted: 0,
      }));
      const items = (withItems ? src.items ?? [] : []).map((it: any, idx: number) => manager.create(QuotationItem, {
        quote_id: quote.id, sort_order: idx, part: it.part, item_name: it.item_name, width: it.width,
        // 拉链三件套一并复制(B067)：buildItems 写了这三列，复制却漏了，复制出的报价转订单/生成合同后拉头/拉齿/码带空白
        puller: it.puller ?? null, zipper_teeth: it.zipper_teeth ?? null, code_band: it.code_band ?? null,
        color: it.color, supplier: it.supplier, unit: it.unit, quote_usage: it.quote_usage,
        rmb_price: it.rmb_price, usd_price: it.usd_price, loss_rate: it.loss_rate, loss_amount: it.loss_amount, remark: it.remark,
      }));
      const fees = (withItems ? src.fees ?? [] : []).map((f: any, idx: number) => manager.create(QuotationFee, {
        quote_id: quote.id, sort_order: idx, fee_name: f.fee_name, rmb_price: f.rmb_price, usd_price: f.usd_price, quote_usage: f.quote_usage,
      }));
      if (items.length) await manager.save(QuotationItem, items);
      if (fees.length) await manager.save(QuotationFee, fees);
      await this.persistTotals(manager, quote, items, fees);
      return quote;
    });
  }

  /**
   * #219（需求变更）：历史共享报价直接「归属本公司」。
   * - 行锁校验仍为共享（company_id IS NULL）且未删除；
   * - 下游订单已归属其他公司 → 拒绝并引导使用「复制为本公司报价」（避免把别家订单挂在没有归属的报价上）；
   * - 通过后只改主体归属，保留原单号/原内容/原关联共享样衣，原单立即可以发出报价、转销售合同；
   * - 主体归属写入 change_log 留痕（与「修改公司主体」同一张审计表）。
   */
  async claimCompany(id: number, user?: { id: number; role?: string }): Promise<{ id: number; quote_no: string; company_id: number; company_name: string }> {
    const companyId = currentCompanyId();
    if (!companyId) throw new BadRequestException('请先选择当前公司主体');
    const quote = await this.quoteRepo.findOne({ where: { id, deleted: 0 } });
    if (!quote) throw new NotFoundException(`报价单 #${id} 不存在`);
    // 机密客户行级授权：不可见与「不存在」同响应（防探测）
    await this.assertVisible(quote, user);
    return this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(Quotation, { where: { id, deleted: 0 }, lock: { mode: 'pessimistic_write' } });
      if (!locked) throw new NotFoundException(`报价单 #${id} 不存在`);
      if (locked.company_id !== null) throw new BadRequestException('该报价已归属公司，无需重复归属');
      const orders = await manager.find(OrderMain, { where: { quote_id: id, deleted: 0 } });
      const foreignOrder = orders.find((o) => o.company_id != null && Number(o.company_id) !== Number(companyId));
      if (foreignOrder) {
        throw new BadRequestException('该历史共享报价已被其他公司订单引用，请使用「复制为本公司报价」');
      }
      const rows: any[] = await manager.query('SELECT name FROM company_profile WHERE id=? LIMIT 1', [companyId]);
      const companyName: string = rows?.[0]?.name ?? `#${companyId}`;
      locked.company_id = companyId;
      await manager.save(Quotation, locked);
      await manager.query(
        'INSERT INTO change_log (biz_type,biz_id,field,old_value,new_value,operator_id) VALUES (?,?,?,?,?,?)',
        ['QUOTE', id, 'company_id', '历史共享', `归属${companyName}`, user?.id ?? null],
      );
      return { id: locked.id, quote_no: locked.quote_no, company_id: locked.company_id, company_name: companyName };
    });
  }

  async remove(id: number, user?: { id: number; role?: string }): Promise<void> {
    const quote = await this.quoteRepo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!quote) throw new NotFoundException(`报价单 #${id} 不存在`);
    await this.assertVisible(quote, user);
    if (quote.status !== QuoteStatus.DRAFT) {
      throw new BadRequestException('只有草稿状态的报价单可以删除');
    }
    quote.deleted = 1;
    await this.quoteRepo.save(quote);
  }

  static calcLossAmount = calcLossAmount;
}
