import 'reflect-metadata';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { PaymentService } from '../payment.service';
import { Prepayment } from '../prepayment.entity';
import { PaymentRequest } from '../payment-request.entity';
import { PaymentRecord } from '../payment-record.entity';
import { PaymentRequestLine, PrLineStatus } from '../payment-request-line.entity';
import { Reconciliation, ReconciliationStatus } from '../../reconciliation/reconciliation.entity';
import { NumberingService, REDIS_CLIENT } from '../../../common/services/numbering.service';
import { PaymentApprovalStatus, ReconcileType } from '@i9/types';

// #214 银行水单流水号（bank_serial_no）：创建/编辑/分批付款/挂水单/标记付款/预付款全链路落库，
// 且不得破坏预付款水单 revision 留痕流程（这里用真实 savePrepaymentSlip 断 insert 只发生一次）。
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
const mockReconcileRepo = { update: jest.fn(), find: jest.fn().mockResolvedValue([]) };
const mockRedis = { eval: jest.fn().mockResolvedValue(1), incr: jest.fn().mockResolvedValue(1) };
const mockLineRepo = { find: jest.fn().mockResolvedValue([]), update: jest.fn().mockResolvedValue({ affected: 1 }) };
const mockManager: any = {
  insert: jest.fn().mockResolvedValue({ identifiers: [] }),
  findOne: jest.fn().mockResolvedValue(null),
  find: jest.fn().mockResolvedValue([]),
  create: jest.fn().mockImplementation((_e: any, v: any) => v),
  save: jest.fn().mockImplementation((v: any) => Promise.resolve(v)),
  update: jest.fn().mockResolvedValue({ affected: 1 }),
  count: jest.fn().mockResolvedValue(1),
  query: jest.fn().mockImplementation(async (sql: string, args: any[]) =>
    sql.includes('SELECT id FROM factory WHERE id = ? FOR UPDATE') ? [{ id: args[0] }] : []),
};
const runTransactionWith = (manager: any) => (isolationOrWork: any, work?: any) => (work ?? isolationOrWork)(manager);
const mockDataSource = {
  query: jest.fn().mockResolvedValue([]),
  transaction: jest.fn().mockImplementation(runTransactionWith(mockManager)),
};

describe('PaymentService #214 银行水单流水号 bank_serial_no', () => {
  let service: PaymentService;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockManager.findOne.mockResolvedValue(null);
    mockManager.find.mockResolvedValue([]);
    mockManager.create.mockImplementation((_e: any, v: any) => v);
    mockManager.save.mockImplementation((v: any) => Promise.resolve(v));
    mockManager.insert.mockResolvedValue({ identifiers: [] });
    mockManager.query.mockImplementation(async (sql: string, args: any[]) =>
      sql.includes('SELECT id FROM factory WHERE id = ? FOR UPDATE') ? [{ id: args[0] }] : []);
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

  const draft = (overrides: any = {}) => ({
    id: 1, type: ReconcileType.NO_CONTRACT, factory_id: 5, amount: 5000, actual_pay: 5000,
    prepay_offset: 0, paid_total: 0, approval_status: PaymentApprovalStatus.DRAFT, deleted: 0, ...overrides,
  });

  it('创建预付款：流水号 trim 后落库，空串落 NULL', async () => {
    await service.createPrepayment({ factory_id: 5, amount: 1000, pay_date: '2026-12-08', bank_serial_no: '  NJ202612080001  ' } as any, 9);
    expect(mockManager.save.mock.calls[0][1]).toMatchObject({ bank_serial_no: 'NJ202612080001' });
    mockManager.save.mockClear();
    await service.createPrepayment({ factory_id: 5, amount: 1000, pay_date: '2026-12-08', bank_serial_no: '' } as any, 9);
    expect(mockManager.save.mock.calls[0][1]).toMatchObject({ bank_serial_no: null });
  });

  it('创建付款申请：草稿可带流水号；编辑草稿可改/清空', async () => {
    await service.createPaymentRequest({ type: ReconcileType.NO_CONTRACT, factory_id: 5, amount: 100, bank_serial_no: 'SN001' } as any, 9);
    expect(mockManager.save.mock.calls[0][0]).toMatchObject({ bank_serial_no: 'SN001' }); // save(pr) 单参

    mockManager.save.mockClear();
    mockManager.findOne.mockResolvedValue(draft());
    await service.updatePaymentRequest(1, { bank_serial_no: 'SN002' } as any, { id: 9, role: 'ADMIN' });
    expect(mockManager.save.mock.calls[0][1]).toMatchObject({ bank_serial_no: 'SN002' });
    mockManager.save.mockClear();
    mockManager.findOne.mockResolvedValue(draft({ bank_serial_no: 'SN002' }));
    await service.updatePaymentRequest(1, { bank_serial_no: '' } as any, { id: 9, role: 'ADMIN' });
    expect(mockManager.save.mock.calls[0][1]).toMatchObject({ bank_serial_no: null });
  });

  it('分批付款登记：流水号写进该笔 payment_record；付清时同步到单头', async () => {
    mockManager.findOne.mockResolvedValue(draft({ approval_status: PaymentApprovalStatus.APPROVED, actual_pay: 5000 }));
    await service.addPaymentRecord(1, {
      pay_method: 'BANK', pay_date: '2026-12-08', amount: 5000, slip_url: '/u/slip.png', bank_serial_no: ' SN-PAY-1 ',
    } as any, 9);
    const record = mockManager.save.mock.calls.find(([e]: any[]) => e === PaymentRecord)?.[1];
    expect(record).toMatchObject({ bank_serial_no: 'SN-PAY-1' });
    const savedPr = mockManager.save.mock.calls.find(([e]: any[]) => e === PaymentRequest)?.[1];
    expect(savedPr).toMatchObject({ bank_serial_no: 'SN-PAY-1', approval_status: PaymentApprovalStatus.PAID });
  });

  it('挂水单 / 标记已付款：流水号落单头，自动补的付款记录也带上', async () => {
    mockManager.findOne.mockResolvedValue(draft({ approval_status: PaymentApprovalStatus.APPROVED }));
    await service.attachSlip(1, '/u/s1.png', 9, 'SN-A');
    expect(mockManager.save.mock.calls.find(([e]: any[]) => e === PaymentRequest)?.[1]).toMatchObject({ bank_serial_no: 'SN-A' });
    expect(mockManager.save.mock.calls.find(([e]: any[]) => e === PaymentRecord)?.[1]).toMatchObject({ bank_serial_no: 'SN-A' });

    jest.clearAllMocks();
    mockManager.findOne.mockResolvedValue(draft({ approval_status: PaymentApprovalStatus.APPROVED }));
    mockManager.save.mockImplementation((v: any) => Promise.resolve(v));
    await service.markPaid(1, '/u/s2.png', 9, 'SN-B');
    expect(mockManager.save.mock.calls.find(([e]: any[]) => e === PaymentRequest)?.[1]).toMatchObject({ bank_serial_no: 'SN-B', approval_status: PaymentApprovalStatus.PAID });
    expect(mockManager.save.mock.calls.find(([e]: any[]) => e === PaymentRecord)?.[1]).toMatchObject({ bank_serial_no: 'SN-B' });
  });

  it('预付款挂水单：流水号写主表，revision 明细流程不变（只 insert 一条 revision）', async () => {
    mockManager.findOne.mockResolvedValue({
      id: 3, company_id: 2, factory_id: 5, amount: 1000, used_amount: 0, balance: 1000, slip_url: null,
    });
    const saved = await service.attachPrepaySlip(3, '/u/prepay.png', 9, 'SN-PRE');
    expect(mockPrepayRepo.update).toHaveBeenCalledWith(3, { bank_serial_no: 'SN-PRE' });
    expect(saved).toMatchObject({ bank_serial_no: 'SN-PRE' });
    expect(mockManager.insert).toHaveBeenCalledTimes(1);
    const revision = mockManager.insert.mock.calls[0][1];
    expect(revision).toMatchObject({ slip_key: 'primary', revision: 1, slip_url: '/u/prepay.png' });
    expect(revision).not.toHaveProperty('bank_serial_no'); // 流水号只记主表，不动 revision 明细结构
  });

  it('预付款挂水单不传流水号 → 不动主表 bank_serial_no（换原件不误清）', async () => {
    mockManager.findOne.mockResolvedValue({
      id: 3, company_id: 2, factory_id: 5, amount: 1000, used_amount: 0, balance: 1000, bank_serial_no: 'OLD',
    });
    await service.attachPrepaySlip(3, '/u/prepay2.png', 9);
    expect(mockPrepayRepo.update).not.toHaveBeenCalled();
  });
});
