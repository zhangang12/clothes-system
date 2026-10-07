/**
 * #76 D 清关单据存档：三份文件至少一份、订单/客户要存在、快照限大小；列表可按订单反查、带订单号与存档人；
 * 删存档只许存档人或管理员。
 */
import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { CustomsDocService } from '../customs-doc.service';
import { CustomsDoc, CustomsDocOrder } from '../customs-doc.entity';
import { CreateCustomsDocDto, QueryCustomsDocDto } from '../dto/customs-doc.dto';

let dsQuery: jest.Mock;
const repo: any = { findOne: jest.fn(), save: jest.fn(), createQueryBuilder: jest.fn() };
const linkRepo = { find: jest.fn() };
let manager: any;

async function build() {
  const mod = await Test.createTestingModule({
    providers: [
      CustomsDocService,
      { provide: getRepositoryToken(CustomsDoc), useValue: repo },
      { provide: getRepositoryToken(CustomsDocOrder), useValue: linkRepo },
      { provide: DataSource, useValue: { query: (...a: any[]) => dsQuery(...a), transaction: (cb: any) => cb(manager) } },
    ],
  }).compile();
  return mod.get(CustomsDocService);
}
beforeEach(() => {
  jest.resetAllMocks();
  manager = { create: jest.fn((_e: any, v: any) => v), save: jest.fn(async (_e: any, v: any) => (Array.isArray(v) ? v : { id: 5, ...v })) };
  dsQuery = jest.fn(async (sql: string, p: any[]) => {
    if (sql.includes('FROM order_main WHERE deleted = 0')) return p.filter((id) => id !== 99).map((id) => ({ id: String(id) }));
    if (sql.includes('FROM customer WHERE id')) return p[0] === 21 ? [{ id: '21' }] : [];
    return [];
  });
});
const ok = { title: ' INV-2026-001 ', invoice_url: '/api/v1/uploads/file?p=private%2Finv.xlsx', order_ids: [7, 8, 7], customer_id: 21, total_qty: 600, po_nos: 'P1,P2', snapshot: { common: { invoiceNo: 'INV-2026-001' } } };

describe('#76 D 存档', () => {
  it('存一版：标题去空白；订单去重后各记一条；客户、件数、PO 号、快照都存', async () => {
    const svc = await build();
    const doc: any = await svc.create(ok as any, 3);
    expect(manager.save.mock.calls[0][1]).toMatchObject({ title: 'INV-2026-001', customer_id: 21, invoice_url: ok.invoice_url, packing_url: null, total_qty: 600, po_nos: 'P1,P2', created_by: 3 });
    expect(manager.save.mock.calls[1][1].map((l: any) => [l.doc_id, l.order_id])).toEqual([[5, 7], [5, 8]]);
    expect(doc.id).toBe(5);
  });

  it('三份一份都没有 / 订单不存在 / 客户不存在 / 快照太大：400，不落库', async () => {
    const svc = await build();
    await expect(svc.create({ ...ok, invoice_url: undefined } as any, 3)).rejects.toThrow(/一份都没有/);
    await expect(svc.create({ ...ok, order_ids: [7, 99] } as any, 3)).rejects.toThrow(/订单 #99 不存在/);
    await expect(svc.create({ ...ok, customer_id: 30 } as any, 3)).rejects.toThrow(/客户 #30 不存在/);
    await expect(svc.create({ ...ok, snapshot: { x: 'a'.repeat(70000) } } as any, 3)).rejects.toThrow(/快照太大/);
    expect(manager.save).not.toHaveBeenCalled();
  });

  it('列表：按订单反查走关联表；带上涉及的订单号与存档人姓名，不带快照', async () => {
    const qb: any = { where: jest.fn().mockReturnThis(), andWhere: jest.fn().mockReturnThis(), orderBy: jest.fn().mockReturnThis(), skip: jest.fn().mockReturnThis(), take: jest.fn().mockReturnThis(),
      getManyAndCount: jest.fn().mockResolvedValue([[{ id: '5', title: 'INV', created_by: '3', snapshot: { a: 1 } }], 1]) };
    repo.createQueryBuilder.mockReturnValue(qb);
    dsQuery = jest.fn(async (sql: string) => {
      if (sql.includes('FROM customs_doc_order l JOIN order_main')) return [{ doc_id: '5', order_id: '7', order_no: 'SO-7' }, { doc_id: '5', order_id: '8', order_no: 'SO-8' }];
      if (sql.includes('FROM sys_user')) return [{ id: '3', real_name: '船务小王' }];
      return [];
    });
    const svc = await build();
    const res: any = await svc.findAll({ order_id: 7, keyword: 'INV', page: 2, size: 500 });
    expect(qb.andWhere.mock.calls[0]).toEqual(['d.id IN (SELECT l.doc_id FROM customs_doc_order l WHERE l.order_id = :oid)', { oid: 7 }]);
    expect(qb.andWhere.mock.calls[1][1]).toEqual({ kw: '%INV%' });
    expect(qb.take).toHaveBeenCalledWith(100);
    expect(res.items[0]).toMatchObject({ orders: [{ id: 7, order_no: 'SO-7' }, { id: 8, order_no: 'SO-8' }], created_by_name: '船务小王' });
    expect(res.items[0]).not.toHaveProperty('snapshot');
  });

  it('删：存档人自己、管理员/主管可以；别人 403；不存在 404', async () => {
    const svc = await build();
    repo.findOne.mockResolvedValue({ id: 5, created_by: '3', deleted: 0 });
    await svc.remove(5, { id: 3, role: 'SHIPPING' });
    expect(repo.save).toHaveBeenLastCalledWith(expect.objectContaining({ deleted: 1 }));
    repo.findOne.mockResolvedValue({ id: 5, created_by: '3', deleted: 0 });
    await expect(svc.remove(5, { id: 4, role: 'SHIPPING' })).rejects.toThrow(/只能删自己存的/);
    repo.findOne.mockResolvedValue({ id: 5, created_by: '3', deleted: 0 });
    await svc.remove(5, { id: 1, role: 'SUPERVISOR' });
    repo.findOne.mockResolvedValue(null);
    await expect(svc.remove(5, { id: 1, role: 'ADMIN' })).rejects.toThrow(/不存在/);
  });

  it('详情带涉及的订单 id', async () => {
    const svc = await build();
    repo.findOne.mockResolvedValue({ id: 5, title: 'INV', deleted: 0 });
    linkRepo.find.mockResolvedValue([{ order_id: '7' }, { order_id: '8' }]);
    expect(await svc.findOne(5)).toMatchObject({ id: 5, order_ids: [7, 8] });
  });
});

describe('#76 D DTO', () => {
  const check = (cls: any, body: any) => validate(plainToInstance(cls, body), { whitelist: true, forbidNonWhitelisted: true });
  it('前端发的形状通过（订单 id 是字符串也认）；标题必填、订单超 50 张、未知字段被拦', async () => {
    expect(await check(CreateCustomsDocDto, { ...ok, order_ids: ['7', '8'], customer_id: '21' })).toEqual([]);
    expect((await check(CreateCustomsDocDto, { ...ok, title: '' })).length).toBeGreaterThan(0);
    expect((await check(CreateCustomsDocDto, { ...ok, order_ids: Array.from({ length: 51 }, (_, i) => i + 1) })).length).toBeGreaterThan(0);
    expect((await check(CreateCustomsDocDto, { ...ok, x: 1 })).length).toBeGreaterThan(0);
    expect(await check(QueryCustomsDocDto, { order_id: '7', page: '1' })).toEqual([]);
  });
});
