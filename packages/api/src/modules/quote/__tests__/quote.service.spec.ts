/**
 * 报价机密行级安全回归（BUG排查报告-2026-07-19）
 * H4: 列表查询参数 customer_id 与机密可见集求交集，不可见 → 强制空结果，绝不覆盖 secretCond
 * H6: 写操作统一可见性断言，越权与「不存在」同响应 404（防探测）
 */
import { Test } from '@nestjs/testing';
import { NotFoundException, BadRequestException } from '@nestjs/common';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, In, Like, And, Or, Equal, IsNull } from 'typeorm';
import { QuoteService } from '../quote.service';
import { Quotation } from '../quotation.entity';
import { QuotationItem } from '../quotation-item.entity';
import { QuotationFee } from '../quotation-fee.entity';
import { Customer } from '../../customer/customer.entity';
import { SampleGarment } from '../../sample/sample-garment.entity';
import { SampleMaterial } from '../../sample/sample-material.entity';
import { OrderMain } from '../../order/order-main.entity';
import { CustomerService } from '../../customer/customer.service';
import { ChangeLogService } from '../../../common/changelog/change-log.service';
import { OrderService } from '../../order/order.service';
import { NumberingService } from '../../../common/services/numbering.service';
import { SysConfigService } from '../../../common/config/sys-config.service';
import { toLocalDateStr } from '../../../common/utils/local-date';
import { QuoteStatus } from '@i9/types';
import { withCompany } from '../../../common/company-scope';

const mockQuoteRepo = {
  findOne: jest.fn(),
  find: jest.fn().mockResolvedValue([]),
  findAndCount: jest.fn(),
  save: jest.fn(),
  update: jest.fn().mockResolvedValue({affected:1}),
  create: jest.fn().mockImplementation((v) => v),
};
const subRepo = () => ({
  find: jest.fn().mockResolvedValue([]),
  findOne: jest.fn(),
  update: jest.fn(),
  create: jest.fn().mockImplementation((v) => v),
});
const mockItemRepo = subRepo();
const mockFeeRepo = subRepo();
const mockCustomerRepo = subRepo();
const mockSampleRepo = subRepo();
const mockSampleMaterialRepo = subRepo();
const mockCustomerService = { visibleCustomerIds: jest.fn() };
const mockChangeLog = { record: jest.fn().mockResolvedValue(undefined) };
const mockOrderService = {
  removeDraft: jest.fn().mockResolvedValue(undefined),
  listByQuote: jest.fn().mockResolvedValue([]),
  create: jest.fn(),
  importFromQuote: jest.fn(),
  remove: jest.fn().mockResolvedValue(undefined),
};
const mockNumbering = { next: jest.fn() };
const mockConfig = { getNumber: jest.fn().mockResolvedValue(0) };
const mockOrderRepo = { find: jest.fn().mockResolvedValue([]) };
// 事务 manager：状态流转/明细读写现在都走它(B065/B084)；find 按实体分发，findOne 是加锁重查
const mockTxManager = {
  update: jest.fn(),
  save: jest.fn((_: any, v: any) => Promise.resolve(v)),
  find: jest.fn(),
  findOne: jest.fn(),
  create: jest.fn((_: any, v: any) => v),
  delete: jest.fn(),
  query: jest.fn().mockResolvedValue([]), // #218 供应商→工厂档案精确匹配
};
const txFind = (map: Map<any, any[]>) => mockTxManager.find.mockImplementation((e: any) => Promise.resolve(map.get(e) ?? []));
const mockDataSource = {
  transaction: jest.fn((isolationOrRun: any, run?: any) => (run ?? isolationOrRun)(mockTxManager)),
  query: jest.fn(),
  getRepository: jest.fn().mockReturnValue(mockOrderRepo),
};

// 非授权业务员：机密可见集仅客户 1/2/3
const BIZ_USER = { id: 7, role: 'BUSINESS' };

describe('报价机密行级安全 (H4/H6)', () => {
  let service: QuoteService;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockTxManager.find.mockReset().mockResolvedValue([]);
    mockTxManager.findOne.mockReset().mockImplementation(async (entity, options) => {
      if (entity === Quotation) return mockQuoteRepo.findOne(options);
      if (entity === Customer) return mockCustomerRepo.findOne(options);
      if (entity === SampleGarment) return mockSampleRepo.findOne(options);
      return null;
    });
    mockTxManager.save.mockReset().mockImplementation((_: any, v: any) => Promise.resolve(v));
    mockCustomerService.visibleCustomerIds.mockResolvedValue([1, 2, 3]);
    const module = await Test.createTestingModule({
      providers: [
        QuoteService,
        { provide: getRepositoryToken(Quotation), useValue: mockQuoteRepo },
        { provide: getRepositoryToken(QuotationItem), useValue: mockItemRepo },
        { provide: getRepositoryToken(QuotationFee), useValue: mockFeeRepo },
        { provide: getRepositoryToken(Customer), useValue: mockCustomerRepo },
        { provide: getRepositoryToken(SampleGarment), useValue: mockSampleRepo },
        { provide: getRepositoryToken(SampleMaterial), useValue: mockSampleMaterialRepo },
        { provide: CustomerService, useValue: mockCustomerService },
        { provide: ChangeLogService, useValue: mockChangeLog },
        { provide: OrderService, useValue: mockOrderService },
        { provide: NumberingService, useValue: mockNumbering },
        { provide: SysConfigService, useValue: mockConfig },
        { provide: DataSource, useValue: mockDataSource },
      ],
    }).compile();
    service = module.get(QuoteService);
  });

  describe('findAll() H4: customer_id 与机密可见集求交集', () => {
    it('UT-QUO-H4-01: 查询不可见客户 → 强制空结果(In([0]))，不覆盖 secretCond', async () => {
      mockQuoteRepo.findAndCount.mockResolvedValue([[], 0]);
      await service.findAll({ page: 1, size: 20, customer_id: 99 } as any, BIZ_USER);
      const where: any = mockQuoteRepo.findAndCount.mock.calls[0][0].where;
      expect(where.customer_id).toEqual(In([0]));
    });

    it('UT-QUO-H4-02: 查询可见客户 → customer_id 原值生效（可见集子集）', async () => {
      mockQuoteRepo.findAndCount.mockResolvedValue([[{ id: 1 }], 1]);
      await service.findAll({ page: 1, size: 20, customer_id: 2 } as any, BIZ_USER);
      const where: any = mockQuoteRepo.findAndCount.mock.calls[0][0].where;
      expect(where.customer_id).toBe(2);
    });

    it('UT-QUO-H4-03: 管理员（可见集=null）不受限 → customer_id 原值生效', async () => {
      mockCustomerService.visibleCustomerIds.mockResolvedValue(null);
      mockQuoteRepo.findAndCount.mockResolvedValue([[], 0]);
      await service.findAll({ page: 1, size: 20, customer_id: 99 } as any, { id: 1, role: 'ADMIN' });
      const where: any = mockQuoteRepo.findAndCount.mock.calls[0][0].where;
      expect(where.customer_id).toBe(99);
    });
  });

  describe('写操作 H6: 越权与「不存在」同响应 404', () => {
    it('UT-QUO-H6-01: update 命中不可见客户报价 → NotFoundException（防探测）', async () => {
      mockQuoteRepo.findOne.mockResolvedValue({ id: 5, customer_id: 99, buyer_id: null, status: QuoteStatus.DRAFT });
      await expect(service.update(5, { styleNo: 'X' } as any, BIZ_USER)).rejects.toThrow(NotFoundException);
    });

    it('UT-QUO-H6-02: remove 经 buyer_id 维度命中不可见 → NotFoundException', async () => {
      mockQuoteRepo.findOne.mockResolvedValue({ id: 6, customer_id: 1, buyer_id: 88, status: QuoteStatus.DRAFT });
      await expect(service.remove(6, BIZ_USER)).rejects.toThrow(NotFoundException);
    });

    it('UT-QUO-H6-03: 可见客户报价 → remove 正常放行（回归防误伤）', async () => {
      const quote = { id: 7, customer_id: 2, buyer_id: null, status: QuoteStatus.DRAFT, deleted: 0 };
      mockQuoteRepo.findOne.mockResolvedValue(quote);
      await service.remove(7, BIZ_USER);
      expect(mockQuoteRepo.save).toHaveBeenCalledWith(expect.objectContaining({ deleted: 1 }));
    });
  });

  describe('共享报价原单编辑', () => {
    const sharedDraft = () => ({ id: 45, company_id: null, quote_no: 'Q-SHARED', customer_id: 1,
      status: QuoteStatus.DRAFT, exchange_rate: 2, profit_rate: 0, sample_id: '75', sample_no: 'S-75' });

    it.each([11, 22])('公司 %s 可编辑相同原单和旧样衣关联，保存后仍共享', async company => {
      mockQuoteRepo.findOne.mockResolvedValue(sharedDraft());
      const result = await withCompany(company, () => service.update(45, {
        sampleId: 75, items: [{ itemName: '面布', quoteUsage: 2, rmbPrice: 7, lossRate: 0 }],
        fees: [{ feeName: '加工费', rmbPrice: 3, quoteUsage: 2 }],
      }, BIZ_USER));
      expect(mockTxManager.findOne).toHaveBeenCalledWith(Quotation, {
        where: { id: 45, deleted: 0, company_id: Or(Equal(company), IsNull()) }, lock: { mode: 'pessimistic_write' },
      });
      // 旧样衣关联不再当成「新选择」去校验（shared 的 sampleForEdit 用 company_id: IsNull()）；
      // #218 供应商同步会按当前主体范围读同一样衣，是另一条查询形状，允许且只允许这一次
      expect(mockSampleRepo.findOne).toHaveBeenCalledTimes(1);
      expect(mockSampleRepo.findOne.mock.calls[0][0].where).toMatchObject({
        id: 75, deleted: 0, company_id: Or(Equal(company), IsNull()),
      });
      expect(result).toMatchObject({ id: 45, quote_no: 'Q-SHARED', company_id: null, rmb_total: 20, usd_total: 10 });
    });

    it.each([QuoteStatus.QUOTED, QuoteStatus.ORDERED, QuoteStatus.VOID])('共享单在 %s 时仍锁定明细', async status => {
      mockQuoteRepo.findOne.mockResolvedValue({ ...sharedDraft(), status });
      await expect(withCompany(11, () => service.update(45, { items: [] }, BIZ_USER))).rejects.toThrow('只有草稿/客户调整');
      expect(mockTxManager.delete).not.toHaveBeenCalled();
    });

    it('共享单只允许新关联/导入共享样衣', async () => {
      mockQuoteRepo.findOne.mockResolvedValue(sharedDraft());
      mockSampleRepo.findOne.mockResolvedValue(null);
      await expect(withCompany(11, () => service.update(45, { sampleId: 76 }, BIZ_USER))).rejects.toThrow('共享样衣');
      await expect(withCompany(11, () => service.importFromSample(45, 76, BIZ_USER))).rejects.toThrow('共享样衣');
      expect(mockSampleRepo.findOne).toHaveBeenCalledWith({ where: { id: 76, deleted: 0, company_id: IsNull() } });
      expect(mockTxManager.save).not.toHaveBeenCalled();
      mockSampleRepo.findOne.mockResolvedValue({ id: 77, sample_no: 'S-77', company_id: null });
      const result = await withCompany(22, () => service.importFromSample(45, 77, BIZ_USER));
      expect(result).toMatchObject({ id: 45, company_id: null, sample_id: 77, sample_no: 'S-77' });
    });
  });

  describe('客户变更快照联动刷新（用户反馈：改最终客户列表不更新）', () => {
    it('UT-QUO-UP-01: update 改 buyerId → buyer_name/buyer_no 快照同步刷新', async () => {
      const quote = { id: 8, customer_id: 1, buyer_id: 2, buyer_name: '旧买家', buyer_no: 'OLD', status: QuoteStatus.DRAFT, deleted: 0 };
      mockQuoteRepo.findOne.mockResolvedValue(quote);
      mockCustomerRepo.findOne.mockResolvedValue({ id: 3, name: '新买家', customer_no: 'NEW001' });
      mockTxManager.save.mockImplementation((_: any, v: any) => Promise.resolve(v));
      await service.update(8, { buyerId: 3 } as any, BIZ_USER);
      expect(quote.buyer_id).toBe(3);
      expect(quote.buyer_name).toBe('新买家');
      expect(quote.buyer_no).toBe('NEW001');
    });

    it('UT-QUO-UP-02: update 改 middlemanId → customer_id/middleman_name 同步刷新', async () => {
      const quote = { id: 9, customer_id: 1, middleman_name: '旧中间商', buyer_id: null, status: QuoteStatus.DRAFT, deleted: 0 };
      mockQuoteRepo.findOne.mockResolvedValue(quote);
      mockCustomerRepo.findOne.mockResolvedValue({ id: 2, name: '新中间商' });
      await service.update(9, { middlemanId: 2 } as any, BIZ_USER);
      expect(quote.customer_id).toBe(2);
      expect(quote.middleman_name).toBe('新中间商');
    });

    it('UT-QUO-UP-03: update 清空 buyerId → 快照一并清空', async () => {
      const quote = { id: 10, customer_id: 1, buyer_id: 2, buyer_name: '买家', buyer_no: 'B1', status: QuoteStatus.DRAFT, deleted: 0 };
      mockQuoteRepo.findOne.mockResolvedValue(quote);
      await service.update(10, { buyerId: null } as any, BIZ_USER);
      expect(quote.buyer_id).toBeNull();
      expect(quote.buyer_name).toBeNull();
      expect(quote.buyer_no).toBeNull();
    });
  });

  describe('撤回调整 revert（用户反馈：报价需要撤回调整）', () => {
    // revert 现在在事务里锁行重查(B065)：预读 mockQuoteRepo.findOne 只管 404/可见性，状态以加锁读到的 mockTxManager.findOne 为准
    const arm = (quote: any) => { mockQuoteRepo.findOne.mockResolvedValue(quote); mockTxManager.findOne.mockResolvedValue(quote); };

    it('UT-QUO-RV-01: 已报价 → 客户调整，并清审批状态（重新发出须重走阈值审批）', async () => {
      const quote = { id: 11, customer_id: 1, buyer_id: null, status: QuoteStatus.QUOTED, deleted: 0, approval_status: 'APPROVED' };
      arm(quote);
      await service.revert(11, BIZ_USER);
      // 断言实体被就地改写（save mock 无返回值实现）
      expect(quote.status).toBe(QuoteStatus.ADJUSTING);
      expect(quote.approval_status).toBe('NONE');
      expect(mockTxManager.save).toHaveBeenCalledWith(Quotation, quote);
    });

    it('UT-QUO-RV-02: 已成单 + 关联订单全为草稿 → 草稿单随报价一并软删，报价回客户调整', async () => {
      const quote = { id: 12, customer_id: 1, buyer_id: null, status: QuoteStatus.ORDERED, deleted: 0, approval_status: 'NONE' };
      arm(quote);
      txFind(new Map([[OrderMain, [
        { id: 21, order_no: 'O-1', status: 'DRAFT' },
        { id: 22, order_no: 'O-2', status: 'DRAFT' },
      ]]]));
      const r = await service.revert(12, BIZ_USER);
      expect(mockOrderService.removeDraft).toHaveBeenCalledTimes(2);
      expect(mockOrderService.removeDraft).toHaveBeenCalledWith(mockTxManager, 21, BIZ_USER, 12);
      expect(mockOrderService.removeDraft).toHaveBeenCalledWith(mockTxManager, 22, BIZ_USER, 12);
      expect(r.status).toBe(QuoteStatus.ADJUSTING);
    });

    it('UT-QUO-RV-03: 已成单 + 存在非草稿订单 → 报出单号拦截，不动任何数据', async () => {
      const quote = { id: 13, customer_id: 1, buyer_id: null, status: QuoteStatus.ORDERED, deleted: 0 };
      arm(quote);
      txFind(new Map([[OrderMain, [{ id: 23, order_no: 'O-20260723-009', status: 'CONFIRMED' }]]]));
      await expect(service.revert(13, BIZ_USER)).rejects.toThrow('O-20260723-009');
      expect(mockTxManager.update).not.toHaveBeenCalled();
      expect(mockTxManager.save).not.toHaveBeenCalled();
    });

    it('UT-QUO-RV-04: 草稿状态不可撤回（只能已报价/已成单）', async () => {
      arm({ id: 14, customer_id: 1, buyer_id: null, status: QuoteStatus.DRAFT, deleted: 0 });
      await expect(service.revert(14, BIZ_USER)).rejects.toThrow('只有已报价/已成单状态可撤回调整');
    });

    it('B065 revert/adjust 在事务内加 pessimistic_write 锁重查，状态以锁到的行为准', async () => {
      // 预读还是「已报价」，但锁到的行已被另一人改成「客户调整」→ 必须按锁到的判断，拒绝而不是再写一遍
      mockQuoteRepo.findOne.mockResolvedValue({ id: 15, customer_id: 1, buyer_id: null, status: QuoteStatus.QUOTED, deleted: 0 });
      mockTxManager.findOne.mockResolvedValue({ id: 15, customer_id: 1, buyer_id: null, status: QuoteStatus.ADJUSTING, deleted: 0 });
      await expect(service.adjust(15, BIZ_USER)).rejects.toThrow('只有已报价状态可转客户调整');
      expect(mockTxManager.findOne).toHaveBeenCalledWith(Quotation, expect.objectContaining({
        where: { id: 15, deleted: 0 }, lock: { mode: 'pessimistic_write' },
      }));
      expect(mockTxManager.save).not.toHaveBeenCalled();
      expect(mockQuoteRepo.save).not.toHaveBeenCalled();
    });
  });

  describe('转销售合同 toContract 并发守卫（B017/B133）', () => {
    const order = { id: 501, order_no: 'O-20260920-001' };
    const quoted = () => ({ id: 30, customer_id: 1, buyer_id: null, sample_id: 9, status: QuoteStatus.QUOTED, deleted: 0, quote_no: 'Q-1' });

    beforeEach(() => { mockOrderService.create.mockResolvedValue(order); mockOrderService.importFromQuote.mockResolvedValue(undefined); });

    it('B017 正常路径：锁行重查仍是已报价 → 翻已成单、联动样衣、返回订单号', async () => {
      const q = quoted();
      mockQuoteRepo.findOne.mockResolvedValue(q);
      mockTxManager.findOne.mockResolvedValue(q);
      const r: any = await service.toContract(30, 7, BIZ_USER);
      expect(mockTxManager.findOne).toHaveBeenCalledWith(Quotation, expect.objectContaining({ lock: { mode: 'pessimistic_write' } }));
      expect(mockTxManager.save).toHaveBeenCalledWith(Quotation, expect.objectContaining({ status: QuoteStatus.ORDERED }));
      expect(mockTxManager.update).toHaveBeenCalledWith(SampleGarment, { id: 9, deleted: 0 }, { status: 'ORDERED' });
      expect(r.order_id).toBe(501);
      expect(mockOrderService.remove).not.toHaveBeenCalled();
    });

    it('B017 并发后到者：事务外检查已过、锁到的行已是已成单 → 报错并删掉自己刚建的草稿订单，不再翻状态', async () => {
      mockQuoteRepo.findOne.mockResolvedValue(quoted());
      mockTxManager.findOne.mockResolvedValue({ ...quoted(), status: QuoteStatus.ORDERED }); // 另一请求先提交了
      await expect(service.toContract(30, 7, BIZ_USER)).rejects.toThrow('已被转为销售合同');
      expect(mockTxManager.save).not.toHaveBeenCalled();
      expect(mockOrderService.remove).toHaveBeenCalledWith(501, expect.objectContaining({ role: 'BUSINESS' }));
    });

    it('B133 补偿删除失败不再被吞：留 error 日志，原错误照抛', async () => {
      mockQuoteRepo.findOne.mockResolvedValue(quoted());
      mockOrderService.importFromQuote.mockRejectedValueOnce(new Error('导入明细失败'));
      mockOrderService.remove.mockRejectedValueOnce(new Error('订单已被锁定'));
      const errSpy = jest.spyOn((service as any).logger, 'error').mockImplementation(() => undefined);
      await expect(service.toContract(30, 7, BIZ_USER)).rejects.toThrow('导入明细失败');
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('O-20260920-001'));
      expect(errSpy.mock.calls[0][0]).toContain('订单已被锁定');
    });
  });

  // 中间商可空（2026-08-04 反馈，与客户资料 #05 同源；7-27「中间商全链可空」漏了报价这一环）
  describe('中间商可空：直接客户也能报价', () => {
    it('UT-QUO-MM-01: 只给最终买家、不给中间商 → 落库挂到买家，且不把买家名写进中间商列', async () => {
      mockCustomerService.visibleCustomerIds.mockResolvedValue(null); // 内部调用无 user → 真实现返回 null(不限)
      mockCustomerRepo.findOne.mockResolvedValue({ id: 5, name: '直接客户A', customer_no: 'CN005' });
      const manager: any = {
        create: jest.fn((_: any, v: any) => v),
        save: jest.fn((_: any, v: any) => Promise.resolve(Array.isArray(v) ? v : { ...v, id: 1 })),
        update: jest.fn(),
      };
      mockDataSource.transaction.mockImplementationOnce((cb: any) => cb(manager));
      await service.create({ buyerId: 5, items: [] } as any, 1);
      const saved = manager.save.mock.calls[0][1];
      expect(saved.customer_id).toBe(5);          // NOT NULL 列有值，不会插入失败
      expect(saved.buyer_id).toBe(5);
      expect(saved.middleman_name).toBeUndefined(); // 没有中间商就别显示成有
    });

    it('UT-QUO-MM-02: 中间商与最终买家都不给 → 明确 400，而不是撞 NOT NULL 的 500', async () => {
      await expect(service.create({ items: [] } as any, 1)).rejects.toThrow('中间商与最终买家至少填一个');
    });
  });

  // B062：建/改报价引用的客户必须对当前用户可见；不可见与「不存在」同一响应，否则循环 POST 就能枚举机密客户 id
  describe('B062 建/改报价校验客户可见性（与「不存在」同响应，防枚举）', () => {
    const exists = { id: 99, name: '机密客户', customer_no: 'CN099' };

    it('B062 create：中间商存在但不在可见集 → 与不存在同一句「客户 #99 不存在」', async () => {
      mockCustomerRepo.findOne.mockResolvedValue(exists);
      await expect(service.create({ middlemanId: 99, items: [] } as any, 7, BIZ_USER)).rejects.toThrow('客户 #99 不存在');
      expect(mockDataSource.transaction).not.toHaveBeenCalled();
    });

    it('B062 create：最终买家不可见 → 「最终买家客户 #88 不存在」；不存在的买家也不再静默落悬空 id', async () => {
      mockCustomerRepo.findOne.mockImplementation(({ where }: any) => Promise.resolve(
        where.id === 1 ? { id: 1, name: '中间商', customer_no: 'CN001' } : where.id === 88 ? { id: 88, name: '机密买家' } : null,
      ));
      await expect(service.create({ middlemanId: 1, buyerId: 88, items: [] } as any, 7, BIZ_USER)).rejects.toThrow('最终买家客户 #88 不存在');
      await expect(service.create({ middlemanId: 1, buyerId: 77, items: [] } as any, 7, BIZ_USER)).rejects.toThrow('最终买家客户 #77 不存在');
      mockCustomerRepo.findOne.mockReset();
    });

    it('B062 update：改成不可见的中间商/买家 → 同样按「不存在」拒绝，不写库', async () => {
      const quote = () => ({ id: 40, customer_id: 1, buyer_id: null, status: QuoteStatus.DRAFT, deleted: 0 });
      mockCustomerRepo.findOne.mockResolvedValue(exists);
      mockQuoteRepo.findOne.mockResolvedValue(quote());
      await expect(service.update(40, { middlemanId: 99 } as any, BIZ_USER)).rejects.toThrow('中间商客户 #99 不存在');
      mockQuoteRepo.findOne.mockResolvedValue(quote());
      await expect(service.update(40, { buyerId: 99 } as any, BIZ_USER)).rejects.toThrow('最终买家客户 #99 不存在');
      expect(mockTxManager.save).not.toHaveBeenCalled();
      expect(mockTxManager.delete).not.toHaveBeenCalled();
      expect(mockTxManager.update).not.toHaveBeenCalled();
    });

    it('B062 可见客户照常放行（回归防误伤）', async () => {
      mockCustomerRepo.findOne.mockResolvedValue({ id: 2, name: '可见客户', customer_no: 'CN002' });
      const quote = { id: 41, customer_id: 1, buyer_id: null, status: QuoteStatus.DRAFT, deleted: 0 };
      mockQuoteRepo.findOne.mockResolvedValue(quote);
      await service.update(41, { middlemanId: 2 } as any, BIZ_USER);
      expect(quote.customer_id).toBe(2);
    });
  });

  // B063：关键词 OR 分支不能顶掉同名的高级筛选
  describe('B063 关键词搜索与同名高级筛选并存', () => {
    it('款号=A + 搜索框 B：款号分支要同时满足两者，其它分支仍 AND 上款号=A', async () => {
      mockCustomerService.visibleCustomerIds.mockResolvedValue(null);
      mockQuoteRepo.findAndCount.mockResolvedValue([[], 0]);
      await service.findAll({ page: 1, size: 20, style_no: 'A', keyword: 'B' } as any, { id: 1, role: 'ADMIN' });
      const where: any[] = mockQuoteRepo.findAndCount.mock.calls[0][0].where;
      expect(Array.isArray(where)).toBe(true);
      const styleBranch = where.find((w) => w.style_no?.type === 'and');
      expect(styleBranch.style_no).toEqual(And(Like('%A%'), Like('%B%')));
      for (const w of where.filter((x) => x !== styleBranch)) expect(w.style_no).toEqual(Like('%A%'));
    });
  });

  // B064：只改汇率、不重发明细时，旧明细/费用的美金单价要按新汇率重算，否则 PDF 上明细美金之和 ≠ 美金合计
  describe('B064 只改汇率也重算明细美金单价', () => {
    const arm = (rate: number) => {
      const quote = { id: 50, customer_id: 1, buyer_id: null, status: QuoteStatus.DRAFT, deleted: 0, exchange_rate: rate, profit_rate: 0 };
      mockQuoteRepo.findOne.mockResolvedValue(quote);
      txFind(new Map<any, any[]>([
        [QuotationItem, [{ id: 1, rmb_price: 71, loss_amount: 71, usd_price: 10.9231 }]],
        [QuotationFee, [{ id: 9, rmb_price: 14.2, quote_usage: 1, usd_price: 2.1846 }]],
      ]));
      return quote;
    };

    it('汇率 6.5→7.1 且 items/fees 未传：逐行 update usd_price', async () => {
      arm(6.5);
      await service.update(50, { exchangeRate: 7.1 } as any, BIZ_USER);
      expect(mockTxManager.update).toHaveBeenCalledWith(QuotationItem, 1, { usd_price: 10 });
      expect(mockTxManager.update).toHaveBeenCalledWith(QuotationFee, 9, { usd_price: 2 });
      expect(mockTxManager.delete).not.toHaveBeenCalled(); // 没重发明细就不删表重插
    });

    it('汇率没变（或没传）就不碰明细', async () => {
      arm(7.1);
      await service.update(50, { exchangeRate: 7.1, styleNo: 'X' } as any, BIZ_USER);
      const touched = mockTxManager.update.mock.calls.filter((c) => c[0] === QuotationItem || c[0] === QuotationFee);
      expect(touched).toHaveLength(0);
    });

    it('B084 同类：事务内读明细走 manager，不再从连接池另借连接', async () => {
      arm(6.5);
      await service.update(50, { styleNo: 'Y' } as any, BIZ_USER);
      expect(mockTxManager.find).toHaveBeenCalledWith(QuotationItem, expect.objectContaining({ where: { quote_id: 50 } }));
      expect(mockItemRepo.find).not.toHaveBeenCalled();
      expect(mockFeeRepo.find).not.toHaveBeenCalled();
    });
  });

  // B016：样衣同步报价时同名多行按出现顺序一一配对（与 findOne 的 #144 修法同一范式）
  describe('B016 syncFromSample 同名多行按顺序配对，不再只认最后一条', () => {
    const quote = () => ({ id: 261, sample_id: 109, status: QuoteStatus.DRAFT, exchange_rate: 7, profit_rate: 0, deleted: 0 });
    const oldItems = [
      { id: 1, sort_order: 0, item_name: '葫芦头拉链', rmb_price: 10, loss_rate: 3, unit: '条', remark: '谈好 10' },
      { id: 2, sort_order: 1, item_name: '葫芦头拉链', rmb_price: 20, loss_rate: 5, unit: '条', remark: '谈好 20' },
      { id: 3, sort_order: 2, item_name: '主标', rmb_price: 1, loss_rate: 3, unit: '个', remark: null },
    ];
    const mats = [
      { item_name: '葫芦头拉链', qty: 2, actual_usage: 2.5 }, { item_name: '葫芦头拉链', qty: 1, actual_usage: null },
      { item_name: '葫芦头拉链', qty: 9, actual_usage: null }, { item_name: '主标', qty: 1, actual_usage: null },
    ];
    const savedItems = () => mockTxManager.save.mock.calls.find((c) => c[0] === QuotationItem)![1];

    it('第一行拿第一行的议价、第二行拿第二行的，多出来的同名行按新行处理', async () => {
      mockQuoteRepo.find.mockResolvedValue([quote()]);
      mockSampleMaterialRepo.find.mockResolvedValue(mats);
      txFind(new Map<any, any[]>([[QuotationItem, oldItems], [QuotationFee, []]]));
      expect(await service.syncFromSample(109)).toBe(1);
      expect(savedItems().map((i: any) => [i.item_name, i.quote_usage, i.rmb_price, i.loss_rate, i.remark])).toEqual([
        ['葫芦头拉链', 2.5, 10, 3, '谈好 10'],
        ['葫芦头拉链', 1, 20, 5, '谈好 20'],
        ['葫芦头拉链', 9, undefined, 3, undefined],
        ['主标', 1, 1, 3, null],
      ]);
      // 配对依赖两边都按 sort_order,id 取行
      expect(mockTxManager.find).toHaveBeenCalledWith(QuotationItem, expect.objectContaining({ order: { sort_order: 'ASC', id: 'ASC' } }));
      expect(mockSampleMaterialRepo.find).toHaveBeenCalledWith(expect.objectContaining({ order: { sort_order: 'ASC', id: 'ASC' } }));
    });

    it('2026-09-22 真库往返发现：样衣没填用量时保留报价原用量，不再写成 0 把金额清零', async () => {
      mockQuoteRepo.find.mockResolvedValue([quote()]);
      // 里料那行版师录了实测耗用（0.9≠0.8）→ 触发写入；面料那行样衣没填用量 → 必须保留报价原用量
      mockSampleMaterialRepo.find.mockResolvedValue([{ item_name: '面料', qty: null, actual_usage: null }, { item_name: '里料', qty: 0.8, actual_usage: 0.9 }]);
      txFind(new Map<any, any[]>([[QuotationItem, [
        { id: 9, sort_order: 0, item_name: '面料', quote_usage: 1.42, rmb_price: 9.9, loss_rate: 3 },
        { id: 10, sort_order: 1, item_name: '里料', quote_usage: 0.8, rmb_price: 2.7, loss_rate: 3 },
      ]], [QuotationFee, []]]));
      await service.syncFromSample(109);
      expect(savedItems()[0]).toMatchObject({ item_name: '面料', quote_usage: 1.42, rmb_price: 9.9 });
      expect(savedItems()[1]).toMatchObject({ item_name: '里料', quote_usage: 0.9, rmb_price: 2.7 });
    });

    it('2026-09-22 真库往返发现：报价里单独加的行（样衣上没有）原样保留在后面，不再被删', async () => {
      mockQuoteRepo.find.mockResolvedValue([quote()]);
      mockSampleMaterialRepo.find.mockResolvedValue([{ item_name: '主标', qty: 1, actual_usage: 1.2 }]); // 实测耗用变了 → 触发写入
      txFind(new Map<any, any[]>([[QuotationItem, [
        { id: 1, sort_order: 0, item_name: '主标', quote_usage: 1, rmb_price: 0.33, loss_rate: 3 },
        { id: 2, sort_order: 1, item_name: '5#树脂拉链开尾', quote_usage: 1, rmb_price: 1.1, loss_rate: 3, unit: '条', remark: '客人要求加' },
      ]], [QuotationFee, []]]));
      await service.syncFromSample(109);
      expect(savedItems().map((i: any) => [i.item_name, i.quote_usage, i.rmb_price, i.remark])).toEqual([
        ['主标', 1.2, 0.33, undefined],
        ['5#树脂拉链开尾', 1, 1.1, '客人要求加'],
      ]);
    });

    it('2026-09-22 真库往返发现：同步不再清空报价行上的拉链三件套', async () => {
      mockQuoteRepo.find.mockResolvedValue([quote()]);
      mockSampleMaterialRepo.find.mockResolvedValue([{ item_name: '拉链', qty: 1, actual_usage: 1.5 }]); // 实测耗用变了 → 触发写入
      txFind(new Map<any, any[]>([[QuotationItem, [{ id: 5, sort_order: 0, item_name: '拉链', quote_usage: 1, rmb_price: 2, loss_rate: 3, puller: '葫芦头', zipper_teeth: '5#尼龙', code_band: '黑色' }]], [QuotationFee, []]]));
      await service.syncFromSample(109);
      expect(savedItems()[0]).toMatchObject({ puller: '葫芦头', zipper_teeth: '5#尼龙', code_band: '黑色' });
    });

    it('2026-09-22 真库往返发现：样衣原样保存、报价没有任何变化时一行都不写，也不清审批', async () => {
      mockQuoteRepo.find.mockResolvedValue([{ ...quote(), approval_status: 'APPROVED' }]);
      mockSampleMaterialRepo.find.mockResolvedValue([{ item_name: '主标', qty: 1, actual_usage: null, part: null, width: null, colors: null, supplier_name: null }]);
      txFind(new Map<any, any[]>([[QuotationItem, [{ id: 1, sort_order: 0, item_name: '主标', part: null, width: null, color: null, supplier: null, quote_usage: '1.0000', rmb_price: '0.3300', loss_rate: '3.00', unit: null, remark: null }]], [QuotationFee, []]]));
      mockTxManager.save.mockClear(); mockTxManager.delete.mockClear();
      await service.syncFromSample(109);
      expect(mockTxManager.delete).not.toHaveBeenCalled();
      expect(mockTxManager.save).not.toHaveBeenCalled();
    });

    it('B075 传入 manager 时在调用方事务里跑：读写都走该 manager，不另开事务', async () => {
      const mgr: any = {
        find: jest.fn((e: any) => Promise.resolve(e === Quotation ? [quote()] : e === SampleMaterial ? mats : e === QuotationItem ? oldItems : [])),
        save: jest.fn((_: any, v: any) => Promise.resolve(v)), delete: jest.fn(), update: jest.fn(),
      };
      expect(await service.syncFromSample(109, mgr)).toBe(1);
      expect(mockDataSource.transaction).not.toHaveBeenCalled();
      expect(mockQuoteRepo.find).not.toHaveBeenCalled();
      expect(mockSampleMaterialRepo.find).not.toHaveBeenCalled();
      expect(mgr.find).toHaveBeenCalledWith(Quotation, expect.objectContaining({
        where: expect.objectContaining({ sample_id: 109, deleted: 0, id: expect.objectContaining({ _type: 'raw' }) }),
      }));
      expect(mgr.save).toHaveBeenCalledWith(QuotationItem, expect.any(Array));
    });
  });

  // ── #218/#215 报价 ↔ 样衣 供应商双向同步（严守状态锁）──
  describe('#218 供应商双向同步', () => {
    const SAMPLE_ID = 75;
    const editableSample = (over = {}) => ({ id: SAMPLE_ID, status: 'PENDING', deleted: 0, company_id: null, ...over });
    const mat = (over = {}) => ({ id: 501, sample_id: SAMPLE_ID, sort_order: 0, item_name: '面料', part: '大身', supplier_name: '甲厂', supplier_id: 88, ...over });
    const quoteOf = (over = {}) => ({ id: 300, company_id: null, sample_id: SAMPLE_ID, exchange_rate: 1, profit_rate: 0,
      status: QuoteStatus.DRAFT, deleted: 0, customer_id: 1, buyer_id: null, ...over });
    const customer = { id: 1, name: '中间商', customer_no: 'CN001' };
    const updateCalls = (entity: any) => mockTxManager.update.mock.calls.filter((c: any[]) => c[0] === entity);
    // 事务内 find 按实体分发：SampleMaterial 给材料行，其余空
    const txFindBy = (map: Map<any, any[]>) => mockTxManager.find.mockImplementation((e: any) => Promise.resolve(map.get(e) ?? []));

    beforeEach(() => {
      mockCustomerService.visibleCustomerIds.mockResolvedValue(null);
      mockCustomerRepo.findOne.mockResolvedValue(customer);
      mockTxManager.query.mockResolvedValue([{ id: 88 }]); // 工厂档案精确匹配到 #88
    });

    describe('方向A：报价保存 → 回写样衣材料供应商', () => {
      it('sample_material_id 精确匹配 → 回写 supplier_name + 档案 supplier_id，返回 supplierSync', async () => {
        mockSampleRepo.findOne.mockResolvedValue(editableSample());
        txFindBy(new Map([[SampleMaterial, [mat({ supplier_name: '旧厂', supplier_id: null })]]]));
        const result: any = await service.create({
          middlemanId: 1, sampleId: SAMPLE_ID,
          items: [{ itemName: '面料', part: '大身', supplier: '甲厂', sampleMaterialId: 501 }],
        } as any, 9, BIZ_USER);
        expect(updateCalls(SampleMaterial)).toEqual([[SampleMaterial, { id: 501 }, { supplier_name: '甲厂', supplier_id: 88 }]]);
        expect(result.supplierSync).toEqual({ sampleLocked: false, synced: 1 });
      });

      it('从样衣导入链路：quotation_item 持久化 sample_material_id（精确关联键不丢）', async () => {
        mockQuoteRepo.findOne.mockResolvedValue(quoteOf({ company_id: null }));
        mockSampleRepo.findOne.mockResolvedValue({ id: SAMPLE_ID, sample_no: 'S-75', style_no: 'X', company_id: null, deleted: 0 });
        txFindBy(new Map([[SampleMaterial, [mat()]]]));
        await service.importFromSample(300, SAMPLE_ID, BIZ_USER);
        const saved = mockTxManager.save.mock.calls.find((c: any[]) => c[0] === QuotationItem)![1];
        expect(saved[0]).toMatchObject({ sample_material_id: 501, supplier: '甲厂' });
      });

      it('样衣已锁定（非 PENDING/SAMPLING）→ 一行都不改，返回 { sampleLocked: true, synced: 0 }', async () => {
        mockQuoteRepo.findOne.mockResolvedValue(quoteOf());
        mockSampleRepo.findOne.mockResolvedValue(editableSample({ status: 'SHIPPED' }));
        txFindBy(new Map([[SampleMaterial, [mat()]]]));
        const result: any = await service.update(300, {
          items: [{ itemName: '面料', part: '大身', supplier: '乙厂', sampleMaterialId: 501 }],
        } as any, BIZ_USER);
        expect(updateCalls(SampleMaterial)).toHaveLength(0);
        expect(result.supplierSync).toEqual({ sampleLocked: true, synced: 0 });
      });

      it('历史数据无 sample_material_id → 品名+部位唯一匹配；不唯一则跳过不猜', async () => {
        mockQuoteRepo.findOne.mockResolvedValue(quoteOf());
        mockSampleRepo.findOne.mockResolvedValue(editableSample());
        // 唯一：只有一行「面料/大身」→ 回写
        txFindBy(new Map([[SampleMaterial, [mat({ supplier_name: '旧厂' })]]]));
        await service.update(300, { items: [{ itemName: '面料', part: '大身', supplier: '乙厂' }] } as any, BIZ_USER);
        expect(updateCalls(SampleMaterial)).toEqual([[SampleMaterial, { id: 501 }, { supplier_name: '乙厂', supplier_id: 88 }]]);
        // 不唯一：两行同名同部位 → 跳过
        mockTxManager.update.mockClear();
        txFindBy(new Map([[SampleMaterial, [mat({ supplier_name: '旧厂' }), mat({ id: 502, supplier_name: '旧厂2' })]]]));
        const result: any = await service.update(300, { items: [{ itemName: '面料', part: '大身', supplier: '乙厂' }] } as any, BIZ_USER);
        expect(updateCalls(SampleMaterial)).toHaveLength(0);
        expect(result.supplierSync).toEqual({ sampleLocked: false, synced: 0 });
      });

      it('工厂档案匹配不到 → 只写名称，旧 supplier_id 清空（不指向别家工厂）', async () => {
        mockQuoteRepo.findOne.mockResolvedValue(quoteOf());
        mockSampleRepo.findOne.mockResolvedValue(editableSample());
        txFindBy(new Map([[SampleMaterial, [mat()]]]));
        mockTxManager.query.mockResolvedValue([]);
        await service.update(300, { items: [{ itemName: '面料', part: '大身', supplier: '没建档的小厂', sampleMaterialId: 501 }] } as any, BIZ_USER);
        expect(updateCalls(SampleMaterial)).toEqual([[SampleMaterial, { id: 501 }, { supplier_name: '没建档的小厂', supplier_id: null }]]);
      });

      it('报价没关联样衣 / 供应商已一致 → 不写样衣、不返回 supplierSync', async () => {
        mockQuoteRepo.findOne.mockResolvedValue(quoteOf({ sample_id: null }));
        const noSample: any = await service.update(300, { items: [{ itemName: '面料', supplier: '甲厂' }] } as any, BIZ_USER);
        expect(noSample.supplierSync).toBeUndefined();
        expect(updateCalls(SampleMaterial)).toHaveLength(0);

        mockTxManager.update.mockClear();
        mockQuoteRepo.findOne.mockResolvedValue(quoteOf());
        mockSampleRepo.findOne.mockResolvedValue(editableSample());
        txFindBy(new Map([[SampleMaterial, [mat({ supplier_id: 88 })]]]));
        const same: any = await service.update(300, { items: [{ itemName: '面料', part: '大身', supplier: '甲厂', sampleMaterialId: 501 }] } as any, BIZ_USER);
        expect(updateCalls(SampleMaterial)).toHaveLength(0);
        expect(same.supplierSync).toEqual({ sampleLocked: false, synced: 0 });
      });

      it('无样衣编辑权的角色（如财务）不回写', async () => {
        mockSampleRepo.findOne.mockResolvedValue(editableSample());
        txFindBy(new Map([[SampleMaterial, [mat()]]]));
        const result: any = await service.update(300, {
          items: [{ itemName: '面料', part: '大身', supplier: '乙厂', sampleMaterialId: 501 }],
        } as any, { id: 9, role: 'FINANCE' });
        expect(updateCalls(SampleMaterial)).toHaveLength(0);
        expect(result.supplierSync).toBeUndefined();
      });
    });

    describe('方向B：样衣保存 → 同步草稿报价 supplier（QUOTED/ORDERED 快照不覆盖）', () => {
      const mats = [mat({ supplier_name: '乙厂' })];
      const quoteItem = (over = {}) => ({ id: 1, quote_id: 300, item_name: '面料', part: '大身', supplier: '甲厂', sample_material_id: 501, ...over });

      const mgrWith = (quotes: any[], items: any[], materials: any[]) => {
        const mgr: any = {
          find: jest.fn((e: any) => Promise.resolve(
            e === Quotation ? quotes : e === SampleMaterial ? materials : e === QuotationItem ? items : [])),
          update: jest.fn().mockResolvedValue({ affected: 1 }),
        };
        return mgr;
      };

      it('只查 DRAFT/ADJUSTING（where.status 就是 QUOTE_EDITABLE_STATUSES），QUOTED/ORDERED 根本不在查询范围', async () => {
        const mgr = mgrWith([], [], mats);
        await service.syncSupplierFromSample(SAMPLE_ID, mgr);
        const arg = mgr.find.mock.calls.find(([e]: any[]) => e === Quotation)![1];
        expect((arg.where.status as any).value).toEqual([QuoteStatus.DRAFT, QuoteStatus.ADJUSTING]);
        expect(arg.where.status.value).not.toContain(QuoteStatus.QUOTED);
        expect(arg.where.status.value).not.toContain(QuoteStatus.ORDERED);
      });

      it('sample_material_id 精确匹配 → 刷新 supplier；数量按「报价单张数」返回', async () => {
        const q1 = { id: 300 };
        const q2 = { id: 301 };
        const mgr: any = { find: jest.fn((e: any, opts: any) => {
          if (e === Quotation) return Promise.resolve([q1, q2]);
          if (e === SampleMaterial) return Promise.resolve(mats);
          if (e === QuotationItem) return Promise.resolve(opts?.where?.quote_id === 300 ? [quoteItem()] : [quoteItem({ id: 2, quote_id: 301, supplier: '乙厂' })]);
          return Promise.resolve([]);
        }), update: jest.fn().mockResolvedValue({ affected: 1 }) };
        expect(await service.syncSupplierFromSample(SAMPLE_ID, mgr)).toBe(1); // 只有第一张真的改了
        expect(mgr.update).toHaveBeenCalledWith(QuotationItem, { id: 1 }, { supplier: '乙厂' });
      });

      it('历史无 sample_material_id → 品名+部位唯一匹配并顺手补上关联键；不唯一跳过', async () => {
        const mgr = mgrWith([{ id: 300 }], [quoteItem({ sample_material_id: null })], mats);
        await service.syncSupplierFromSample(SAMPLE_ID, mgr);
        expect(mgr.update).toHaveBeenCalledWith(QuotationItem, { id: 1 }, { supplier: '乙厂', sample_material_id: 501 });
        // 同名两行 → 跳过（不猜）
        const mgr2 = mgrWith([{ id: 300 }], [quoteItem({ sample_material_id: null })], [mat({ supplier_name: '乙厂' }), mat({ id: 502, supplier_name: '丙厂' })]);
        expect(await service.syncSupplierFromSample(SAMPLE_ID, mgr2)).toBe(0);
        expect(mgr2.update).not.toHaveBeenCalled();
      });

      it('样衣供应商被清空时，草稿报价行同步清空（样衣是方向B的来源）', async () => {
        const mgr = mgrWith([{ id: 300 }], [quoteItem()], [mat({ supplier_name: null, supplier_id: null })]);
        await service.syncSupplierFromSample(SAMPLE_ID, mgr);
        expect(mgr.update).toHaveBeenCalledWith(QuotationItem, { id: 1 }, { supplier: null });
      });
    });

    it('既有材料同步：QUOTED 报价的供应商列不被覆盖（保留发给客户的快照），DRAFT 才刷新', async () => {
      const quoted = { id: 300, sample_id: 109, status: QuoteStatus.QUOTED, exchange_rate: 7, profit_rate: 0, deleted: 0 };
      mockQuoteRepo.find.mockResolvedValue([quoted]);
      mockSampleMaterialRepo.find.mockResolvedValue([{ id: 77, item_name: '面料', qty: 9, actual_usage: 9, supplier_name: '新厂' }]);
      txFind(new Map<any, any[]>([[QuotationItem, [
        { id: 1, sort_order: 0, item_name: '面料', part: null, supplier: '旧厂', quote_usage: 1.42, rmb_price: 9.9, loss_rate: 3 },
      ]], [QuotationFee, []]]));
      await service.syncFromSample(109);
      const saved = mockTxManager.save.mock.calls.find((c: any[]) => c[0] === QuotationItem)![1];
      expect(saved[0]).toMatchObject({ supplier: '旧厂', sample_material_id: 77 });
    });
  });

  describe('B061 / B066 / B067 杂项', () => {
    it('B061 询价日期取本地日历日，不是 UTC 日期', async () => {
      mockCustomerService.visibleCustomerIds.mockResolvedValue(null);
      mockCustomerRepo.findOne.mockResolvedValue({ id: 1, name: '中间商', customer_no: 'CN001' });
      // 北京时间 09-21 01:30 = UTC 09-20 17:30：UTC 日期与本地日期分叉的时段
      jest.useFakeTimers({ now: new Date('2026-09-20T17:30:00Z'), doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval', 'queueMicrotask'] });
      try {
        const expected = toLocalDateStr(new Date());
        await service.create({ middlemanId: 1, items: [] } as any, 1);
        const saved = mockTxManager.save.mock.calls.find((c) => c[0] === Quotation)![1];
        expect(saved.inquiry_date).toBe(expected);
      } finally { jest.useRealTimers(); }
    });

    it('B066 历史导入：汇率为空落默认 1（列 NOT NULL），不是把 NULL 写进去；非法汇率明说原因', async () => {
      mockDataSource.query.mockResolvedValue([{ id: 3, name: '客户甲' }]);
      mockQuoteRepo.save.mockResolvedValue({});
      const r = await service.importBatch([
        { customer_name: '客户甲', exchange_rate: '' },
        { customer_name: '客户甲' },
        { customer_name: '客户甲', exchange_rate: 'abc' },
      ], 1);
      expect(r.ok).toBe(2);
      expect(mockQuoteRepo.save.mock.calls.map((c) => c[0].exchange_rate)).toEqual([1, 1]);
      expect(r.failures[0].reason).toContain('汇率');
      expect(r.failures[0].reason).not.toBe('未知错误');
    });

    it('B067 复制报价带上拉链三件套', async () => {
      mockCustomerService.visibleCustomerIds.mockResolvedValue(null);
      mockQuoteRepo.findOne.mockResolvedValue({ id: 60, customer_id: 1, exchange_rate: 7, profit_rate: 0, status: QuoteStatus.QUOTED, deleted: 0 });
      mockItemRepo.find.mockResolvedValue([{ item_name: '拉链', puller: '金属拉头', zipper_teeth: '配色', code_band: '黑', rmb_price: 1 }]);
      mockFeeRepo.find.mockResolvedValue([]);
      await service.copy(60, 1, true, { id: 1, role: 'ADMIN' });
      const items = mockTxManager.save.mock.calls.find((c) => c[0] === QuotationItem)![1];
      expect(items[0]).toMatchObject({ puller: '金属拉头', zipper_teeth: '配色', code_band: '黑' });
    });
  });

  // 2026-09-30 #161/#162 Helen：「报价里能不能插 PDF 资料，现在只能截图」；10-01 老板拍板只作为附件存档
  describe('#161/#162 报价附件资料', () => {
    const PDF = '/api/v1/uploads/file?p=misc%2F2026%2F10%2Fspec.pdf';
    it('新建时存下附件', async () => {
      mockCustomerService.visibleCustomerIds.mockResolvedValue(null);
      mockCustomerRepo.findOne.mockResolvedValue({ id: 1, name: '中间商', customer_no: 'CN001' });
      await service.create({ middlemanId: 1, attachments: PDF, items: [] } as any, 1);
      const saved = mockTxManager.save.mock.calls.filter((c) => c[0] === Quotation).at(-1)![1];
      expect(saved.attachments).toBe(PDF);
    });
    it('编辑时改附件、传空串清空；不传不动', async () => {
      mockCustomerService.visibleCustomerIds.mockResolvedValue(null);
      const quote: any = { id: 8, customer_id: 1, attachments: PDF, status: QuoteStatus.DRAFT, deleted: 0 };
      mockQuoteRepo.findOne.mockResolvedValue(quote);
      await service.update(8, { styleNo: 'X' } as any, { id: 1, role: 'ADMIN' });
      expect(quote.attachments).toBe(PDF);
      await service.update(8, { attachments: `${PDF},/api/v1/uploads/file?p=b.pdf` } as any, { id: 1, role: 'ADMIN' });
      expect(quote.attachments).toBe(`${PDF},/api/v1/uploads/file?p=b.pdf`);
      await service.update(8, { attachments: '' } as any, { id: 1, role: 'ADMIN' });
      expect(quote.attachments).toBe('');
    });
    it('复制报价时跟图片一样带上附件', async () => {
      mockCustomerService.visibleCustomerIds.mockResolvedValue(null);
      mockQuoteRepo.findOne.mockResolvedValue({ id: 61, customer_id: 1, exchange_rate: 7, profit_rate: 0, image1: 'a.png', attachments: PDF, status: QuoteStatus.QUOTED, deleted: 0 });
      mockItemRepo.find.mockResolvedValue([]);
      mockFeeRepo.find.mockResolvedValue([]);
      await service.copy(61, 1, false, { id: 1, role: 'ADMIN' });
      const saved = mockTxManager.save.mock.calls.filter((c) => c[0] === Quotation).at(-1)![1];
      expect(saved).toMatchObject({ image1: 'a.png', attachments: PDF });
    });
  });

  describe('「已偏离样衣」标记（#144 EVA：从样衣直接生成的报价也报偏离）', () => {
    // 生产实况：样衣 109 里「5号尼龙反装闭口cm葫芦头」有两行（2 条 / 1 条），报价照搬也是两行。
    // 旧实现 name→单条 Map 只留最后一条，第一行 2 被拿去和 1 比，于是数量一致却标偏离。
    const mkQuote = () => ({ id: 261, customer_id: 1, buyer_id: null, sample_id: 109, status: QuoteStatus.DRAFT });
    const findOne = async () => {
      mockQuoteRepo.findOne.mockResolvedValue(mkQuote());
      mockCustomerService.visibleCustomerIds.mockResolvedValue(null);
      return (await service.findOne(261, { id: 1, role: 'ADMIN' })) as any;
    };
    const flags = (r: any) => r.items.map((i: any) => [i.item_name, i.quote_usage, !!i.deviated_from_sample]);

    it('同名多行按顺序配对：数量一一对上就不标偏离', async () => {
      mockItemRepo.find.mockResolvedValue([
        { item_name: '葫芦头拉链', quote_usage: 2 }, { item_name: '葫芦头拉链', quote_usage: 1 }, { item_name: '主标', quote_usage: 1 },
      ]);
      mockSampleMaterialRepo.find.mockResolvedValue([
        { item_name: '葫芦头拉链', qty: 2, actual_usage: null }, { item_name: '葫芦头拉链', qty: 1, actual_usage: null }, { item_name: '主标', qty: 1, actual_usage: null },
      ]);
      expect(flags(await findOne())).toEqual([['葫芦头拉链', 2, false], ['葫芦头拉链', 1, false], ['主标', 1, false]]);
    });

    it('真的对不上才标：第二行改了量就只标第二行', async () => {
      mockItemRepo.find.mockResolvedValue([
        { item_name: '葫芦头拉链', quote_usage: 2 }, { item_name: '葫芦头拉链', quote_usage: 5 },
      ]);
      mockSampleMaterialRepo.find.mockResolvedValue([
        { item_name: '葫芦头拉链', qty: 2, actual_usage: null }, { item_name: '葫芦头拉链', qty: 1, actual_usage: null },
      ]);
      expect(flags(await findOne())).toEqual([['葫芦头拉链', 2, false], ['葫芦头拉链', 5, true]]);
    });

    it('报价里多出来的同名行：样衣侧没有对应行就不猜、不标', async () => {
      mockItemRepo.find.mockResolvedValue([
        { item_name: '葫芦头拉链', quote_usage: 2 }, { item_name: '葫芦头拉链', quote_usage: 1 }, { item_name: '葫芦头拉链', quote_usage: 9 },
      ]);
      mockSampleMaterialRepo.find.mockResolvedValue([
        { item_name: '葫芦头拉链', qty: 2, actual_usage: null }, { item_name: '葫芦头拉链', qty: 1, actual_usage: null },
      ]);
      const r = await findOne();
      expect(flags(r)).toEqual([['葫芦头拉链', 2, false], ['葫芦头拉链', 1, false], ['葫芦头拉链', 9, false]]);
      expect(r.items[2].sample_usage).toBeUndefined(); // 没配到行的，连参考值都不给
    });

    it('样衣实测值优先于预估量，且按样衣的排序取行', async () => {
      mockItemRepo.find.mockResolvedValue([{ item_name: '面料', quote_usage: 1.5 }]);
      mockSampleMaterialRepo.find.mockResolvedValue([{ item_name: '面料', qty: 1.2, actual_usage: 1.5 }]);
      const r = await findOne();
      expect(r.items[0].deviated_from_sample).toBe(false);
      expect(r.items[0].usage_is_estimate).toBe(false);
      expect(mockSampleMaterialRepo.find).toHaveBeenCalledWith(expect.objectContaining({ order: { sort_order: 'ASC', id: 'ASC' } }));
    });
  });

  it('2026-09-21 Amanda：不可见客户的提示要说清出路（仍不确认客户是否存在）', async () => {
    mockCustomerService.visibleCustomerIds.mockResolvedValue([29, 30]);
    await expect(service.create({ middlemanId: 31, styleNo: 'I27.115.08581' } as any, 20, { id: 20, role: 'BUSINESS' }))
      .rejects.toThrow(/不存在或未授权给你.*客户管理.*授权/);
  });

  // #219（需求变更）：历史共享报价「归属本公司」
  describe('#219 历史共享报价归属本公司', () => {
    const SHARED = { id: 8, company_id: null, customer_id: 1, buyer_id: null, quote_no: 'Q-SHARED', status: QuoteStatus.DRAFT };

    it('UT-QUO-CLAIM-01: 无其他公司订单引用 → 归属当前公司并写 change_log 留痕', async () => {
      mockQuoteRepo.findOne.mockResolvedValue({ ...SHARED });
      mockTxManager.find.mockResolvedValue([]);
      mockTxManager.query.mockImplementation(async (sql: string) => (
        String(sql).includes('company_profile') ? [{ name: '南京达泰' }] : []
      ));
      const result = await withCompany(11, () => service.claimCompany(8, { id: 1, role: 'ADMIN' }));
      expect(result).toMatchObject({ id: 8, quote_no: 'Q-SHARED', company_id: 11, company_name: '南京达泰' });
      expect(mockTxManager.findOne).toHaveBeenCalledWith(Quotation, expect.objectContaining({
        where: { id: 8, deleted: 0 }, lock: { mode: 'pessimistic_write' },
      }));
      expect(mockTxManager.save).toHaveBeenCalledWith(Quotation, expect.objectContaining({ company_id: 11 }));
      const logCall = mockTxManager.query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO change_log'));
      expect(logCall?.[1]).toEqual(['QUOTE', 8, 'company_id', '历史共享', '归属南京达泰', 1]);
    });

    it('UT-QUO-CLAIM-02: 已被其他公司订单引用 → 拦截并引导复制', async () => {
      mockQuoteRepo.findOne.mockResolvedValue({ ...SHARED });
      mockTxManager.find.mockResolvedValue([{ id: 900, company_id: 22, deleted: 0 }]);
      await expect(withCompany(11, () => service.claimCompany(8, { id: 1, role: 'ADMIN' })))
        .rejects.toThrow('该历史共享报价已被其他公司订单引用，请使用「复制为本公司报价」');
      expect(mockTxManager.save).not.toHaveBeenCalled();
      expect(mockTxManager.query).not.toHaveBeenCalledWith(expect.stringContaining('INSERT INTO change_log'), expect.anything());
    });

    it('UT-QUO-CLAIM-03: 已是本公司报价 → 拒绝重复归属', async () => {
      mockQuoteRepo.findOne.mockResolvedValue({ ...SHARED, company_id: 11 });
      await expect(withCompany(11, () => service.claimCompany(8, { id: 1, role: 'ADMIN' })))
        .rejects.toThrow('该报价已归属公司，无需重复归属');
      expect(mockTxManager.save).not.toHaveBeenCalled();
    });

    it('UT-QUO-CLAIM-04: 客户未授权 → 与不存在同响应 404，且不进入事务', async () => {
      mockQuoteRepo.findOne.mockResolvedValue({ ...SHARED, customer_id: 99 });
      mockCustomerService.visibleCustomerIds.mockResolvedValue([1, 2, 3]);
      await expect(withCompany(11, () => service.claimCompany(8, BIZ_USER)))
        .rejects.toThrow(NotFoundException);
      expect(mockDataSource.transaction).not.toHaveBeenCalled();
    });

    it('UT-QUO-CLAIM-05: 未选择当前公司主体 → 拒绝', async () => {
      await expect(service.claimCompany(8, { id: 1, role: 'ADMIN' }))
        .rejects.toThrow('请先选择当前公司主体');
    });
  });
});
