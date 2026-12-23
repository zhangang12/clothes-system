import { Test, TestingModule } from '@nestjs/testing';
import { SampleMaterial } from '../../sample/sample-material.entity';
import { CustomerService } from '../../customer/customer.service';
import { getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { OrderService } from '../order.service';
import { OrderMain } from '../order-main.entity';
import { OrderSizeMatrix } from '../order-size-matrix.entity';
import { OrderMaterial } from '../order-material.entity';
import { OrderShipment } from '../order-shipment.entity';
import { Quotation } from '../../quote/quotation.entity';
import { QuotationItem } from '../../quote/quotation-item.entity';
import { NumberingService, REDIS_CLIENT } from '../../../common/services/numbering.service';
import { SysConfigService } from '../../../common/config/sys-config.service';
import { OrderStatus, QuoteStatus, ApprovalStatus } from '@i9/types';
import { OrderService as OrderServiceStatic } from '../order.service';
import { todayLocal } from '../../../common/utils/local-date';
import { ChangeLogService } from '../../../common/changelog/change-log.service';

const mockChangeLog = { record: jest.fn().mockResolvedValue(undefined) }; // #176 改客户PO留痕

const makeOrder = (overrides = {}): any => ({
  id: 1,
  order_no: 'SO2024010100001',
  customer_id: 3,
  style_name: 'TestStyle',
  qty_total: 500,
  unit_price: 10,
  total_amount: 5000,
  status: OrderStatus.DRAFT,
  deleted: 0,
  ...overrides,
});

const mockOrderRepo = {
  findOneBy: jest.fn(),
  update: jest.fn().mockResolvedValue({ affected: 1 }),
  create: jest.fn().mockImplementation((v) => v),
  save: jest.fn().mockImplementation((v) => Promise.resolve({ ...v, id: v.id ?? 1 })),
  findOne: jest.fn(),
  findAndCount: jest.fn().mockResolvedValue([[], 0]),
  count: jest.fn().mockResolvedValue(0),
};
const mockMatrixRepo = {
  create: jest.fn().mockImplementation((v) => v),
  save: jest.fn().mockResolvedValue({}),
  findOne: jest.fn().mockResolvedValue(null),
};
const mockMaterialRepo = {
  create: jest.fn().mockImplementation((v) => v),
  save: jest.fn().mockResolvedValue([]),
  find: jest.fn().mockResolvedValue([]),
};
const mockShipmentRepo = {
  create: jest.fn().mockImplementation((v) => v),
  save: jest.fn().mockImplementation((v) => Promise.resolve({ ...v, id: 1 })),
  find: jest.fn().mockResolvedValue([]),
};
const mockQuoteRepo = { findOne: jest.fn(), update: jest.fn() };
const mockQuoteItemRepo = { find: jest.fn().mockResolvedValue([]) };
const mockRedis = { eval: jest.fn().mockResolvedValue(1), incr: jest.fn().mockResolvedValue(1), expire: jest.fn() };
const mockDataSource = {
  query: jest.fn().mockResolvedValue([]),
  transaction: jest.fn().mockImplementation((cb) => cb({
    create: jest.fn().mockImplementation((_, v) => v),
    save: jest.fn().mockImplementation((_, v) => Promise.resolve(Array.isArray(v) ? v : { ...v, id: 1 })),
  })),
};

const admin = { id: 1, role: 'ADMIN' };
const draftLookup = () => jest.fn((entity: unknown) => Promise.resolve(entity === OrderMain ? { id: 1 } : entity === Quotation ? { id: 1, status:'QUOTED' } : null));
function deletionTx() {
  let current: OrderMain;
  mockOrderRepo.findOneBy.mockImplementationOnce(async (where) => {
    current = await mockOrderRepo.findOne({ where });
    return current;
  });
  const manager = {
    findOne: jest.fn((entity, opts) => Promise.resolve(entity === OrderMain ? current : null)),
    save: jest.fn((_entity, row) => mockOrderRepo.save(row)),
    query: mockDataSource.query,
    count: jest.fn((_entity, opts) => mockOrderRepo.count(opts)),
    update: jest.fn((_entity, where, value) => mockQuoteRepo.update(where,value)),
  };
  mockDataSource.transaction.mockImplementationOnce(((_isolation: string, cb: Function) => cb(manager)) as any);
  return manager;
}

const mockCustomerServiceDep = { visibleCustomerIds: jest.fn().mockResolvedValue(null) };

describe('OrderService', () => {
  let service: OrderService;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OrderService,
        { provide: getRepositoryToken(SampleMaterial), useValue: { find: jest.fn().mockResolvedValue([]) } },
        { provide: CustomerService, useValue: mockCustomerServiceDep },
        { provide: getRepositoryToken(OrderMain), useValue: mockOrderRepo },
        { provide: getRepositoryToken(OrderSizeMatrix), useValue: mockMatrixRepo },
        { provide: getRepositoryToken(OrderMaterial), useValue: mockMaterialRepo },
        { provide: getRepositoryToken(OrderShipment), useValue: mockShipmentRepo },
        { provide: getRepositoryToken(Quotation), useValue: mockQuoteRepo },
        { provide: getRepositoryToken(QuotationItem), useValue: mockQuoteItemRepo },
        { provide: NumberingService, useValue: new NumberingService(mockRedis as any) },
        { provide: SysConfigService, useValue: { getNumber: jest.fn().mockResolvedValue(0) } },
        { provide: DataSource, useValue: mockDataSource },
        { provide: ChangeLogService, useValue: mockChangeLog },
        { provide: REDIS_CLIENT, useValue: mockRedis },
      ],
    }).compile();

    service = module.get<OrderService>(OrderService);
  });

  // UT-ORD-01: create calculates total_amount = unit_price * qty_total
  it('UT-ORD-01 create calculates total_amount = unit_price * qty_total', async () => {
    const dto = { customer_id: 3, style_name: 'Test', qty_total: 200, unit_price: 15 };
    const manager = {
      create: jest.fn().mockImplementation((_, v) => v),
      save: jest.fn().mockImplementation((_, v) => Promise.resolve(Array.isArray(v) ? v : { ...v, id: 1 })),
    };
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await service.create(dto as any, 1);
    // total = 15 * 200 = 3000
    expect(manager.save.mock.calls[0][1]).toMatchObject({ total_amount: 3000, status: OrderStatus.DRAFT });
  });

  // UT-ORD-02: advanceStatus DRAFT → CONFIRMED
  it('UT-ORD-02 advanceStatus transitions DRAFT→CONFIRMED', async () => {
    const order = makeOrder({ status: OrderStatus.DRAFT });
    mockOrderRepo.findOne.mockResolvedValue(order);
    mockOrderRepo.save.mockResolvedValue({ ...order, status: OrderStatus.CONFIRMED });
    const result = await service.advanceStatus(1);
    expect(result.status).toBe(OrderStatus.CONFIRMED);
  });

  it('下单或保存等到并发删除提交后，拒绝旧页面上的写入', async () => {
    mockOrderRepo.findOne.mockResolvedValue(makeOrder({ status: OrderStatus.DRAFT, approval_status: ApprovalStatus.NONE }));
    mockOrderRepo.update.mockResolvedValueOnce({ affected: 0 });
    await expect(service.advanceStatus(1)).rejects.toThrow('已删除或状态已变更');
    expect(mockOrderRepo.update).toHaveBeenCalledWith(
      { id: 1, deleted: 0, status: OrderStatus.DRAFT, approval_status: ApprovalStatus.NONE },
      { status: OrderStatus.CONFIRMED },
    );
    const manager = { findOne: jest.fn().mockResolvedValue(null), save: jest.fn() };
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await expect(service.update(1, { qty_total: 77 })).rejects.toThrow('已删除或状态已变更');
    expect(manager.save).not.toHaveBeenCalled();
  });

  // UT-ORD-03: D1——下单后手动推进被拒(已生成合同/生产中/已完成由下游事件自动回写)
  it('UT-ORD-03 advanceStatus blocks manual advance after 下单 (D1)', async () => {
    const order = makeOrder({ status: OrderStatus.CONFIRMED });
    mockOrderRepo.findOne.mockResolvedValue(order);
    await expect(service.advanceStatus(1)).rejects.toThrow('不可手动推进');
    expect(mockOrderRepo.save).not.toHaveBeenCalled();
  });

  // UT-ORD-04: advanceStatus throws when DONE
  it('UT-ORD-04 advanceStatus throws BadRequest when already DONE', async () => {
    const order = makeOrder({ status: OrderStatus.DONE });
    mockOrderRepo.findOne.mockResolvedValue(order);
    await expect(service.advanceStatus(1)).rejects.toThrow(BadRequestException);
  });

  // UT-ORD-05: addShipment requires PRODUCING or SHIPPED status
  it('UT-ORD-05 addShipment throws BadRequest if status is DRAFT', async () => {
    const order = makeOrder({ status: OrderStatus.DRAFT });
    mockOrderRepo.findOne.mockResolvedValue(order);
    const dto = { shipment_date: '2024-06-01', qty: 100, cartons: 10 };
    await expect(service.addShipment(1, dto as any, 1)).rejects.toThrow(BadRequestException);
  });

  // UT-ORD-06: addShipment succeeds when PRODUCING
  it('UT-ORD-06 addShipment succeeds when order is PRODUCING', async () => {
    const order = makeOrder({ status: OrderStatus.PRODUCING });
    mockOrderRepo.findOne.mockResolvedValue(order);
    const dto = { shipment_date: '2024-06-01', qty: 100, cartons: 10, tracking_no: 'TRACK123' };
    await service.addShipment(1, dto as any, 1);
    expect(mockShipmentRepo.save).toHaveBeenCalledWith(expect.objectContaining({ order_id: 1, qty: 100 }));
  });

  // UT-ORD-07: findOne throws NotFoundException for missing order
  it('UT-ORD-07 findOne throws NotFoundException for missing order', async () => {
    mockOrderRepo.findOne.mockResolvedValue(null);
    await expect(service.findOne(99)).rejects.toThrow(NotFoundException);
  });

  // UT-ORD-08: 采购量 = 大货总数 × 单件耗用 × (1+损耗%)（订单设计稿公式）
  it('UT-ORD-08 采购量=大货总数×单件耗用×(1+损耗%) during create', async () => {
    const dto = {
      customer_id: 3, style_name: 'Test', qty_total: 100, unit_price: 10,
      materials: [{ item_name: '面料A', unit: 'M', net_usage: 1.5, loss_rate: 10, unit_price: 20 }],
    };
    const manager = {
      create: jest.fn().mockImplementation((_, v) => v),
      save: jest.fn().mockImplementation((_, v) => Promise.resolve(Array.isArray(v) ? v : { ...v, id: 1 })),
    };
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await service.create(dto as any, 1);
    const captured = mockMaterialRepo.create.mock.calls[0][0];
    // loss_usage(含损单件) = 1.5 × 1.1 = 1.65；采购量 = 100 × 1.65 = 165
    expect(captured.loss_usage).toBeCloseTo(1.65, 2);
    expect(captured.total_purchase).toBeCloseTo(165, 2);
  });

  // UT-ORD-09: 整数类材料（个/条）采购量向上取整（1454×1.03=1497.62→1498）
  it('UT-ORD-09 整数类材料采购量向上取整', async () => {
    const dto = {
      customer_id: 3, qty_total: 1454, unit_price: 1,
      materials: [{ item_name: 'YKK拉链', unit: '条', net_usage: 1, loss_rate: 3 }],
    };
    const manager = {
      create: jest.fn().mockImplementation((_, v) => v),
      save: jest.fn().mockImplementation((_, v) => Promise.resolve(Array.isArray(v) ? v : { ...v, id: 1 })),
    };
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await service.create(dto as any, 1);
    const captured = mockMaterialRepo.create.mock.calls[0][0];
    expect(captured.total_purchase).toBe(1498);
  });

  // ── 关联单据（单据间跳转）：报价→订单反查 + 详情带出上游单据号 ──

  // UT-ORD-10: 报价→订单反查（关联单据 chip）
  it('UT-ORD-10 findAll filters by quote_id', async () => {
    mockOrderRepo.findAndCount.mockResolvedValue([[], 0]);
    await service.findAll({ quote_id: 88 } as any);
    const arg = mockOrderRepo.findAndCount.mock.calls.at(-1)[0];
    expect(arg.where).toMatchObject({ quote_id: 88, deleted: 0 });
  });

  // UT-ORD-11: 详情带出上游报价单号（chip 显示单据号而非裸 ID）
  it('UT-ORD-11 findOne returns quote_no of the source quote', async () => {
    mockOrderRepo.findOne.mockResolvedValue(makeOrder({ quote_id: 55 }));
    mockQuoteRepo.findOne.mockResolvedValue({ id: 55, quote_no: 'QT2024010100001' });
    const res: any = await service.findOne(1);
    expect(res.quote_no).toBe('QT2024010100001');
  });

  // UT-ORD-12: 源报价已删 → quote_no 降级 null，详情不 500
  it('UT-ORD-12 findOne degrades quote_no to null when the source quote is gone', async () => {
    mockOrderRepo.findOne.mockResolvedValue(makeOrder({ quote_id: 55 }));
    mockQuoteRepo.findOne.mockResolvedValue(null);
    const res: any = await service.findOne(1);
    expect(res.quote_no).toBeNull();
  });

  // UT-ORD-13: L5——编辑清空单价(unit_price→null)时 total_amount 同步清空,不保留旧值
  it('UT-ORD-13 update clears total_amount when unit_price is cleared (L5)', async () => {
    const order = makeOrder({ status: OrderStatus.DRAFT, unit_price: 10, qty_total: 500, total_amount: 5000 });
    mockOrderRepo.findOne.mockResolvedValue(order);
    const manager = {
      create: jest.fn().mockImplementation((_, v) => v),
      save: jest.fn().mockImplementation((_, v) => Promise.resolve(Array.isArray(v) ? v : { ...v, id: 1 })),
      delete: jest.fn(),
      findOne: draftLookup(),
    };
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await service.update(1, { unit_price: null } as any);
    const savedMain = manager.save.mock.calls.find((c) => c[0] === OrderMain)?.[1];
    expect(savedMain.total_amount).toBeNull();
    expect(savedMain.approval_status).toBe(ApprovalStatus.NONE);
  });

  // #76：客人 PO 原件（导入客人 PO 时挂上）随订单保存；清空发空串能清掉
  it('UT-ORD-76 update 写入/清空 att_po（客人 PO 原件）；不传就不动', async () => {
    const run = async (dto: any, existing: any = {}) => {
      mockOrderRepo.findOne.mockResolvedValue(makeOrder({ status: OrderStatus.DRAFT, att_po: 'old', ...existing }));
      const manager = {
        create: jest.fn().mockImplementation((_, v) => v),
        save: jest.fn().mockImplementation((_, v) => Promise.resolve(Array.isArray(v) ? v : { ...v, id: 1 })),
        delete: jest.fn(),
        findOne: draftLookup(),
      };
      mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
      await service.update(1, dto);
      return manager.save.mock.calls.find((c) => c[0] === OrderMain)?.[1];
    };
    expect((await run({ att_po: '/api/v1/uploads/file?p=private%2Fpo.xlsx' })).att_po).toBe('/api/v1/uploads/file?p=private%2Fpo.xlsx');
    expect((await run({ att_po: '' })).att_po).toBe('');
    expect((await run({ remark: 'x' })).att_po).toBe('old');
    // 新建页导入客人 PO 后直接保存：建单就带上
    const manager = { create: jest.fn().mockImplementation((_, v) => v), save: jest.fn().mockImplementation((_, v) => Promise.resolve(Array.isArray(v) ? v : { ...v, id: 1 })) };
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await service.create({ customer_id: 3, style_name: 'T', qty_total: 1, unit_price: 1, att_po: 'p.xlsx' } as any, 1);
    expect(manager.save.mock.calls[0][1].att_po).toBe('p.xlsx');
  });

  // UT-ORD-14: M9——已完成(终态)订单禁止改矩阵
  // 2026-11-03 收紧为只认草稿：已下单改大数量会绕过金额审批，已生成合同/生产中会改写已签合同的用料量
  it('updateMatrix 只认草稿：已下单/已生成合同/生产中/已完成都拒，且一行库都不写', async () => {
    for (const st of [OrderStatus.CONFIRMED, OrderStatus.CONTRACTED, OrderStatus.PRODUCING, OrderStatus.DONE]) {
      mockOrderRepo.findOne.mockResolvedValueOnce(makeOrder({ status: st, qty_total: 500 }));
      await expect(service.updateMatrix(1, { pos: [], rows: [{ style_no: 'A', qtys: [900] }] }))
        .rejects.toThrow(/只有草稿订单可以修改尺码数量矩阵/);
    }
    expect(mockDataSource.transaction).not.toHaveBeenCalled();
  });

  it('UT-ORD-14 updateMatrix rejects DONE orders (M9)', async () => {
    mockOrderRepo.findOne.mockResolvedValue(makeOrder({ status: OrderStatus.DONE }));
    await expect(service.updateMatrix(1, { rows: [] })).rejects.toThrow(BadRequestException);
    expect(mockMatrixRepo.save).not.toHaveBeenCalled();
  });

  // UT-ORD-15: M9——矩阵变更回填 qty_total/重算 total_amount 与材料,矩阵/主表/材料三线一致
  it('UT-ORD-15 updateMatrix backfills qty_total and recalcs materials (M9)', async () => {
    const order = makeOrder({ status: OrderStatus.DRAFT, qty_total: 500, unit_price: 10, total_amount: 5000 });
    mockOrderRepo.findOne.mockResolvedValue(order);
    mockMatrixRepo.findOne.mockResolvedValue({ id: 9, order_id: 1, matrix_data: { pos: [], rows: [{ style_no: 'A', qtys: [500] }] } });
    const material = {
      id: 5, order_id: 1, item_name: '面料A', unit: 'M', net_usage: 1.5, loss_rate: 10,
      loss_usage: 1.65, qty: 500, total_purchase: 825, final_purchase: 825, round_up: null, unit_price: 20, budget: 16500,
    };
    const manager = {
      findOne: draftLookup(),
      create: jest.fn().mockImplementation((_, v) => v),
      save: jest.fn().mockImplementation((_, v) => Promise.resolve(Array.isArray(v) ? v : { ...v, id: v.id ?? 1 })),
      find: jest.fn().mockResolvedValue([material]),
      query: jest.fn().mockResolvedValue([]),
    };
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await service.updateMatrix(1, { pos: [], rows: [{ style_no: 'A', qtys: [100, 200] }, { style_no: 'A', qtys: [300] }] });
    // 矩阵总数 600 → 主表回填 + 清审批 + bump 内容时间
    expect(order.qty_total).toBe(600);
    expect(order.total_amount).toBe(6000);
    expect(order.approval_status).toBe(ApprovalStatus.NONE);
    expect(order.content_updated_at).toBeInstanceOf(Date);
    // 材料重算:600×1.5×(1+10%)=990(未微调过的 final_purchase 跟随),budget=990×20
    expect(material.qty).toBe(600);
    expect(material.total_purchase).toBeCloseTo(990, 2);
    expect(material.final_purchase).toBeCloseTo(990, 2);
    expect(material.budget).toBeCloseTo(19800, 2);
  });

  // UT-ORD-16: M9——矩阵内容无变化时不 bump content_updated_at,防合同侧「源订单已变更」误报
  it('UT-ORD-16 updateMatrix does not bump content_updated_at when matrix unchanged (M9)', async () => {
    const md = { pos: [], rows: [{ style_no: 'A', qtys: [500] }] };
    const order = makeOrder({ status: OrderStatus.DRAFT, qty_total: 500, unit_price: 10, total_amount: 5000 });
    (order as any).content_updated_at = null;
    mockOrderRepo.findOne.mockResolvedValue(order);
    const manager = {
      findOne: jest.fn((entity: unknown) => Promise.resolve(entity === OrderMain ? order :
        entity === OrderSizeMatrix ? { id: 9, order_id: 1, matrix_data: md } : null)),
      create: jest.fn().mockImplementation((_, v) => v),
      save: jest.fn().mockImplementation((_, v) => Promise.resolve(Array.isArray(v) ? v : { ...v, id: 1 })),
      find: jest.fn().mockResolvedValue([]),
    };
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await service.updateMatrix(1, JSON.parse(JSON.stringify(md)));
    expect(order.content_updated_at).toBeNull();
    expect(manager.save).not.toHaveBeenCalled();
  });

  // UT-ORD-17: 撤回下单——已下单→草稿且清审批（用户反馈：已下单需要能改）
  it('UT-ORD-17 revertToDraft transitions CONFIRMED→DRAFT and clears approval', async () => {
    const order = makeOrder({ status: OrderStatus.CONFIRMED, approval_status: ApprovalStatus.APPROVED, approved_by: 9, approved_at: new Date() });
    mockOrderRepo.findOne.mockResolvedValue(order);
    await service.revertToDraft(1);
    // 断言实体被就地改写（不断言 save 返回值：既有用例的 save mockResolvedValue 会跨用例残留）
    expect(order.status).toBe(OrderStatus.DRAFT);
    expect(order.approval_status).toBe(ApprovalStatus.NONE);
    expect(order.approved_by).toBeNull();
    expect(order.approved_at).toBeNull();
    expect(mockOrderRepo.save).toHaveBeenCalledWith(order);
  });

  // UT-ORD-18: 撤回守卫——草稿/已生成合同均拒绝（后者提示先处理下游合同）
  it('UT-ORD-18 revertToDraft rejects DRAFT and CONTRACTED', async () => {
    mockOrderRepo.findOne.mockResolvedValue(makeOrder({ status: OrderStatus.DRAFT }));
    await expect(service.revertToDraft(1)).rejects.toThrow('本就是草稿');
    mockOrderRepo.findOne.mockResolvedValue(makeOrder({ status: OrderStatus.CONTRACTED }));
    mockDataSource.query.mockResolvedValueOnce([{ contract_no: 'HT-20260901-001' }]); // 名下还有活合同（B039 后按真实合同判）
    await expect(service.revertToDraft(1)).rejects.toThrow('已生成合同的订单不可撤回');
    expect(mockOrderRepo.save).not.toHaveBeenCalled();
  });

  // UT-ORD-19: 删除引用报价的草稿订单——报价无其它订单引用时解锁（已成单→已报价）
  it('UT-ORD-19 remove unlocks quote when no other orders reference it', async () => {
    mockOrderRepo.findOne.mockResolvedValue(makeOrder({ status: OrderStatus.DRAFT, quote_id: 7 }));
    mockOrderRepo.count.mockResolvedValue(0);
    deletionTx();
    await service.remove(1, admin);
    expect(mockQuoteRepo.update).toHaveBeenCalledWith({ id: 7, status: 'ORDERED' }, { status: 'QUOTED' });
  });

  // UT-ORD-20: 删除草稿订单但报价仍被其它订单引用——报价保持已成单不动
  it('UT-ORD-20 remove keeps quote ORDERED when other orders still reference it', async () => {
    mockOrderRepo.findOne.mockResolvedValue(makeOrder({ status: OrderStatus.DRAFT, quote_id: 7 }));
    mockOrderRepo.count.mockResolvedValue(1);
    deletionTx();
    await service.remove(1, admin);
    expect(mockQuoteRepo.update).not.toHaveBeenCalled();
  });

  it('本人草稿可删除，业务员不得删除他人或缺少创建人的草稿，其他岗位不可代删', async () => {
    const owner = { id: 18, role: 'BUSINESS' };
    for (const [actor, createdBy] of [[owner, 19], [owner, null], [{ id: 18, role: 'SHIPPING' }, 18]] as const) {
      mockOrderRepo.findOne.mockResolvedValueOnce(makeOrder({ created_by: createdBy }));
      const tx = deletionTx();
      await expect(service.remove(1, actor)).rejects.toThrow('本人创建');
      expect(tx.save).not.toHaveBeenCalled();
    }
    mockOrderRepo.findOne.mockResolvedValueOnce(makeOrder({ created_by: '18' }));
    const tx = deletionTx();
    await service.remove(1, owner);
    expect(tx.findOne).toHaveBeenCalledWith(OrderMain, { where:{id:1,deleted:0}, lock:{mode:'pessimistic_write'} });
    expect(tx.save).toHaveBeenCalledWith(OrderMain, expect.objectContaining({deleted:1}));
  });

  // UT-ORD-21: 行级「已生成合同」标记（用户反馈 2026-08-03）——有合同行的材料 contracted=true 并带合同号
  it('UT-ORD-21 findOne flags materials that already have a contract', async () => {
    mockOrderRepo.findOne.mockResolvedValue(makeOrder());
    mockMaterialRepo.find.mockResolvedValueOnce([
      { id: 11, item_name: '面料A' }, { id: 12, item_name: '辅料B' },
    ]);
    // 分色展开成多行合同明细 → 同一订单材料出现多次，只应折算成一条合同
    mockDataSource.query.mockResolvedValueOnce([
      { omid: 11, contract_id: 5, contract_no: 'HT-20260803-001' },
    ]);
    const res: any = await service.findOne(1);
    expect(res.materials[0]).toMatchObject({
      id: 11, contracted: true, contracts: [{ id: 5, contract_no: 'HT-20260803-001' }],
    });
    expect(res.materials[1]).toMatchObject({ id: 12, contracted: false, contracts: [] });
  });

  // 2026-11-03：几张订单的料合进一张合同（合同只挂第一张订单），其余订单原来显示「未订」、再点生成就重复下单
  // （生产 HT-20261102-008 合了 10 张订单的春亚纺，另外 9 张都显示未订；全库 157 行、54 张订单）
  it('11-03 findOne 按料行查已订：挂在别的订单名下的合并合同也算，并带上那张订单号', async () => {
    mockOrderRepo.findOne.mockResolvedValue(makeOrder({ id: 156 }));
    mockMaterialRepo.find.mockResolvedValueOnce([{ id: '2286', item_name: '240T春亚纺' }, { id: '2290', item_name: '扁松紧' }]);
    mockDataSource.query.mockResolvedValueOnce([   // mysql2 的 bigint 是字符串
      { omid: '2286', contract_id: '386', contract_no: 'HT-20261102-008', order_id: '157', order_no: 'O-20261028-005' },
    ]);
    const res: any = await service.findOne(156);
    expect(res.materials[0]).toMatchObject({
      contracted: true,
      contracts: [{ id: 386, contract_no: 'HT-20261102-008', order_id: 157, order_no: 'O-20261028-005' }],
    });
    expect(res.materials[1]).toMatchObject({ contracted: false, contracts: [] });
    const [sql, params] = mockDataSource.query.mock.calls.at(-1)!;
    expect(sql).toMatch(/cm\.order_material_id IN \(\?\)/);
    expect(sql).not.toMatch(/c\.order_id = \?/); // 不再只认挂在本订单名下的合同
    expect(sql).toMatch(/c\.deleted = 0/);
    expect(params).toEqual([['2286', '2290']]);
  });

  it('11-03 findOne 订单没有材料行时不查合同（IN () 是语法错误，详情会 500）', async () => {
    mockOrderRepo.findOne.mockResolvedValue(makeOrder());
    mockMaterialRepo.find.mockResolvedValueOnce([]);
    const res: any = await service.findOne(1);
    expect(res.materials).toEqual([]);
    expect(mockDataSource.query.mock.calls.some(([sql]) => String(sql).includes('contract_material'))).toBe(false);
  });

  // UT-ORD-22: 编辑订单必须保住材料行 ID——否则合同侧 order_material_id 悬空、「已订」标记全丢
  it('UT-ORD-22 update keeps existing material row ids and only deletes dropped rows', async () => {
    mockOrderRepo.findOne.mockResolvedValue(makeOrder({ status: OrderStatus.DRAFT }));
    const manager = {
      find: jest.fn().mockResolvedValue([{ id: 11 }, { id: 12 }]),
      delete: jest.fn().mockResolvedValue({}),
      create: jest.fn().mockImplementation((_, v) => v),
      save: jest.fn().mockImplementation((_, v) => Promise.resolve(v)),
      findOne: draftLookup(),
      query: jest.fn().mockResolvedValue([]), // 被删的 12 号行没进过合同（B007）
    };
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await service.update(1, {
      materials: [{ id: 11, item_name: '面料A' }, { item_name: '新增料C' }],
    } as any);
    const saved = manager.save.mock.calls.find((c) => Array.isArray(c[1]))?.[1];
    // 原地更新，ID 不变；统一成库里读出来的字符串形态，TypeORM 才认得出是老行（2026-09-21 生产 500）
    expect(saved[0]).toMatchObject({ id: '11', item_name: '面料A' });
    expect(saved[1].id).toBeUndefined();                            // 新增行不带 ID
    // 12 号行本次没提交 → 只删它，不再整表删
    expect(manager.delete).toHaveBeenCalledWith(OrderMaterial, expect.objectContaining({ order_id: 1 }));
    expect(manager.delete.mock.calls[0][1].id).toBeDefined();
  });

  // ——— 11-04 老板拍板：最终采购量第一次保存后不再跟着件数/单耗/拆分方式变（生产 196 行对不上，整单多 140%）———
  describe('编辑时最终采购量跟着重算', () => {
    // 库里这一行：1000 件 × 1.2 × 1.03 = 1236
    const prevRow = (o: any = {}) => ({ id: '11', item_name: '面料A', unit: '米', net_usage: '1.2000', loss_rate: '3.00',
      split_mode: 'NONE', color: '', total_purchase: '1236.0000', final_purchase: '1236.0000', ...o });
    const saveWith = async (prev: any, sub: any, dto: any = { qty_total: 2000 }) => {
      mockOrderRepo.findOne.mockResolvedValue(makeOrder({ status: OrderStatus.DRAFT, qty_total: 1000 }));
      const manager = {
        find: jest.fn().mockResolvedValue([prev]), delete: jest.fn().mockResolvedValue({}),
        create: jest.fn().mockImplementation((_: any, v: any) => v),
        save: jest.fn().mockImplementation((_: any, v: any) => Promise.resolve(v)),
        findOne: draftLookup(), query: jest.fn().mockResolvedValue([]),
      };
      mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
      await service.update(1, { ...dto, materials: [{ id: 11, item_name: '面料A', unit: '米', net_usage: 1.2, loss_rate: 3,
        split_mode: prev.split_mode, color: prev.color, final_purchase: +prev.final_purchase, ...sub }] } as any);
      return manager.save.mock.calls.find((c) => Array.isArray(c[1]))![1][0];
    };

    it('原来跟系统量一致（没手调过）、这次件数 1000→2000：跟着算成 2472，不再停在 1236', async () => {
      const row = await saveWith(prevRow(), {});
      expect(row.total_purchase).toBeCloseTo(2472);
      expect(row.final_purchase).toBeCloseTo(2472);
    });

    it('以前手调过（1300 ≠ 1236）、这次没动它：保留 1300', async () => {
      const row = await saveWith(prevRow({ final_purchase: '1300.0000' }), {});
      expect(row.final_purchase).toBe(1300);
    });

    it('自动进一只改最终采购量和预算，可改为不取整，也能改回自动', async () => {
      const sub = { net_usage: 0.3333, loss_rate: 0, unit_price: 10, final_purchase_manual: 0, final_purchase: undefined };
      const row = await saveWith(prevRow(), sub, { qty_total: 7 });
      expect(row).toMatchObject({ total_purchase: 2.3331, final_purchase: 3, final_purchase_manual: 0, budget: 30 });
      const unrounded = await saveWith(row, { ...sub, round_up: 0 }, { qty_total: 7 });
      expect(unrounded).toMatchObject({ total_purchase: 2.3331, final_purchase: 2.3331, final_purchase_manual: 0, budget: 23.331 });
      const reset = await saveWith({ ...unrounded, final_purchase: 2.8, final_purchase_manual: 1 }, sub, { qty_total: 7 });
      expect(reset).toMatchObject({ total_purchase: 2.3331, final_purchase: 3, final_purchase_manual: 0 });
    });

    it('新客户端确认自动后，实时按最新用量计算，不信任联同提交的旧值', async () => {
      const row = await saveWith(prevRow(), { net_usage: 0.2345, loss_rate: 0, final_purchase_manual: 0 }, { qty_total: 50 });
      expect(row).toMatchObject({ total_purchase: 11.725, final_purchase: 12, final_purchase_manual: 0 });
      const next = await saveWith(row, { net_usage: 0.2345, loss_rate: 0 }, { qty_total: 100 });
      expect(next).toMatchObject({ total_purchase: 23.45, final_purchase: 24, final_purchase_manual: 0 });
    });

    it('手填值与当前系统量相同也保留来源，旧客户端重传也不丢失', async () => {
      const row = await saveWith(prevRow(), { final_purchase_manual: 1, final_purchase: 2472 });
      expect(row).toMatchObject({ total_purchase: 2472, final_purchase: 2472, final_purchase_manual: 1 });
      const next = await saveWith(row, {}, { qty_total: 1000 });
      expect(next).toMatchObject({ total_purchase: 1236, final_purchase: 2472, final_purchase_manual: 1 });
      await expect(saveWith(prevRow(), { final_purchase_manual: 1, final_purchase: 0 })).rejects.toThrow('须大于 0');
    });

    it('旧客户端原样重传历史小数不进一，新客户端明确选择自动才进一', async () => {
      const before = prevRow({ total_purchase: '741.6000', final_purchase: '741.6000' });
      const legacy = await saveWith(before, {}, { qty_total: 600 });
      expect(legacy).toMatchObject({ total_purchase: 741.6, final_purchase: 741.6, final_purchase_manual: null });
      const auto = await saveWith(before, { final_purchase_manual: 0 }, { qty_total: 600 });
      expect(auto).toMatchObject({ total_purchase: 741.6, final_purchase: 742, final_purchase_manual: 0 });
    });

    it('这次手改了最终采购量：用改的值', async () => {
      const row = await saveWith(prevRow(), { final_purchase: 2500 });
      expect(row.final_purchase).toBe(2500);
    });

    it('不拆改成按色单行：就算以前手调过，也换成该色的量（原来每个颜色都沿用整单量，多订几倍）', async () => {
      const row = await saveWith(prevRow({ final_purchase: '1300.0000' }), { split_mode: 'PER_COLOR', color: '白' }, {
        qty_total: 1000, matrix_data: { pos: [{ po_no: 'P1' }], rows: [{ color: '白', size: 'S', qtys: [400] }, { color: '黑', size: 'S', qtys: [600] }] },
      });
      expect(row.total_purchase).toBeCloseTo(494.4);
      expect(row.final_purchase).toBe(495);
      expect(row.final_purchase_manual).toBe(0);
    });

    it('库里是 0（老数据没填过）：跟系统量走', async () => {
      const row = await saveWith(prevRow({ final_purchase: '0.0000' }), { final_purchase: 0 });
      expect(row.final_purchase).toBeCloseTo(2472);
    });
  });

  // UT-ORD-23: 越权守卫——传别的订单的材料行 ID，当新增行处理，不得把那行改绑过来
  it('UT-ORD-23 update treats foreign material ids as new rows', async () => {
    mockOrderRepo.findOne.mockResolvedValue(makeOrder({ status: OrderStatus.DRAFT }));
    const manager = {
      find: jest.fn().mockResolvedValue([{ id: 11 }]),
      delete: jest.fn().mockResolvedValue({}),
      create: jest.fn().mockImplementation((_, v) => v),
      save: jest.fn().mockImplementation((_, v) => Promise.resolve(v)),
      findOne: draftLookup(),
      query: jest.fn().mockResolvedValue([]),
    };
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await service.update(1, { materials: [{ id: 999, item_name: '别单的料' }] } as any);
    const saved = manager.save.mock.calls.find((c) => Array.isArray(c[1]))?.[1];
    expect(saved[0].id).toBeUndefined();
  });

  // ===== #120 防线·保存闸：同名材料多行 + 标了拆分（buildMaterials 是 create/update/importFromQuote 共同漏斗） =====

  it('UT-ORD-DS-01 create 拦订单73版型：同名多行各填一色 + BY_COLOR', async () => {
    const dto = {
      customer_id: 3, style_name: 'T', qty_total: 800, unit_price: 1,
      materials: [
        { item_name: '金属丝底PU', color: '米白', split_mode: 'BY_COLOR', net_usage: 1 },
        { item_name: '金属丝底PU', color: '咖色', split_mode: 'BY_COLOR', net_usage: 1 },
      ],
    };
    const manager = {
      create: jest.fn().mockImplementation((_, v) => v),
      save: jest.fn().mockImplementation((_, v) => Promise.resolve(Array.isArray(v) ? v : { ...v, id: 1 })),
    };
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await expect(service.create(dto as any, 1)).rejects.toThrow(/金属丝底PU.*拆分/);
  });

  it('UT-ORD-DS-02 create 放行订单42版型：部位互异非空 + 颜色全空（按部位分摊净耗）', async () => {
    const dto = {
      customer_id: 3, style_name: 'T', qty_total: 500, unit_price: 1,
      materials: [
        { item_name: '双面呢', part: '前胸后背', color: '', split_mode: 'BY_COLOR', net_usage: 0.5 },
        { item_name: '双面呢', part: '大袖', color: '', split_mode: 'BY_COLOR', net_usage: 0.3 },
        { item_name: '双面呢', part: '前下片', color: '', split_mode: 'BY_COLOR', net_usage: 0.2 },
      ],
    };
    const manager = {
      create: jest.fn().mockImplementation((_, v) => v),
      save: jest.fn().mockImplementation((_, v) => Promise.resolve(Array.isArray(v) ? v : { ...v, id: 1 })),
    };
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await expect(service.create(dto as any, 1)).resolves.toBeTruthy();
  });

  it('UT-ORD-DS-03 update 也过同一把闸（同漏斗）', async () => {
    mockOrderRepo.findOne.mockResolvedValueOnce({ id: 9, qty_total: 800, status: OrderStatus.DRAFT, deleted: 0 });
    const manager = {
      create: jest.fn().mockImplementation((_, v) => v),
      save: jest.fn().mockImplementation((_, v) => Promise.resolve(v)),
      find: jest.fn().mockResolvedValue([]),
      findOne: draftLookup(),
      delete: jest.fn(),
    };
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await expect(service.update(9, {
      materials: [
        { item_name: '拉链', color: '黑色', split_mode: 'BY_COLOR', net_usage: 1 },
        { item_name: '拉链', color: '黑色', split_mode: 'BY_COLOR', net_usage: 1 },
      ],
    } as any)).rejects.toThrow(/拉链/);
  });

  // ===== importFromQuote：重导拦截与拆分设置保留（cm#41 悬空事故的根治） =====

  const IMP_ORDER = { id: 32, status: OrderStatus.DRAFT, qty_total: 900, deleted: 0, style_no: 'M1' };
  const IMP_QUOTE = { id: 7, status: QuoteStatus.QUOTED, customer_id: 3, rmb_total: 12 };
  const impManager = () => ({
    create: jest.fn().mockImplementation((_, v) => v),
    save: jest.fn().mockImplementation((_, v) => Promise.resolve(Array.isArray(v) ? v : { ...v, id: 1 })),
    find: jest.fn().mockResolvedValue([]),
    findOne: draftLookup(),   // 重导会读一次矩阵（按色单行算该色件数用）
    delete: jest.fn(),
  });

  it('UT-IMP-01 已生成合同的订单拒绝重导——整表重插会把合同行的溯源打断（生产 cm#41 实发）', async () => {
    mockOrderRepo.findOne.mockResolvedValueOnce({ ...IMP_ORDER });
    mockQuoteRepo.findOne.mockResolvedValueOnce({ ...IMP_QUOTE });
    mockQuoteItemRepo.find.mockResolvedValueOnce([]);
    mockDataSource.query.mockResolvedValueOnce([{ contract_no: 'HT-20260724-001' }]);
    mockDataSource.transaction.mockClear();
    await expect(service.importFromQuote(32, 7)).rejects.toThrow(/HT-20260724-001.*删除相关合同/);
    expect(mockDataSource.transaction).not.toHaveBeenCalled(); // 一行都没动
  });

  it('UT-IMP-02 没有合同时照常重导：先清旧行再插新行', async () => {
    mockOrderRepo.findOne.mockResolvedValueOnce({ ...IMP_ORDER });
    mockQuoteRepo.findOne.mockResolvedValueOnce({ ...IMP_QUOTE });
    mockQuoteItemRepo.find.mockResolvedValueOnce([
      { id: 71, item_name: '主面料', quote_usage: 1.2, loss_rate: 3, rmb_price: 8 },
    ]);
    mockDataSource.query.mockResolvedValueOnce([]); // 无合同
    const m = impManager();
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(m));
    await service.importFromQuote(32, 7);
    expect(m.delete).toHaveBeenCalledWith(expect.anything(), { order_id: 32 });
    const saved = m.save.mock.calls.find((c) => Array.isArray(c[1]))![1];
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ item_name: '主面料', quote_item_id: 71, split_mode: 'NONE' });
  });

  it('UT-IMP-03 重导保留拆分设置：品名唯一对应的行，split_mode 与 size_specs 原样带过去', async () => {
    mockOrderRepo.findOne.mockResolvedValueOnce({ ...IMP_ORDER });
    mockQuoteRepo.findOne.mockResolvedValueOnce({ ...IMP_QUOTE });
    mockQuoteItemRepo.find.mockResolvedValueOnce([
      { id: 71, item_name: '拉链', quote_usage: 1, loss_rate: 3 },
      { id: 72, item_name: '主面料', quote_usage: 1.2, loss_rate: 3 },
    ]);
    mockDataSource.query.mockResolvedValueOnce([]);
    const m = impManager();
    m.find.mockResolvedValueOnce([
      { item_name: '拉链', split_mode: 'BY_SIZE', size_specs: { S: '50', M: '55' } },
      { item_name: '主面料', split_mode: 'NONE', size_specs: null },
    ]);
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(m));
    await service.importFromQuote(32, 7);
    const saved = m.save.mock.calls.find((c) => Array.isArray(c[1]))![1];
    const zip = saved.find((r: any) => r.item_name === '拉链');
    const fab = saved.find((r: any) => r.item_name === '主面料');
    expect(zip).toMatchObject({ split_mode: 'BY_SIZE', size_specs: { S: '50', M: '55' } });
    expect(fab.split_mode).toBe('NONE'); // 本来没拆的不凭空带
  });

  it('UT-IMP-04 品名对不唯一就不猜：报价里两行同名时不携带旧拆分设置', async () => {
    mockOrderRepo.findOne.mockResolvedValueOnce({ ...IMP_ORDER });
    mockQuoteRepo.findOne.mockResolvedValueOnce({ ...IMP_QUOTE });
    mockQuoteItemRepo.find.mockResolvedValueOnce([
      { id: 71, item_name: '拉链', part: '门襟', quote_usage: 1, loss_rate: 3 },
      { id: 72, item_name: '拉链', part: '口袋', quote_usage: 0.5, loss_rate: 3 },
    ]);
    mockDataSource.query.mockResolvedValueOnce([]);
    const m = impManager();
    m.find.mockResolvedValueOnce([{ item_name: '拉链', split_mode: 'BY_COLOR', size_specs: null }]);
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(m));
    await service.importFromQuote(32, 7);
    const saved = m.save.mock.calls.find((c) => Array.isArray(c[1]))![1];
    expect(saved.every((r: any) => r.split_mode === 'NONE')).toBe(true);
  });
  // ===== 按色单行 PER_COLOR（#122 daisy：同一种料不同颜色不同供应商/单价）=====
  // 矩阵按订单 73：米白 2264 件、浅棕 2264 件
  const MX = { pos: [{ po_no: 'P1' }], rows: [
    { color: '米白11-0602', size: 'PP', qtys: [336] }, { color: '米白11-0602', size: 'P', qtys: [526] },
    { color: '米白11-0602', size: 'M', qtys: [740] }, { color: '米白11-0602', size: 'G', qtys: [662] },
    { color: '浅棕18-1048', size: 'PP', qtys: [455] }, { color: '浅棕18-1048', size: 'P', qtys: [552] },
    { color: '浅棕18-1048', size: 'M', qtys: [718] }, { color: '浅棕18-1048', size: 'G', qtys: [539] },
  ] };
  const PC_ROWS = [
    { item_name: '金属丝底PU', color: '米白11-0602', split_mode: 'PER_COLOR', unit: '米', net_usage: 1.71, loss_rate: 3, round_up: 1, supplier: 'A厂', unit_price: 10 },
    { item_name: '金属丝底PU', color: '浅棕18-1048', split_mode: 'PER_COLOR', unit: '米', net_usage: 1.71, loss_rate: 3, round_up: 1, supplier: 'B厂', unit_price: 12 },
  ];
  const savedMaterials = (m: any) => m.save.mock.calls.find((c: any[]) => Array.isArray(c[1]))![1];

  it('UT-PC-ORD-01 create：按色单行的算量基数是该色件数（2264），不是大货总数（4528）', async () => {
    const m = {
      create: jest.fn().mockImplementation((_, v) => v),
      save: jest.fn().mockImplementation((_, v) => Promise.resolve(Array.isArray(v) ? v : { ...v, id: 1 })),
    };
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(m));
    await service.create({ customer_id: 3, style_name: 'T', qty_total: 4528, unit_price: 1, matrix_data: MX, materials: PC_ROWS } as any, 1);
    const rows = savedMaterials(m);
    expect(rows.map((r: any) => [r.color, r.qty, r.total_purchase, r.final_purchase, r.supplier])).toEqual([
      ['米白11-0602', 2264, 3988, 3988, 'A厂'],   // ceil(2264×1.71×1.03)=3988，与订单 73 合同上的数一致
      ['浅棕18-1048', 2264, 3988, 3988, 'B厂'],
    ]);
  });

  it('UT-PC-ORD-02 create：按色单行选了矩阵里没有的颜色 → 拒绝（否则件数 0、采购量 0 还不报错）', async () => {
    mockDataSource.transaction.mockImplementationOnce((cb) => cb({
      create: jest.fn().mockImplementation((_, v) => v),
      save: jest.fn().mockImplementation((_, v) => Promise.resolve(Array.isArray(v) ? v : { ...v, id: 1 })),
    }));
    await expect(service.create({ customer_id: 3, style_name: 'T', qty_total: 4528, unit_price: 1, matrix_data: MX,
      materials: [{ ...PC_ROWS[0], color: '咖色' }] } as any, 1)).rejects.toThrow(/咖色/);
  });

  it('UT-PC-ORD-03 update 没带矩阵时用库里的矩阵算该色件数', async () => {
    mockOrderRepo.findOne.mockResolvedValueOnce({ id: 9, qty_total: 4528, status: OrderStatus.DRAFT, deleted: 0 });
    const m = {
      create: jest.fn().mockImplementation((_, v) => v),
      save: jest.fn().mockImplementation((_, v) => Promise.resolve(v)),
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockImplementation((entity) => Promise.resolve(entity === OrderSizeMatrix ? { order_id: 9, matrix_data: MX } : entity === OrderMain ? { id: 9 } : null)),
      delete: jest.fn(),
    };
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(m));
    await service.update(9, { materials: [PC_ROWS[1]] } as any);
    expect(savedMaterials(m)[0]).toMatchObject({ color: '浅棕18-1048', qty: 2264, total_purchase: 3988 });
  });

  it('UT-PC-ORD-04 updateMatrix：颜色之间挪数、总数不变，按色单行的行也要重算（原来只看总数变没变）', async () => {
    const order = makeOrder({ status: OrderStatus.DRAFT, qty_total: 4528, unit_price: 10, total_amount: 45280 });
    mockOrderRepo.findOne.mockResolvedValue(order);
    mockMatrixRepo.findOne.mockResolvedValue({ id: 9, order_id: 1, matrix_data: MX });
    const perColor = { id: 5, order_id: 1, item_name: '金属丝底PU', color: '米白11-0602', split_mode: 'PER_COLOR', unit: '米',
      net_usage: 1, loss_rate: 0, round_up: 0, qty: 2264, total_purchase: 2264, final_purchase: 2264, unit_price: 10, budget: 22640 };
    const whole = { id: 6, order_id: 1, item_name: '主标', color: '', split_mode: 'NONE', unit: '个',
      net_usage: 1, loss_rate: 0, round_up: 1, qty: 4528, total_purchase: 4528, final_purchase: 4528, unit_price: 1, budget: 4528 };
    const manager = {
      findOne: draftLookup(),
      create: jest.fn().mockImplementation((_, v) => v),
      save: jest.fn().mockImplementation((_, v) => Promise.resolve(Array.isArray(v) ? v : { ...v, id: v.id ?? 1 })),
      find: jest.fn().mockResolvedValue([perColor, whole]),
      query: jest.fn().mockResolvedValue([]),
    };
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    // 米白挪成 3000、浅棕 1528，总数仍 4528
    await service.updateMatrix(1, { pos: [{ po_no: 'P1' }], rows: [
      { color: '米白11-0602', size: 'M', qtys: [3000] }, { color: '浅棕18-1048', size: 'M', qtys: [1528] },
    ] });
    expect(order.qty_total).toBe(4528);
    expect(perColor).toMatchObject({ qty: 3000, total_purchase: 3000, final_purchase: 3000, budget: 30000 });
    expect(whole).toMatchObject({ qty: 4528, total_purchase: 4528 });   // 不拆的行重算结果不变
  });

  // ===== 2026-09-20 全系统审查 · 订单模块缺陷回归（B0xx/B1xx 为清单编号） =====

  const txManager = (over: Record<string, any> = {}) => ({
    create: jest.fn().mockImplementation((_: any, v: any) => v),
    save: jest.fn().mockImplementation((_: any, v: any) => Promise.resolve(Array.isArray(v) ? v : { ...v, id: v.id ?? 1 })),
    find: jest.fn().mockResolvedValue([]),
    findOne: draftLookup(),
    delete: jest.fn().mockResolvedValue({}),
    query: jest.fn().mockResolvedValue([]),
    ...over,
  });

  it('B007 编辑订单删掉已进合同的材料行 → 拒绝并点名合同号，一行都不删', async () => {
    mockOrderRepo.findOne.mockResolvedValue(makeOrder({ status: OrderStatus.DRAFT }));
    const manager = txManager({
      find: jest.fn().mockResolvedValue([{ id: 11, item_name: '面料A' }, { id: 12, item_name: '金属丝底PU' }]),
      query: jest.fn().mockResolvedValue([{ omid: 12, contract_no: 'HT-20260910-003' }]),
    });
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await expect(service.update(1, { materials: [{ id: 11, item_name: '面料A' }] } as any))
      .rejects.toThrow(/金属丝底PU.*HT-20260910-003/);
    // 在同一事务内同时保护已订行不被删、不被重算。
    expect(manager.query.mock.calls[0][1]).toEqual([[11, 12]]);
    expect(manager.delete).not.toHaveBeenCalled();
    expect(manager.save.mock.calls.some((c) => Array.isArray(c[1]))).toBe(false);
  });

  it('B007 草稿没删行也要查合同，避免自动进一覆盖已订行', async () => {
    mockOrderRepo.findOne.mockResolvedValue(makeOrder({ status: OrderStatus.DRAFT }));
    const manager = txManager({
      find: jest.fn().mockResolvedValue([{ id: 11, item_name: '面料A', sort_order: 0, final_purchase: '40.35' }]),
      query: jest.fn().mockResolvedValue([{ omid: 11, contract_no: 'HT-01' }]),
    });
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await service.update(1, { materials: [{ id: 11, item_name: '面料A', final_purchase_manual: 0 }, { item_name: '新料' }] } as any);
    expect(manager.query.mock.calls[0][1]).toEqual([[11]]);
    expect(savedMaterials(manager).map((m: any) => m.item_name)).toEqual(['新料']);
    expect(manager.delete).toHaveBeenCalled();
  });

  it('B050 整数单位：300×0.07 / 100×0.2×1.05 的浮点噪声不能让 ceil 多买 1 个', () => {
    expect(OrderServiceStatic.calcPurchase(300, 0.07, 0, '个').total).toBe(21);
    expect(OrderServiceStatic.calcPurchase(100, 0.2, 5, '个').total).toBe(21);
    expect(OrderServiceStatic.calcPurchase(100, 0.2, 5, undefined, true).total).toBe(21);
    // 真有小数照样向上取整、非整数单位仍保留 4 位
    expect(OrderServiceStatic.calcPurchase(1454, 1, 3, '条').total).toBe(1498);
    expect(OrderServiceStatic.calcPurchase(300, 0.07, 0, '米').total).toBe(21);
    expect(OrderServiceStatic.calcPurchase(7, 0.3333, 0, '米').total).toBe(2.3331);
  });

  it('B052 编辑改买家 → 同步刷新 buyer_name 快照；清空买家 → 快照一起清', async () => {
    const order = makeOrder({ status: OrderStatus.DRAFT, buyer_id: 5, buyer_name: 'A公司' });
    mockOrderRepo.findOne.mockResolvedValue(order);
    mockDataSource.query.mockResolvedValueOnce([{ name: 'B公司' }]);
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(txManager()));
    await service.update(1, { buyer_id: 8 } as any);
    expect(mockDataSource.query.mock.calls.at(-1)[1]).toEqual([8]);
    expect(order).toMatchObject({ buyer_id: 8, buyer_name: 'B公司' });

    mockDataSource.transaction.mockImplementationOnce((cb) => cb(txManager()));
    await service.update(1, { buyer_id: null } as any);
    expect(order.buyer_id).toBeNull();
    expect(order.buyer_name).toBeNull();
  });

  it('B052 买家 ID 不存在 → 400，不落库', async () => {
    mockOrderRepo.findOne.mockResolvedValue(makeOrder({ status: OrderStatus.DRAFT }));
    mockDataSource.query.mockResolvedValueOnce([]);
    mockDataSource.transaction.mockClear();
    await expect(service.update(1, { buyer_id: 404 } as any)).rejects.toThrow(/最终买家客户 #404 不存在/);
    expect(mockDataSource.transaction).not.toHaveBeenCalled();
  });

  it('B053 从报价导入带入单价后重算 total_amount（否则直接「下单」拿陈旧金额绕过阈值审批）', async () => {
    mockOrderRepo.findOne.mockResolvedValueOnce({ ...IMP_ORDER, qty_total: 1000, unit_price: null, total_amount: null });
    mockQuoteRepo.findOne.mockResolvedValueOnce({ ...IMP_QUOTE, rmb_total: 500 });
    mockQuoteItemRepo.find.mockResolvedValueOnce([]);
    mockDataSource.query.mockResolvedValueOnce([]);
    const m = impManager();
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(m));
    await service.importFromQuote(32, 7);
    const savedMain = m.save.mock.calls.find((c) => c[0] === OrderMain)![1];
    expect(savedMain).toMatchObject({ unit_price: 500, total_amount: 500000 });
  });

  it('B054 报价明细损耗 0%、单价 0 元原样导入，不被当成「没填」', async () => {
    mockOrderRepo.findOne.mockResolvedValueOnce({ ...IMP_ORDER, qty_total: 100 });
    mockQuoteRepo.findOne.mockResolvedValueOnce({ ...IMP_QUOTE });
    mockQuoteItemRepo.find.mockResolvedValueOnce([
      { id: 71, item_name: '客供辅料', quote_usage: '2.0000', loss_rate: '0.00', rmb_price: '0.0000' }, // mysql decimal 回来是字符串
      { id: 72, item_name: '主面料', quote_usage: 1.2, loss_rate: null, rmb_price: null },              // 真没填才回退默认
    ]);
    mockDataSource.query.mockResolvedValueOnce([]);
    const m = impManager();
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(m));
    await service.importFromQuote(32, 7);
    const saved = m.save.mock.calls.find((c) => Array.isArray(c[1]))![1];
    expect(saved[0]).toMatchObject({ item_name: '客供辅料', loss_rate: 0, unit_price: 0, total_purchase: 200 });
    expect(saved[1]).toMatchObject({ item_name: '主面料', loss_rate: 3 });
    expect(saved[1].unit_price).toBeUndefined();
  });

  it('B055 改矩阵把颜色改名后，按色单行对不上 → 拒绝，不把该行算成 0 也不落矩阵', async () => {
    const order = makeOrder({ status: OrderStatus.DRAFT, qty_total: 4528, unit_price: 10 });
    mockOrderRepo.findOne.mockResolvedValue(order);
    mockMatrixRepo.findOne.mockResolvedValue({ id: 9, order_id: 1, matrix_data: MX });
    const perColor = { id: 5, order_id: 1, item_name: '金属丝底PU', color: '米白11-0602', split_mode: 'PER_COLOR', unit: '米',
      net_usage: 1, loss_rate: 0, round_up: 0, qty: 2264, total_purchase: 2264, final_purchase: 2264, unit_price: 10, budget: 22640 };
    const manager = txManager({ find: jest.fn().mockResolvedValue([perColor]) });
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await expect(service.updateMatrix(1, { pos: [{ po_no: 'P1' }], rows: [
      { color: '米白色11-0602', size: 'M', qtys: [3000] }, { color: '浅棕18-1048', size: 'M', qtys: [1528] },
    ] })).rejects.toThrow(/金属丝底PU.*米白11-0602.*不在数量搭配矩阵里/);
    expect(perColor.total_purchase).toBe(2264); // 没被改成 0
    expect(manager.save.mock.calls.some((c) => c[0] === OrderSizeMatrix || c[0] === OrderMaterial)).toBe(false);
  });

  it('11-03 料合进了别的订单的合同 → 不能删单（删了那张合同的行就指向已删订单）', async () => {
    mockOrderRepo.findOne.mockResolvedValue(makeOrder({ id: 156, status: OrderStatus.DRAFT, quote_id: 7 }));
    mockDataSource.query
      .mockResolvedValueOnce([])                                       // 名下没有合同
      .mockResolvedValueOnce([{ contract_no: 'HT-20261102-008' }]);    // 但料合进了订单 157 的合同
    deletionTx();
    await expect(service.remove(156, admin)).rejects.toThrow(/合进别的订单的合同（HT-20261102-008）.*不能删除/);
    expect(mockOrderRepo.save).not.toHaveBeenCalled();
    expect(mockQuoteRepo.update).not.toHaveBeenCalled();
    const [sql, params] = mockDataSource.query.mock.calls.at(-1)!;
    expect(sql).toMatch(/om\.order_id = \?/);
    expect(sql).toMatch(/c\.order_id IS NULL OR c\.order_id <> \?/);
    expect(params).toEqual([156, 156]);
  });

  it('11-03 料合进了别的订单的合同 → 不能从报价重导（整表重插会让那张合同的行悬空）', async () => {
    mockOrderRepo.findOne.mockResolvedValueOnce({ ...IMP_ORDER });
    mockQuoteRepo.findOne.mockResolvedValueOnce({ ...IMP_QUOTE });
    mockQuoteItemRepo.find.mockResolvedValueOnce([]);
    mockDataSource.query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ contract_no: 'HT-20261102-008' }, { contract_no: 'HT-20261102-003' }]);
    mockDataSource.transaction.mockClear();
    await expect(service.importFromQuote(32, 7))
      .rejects.toThrow(/合进别的订单的合同（HT-20261102-008、HT-20261102-003）.*直接修改材料行/);
    expect(mockDataSource.transaction).not.toHaveBeenCalled(); // 一行都没动
  });

  it('B056 草稿订单名下还有未删除合同 → 不能删', async () => {
    mockOrderRepo.findOne.mockResolvedValue(makeOrder({ status: OrderStatus.DRAFT, quote_id: 7 }));
    mockDataSource.query.mockResolvedValueOnce([{ contract_no: 'HT-20260905-001' }, { contract_no: 'HT-20260905-002' }]);
    deletionTx();
    await expect(service.remove(1, admin)).rejects.toThrow(/HT-20260905-001、HT-20260905-002.*先删除相关合同/);
    expect(mockOrderRepo.save).not.toHaveBeenCalled();
    expect(mockQuoteRepo.update).not.toHaveBeenCalled();
  });

  it('B128 编辑 / 改矩阵 / 导入报价 清审批状态时一并清 approved_by / approved_at', async () => {
    const stamp = { approval_status: ApprovalStatus.APPROVED, approved_by: 9, approved_at: new Date('2026-09-01') };
    // update
    const o1 = makeOrder({ status: OrderStatus.DRAFT, ...stamp });
    mockOrderRepo.findOne.mockResolvedValue(o1);
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(txManager()));
    await service.update(1, { unit_price: 99 } as any);
    expect(o1).toMatchObject({ approval_status: ApprovalStatus.NONE, approved_by: null, approved_at: null });
    // updateMatrix（数量变了）
    const o2 = makeOrder({ status: OrderStatus.DRAFT, qty_total: 500, ...stamp });
    mockOrderRepo.findOne.mockResolvedValue(o2);
    mockMatrixRepo.findOne.mockResolvedValue(null);
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(txManager()));
    await service.updateMatrix(1, { pos: [], rows: [{ style_no: 'A', qtys: [600] }] });
    expect(o2).toMatchObject({ approval_status: ApprovalStatus.NONE, approved_by: null, approved_at: null });
    // importFromQuote
    const o3 = { ...IMP_ORDER, ...stamp };
    mockOrderRepo.findOne.mockResolvedValueOnce(o3);
    mockQuoteRepo.findOne.mockResolvedValueOnce({ ...IMP_QUOTE });
    mockQuoteItemRepo.find.mockResolvedValueOnce([]);
    mockDataSource.query.mockResolvedValueOnce([]);
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(impManager()));
    await service.importFromQuote(32, 7);
    expect(o3).toMatchObject({ approval_status: ApprovalStatus.NONE, approved_by: null, approved_at: null });
  });

  it('B129 复制订单：制单日期是今天、外部单号不带；报价 id 保留（1:N 关系，未拍板不动）', async () => {
    mockOrderRepo.findOne.mockResolvedValue(makeOrder({
      quote_id: 7, make_date: '2026-01-05', external_no: 'OLD-SYS-001', customer_po: 'PO1', status: OrderStatus.DONE,
    }));
    const manager = txManager();
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
    await service.copy(1, 2);
    const created = manager.create.mock.calls.find((c) => c[0] === OrderMain)![1];
    expect(created.make_date).toBe(todayLocal());
    expect(created.external_no).toBeNull();
    expect(created).toMatchObject({ quote_id: 7, customer_po: null, style_no:null, settled_at:null, status: OrderStatus.DRAFT, created_by: 2 });
  });

  it('B130 撤回下单把报价从「已成单」放回「已报价」；还有别的非草稿订单挂着时不动', async () => {
    const order = makeOrder({ status: OrderStatus.CONFIRMED, quote_id: 7 });
    mockOrderRepo.findOne.mockResolvedValue(order);
    mockOrderRepo.count.mockResolvedValueOnce(0);
    await service.revertToDraft(1);
    expect(order.status).toBe(OrderStatus.DRAFT);
    const where = mockOrderRepo.count.mock.calls.at(-1)[0].where;
    expect(where).toMatchObject({ quote_id: 7, deleted: 0 });
    expect(where.id).toBeDefined();      // 排除自己
    expect(where.status).toBeDefined();  // 只算非草稿
    expect(mockQuoteRepo.update).toHaveBeenCalledWith({ id: 7, status: QuoteStatus.ORDERED }, { status: QuoteStatus.QUOTED });

    mockQuoteRepo.update.mockClear();
    mockOrderRepo.findOne.mockResolvedValue(makeOrder({ status: OrderStatus.CONFIRMED, quote_id: 7 }));
    mockOrderRepo.count.mockResolvedValueOnce(1);
    await service.revertToDraft(1);
    expect(mockQuoteRepo.update).not.toHaveBeenCalled();
  });

  it('B132 改矩阵时 final_purchase=0 视为未微调，跟随系统量重算（与合同侧拆行同口径）', async () => {
    const order = makeOrder({ status: OrderStatus.DRAFT, qty_total: 500, unit_price: 10 });
    mockOrderRepo.findOne.mockResolvedValue(order);
    mockMatrixRepo.findOne.mockResolvedValue(null);
    const zero = { id: 5, order_id: 1, item_name: '面料A', unit: 'M', net_usage: 1.5, loss_rate: 10,
      loss_usage: 1.65, qty: 500, total_purchase: 825, final_purchase: 0, round_up: null, unit_price: 20, budget: 0 };
    const manual = { id: 6, order_id: 1, item_name: '辅料B', unit: 'M', net_usage: 1, loss_rate: 0,
      loss_usage: 1, qty: 500, total_purchase: 500, final_purchase: 480, round_up: null, unit_price: 2, budget: 960 };
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(txManager({ find: jest.fn().mockResolvedValue([zero, manual]) })));
    await service.updateMatrix(1, { pos: [], rows: [{ style_no: 'A', qtys: [600] }] });
    expect(zero.final_purchase).toBeCloseTo(990, 2);   // 0 → 跟随 600×1.5×1.1
    expect(zero.budget).toBeCloseTo(19800, 2);
    expect(manual.final_purchase).toBe(480);           // 真人工微调过的仍保留
  });

  it('矩阵改量区分自动、手填与已订，已订的数量和预算保持原值', async () => {
    mockOrderRepo.findOne.mockResolvedValue(makeOrder({ qty_total: 50 }));
    const auto = { id: 1, qty: 50, unit: '米', net_usage: 0.2345, loss_rate: 0, total_purchase: 11.725, final_purchase: 12, final_purchase_manual: 0, unit_price: 2, budget: 24 };
    const manual = { ...auto, id: 2, final_purchase_manual: 1 };
    const locked = { ...auto, id: 3 };
    const m = txManager({
      find: jest.fn().mockResolvedValue([auto, manual, locked]),
      query: jest.fn().mockResolvedValue([{ omid: '3', contract_no: 'HT-1' }]),
    });
    mockDataSource.transaction.mockImplementationOnce((cb) => cb(m));
    await service.updateMatrix(1, { pos: [], rows: [{ qtys: [100] }] });
    expect(auto).toMatchObject({ qty: 100, total_purchase: 23.45, final_purchase: 24, budget: 48 });
    expect(manual).toMatchObject({ qty: 100, total_purchase: 23.45, final_purchase: 12, budget: 24 });
    expect(locked).toMatchObject({ qty: 50, total_purchase: 11.725, final_purchase: 12, budget: 24 });
    expect(savedMaterials(m)).toEqual([auto, manual]);
  });

  // ── 次项（别组主项在本文件的同类位置） ──

  it('B039(次项) 状态卡在「已生成合同」但名下合同已全删 → 允许撤回为草稿', async () => {
    const order = makeOrder({ status: OrderStatus.CONTRACTED });
    mockOrderRepo.findOne.mockResolvedValue(order);
    mockDataSource.query.mockResolvedValueOnce([]); // 无活合同
    await service.revertToDraft(1);
    expect(order.status).toBe(OrderStatus.DRAFT);
    expect(mockOrderRepo.save).toHaveBeenCalledWith(order);
    // 生产中 / 已完成仍不可撤回
    mockOrderRepo.save.mockClear();
    mockOrderRepo.findOne.mockResolvedValue(makeOrder({ status: OrderStatus.PRODUCING }));
    await expect(service.revertToDraft(1)).rejects.toThrow('不可撤回');
    expect(mockOrderRepo.save).not.toHaveBeenCalled();
  });

  it('B061(次项) 制单日期取本地日历日，不是 UTC 日期（凌晨建单「单号是今天、日期是昨天」）', async () => {
    // 本地 00:30 —— 在 +08:00 的进程里 UTC 还是前一天
    jest.useFakeTimers({ now: new Date(2026, 8, 20, 0, 30, 0), doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'queueMicrotask'] });
    try {
      const manager = txManager();
      mockDataSource.transaction.mockImplementationOnce((cb) => cb(manager));
      await service.create({ customer_id: 3, qty_total: 10 } as any, 1);
      expect(manager.save.mock.calls[0][1].make_date).toBe('2026-09-20');
    } finally {
      jest.useRealTimers();
    }
  });

  it('B122(次项) 详情回查源报价带 deleted:0，已删报价不再被带出', async () => {
    mockOrderRepo.findOne.mockResolvedValue(makeOrder({ quote_id: 55 }));
    mockQuoteRepo.findOne.mockResolvedValue(null);
    await service.findOne(1);
    expect(mockQuoteRepo.findOne).toHaveBeenCalledWith({ where: { id: 55, deleted: 0 } });
  });
});

describe('订单材料行 ID 落库前统一成字符串（2026-09-21 生产 500 回归）', () => {
  it('行 ID 不论是数字还是字符串，交给 TypeORM 的都是库里读出来的字符串形态', () => {
    const svc: any = Object.create(OrderService.prototype);
    svc.materialRepo = { create: (v: any) => v };
    const rows = svc.buildMaterials(120, 100, [
      { id: 1669, item_name: '面料A', net_usage: 1, unit: '米' },
      { id: '1670', item_name: '面料B', net_usage: 1, unit: '米' },
      { item_name: '新加的料', net_usage: 1, unit: '米' },
    ], []);
    // 给 TypeORM 数字 1669，它按严格相等认不出库里的 "1669"，当新行 INSERT → Duplicate entry for key PRIMARY
    expect(rows[0].id).toBe('1669');
    expect(rows[1].id).toBe('1670');
    expect('id' in rows[2]).toBe(false); // 新行不带 id，由库自增
  });
});

// ===== 10-23 #172 daisy（老板拍板 A）：已生成合同/生产中的订单，改还没下合同的材料行 =====
describe('OrderService.updateOpenMaterials（#172）', () => {
  let svc: OrderService;
  const mockDs: any = { transaction: jest.fn(), query: jest.fn() };
  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OrderService,
        { provide: getRepositoryToken(OrderMain), useValue: { findOne: jest.fn() } },
        { provide: getRepositoryToken(OrderSizeMatrix), useValue: { findOne: jest.fn() } },
        { provide: getRepositoryToken(OrderMaterial), useValue: mockMaterialRepo },
        { provide: getRepositoryToken(OrderShipment), useValue: { find: jest.fn() } },
        { provide: getRepositoryToken(Quotation), useValue: { findOne: jest.fn() } },
        { provide: getRepositoryToken(QuotationItem), useValue: { find: jest.fn() } },
        { provide: getRepositoryToken(SampleMaterial), useValue: { find: jest.fn() } },
        { provide: NumberingService, useValue: { next: jest.fn() } },
        { provide: REDIS_CLIENT, useValue: {} },
        { provide: SysConfigService, useValue: { getNumber: jest.fn() } },
        { provide: CustomerService, useValue: {} },
        { provide: DataSource, useValue: mockDs },
        { provide: ChangeLogService, useValue: mockChangeLog },
      ],
    }).compile();
    svc = module.get(OrderService);
  });

  // 库里：11 面料A（已进合同 HT-1）、12 里布B（没下合同）
  const rows = () => [
    { id: '11', order_id: 1, item_name: '面料A', supplier: '坤业', color: '黑', split_mode: 'NONE', unit: '米', net_usage: '1.2000', loss_rate: '3.00', qty: 600, total_purchase: '741.6000', final_purchase: '741.6000', unit_price: '12.0000', sort_order: 0 },
    { id: '12', order_id: 1, item_name: '里布B', supplier: '待定', color: '', split_mode: 'NONE', unit: '米', net_usage: '1.0000', loss_rate: '3.00', qty: 600, total_purchase: '618.0000', final_purchase: '618.0000', unit_price: null, sort_order: 1 },
  ];
  const tx = (order: any, over: Record<string, any> = {}) => {
    const m: any = {
      findOne: jest.fn().mockImplementation((entity: any) =>
        Promise.resolve(entity === OrderMain ? order : (entity === OrderSizeMatrix ? { matrix_data: { rows: [] } } : null))),
      find: jest.fn().mockResolvedValue(rows()),
      query: jest.fn().mockResolvedValue([{ omid: '11', contract_no: 'HT-1' }]),
      delete: jest.fn().mockResolvedValue({}),
      save: jest.fn().mockImplementation((_: any, v: any) => Promise.resolve(v)),
      update: jest.fn().mockResolvedValue({}),
      ...over,
    };
    mockDs.transaction.mockImplementationOnce((cb: any) => cb(m));
    return m;
  };
  const contracted = () => makeOrder({ status: OrderStatus.CONTRACTED, qty_total: 600 });

  it.each([
    [{ settled_at: new Date() }, /已结清/],
    [{ approval_status: ApprovalStatus.PENDING }, /审批/],
  ] as const)('已有合同但订单锁定时不能保存未订用料 %o', async (flags, reason) => {
    const m = tx({ ...contracted(), ...flags });
    await expect(svc.updateOpenMaterials(1, [{ id: 12, item_name: '修改里布' }] as any)).rejects.toThrow(reason);
    expect(m.findOne).toHaveBeenCalledWith(OrderMain, expect.objectContaining({ lock: { mode: 'pessimistic_write' } }));
    expect(m.save).not.toHaveBeenCalled();
    expect(m.delete).not.toHaveBeenCalled();
  });

  it('草稿走不了这里；已下单/已生成合同/生产中/已完成（未结清）均可改用料；订单不存在 404；锁订单行再判', async () => {
    tx(makeOrder({ status: OrderStatus.DRAFT }));
    await expect(svc.updateOpenMaterials(1, [{ id: 11, item_name: '面料A' }, { id: 12, item_name: '里布B' }] as any))
      .rejects.toThrow(/只有已下单、已生成合同、生产中或已完成/);
    // 推进到已下单但还没生成合同：材料仍需允许修改
    const confirmed = tx(makeOrder({ status: OrderStatus.CONFIRMED, qty_total: 600 }), { query: jest.fn().mockResolvedValue([]) });
    await svc.updateOpenMaterials(1, [{ id: 11, item_name: '面料A' }, { id: 12, item_name: '里布B' }] as any);
    expect(confirmed.save).toHaveBeenCalled();
    // 已完成（未结清）同样放开
    const done = tx(makeOrder({ status: OrderStatus.DONE, qty_total: 600 }));
    await svc.updateOpenMaterials(1, [{ id: 11, item_name: '面料A' }, { id: 12, item_name: '里布B' }] as any);
    expect(done.save).toHaveBeenCalled();
    tx(null);
    await expect(svc.updateOpenMaterials(1, [])).rejects.toThrow(NotFoundException);
    const m = tx(makeOrder({ status: OrderStatus.PRODUCING, qty_total: 600 }));
    await svc.updateOpenMaterials(1, [{ id: 11, item_name: '面料A' }, { id: 12, item_name: '里布B' }] as any);
    expect(m.findOne).toHaveBeenCalledWith(OrderMain, expect.objectContaining({ where: { id: 1, deleted: 0 }, lock: { mode: 'pessimistic_write' } }));
  });

  it('未改动已订行时走快路径直接保存未订行与新增行；改了已订行时不直接写库，先返回影响预览与 token', async () => {
    // 仅改未订行 12 + 新增辅料C，已订行 11 未变 → 快路径直接落库
    const m = tx(contracted());
    const res = await svc.updateOpenMaterials(1, [
      { id: 11, item_name: '面料A', sort_order: 0 },
      { id: 12, item_name: '里布B', supplier: '吴江丝绸', color: '藏青', net_usage: 1.5, loss_rate: 3, unit: '米', sort_order: 1 },
      { item_name: '辅料C', supplier: '义乌辅料', net_usage: 2, unit: '个', sort_order: 2 },
    ] as any);
    expect(res).toEqual({ saved: 2 });
    const saved = m.save.mock.calls.find((c: any[]) => c[0] === OrderMaterial)[1];
    expect(saved.map((r: any) => r.item_name)).toEqual(['里布B', '辅料C']);
    expect(saved[0]).toMatchObject({ id: '12', supplier: '吴江丝绸', color: '藏青', net_usage: 1.5 });
    expect(+saved[0].total_purchase).toBeCloseTo(927, 4); // 600 × 1.5 × 1.03
    expect(saved[1].id).toBeUndefined();
    expect(saved.some((r: any) => String(r.id) === '11')).toBe(false);
    expect(m.update).not.toHaveBeenCalled(); // 排序没变，11 号行完全不碰
    // 只删没回传的行：11、12 都在 keep 里
    const del = m.delete.mock.calls[0][1];
    expect(del.order_id).toBe(1);
    expect(JSON.stringify(del.id)).toContain('11');
    expect(JSON.stringify(del.id)).toContain('12');
    // 订单抬头不动
    expect(m.save.mock.calls.some((c: any[]) => c[0] === OrderMain)).toBe(false);
  });

  it('方案 B：修改已订行单耗与单价 → 预览并勾选同步未签合同（含撤回已推送合同）、受保护合同拒同步、写审计日志与结算待重算', async () => {
    const draftContract = { id: 31, contract_no: 'HT-DRAFT', portal_status: 'DRAFT', type: 'MATERIAL', parent_id: null, currency: 'CNY', total_amount: '8899.2000', updated_at: '2026-12-20', approval_status: 'NONE', protected: '0' };
    const pushedContract = { id: 32, contract_no: 'HT-PUSHED', portal_status: 'PUSHED', type: 'MATERIAL', parent_id: null, currency: 'CNY', total_amount: '8899.2000', updated_at: '2026-12-20', approval_status: 'NONE', protected: '0' };
    const stampedContract = { id: 33, contract_no: 'HT-STAMPED', portal_status: 'STAMPED', type: 'MATERIAL', parent_id: null, currency: 'CNY', total_amount: '8899.2000', updated_at: '2026-12-20', approval_status: 'NONE', protected: '1' };
    const makeTx = (contractList: any[], lineList: any[]) => tx(contracted(), {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('SELECT DISTINCT cm.order_material_id')) return contractList.map((c) => ({ omid: '11', contract_no: c.contract_no }));
        if (sql.includes('FROM contract c')) return contractList;
        if (sql.includes('FROM contract_material WHERE contract_id IN')) return lineList;
        return [];
      }),
    });
    const lineFor = (cid: number, lid: number, price = 12) => ({
      id: lid, contract_id: cid, order_material_id: '11', item_name: '面料A', color: '黑', size: '', unit: '米', qty: '741.6000', unit_price: String(price), amount: String(741.6 * price),
    });

    // 1. 预览：草稿可同步，已盖章受保护不可同步；只改单耗(1.2→1.5)不改单价时，保留原合同谈判价 11.5
    const mPreview = makeTx([draftContract, stampedContract], [lineFor(31, 101, 11.5), lineFor(33, 103, 12)]);
    const preview = await svc.updateOpenMaterials(1, [
      { id: 11, item_name: '面料A', net_usage: 1.5, loss_rate: 3, unit: '米', sort_order: 0 },
      { id: 12, item_name: '里布B', sort_order: 1 },
    ] as any);
    expect(preview.needs_confirm).toBe(true);
    expect(preview.token).toHaveLength(64);
    expect(preview.changed_materials).toHaveLength(1);
    expect(preview.changed_materials[0].changes.some((c: any) => c.field === 'net_usage')).toBe(true);
    expect(mPreview.save).not.toHaveBeenCalled();
    // 注意：合同 31 和 33 共用 order_material_id=11（sharedSources）→ 两者都保护；单合同测试见下
    expect(preview.effects).toHaveLength(2);

    // 2. 单份已推送合同同步数量 + 单价（单耗 1.2→1.5 → 927 米，单价 12→14）
    const mPreview2 = makeTx([pushedContract], [lineFor(32, 102, 12)]);
    const matsWithPrice = [
      { id: 11, item_name: '面料A', net_usage: 1.5, loss_rate: 3, unit_price: 14, unit: '米', sort_order: 0 },
      { id: 12, item_name: '里布B', sort_order: 1 },
    ] as any;
    const p2 = await svc.updateOpenMaterials(1, matsWithPrice);
    expect(p2.needs_confirm).toBe(true);
    expect(p2.effects).toHaveLength(1);
    expect(p2.effects[0]).toMatchObject({ id: 32, safe: true, total: 12978 }); // 927 × 14
    expect(p2.effects[0].changes[0]).toMatchObject({ before: 741.6, after: 927, priceBefore: 12, priceAfter: 14 });
    expect(mPreview2.save).not.toHaveBeenCalled();

    // 3. 错误 token → 409 冲突
    makeTx([pushedContract], [lineFor(32, 102, 12)]);
    await expect(svc.updateOpenMaterials(1, matsWithPrice, false, { token: '0'.repeat(64), sync: [32] }))
      .rejects.toThrow(/已有变化/);

    // 4. 正确 token 确认同步：原行保留 ID 保存、合同明细更新 qty+unit_price+amount、PUSHED 撤回为 DRAFT 标 revised=1、记日志并标结算待重算
    const mApply = makeTx([pushedContract], [lineFor(32, 102, 12)]);
    const applied = await svc.updateOpenMaterials(1, matsWithPrice, false, {
      token: p2.token,
      sync: [32],
      user: { id: 7, username: 'daisy' },
    });
    expect(applied).toMatchObject({ saved: 2, synced_contracts: 1, synced_contract_nos: ['HT-PUSHED'] });
    const savedRows = mApply.save.mock.calls.find((c: any[]) => c[0] === OrderMaterial)[1];
    expect(savedRows.find((r: any) => String(r.id) === '11')).toMatchObject({ id: '11', net_usage: 1.5, unit_price: 14, final_purchase: 927 });
    expect(mApply.query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE contract_material SET qty=?,unit_price=?,amount=?'),
      [927, 14, 12978, 102, 32],
    );
    expect(mApply.query).toHaveBeenCalledWith(
      expect.stringContaining("portal_status='DRAFT'"),
      [12978, true, 32],
    );
    expect(mApply.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO contract_portal_log'),
      expect.arrayContaining([32, 'RECALL', 'daisy']),
    );
    expect(mApply.query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE settlement SET needs_recalc=1'),
      [1, null],
    );
    expect(mApply.query).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO change_log(biz_type,biz_id,field,old_value,new_value,operator_id) VALUES ('ORDER',?,'已订材料变更'"),
      expect.arrayContaining([1, 7]),
    );

    // 5. 受保护合同强行传进 sync → 400 拒绝
    const mProtPreview = makeTx([stampedContract], [lineFor(33, 103, 12)]);
    const p3 = await svc.updateOpenMaterials(1, matsWithPrice);
    expect(p3.effects[0].safe).toBe(false);
    expect(mProtPreview.save).not.toHaveBeenCalled();
    makeTx([stampedContract], [lineFor(33, 103, 12)]);
    await expect(svc.updateOpenMaterials(1, matsWithPrice, false, { token: p3.token, sync: [33] }))
      .rejects.toThrow(/不允许同步/);
  });

  it('11-04 没下合同的行改了单耗：页面原样回传的旧最终采购量（=旧系统量）跟着重算，不再停在 618', async () => {
    const m = tx(contracted());
    await svc.updateOpenMaterials(1, [
      { id: 11, item_name: '面料A', sort_order: 0 },
      { id: 12, item_name: '里布B', net_usage: 1.5, loss_rate: 3, unit: '米', final_purchase: 618, sort_order: 1 },
    ] as any);
    const saved = m.save.mock.calls.find((c: any[]) => c[0] === OrderMaterial)[1];
    expect(+saved[0].final_purchase).toBeCloseTo(927, 4); // 600 × 1.5 × 1.03
  });

  it('保存用料只将未订行的系统小数进一，保留另一行人工小数', async () => {
    const m = tx(contracted());
    await svc.updateOpenMaterials(1, [
      { id: 11, item_name: '面料A', final_purchase_manual: 0, sort_order: 0 },
      { id: 12, item_name: '里布B', net_usage: 1.2, loss_rate: 3, unit: '米', final_purchase_manual: 0, sort_order: 1 },
      { item_name: '里布C', net_usage: 1.2, loss_rate: 3, unit: '米', final_purchase_manual: 1, final_purchase: 741.5 },
    ]);
    const saved = m.save.mock.calls.find((c: any[]) => c[0] === OrderMaterial)[1];
    expect(saved).toMatchObject([
      { item_name: '里布B', total_purchase: 741.6, final_purchase: 742, final_purchase_manual: 0 },
      { item_name: '里布C', total_purchase: 741.6, final_purchase: 741.5, final_purchase_manual: 1 },
    ]);
    expect(m.update).not.toHaveBeenCalled();
  });

  it('删掉已下合同的行 → 400 点名品名与合同号，什么都不改；删没下合同的行 → 照删', async () => {
    const m = tx(contracted());
    await expect(svc.updateOpenMaterials(1, [{ id: 12, item_name: '里布B' }] as any)).rejects.toThrow(/面料A.*HT-1/);
    expect(m.delete).not.toHaveBeenCalled();
    expect(m.save).not.toHaveBeenCalled();
    const m2 = tx(contracted());
    await svc.updateOpenMaterials(1, [{ id: 11, item_name: '面料A', sort_order: 0 }] as any);
    expect(JSON.stringify(m2.delete.mock.calls[0][1].id)).not.toContain('12');
    expect(JSON.stringify(m2.delete.mock.calls[0][1].id)).toContain('11');
  });

  it('已下合同的行只认排序：挪了位置才更新 sort_order', async () => {
    const m = tx(contracted());
    await svc.updateOpenMaterials(1, [
      { id: 12, item_name: '里布B', sort_order: 0 },
      { id: 11, item_name: '面料A', sort_order: 1 },
    ] as any);
    expect(m.update).toHaveBeenCalledWith(OrderMaterial, { id: '11' }, { sort_order: 1 });
    expect(m.update).toHaveBeenCalledTimes(1);
  });

  it('整表校验带上已下合同的行：新增一行与它同名且都标了拆分 → 400（#120 防线）', async () => {
    const lockedSplit = rows();
    lockedSplit[0].split_mode = 'BY_COLOR';
    const m = tx(contracted(), { find: jest.fn().mockResolvedValue(lockedSplit) });
    await expect(svc.updateOpenMaterials(1, [
      { id: 11, item_name: '面料A' }, { id: 12, item_name: '里布B' },
      { item_name: '面料A', color: '红', split_mode: 'BY_COLOR', net_usage: 1 },
    ] as any)).rejects.toThrow(/面料A/);
    expect(m.save).not.toHaveBeenCalled();
  });

  it('已订行改非法按色单行颜色 → 校验拦截 400 不落库', async () => {
    const lockedPerColor = rows();
    Object.assign(lockedPerColor[0], { split_mode: 'PER_COLOR', color: '黑' });
    const m = tx(contracted(), {
      find: jest.fn().mockResolvedValue(lockedPerColor),
      findOne: jest.fn().mockImplementation((entity: any) => Promise.resolve(entity === OrderMain ? contracted()
        : (entity === OrderSizeMatrix ? { matrix_data: { rows: [{ style_no: 'X', color: '黑', size: 'S', qtys: [600] }] } } : null))),
    });
    await expect(svc.updateOpenMaterials(1, [
      { id: 11, item_name: '面料A', split_mode: 'PER_COLOR', color: '紫' },
      { id: 12, item_name: '里布B', supplier: '吴江丝绸' },
    ] as any)).rejects.toThrow(/颜色/);
    expect(m.save).not.toHaveBeenCalled();
  });

  it('别单的行 ID 当新增处理，不能借这里改绑别人的料', async () => {
    const m = tx(contracted());
    await svc.updateOpenMaterials(1, [{ id: 11, item_name: '面料A' }, { id: 12, item_name: '里布B' }, { id: 999, item_name: '外单料' }] as any);
    const saved = m.save.mock.calls.find((c: any[]) => c[0] === OrderMaterial)[1];
    expect(saved.find((r: any) => r.item_name === '外单料').id).toBeUndefined();
  });
});

// ===== 10-28 #176 Nina（老板拍板 A）：已生成合同/生产中的订单单独改客户 PO =====
describe('OrderService.updateCustomerPo（#176）', () => {
  let svc: OrderService;
  const repo = { findOne: jest.fn(), update: jest.fn().mockResolvedValue({ affected: 1 }) };
  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OrderService,
        { provide: getRepositoryToken(OrderMain), useValue: repo },
        { provide: getRepositoryToken(OrderSizeMatrix), useValue: { findOne: jest.fn() } },
        { provide: getRepositoryToken(OrderMaterial), useValue: mockMaterialRepo },
        { provide: getRepositoryToken(OrderShipment), useValue: { find: jest.fn() } },
        { provide: getRepositoryToken(Quotation), useValue: { findOne: jest.fn() } },
        { provide: getRepositoryToken(QuotationItem), useValue: { find: jest.fn() } },
        { provide: getRepositoryToken(SampleMaterial), useValue: { find: jest.fn() } },
        { provide: NumberingService, useValue: { next: jest.fn() } },
        { provide: REDIS_CLIENT, useValue: {} },
        { provide: SysConfigService, useValue: { getNumber: jest.fn() } },
        { provide: CustomerService, useValue: {} },
        { provide: DataSource, useValue: { transaction: (fn: any) => fn({
          findOne: (entity: any, opts: any) => entity === OrderMain ? repo.findOne(opts) : null,
          update: (_: any, where: any, patch: any) => repo.update(where,patch),
          save: jest.fn(),
        }), query: jest.fn() } },
        { provide: ChangeLogService, useValue: mockChangeLog },
      ],
    }).compile();
    svc = module.get(OrderService);
  });
  const order = (o: any = {}) => makeOrder({ id: '148', status: OrderStatus.CONTRACTED, customer_po: 'Q-20260915-013', approval_status: ApprovalStatus.APPROVED, ...o });

  it('已生成合同/生产中：只改客户PO 这一列（去首尾空格），并留痕旧值→新值与操作人', async () => {
    for (const st of [OrderStatus.CONTRACTED, OrderStatus.PRODUCING]) {
      repo.findOne.mockResolvedValueOnce(order({ status: st }));
      const res = await svc.updateCustomerPo(148, '  4200549853, 4200549989 ', 15);
      expect(res).toEqual({ customer_po: '4200549853, 4200549989' });
    }
    expect(repo.update).toHaveBeenCalledWith({ id: '148' }, { customer_po: '4200549853, 4200549989' });
    // 只有这一列：不清审批、不刷 content_updated_at（合同侧会误报「源订单已变更」）
    for (const c of repo.update.mock.calls) expect(Object.keys(c[1])).toEqual(['customer_po']);
    expect(mockChangeLog.record).toHaveBeenCalledWith('ORDER', 148,
      [{ field: 'customer_po', old: 'Q-20260915-013', new: '4200549853, 4200549989' }], 15);
  });

  it('草稿/已下单/已结清走不了这里；已完成未结清可改；订单不存在 404；空值 400；都不写库不留痕', async () => {
    for (const st of [OrderStatus.DRAFT, OrderStatus.CONFIRMED]) {
      repo.findOne.mockResolvedValueOnce(order({ status: st }));
      await expect(svc.updateCustomerPo(148, 'PO-1', 15)).rejects.toThrow(/只有未结清的已生成合同/);
    }
    repo.findOne.mockResolvedValueOnce(order({ status: OrderStatus.DONE, settled_at: new Date() }));
    await expect(svc.updateCustomerPo(148, 'PO-1', 15)).rejects.toThrow(/只有未结清的已生成合同/);
    repo.findOne.mockResolvedValueOnce(null);
    await expect(svc.updateCustomerPo(148, 'PO-1', 15)).rejects.toThrow(NotFoundException);
    repo.findOne.mockResolvedValueOnce(order());
    await expect(svc.updateCustomerPo(148, '   ', 15)).rejects.toThrow(BadRequestException);
    expect(repo.update).not.toHaveBeenCalled();
    expect(mockChangeLog.record).not.toHaveBeenCalled();
    // 已完成但未结清放开
    repo.findOne.mockResolvedValueOnce(order({ status: OrderStatus.DONE }));
    await expect(svc.updateCustomerPo(148, 'PO-DONE', 15)).resolves.toEqual({ customer_po: 'PO-DONE' });
  });

  it('跟原来一样就不写库也不留痕', async () => {
    repo.findOne.mockResolvedValueOnce(order({ customer_po: 'PO-9' }));
    expect(await svc.updateCustomerPo(148, ' PO-9 ', 15)).toEqual({ customer_po: 'PO-9' });
    expect(repo.update).not.toHaveBeenCalled();
    expect(mockChangeLog.record).not.toHaveBeenCalled();
  });
});

// ===== 11-04 #177 Nina（老板拍板）：已生成合同/生产中的订单调整 PO 分配（每个款·色·码合计不变）=====
describe('OrderService.updatePoAllocation（#177）', () => {
  let svc: OrderService;
  const ds: any = { transaction: jest.fn(), query: jest.fn() };
  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OrderService,
        { provide: getRepositoryToken(OrderMain), useValue: { findOne: jest.fn() } },
        { provide: getRepositoryToken(OrderSizeMatrix), useValue: { findOne: jest.fn() } },
        { provide: getRepositoryToken(OrderMaterial), useValue: mockMaterialRepo },
        { provide: getRepositoryToken(OrderShipment), useValue: { find: jest.fn() } },
        { provide: getRepositoryToken(Quotation), useValue: { findOne: jest.fn() } },
        { provide: getRepositoryToken(QuotationItem), useValue: { find: jest.fn() } },
        { provide: getRepositoryToken(SampleMaterial), useValue: { find: jest.fn() } },
        { provide: NumberingService, useValue: { next: jest.fn() } },
        { provide: REDIS_CLIENT, useValue: {} },
        { provide: SysConfigService, useValue: { getNumber: jest.fn() } },
        { provide: CustomerService, useValue: {} },
        { provide: DataSource, useValue: ds },
        { provide: ChangeLogService, useValue: mockChangeLog },
      ],
    }).compile();
    svc = module.get(OrderService);
  });
  // 订单 148 现状：一个 PO 列，C044 洗标 2299928，S/M 各 300
  const OLD = {
    pos: [{ po_no: '4200549853', destination: '意大利', consignee: '' }],
    rows: [
      { style_no: 'LM003T', color: 'C044', article: '2299928', size: 'S', qtys: [300] },
      { style_no: 'LM003T', color: 'C044', article: '2299928', size: 'M', qtys: [300] },
    ],
  };
  const tx = (status: string) => {
    const mx: any = { order_id: 148, matrix_data: JSON.parse(JSON.stringify(OLD)) };
    const m: any = {
      findOne: jest.fn().mockImplementation((e: any) => Promise.resolve(
        e === OrderMain ? makeOrder({ id: 148, status }) : (e === OrderSizeMatrix ? mx : null))),
      save: jest.fn().mockImplementation((_: any, v: any) => Promise.resolve(v)),
      create: jest.fn().mockImplementation((_: any, v: any) => v),
    };
    ds.transaction.mockImplementationOnce((cb: any) => cb(m));
    return m;
  };

  it('草稿/已下单不走这里；已完成未结清放开；锁订单行', async () => {
    for (const st of [OrderStatus.DRAFT, OrderStatus.CONFIRMED]) {
      const m = tx(st);
      await expect(svc.updatePoAllocation(148, OLD)).rejects.toThrow(/只有已生成合同、生产中或已完成/);
      expect(m.save).not.toHaveBeenCalled();
    }
    const md = tx(OrderStatus.DONE);
    await svc.updatePoAllocation(148, OLD);
    expect(md.save).toHaveBeenCalled();
    const m = tx(OrderStatus.CONTRACTED);
    await svc.updatePoAllocation(148, OLD);
    expect(m.findOne).toHaveBeenCalledWith(OrderMain, expect.objectContaining({ lock: { mode: 'pessimistic_write' } }));
  });

  it('拆成两个 PO（同号可占两列）、复制行改洗标号、在 PO 间挪数量：合计不变就存；只存矩阵并留痕', async () => {
    const m = tx(OrderStatus.CONTRACTED);
    const res = await svc.updatePoAllocation(148, {
      pos: [{ po_no: '4200549853', destination: '意大利' }, { po_no: '4200549853', destination: '亚洲JV' }],
      rows: [
        { style_no: 'LM003T', color: 'C044', article: '2299928', size: 'S', qtys: [200, 0] },
        { style_no: 'LM003T', color: 'C044', article: '2299999', size: 'S', qtys: [0, 100] },
        { style_no: 'LM003T', color: 'C044', article: '2299928', size: 'M', qtys: ['150', 150] },
      ],
    }, 15);
    expect(res.matrix_data.pos.map((p: any) => p.destination)).toEqual(['意大利', '亚洲JV']);
    expect(res.matrix_data.rows[2].qtys).toEqual([150, 150]);
    expect(m.save.mock.calls.map((c: any[]) => c[0])).toEqual([OrderSizeMatrix]); // 不碰订单抬头、材料
    expect(mockChangeLog.record).toHaveBeenCalledWith('ORDER', 148, [expect.objectContaining({
      field: 'po_allocation', old: '4200549853·意大利 600件', new: '4200549853·意大利 350件；4200549853·亚洲JV 250件',
    })], 15);
  });

  it('改了某个款·色·码的合计 → 400 点名，一行都不存', async () => {
    const m = tx(OrderStatus.PRODUCING);
    await expect(svc.updatePoAllocation(148, {
      pos: [{ po_no: 'A' }, { po_no: 'B' }],
      rows: [
        { style_no: 'LM003T', color: 'C044', size: 'S', qtys: [300, 10] },
        { style_no: 'LM003T', color: 'C044', size: 'M', qtys: [300, 0] },
      ],
    })).rejects.toThrow(/LM003T \/ C044 \/ S 原 300 件，现在 310 件/);
    expect(m.save).not.toHaveBeenCalled();
  });

  it('PO 号空着、数量是负数或小数、数量个数和 PO 列对不上 → 400', async () => {
    const bad = [
      { pos: [{ po_no: ' ' }], rows: OLD.rows },
      { pos: OLD.pos, rows: [{ ...OLD.rows[0], qtys: [-1] }, OLD.rows[1]] },
      { pos: [{ po_no: 'A' }, { po_no: 'B' }], rows: [{ ...OLD.rows[0], qtys: [150.5, 149.5] }, { ...OLD.rows[1], qtys: [300, 0] }] }, // 合计不变的小数
      { pos: [{ po_no: 'A' }, { po_no: 'B' }], rows: OLD.rows },
    ];
    for (const b of bad) {
      const m = tx(OrderStatus.CONTRACTED);
      await expect(svc.updatePoAllocation(148, b)).rejects.toThrow(BadRequestException);
      expect(m.save).not.toHaveBeenCalled();
    }
  });
});
