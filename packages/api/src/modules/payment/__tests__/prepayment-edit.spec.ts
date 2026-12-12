import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { UserRole } from '@i9/types';
import { PaymentService } from '../payment.service';
import { Prepayment } from '../prepayment.entity';
import { PrepaymentContract } from '../prepayment-contract.entity';

describe('PaymentService #220 预付款编辑与删除', () => {
  let service: PaymentService;
  let manager: any;
  let dataSource: any;

  const makePrepay = (overrides: Partial<Prepayment> = {}): Prepayment => ({
    id: 125,
    company_id: 1,
    factory_id: 10,
    contract_id: null as any,
    amount: 76860,
    used_amount: 0,
    balance: 76860,
    pay_date: '2026-12-11' as any,
    remark: '预付30%定金',
    style_no: null as any,
    slip_url: null as any,
    bank_serial_no: null,
    statement_url: null as any,
    invoice_no: null as any,
    invoice_url: null as any,
    allocated_by: null,
    allocated_at: null,
    allocation_note: null,
    created_by: 20,
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides,
  });

  beforeEach(() => {
    manager = {
      findOneBy: jest.fn(),
      findOne: jest.fn(),
      find: jest.fn().mockResolvedValue([]),
      query: jest.fn(),
      create: jest.fn((_e: any, v: any) => v),
      save: jest.fn(async (_e: any, v: any) => v),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    dataSource = {
      transaction: jest.fn(async (...args: any[]) => {
        const fn = typeof args[0] === 'function' ? args[0] : args[1];
        return fn(manager);
      }),
      query: jest.fn(),
    };
    service = new PaymentService(
      {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, dataSource,
    );
  });

  describe('updatePrepayment', () => {
    it('经办人可修改自己的未冲抵预付款（金额、日期、备注、更换工厂），余额同步重算', async () => {
      const p = makePrepay();
      manager.findOneBy.mockResolvedValue(p);
      manager.findOne.mockResolvedValue({ ...p });
      manager.query.mockImplementation(async (sql: string) => {
        if (sql.includes('FROM factory')) return [{ id: 10 }];
        if (sql.includes('prepayment_slip_revision')) return [{ cnt: 0, allocated: 0 }];
        return [];
      });

      const res = await service.updatePrepayment(
        125,
        { factory_id: 11, amount: 50000, pay_date: '2026-12-12', remark: '改为5万', contract_ids: [] },
        { id: 20, role: UserRole.BUSINESS },
      );

      expect(res.factory_id).toBe(11);
      expect(res.amount).toBe(50000);
      expect(res.balance).toBe(50000);
      expect(res.pay_date).toBe('2026-12-12');
      expect(res.remark).toBe('改为5万');
      expect(manager.delete).toHaveBeenCalledWith(PrepaymentContract, { prepayment_id: 125 });
    });

    it('非本人业务员修改他人预付款被 403 拦截；财务/管理员可修改任意', async () => {
      const p = makePrepay({ created_by: 20 });
      manager.findOneBy.mockResolvedValue(p);
      manager.findOne.mockResolvedValue({ ...p });
      manager.query.mockImplementation(async (sql: string) => {
        if (sql.includes('FROM factory')) return [{ id: 10 }];
        if (sql.includes('prepayment_slip_revision')) return [{ cnt: 0, allocated: 0 }];
        return [];
      });

      await expect(
        service.updatePrepayment(125, { remark: '越权' }, { id: 99, role: UserRole.BUSINESS }),
      ).rejects.toThrow(ForbiddenException);

      const res = await service.updatePrepayment(125, { remark: '财务调整' }, { id: 99, role: UserRole.FINANCE });
      expect(res.remark).toBe('财务调整');
    });

    it('已有冲抵时：禁止换工厂、禁止将金额调小至已冲抵金额以下；调大金额时余额正确重算', async () => {
      const p = makePrepay({ amount: 10000, used_amount: 4000, balance: 6000 });
      manager.findOneBy.mockResolvedValue(p);
      manager.findOne.mockImplementation(async () => ({ ...p }));
      manager.query.mockImplementation(async (sql: string) => {
        if (sql.includes('FROM factory')) return [{ id: 10 }];
        if (sql.includes('prepayment_slip_revision')) return [{ cnt: 0, allocated: 0 }];
        return [];
      });

      await expect(
        service.updatePrepayment(125, { factory_id: 12 }, { id: 1, role: UserRole.ADMIN }),
      ).rejects.toThrow(/已有冲抵记录，不能更换工厂/);

      await expect(
        service.updatePrepayment(125, { amount: 3999.99 }, { id: 1, role: UserRole.ADMIN }),
      ).rejects.toThrow(/不能小于已冲抵金额/);

      const updated = await service.updatePrepayment(125, { amount: 12000 }, { id: 1, role: UserRole.ADMIN });
      expect(updated.amount).toBe(12000);
      expect(updated.balance).toBe(8000);
    });

    it('已上传水单时：禁止换工厂、禁止金额小于水单已核对分摊额，且不覆盖 slip_url', async () => {
      const p = makePrepay({ amount: 10000, slip_url: '/api/v1/uploads/file?p=a.png' });
      manager.findOneBy.mockResolvedValue(p);
      manager.findOne.mockImplementation(async () => ({ ...p }));
      manager.query.mockImplementation(async (sql: string) => {
        if (sql.includes('FROM factory')) return [{ id: 10 }];
        if (sql.includes('prepayment_slip_revision')) return [{ cnt: 1, allocated: 6000 }];
        return [];
      });

      await expect(
        service.updatePrepayment(125, { factory_id: 12 }, { id: 1, role: UserRole.ADMIN }),
      ).rejects.toThrow(/已上传水单，不能更换工厂/);

      await expect(
        service.updatePrepayment(125, { amount: 5000 }, { id: 1, role: UserRole.ADMIN }),
      ).rejects.toThrow(/不能小于已核对水单分摊金额/);

      const updated = await service.updatePrepayment(
        125,
        { amount: 8000, slip_url: '' },
        { id: 1, role: UserRole.ADMIN },
      );
      expect(updated.amount).toBe(8000);
      expect(updated.slip_url).toBe('/api/v1/uploads/file?p=a.png');
    });

    it('预付款不存在时抛 NotFoundException', async () => {
      manager.findOneBy.mockResolvedValue(null);
      await expect(
        service.updatePrepayment(999, { remark: 'x' }, { id: 1, role: UserRole.ADMIN }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('deletePrepayment', () => {
    it('未冲抵且未传水单时可删除（连同合同分摊行一并删除）', async () => {
      const p = makePrepay();
      manager.findOneBy.mockResolvedValue(p);
      manager.findOne.mockResolvedValue(p);
      manager.query.mockImplementation(async (sql: string) => {
        if (sql.includes('FROM factory')) return [{ id: 10 }];
        if (sql.includes('prepayment_slip_revision')) return [{ cnt: 0 }];
        return [];
      });

      const res = await service.deletePrepayment(125, { id: 20, role: UserRole.BUSINESS });
      expect(res).toEqual({ deleted: true, id: 125 });
      expect(manager.delete).toHaveBeenCalledWith(PrepaymentContract, { prepayment_id: 125 });
      expect(manager.delete).toHaveBeenCalledWith(Prepayment, { id: 125 });
    });

    it('已有冲抵或已上传水单时禁止删除', async () => {
      const used = makePrepay({ used_amount: 100 });
      manager.findOneBy.mockResolvedValue(used);
      manager.findOne.mockResolvedValue(used);
      manager.query.mockResolvedValue([{ id: 10 }]);
      await expect(service.deletePrepayment(125, { id: 1, role: UserRole.ADMIN })).rejects.toThrow(BadRequestException);

      const slipped = makePrepay({ slip_url: '/u/a.png' });
      manager.findOneBy.mockResolvedValue(slipped);
      manager.findOne.mockResolvedValue(slipped);
      manager.query.mockImplementation(async (sql: string) => (sql.includes('FROM factory') ? [{ id: 10 }] : [{ cnt: 0 }]));
      await expect(service.deletePrepayment(125, { id: 1, role: UserRole.ADMIN })).rejects.toThrow(/已上传水单，不能删除/);
    });

    it('非本人业务员删除他人预付款被 403 拦截', async () => {
      const p = makePrepay({ created_by: 20 });
      manager.findOneBy.mockResolvedValue(p);
      await expect(service.deletePrepayment(125, { id: 99, role: UserRole.BUSINESS })).rejects.toThrow(ForbiddenException);
    });
  });
});
