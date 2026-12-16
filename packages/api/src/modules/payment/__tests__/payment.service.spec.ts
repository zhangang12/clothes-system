import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException, NotFoundException, ForbiddenException } from '@nestjs/common';
import { DataSource, Between, In } from 'typeorm';
import { PaymentService } from '../payment.service';
import { Prepayment } from '../prepayment.entity';
import { PaymentRequest } from '../payment-request.entity';
import { PaymentRecord } from '../payment-record.entity';
import { Reconciliation, ReconciliationStatus } from '../../reconciliation/reconciliation.entity';
import { PaymentRequestLine, PrLineStatus } from '../payment-request-line.entity';
import { PrepaymentContract } from '../prepayment-contract.entity';
import { NumberingService, REDIS_CLIENT } from '../../../common/services/numbering.service';
import { withCompany } from '../../../common/company-scope';
import { PaymentApprovalStatus, ReconcileType, UserRole } from '@i9/types';

// TypeORM 支持 transaction(work) 和 transaction(isolation, work)。
const runTransactionWith = (manager: any) => (isolationOrWork: any, work?: any) => (work ?? isolationOrWork)(manager);

const makePR = (overrides = {}) => ({
  id: 1,
  pr_no: 'PR2024010100001',
  type: ReconcileType.CONTRACT,
  factory_id: 5,
  amount: 5000,
  prepay_offset: 0,
  actual_pay: 5000,
  approval_status: PaymentApprovalStatus.DRAFT,
  deleted: 0,
  ...overrides,
});

const makePrepayment = (overrides = {}) => ({
  id: 1,
  factory_id: 5,
  amount: 1000,
  used_amount: 0,
  balance: 1000,
  ...overrides,
});

const mockPrepayRepo = {
  create: jest.fn().mockImplementation((v) => v),
  save: jest.fn().mockImplementation((v) => Promise.resolve(v)),
  update: jest.fn().mockResolvedValue({ affected: 1 }),
  findOne: jest.fn(),
  find: jest.fn().mockResolvedValue([]),
  findAndCount: jest.fn().mockResolvedValue([[], 0]),
};
const mockPrRepo = {
  create: jest.fn().mockImplementation((v) => v),
  save: jest.fn().mockImplementation((v) => Promise.resolve(v)),
  findOne: jest.fn(),
  find: jest.fn().mockResolvedValue([]),
  findAndCount: jest.fn().mockResolvedValue([[], 0]),
};
const mockRecordRepo = {
  find: jest.fn().mockResolvedValue([]),
  create: jest.fn().mockImplementation((v) => v),
  save: jest.fn().mockImplementation((v) => Promise.resolve({ ...v, id: 1 })),
};
const mockReconcileRepo = {
  update: jest.fn().mockResolvedValue({ affected: 1 }),
  find: jest.fn().mockResolvedValue([]),
};
const mockRedis = { eval: jest.fn().mockResolvedValue(1), incr: jest.fn().mockResolvedValue(1) };
const mockManager = {
  insert: jest.fn().mockResolvedValue({ identifiers: [] }),
  existsBy: jest.fn().mockResolvedValue(false),
  findOne: jest.fn().mockResolvedValue(null),
  find: jest.fn().mockResolvedValue([]),
  create: jest.fn().mockImplementation((_e, v) => v),
  save: jest.fn().mockImplementation((v) => Promise.resolve(v)),
  // 2026-10 #157 明细行：提交/审批/驳回会批量改行状态、数待审批行
  update: jest.fn().mockResolvedValue({ affected: 1 }),
  count: jest.fn().mockResolvedValue(1),
  query: jest.fn().mockResolvedValue([]),
};
const mockLineRepo = {
  find: jest.fn().mockResolvedValue([]),
  update: jest.fn().mockResolvedValue({ affected: 1 }),
};
const mockDataSource = {
  query: jest.fn().mockResolvedValue([]),
  transaction: jest.fn().mockImplementation(runTransactionWith(mockManager)),
};

/** 付清联动先读对账单核状态与应付（11-04 分次付款）：默认已确认、应付 = 这张申请的金额，即一次付清 */
const recFor = (pr: any) => ({ id: pr?.reconcile_id, status: ReconciliationStatus.CONFIRMED, total_amount: pr?.amount, type: ReconcileType.CONTRACT });
const byEntity = (pr: any) => (e: any) => Promise.resolve(e === Reconciliation ? recFor(pr) : pr);

describe('PaymentService', () => {
  let service: PaymentService;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockManager.findOne.mockResolvedValue(null);
    mockManager.find.mockResolvedValue([]);
    mockManager.create.mockImplementation((_e, v) => v);
    mockManager.save.mockImplementation((v) => Promise.resolve(v));
    mockManager.update.mockResolvedValue({ affected: 1 });
    mockManager.count.mockResolvedValue(1);
    mockManager.query.mockImplementation(async (sql, args) => sql.includes('SELECT id FROM factory WHERE id = ? FOR UPDATE') ? [{ id: args[0] }] : []);
    mockLineRepo.find.mockResolvedValue([]);
    mockDataSource.transaction.mockImplementation(runTransactionWith(mockManager));
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PaymentService,
        { provide: getRepositoryToken(Prepayment), useValue: mockPrepayRepo },
        { provide: getRepositoryToken(PaymentRequest), useValue: mockPrRepo },
        { provide: getRepositoryToken(PaymentRecord), useValue: mockRecordRepo },
        { provide: getRepositoryToken(PaymentRequestLine), useValue: mockLineRepo },
        { provide: getRepositoryToken(Reconciliation), useValue: mockReconcileRepo },
        { provide: NumberingService, useValue: new NumberingService(mockRedis as any) },
        { provide: DataSource, useValue: mockDataSource },
        { provide: REDIS_CLIENT, useValue: mockRedis },
      ],
    }).compile();

    service = module.get<PaymentService>(PaymentService);
  });

  // UT-PAY-01: createPrepayment sets balance=amount and used_amount=0
  it('UT-PAY-01 createPrepayment initializes balance=amount, used_amount=0', async () => {
    const dto = { factory_id: 5, amount: 2000, pay_date: '2024-01-01' };
    // 2026-10 #135 起登记预付在事务内走（要连同涉及的合同一起落）
    mockManager.save.mockImplementation((_e: any, v: any) => Promise.resolve(v));
    await service.createPrepayment(dto as any, 1);
    expect(mockManager.create).toHaveBeenCalledWith(Prepayment, expect.objectContaining({
      amount: 2000, balance: 2000, used_amount: 0,
    }));
  });

  // UT-PAY-02: getAvailablePrepayBalance sums all positive balances for factory
  it('UT-PAY-02 getAvailablePrepayBalance sums balance across all prepayments', async () => {
    mockPrepayRepo.find.mockResolvedValue([
      makePrepayment({ balance: 500 }),
      makePrepayment({ balance: 300 }),
    ]);
    const balance = await service.getAvailablePrepayBalance(5);
    expect(balance).toBe(800);
  });

  // 2026-09-22 复查：余额是 DECIMAL 字符串，浮点直接相加 0.7+0.1=0.7999…，页面「一键冲抵」填 0.80 被自己的余额拦下
  it('多笔余额求和没有浮点尾差；一键冲抵全额（两位小数）能过闸门', async () => {
    mockPrepayRepo.find.mockResolvedValue([makePrepayment({ balance: '0.7000' }), makePrepayment({ balance: '0.1000' })]);
    expect(await service.getAvailablePrepayBalance(5)).toBe(0.8);
    mockPrepayRepo.find.mockResolvedValue([
      makePrepayment({ balance: '1234.5600' }), makePrepayment({ balance: '100.1000' }), makePrepayment({ balance: '0.0300' }),
    ]);
    expect(await service.getAvailablePrepayBalance(5)).toBe(1334.69);
    mockManager.find.mockResolvedValue([makePrepayment({ balance: '0.7000' }), makePrepayment({ balance: '0.1000' })]);
    await expect((service as any)._assertPrepayOffset(5, 100, 0.8, mockManager)).resolves.toBeUndefined();
    await expect((service as any)._assertPrepayOffset(5, 100, 0.81, mockManager)).rejects.toThrow('超过可用余额');
  });

  // UT-PAY-03: createPaymentRequest calculates actual_pay = amount - prepay_offset
  it('UT-PAY-03 createPaymentRequest computes actual_pay correctly', async () => {
    const dto = { type: ReconcileType.CONTRACT, factory_id: 5, amount: 3000, prepay_offset: 500 };
    mockPrepayRepo.find.mockResolvedValue([makePrepayment({ balance: 1000 })]);
    await service.createPaymentRequest(dto as any, 1);
    expect(mockManager.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      amount: 3000,
      prepay_offset: 500,
      actual_pay: 2500,
    }));
  });

  it('#189 直接选择合同后保存归属，跨工厂或同时指定对账单会被拒绝', async () => {
    const dto = { type: ReconcileType.CONTRACT, factory_id: 5, contract_id: 21, amount: 2000 };
    mockManager.query.mockImplementation(async (_sql, [id, factoryId]) =>
      id === 21 && factoryId === 5 ? [{ id }] : []);
    await service.createPaymentRequest(dto, 1);
    expect(mockManager.create).toHaveBeenCalledWith(PaymentRequest, expect.objectContaining({ contract_id: 21 }));
    await expect(service.createPaymentRequest({ ...dto, factory_id: 8 }, 1)).rejects.toThrow('不属于当前工厂');
    await expect(service.createPaymentRequest({ ...dto, reconcile_id: 9 }, 1)).rejects.toThrow('未选对账单');
    await expect(service.createPaymentRequest({ ...dto, type: ReconcileType.NO_CONTRACT }, 1)).rejects.toThrow('未选对账单');
  });

  // ── 款号从对账单带出（2026-08-08 King：拉结算单时要能按款号带入所有相关付款）──────
  // 此前 related_style_no 只有手填，合同类付款一律为空，结算那边按款号一条也捞不出来。
  describe('createPaymentRequest 带出款号', () => {
    const confirmedRec = (over: any = {}) => ({
      id: 9, status: 'CONFIRMED', factory_id: 5, total_amount: 10000,
      style_no: 'CHA271M500', contract_id: null, ...over,
    });

    it('从对账单带出 style_no 落到 related_style_no', async () => {
      mockManager.findOne.mockResolvedValue(confirmedRec());
      mockManager.find.mockResolvedValue([]);
      await service.createPaymentRequest(
        { type: ReconcileType.CONTRACT, factory_id: 5, amount: 100, reconcile_id: 9 } as any, 1,
      );
      expect(mockManager.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        related_style_no: 'CHA271M500',
      }));
    });

    it('手填的优先级高于对账单带出（人工指定不该被覆盖）', async () => {
      mockManager.findOne.mockResolvedValue(confirmedRec());
      mockManager.find.mockResolvedValue([]);
      await service.createPaymentRequest(
        { type: ReconcileType.CONTRACT, factory_id: 5, amount: 100, reconcile_id: 9, related_style_no: '手填款号' } as any, 1,
      );
      expect(mockManager.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        related_style_no: '手填款号',
      }));
    });

    it('对账单没有款号时给 null，不写空串', async () => {
      mockManager.findOne.mockResolvedValue(confirmedRec({ style_no: null }));
      mockManager.find.mockResolvedValue([]);
      await service.createPaymentRequest(
        { type: ReconcileType.CONTRACT, factory_id: 5, amount: 100, reconcile_id: 9 } as any, 1,
      );
      expect(mockManager.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        related_style_no: null,
      }));
    });

    it('多款合并的长款号能整段带过来——related_style_no 已加宽到 200，与来源同宽', async () => {
      // reconciliation.style_no 是 varchar(200)（工时对账多款合并会写「款A 等N款」，
      // 合同也可能跨多款）。目标列若仍是 60 会 Data too long；截断则按款号归集直接失配。
      const long = 'CHA271M500,CHA271M503,CHA271M502,CHA271M505,CHA271M507,CHA271M509,CHA271M511';
      expect(long.length).toBeGreaterThan(60);
      mockManager.findOne.mockResolvedValue(confirmedRec({ style_no: long }));
      mockManager.find.mockResolvedValue([]);
      await service.createPaymentRequest(
        { type: ReconcileType.CONTRACT, factory_id: 5, amount: 100, reconcile_id: 9 } as any, 1,
      );
      // 2026-10 起建单后还会建一条明细行，取建单头（PaymentRequest）那次
      const arg = mockManager.create.mock.calls.filter((c: any[]) => c[0] === PaymentRequest).at(-1)![1] as any;
      expect(arg.related_style_no).toBe(long);
      expect(arg.related_style_no.length).toBeLessThanOrEqual(200);
    });

    it('无对账单的付款（预付/无合同）不受影响，仍只认手填', async () => {
      mockPrepayRepo.find.mockResolvedValue([]);
      await service.createPaymentRequest(
        { type: ReconcileType.CONTRACT, factory_id: 5, amount: 100 } as any, 1,
      );
      expect(mockManager.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        related_style_no: null,
      }));
    });
  });

  // ── 改草稿（2026-08-10 King：非合同付款草稿建错了没法调）────────────────
  // 此前付款申请只有 建/提交/审批/付款/删除，**没有编辑端点**；删除又是管理员限定，
  // 业务自己建的草稿等于卡死。这组守住新加的编辑口和它的三道闸门。
  describe('updatePaymentRequest 改草稿', () => {
    const draft = (over: any = {}) => ({
      id: 9, approval_status: 'DRAFT', created_by: 5, factory_id: 3,
      amount: 1000, prepay_offset: 0, description: '旧', ...over,
    });
    const ADMIN = { id: 99, role: 'ADMIN' };
    const OWNER = { id: 5, role: 'BUSINESS' };
    /**
     * B009/B010/B011 后改草稿走事务：申请行与对账单行都在 manager 里锁着读，
     * 预付余额也从 manager 取（B084）。按实体分流：PaymentRequest→申请，Reconciliation→对账单，
     * find(Prepayment)→预付款，find(PaymentRequest)→同对账单下的其它申请
     */
    const armUpdate = (pr: any, opts: { prepays?: any[]; rec?: any; existing?: any[] } = {}) => {
      mockManager.findOne.mockImplementation((e: any) =>
        Promise.resolve(e === PaymentRequest ? pr : e === Reconciliation ? (opts.rec ?? null) : null));
      mockManager.find.mockImplementation((e: any) =>
        Promise.resolve(e === Prepayment ? (opts.prepays ?? []) : e === PaymentRequest ? (opts.existing ?? []) : []));
    };
    const savedPr = () => mockManager.save.mock.calls.filter((c: any[]) => c[0] === PaymentRequest).at(-1)![1];

    it('草稿可改，actual_pay 跟着重算', async () => {
      armUpdate(draft());
      await service.updatePaymentRequest(9, { amount: 800, prepay_offset: 0 } as any, ADMIN);
      expect(savedPr()).toEqual(expect.objectContaining({ amount: 800, actual_pay: 800 }));
    });

    it('非草稿一律拒绝——已提交的金额是审批依据，已付款的会让勾稽断掉', async () => {
      for (const st of ['PENDING', 'APPROVED', 'PAID', 'REJECTED']) {
        armUpdate(draft({ approval_status: st }));
        await expect(service.updatePaymentRequest(9, { amount: 1 } as any, ADMIN))
          .rejects.toThrow(BadRequestException);
      }
    });

    it('业务只能改自己建的草稿', async () => {
      armUpdate(draft({ created_by: 777 }));
      await expect(service.updatePaymentRequest(9, { amount: 1 } as any, OWNER))
        .rejects.toThrow(ForbiddenException);
    });

    it('本人改自己的草稿放行', async () => {
      armUpdate(draft({ created_by: 5 }));
      await expect(service.updatePaymentRequest(9, { amount: 500 } as any, OWNER)).resolves.toBeDefined();
    });

    it('财务/管理员不受创建人限制', async () => {
      armUpdate(draft({ created_by: 777 }));
      await expect(service.updatePaymentRequest(9, { amount: 500 } as any, ADMIN)).resolves.toBeDefined();
    });

    it('改单同样要过冲抵预付的余额闸门，不能绕过创建时的校验', async () => {
      armUpdate(draft(), { prepays: [makePrepayment({ balance: 100 })] });
      await expect(service.updatePaymentRequest(9, { prepay_offset: 500 } as any, ADMIN))
        .rejects.toThrow(BadRequestException);
    });

    it('清空「冲抵预付」（页面发 null）= 冲抵归零，不再沿用旧值；不传 = 不改', async () => {
      armUpdate(draft({ prepay_offset: '300.0000' }), { prepays: [makePrepayment({ balance: 1000 })] });
      await service.updatePaymentRequest(9, { prepay_offset: null } as any, ADMIN);
      expect(savedPr()).toEqual(expect.objectContaining({ prepay_offset: 0, actual_pay: 1000 }));
      armUpdate(draft({ prepay_offset: '300.0000' }), { prepays: [makePrepayment({ balance: 1000 })] });
      await service.updatePaymentRequest(9, { description: '改备注' } as any, ADMIN);
      expect(savedPr()).toEqual(expect.objectContaining({ prepay_offset: 300, actual_pay: 700 }));
    });

    it('金额必须大于 0', async () => {
      armUpdate(draft());
      await expect(service.updatePaymentRequest(9, { amount: 0 } as any, ADMIN))
        .rejects.toThrow(BadRequestException);
    });

    it('不存在的申请报 404', async () => {
      armUpdate(null);
      await expect(service.updatePaymentRequest(9, {} as any, ADMIN)).rejects.toThrow(NotFoundException);
    });

    // ===== 2026-09-20 审查：改草稿要过与 create 同一组闸门 =====
    const confirmedRec = (over: any = {}) => ({
      id: 7, status: ReconciliationStatus.CONFIRMED, factory_id: 3, total_amount: 100000, deleted: 0, ...over,
    });

    it('B009 改草稿要复核「累计申请 ≤ 对账应付」：1 元草稿改成全额后再来一张就要被拦', async () => {
      // 对账应付 10 万，已有另一张 10 万（非驳回）；本单 1 元想改成 10 万 → 累计 20 万
      armUpdate(draft({ reconcile_id: 7, amount: 1 }), {
        rec: confirmedRec(),
        existing: [{ id: 8, amount: 100000, approval_status: 'APPROVED' }, { id: 9, amount: 1, approval_status: 'DRAFT' }],
      });
      await expect(service.updatePaymentRequest(9, { amount: 100000 } as any, ADMIN))
        .rejects.toThrow(/累计付款申请/);
      expect(mockManager.save).not.toHaveBeenCalled();
    });

    it('B009 累计校验不把本单旧金额算两遍：本单 1 元改 10 万、别无他单 → 恰好等于应付放行', async () => {
      armUpdate(draft({ reconcile_id: 7, amount: 1 }), {
        rec: confirmedRec(),
        existing: [{ id: 9, amount: 1, approval_status: 'DRAFT' }],
      });
      await expect(service.updatePaymentRequest(9, { amount: 100000 } as any, ADMIN)).resolves.toBeDefined();
      expect(savedPr()).toEqual(expect.objectContaining({ amount: 100000 }));
    });

    it('B009 对账单行在事务内加悲观锁读取（与 create 同范式，串行化并发改单）', async () => {
      armUpdate(draft({ reconcile_id: 7 }), { rec: confirmedRec() });
      await service.updatePaymentRequest(9, { amount: 500 } as any, ADMIN);
      expect(mockDataSource.transaction).toHaveBeenCalled();
      expect(mockManager.findOne).toHaveBeenCalledWith(PaymentRequest, expect.objectContaining({ lock: { mode: 'pessimistic_write' } }));
      expect(mockManager.findOne).toHaveBeenCalledWith(Reconciliation, expect.objectContaining({ lock: { mode: 'pessimistic_write' } }));
      expect(mockPrRepo.findOne).not.toHaveBeenCalled(); // 不再用事务外仓储读
    });

    it('B010 挂了对账单的草稿不能把 factory_id 改成别的厂（钱付给 B 厂、账挂 A 厂）', async () => {
      armUpdate(draft({ reconcile_id: 7, factory_id: 3 }), { rec: confirmedRec({ factory_id: 3 }) });
      await expect(service.updatePaymentRequest(9, { factory_id: 4 } as any, ADMIN))
        .rejects.toThrow(/归属工厂 #3 不一致/);
    });

    it('B010 对账单已不是「已确认」（被退回）时草稿也不能再改金额', async () => {
      armUpdate(draft({ reconcile_id: 7 }), { rec: confirmedRec({ status: ReconciliationStatus.DRAFT }) });
      await expect(service.updatePaymentRequest(9, { amount: 500 } as any, ADMIN)).rejects.toThrow(/未复核确认/);
    });

    it('B011 冲抵预付传负数直接拒——否则 actual_pay = amount + 5000，登记付款闸门按实付放行就多付', async () => {
      armUpdate(draft(), { prepays: [makePrepayment({ balance: 100000 })] });
      await expect(service.updatePaymentRequest(9, { prepay_offset: -5000 } as any, ADMIN))
        .rejects.toThrow(/不能为负数/);
      expect(mockManager.save).not.toHaveBeenCalled();
    });

    it('B011 冲抵预付不能超过申请金额（create 有这条，改单同样要有）', async () => {
      armUpdate(draft({ amount: 1000 }), { prepays: [makePrepayment({ balance: 100000 })] });
      await expect(service.updatePaymentRequest(9, { prepay_offset: 1500 } as any, ADMIN))
        .rejects.toThrow(/不能超过付款申请金额/);
    });

    it('B084 改单校验预付余额时从事务 manager 取，不再用事务外的 prepayRepo', async () => {
      armUpdate(draft(), { prepays: [makePrepayment({ balance: 800 })] });
      await service.updatePaymentRequest(9, { prepay_offset: 500 } as any, ADMIN);
      expect(mockManager.find).toHaveBeenCalledWith(Prepayment, expect.objectContaining({ where: { factory_id: 3 } }));
      expect(mockPrepayRepo.find).not.toHaveBeenCalled();
      expect(savedPr()).toEqual(expect.objectContaining({ prepay_offset: 500, actual_pay: 500 }));
    });
  });

  // UT-PAY-04: createPaymentRequest throws when prepay_offset > balance (overpayment guard)
  it('UT-PAY-04 createPaymentRequest throws BadRequest when prepay_offset exceeds balance', async () => {
    const dto = { type: ReconcileType.CONTRACT, factory_id: 5, amount: 3000, prepay_offset: 2000 };
    mockPrepayRepo.find.mockResolvedValue([makePrepayment({ balance: 500 })]);
    await expect(service.createPaymentRequest(dto as any, 1)).rejects.toThrow(BadRequestException);
  });

  // UT-PAY-05: 2026-12-15 取消批准环节：submitPaymentRequest 直接进入 APPROVED（待付款），未关联合同不自动冲抵
  it('UT-PAY-05 submitPaymentRequest transitions DRAFT→APPROVED (no offset without matching contract)', async () => {
    const pr = makePR({ approval_status: PaymentApprovalStatus.DRAFT, type: ReconcileType.CONTRACT, amount: 5000, prepay_offset: 0 });
    mockManager.findOne.mockResolvedValue(pr);
    mockManager.find.mockResolvedValue([{ id: 9, factory_id: 5, amount: 2000, used_amount: 0, balance: 2000 }]);
    mockManager.save.mockImplementation((_e: any, v: any) => Promise.resolve(v));

    const result = await service.submitPaymentRequest(1, { id: 1, role: UserRole.FINANCE });
    expect(result.approval_status).toBe(PaymentApprovalStatus.APPROVED);
    expect(result.prepay_offset).toBe(0);
    expect(result.actual_pay).toBe(5000);
  });

  it('UT-PAY-05b 无合同付款提交直接进入 APPROVED，不自动扣减预付款', async () => {
    const pr = makePR({ approval_status: PaymentApprovalStatus.DRAFT, type: ReconcileType.NO_CONTRACT, amount: 5000, prepay_offset: 0 });
    mockManager.findOne.mockResolvedValue(pr);
    mockManager.find.mockResolvedValue([{ id: 9, factory_id: 5, amount: 2000, used_amount: 0, balance: 2000 }]);
    mockManager.save.mockImplementation((_e: any, v: any) => Promise.resolve(v));

    const result = await service.submitPaymentRequest(1, { id: 1, role: UserRole.FINANCE });
    expect(result.approval_status).toBe(PaymentApprovalStatus.APPROVED);
    expect(result.prepay_offset).toBe(0);
    expect(result.actual_pay).toBe(5000);
  });

  // UT-PAY-06: submitPaymentRequest throws if not DRAFT
  it('UT-PAY-06 submitPaymentRequest throws BadRequest if not DRAFT', async () => {
    const pr = makePR({ approval_status: PaymentApprovalStatus.PENDING });
    mockManager.findOne.mockResolvedValue(pr);
    await expect(service.submitPaymentRequest(1, { id: 1, role: UserRole.FINANCE })).rejects.toThrow(BadRequestException);
  });

  // B065 同类：提交是状态流转，先查后存改成事务内锁行（与 approve/markPaid 同范式）
  it('B065 submitPaymentRequest 在事务内以悲观锁读取申请，不再用事务外仓储先查后存', async () => {
    const pr = makePR({ approval_status: PaymentApprovalStatus.DRAFT });
    mockManager.findOne.mockResolvedValue(pr);
    mockManager.find.mockResolvedValue([]);
    await service.submitPaymentRequest(1, { id: 1, role: UserRole.FINANCE });
    expect(mockDataSource.transaction).toHaveBeenCalled();
    expect(mockManager.findOne).toHaveBeenCalledWith(PaymentRequest, expect.objectContaining({
      where: { id: 1, deleted: 0 }, lock: { mode: 'pessimistic_write' },
    }));
    expect(mockManager.save).toHaveBeenCalledWith(PaymentRequest, expect.objectContaining({ approval_status: PaymentApprovalStatus.APPROVED }));
    expect(mockPrRepo.findOne).not.toHaveBeenCalled();
    expect(mockPrRepo.save).not.toHaveBeenCalled();
  });

  // UT-PAY-07: approvePaymentRequest transitions PENDING → APPROVED
  it('UT-PAY-07 approvePaymentRequest transitions PENDING→APPROVED', async () => {
    const pr = makePR({ approval_status: PaymentApprovalStatus.PENDING, prepay_offset: 0 });
    const manager = {
      findOne: jest.fn().mockResolvedValue(pr),
      find: jest.fn().mockResolvedValue([]),
      save: jest.fn().mockImplementation((_, v) => Promise.resolve(v)),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    mockDataSource.transaction.mockImplementationOnce(runTransactionWith(manager));

    const result = await service.approvePaymentRequest(1, 1);
    expect(result.approval_status).toBe(PaymentApprovalStatus.APPROVED);
  });

  // UT-PAY-08: approvePaymentRequest deducts prepay_offset from prepayment balance
  it('UT-PAY-08 approvePaymentRequest deducts prepay_offset from prepayment balance', async () => {
    const pr = makePR({ company_id:1, approval_status: PaymentApprovalStatus.PENDING, prepay_offset: 300 });
    const prepay = makePrepayment({ company_id:1, amount:500, balance: 500, used_amount: 0 });
    const manager = {
      query: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue(pr),
      find: jest.fn().mockResolvedValue([prepay]),
      save: jest.fn().mockImplementation((_, v) => Promise.resolve(v)),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    mockDataSource.transaction.mockImplementationOnce(runTransactionWith(manager));

    await service.approvePaymentRequest(1, 1, undefined, {sources:[{prepayment_id:1,amount:300}]});
    // Should save prepayment with balance = 500-300 = 200
    const prepaymentSaveCalls = manager.save.mock.calls.filter(
      (call: any[]) => call[0] === Prepayment,
    );
    expect(prepaymentSaveCalls[0][1]).toMatchObject({ balance: 200, used_amount: 300 });
  });

  // 10-01 老板拍板：全额冲抵预付款、实付为 0 → 批准即已付（原来停在「已批准」，付款登记要求金额 > 0，永远付不清）
  describe('实付为 0 的付款申请批准即已付', () => {
    const mgr = (pr: any, prepays: any[] = []) => ({
      findOne: jest.fn().mockImplementation(byEntity(pr)),
      find: jest.fn().mockResolvedValue(prepays),
      save: jest.fn().mockImplementation((_: any, v: any) => Promise.resolve(v)),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      query: jest.fn().mockResolvedValue([]),
    });

    it('全额冲抵：直接已付，已付 0、记付款人，预付余额照扣，关联对账单一起转已付', async () => {
      const pr = makePR({ company_id:1, approval_status: PaymentApprovalStatus.PENDING, amount: 1645.41, prepay_offset: 1645.41, actual_pay: 0, reconcile_id: 77 });
      const m = mgr(pr, [makePrepayment({ company_id:1, amount:2000, balance: 2000, used_amount: 0 })]);
      mockDataSource.transaction.mockImplementationOnce(runTransactionWith(m));
      const out = await service.approvePaymentRequest(1, 9, undefined, {sources:[{prepayment_id:1,amount:pr.prepay_offset}]});
      expect(out.approval_status).toBe(PaymentApprovalStatus.PAID);
      expect(out).toMatchObject({ approved_by: 9, paid_by: 9, paid_total: 0 });
      expect(m.save.mock.calls.find((c: any[]) => c[0] === Prepayment)![1]).toMatchObject({ balance: 354.59, used_amount: 1645.41 });
      expect(m.update).toHaveBeenCalledWith(Reconciliation,
        expect.objectContaining({ id: 77, status: ReconciliationStatus.CONFIRMED }),
        expect.objectContaining({ status: ReconciliationStatus.PAID }));
    });

    it('对账单状态已漂移（不是已确认）→ 整笔报错回滚，不会出现「申请已付、对账单没付」', async () => {
      const pr = makePR({ company_id:1, approval_status: PaymentApprovalStatus.PENDING, amount: 500, prepay_offset: 500, actual_pay: 0, reconcile_id: 78 });
      const m = mgr(pr, [makePrepayment({ company_id:1, amount:500, balance: 500, used_amount: 0 })]);
      m.update.mockResolvedValue({ affected: 0 });
      mockDataSource.transaction.mockImplementationOnce(runTransactionWith(m));
      await expect(service.approvePaymentRequest(1, 9, undefined, {sources:[{prepayment_id:1,amount:pr.prepay_offset}]})).rejects.toThrow(BadRequestException);
    });

    it('老数据 actual_pay 为空：按 申请金额 − 冲抵 判断', async () => {
      const pr = makePR({ company_id:1, approval_status: PaymentApprovalStatus.PENDING, amount: 300, prepay_offset: 300, actual_pay: null, reconcile_id: undefined });
      const m = mgr(pr, [makePrepayment({ company_id:1, amount:300, balance: 300, used_amount: 0 })]);
      mockDataSource.transaction.mockImplementationOnce(runTransactionWith(m));
      expect((await service.approvePaymentRequest(1, 9, undefined, {sources:[{prepayment_id:1,amount:pr.prepay_offset}]})).approval_status).toBe(PaymentApprovalStatus.PAID);
      expect(m.update).not.toHaveBeenCalledWith(Reconciliation, expect.anything(), expect.anything()); // 无对账单（非合同）不碰对账单
    });

    it('部分冲抵（还有钱要付）：照旧只到已批准，不碰对账单、不记付款人', async () => {
      const pr = makePR({ company_id:1, approval_status: PaymentApprovalStatus.PENDING, amount: 8450, prepay_offset: 10, actual_pay: 8440, reconcile_id: 79 });
      const m = mgr(pr, [makePrepayment({ company_id:1, amount:10, balance: 10, used_amount: 0 })]);
      mockDataSource.transaction.mockImplementationOnce(runTransactionWith(m));
      const out: any = await service.approvePaymentRequest(1, 9, undefined, {sources:[{prepayment_id:1,amount:pr.prepay_offset}]});
      expect(out.approval_status).toBe(PaymentApprovalStatus.APPROVED);
      expect(out.paid_by).toBeUndefined();
      expect(m.update).not.toHaveBeenCalledWith(Reconciliation, expect.anything(), expect.anything());
    });
  });

  // UT-PAY-09: rejectPaymentRequest transitions PENDING → REJECTED
  it('UT-PAY-09 rejectPaymentRequest transitions PENDING→REJECTED with reason', async () => {
    const pr = makePR({ approval_status: PaymentApprovalStatus.PENDING });
    // 2026-10 #157：驳回改为事务内锁行（与审批同范式），明细行一起转已驳回
    mockManager.findOne.mockResolvedValue(pr);
    mockManager.save.mockImplementation((_e: any, v: any) => Promise.resolve(v));

    const result = await service.rejectPaymentRequest(1, 1, '发票有误');
    expect(result.approval_status).toBe(PaymentApprovalStatus.REJECTED);
    expect(result.reject_reason).toBe('发票有误');
    expect(mockManager.findOne).toHaveBeenCalledWith(PaymentRequest, expect.objectContaining({ lock: { mode: 'pessimistic_write' } }));
    expect(mockManager.update).toHaveBeenCalledWith(PaymentRequestLine,
      expect.objectContaining({ pr_id: 1, line_status: PrLineStatus.PENDING }),
      expect.objectContaining({ line_status: PrLineStatus.REJECTED, reject_reason: '发票有误' }));
  });

  // UT-PAY-10: markPaid transitions APPROVED → PAID（L10 后走事务+悲观锁,mock 事务管理器）
  it('UT-PAY-10 markPaid transitions APPROVED→PAID', async () => {
    const pr = makePR({ approval_status: PaymentApprovalStatus.APPROVED });
    const manager = makeRecordManager(pr);
    mockDataSource.transaction.mockImplementationOnce(runTransactionWith(manager));

    const result = await service.markPaid(1, 'http://example.com/slip.jpg', 99);
    expect(result.approval_status).toBe(PaymentApprovalStatus.PAID);
  });

  // UT-PAY-11: markPaid throws if not APPROVED
  it('UT-PAY-11 markPaid throws BadRequest if status is not APPROVED', async () => {
    const pr = makePR({ approval_status: PaymentApprovalStatus.PENDING });
    const manager = makeRecordManager(pr);
    mockDataSource.transaction.mockImplementationOnce(runTransactionWith(manager));
    await expect(service.markPaid(1, 'url', 99)).rejects.toThrow(BadRequestException);
  });

  // UT-PAY-13: markPaid syncs linked reconciliation to PAID (系统开发手册·状态流转规则)
  it('UT-PAY-13 markPaid advances linked reconciliation to PAID', async () => {
    const pr = makePR({ approval_status: PaymentApprovalStatus.APPROVED, reconcile_id: 77 });
    const manager = makeRecordManager(pr);
    mockDataSource.transaction.mockImplementationOnce(runTransactionWith(manager));

    await service.markPaid(1, 'http://example.com/slip.jpg', 99);
    expect(manager.update).toHaveBeenCalledWith(
      Reconciliation,
      expect.objectContaining({ id: 77, status: ReconciliationStatus.CONFIRMED }),
      expect.objectContaining({ status: ReconciliationStatus.PAID }),
    );
  });

  // UT-PAY-14: markPaid skips reconciliation sync when no reconcile_id (NO_CONTRACT flow)
  it('UT-PAY-14 markPaid does not touch reconciliation when reconcile_id is absent', async () => {
    const pr = makePR({ approval_status: PaymentApprovalStatus.APPROVED, reconcile_id: undefined });
    const manager = makeRecordManager(pr);
    mockDataSource.transaction.mockImplementationOnce(runTransactionWith(manager));

    await service.markPaid(1, 'http://example.com/slip.jpg', 99);
    expect(manager.update).not.toHaveBeenCalled();
  });

  describe('作废已批准的重复申请', () => {
    const finance = { id: 19, role: UserRole.FINANCE };
    const approved = (changes = {}) => makePR({ approval_status: PaymentApprovalStatus.APPROVED, created_by: 37, ...changes });

    it.each([UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE])('%s 可作废本公司未付款的重复申请并记录经办人', async role => {
      mockManager.findOne.mockResolvedValueOnce(approved());
      await withCompany(3, () => service.voidRequest(1, ' 重复申请 ', { id: 19, role }));
      expect(mockManager.findOne).toHaveBeenCalledWith(PaymentRequest, {
        where: { company_id: 3, id: 1, deleted: 0 }, lock: { mode: 'pessimistic_write' },
      });
      expect(mockManager.existsBy).toHaveBeenCalledWith(PaymentRecord, { pr_id: 1 });
      expect(mockManager.save).toHaveBeenCalledWith(PaymentRequest, expect.objectContaining({
        approval_status: PaymentApprovalStatus.VOIDED, voided_by: 19, void_reason: '重复申请', voided_at: expect.any(Date),
      }));
    });

    it('即使是申请人，业务员也不能作废已批准的申请', async () => {
      await expect(service.voidRequest(1, '重复申请', { id: 37, role: UserRole.BUSINESS })).rejects.toThrow(ForbiddenException);
      expect(mockManager.save).not.toHaveBeenCalled();
    });

    it('财务不可作废来源跨公司的申请', async () => {
      mockManager.findOne.mockResolvedValueOnce(approved());
      mockManager.query.mockResolvedValueOnce([{ id: 1 }]);
      await expect(withCompany(3, () => service.voidRequest(1, '重复申请', finance))).rejects.toThrow('所属公司尚未一致');
      expect(mockManager.save).not.toHaveBeenCalled();
    });

    it.each([
      { paid_total: '0.01' }, { prepay_offset: '1.00' }, { slip_url: 'receipt.pdf' },
      { slip_uploaded_at: new Date() }, { paid_by: 17 }, { approval_status: PaymentApprovalStatus.PAID },
      { approval_status: PaymentApprovalStatus.DRAFT }, { approval_status: PaymentApprovalStatus.VOIDED },
    ])('财务不得作废有资金痕迹或非待付款申请 %o', async changes => {
      mockManager.findOne.mockResolvedValueOnce(approved(changes));
      await expect(service.voidRequest(1, '重复申请', finance)).rejects.toThrow(BadRequestException);
      expect(mockManager.save).not.toHaveBeenCalled();
    });

    it('单头无金额但已有付款明细时拒绝作废', async () => {
      mockManager.findOne.mockResolvedValueOnce(approved());
      mockManager.existsBy.mockResolvedValueOnce(true);
      await expect(service.voidRequest(1, '重复申请', finance)).rejects.toThrow('已有付款记录');
      expect(mockManager.save).not.toHaveBeenCalled();
    });
  });

  // UT-PAY-12: removePaymentRequest throws if not DRAFT
  it('UT-PAY-12 removePaymentRequest throws BadRequest if status is not DRAFT', async () => {
    const pr = makePR({ approval_status: PaymentApprovalStatus.PENDING });
    mockPrRepo.findOne.mockResolvedValue(pr);
    await expect(service.removePaymentRequest(1, { id: 99, role: 'ADMIN' })).rejects.toThrow(BadRequestException);
  });

  // #152（2026-09-24 YSM）：删除草稿放开到财务/业务；业务只能删自己建的
  describe('#152 删除草稿付款申请', () => {
    it('业务删自己建的草稿 → 逻辑删除', async () => {
      mockPrRepo.findOne.mockResolvedValue(makePR({ approval_status: PaymentApprovalStatus.DRAFT, created_by: '42' }));
      await service.removePaymentRequest(1, { id: 42, role: 'BUSINESS' });
      expect(mockPrRepo.save).toHaveBeenLastCalledWith(expect.objectContaining({ deleted: 1 }));
    });
    it('业务删别人建的草稿 → 403，不删', async () => {
      mockPrRepo.save.mockClear();
      mockPrRepo.findOne.mockResolvedValue(makePR({ approval_status: PaymentApprovalStatus.DRAFT, created_by: '7' }));
      await expect(service.removePaymentRequest(1, { id: 42, role: 'BUSINESS' })).rejects.toThrow(ForbiddenException);
      expect(mockPrRepo.save).not.toHaveBeenCalled();
    });
    it('财务/主管可删任何人的草稿；已提交的谁都删不了', async () => {
      mockPrRepo.findOne.mockResolvedValue(makePR({ approval_status: PaymentApprovalStatus.DRAFT, created_by: '7' }));
      await expect(service.removePaymentRequest(1, { id: 3, role: 'FINANCE' })).resolves.toBeUndefined();
      mockPrRepo.findOne.mockResolvedValue(makePR({ approval_status: PaymentApprovalStatus.DRAFT, created_by: '7' }));
      await expect(service.removePaymentRequest(1, { id: 5, role: 'SUPERVISOR' })).resolves.toBeUndefined();
      mockPrRepo.findOne.mockResolvedValue(makePR({ approval_status: PaymentApprovalStatus.PENDING, created_by: '42' }));
      await expect(service.removePaymentRequest(1, { id: 42, role: 'BUSINESS' })).rejects.toThrow(BadRequestException);
    });
  });

  // #155（2026-09-24 YSM）：批准后补传发票，只改发票两列
  describe('#155 补传发票', () => {
    beforeEach(() => { (mockPrRepo as any).update = jest.fn().mockResolvedValue({ affected: 1 }); mockPrRepo.save.mockClear(); });
    it('待审批/已批准/已付款：只更新发票号与附件，不整行 save（免得盖掉同时进行的付款登记）', async () => {
      // 待审批：10-01 #163 qiao 老板拍板开放
      for (const st of [PaymentApprovalStatus.PENDING, PaymentApprovalStatus.APPROVED, PaymentApprovalStatus.PAID]) {
        mockPrRepo.findOne.mockResolvedValue(makePR({ approval_status: st }));
        const out = await service.attachInvoice(1, { invoice_no: ' 26332000001 ', invoice_url: '/uploads/a.pdf' });
        expect((mockPrRepo as any).update).toHaveBeenLastCalledWith(expect.objectContaining({ id: 1, approval_status: expect.anything() }), { invoice_no: '26332000001', invoice_url: '/uploads/a.pdf' });
        expect(out.invoice_no).toBe('26332000001');
      }
      expect(mockPrRepo.save).not.toHaveBeenCalled();
    });
    it('草稿/已驳回 → 400；只传一个字段就只改一个；空串=清除', async () => {
      for (const st of [PaymentApprovalStatus.DRAFT, PaymentApprovalStatus.REJECTED]) {
        mockPrRepo.findOne.mockResolvedValue(makePR({ approval_status: st }));
        await expect(service.attachInvoice(1, { invoice_no: 'X' })).rejects.toThrow(BadRequestException);
      }
      mockPrRepo.findOne.mockResolvedValue(makePR({ approval_status: PaymentApprovalStatus.APPROVED }));
      await service.attachInvoice(1, { invoice_url: '' });
      expect((mockPrRepo as any).update).toHaveBeenLastCalledWith(expect.objectContaining({ id: 1, approval_status: expect.anything() }), { invoice_url: null });
    });
  });

  // UT-PAY-15: findPaymentRequests applies factory + 申请日期 range filter (工厂+日期组合检索)
  it('UT-PAY-15 findPaymentRequests filters by factory_id and created_at range', async () => {
    mockPrRepo.findAndCount.mockResolvedValue([[], 0]);
    await service.findPaymentRequests({ factory_id: 7, page: 1, size: 20, start_date: '2026-01-01', end_date: '2026-01-31' });
    const arg = mockPrRepo.findAndCount.mock.calls.at(-1)[0];
    expect(arg.where.factory_id).toBe(7);
    expect(arg.where.created_at).toBeDefined(); // Between(...) FindOperator
  });

  // #157：「待审批」筛选也要列出批准后追加了行、行还没审的单（单头仍是已批准/已付款）
  it('#157 待审批筛选 = 单头待审批 或 已批准/已付款但有待审批的追加行；其它条件两边都带上', async () => {
    mockPrRepo.findAndCount.mockResolvedValue([[], 0]);
    await service.findPaymentRequests({ approval_status: PaymentApprovalStatus.PENDING, factory_id: 7 } as any);
    const where = mockPrRepo.findAndCount.mock.calls.at(-1)[0].where;
    expect(Array.isArray(where)).toBe(true);
    expect(where[0]).toMatchObject({ approval_status: PaymentApprovalStatus.PENDING, factory_id: 7, deleted: 0 });
    expect(where[1]).toMatchObject({ factory_id: 7, deleted: 0 });
    expect(where[1].approval_status._value).toEqual([PaymentApprovalStatus.APPROVED, PaymentApprovalStatus.PAID]);
    expect(where[1].pending_line_count._type).toBe('moreThan');
    // 其它状态不受影响
    await service.findPaymentRequests({ approval_status: PaymentApprovalStatus.APPROVED } as any);
    expect(mockPrRepo.findAndCount.mock.calls.at(-1)[0].where.approval_status).toBe(PaymentApprovalStatus.APPROVED);
  });

  // UT-PAY-16: 对账→付款申请反查（关联单据 chip）
  it('UT-PAY-16 findPaymentRequests filters by reconcile_id', async () => {
    mockPrRepo.findAndCount.mockResolvedValue([[], 0]);
    await service.findPaymentRequests({ reconcile_id: 33 });
    const arg = mockPrRepo.findAndCount.mock.calls.at(-1)[0];
    expect(arg.where.reconcile_id).toBe(33);
  });

  // UT-PAY-17: 空串筛选项（前端清空 el-select/日期区间会发 ''）不得被当作过滤条件
  it('UT-PAY-17 findPaymentRequests ignores empty-string filters', async () => {
    mockPrRepo.findAndCount.mockResolvedValue([[], 0]);
    await service.findPaymentRequests({ approval_status: '' as any, due_start: '', paid_end: '' });
    const arg = mockPrRepo.findAndCount.mock.calls.at(-1)[0];
    expect(arg.where.approval_status).toBeUndefined();
    expect(arg.where.due_date).toBeUndefined();
    expect(arg.where.slip_uploaded_at).toBeUndefined();
  });

  // UT-OVP-01~04: overpayment guard scenarios
  it('UT-OVP-01 no prepay_offset → no balance check', async () => {
    const dto = { type: ReconcileType.CONTRACT, factory_id: 5, amount: 3000 };
    await service.createPaymentRequest(dto as any, 1);
    expect(mockPrepayRepo.find).not.toHaveBeenCalled();
  });

  it('UT-OVP-02 prepay_offset=0 → no balance check', async () => {
    const dto = { type: ReconcileType.CONTRACT, factory_id: 5, amount: 3000, prepay_offset: 0 };
    await service.createPaymentRequest(dto as any, 1);
    expect(mockPrepayRepo.find).not.toHaveBeenCalled();
  });

  it('UT-OVP-03 prepay_offset equals balance → allowed', async () => {
    const dto = { type: ReconcileType.CONTRACT, factory_id: 5, amount: 3000, prepay_offset: 1000 };
    mockPrepayRepo.find.mockResolvedValue([makePrepayment({ balance: 1000 })]);
    await expect(service.createPaymentRequest(dto as any, 1)).resolves.toBeDefined();
  });

  it('UT-OVP-04 multiple prepayments: sum balances for guard', async () => {
    const dto = { type: ReconcileType.CONTRACT, factory_id: 5, amount: 5000, prepay_offset: 1500 };
    mockPrepayRepo.find.mockResolvedValue([
      makePrepayment({ balance: 800 }),
      makePrepayment({ balance: 700 }),
    ]);
    await expect(service.createPaymentRequest(dto as any, 1)).resolves.toBeDefined();
  });

  // UT-OVP-05: prepay_offset > amount throws immediately
  it('UT-OVP-05 prepay_offset exceeds amount throws BadRequest', async () => {
    const dto = { type: ReconcileType.CONTRACT, factory_id: 5, amount: 1000, prepay_offset: 1500 };
    await expect(service.createPaymentRequest(dto as any, 1)).rejects.toThrow(BadRequestException);
    expect(mockPrepayRepo.find).not.toHaveBeenCalled();
  });

  // ===== 分批付款（设计稿 06 v1.1）=====
  const makeRecordManager = (pr: any) => ({
    findOne: jest.fn().mockImplementation(byEntity(pr)),
    find: jest.fn().mockResolvedValue([]),
    create: jest.fn().mockImplementation((_e: any, v: any) => v),
    save: jest.fn().mockImplementation((_e: any, v: any) => Promise.resolve({ ...v, id: v.id ?? 9 })),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    query: jest.fn().mockImplementation(async (sql: string, params: number[]) =>
      sql.includes('FROM factory WHERE id = ? FOR UPDATE') ? [{ id: params[0] }] : []),
  });

  // UT-PAY-REC-01: 部分付款累计已付,余额>0 状态保持 APPROVED
  it('UT-PAY-REC-01 partial payment accumulates paid_total, stays APPROVED', async () => {
    const pr = makePR({ approval_status: PaymentApprovalStatus.APPROVED, actual_pay: 5000, paid_total: 0 });
    const manager = makeRecordManager(pr);
    mockDataSource.transaction.mockImplementationOnce(runTransactionWith(manager));
    const res: any = await service.addPaymentRecord(1, { slip_url: '/uploads/slip.jpg', pay_date: '2026-07-09', amount: 2000, pay_method: 'BANK' }, 3);
    expect(res.paid_total).toBe(2000);
    expect(res.balance).toBe(3000);
    expect(res.request.approval_status).toBe(PaymentApprovalStatus.APPROVED); // 未付清
  });

  // UT-PAY-REC-02: 付清(余额=0) → 整单转 PAID + 联动对账单已付款
  it('UT-PAY-REC-02 final payment flips to PAID and marks reconciliation PAID', async () => {
    const pr = makePR({ approval_status: PaymentApprovalStatus.APPROVED, actual_pay: 5000, paid_total: 3000, reconcile_id: 7 });
    const manager = makeRecordManager(pr);
    mockDataSource.transaction.mockImplementationOnce(runTransactionWith(manager));
    const res: any = await service.addPaymentRecord(1, { pay_date: '2026-07-09', amount: 2000, slip_url: '/u/slip.png' }, 3);
    expect(res.request.approval_status).toBe(PaymentApprovalStatus.PAID);
    expect(res.balance).toBe(0);
    expect(manager.update).toHaveBeenCalled(); // 对账单 CONFIRMED→PAID
  });

  // ——— 11-04 老板拍板：同一张对账单分几张付款申请，付够了才转已付 ———
  // 原来任何一张付清就整张翻 PAID：剩下的申请不了，已建的第二张付清时联动 0 行整笔回滚，永远付不掉
  describe('分次付款的对账单联动', () => {
    const syncMgr = (recs: Record<number, number>, othersPaid = 0, lines: any[] = []) => ({
      findOne: jest.fn().mockImplementation((_e: any, o: any) => Promise.resolve(
        { id: o.where.id, status: ReconciliationStatus.CONFIRMED, total_amount: recs[o.where.id], type: ReconcileType.CONTRACT })),
      find: jest.fn().mockResolvedValue(lines),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      query: jest.fn().mockImplementation((sql: string) => Promise.resolve(
        String(sql).includes("approval_status = 'PAID'") ? [{ s: String(othersPaid) }] : [])),
    });
    const flipped = (m: any) => m.update.mock.calls.filter((c: any[]) => c[0] === Reconciliation).map((c: any[]) => c[1].id);

    it('第一张（6000/10000）付清：累计不够应付，对账单仍是已确认，不报错', async () => {
      const m = syncMgr({ 7: 10000 });
      await (service as any)._syncPaidReconciles(m, makePR({ id: 1, reconcile_id: 7, amount: 6000 }));
      expect(flipped(m)).toEqual([]);
    });

    it('第二张（4000）付清：加上已付清的 6000 够了，对账单转已付；其它申请按「已付清」口径排除本单', async () => {
      const m = syncMgr({ 7: 10000 }, 6000);
      await (service as any)._syncPaidReconciles(m, makePR({ id: 2, reconcile_id: 7, amount: 4000 }));
      expect(flipped(m)).toEqual([7]);
      const [sql, params] = m.query.mock.calls.find((c: any[]) => String(c[0]).includes("approval_status = 'PAID'"));
      expect(sql.match(/p\.id <> \?/g)).toHaveLength(2); // 单头、明细两段都排除本单（本单这次付的另算）
      expect(params).toEqual([7, 2, 7, 2]);
    });

    it('合并付款（明细行挂多张对账单）：按对账单分别累计，够的转已付、不够的留着', async () => {
      const lines = [{ reconcile_id: 7, amount: 3000 }, { reconcile_id: 7, amount: 2000 }, { reconcile_id: 8, amount: 500 }];
      const m = syncMgr({ 7: 5000, 8: 1000 }, 0, lines);
      await (service as any)._syncPaidReconciles(m, makePR({ id: 3, reconcile_id: null, amount: 5500 }));
      expect(flipped(m)).toEqual([7]);
    });

    it('对账单已不是已确认（被退回等）：照旧整笔报错回滚', async () => {
      const m = syncMgr({ 7: 10000 });
      m.findOne.mockResolvedValue({ id: 7, status: ReconciliationStatus.PENDING, total_amount: 10000 });
      await expect((service as any)._syncPaidReconciles(m, makePR({ reconcile_id: 7, amount: 6000 })))
        .rejects.toThrow('非已确认状态');
    });
  });

  // UT-PAY-REC-03: 累计超应付被拦截
  it('UT-PAY-REC-03 over-payment across records is rejected', async () => {
    const pr = makePR({ approval_status: PaymentApprovalStatus.APPROVED, actual_pay: 5000, paid_total: 4500 });
    const manager = makeRecordManager(pr);
    mockDataSource.transaction.mockImplementationOnce(runTransactionWith(manager));
    await expect(service.addPaymentRecord(1, { slip_url: '/uploads/slip.jpg', pay_date: '2026-07-09', amount: 1000 }, 3))
      .rejects.toThrow(/超过应付总额/);
  });

  // UT-PAY-REC-04: 未审批/已付清不可登记付款
  it('UT-PAY-REC-04 rejects when not APPROVED or already PAID', async () => {
    const manager1 = makeRecordManager(makePR({ approval_status: PaymentApprovalStatus.PENDING }));
    mockDataSource.transaction.mockImplementationOnce(runTransactionWith(manager1));
    await expect(service.addPaymentRecord(1, { slip_url: '/uploads/slip.jpg', pay_date: '2026-07-09', amount: 100 }, 3))
      .rejects.toThrow(/只有已审批/);
    const manager2 = makeRecordManager(makePR({ approval_status: PaymentApprovalStatus.PAID }));
    mockDataSource.transaction.mockImplementationOnce(runTransactionWith(manager2));
    await expect(service.addPaymentRecord(1, { slip_url: '/uploads/slip.jpg', pay_date: '2026-07-09', amount: 100 }, 3))
      .rejects.toThrow(/已付清/);
  });

  // ===== H8/M4/L10/L7-① 回归 =====
  const makeRec = (overrides = {}) => ({
    id: 7,
    status: ReconciliationStatus.CONFIRMED,
    type: ReconcileType.CONTRACT,
    factory_id: 5,
    total_amount: 10000,
    contract_id: null,
    deleted: 0,
    ...overrides,
  });

  // UT-H8-01: DRAFT/PENDING 对账单不可建付款申请（须先复核确认）
  it('UT-H8-01 createPaymentRequest rejects DRAFT/PENDING reconciliation', async () => {
    mockManager.findOne.mockResolvedValue(makeRec({ status: ReconciliationStatus.DRAFT }));
    const dto = { type: ReconcileType.CONTRACT, factory_id: 5, amount: 3000, reconcile_id: 7 };
    await expect(service.createPaymentRequest(dto as any, 1)).rejects.toThrow(/未复核确认/);
    mockManager.findOne.mockResolvedValue(makeRec({ status: ReconciliationStatus.PENDING }));
    await expect(service.createPaymentRequest(dto as any, 1)).rejects.toThrow(/未复核确认/);
  });

  // UT-H8-02: CONFIRMED 对账单可正常建付款申请
  it('UT-H8-02 createPaymentRequest allows CONFIRMED reconciliation', async () => {
    mockManager.findOne.mockResolvedValue(makeRec());
    const dto = { type: ReconcileType.CONTRACT, factory_id: 5, amount: 3000, reconcile_id: 7 };
    await expect(service.createPaymentRequest(dto as any, 1)).resolves.toBeDefined();
    expect(mockManager.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      reconcile_id: 7,
      amount: 3000,
    }));
  });

  // UT-M4-01: 申请 factory_id 与对账单归属工厂不一致时拦截
  it('UT-M4-01 createPaymentRequest rejects factory mismatch with reconciliation', async () => {
    mockManager.findOne.mockResolvedValue(makeRec({ factory_id: 8 }));
    const dto = { type: ReconcileType.CONTRACT, factory_id: 5, amount: 3000, reconcile_id: 7 };
    await expect(service.createPaymentRequest(dto as any, 1)).rejects.toThrow(/不一致/);
  });

  // UT-H8-03: 分批付清联动对账单 0 行命中 → 抛错回滚（付款/对账原子一致）
  it('UT-H8-03 addPaymentRecord final payment rolls back when reconciliation sync hits 0 rows', async () => {
    const pr = makePR({ approval_status: PaymentApprovalStatus.APPROVED, actual_pay: 5000, paid_total: 3000, reconcile_id: 7 });
    const manager = makeRecordManager(pr);
    manager.update.mockResolvedValue({ affected: 0 });
    mockDataSource.transaction.mockImplementationOnce(runTransactionWith(manager));
    await expect(service.addPaymentRecord(1, { pay_date: '2026-07-09', amount: 2000, slip_url: '/u/slip.png' }, 3))
      .rejects.toThrow(/非已确认状态/);
  });

  // UT-H8-04: markPaid 联动对账单 0 行命中 → 抛错回滚
  it('UT-H8-04 markPaid rolls back when reconciliation sync hits 0 rows', async () => {
    const pr = makePR({ approval_status: PaymentApprovalStatus.APPROVED, reconcile_id: 7 });
    const manager = makeRecordManager(pr);
    manager.update.mockResolvedValue({ affected: 0 });
    mockDataSource.transaction.mockImplementationOnce(runTransactionWith(manager));
    await expect(service.markPaid(1, 'http://example.com/slip.jpg', 99)).rejects.toThrow(/非已确认状态/);
  });

  // UT-L10-01: markPaid 在事务内以悲观锁读取申请（与 addPaymentRecord 互斥）
  it('UT-L10-01 markPaid reads request with pessimistic_write lock inside transaction', async () => {
    const pr = makePR({ approval_status: PaymentApprovalStatus.APPROVED });
    const manager = makeRecordManager(pr);
    mockDataSource.transaction.mockImplementationOnce(runTransactionWith(manager));
    await service.markPaid(1, 'http://example.com/slip.jpg', 99);
    expect(mockDataSource.transaction).toHaveBeenCalled();
    expect(manager.findOne).toHaveBeenCalledWith(PaymentRequest, expect.objectContaining({
      lock: { mode: 'pessimistic_write' },
    }));
  });

  // ===== 2026-09-20 审查 B008：确认付款要留一条实付流水，工厂账单的已付/未付才对得上 =====
  it('B008 markPaid 同步生成一条付款记录：金额=应付−已付、日期=本地今天、水单同申请、备注说明来源', async () => {
    const pr = makePR({ approval_status: PaymentApprovalStatus.APPROVED, actual_pay: 5000, paid_total: 0 });
    const manager = makeRecordManager(pr);
    mockDataSource.transaction.mockImplementationOnce(runTransactionWith(manager));
    await service.markPaid(1, 'http://example.com/slip.jpg', 99);
    const recSave = manager.save.mock.calls.find((c: any[]) => c[0] === PaymentRecord);
    expect(recSave).toBeDefined();
    expect(recSave[1]).toEqual(expect.objectContaining({
      pr_id: 1, amount: 5000, pay_method: 'BANK', slip_url: 'http://example.com/slip.jpg', created_by: 99,
      pay_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    }));
    // 日期是进程本地日历日（todayLocal），不是 UTC——北京 00:00–08:00 确认的付款不能记成昨天
    const d = new Date();
    const local = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    expect(recSave[1].pay_date).toBe(local);
  });

  it('B008 已分批付过 3000 再一次性付清：流水只补差额 2000，不是全额', async () => {
    const pr = makePR({ approval_status: PaymentApprovalStatus.APPROVED, actual_pay: 5000, paid_total: 3000 });
    const manager = makeRecordManager(pr);
    mockDataSource.transaction.mockImplementationOnce(runTransactionWith(manager));
    const res = await service.markPaid(1, '/u/slip.png', 99);
    const recSave = manager.save.mock.calls.find((c: any[]) => c[0] === PaymentRecord);
    expect(recSave[1].amount).toBe(2000);
    expect(+res.paid_total).toBe(5000);
  });

  it('B008 差额为 0（分批已付满）时不补空流水', async () => {
    const pr = makePR({ approval_status: PaymentApprovalStatus.APPROVED, actual_pay: 5000, paid_total: 5000 });
    const manager = makeRecordManager(pr);
    mockDataSource.transaction.mockImplementationOnce(runTransactionWith(manager));
    await service.markPaid(1, '/u/slip.png', 99);
    expect(manager.save.mock.calls.find((c: any[]) => c[0] === PaymentRecord)).toBeUndefined();
  });

  // ===== B057 / B127：分批付款登记的金额与日期 =====
  it('B057 amount 以字符串进来也按数字累计，不做字符串拼接', async () => {
    const pr = makePR({ approval_status: PaymentApprovalStatus.APPROVED, actual_pay: 5000, paid_total: 1000 });
    const manager = makeRecordManager(pr);
    mockDataSource.transaction.mockImplementationOnce(runTransactionWith(manager));
    const res: any = await service.addPaymentRecord(1, { slip_url: '/u/s.png', pay_date: '2026-09-20', amount: '2000' as any }, 3);
    expect(res.paid_total).toBe(3000);          // 而不是 '10002000'
    expect(res.request.paid_total).toBe(3000);
    const recSave = manager.save.mock.calls.find((c: any[]) => c[0] === PaymentRecord);
    expect(recSave[1].amount).toBe(2000);
  });

  it('B127 付款日期不是真实日期（2026-13-45 / 2026-02-30 / 带时间）→ 400，不进事务', async () => {
    for (const bad of ['2026-13-45', '2026-02-30', '2026/09/20', '2026-09-20T00:00:00Z', 'abc']) {
      await expect(service.addPaymentRecord(1, { slip_url: '/u/s.png', pay_date: bad, amount: 100 }, 3))
        .rejects.toThrow(/付款日期格式不正确/);
    }
    expect(mockDataSource.transaction).not.toHaveBeenCalled();
  });

  // UT-L7-01: 无合同费用对账付清后,按款号补标同款式结算单 needs_recalc
  it('UT-L7-01 final payment on NO_CONTRACT reconciliation marks settlement needs_recalc by style_no', async () => {
    const pr = makePR({ approval_status: PaymentApprovalStatus.APPROVED, actual_pay: 5000, paid_total: 3000, reconcile_id: 7 });
    const ncRec = makeRec({ type: ReconcileType.NO_CONTRACT, style_no: 'ST001', total_amount: 5000 });
    const manager = makeRecordManager(pr);
    manager.findOne.mockImplementation((e: any) => Promise.resolve(e === Reconciliation ? ncRec : pr));
    mockDataSource.transaction.mockImplementationOnce(runTransactionWith(manager));
    await service.addPaymentRecord(1, { pay_date: '2026-07-09', amount: 2000, slip_url: '/u/slip.png' }, 3);
    const recalcCall = manager.query.mock.calls.find((c: any[]) => String(c[0]).includes('order_main'));
    expect(recalcCall).toBeDefined();
    expect(recalcCall[1]).toEqual(['ST001']);
  });

  // ——— 工厂账单（2026-08-11 qiao：按工厂拉出该公司所有账单）———
  describe('getFactoryStatement', () => {
    /** 账单三类单据默认都空，各用例只塞自己关心的那一类 */
    const armStatement = (opts: { prs?: any[]; prepays?: any[]; recs?: any[]; records?: any[] } = {}) => {
      mockPrRepo.find.mockResolvedValue(opts.prs ?? []);
      mockPrepayRepo.find.mockResolvedValue(opts.prepays ?? []);
      mockReconcileRepo.find.mockResolvedValue(opts.recs ?? []);
      mockRecordRepo.find.mockResolvedValue(opts.records ?? []);
      // 第一条 query 是查工厂，后面的是补单号/合同号
      mockDataSource.query.mockResolvedValue([{ id: 5, name: '苏州某某制衣有限公司', short_name: '苏州某某' }]);
    };

    it('UT-STMT-01 工厂不存在直接 404，不返回一份空账单让人以为这家没有往来', async () => {
      mockDataSource.query.mockResolvedValue([]);
      await expect(service.getFactoryStatement(999)).rejects.toThrow(NotFoundException);
    });

    it('UT-STMT-02 已驳回的申请明细里照列，但一分钱都不进合计', async () => {
      armStatement({ prs: [
        makePR({ id: 1, amount: 1000, actual_pay: 1000, approval_status: PaymentApprovalStatus.APPROVED }),
        makePR({ id: 2, amount: 9999, actual_pay: 9999, approval_status: PaymentApprovalStatus.REJECTED }),
      ] });
      const st: any = await service.getFactoryStatement(5);
      expect(st.requests).toHaveLength(2);            // 明细不能少行，否则跟系统里的条数对不上
      expect(st.summary.rejected_count).toBe(1);
      expect(st.summary.request_amount).toBe(1000);   // 9999 不算
      expect(st.summary.payable_total).toBe(1000);
    });

    it('UT-STMT-03 应付只算已批准/已付款——草稿和待审批还不构成欠款', async () => {
      armStatement({ prs: [
        makePR({ id: 1, amount: 100, actual_pay: 100, approval_status: PaymentApprovalStatus.DRAFT }),
        makePR({ id: 2, amount: 200, actual_pay: 200, approval_status: PaymentApprovalStatus.PENDING }),
        makePR({ id: 3, amount: 300, actual_pay: 300, approval_status: PaymentApprovalStatus.APPROVED }),
        makePR({ id: 4, amount: 400, actual_pay: 400, approval_status: PaymentApprovalStatus.PAID }),
      ] });
      const st: any = await service.getFactoryStatement(5);
      expect(st.summary.request_amount).toBe(1000);   // 申请金额是全部（未驳回）
      expect(st.summary.payable_total).toBe(700);     // 应付只有 300+400
    });

    it('UT-STMT-04 实付记录一次取回并按 pr_id 归位（不是每张申请查一次）', async () => {
      armStatement({
        prs: [makePR({ id: 1, actual_pay: 5000, approval_status: PaymentApprovalStatus.APPROVED }),
              makePR({ id: 2, actual_pay: 3000, approval_status: PaymentApprovalStatus.APPROVED })],
        records: [
          { id: 1, pr_id: 1, amount: 2000, pay_date: '2026-08-01' },
          { id: 2, pr_id: 1, amount: 1000, pay_date: '2026-08-05' },
          { id: 3, pr_id: 2, amount: 500, pay_date: '2026-08-06' },
        ],
      });
      const st: any = await service.getFactoryStatement(5);
      expect(mockRecordRepo.find).toHaveBeenCalledTimes(1);
      expect(mockRecordRepo.find).toHaveBeenCalledWith(expect.objectContaining({ where: { pr_id: In([1, 2]) } }));
      expect(st.requests[0].records).toHaveLength(2);
      expect(st.requests[0].paid_sum).toBe(3000);
      expect(st.requests[1].paid_sum).toBe(500);
      expect(st.summary.paid_total).toBe(3500);
      expect(st.summary.unpaid_total).toBe(8000 - 3500);
    });

    it('B008 历史「确认付款」没留流水的已付清申请：账单按 paid_total 计已付，不再全额躺在未付里', async () => {
      armStatement({
        prs: [
          makePR({ id: 1, actual_pay: 5000, paid_total: 5000, approval_status: PaymentApprovalStatus.PAID }),   // 老 markPaid：只写 paid_total
          makePR({ id: 2, actual_pay: 3000, paid_total: null, approval_status: PaymentApprovalStatus.PAID }),   // 更早的：连 paid_total 都空 → 按应付
          makePR({ id: 3, actual_pay: 2000, paid_total: 0, approval_status: PaymentApprovalStatus.APPROVED }),  // 已批准未付：仍是 0
        ],
        records: [],
      });
      const st: any = await service.getFactoryStatement(5);
      expect(st.requests[0].paid_sum).toBe(5000);
      expect(st.requests[1].paid_sum).toBe(3000);
      expect(st.requests[2].paid_sum).toBe(0);
      expect(st.summary.paid_total).toBe(8000);
      expect(st.summary.unpaid_total).toBe(2000);
    });

    it('B008 有流水的仍以流水为准（流水与 paid_total 并存时不重复计）', async () => {
      armStatement({
        prs: [makePR({ id: 1, actual_pay: 5000, paid_total: 5000, approval_status: PaymentApprovalStatus.PAID })],
        records: [{ id: 1, pr_id: 1, amount: 3000 }, { id: 2, pr_id: 1, amount: 2000 }],
      });
      const st: any = await service.getFactoryStatement(5);
      expect(st.requests[0].paid_sum).toBe(5000);
      expect(st.summary.paid_total).toBe(5000);
    });

    it('UT-STMT-05 没有一张申请时不查付款记录（别拿空 IN () 去撞 SQL 语法错）', async () => {
      armStatement({ prs: [] });
      await service.getFactoryStatement(5);
      expect(mockRecordRepo.find).not.toHaveBeenCalled();
    });

    it('UT-STMT-06 actual_pay 没落库时回落到 申请金额-冲抵预付，不当成 0', async () => {
      armStatement({ prs: [makePR({ id: 1, amount: 1000, prepay_offset: 300, actual_pay: null, approval_status: PaymentApprovalStatus.APPROVED })] });
      const st: any = await service.getFactoryStatement(5);
      expect(st.summary.payable_total).toBe(700);
    });

    it('UT-STMT-07 区间过滤：datetime 列带时分秒、date 列不带（否则当天的单据整天漏掉）', async () => {
      armStatement();
      await service.getFactoryStatement(5, '2026-08-01', '2026-08-31');
      expect(mockPrRepo.find).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ created_at: Between('2026-08-01 00:00:00', '2026-08-31 23:59:59') }),
      }));
      expect(mockPrepayRepo.find).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ pay_date: Between('2026-08-01', '2026-08-31') }),
      }));
    });

    it('UT-STMT-08 不给区间就是「所有账单」——不能悄悄塞个默认区间把老单据滤掉', async () => {
      armStatement();
      await service.getFactoryStatement(5);
      expect(mockPrRepo.find).toHaveBeenCalledWith({ where: { factory_id: 5, deleted: 0 }, order: { id: 'ASC' } });
      expect(mockPrepayRepo.find).toHaveBeenCalledWith({ where: { factory_id: 5 }, order: { id: 'ASC' } });
    });

    it('UT-STMT-09 预付款汇总给出 金额/已用/余额 三个口径', async () => {
      armStatement({ prepays: [
        makePrepayment({ id: 1, amount: 1000, used_amount: 400, balance: 600 }),
        makePrepayment({ id: 2, amount: 500, used_amount: 500, balance: 0 }),
      ] });
      const st: any = await service.getFactoryStatement(5);
      expect(st.summary).toEqual(expect.objectContaining({
        prepay_count: 2, prepay_amount: 1500, prepay_used: 900, prepay_balance: 600,
      }));
    });
  });


  // ——— #92 非合同付款自行登记/上传发票（King 2026-08-12）———
  describe('付款申请上的发票', () => {
    it('UT-PAY-INV-01 建单时带上发票号与附件', async () => {
      mockPrepayRepo.find.mockResolvedValue([]);
      await service.createPaymentRequest({
        type: ReconcileType.NO_CONTRACT, factory_id: 5, amount: 1000,
        invoice_no: 'INV-2026-001', invoice_url: '/u/a.jpg,/u/b.jpg',
      } as any, 1);
      expect(mockManager.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        invoice_no: 'INV-2026-001', invoice_url: '/u/a.jpg,/u/b.jpg',
      }));
    });

    it('UT-PAY-INV-02 不填发票时存 null，不写空串（列表判空才靠得住）', async () => {
      mockPrepayRepo.find.mockResolvedValue([]);
      await service.createPaymentRequest({ type: ReconcileType.NO_CONTRACT, factory_id: 5, amount: 1000 } as any, 1);
      expect(mockManager.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        invoice_no: null, invoice_url: null,
      }));
    });

    // 改草稿已改为事务内 manager 读写（B009/B010/B011），这里按实体分流
    const armDraft = (pr: any) => {
      mockManager.findOne.mockImplementation((e: any) => Promise.resolve(e === PaymentRequest ? pr : null));
      mockManager.find.mockResolvedValue([]);
    };
    const lastSavedPr = () => mockManager.save.mock.calls.filter((c: any[]) => c[0] === PaymentRequest).at(-1)![1];

    it('UT-PAY-INV-03 改草稿能补票，没传的字段保持原值', async () => {
      armDraft({
        id: 1, approval_status: PaymentApprovalStatus.DRAFT, created_by: 3, factory_id: 5,
        amount: 1000, prepay_offset: 0, invoice_no: null, invoice_url: null, bank_name: '中行',
      });
      // 断言「存进去的是什么」而不是返回值：save 的 mock 会被同文件其它用例改成固定返回，
      // 拿返回值断言会在全量跑时莫名其妙地挂（实测踩过）
      await service.updatePaymentRequest(1, { invoice_no: 'INV-9' } as any, { id: 3, role: UserRole.FINANCE });
      const saved = lastSavedPr();
      expect(saved.invoice_no).toBe('INV-9');
      expect(saved.bank_name).toBe('中行');   // 没传的不动
    });

    it('UT-PAY-SUP-01 主管能改别人建的付款草稿——权限视同管理员，别卡在服务层', async () => {
      armDraft({
        id: 1, approval_status: PaymentApprovalStatus.DRAFT, created_by: 999, factory_id: 5,
        amount: 1000, prepay_offset: 0,
      });
      // 前端按 hasRole(ADMIN) 把「编辑」显示给主管、控制器也放行，服务层再挡就是"按钮点不动"
      await expect(service.updatePaymentRequest(1, { description: 'x' } as any,
        { id: 3, role: UserRole.SUPERVISOR })).resolves.toBeDefined();
    });

    it('UT-PAY-SUP-02 业务仍然只能改自己建的（这条闸门不能被上一条顺手放开）', async () => {
      armDraft({
        id: 1, approval_status: PaymentApprovalStatus.DRAFT, created_by: 999, factory_id: 5,
        amount: 1000, prepay_offset: 0,
      });
      await expect(service.updatePaymentRequest(1, { description: 'x' } as any,
        { id: 3, role: UserRole.BUSINESS })).rejects.toThrow(ForbiddenException);
    });

    it('UT-PAY-INV-04 改草稿时没传发票，原来传过的票不能被清掉', async () => {
      armDraft({
        id: 1, approval_status: PaymentApprovalStatus.DRAFT, created_by: 3, factory_id: 5,
        amount: 1000, prepay_offset: 0, invoice_no: 'INV-旧', invoice_url: '/u/old.jpg',
      });
      await service.updatePaymentRequest(1, { description: '只改了说明' } as any, { id: 3, role: UserRole.FINANCE });
      const saved = lastSavedPr();
      expect(saved.invoice_no).toBe('INV-旧');
      expect(saved.invoice_url).toBe('/u/old.jpg');
    });
  });

  // UT-PAY-PRE-SLIP-01～03（#134 qiao：预付款水单没地方上传）
  it('UT-PAY-PRE-SLIP-01 createPrepayment 带上水单；空串落 null 不存空串', async () => {
    mockManager.save.mockImplementation((_e: any, v: any) => Promise.resolve(v));
    const withSlip: any = await service.createPrepayment({ factory_id: 5, amount: 100, pay_date: '2026-09-11', slip_url: ' /uploads/pre.jpg ' } as any, 1);
    expect(withSlip.slip_url).toBe('/uploads/pre.jpg');
    const noSlip: any = await service.createPrepayment({ factory_id: 5, amount: 100, pay_date: '2026-09-11', slip_url: '' } as any, 1);
    expect(noSlip.slip_url).toBeNull();
  });

  // 2026-10 二期 #135 daisy「申请预付款需要同时能搜不同订单号…几十款一起付」：一笔预付挂多张合同
  describe('#135 一笔预付挂多张合同', () => {
    beforeEach(() => { mockManager.save.mockImplementation((_e: any, v: any) => Promise.resolve(Array.isArray(v) ? v : { ...v, id: v.id ?? 31 })); });
    function withContracts(rows: { id: number; factory_id: number; contract_no: string }[]) {
      mockManager.query.mockImplementation(async (sql) => {
        if (sql.includes('FROM factory WHERE id')) return [{ id: 5 }];
        if (sql.includes('FROM contract WHERE')) return rows.map((r) => ({ ...r, total_amount: 30000, currency: 'CNY' }));
        return [];
      });
    }
    it('挂几张就记几条对应关系；contract_id 取第一张（老页面照旧可读）；重复的只记一次', async () => {
      withContracts([
        { id: 184, factory_id: 5, contract_no: 'HT-20260907-028' }, { id: 189, factory_id: 5, contract_no: 'HT-20260907-033' },
      ]);
      await service.createPrepayment({ factory_id: 5, amount: 16881.41, pay_date: '2026-10-07', contract_ids: [189, 184, 189] } as any, 1);
      expect(mockManager.create).toHaveBeenCalledWith(Prepayment, expect.objectContaining({ contract_id: 189, amount: 16881.41 }));
      const links = mockManager.save.mock.calls.find((c: any[]) => c[0] === PrepaymentContract)![1];
      expect(links.map((l: any) => l.contract_id)).toEqual([189, 184]);
      expect(links.every((l: any) => l.prepayment_id === 31)).toBe(true);
    });
    it('合同不是这家工厂的 / 不存在 → 拒绝，一条都不写', async () => {
      withContracts([{ id: 184, factory_id: 9, contract_no: 'HT-OTHER' }]);
      await expect(service.createPrepayment({ factory_id: 5, amount: 1, pay_date: '2026-10-07', contract_ids: [184] } as any, 1))
        .rejects.toThrow('HT-OTHER 不是这家工厂的');
      withContracts([]);
      await expect(service.createPrepayment({ factory_id: 5, amount: 1, pay_date: '2026-10-07', contract_ids: [77] } as any, 1))
        .rejects.toThrow('合同 #77 不存在');
      expect(mockManager.save).not.toHaveBeenCalled();
    });
    it('只传 contract_id 的老页面：照旧挂一张，也记一条对应关系；都不传就不挂', async () => {
      withContracts([{ id: 184, factory_id: 5, contract_no: 'HT-1' }]);
      await service.createPrepayment({ factory_id: 5, amount: 1, pay_date: '2026-10-07', contract_id: 184 } as any, 1);
      expect(mockManager.save.mock.calls.find((c: any[]) => c[0] === PrepaymentContract)![1]).toHaveLength(1);
      mockManager.save.mockClear();
      await service.createPrepayment({ factory_id: 5, amount: 1, pay_date: '2026-10-07' } as any, 1);
      expect(mockManager.save.mock.calls.find((c: any[]) => c[0] === PrepaymentContract)).toBeUndefined();
    });
    it('列表带出每笔预付挂的全部合同号', async () => {
      mockPrepayRepo.findAndCount.mockResolvedValueOnce([[{ id: 31, factory_id: 5, contract_id: 189 }, { id: 32, factory_id: 5 }], 2]);
      mockDataSource.query.mockImplementation(async (sql: string) => (sql.includes('FROM prepayment_contract')
        ? [{ pid: 31, cid: 189, contract_no: 'HT-033' }, { pid: 31, cid: 184, contract_no: 'HT-028' }] : []));
      const out: any = await service.findPrepayments();
      expect(out.items[0]).toMatchObject({ contract_ids: [189, 184], contract_nos: ['HT-033', 'HT-028'] });
      expect(out.items[1]).toMatchObject({ contract_ids: [], contract_nos: [] });
      mockDataSource.query.mockResolvedValue([]);
    });
  });

  it('UT-PAY-PRE-SLIP-02 attachPrepaySlip 只写 slip_url，金额/余额/日期不动', async () => {
    mockManager.findOne.mockResolvedValueOnce({ id: 9, factory_id: 5, amount: 100, used_amount: 30, balance: 70, pay_date: '2026-09-01', slip_url: null });
    mockManager.find.mockResolvedValueOnce([]);
    const saved: any = await service.attachPrepaySlip(9, '/uploads/pre-new.jpg');
    expect(saved).toMatchObject({ id: 9, amount: 100, used_amount: 30, balance: 70, pay_date: '2026-09-01', slip_url: '/uploads/pre-new.jpg' });
  });

  it('UT-PAY-PRE-SLIP-03 attachPrepaySlip 找不到 → 404；空水单 → 400 且不查库', async () => {
    mockManager.findOne.mockResolvedValueOnce(null);
    await expect(service.attachPrepaySlip(404, '/uploads/x.jpg')).rejects.toThrow(NotFoundException);
    mockManager.findOne.mockClear();
    await expect(service.attachPrepaySlip(9, '  ')).rejects.toThrow(BadRequestException);
    expect(mockManager.findOne).not.toHaveBeenCalled();
  });

  // UT-PAY-PRE-STMT-01～03（#145 daisy：预付款要能传供应商对账单，图片/Excel 都有）
  it('UT-PAY-PRE-STMT-01 createPrepayment 带上对账单附件（多份逗号分隔）；空串落 null', async () => {
    mockManager.save.mockImplementation((_e: any, v: any) => Promise.resolve(v));
    const withDoc: any = await service.createPrepayment({ factory_id: 5, amount: 100, pay_date: '2026-09-20', statement_url: ' /uploads/a.xlsx,/uploads/b.jpg ' } as any, 1);
    expect(withDoc.statement_url).toBe('/uploads/a.xlsx,/uploads/b.jpg');
    const none: any = await service.createPrepayment({ factory_id: 5, amount: 100, pay_date: '2026-09-20', statement_url: '' } as any, 1);
    expect(none.statement_url).toBeNull();
  });

  it('UT-PAY-PRE-STMT-02 attachPrepayStatement 只写附件列，金额/余额/水单不动；传空串可清除', async () => {
    const row = { id: 9, amount: 100, used_amount: 30, balance: 70, slip_url: '/uploads/slip.jpg', statement_url: null };
    mockPrepayRepo.findOne.mockResolvedValueOnce({ ...row });
    const saved: any = await service.attachPrepayStatement(9, '/uploads/duizhang.xlsx');
    expect(mockPrepayRepo.update).toHaveBeenCalledWith(9, { statement_url: '/uploads/duizhang.xlsx' });
    expect(saved).toMatchObject({ id: 9, amount: 100, used_amount: 30, balance: 70, slip_url: '/uploads/slip.jpg', statement_url: '/uploads/duizhang.xlsx' });
    mockPrepayRepo.findOne.mockResolvedValueOnce({ ...row, statement_url: '/uploads/duizhang.xlsx' });
    const cleared: any = await service.attachPrepayStatement(9, '  ');
    expect(cleared.statement_url).toBeNull();
  });

  it('UT-PAY-PRE-STMT-03 attachPrepayStatement 预付款不存在 → 404', async () => {
    mockPrepayRepo.findOne.mockResolvedValueOnce(null);
    await expect(service.attachPrepayStatement(404, '/uploads/x.xlsx')).rejects.toThrow(NotFoundException);
  });

  // UT-PAY-PRE-INV-01～03（2026-10-19 #170 qiao：「预付款上传发票在哪边上传」，老板拍板 A）
  it('UT-PAY-PRE-INV-01 createPrepayment 带上发票号与发票附件（去首尾空格）；空串落 null', async () => {
    mockManager.save.mockImplementation((_e: any, v: any) => Promise.resolve(v));
    const withInv: any = await service.createPrepayment({ factory_id: 5, amount: 100, pay_date: '2026-10-19', invoice_no: ' 26322000000123 ', invoice_url: ' /uploads/i1.pdf,/uploads/i2.jpg ' } as any, 1);
    expect(withInv).toMatchObject({ invoice_no: '26322000000123', invoice_url: '/uploads/i1.pdf,/uploads/i2.jpg', amount: 100, balance: 100 });
    const none: any = await service.createPrepayment({ factory_id: 5, amount: 100, pay_date: '2026-10-19', invoice_no: '', invoice_url: '  ' } as any, 1);
    expect(none.invoice_no).toBeNull();
    expect(none.invoice_url).toBeNull();
  });

  it('UT-PAY-PRE-INV-02 attachPrepayInvoice 只写发票两列，金额/余额/水单/对账单不动；不传不改、空串清除', async () => {
    const row = { id: 9, amount: 100, used_amount: 30, balance: 70, slip_url: '/uploads/slip.jpg', statement_url: '/uploads/dz.xlsx', invoice_no: null, invoice_url: null };
    mockPrepayRepo.findOne.mockResolvedValueOnce({ ...row });
    const saved: any = await service.attachPrepayInvoice(9, { invoice_no: ' 26322000000123 ', invoice_url: '/uploads/i1.pdf' });
    expect(saved).toEqual({ ...row, invoice_no: '26322000000123', invoice_url: '/uploads/i1.pdf' });
    // 只换附件、不传发票号：发票号保持
    mockPrepayRepo.findOne.mockResolvedValueOnce({ ...saved });
    const onlyFile: any = await service.attachPrepayInvoice(9, { invoice_url: '/uploads/i2.pdf' });
    expect(mockPrepayRepo.update).toHaveBeenLastCalledWith(9, { invoice_url: '/uploads/i2.pdf' });
    expect(onlyFile).toMatchObject({ invoice_no: '26322000000123', invoice_url: '/uploads/i2.pdf' });
    // 空串清除
    mockPrepayRepo.findOne.mockResolvedValueOnce({ ...onlyFile });
    const cleared: any = await service.attachPrepayInvoice(9, { invoice_no: '', invoice_url: ' ' });
    expect(cleared.invoice_no).toBeNull();
    expect(cleared.invoice_url).toBeNull();
  });

  it('UT-PAY-PRE-INV-03 attachPrepayInvoice 预付款不存在 → 404', async () => {
    mockPrepayRepo.findOne.mockResolvedValueOnce(null);
    await expect(service.attachPrepayInvoice(404, { invoice_no: 'X' })).rejects.toThrow(NotFoundException);
  });

  // UT-PAY-SLIP-01～05：#130 起业务/船务可传水单；2026-10-12 #166 老板拍板「乙」——已批准的单传水单即按未付余额付清
  const slipSetup = (pr: any) => {
    mockManager.findOne.mockImplementation(byEntity(pr));
    mockManager.save.mockImplementation((_e: any, v: any) => Promise.resolve(v));
    mockManager.update.mockResolvedValue({ affected: 1 });
  };
  const recordSaves = () => mockManager.save.mock.calls.filter((c: any[]) => c[0] === PaymentRecord).map((c: any[]) => c[1]);

  it('UT-PAY-SLIP-01 已批准的单传水单：补一条付款记录（未付余额、今天、这张水单、上传人），整单转已付款，对账单联动已付', async () => {
    slipSetup(makePR({ approval_status: PaymentApprovalStatus.APPROVED, reconcile_id: 33, actual_pay: 5000, paid_total: 0, slip_url: null, paid_by: null }));
    const saved: any = await service.attachSlip(1, '  /uploads/slip-a.jpg ', 8);
    expect(mockManager.findOne).toHaveBeenCalledWith(PaymentRequest, expect.objectContaining({ lock: { mode: 'pessimistic_write' } }));
    const recs = recordSaves();
    expect(recs).toHaveLength(1);
    expect(recs[0]).toMatchObject({ pr_id: 1, amount: 5000, slip_url: '/uploads/slip-a.jpg', created_by: 8, pay_method: 'BANK' });
    expect(recs[0].pay_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(saved).toMatchObject({ approval_status: PaymentApprovalStatus.PAID, paid_total: 5000, paid_by: 8, slip_url: '/uploads/slip-a.jpg', auto_paid: 5000 });
    expect(saved.slip_uploaded_at).toBeInstanceOf(Date);
    expect(mockManager.update).toHaveBeenCalledWith(Reconciliation, { id: 33, status: 'CONFIRMED' }, { status: 'PAID' });
  });

  it('UT-PAY-SLIP-01b 已分批付过一部分：只补剩下的；已付满（状态还在已批准）：不补记录，直接转已付款', async () => {
    slipSetup(makePR({ approval_status: PaymentApprovalStatus.APPROVED, reconcile_id: null, actual_pay: 5000, paid_total: 2000 }));
    await service.attachSlip(1, '/uploads/s.jpg', 8);
    expect(recordSaves().map((r: any) => r.amount)).toEqual([3000]);
    mockManager.save.mockClear();
    slipSetup(makePR({ approval_status: PaymentApprovalStatus.APPROVED, reconcile_id: null, actual_pay: 5000, paid_total: 5000 }));
    const saved: any = await service.attachSlip(1, '/uploads/s.jpg', 8);
    expect(recordSaves()).toHaveLength(0);
    expect(saved).toMatchObject({ approval_status: PaymentApprovalStatus.PAID, paid_total: 5000, auto_paid: 0 });
  });

  it('UT-PAY-SLIP-02 草稿/待审批的申请不能传水单（先走审批），什么都不写', async () => {
    slipSetup(makePR({ approval_status: PaymentApprovalStatus.PENDING }));
    await expect(service.attachSlip(1, '/uploads/slip.jpg', 8)).rejects.toThrow(/批准后才能传水单/);
    expect(mockManager.save).not.toHaveBeenCalled();
  });

  it('UT-PAY-SLIP-03 已付款的单再传只是换水单：不补记录、状态与已付金额不动、不碰对账单', async () => {
    slipSetup(makePR({ approval_status: PaymentApprovalStatus.PAID, reconcile_id: 33, slip_url: '/uploads/old.jpg', paid_total: 5000 }));
    const saved: any = await service.attachSlip(1, '/uploads/new.jpg', 8);
    expect(saved.slip_url).toBe('/uploads/new.jpg');
    expect(saved.approval_status).toBe(PaymentApprovalStatus.PAID);
    expect(saved.paid_total).toBe(5000);
    expect(recordSaves()).toHaveLength(0);
    expect(mockManager.update).not.toHaveBeenCalled();
  });

  it('UT-PAY-SLIP-05 对账单状态已漂移（不是已确认）：付清联动失败，整笔报错回滚', async () => {
    slipSetup(makePR({ approval_status: PaymentApprovalStatus.APPROVED, reconcile_id: 33, actual_pay: 5000, paid_total: 0 }));
    mockManager.update.mockResolvedValue({ affected: 0 });
    await expect(service.attachSlip(1, '/uploads/s.jpg', 8)).rejects.toThrow(/非已确认状态/);
  });

  it('UT-PAY-SLIP-04 attachSlip 空水单直接拒，不查库', async () => {
    await expect(service.attachSlip(1, '   ', 8)).rejects.toThrow(/请先上传水单/);
    expect(mockPrRepo.findOne).not.toHaveBeenCalled();
  });

});

// ── #119 qiao：「用款申请看不到是哪个业务申请的」──
// created_by 一直在存，只是列表接口从没把人名带出来
describe('付款申请列表补出申请人（#119）', () => {
  let svc: PaymentService;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockDataSource.transaction.mockImplementation(runTransactionWith(mockManager));
    const m: TestingModule = await Test.createTestingModule({
      providers: [
        PaymentService,
        { provide: getRepositoryToken(Prepayment), useValue: mockPrepayRepo },
        { provide: getRepositoryToken(PaymentRequest), useValue: mockPrRepo },
        { provide: getRepositoryToken(PaymentRecord), useValue: mockRecordRepo },
        { provide: getRepositoryToken(PaymentRequestLine), useValue: mockLineRepo },
        { provide: getRepositoryToken(Reconciliation), useValue: mockReconcileRepo },
        { provide: NumberingService, useValue: new NumberingService(mockRedis as any) },
        { provide: DataSource, useValue: mockDataSource },
        { provide: REDIS_CLIENT, useValue: mockRedis },
      ],
    }).compile();
    svc = m.get(PaymentService);
  });

  it('UT-PR-NAME-1: 使用档案姓名，未登记时提示维护', async () => {
    mockPrRepo.findAndCount.mockResolvedValue([[{ id: 1, created_by: 9 }, { id: 2, created_by: 10 }], 2]);
    mockDataSource.query.mockImplementation(async (sql: string) =>
      (sql.includes('sys_user') ? [{ id: 9, nm: '姚霜梅' }, { id: 10, nm: null }] : []));
    const r: any = await svc.findPaymentRequests({} as any);
    expect(r.items.map((x: any) => x.created_by_name)).toEqual(['姚霜梅', '姓名待维护']);
  });

  // #151（2026-09-24）：只读详情补齐对账单号/合同号、经办人姓名与付款流水
  it('#151 详情：申请人/提交人/审批人/付款人姓名、对账单号与合同号、付款流水都带出来', async () => {
    mockPrRepo.findOne.mockResolvedValue({ id: 50, created_by: '9', submitted_by: '3', approved_by: '1', paid_by: null, reconcile_id: '30', factory_id: '70', deleted: 0 });
    mockDataSource.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM factory')) return [{ id: 70, nm: '浙江点线面' }];
      if (sql.includes('sys_user')) return [{ id: 9, nm: '姚霜梅' }, { id: 3, nm: '财务' }, { id: 1, nm: '管理员' }];
      if (sql.includes('FROM reconciliation')) return [{ reconcile_no: 'DZ-001', contract_no: 'HT-001' }];
      return [];
    });
    mockRecordRepo.find.mockResolvedValue([{ id: 1, pr_id: 50, amount: '100.0000' }]);
    const d: any = await svc.getPaymentRequestDetail(50);
    expect(d).toMatchObject({
      factory_name: '浙江点线面', created_by_name: '姚霜梅', submitted_by_name: '财务', approved_by_name: '管理员',
      paid_by_name: null, reconcile_no: 'DZ-001', contract_no: 'HT-001',
    });
    expect(d.records).toHaveLength(1);
    mockPrRepo.findOne.mockResolvedValue(null);
    await expect(svc.getPaymentRequestDetail(999)).rejects.toThrow(NotFoundException);
  });

  it('UT-PR-NAME-2: 一次批量查，不按行逐条查账号（列表最多 100 行）', async () => {
    mockPrRepo.findAndCount.mockResolvedValue([
      [{ id: 1, created_by: 9 }, { id: 2, created_by: 9 }, { id: 3, created_by: 10 }], 3]);
    mockDataSource.query.mockImplementation(async (sql: string) =>
      (sql.includes('sys_user') ? [{ id: 9, nm: 'A' }, { id: 10, nm: 'B' }] : []));
    await svc.findPaymentRequests({} as any);
    const userQueries = mockDataSource.query.mock.calls.filter((c: any[]) => String(c[0]).includes('sys_user'));
    expect(userQueries).toHaveLength(1);
    expect(userQueries[0][1][0]).toEqual([9, 10]);   // 去重后只查两个 id
  });

  it('UT-PR-NAME-3: 原申请人档案缺失时显示姓名待维护', async () => {
    mockPrRepo.findAndCount.mockResolvedValue([[{ id: 1, created_by: 999 }], 1]);
    mockDataSource.query.mockResolvedValue([]);
    const r: any = await svc.findPaymentRequests({} as any);
    expect(r.items[0].created_by_name).toBe('姓名待维护');
  });

  it('UT-PR-NAME-4: 没有 created_by 的历史行不炸、给 null', async () => {
    mockPrRepo.findAndCount.mockResolvedValue([[{ id: 1, created_by: null }], 1]);
    mockDataSource.query.mockResolvedValue([]);
    const r: any = await svc.findPaymentRequests({} as any);
    expect(r.items[0].created_by_name).toBeNull();
  });
});
