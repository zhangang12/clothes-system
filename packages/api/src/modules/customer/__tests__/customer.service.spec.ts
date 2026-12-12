import { Test } from '@nestjs/testing';
import { NotFoundException, BadRequestException } from '@nestjs/common';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { Customer } from '../customer.entity';
import { CustomerGrant } from '../customer-grant.entity';
import { CustomerContact } from '../customer-contact.entity';
import { CustomerBank } from '../customer-bank.entity';
import { CustomerExpress } from '../customer-express.entity';
import { OrderMain } from '../../order/order-main.entity';
import { Quotation } from '../../quote/quotation.entity';
import { SampleGarment } from '../../sample/sample-garment.entity';
import { CustomerService } from '../customer.service';
import { NumberingService, REDIS_CLIENT } from '../../../common/services/numbering.service';
import { CustomerGrade, CustomerType } from '@i9/types';

const mockRepo = {
  create: jest.fn().mockImplementation((v) => v),
  save: jest.fn(),
  findOne: jest.fn(),
  findAndCount: jest.fn(),
  find: jest.fn(),
  count: jest.fn(),
};
const subRepo = () => ({ create: jest.fn().mockImplementation((v) => v), find: jest.fn().mockResolvedValue([]), createQueryBuilder: jest.fn() });
const mockContactRepo = subRepo();
const mockBankRepo = subRepo();
const mockExpressRepo = subRepo();
const mockOrderRepo = { count: jest.fn() };
const mockQuoteRepo = { count: jest.fn() };
const mockSampleRepo = { count: jest.fn() };
const mockRedis = { incr: jest.fn(), expire: jest.fn(), exists: jest.fn().mockResolvedValue(1), set: jest.fn() };
const mockManager = {
  create: jest.fn().mockImplementation((_e: any, v: any) => v),
  save: jest.fn().mockImplementation((_e: any, v: any) => Promise.resolve(Array.isArray(v) ? v : { ...v, id: v.id ?? 1 })),
  delete: jest.fn().mockResolvedValue({}),
  query: jest.fn().mockResolvedValue([]),
};
const mockDataSource = { transaction: jest.fn((cb: any) => cb(mockManager)), query: jest.fn().mockResolvedValue([]) };
const mockGrantRepo = {
  find: jest.fn().mockResolvedValue([]),
  findOne: jest.fn().mockResolvedValue(null),
  create: jest.fn().mockImplementation((v: any) => v),
  save: jest.fn().mockImplementation((v: any) => Promise.resolve({ ...v, id: 1 })),
  delete: jest.fn().mockResolvedValue({ affected: 1 }),
};

const CONTACTS = [{ name: '张建国', mobile: '13901588888' }];

describe('CustomerService', () => {
  let service: CustomerService;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockOrderRepo.count.mockResolvedValue(0);
    mockQuoteRepo.count.mockResolvedValue(0);
    mockSampleRepo.count.mockResolvedValue(0);
    mockRepo.count.mockResolvedValue(0);
    [mockContactRepo, mockBankRepo, mockExpressRepo].forEach((r) => r.find.mockResolvedValue([]));
    mockDataSource.transaction.mockImplementation((cb: any) => cb(mockManager));
    mockGrantRepo.find.mockResolvedValue([]);
    mockGrantRepo.findOne.mockResolvedValue(null);
    const module = await Test.createTestingModule({
      providers: [
        CustomerService,
        NumberingService,
        { provide: getRepositoryToken(Customer), useValue: mockRepo },
        { provide: getRepositoryToken(CustomerGrant), useValue: mockGrantRepo },
        { provide: getRepositoryToken(CustomerContact), useValue: mockContactRepo },
        { provide: getRepositoryToken(CustomerBank), useValue: mockBankRepo },
        { provide: getRepositoryToken(CustomerExpress), useValue: mockExpressRepo },
        { provide: getRepositoryToken(OrderMain), useValue: mockOrderRepo },
        { provide: getRepositoryToken(Quotation), useValue: mockQuoteRepo },
        { provide: getRepositoryToken(SampleGarment), useValue: mockSampleRepo },
        { provide: DataSource, useValue: mockDataSource },
        { provide: REDIS_CLIENT, useValue: mockRedis },
      ],
    }).compile();
    service = module.get(CustomerService);
  });

  describe('create()', () => {
    it('UT-CUS-01: generates CM-prefixed customer_no (中间商) and created_by', async () => {
      mockRedis.incr.mockResolvedValue(3);
      const result = await service.create(
        { name: '美国ABC公司', type: CustomerType.MIDDLEMAN, grade: CustomerGrade.A, currency: 'USD', contacts: CONTACTS } as any,
        42,
      );
      const savedArg = mockManager.save.mock.calls[0][1];
      expect(savedArg).toMatchObject({ customer_no: 'CM003', created_by: 42 });
      expect(result.customer_no).toBe('CM003');
    });

    it('UT-CUS-14: type=BUYER 无关联中间商也可创建（2026-07-27 用户反馈放宽：直接客户没有中间商）', async () => {
      mockRedis.incr.mockResolvedValue(4);
      const result = await service.create(
        { name: 'H&M', type: CustomerType.BUYER, contacts: CONTACTS } as any, 1,
      );
      expect(result.customer_no).toBe('FE004');
    });

    it('B043 不传/空白 name → 400，且不发号（客户编号不跳号）、不写库', async () => {
      await expect(service.create({ type: CustomerType.MIDDLEMAN, contacts: CONTACTS } as any, 1))
        .rejects.toThrow(BadRequestException);
      await expect(service.create({ name: '   ', type: CustomerType.MIDDLEMAN, contacts: CONTACTS } as any, 1))
        .rejects.toThrow('客户名称不能为空');
      expect(mockRedis.incr).not.toHaveBeenCalled();
      expect(mockManager.save).not.toHaveBeenCalled();
    });

    it('B061 develop_date 缺省取本地日历日（不是 UTC 日期）', async () => {
      jest.useFakeTimers().setSystemTime(new Date(2026, 8, 20, 1, 30, 0)); // 本地 09-20 01:30，UTC 仍是 09-19（+08:00 进程）
      try {
        mockRedis.incr.mockResolvedValue(6);
        await service.create({ name: '凌晨客户', type: CustomerType.MIDDLEMAN, contacts: CONTACTS } as any, 1);
        const savedArg = mockManager.save.mock.calls[0][1];
        expect(savedArg.develop_date).toBe('2026-09-20');
      } finally { jest.useRealTimers(); }
    });

    it('UT-CUS-15: throws when contacts empty (保存前·联系人非空校验)', async () => {
      mockRedis.incr.mockResolvedValue(5);
      await expect(service.create(
        { name: 'NoContact', type: CustomerType.MIDDLEMAN } as any, 1,
      )).rejects.toThrow(BadRequestException);
    });
  });

  describe('findAll()', () => {
    it('UT-CUS-02: returns paginated list without filters', async () => {
      mockRepo.findAndCount.mockResolvedValue([[{ id: 1 }], 1]);
      const result = await service.findAll({ page: 1, size: 20 } as any);
      expect(result.total).toBe(1);
      expect(result.page).toBe(1);
    });

    it('UT-CUS-03: keyword searches across design-specified fields', async () => {
      mockRepo.findAndCount.mockResolvedValue([[], 0]);
      await service.findAll({ page: 1, size: 20, keyword: 'ABC' } as any);
      const call = mockRepo.findAndCount.mock.calls[0][0];
      expect(Array.isArray(call.where)).toBe(true);
      expect(call.where.length).toBeGreaterThanOrEqual(5);
    });

    it('UT-CUS-04: filters by grade when provided', async () => {
      mockRepo.findAndCount.mockResolvedValue([[], 0]);
      await service.findAll({ page: 1, size: 20, grade: CustomerGrade.A } as any);
      const call = mockRepo.findAndCount.mock.calls[0][0];
      expect(call.where).toMatchObject({ grade: CustomerGrade.A });
    });

    it('UT-CUS-16: filters by customer type when provided (#221: BUYER/MIDDLEMAN include BOTH)', async () => {
      mockRepo.findAndCount.mockResolvedValue([[], 0]);
      await service.findAll({ page: 1, size: 20, type: CustomerType.BUYER } as any);
      const callBuyer = mockRepo.findAndCount.mock.calls[0][0];
      expect(callBuyer.where.type).toMatchObject({ _type: 'in', _value: [CustomerType.BUYER, CustomerType.BOTH] });

      await service.findAll({ page: 1, size: 20, type: CustomerType.MIDDLEMAN } as any);
      const callMid = mockRepo.findAndCount.mock.calls[1][0];
      expect(callMid.where.type).toMatchObject({ _type: 'in', _value: [CustomerType.MIDDLEMAN, CustomerType.BOTH] });

      await service.findAll({ page: 1, size: 20, type: CustomerType.BOTH } as any);
      const callBoth = mockRepo.findAndCount.mock.calls[2][0];
      expect(callBoth.where).toMatchObject({ type: CustomerType.BOTH });
    });

    it('UT-CUS-221: create BOTH customer uses CM prefix and persists type=BOTH', async () => {
      mockRedis.incr.mockResolvedValue(12);
      const res = await service.create(
        { name: '既是中间商又是买家公司', type: CustomerType.BOTH, contacts: CONTACTS } as any, 1,
      );
      expect(res.customer_no).toBe('CM012');
      expect(res.type).toBe(CustomerType.BOTH);
    });

    it('B063 keyword 与同名高级筛选（trade_country）同用时为 AND，不被 OR 分支覆盖', async () => {
      mockRepo.findAndCount.mockResolvedValue([[], 0]);
      await service.findAll({ page: 1, size: 20, keyword: 'ABC', trade_country: '美国' } as any);
      const where = mockRepo.findAndCount.mock.calls[0][0].where;
      expect(Array.isArray(where)).toBe(true);
      for (const w of where) {
        const tc = w.trade_country as any;
        expect(tc).toBeDefined();
        if (tc._type === 'and') {
          // trade_country 自己那条 OR 分支：筛选值 与 关键词 两个 Like 同时成立
          const vals = tc._value.map((op: any) => op._value);
          expect(vals).toEqual(expect.arrayContaining(['%美国%', '%ABC%']));
        } else {
          // 其它分支：高级筛选原样保留
          expect(tc._type).toBe('like');
          expect(tc._value).toBe('%美国%');
        }
      }
      expect(where.some((w: any) => w.trade_country._type === 'and')).toBe(true);
    });

    it('UT-CUS-05: calculates correct skip for page 2', async () => {
      mockRepo.findAndCount.mockResolvedValue([[], 0]);
      await service.findAll({ page: 2, size: 15 } as any);
      expect(mockRepo.findAndCount).toHaveBeenCalledWith(expect.objectContaining({ skip: 15, take: 15 }));
    });
  });

  describe('findOne()', () => {
    it('UT-CUS-06: returns entity with contacts/banks/expresses', async () => {
      mockRepo.findOne.mockResolvedValue({ id: 1, deleted: 0, name: 'A' });
      mockContactRepo.find.mockResolvedValue([{ id: 1 }]);
      const result = await service.findOne(1);
      expect(result).toMatchObject({ id: 1, name: 'A' });
      expect(result.contacts).toHaveLength(1);
      expect(result.banks).toEqual([]);
    });

    it('UT-CUS-07: throws NotFoundException when not found', async () => {
      mockRepo.findOne.mockResolvedValue(null);
      await expect(service.findOne(999)).rejects.toThrow(NotFoundException);
    });
  });

  describe('toggleStatus()', () => {
    it('UT-CUS-08: toggles status from 1 to 0', async () => {
      mockRepo.findOne.mockResolvedValue({ id: 1, status: 1, deleted: 0 });
      mockRepo.save.mockResolvedValue({ id: 1, status: 0 });
      await service.toggleStatus(1);
      expect(mockRepo.save).toHaveBeenCalledWith(expect.objectContaining({ status: 0 }));
    });

    it('UT-CUS-09: toggles status from 0 to 1', async () => {
      mockRepo.findOne.mockResolvedValue({ id: 1, status: 0, deleted: 0 });
      mockRepo.save.mockResolvedValue({ id: 1, status: 1 });
      await service.toggleStatus(1);
      expect(mockRepo.save).toHaveBeenCalledWith(expect.objectContaining({ status: 1 }));
    });

    it('B042 停用时统计未完成订单必须排除已软删（deleted:0），否则永远停不掉', async () => {
      mockRepo.findOne.mockResolvedValue({ id: 1, status: 1, deleted: 0 });
      mockRepo.save.mockResolvedValue({ id: 1, status: 0 });
      await service.toggleStatus(1);
      expect(mockOrderRepo.count).toHaveBeenCalledWith({ where: expect.objectContaining({ customer_id: 1, deleted: 0 }) });
    });

    it('UT-CUS-13: throws when disabling a customer with open (non-DONE) orders', async () => {
      mockRepo.findOne.mockResolvedValue({ id: 1, status: 1, deleted: 0 });
      mockOrderRepo.count.mockResolvedValue(2);
      await expect(service.toggleStatus(1)).rejects.toThrow('未完成订单');
      expect(mockRepo.save).not.toHaveBeenCalled();
    });
  });

  describe('remove()', () => {
    it('UT-CUS-10: sets deleted=1 (logical delete) when not referenced', async () => {
      mockRepo.findOne.mockResolvedValue({ id: 1, deleted: 0 });
      mockRepo.save.mockResolvedValue({ id: 1, deleted: 1 });
      await service.remove(1);
      expect(mockRepo.save).toHaveBeenCalledWith(expect.objectContaining({ deleted: 1 }));
    });

    it('UT-CUS-17: blocks delete when referenced by downstream docs (C3)', async () => {
      mockRepo.findOne.mockResolvedValue({ id: 1, deleted: 0 });
      mockQuoteRepo.count.mockResolvedValue(1);
      await expect(service.remove(1)).rejects.toThrow('无法删除');
      expect(mockRepo.save).not.toHaveBeenCalled();
    });
  });

  describe('listForSelect()', () => {
    it('UT-CUS-11: returns only enabled (status=1, deleted=0) customers', async () => {
      mockRepo.find.mockResolvedValue([]);
      await service.listForSelect();
      expect(mockRepo.find).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ status: 1, deleted: 0 }),
      }));
    });

    it('UT-CUS-12: filters by grade when provided', async () => {
      mockRepo.find.mockResolvedValue([]);
      await service.listForSelect(CustomerGrade.A);
      expect(mockRepo.find).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ grade: CustomerGrade.A }),
      }));
    });
  });

  // ===== 客户机密授权（设计稿 01 v1.3：行级可见 = 创建人/被授权人/管理员）=====
  describe('机密授权', () => {
    const biz = { id: 8, role: 'BUSINESS' };

    it('UT-CUS-G1: 非管理员 findAll 仅见 自建+被授权 客户（其余行级隐藏）', async () => {
      mockGrantRepo.find.mockResolvedValue([{ customer_id: 3 }]);
      mockRepo.find.mockResolvedValue([{ id: 5 }]); // 自建
      mockRepo.findAndCount.mockResolvedValue([[], 0]);
      await service.findAll({ page: 1, size: 20 } as any, biz);
      const where = mockRepo.findAndCount.mock.calls[0][0].where;
      const cond = Array.isArray(where) ? where[0] : where;
      expect(cond.id).toBeDefined(); // In([3,5])
      expect(JSON.stringify(cond.id)).toContain('3');
      expect(JSON.stringify(cond.id)).toContain('5');
    });

    it('UT-CUS-G1b: 无任何可见客户时 findAll 强制空集（In([0])），不放行全量', async () => {
      mockGrantRepo.find.mockResolvedValue([]);
      mockRepo.find.mockResolvedValue([]);
      mockRepo.findAndCount.mockResolvedValue([[], 0]);
      await service.findAll({ page: 1, size: 20 } as any, biz);
      const where = mockRepo.findAndCount.mock.calls[0][0].where;
      const cond = Array.isArray(where) ? where[0] : where;
      expect(JSON.stringify(cond.id)).toContain('0');
    });

    it('UT-CUS-G2: 未授权 findOne → 404（与不存在同响应，防探测机密客户）', async () => {
      mockGrantRepo.find.mockResolvedValue([]);
      mockRepo.find.mockResolvedValue([]);
      await expect(service.findOne(99, biz)).rejects.toThrow(NotFoundException);
    });

    it('UT-CUS-G2b: 管理员 findOne 不受行级限制', async () => {
      mockRepo.findOne.mockResolvedValue({ id: 99, name: '机密客户', deleted: 0 });
      const r: any = await service.findOne(99, { id: 1, role: 'ADMIN' });
      expect(r.name).toBe('机密客户');
    });

    it('UT-CUS-G3: grantBatch 多客户×多用户批量授权', async () => {
      mockGrantRepo.find.mockResolvedValue([]);
      const r = await service.grantBatch([1, 2], [8, 9], false, 1);
      expect(r.created).toBe(4);
      const savedRows = mockGrantRepo.save.mock.calls.flatMap((c: any[]) => (Array.isArray(c[0]) ? c[0] : [c[0]]));
      expect(savedRows).toHaveLength(4);
    });

    it('B125 grantBatch 不再逐对 findOne+save：一次 find 查已有授权，更新与新建各自批量 save', async () => {
      // 3 客户 × 4 人 = 12 对，其中 (1,8) 已有授权
      mockGrantRepo.find.mockResolvedValue([{ id: 99, customer_id: '1', user_id: '8', can_edit: 0 }]);
      const r = await service.grantBatch([1, 2, 3], [8, 9, 10, 11], true, 1, '2026-12-31', '备注');
      expect(r).toEqual({ created: 11, updated: 1, customers: 3, users: 4 });
      expect(mockGrantRepo.findOne).not.toHaveBeenCalled();
      expect(mockGrantRepo.find).toHaveBeenCalledTimes(1);
      // 最多两次 save（一批更新 + 一批新建），而不是 12 次
      expect(mockGrantRepo.save.mock.calls.length).toBeLessThanOrEqual(2);
      const savedRows = mockGrantRepo.save.mock.calls.flatMap((c: any[]) => (Array.isArray(c[0]) ? c[0] : [c[0]]));
      expect(savedRows).toHaveLength(12);
      const upd = savedRows.find((g: any) => g.id === 99);
      expect(upd).toMatchObject({ can_edit: 1, expire_at: '2026-12-31', remark: '备注' });
      expect(savedRows.filter((g: any) => g.id !== 99).every((g: any) => g.can_edit === 1 && g.created_by === 1)).toBe(true);
    });

    it('B125 输入里重复的 id 去重，不会对同一对 (客户,用户) 插两行撞唯一键', async () => {
      mockGrantRepo.find.mockResolvedValue([]);
      const r = await service.grantBatch([1, 1, 2], [8, 8], false, 1);
      // 去重后是 2 个客户 × 1 个用户 = 2 对，不是按原始长度 3×2=6
      expect(r).toEqual({ created: 2, updated: 0, customers: 2, users: 1 });
      const savedRows = mockGrantRepo.save.mock.calls.flatMap((c: any[]) => (Array.isArray(c[0]) ? c[0] : [c[0]]));
      expect(savedRows.map((g: any) => `${g.customer_id}:${g.user_id}`).sort()).toEqual(['1:8', '2:8']);
    });

    it('B101 授权清单的 expire_at：裸 SQL 回来的 Date（+08:00 本地零点）归一成 YYYY-MM-DD，不再早一天', async () => {
      // mysql2 按连接时区把 DATE '2026-09-20' 解析成本地 2026-09-20 00:00:00
      const localMidnight = new Date(2026, 8, 20, 0, 0, 0);
      mockDataSource.query.mockResolvedValueOnce([
        { id: 1, customer_id: 3, user_id: 8, expire_at: localMidnight, username: 'u' },
        { id: 2, customer_id: 3, user_id: 9, expire_at: null, username: 'v' },
        { id: 3, customer_id: 3, user_id: 10, expire_at: '2026-10-01', username: 'w' },
      ]);
      const rows = await service.getGrants(3);
      expect(rows[0].expire_at).toBe('2026-09-20');
      expect(rows[1].expire_at).toBeNull();
      expect(rows[2].expire_at).toBe('2026-10-01');
      expect(JSON.stringify(rows[0])).toContain('"expire_at":"2026-09-20"');
    });

    it('UT-CUS-G4: 仅查看授权的用户 update → Forbidden（无修改权限）', async () => {
      mockRepo.findOne.mockResolvedValue({ id: 3, name: 'X', created_by: 1, deleted: 0, type: 'MIDDLEMAN' });
      mockGrantRepo.findOne.mockResolvedValue({ customer_id: 3, user_id: 8, can_edit: 0 });
      await expect(service.update(3, { name: '改名' } as any, biz)).rejects.toThrow('仅有查看权限');
    });

    const isBuyerQuery = (opts: any) =>
      opts?.where?.type === 'BUYER'
      || (opts?.where?.type?._type === 'in' && opts.where.type._value?.includes('BUYER'));

    it('UT-CUS-G6: 中间商授权自动带上它名下的最终买家（related_middleman 逗号串，认 id 不认名字）', async () => {
      mockGrantRepo.find.mockResolvedValue([{ customer_id: 31 }]);
      mockRepo.find.mockImplementation(async (opts: any) => (isBuyerQuery(opts)
        ? [
          { id: 32, related_middleman: '31' },
          { id: 33, related_middleman: '25,31' },
          { id: 34, related_middleman: null },
          { id: 3, related_middleman: '客户测试_dt' },
          { id: 26, related_middleman: '25' },
        ]
        : [])); // 自建：无
      const ids = await service.visibleCustomerIds(biz);
      expect([...ids!].sort((a, b) => a - b)).toEqual([31, 32, 33]);
    });

    it('UT-CUS-G6b: 什么授权都没有时不去查买家表，也不会因空 Set 带出任何买家', async () => {
      mockGrantRepo.find.mockResolvedValue([]);
      mockRepo.find.mockImplementation(async (opts: any) => (isBuyerQuery(opts) ? [{ id: 32, related_middleman: '31' }] : []));
      expect(await service.visibleCustomerIds(biz)).toEqual([]);
      expect(mockRepo.find.mock.calls.some((c: any[]) => isBuyerQuery(c[0]))).toBe(false);
    });

    it('UT-CUS-G7: 随中间商带出来的买家只能看：update → 403 说明「随授权带出」，而不是 404', async () => {
      mockRepo.findOne.mockResolvedValue({ id: 32, name: '荟品仓', created_by: 6, deleted: 0, type: 'BUYER' });
      mockGrantRepo.findOne.mockResolvedValue(null); // 对这家买家没有直接授权
      mockGrantRepo.find.mockResolvedValue([{ customer_id: 31 }]);
      mockRepo.find.mockImplementation(async (opts: any) => (isBuyerQuery(opts) ? [{ id: 32, related_middleman: '31' }] : []));
      await expect(service.update(32, { name: '改名' } as any, biz)).rejects.toThrow(/随其关联中间商的授权带出/);
    });

    it('UT-CUS-G5: create 保存后自动为创建人登记机密权限（can_edit=1）', async () => {
      mockRedis.incr.mockResolvedValue(9);
      await service.create({ name: '新客户', type: CustomerType.MIDDLEMAN, contacts: CONTACTS } as any, 42);
      const grantSave = mockManager.save.mock.calls.find(
        (c: any[]) => c[1] && !Array.isArray(c[1]) && c[1].user_id === 42 && c[1].can_edit === 1,
      );
      expect(grantSave).toBeTruthy();
    });

    it('UT-CUS-G6: 联系人检索与可见集做真交集——id 子串不误命中（回归 H5）', async () => {
      // 可见集仅 {12}；联系人检索命中 12 和 1（旧实现用 JSON 子串匹配，In([12]) 含 "1" 会误放行 id=1）
      mockGrantRepo.find.mockResolvedValue([{ customer_id: 12 }]);
      mockRepo.find.mockResolvedValue([]);
      const qb = {
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        getRawMany: jest.fn().mockResolvedValue([{ cid: 12 }, { cid: 1 }]),
      };
      (mockContactRepo as any).createQueryBuilder.mockReturnValue(qb);
      mockRepo.findAndCount.mockResolvedValue([[], 0]);
      await service.findAll({ page: 1, size: 20, contact: '张' } as any, biz);
      const where = mockRepo.findAndCount.mock.calls[0][0].where;
      const cond = Array.isArray(where) ? where[0] : where;
      const inValues = (cond.id as any).value ?? (cond.id as any)._value;
      expect(inValues).toEqual([12]); // 仅保留真交集，id=1 不得混入
    });
  });

  describe('update() 改名同步快照', () => {
    it('B041 中间商名快照只同步「本来就有中间商名」的行，直接客户报价/样衣/订单留空的不被强塞买家名', async () => {
      mockRepo.findOne.mockResolvedValue({ id: 5, name: '旧名', created_by: 1, deleted: 0, type: 'BUYER' });
      await service.update(5, { name: '新名' } as any, { id: 1, role: 'ADMIN' });
      const sqls = mockManager.query.mock.calls.map((c: any[]) => String(c[0]).replace(/\s+/g, ' '));
      const midSyncs = sqls.filter((q) => /SET middleman_name = \?/.test(q));
      expect(midSyncs).toHaveLength(3); // quotation / sample_garment / order_main
      for (const q of midSyncs) {
        expect(q).toMatch(/middleman_name IS NOT NULL/);
        expect(q).toMatch(/middleman_name <> ''/);
      }
      // 买家名快照按 buyer_id 同步，本就只命中真有买家的行，口径不变
      expect(sqls.filter((q) => /SET buyer_name = \?/.test(q))).toHaveLength(2);
      expect(mockManager.query.mock.calls.every((c: any[]) => c[1][0] === '新名' && c[1][1] === 5)).toBe(true);
    });

    it('B041 没改名不发任何同步 SQL', async () => {
      mockRepo.findOne.mockResolvedValue({ id: 5, name: '同名', created_by: 1, deleted: 0, type: 'BUYER' });
      await service.update(5, { name: '同名', city: '上海' } as any, { id: 1, role: 'ADMIN' });
      expect(mockManager.query).not.toHaveBeenCalled();
    });
  });
});
