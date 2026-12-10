import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { PaymentService } from '../payment.service';
import { Prepayment } from '../prepayment.entity';
import { PaymentRequest } from '../payment-request.entity';
import { PaymentRecord } from '../payment-record.entity';
import { PaymentRequestLine } from '../payment-request-line.entity';
import { Reconciliation } from '../../reconciliation/reconciliation.entity';
import { NumberingService } from '../../../common/services/numbering.service';
import { withCompany } from '../../../common/company-scope';

const emptyRepo = () => ({
  find: jest.fn().mockResolvedValue([]),
  findOne: jest.fn(),
  save: jest.fn(),
  create: jest.fn((v: any) => v),
  update: jest.fn().mockResolvedValue({ affected: 1 }),
  findAndCount: jest.fn().mockResolvedValue([[], 0]),
});
const dataSource = { query: jest.fn().mockResolvedValue([]), transaction: jest.fn() };

describe('#210 付款申请预付款余额拆解', () => {
  let service: PaymentService;

  beforeEach(async () => {
    jest.clearAllMocks();
    dataSource.query.mockResolvedValue([]);
    const module = await Test.createTestingModule({
      providers: [
        PaymentService,
        { provide: getRepositoryToken(Prepayment), useValue: emptyRepo() },
        { provide: getRepositoryToken(PaymentRequest), useValue: emptyRepo() },
        { provide: getRepositoryToken(PaymentRecord), useValue: emptyRepo() },
        { provide: getRepositoryToken(PaymentRequestLine), useValue: emptyRepo() },
        { provide: getRepositoryToken(Reconciliation), useValue: emptyRepo() },
        { provide: NumberingService, useValue: new NumberingService({} as any) },
        { provide: DataSource, useValue: dataSource },
      ],
    }).compile();
    service = module.get(PaymentService);
  });

  function mockBreakdown(prepays: any[], links: any[], contracts: any[]) {
    dataSource.query.mockImplementation(async (sql: any) => {
      const text = String(sql);
      if (text.includes('FROM prepayment_contract l')) return links;
      if (text.includes('FROM prepayment p')) return prepays;
      if (text.includes('FROM contract c')) return contracts;
      return [];
    });
  }

  it('工厂跨合同余额与单合同估算：两笔合计 124520，其中 HT-20260901-002 关联 86000', async () => {
    mockBreakdown(
      [
        { id: 9, pay_date: '2026-09-04', amount: '86000.0000', used_amount: '0.0000', balance: '86000.0000', contract_id: 127, remark: '50%定金，尾款发货后2个月付' },
        { id: 5, pay_date: '2026-08-31', amount: '38520.0000', used_amount: '0.0000', balance: '38520.0000', contract_id: null, remark: null },
      ],
      [],
      [{ id: 127, contract_no: 'HT-20260901-002' }],
    );
    const report = await service.getPrepayBalanceBreakdown(66, 127);
    expect(report.factory_balance).toBe(124520);
    expect(report.open_count).toBe(2);
    expect(report.contract_balance).toBe(86000);
    expect(report.items).toEqual([
      expect.objectContaining({ id: 9, pay_date: '2026-09-04', balance: 86000, contract_nos: ['HT-20260901-002'], is_multi_contract: false }),
      expect.objectContaining({ id: 5, pay_date: '2026-08-31', balance: 38520, contract_nos: [], is_multi_contract: false }),
    ]);
  });

  it('多合同分摊：只计该合同的 allocated_amount，并标 is_multi_contract', async () => {
    mockBreakdown(
      [{ id: 12, pay_date: '2026-10-01', amount: '100.0000', used_amount: '0.0000', balance: '100.0000', contract_id: null, remark: null }],
      [
        { prepayment_id: 12, contract_id: 1, allocated_amount: '60.0000' },
        { prepayment_id: 12, contract_id: 2, allocated_amount: '40.0000' },
      ],
      [{ id: 1, contract_no: 'HT-A' }, { id: 2, contract_no: 'HT-B' }],
    );
    const report = await service.getPrepayBalanceBreakdown(66, 2);
    expect(report.factory_balance).toBe(100);
    expect(report.contract_balance).toBe(40);
    expect(report.items[0]).toMatchObject({ contract_nos: ['HT-A', 'HT-B'], is_multi_contract: true });
    const all = await service.getPrepayBalanceBreakdown(66);
    expect(all.contract_balance).toBeNull();
  });

  it('多合同但 allocated_amount 待核（null）时按余额上限估算', async () => {
    mockBreakdown(
      [{ id: 13, pay_date: '2026-10-02', amount: '80.0000', used_amount: '0.0000', balance: '80.0000', contract_id: null, remark: null }],
      [
        { prepayment_id: 13, contract_id: 1, allocated_amount: null },
        { prepayment_id: 13, contract_id: 2, allocated_amount: null },
      ],
      [{ id: 1, contract_no: 'HT-A' }, { id: 2, contract_no: 'HT-B' }],
    );
    expect((await service.getPrepayBalanceBreakdown(66, 1)).contract_balance).toBe(80);
  });

  it('按万分位累加无浮点尾差；companyWhere 进入 SQL', async () => {
    mockBreakdown(
      [
        { id: 21, pay_date: '2026-01-01', amount: '0.7000', used_amount: '0.0000', balance: '0.7000', contract_id: null, remark: null },
        { id: 22, pay_date: '2026-01-02', amount: '0.1000', used_amount: '0.0000', balance: '0.1000', contract_id: null, remark: null },
      ],
      [],
      [],
    );
    const report = await withCompany(7, () => service.getPrepayBalanceBreakdown(66));
    expect(report.factory_balance).toBe(0.8);
    expect(dataSource.query.mock.calls[0][0]).toContain('p.company_id = 7');
  });

  it('没有未冲抵预付款时返回零值，且不查合同明细', async () => {
    mockBreakdown([], [], []);
    const report = await service.getPrepayBalanceBreakdown(66, 127);
    expect(report).toEqual({ factory_balance: 0, open_count: 0, contract_balance: 0, items: [] });
  });
});
