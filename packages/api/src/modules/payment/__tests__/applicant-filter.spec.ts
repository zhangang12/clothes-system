/**
 * #167 YSM「申请付款中查找，申请人能筛选么」：付款申请列表按申请人（创建人）筛；下拉选项是提过申请的人。
 */
import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { PaymentService } from '../payment.service';
import { Prepayment } from '../prepayment.entity';
import { PaymentRequest } from '../payment-request.entity';
import { PaymentRecord } from '../payment-record.entity';
import { PaymentRequestLine } from '../payment-request-line.entity';
import { Reconciliation } from '../../reconciliation/reconciliation.entity';
import { NumberingService, REDIS_CLIENT } from '../../../common/services/numbering.service';
import { QueryPaymentRequestDto } from '../dto/query-payment-request.dto';
import { PaymentApprovalStatus } from '@i9/types';

const prRepo = { findAndCount: jest.fn(), find: jest.fn(), findOne: jest.fn() };
let dsQuery: jest.Mock;

async function build() {
  const redis = { eval: jest.fn(), incr: jest.fn() };
  const repo = () => ({ find: jest.fn().mockResolvedValue([]), findOne: jest.fn() });
  const mod = await Test.createTestingModule({
    providers: [
      PaymentService,
      { provide: getRepositoryToken(Prepayment), useValue: repo() },
      { provide: getRepositoryToken(PaymentRequest), useValue: prRepo },
      { provide: getRepositoryToken(PaymentRecord), useValue: repo() },
      { provide: getRepositoryToken(PaymentRequestLine), useValue: repo() },
      { provide: getRepositoryToken(Reconciliation), useValue: repo() },
      { provide: NumberingService, useValue: new NumberingService(redis as any) },
      { provide: DataSource, useValue: { query: (...a: any[]) => dsQuery(...a), transaction: jest.fn() } },
      { provide: REDIS_CLIENT, useValue: redis },
    ],
  }).compile();
  return mod.get(PaymentService);
}

beforeEach(() => {
  jest.resetAllMocks();
  prRepo.findAndCount.mockResolvedValue([[], 0]);
  dsQuery = jest.fn().mockResolvedValue([]);
});

describe('#167 按申请人筛', () => {
  it('带 created_by 就按创建人筛；和状态等其它条件一起用；「待审批」的两种口径都带上', async () => {
    const svc = await build();
    await svc.findPaymentRequests({ created_by: 9, factory_id: 5 } as any);
    expect(prRepo.findAndCount.mock.calls[0][0].where).toMatchObject({ deleted: 0, created_by: 9, factory_id: 5 });
    await svc.findPaymentRequests({ created_by: 9, approval_status: PaymentApprovalStatus.PENDING } as any);
    const w = prRepo.findAndCount.mock.calls[1][0].where;
    expect(Array.isArray(w)).toBe(true);
    expect(w.every((v: any) => v.created_by === 9)).toBe(true);
  });

  it('不带就不筛', async () => {
    const svc = await build();
    await svc.findPaymentRequests({} as any);
    expect(prRepo.findAndCount.mock.calls[0][0].where).not.toHaveProperty('created_by');
  });

  it('下拉选项：提过申请的人（id 转数字），按姓名排；没姓名的用账号兜', async () => {
    dsQuery = jest.fn().mockResolvedValue([{ id: '9', name: '姚霜梅' }, { id: '6', name: '金小涵' }, { id: '5', name: '主管' }]);
    const svc = await build();
    const opts = await svc.listApplicants();
    expect(opts.map((o) => o.id).sort()).toEqual([5, 6, 9]);
    expect(opts.every((o) => typeof o.id === 'number')).toBe(true);
    expect(dsQuery.mock.calls[0][0]).toMatch(/COALESCE\(NULLIF\(u\.real_name, ''\), u\.username\)/);
    expect(dsQuery.mock.calls[0][0]).toMatch(/p\.deleted = 0/);
  });
});

describe('#167 DTO', () => {
  const check = async (q: any) => {
    const o = plainToInstance(QueryPaymentRequestDto, q);
    return { o, errs: await validate(o, { whitelist: true, forbidNonWhitelisted: true }) };
  };
  it('下拉清空发的空串不筛也不报错；字符串 id 转数字；0 / 非数字被拦', async () => {
    let r = await check({ created_by: '' });
    expect(r.errs).toEqual([]);
    expect(r.o.created_by).toBeUndefined();
    r = await check({ created_by: '9' });
    expect(r.errs).toEqual([]);
    expect(r.o.created_by).toBe(9);
    expect((await check({ created_by: '0' })).errs.length).toBeGreaterThan(0);
    expect((await check({ created_by: 'abc' })).errs.length).toBeGreaterThan(0);
  });
});
