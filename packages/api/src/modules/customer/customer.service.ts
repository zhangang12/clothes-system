import {
  Injectable, NotFoundException, BadRequestException, ConflictException, ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, FindOptionsWhere, Like, Not, In, And, Between, MoreThanOrEqual, LessThanOrEqual, DataSource } from 'typeorm';
import { Customer } from './customer.entity';
import { CustomerGrant } from './customer-grant.entity';
import { CustomerContact } from './customer-contact.entity';
import { CustomerBank } from './customer-bank.entity';
import { CustomerExpress } from './customer-express.entity';
import { OrderMain } from '../order/order-main.entity';
import { Quotation } from '../quote/quotation.entity';
import { SampleGarment } from '../sample/sample-garment.entity';
import { OrderStatus, CustomerType, isAdminRole } from '@i9/types';
import { NumberingService, NUM_PREFIX } from '../../common/services/numbering.service';
import { todayLocal, dateColToStr } from '../../common/utils/local-date';
import { CreateCustomerDto } from './dto/create-customer.dto';
import { QueryCustomerDto } from './dto/query-customer.dto';
import { SavePoMappingDto, PO_FIELDS } from './dto/po-mapping.dto';

/**
 * 在 middlemanIds 里任一中间商名下的最终买家 id。
 * related_middleman 是逗号分隔的中间商 id 串（历史数据里混过名字，认不出数字的段忽略）。
 */
export function buyersUnderMiddlemen(
  buyers: Array<{ id: number | string; related_middleman?: string | null }>,
  middlemanIds: Set<number>,
): number[] {
  return buyers
    .filter((b) => String(b.related_middleman ?? '').split(',')
      .map((seg) => Number(seg.trim()))
      .some((n) => n > 0 && middlemanIds.has(n)))
    .map((b) => +b.id);
}

@Injectable()
export class CustomerService {
  constructor(
    @InjectRepository(Customer) private readonly repo: Repository<Customer>,
    @InjectRepository(CustomerContact) private readonly contactRepo: Repository<CustomerContact>,
    @InjectRepository(CustomerBank) private readonly bankRepo: Repository<CustomerBank>,
    @InjectRepository(CustomerExpress) private readonly expressRepo: Repository<CustomerExpress>,
    @InjectRepository(OrderMain) private readonly orderRepo: Repository<OrderMain>,
    @InjectRepository(Quotation) private readonly quoteRepo: Repository<Quotation>,
    @InjectRepository(SampleGarment) private readonly sampleRepo: Repository<SampleGarment>,
    @InjectRepository(CustomerGrant) private readonly grantRepo: Repository<CustomerGrant>,
    private readonly numbering: NumberingService,
    private readonly dataSource: DataSource,
  ) {}

  // ===== 客户机密授权（设计稿 01 v1.3：客户属机密单据，行级可见=创建人/被授权人/管理员）=====

  // 该用户可见的客户 id 集合；管理级角色 ADMIN/SUPERVISOR（或未传 user 的内部调用）返回 null=不限
  async visibleCustomerIds(user?: { id: number; role?: string }): Promise<number[] | null> {
    if (!user || isAdminRole(user.role)) return null;
    const today = todayLocal(); // B061：业务日期取本地日历日，不用 UTC
    const [allGrants, own] = await Promise.all([
      this.grantRepo.find({ where: { user_id: user.id } }),
      this.repo.find({ where: { created_by: user.id, deleted: 0 }, select: ['id'] }),
    ]);
    // 有效期过滤(设计 D.3:过期授权自动失效)
    const grants = allGrants.filter((g) => !g.expire_at || String(g.expire_at).slice(0, 10) >= today);
    const ids = new Set<number>([...grants.map((g) => +g.customer_id), ...own.map((c) => +c.id)]);
    // 中间商的授权自动带上它名下的最终买家（2026-09-09 老板拍板；起因 #129 Nina：有 DATEX 的授权，
    // 样衣页却选不到 DATEX 名下的荟品仓/松野湃，每建一个买家都得逐人再授权一遍）。
    // 买家的归属存在 related_middleman（逗号分隔的中间商 id 串，见 CustomerEditView）；
    // 随中间商带出来的买家**只看不能改**（见 assertEditable）。客户表很小，取回来在内存里配。
    if (ids.size) {
      const buyers = await this.repo.find({
        where: { type: In([CustomerType.BUYER, CustomerType.BOTH]), deleted: 0 }, select: ['id', 'related_middleman'],
      });
      for (const id of buyersUnderMiddlemen(buyers ?? [], ids)) ids.add(id);
    }
    return [...ids];
  }

  private async assertVisible(id: number, user?: { id: number; role?: string }): Promise<void> {
    const ids = await this.visibleCustomerIds(user);
    if (ids !== null && !ids.includes(+id)) {
      // 与「不存在」同响应，防止未授权用户探测机密客户存在性
      throw new NotFoundException(`客户 #${id} 不存在`);
    }
  }

  private async assertEditable(entity: Customer, user?: { id: number; role?: string }): Promise<void> {
    if (!user || isAdminRole(user.role) || +entity.created_by === +user.id) return;
    const grant = await this.grantRepo.findOne({ where: { customer_id: entity.id, user_id: user.id } });
    const expired = grant?.expire_at && String(grant.expire_at).slice(0, 10) < todayLocal(); // B061
    if (!grant || expired) {
      // 随中间商授权带出来的买家：看得见、不能改（要改得对这家买家单独授权 can_edit）
      const visible = await this.visibleCustomerIds(user);
      if (visible?.includes(+entity.id)) {
        throw new ForbiddenException('您对该客户仅有查看权限（随其关联中间商的授权带出），修改需单独授权');
      }
      throw new NotFoundException(`客户 #${entity.id} 不存在`); // 不可见/授权已过期
    }
    if (!grant.can_edit) throw new ForbiddenException('您对该机密客户仅有查看权限，无修改权限');
  }

  // 批量授权（仅管理员，controller 层 @Roles 把关；设计稿 §D.3：选多客户×多用户一次授权）
  async grantBatch(customerIds: number[], userIds: number[], canEdit: boolean, byUserId: number, expireAt?: string, remark?: string) {
    if (!customerIds?.length || !userIds?.length) {
      throw new BadRequestException('请至少选择 1 个客户和 1 个用户');
    }
    // B125：原来按 客户×用户 逐对 findOne+save（20 客户×10 人=400 次往返，页面转圈十几秒）。
    // 改成一次查出已有授权，再把更新/新建各自批量 save；去重防止同一对出现两次撞唯一键 uk_cust_user。
    const cids = [...new Set(customerIds.map(Number))];
    const uids = [...new Set(userIds.map(Number))];
    const existing = await this.grantRepo.find({ where: { customer_id: In(cids), user_id: In(uids) } });
    const byPair = new Map(existing.map((g) => [`${+g.customer_id}:${+g.user_id}`, g]));
    const toUpdate: CustomerGrant[] = [];
    const toCreate: CustomerGrant[] = [];
    for (const cid of cids) {
      for (const uid of uids) {
        const g = byPair.get(`${cid}:${uid}`);
        if (g) {
          g.can_edit = canEdit ? 1 : 0;
          g.expire_at = (expireAt ?? null) as any;
          if (remark !== undefined) g.remark = remark as any;
          toUpdate.push(g);
        } else {
          toCreate.push(this.grantRepo.create({
            customer_id: cid, user_id: uid, can_edit: canEdit ? 1 : 0,
            expire_at: (expireAt ?? null) as any, remark: (remark ?? null) as any, created_by: byUserId,
          }));
        }
      }
    }
    if (toUpdate.length) await this.grantRepo.save(toUpdate, { chunk: 200 });
    if (toCreate.length) await this.grantRepo.save(toCreate, { chunk: 200 });
    return { created: toCreate.length, updated: toUpdate.length, customers: cids.length, users: uids.length };
  }

  // 某客户的授权清单（含用户姓名，供管理界面展示/撤销）
  async getGrants(customerId: number) {
    const rows = await this.dataSource.query(
      `SELECT g.id, g.customer_id, g.user_id, g.can_edit, g.expire_at, g.remark, g.created_at,
              u.username, u.real_name, u.role
         FROM customer_grant g LEFT JOIN sys_user u ON u.id = g.user_id
        WHERE g.customer_id = ? ORDER BY g.id`, [customerId],
    );
    // B101：裸 SQL 回来的 DATE 列是 +08:00 本地零点的 Date，JSON 序列化成 UTC 会早一天（填 09-20 显示 09-19）；归一成字符串
    return (rows ?? []).map((r: any) => ({ ...r, expire_at: dateColToStr(r.expire_at) }));
  }

  async revokeGrant(customerId: number, userId: number) {
    await this.grantRepo.delete({ customer_id: customerId, user_id: userId });
    return { ok: true };
  }

  private mapDto(dto: Partial<CreateCustomerDto>): Partial<Customer> {
    const e: Partial<Customer> = {};
    const s = (k: keyof CreateCustomerDto, col: keyof Customer) => {
      if (dto[k] !== undefined) (e as any)[col] = dto[k];
    };
    s('name', 'name'); s('type', 'type'); s('relatedMiddleman', 'related_middleman');
    s('tradeCountry', 'trade_country'); s('countryRegion', 'country_region'); s('city', 'city');
    s('homepage', 'homepage'); s('address', 'address'); s('priceTerms', 'price_terms');
    s('settlementMethod', 'settlement_method'); s('grade', 'grade'); s('cooperationLevel', 'cooperation_level');
    s('customerSource', 'customer_source'); s('paymentDays', 'payment_days'); s('businessScope', 'business_scope');
    s('salesperson', 'salesperson'); s('developDate', 'develop_date'); s('spare1', 'spare1');
    s('spare2', 'spare2'); s('spare3', 'spare3'); s('deliveryAddress', 'delivery_address');
    s('frontMark', 'front_mark'); s('sideMark', 'side_mark'); s('innerBoxText', 'inner_box_text');
    s('customerRemark', 'customer_remark'); s('commissionRate', 'commission_rate'); s('currency', 'currency');
    s('legalName', 'legal_name'); s('legalAddress', 'legal_address'); s('taxId', 'tax_id');
    s('consignee', 'consignee'); s('notifyParty', 'notify_party');
    return e;
  }

  // 保存前·联系人非空校验（设计稿 §2.1 页面事件）
  private assertContacts(contacts?: CreateCustomerDto['contacts']) {
    if (!contacts || contacts.length === 0) {
      throw new BadRequestException('联系人子表不能为空');
    }
  }

  private async assertNameUnique(name: string, excludeId?: number) {
    if (!name) return;
    const where: FindOptionsWhere<Customer> = { name, deleted: 0 };
    if (excludeId) Object.assign(where, { id: Not(excludeId) });
    if ((await this.repo.count({ where })) > 0) {
      throw new ConflictException(`客户名称「${name}」已存在，不能重复`);
    }
  }

  private buildSubtables(customerId: number, dto: Partial<CreateCustomerDto>, customerName?: string) {
    const contacts = (dto.contacts ?? []).map((c, idx) => this.contactRepo.create({
      customer_id: customerId, sort_order: c.sortOrder ?? idx,
      name: c.name, department: c.department, gender: c.gender, title: c.title,
      phone: c.phone, mobile: c.mobile, mobile1: c.mobile1, mobile2: c.mobile2,
      email: c.email, remark: c.remark,
    }));
    const banks = (dto.banks ?? []).map((b, idx) => this.bankRepo.create({
      customer_id: customerId, sort_order: b.sortOrder ?? idx,
      account_name: b.accountName ?? customerName,  // 开户名称自动=客户名称
      bank_name: b.bankName, bank_account: b.bankAccount, bank_address: b.bankAddress,
      currency: b.currency, swift_code: b.swiftCode, remark: b.remark,
    }));
    const expresses = (dto.expresses ?? []).map((x, idx) => this.expressRepo.create({
      customer_id: customerId, sort_order: x.sortOrder ?? idx,
      company: x.company, account: x.account, pay_method: x.payMethod, remark: x.remark,
    }));
    return { contacts, banks, expresses };
  }

  async create(dto: CreateCustomerDto, createdBy: number): Promise<Customer> {
    // B043：name 列 NOT NULL，DTO 却是可选——不在发号前拦住，INSERT 才报错 → 500 且客户编号白白跳号
    if (!dto.name || !String(dto.name).trim()) throw new BadRequestException('客户名称不能为空');
    // 注：原「最终买家必须关联中间商」校验已按 2026-07-27 用户反馈取消（直接客户没有中间商，强制校验导致存不了）
    this.assertContacts(dto.contacts);
    if (dto.name) await this.assertNameUnique(dto.name);
    // 客户编号按类型前缀：中间商 CM- / 最终买家 FE-（设计稿 A8）
    const numPrefix = dto.type === CustomerType.BUYER ? NUM_PREFIX.CUSTOMER_BUYER : NUM_PREFIX.CUSTOMER_MIDDLEMAN;
    const customer_no = await this.numbering.nextGlobal(numPrefix);
    const base = this.mapDto(dto);
    if (base.develop_date === undefined || base.develop_date === null) {
      base.develop_date = todayLocal(); // B061：凌晨建档「编号是今天、开发日期是昨天」
    }

    return this.dataSource.transaction(async (manager) => {
      const saved = await manager.save(Customer, manager.create(Customer, {
        ...base, customer_no, created_by: createdBy, status: 1, deleted: 0,
      }));
      const { contacts, banks, expresses } = this.buildSubtables(saved.id, dto, saved.name);
      if (contacts.length) await manager.save(CustomerContact, contacts);
      if (banks.length) await manager.save(CustomerBank, banks);
      if (expresses.length) await manager.save(CustomerExpress, expresses);
      // 保存后自动登记机密权限：创建人可查看+修改（设计稿 01 §页面事件）
      await manager.save(CustomerGrant, manager.create(CustomerGrant, {
        customer_id: saved.id, user_id: createdBy, can_edit: 1, created_by: createdBy,
      }));
      return saved;
    });
  }

  // 批量导入（Excel→CSV 前端解析后逐行入库，返回每行结果）
  async importBatch(rows: CreateCustomerDto[], createdBy: number) {
    // 撞名覆盖更新必须与单个 update 走同一套 assertEditable 授权校验（修复 M8）：
    // 取操作者真实角色透传，禁止硬编码 ADMIN 绕过机密客户修改权限；无权限的行如实计入 failed
    const opRows = await this.dataSource.query('SELECT role FROM sys_user WHERE id = ? LIMIT 1', [createdBy]);
    const operator = { id: createdBy, role: opRows?.[0]?.role as string | undefined };
    const failed: Array<{ index: number; name?: string; error: string }> = [];
    let created = 0;
    for (let i = 0; i < rows.length; i++) {
      try {
        // 已存在(同名)记录 → 覆盖更新(设计稿 D.2:导入重复默认更新,不再报错跳过)
        const existing = rows[i]?.name
          ? await this.repo.findOne({ where: { name: rows[i].name, deleted: 0 } })
          : null;
        if (existing) {
          await this.update(existing.id, rows[i], operator);
        } else {
          await this.create(rows[i], createdBy);
        }
        created += 1;
      } catch (e: any) {
        failed.push({ index: i + 1, name: rows[i]?.name, error: e?.message ?? '未知错误' });
      }
    }
    return { total: rows.length, created, failedCount: failed.length, failed };
  }

  async findAll(query: QueryCustomerDto, user?: { id: number; role?: string }) {
    const { page = 1, size = 20, keyword, type, grade, status,
      trade_country, cooperation_level, customer_source, salesperson, contact,
      develop_start, develop_end } = query as any;
    // 机密行级过滤：非管理员只见 自建 + 被授权 客户（设计稿 01：客户属机密单据）
    const visibleIds = await this.visibleCustomerIds(user);
    // #221：同时为中间商和最终买家（BOTH）的客户，按 MIDDLEMAN 或 BUYER 筛选/下拉时都应命中；
    // 只有显式筛 BOTH 时才只返回双身份客户
    const typeFilter = type === CustomerType.MIDDLEMAN
      ? In([CustomerType.MIDDLEMAN, CustomerType.BOTH])
      : type === CustomerType.BUYER
        ? In([CustomerType.BUYER, CustomerType.BOTH])
        : type;
    const base: FindOptionsWhere<Customer> = {
      deleted: 0,
      ...(visibleIds !== null && { id: In(visibleIds.length ? visibleIds : [0]) }),
      ...(typeFilter !== undefined && { type: typeFilter }),
      ...(grade !== undefined && { grade }),
      ...(status !== undefined && { status }),
      // 高级筛选(设计稿 §2.2):国别/合作等级/来源/外销员/开发时间范围
      ...(trade_country && { trade_country: Like(`%${trade_country}%`) }),
      ...(cooperation_level && { cooperation_level: Like(`%${cooperation_level}%`) }),
      ...(customer_source && { customer_source: Like(`%${customer_source}%`) }),
      ...(salesperson && { salesperson: Like(`%${salesperson}%`) }),
      ...(develop_start && develop_end
        ? { develop_date: Between(develop_start, develop_end) }
        : develop_start ? { develop_date: MoreThanOrEqual(develop_start) }
        : develop_end ? { develop_date: LessThanOrEqual(develop_end) } : {}),
    };
    // 联系人检索(姓名/手机,设计稿 §2.2):命中联系人的客户 id 并入过滤
    if (contact) {
      const hits = await this.contactRepo
        .createQueryBuilder('c')
        .select('DISTINCT c.customer_id', 'cid')
        .where('c.name LIKE :k OR c.mobile LIKE :k OR c.phone LIKE :k', { k: `%${contact}%` })
        .getRawMany();
      const ids = hits.map((h) => +h.cid);
      // 与机密可见集做真正的 Set 交集（修复 H5：曾用 JSON 子串匹配，In([12]) 会误命中 id 1/2）
      const visible = visibleIds !== null ? new Set(visibleIds.map((v) => +v)) : null;
      const merged = visible ? ids.filter((x) => visible.has(x)) : ids;
      Object.assign(base, { id: In(merged.length ? merged : [0]) });
    }
    // 智能搜索：客户编号/贸易国别/国家区域/所在城市/公司主页/详细地址 + 客户名称（设计稿 §2.2）
    const searchable = ['customer_no', 'name', 'trade_country', 'country_region', 'city', 'homepage', 'address'];
    // B063：关键词的 OR 分支若直接覆盖同名列，会把高级筛选（如 trade_country）挤掉；同名时两者 AND
    const kw = Like(`%${keyword}%`);
    const where: FindOptionsWhere<Customer> | FindOptionsWhere<Customer>[] = keyword
      ? searchable.map((f) => ({ ...base, [f]: (base as any)[f] ? And((base as any)[f], kw) : kw }))
      : base;

    const [items, total] = await this.repo.findAndCount({
      where, skip: (page - 1) * size, take: size, order: { id: 'DESC' },
    });
    return { items, total, page, size };
  }

  /**
   * #76 客户单据抬头（老板 10-08：船务可以看）：清关单据上本来就要印这些，船务出单要用。
   * 只回抬头这几个字段，不受机密授权限制；但非管理员只认挂在订单上的客户（订单的客户或最终买家），
   * 防止拿 id 逐个探客户库——查不到与「不存在」同一句话。
   */
  async docHeader(id: number, user?: { id: number; role?: string }) {
    const c = await this.repo.findOne({
      where: { id, deleted: 0 },
      select: ['id', 'name', 'legal_name', 'legal_address', 'tax_id', 'consignee', 'notify_party'],
    });
    if (!c) throw new NotFoundException(`客户 #${id} 不存在`);
    if (!isAdminRole(user?.role)) {
      const onOrder = await this.orderRepo.count({ where: [{ customer_id: id, deleted: 0 }, { buyer_id: id, deleted: 0 }] as any });
      if (!onOrder) throw new NotFoundException(`客户 #${id} 不存在`);
    }
    return {
      id: c.id, name: c.name, legal_name: c.legal_name ?? null, legal_address: c.legal_address ?? null,
      tax_id: c.tax_id ?? null, consignee: c.consignee ?? null, notify_party: c.notify_party ?? null,
    };
  }

  // ===== #76 客人 PO 列对应 =====
  async getPoMapping(id: number, user?: { id: number; role?: string }) {
    await this.assertVisible(id, user);
    const entity = await this.repo.findOne({ where: { id, deleted: 0 }, select: ['id', 'po_mapping'] });
    if (!entity) throw new NotFoundException(`客户 #${id} 不存在`);
    return { po_mapping: entity.po_mapping ?? null };
  }

  /**
   * 记住这家客户 PO 的列对应。只是导入时的便利设置，不改客户资料，所以看得见这家客户就能记（不要求修改授权）。
   * 存表头文字：只收认识的字段、去空白；long 必须有款号/尺码/数量，wide 必须有款号和至少一个尺码列头。
   */
  async savePoMapping(id: number, dto: SavePoMappingDto, user?: { id: number; role?: string }) {
    await this.assertVisible(id, user);
    const entity = await this.repo.findOne({ where: { id, deleted: 0 }, select: ['id'] });
    if (!entity) throw new NotFoundException(`客户 #${id} 不存在`);
    const cols: Record<string, string> = {};
    for (const [k, v] of Object.entries(dto.cols ?? {})) {
      if (!(PO_FIELDS as readonly string[]).includes(k)) throw new BadRequestException(`不认识的列：${k}`);
      const t = String(v ?? '').trim();
      if (t.length > 100) throw new BadRequestException(`表头「${t.slice(0, 20)}…」太长`);
      if (t) cols[k] = t;
    }
    const sizeHeaders = dto.layout === 'wide'
      ? [...new Set((dto.sizeHeaders ?? []).map((s) => String(s ?? '').trim()).filter(Boolean))]
      : undefined;
    const need = dto.layout === 'long' ? ['style', 'size', 'qty'] : ['style'];
    const miss = need.filter((k) => !cols[k]);
    if (miss.length) throw new BadRequestException(`列对应不完整：缺 ${miss.join('、')}`);
    if (dto.layout === 'wide' && !sizeHeaders!.length) throw new BadRequestException('尺码横排时至少要指定一个尺码列');
    const po_mapping = {
      layout: dto.layout, cols, ...(sizeHeaders ? { sizeHeaders } : {}),
      saved_at: new Date().toISOString(), saved_by: user?.id ?? null,
    };
    await this.repo.update(id, { po_mapping } as any);
    return { po_mapping };
  }

  async findOne(id: number, user?: { id: number; role?: string }) {
    await this.assertVisible(id, user);
    const entity = await this.repo.findOne({ where: { id, deleted: 0 } });
    if (!entity) throw new NotFoundException(`客户 #${id} 不存在`);
    const [contacts, banks, expresses] = await Promise.all([
      this.contactRepo.find({ where: { customer_id: id }, order: { sort_order: 'ASC' } }),
      this.bankRepo.find({ where: { customer_id: id }, order: { sort_order: 'ASC' } }),
      this.expressRepo.find({ where: { customer_id: id }, order: { sort_order: 'ASC' } }),
    ]);
    return { ...entity, contacts, banks, expresses };
  }

  async update(id: number, dto: Partial<CreateCustomerDto>, user?: { id: number; role?: string }): Promise<Customer> {
    const entity = await this.repo.findOne({ where: { id, deleted: 0 } });
    if (!entity) throw new NotFoundException(`客户 #${id} 不存在`);
    await this.assertEditable(entity, user); // 机密：仅创建人/有修改授权者/管理员可改
    if (dto.name && dto.name !== entity.name) await this.assertNameUnique(dto.name, id);
    if (dto.contacts !== undefined) this.assertContacts(dto.contacts);

    const base = this.mapDto(dto);
    const nameChanged = dto.name && dto.name !== entity.name ? { from: entity.name, to: dto.name } : null;
    return this.dataSource.transaction(async (manager) => {
      Object.assign(entity, base);
      const saved = await manager.save(Customer, entity);
      // C1 实时同步(基础资料稿):客户改名 → 同步 草稿/已报价 单据的名称快照;已成单(ORDERED)不动
      if (nameChanged) {
        // B041：直接客户（无中间商）建单时 customer_id 挂的是买家、middleman_name 刻意留空（quote.service）；
        // 同步快照只能改「本来就有中间商名」的行，否则改一次名，报价列表「中间商」列就开始显示买家名
        await manager.query(
          "UPDATE quotation SET middleman_name = ? WHERE customer_id = ? AND status <> 'ORDERED' AND deleted = 0"
          + " AND middleman_name IS NOT NULL AND middleman_name <> ''",
          [nameChanged.to, id]);
        await manager.query(
          "UPDATE quotation SET buyer_name = ? WHERE buyer_id = ? AND status <> 'ORDERED' AND deleted = 0",
          [nameChanged.to, id]);
        await manager.query(
          "UPDATE sample_garment SET middleman_name = ? WHERE customer_id = ? AND status <> 'ORDERED' AND deleted = 0"
          + " AND middleman_name IS NOT NULL AND middleman_name <> ''",
          [nameChanged.to, id]);
        // 订单快照同步(总览走查P1#10 决议):草稿/已下单同步,已生成合同(CONTRACTED)起冻结
        await manager.query(
          "UPDATE order_main SET middleman_name = ? WHERE customer_id = ? AND status IN ('DRAFT','CONFIRMED') AND deleted = 0"
          + " AND middleman_name IS NOT NULL AND middleman_name <> ''",
          [nameChanged.to, id]);
        await manager.query(
          "UPDATE order_main SET buyer_name = ? WHERE buyer_id = ? AND status IN ('DRAFT','CONFIRMED') AND deleted = 0",
          [nameChanged.to, id]);
      }
      const { contacts, banks, expresses } = this.buildSubtables(id, dto, saved.name);
      if (dto.contacts !== undefined) {
        await manager.delete(CustomerContact, { customer_id: id });
        if (contacts.length) await manager.save(CustomerContact, contacts);
      }
      if (dto.banks !== undefined) {
        await manager.delete(CustomerBank, { customer_id: id });
        if (banks.length) await manager.save(CustomerBank, banks);
      }
      if (dto.expresses !== undefined) {
        await manager.delete(CustomerExpress, { customer_id: id });
        if (expresses.length) await manager.save(CustomerExpress, expresses);
      }
      return saved;
    });
  }

  async toggleStatus(id: number, user?: { id: number; role?: string }): Promise<Customer> {
    await this.assertVisible(id, user);
    const entity = await this.repo.findOne({ where: { id, deleted: 0 } });
    if (!entity) throw new NotFoundException(`客户 #${id} 不存在`);
    if (entity.status === 1) {
      const openOrders = await this.orderRepo.count({
        where: { customer_id: id, deleted: 0, status: Not(OrderStatus.DONE) }, // B042：已软删的订单不算「未完成」
      });
      if (openOrders > 0) {
        throw new BadRequestException(`该客户有 ${openOrders} 个未完成订单，不可停用`);
      }
    }
    entity.status = entity.status === 1 ? 0 : 1;
    return this.repo.save(entity);
  }

  // ★ v1.3 删除规则（C3）：被任何下游单据（样衣/报价/合同=订单）引用则阻止删除
  async remove(id: number, user?: { id: number; role?: string }): Promise<void> {
    await this.assertVisible(id, user);
    const entity = await this.repo.findOne({ where: { id, deleted: 0 } });
    if (!entity) throw new NotFoundException(`客户 #${id} 不存在`);
    const [samples, quotes, orders, sampleBuyerRefs, quoteBuyerRefs, orderBuyerRefs] = await Promise.all([
      this.sampleRepo.count({ where: { customer_id: id, deleted: 0 } }),
      this.quoteRepo.count({ where: { customer_id: id, deleted: 0 } }),
      this.orderRepo.count({ where: { customer_id: id, deleted: 0 } }),
      // 修复 L3：客户作为「最终买家」(buyer_id) 被引用时同样阻止删除，避免留下悬空 buyer_id
      this.sampleRepo.count({ where: { buyer_id: id, deleted: 0 } }),
      this.quoteRepo.count({ where: { buyer_id: id, deleted: 0 } }),
      this.orderRepo.count({ where: { buyer_id: id, deleted: 0 } }),
    ]);
    const refs = samples + quotes + orders + sampleBuyerRefs + quoteBuyerRefs + orderBuyerRefs;
    if (refs > 0) {
      throw new BadRequestException(`已被 ${refs} 张单据引用，无法删除`);
    }
    entity.deleted = 1;
    await this.repo.save(entity);
  }

  async listForSelect(grade?: string, user?: { id: number; role?: string }) {
    const where: FindOptionsWhere<Customer> = { status: 1, deleted: 0 };
    if (grade) Object.assign(where, { grade });
    // 机密行级过滤：下游单据(报价/合同/订单)选客户的下拉同样不可见未授权客户
    const visibleIds = await this.visibleCustomerIds(user);
    if (visibleIds !== null) Object.assign(where, { id: In(visibleIds.length ? visibleIds : [0]) });
    return this.repo.find({
      where,
      select: ['id', 'customer_no', 'name', 'short_name', 'type', 'grade', 'currency'],
      order: { customer_no: 'ASC' },
    });
  }
}
