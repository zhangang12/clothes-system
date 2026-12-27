import {
  Injectable, NotFoundException, ConflictException, BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, FindOptionsWhere, Like, Not, In, And, DataSource, Between, MoreThanOrEqual, LessThanOrEqual } from 'typeorm';
import * as bcrypt from 'bcryptjs';
import { Factory } from './factory.entity';
import { FactoryContact } from './factory-contact.entity';
import { Contract, ContractStatus } from '../contract/contract.entity';
import { SupplierAccount } from '../auth/supplier-account.entity';
import { NumberingService, NUM_PREFIX } from '../../common/services/numbering.service';
import { todayLocal } from '../../common/utils/local-date';
import { CreateFactoryDto } from './dto/create-factory.dto';
import { QueryFactoryDto } from './dto/query-factory.dto';

@Injectable()
export class FactoryService {
  constructor(
    @InjectRepository(Factory) private readonly repo: Repository<Factory>,
    @InjectRepository(FactoryContact) private readonly contactRepo: Repository<FactoryContact>,
    @InjectRepository(Contract) private readonly contractRepo: Repository<Contract>,
    private readonly numbering: NumberingService,
    private readonly dataSource: DataSource,
  ) {}

  // camelCase DTO → snake_case 实体列
  private mapDto(dto: Partial<CreateFactoryDto>): Partial<Factory> {
    const e: Partial<Factory> = {};
    if (dto.type !== undefined) e.type = dto.type;
    if (dto.extraTypes !== undefined) e.extra_types = (dto.extraTypes ?? []).join(',') || null;
    if (dto.sealUrl !== undefined) e.seal_url = dto.sealUrl || null;
    if (dto.canInvoice !== undefined) e.can_invoice = dto.canInvoice ? 1 : 0;
    if (dto.name !== undefined) e.name = dto.name;
    if (dto.displayNo !== undefined) {
      e.display_no = dto.displayNo?.trim().toUpperCase() || null;
      if (/^S\d+$/.test(e.display_no || '')) throw new BadRequestException('业务编号不能使用系统流水号');
    }
    if (dto.shortName !== undefined) e.short_name = dto.shortName;
    if (dto.province !== undefined) e.province = dto.province;
    if (dto.city !== undefined) e.city = dto.city;
    if (dto.address !== undefined) e.address = dto.address;
    if (dto.businessScope !== undefined) e.business_scope = dto.businessScope;
    if (dto.developDate !== undefined) e.develop_date = dto.developDate;
    if (dto.bankName !== undefined) e.bank_name = dto.bankName;
    if (dto.bankAccount !== undefined) e.bank_account = dto.bankAccount;
    if (dto.taxNo !== undefined) e.tax_no = dto.taxNo;
    if (dto.invoicePhone !== undefined) e.invoice_phone = dto.invoicePhone;
    if (dto.invoiceAddress !== undefined) e.invoice_address = dto.invoiceAddress;
    if (dto.bankName2 !== undefined) e.bank_name2 = dto.bankName2;
    if (dto.bankAccount2 !== undefined) e.bank_account2 = dto.bankAccount2;
    if (dto.taxNo2 !== undefined) e.tax_no2 = dto.taxNo2;
    if (dto.invoicePhone2 !== undefined) e.invoice_phone2 = dto.invoicePhone2;
    if (dto.invoiceAddress2 !== undefined) e.invoice_address2 = dto.invoiceAddress2;
    if (dto.legalRep !== undefined) e.legal_rep = dto.legalRep;
    if (dto.registeredCapital !== undefined) e.registered_capital = dto.registeredCapital;
    if (dto.establishedDate !== undefined) e.established_date = dto.establishedDate;
    if (dto.annualSales !== undefined) e.annual_sales = dto.annualSales;
    if (dto.representativeCustomers !== undefined) e.representative_customers = dto.representativeCustomers;
    if (dto.qualityCerts !== undefined) e.quality_certs = dto.qualityCerts;
    if (dto.remark !== undefined) e.remark = dto.remark;
    return e;
  }

  // 保存前·联系人非空校验 + 主联系人回填（设计稿 §1.1 页面事件）
  private applyContactBackfill(entity: Partial<Factory>, contacts?: CreateFactoryDto['contacts']) {
    if (!contacts || contacts.length === 0) {
      throw new BadRequestException('必须输入至少一个联系人！');
    }
    const first = contacts[0];
    entity.contact_name = first.name ?? null;
    entity.contact_phone = first.phone ?? first.mobile ?? null;
  }

  private async assertNameUnique(name: string, excludeId?: number) {
    const where: FindOptionsWhere<Factory> = { name, deleted: 0 };
    if (excludeId) Object.assign(where, { id: Not(excludeId) });
    const dup = await this.repo.count({ where });
    if (dup > 0) throw new ConflictException(`厂商名称「${name}」已存在，不能重复`);
  }

  private buildContacts(factoryId: number, contacts: CreateFactoryDto['contacts']): FactoryContact[] {
    return (contacts ?? []).map((c, idx) => this.contactRepo.create({
      factory_id: factoryId,
      sort_order: c.sortOrder ?? idx,
      name: c.name, department: c.department, title: c.title,
      phone: c.phone, mobile: c.mobile, email: c.email, remark: c.remark,
    }));
  }

  private async checkDisplayNumber(displayNo?: string) {
    if (!displayNo) return;
    if (await this.repo.countBy({factory_no:displayNo})) throw new ConflictException('该业务编号已被系统编号占用');
  }

  private aliasConflict(error: any): never {
    if (error?.code === 'ER_DUP_ENTRY' && /display_no/i.test(error.sqlMessage || error.message)) throw new ConflictException('该业务编号已占用');
    throw error;
  }

  async create(dto: CreateFactoryDto, createdBy: number): Promise<Factory> {
    await this.assertNameUnique(dto.name);
    const factory_no = await this.numbering.nextGlobal(NUM_PREFIX.FACTORY);
    const base = this.mapDto(dto);
    await this.checkDisplayNumber(base.display_no);
    this.applyContactBackfill(base, dto.contacts);
    if (base.develop_date === undefined || base.develop_date === null) {
      base.develop_date = todayLocal(); // B061：本地日历日，不用 UTC
    }
    if (dto.canInvoice === undefined) base.can_invoice = 1;

    return this.dataSource.transaction(async (manager) => {
      const saved = await manager.save(Factory, manager.create(Factory, {
        ...base, factory_no, created_by: createdBy, status: 1, deleted: 0,
      }));
      const contacts = this.buildContacts(saved.id, dto.contacts);
      if (contacts.length) await manager.save(FactoryContact, contacts);
      // 建档时可选开通供应商门户账号（设计稿 A5：合同推送前须已绑定账号）
      if (dto.portalAccount && dto.portalPassword) {
        const exists = await manager.findOne(SupplierAccount, { where: { account: dto.portalAccount } });
        if (exists) throw new ConflictException(`门户账号「${dto.portalAccount}」已存在`);
        await manager.save(SupplierAccount, manager.create(SupplierAccount, {
          account: dto.portalAccount,
          password: await bcrypt.hash(dto.portalPassword, 10),
          factory_id: saved.id,
          status: 1,
        }));
      }
      return saved;
    }).catch(error => this.aliasConflict(error));
  }

  // 批量导入（Excel→CSV 前端解析后逐行入库，返回每行结果）
  async importBatch(rows: CreateFactoryDto[], createdBy: number) {
    const failed: Array<{ index: number; name?: string; error: string }> = [];
    let created = 0;
    for (let i = 0; i < rows.length; i++) {
      try {
        const existing = rows[i]?.name
          ? await this.repo.findOne({ where: { name: rows[i].name, deleted: 0 } })
          : null;
        if (existing) {
          await this.update(existing.id, rows[i]); // 覆盖更新(设计稿 D.2)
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

  async findAll(query: QueryFactoryDto) {
    const { page = 1, size = 20, keyword, type, status } = query;
    const { factory_no, name: fname, bank_name, contact, develop_start, develop_end } = query as any;
    const base: FindOptionsWhere<Factory> = {
      deleted: 0,
      ...(type !== undefined && { type }),
      ...(status !== undefined && { status }),
      ...(fname && { name: Like(`%${fname}%`) }),
      ...(bank_name && { bank_name: Like(`%${bank_name}%`) }),
      ...(develop_start && develop_end
        ? { develop_date: Between(develop_start, develop_end) }
        : develop_start ? { develop_date: MoreThanOrEqual(develop_start) }
        : develop_end ? { develop_date: LessThanOrEqual(develop_end) } : {}),
    };
    // 联系人检索(设计稿 §1.2):先求出命中工厂 id 并入 base,再展开 keyword 的 OR 分支(L8:保证 keyword 与 contact 为 AND)
    if (contact) {
      const hits = await this.contactRepo
        .createQueryBuilder('c')
        .select('DISTINCT c.factory_id', 'fid')
        .where('c.name LIKE :k OR c.mobile LIKE :k OR c.phone LIKE :k', { k: `%${contact}%` })
        .getRawMany();
      const ids = hits.map((h) => +h.fid);
      Object.assign(base, { id: In(ids.length ? ids : [0]) });
    }
    // 智能搜索：厂商编号/名称/省份/城市/地址/业务范围/法人代表（设计稿 §1.2）
    const searchable = ['factory_no', 'display_no', 'name', 'province', 'city', 'address', 'business_scope', 'legal_rep'];
    // B063：关键词 OR 分支若直接覆盖同名列，会把高级筛选（factory_no/name）挤掉；同名时两者 AND
    const kw = Like(`%${keyword}%`);
    const alternatives = factory_no ? ['factory_no', 'display_no'].map(key => ({ ...base, [key]: Like(`%${factory_no}%`) })) : [base];
    const where = keyword ? alternatives.flatMap(filter => searchable.map(f => ({ ...filter, [f]: (filter as any)[f] ? And((filter as any)[f], kw) : kw }))) : factory_no ? alternatives : base;
    const [items, total] = await this.repo.findAndCount({
      where, skip: (page - 1) * size, take: size, order: { id: 'DESC' },
    });
    return { items, total, page, size };
  }

  async findOne(id: number): Promise<Factory & { contacts: FactoryContact[] }> {
    const entity = await this.repo.findOne({ where: { id, deleted: 0 } });
    if (!entity) throw new NotFoundException(`工厂 #${id} 不存在`);
    const contacts = await this.contactRepo.find({ where: { factory_id: id }, order: { sort_order: 'ASC' } });
    return { ...entity, contacts };
  }

  async update(id: number, dto: Partial<CreateFactoryDto>): Promise<Factory> {
    const entity = await this.repo.findOne({ where: { id, deleted: 0 } });
    if (!entity) throw new NotFoundException(`工厂 #${id} 不存在`);
    if (dto.name && dto.name !== entity.name) await this.assertNameUnique(dto.name, id);

    const base = this.mapDto(dto);
    await this.checkDisplayNumber(base.display_no);
    // 联系人子表随主表整体覆盖保存；提供 contacts 时回填主联系人
    if (dto.contacts !== undefined) this.applyContactBackfill(base, dto.contacts);

    return this.dataSource.transaction(async (manager) => {
      Object.assign(entity, base);
      const saved = await manager.save(Factory, entity);
      if (dto.contacts !== undefined) {
        await manager.delete(FactoryContact, { factory_id: id });
        const contacts = this.buildContacts(id, dto.contacts);
        if (contacts.length) await manager.save(FactoryContact, contacts);
      }
      return saved;
    }).catch(error => this.aliasConflict(error));
  }

  async toggleStatus(id: number): Promise<Factory> {
    const entity = await this.repo.findOne({ where: { id, deleted: 0 } });
    if (!entity) throw new NotFoundException(`工厂 #${id} 不存在`);
    if (entity.status === 1) {
      const openContracts = await this.contractRepo.count({
        where: { factory_id: id, deleted: 0, status: Not(In([ContractStatus.COMPLETED, ContractStatus.CANCELLED])) }, // B042：已软删合同不算
      });
      if (openContracts > 0) {
        throw new BadRequestException(`该工厂有 ${openContracts} 个未完成合同，不可停用`);
      }
    }
    entity.status = entity.status === 1 ? 0 : 1;
    return this.repo.save(entity);
  }

  // ★ v1.3 删除规则（C2）：被任何下游单据引用则阻止删除
  async remove(id: number): Promise<void> {
    const entity = await this.repo.findOne({ where: { id, deleted: 0 } });
    if (!entity) throw new NotFoundException(`工厂 #${id} 不存在`);
    // v1.3 C2/C3:被任何下游单据引用则阻止删除(合同/样衣材料/订单/对账/付款),不止合同一张表
    const rows = await this.dataSource.query(
      `SELECT
         (SELECT COUNT(*) FROM contract WHERE factory_id=? AND deleted=0)
       + (SELECT COUNT(*) FROM order_main WHERE factory_id=? AND deleted=0)
       + (SELECT COUNT(*) FROM reconciliation WHERE factory_id=? AND deleted=0)
       + (SELECT COUNT(*) FROM payment_request WHERE factory_id=? AND deleted=0)
       + (SELECT COUNT(*) FROM prepayment WHERE factory_id=?)
       + (SELECT COUNT(*) FROM sample_material sm JOIN sample_garment s ON sm.sample_id=s.id
          WHERE sm.supplier_id=? AND s.deleted=0) AS cnt`,
      [id, id, id, id, id, id],
    );
    const refs = Number(rows?.[0]?.cnt ?? 0);
    if (refs > 0) {
      throw new BadRequestException(`已被 ${refs} 张下游单据引用(合同/样衣材料/订单/对账/付款),无法删除`);
    }
    entity.deleted = 1;
    await this.repo.save(entity);
  }

  // 下拉选择：仅返回启用的工厂
  // 地址/联系人/电话一并带出（#173 Nina「合同里面甲方无法填写」）：合同编辑页的「甲方住所」「甲方代表/电话」
  // 与打印件上的甲方住所、甲方代表都从这份下拉里取，原来只回编号和名称，这几处一直是「—」。
  // 这三项不在 FACTORY_SENSITIVE 里（工厂详情对各角色本就可见）；银行/税号/开票信息仍不出现在这里
  async listForSelect(type?: string) {
    const qb = this.repo
      .createQueryBuilder('f')
      .select(['f.id', 'f.factory_no', 'f.display_no', 'f.name', 'f.short_name', 'f.type', 'f.extra_types',
        'f.address', 'f.contact_name', 'f.contact_phone', 'f.seal_url'])
      .where('f.status = 1 AND f.deleted = 0');
    // 工厂双身份：主身份 或 附加身份 命中即返回（设计稿 A4）；支持逗号分隔多类型(如 FABRIC,ACCESSORY)
    if (type) {
      const types = type.split(',').map((t) => t.trim()).filter(Boolean);
      const conds = types.map((_, i) => `(f.type = :t${i} OR FIND_IN_SET(:t${i}, f.extra_types))`).join(' OR ');
      qb.andWhere(`(${conds})`, Object.fromEntries(types.map((t, i) => [`t${i}`, t])));
    }
    return qb.orderBy('f.factory_no', 'ASC').getMany();
  }
}
