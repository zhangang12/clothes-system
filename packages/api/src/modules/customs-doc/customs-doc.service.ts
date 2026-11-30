import { companyWhere, companySql, scopeQuery } from '../../common/company-scope';
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { isAdminRole } from '@i9/types';
import { CustomsDoc, CustomsDocOrder } from './customs-doc.entity';
import { CreateCustomsDocDto, QueryCustomsDocDto } from './dto/customs-doc.dto';

/** 快照只是回看用的参数，不是业务数据；限个大小，别让人把整份 PO 塞进来 */
const SNAPSHOT_MAX = 64 * 1024;

@Injectable()
export class CustomsDocService {
  constructor(
    @InjectRepository(CustomsDoc) private readonly repo: Repository<CustomsDoc>,
    @InjectRepository(CustomsDocOrder) private readonly linkRepo: Repository<CustomsDocOrder>,
    private readonly dataSource: DataSource,
  ) {}

  async create(dto: CreateCustomsDocDto, userId: number) {
    if (!dto.packing_url && !dto.invoice_url && !dto.loading_url) throw new BadRequestException('三份单据一份都没有，存不了');
    const orderIds = [...new Set((dto.order_ids ?? []).map(Number))];
    if (orderIds.length) {
      const found: any[] = await this.dataSource.query(
        `SELECT id FROM order_main WHERE deleted = 0${companySql()} AND id IN (${orderIds.map(() => '?').join(',')})`, orderIds);
      const ok = new Set((found ?? []).map((r) => Number(r.id)));
      const miss = orderIds.filter((id) => !ok.has(id));
      if (miss.length) throw new BadRequestException(`订单 #${miss.join('、#')} 不存在`);
    }
    if (dto.customer_id) {
      const c: any[] = await this.dataSource.query('SELECT id FROM customer WHERE id = ? AND deleted = 0', [dto.customer_id]);
      if (!c?.length) throw new BadRequestException(`客户 #${dto.customer_id} 不存在`);
    }
    if (dto.snapshot && JSON.stringify(dto.snapshot).length > SNAPSHOT_MAX) throw new BadRequestException('参数快照太大');
    return this.dataSource.transaction(async (manager) => {
      const doc = await manager.save(CustomsDoc, manager.create(CustomsDoc, {
        ...companyWhere(),
        title: dto.title.trim(),
        customer_id: dto.customer_id ?? null,
        packing_url: dto.packing_url || null,
        invoice_url: dto.invoice_url || null,
        loading_url: dto.loading_url || null,
        total_qty: dto.total_qty ?? 0,
        po_nos: dto.po_nos ? dto.po_nos.slice(0, 500) : null,
        snapshot: dto.snapshot ?? null,
        created_by: userId,
        deleted: 0,
      }));
      if (orderIds.length) {
        await manager.save(CustomsDocOrder, orderIds.map((oid) => manager.create(CustomsDocOrder, { doc_id: doc.id, order_id: oid })));
      }
      return doc;
    });
  }

  /** 存档列表：带上涉及的订单号、存档人；可按订单反查（订单页「清关单据」chip 用） */
  async findAll(q: QueryCustomsDocDto) {
    const size = Math.min(Math.max(q.size ?? 20, 1), 100);
    const page = Math.max(q.page ?? 1, 1);
    const qb = this.repo.createQueryBuilder('d').where('d.deleted = 0');
    scopeQuery(qb, 'd');
    if (q.order_id) qb.andWhere('d.id IN (SELECT l.doc_id FROM customs_doc_order l WHERE l.order_id = :oid)', { oid: q.order_id });
    if (q.keyword) qb.andWhere('(d.title LIKE :kw OR d.po_nos LIKE :kw)', { kw: `%${q.keyword}%` });
    const [items, total] = await qb.orderBy('d.id', 'DESC').skip((page - 1) * size).take(size).getManyAndCount();
    if (items.length) {
      const ids = items.map((d) => Number(d.id));
      const links: any[] = await this.dataSource.query(
        `SELECT l.doc_id, o.id AS order_id, o.order_no FROM customs_doc_order l JOIN order_main o ON o.id = l.order_id
          WHERE o.deleted = 0${companySql('o')} AND l.doc_id IN (${ids.map(() => '?').join(',')}) ORDER BY o.id`, ids);
      const creators = [...new Set(items.map((d) => Number(d.created_by)).filter(Boolean))];
      const users: any[] = creators.length
        ? await this.dataSource.query(`SELECT id, real_name FROM sys_user WHERE id IN (${creators.map(() => '?').join(',')})`, creators)
        : [];
      const nameOf = new Map((users ?? []).map((u) => [Number(u.id), u.real_name]));
      for (const d of items as any[]) {
        const mine = (links ?? []).filter((l) => Number(l.doc_id) === Number(d.id));
        d.orders = mine.map((l) => ({ id: Number(l.order_id), order_no: l.order_no }));
        d.created_by_name = nameOf.get(Number(d.created_by)) ?? null;
        delete d.snapshot; // 列表不带快照，详情再取
      }
    }
    return { items, total, page, size };
  }

  async findOne(id: number) {
    const d = await this.repo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!d) throw new NotFoundException(`清关单据存档 #${id} 不存在`);
    const links = await this.linkRepo.find({ where: { doc_id: id } });
    return { ...d, order_ids: links.map((l) => Number(l.order_id)) };
  }

  /** 删存档：存档人自己或管理员（文件本身留在服务器上，只是不再列出） */
  async remove(id: number, user: { id: number; role?: string }) {
    const d = await this.repo.findOne({ where: { ...companyWhere(), id, deleted: 0 } });
    if (!d) throw new NotFoundException(`清关单据存档 #${id} 不存在`);
    if (!isAdminRole(user?.role) && Number(d.created_by) !== Number(user?.id)) throw new ForbiddenException('只能删自己存的单据');
    d.deleted = 1;
    await this.repo.save(d);
  }
}
