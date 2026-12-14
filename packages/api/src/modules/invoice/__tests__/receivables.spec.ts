import { FileService } from '../../../common/services/file.service';
/**
 * #76 E 出口发票挂客户 + 按客户应收；F 收汇增删 / 建票 / 删票后重算订单「已结清」。
 */
import { UserRole } from '@i9/types';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ExportInvoiceService } from '../export-invoice.service';
import { ExportInvoice } from '../export-invoice.entity';
import { ExportInvoiceItem } from '../export-invoice-item.entity';
import { InvoiceReceipt } from '../invoice-receipt.entity';

const repo = { findOne: jest.fn(), find: jest.fn(), findAndCount: jest.fn(), save: jest.fn(), count: jest.fn() };
const itemRepo = { find: jest.fn() };
const receiptRepo = { find: jest.fn(), count: jest.fn() };
let dsQuery: jest.Mock;
let manager: any;

async function build() {
  const mod = await Test.createTestingModule({
    providers: [
      ExportInvoiceService,
      { provide: FileService, useValue: {} },
      { provide: getRepositoryToken(ExportInvoice), useValue: repo },
      { provide: getRepositoryToken(ExportInvoiceItem), useValue: itemRepo },
      { provide: getRepositoryToken(InvoiceReceipt), useValue: receiptRepo },
      { provide: DataSource, useValue: { query: (...a: any[]) => dsQuery(...a), transaction: (cb: any) => cb(manager) } },
    ],
  }).compile();
  return mod.get(ExportInvoiceService);
}
const settledSql = (calls: any[][]) => calls.filter((c) => /UPDATE order_main SET settled_at/.test(c[0]) || /FROM settlement WHERE deleted = 0/.test(c[0]));

beforeEach(() => {
  jest.resetAllMocks();
  repo.findOne.mockResolvedValue(null);
  manager = {
    create: jest.fn((_e: any, v: any) => v),
    save: jest.fn(async (_e: any, v: any) => (Array.isArray(v) ? v : { id: 11, ...v })),
    findOne: jest.fn(), find: jest.fn().mockResolvedValue([]), delete: jest.fn(),
    count: jest.fn().mockResolvedValue(0),
    query: jest.fn((...args: any[]) => dsQuery(...args)),
  };
});

describe('#76 E 出口发票的客户', () => {
  const items = [{ order_id: 7, style_no: 'A1', amount: 600 }, { order_id: 8, style_no: 'B2', amount: 400 }];

  it('没选客户：款项行订单都属于同一家 → 带出客户，抬头空着用英文全称补', async () => {
    dsQuery = jest.fn(async (sql: string) => {
      if (sql.includes('SELECT DISTINCT customer_id FROM order_main')) return [{ customer_id: '21' }];
      if (sql.includes('FROM customer WHERE id')) return [{ id: '21', name: 'BDS', legal_name: 'BDS TRADE LIMITED' }];
      return [];
    });
    const svc = await build();
    await svc.create({ invoice_no: 'INV-1', items } as any, 1);
    const saved = manager.save.mock.calls[0][1];
    expect(saved).toMatchObject({ customer_id: 21, customer_name: 'BDS TRADE LIMITED', total_amount: 1000 });
    expect(dsQuery.mock.calls[0][1]).toEqual([7, 8]);
  });

  it('款项行订单跨了两家：不猜，客户留空、抬头照填的', async () => {
    dsQuery = jest.fn(async (sql: string) => {
      if (sql.includes('DISTINCT customer_id')) return [{ customer_id: 21 }, { customer_id: 22 }];
      if (sql.includes('FROM customer WHERE id')) return [{ id: 21, name: 'BDS', legal_name: 'BDS TRADE LIMITED' }]; // 真去查了就会挂上 21
      return [];
    });
    const svc = await build();
    await svc.create({ invoice_no: 'INV-2', customer_name: '  MIXED  ', items } as any, 1);
    expect(manager.save.mock.calls[0][1]).toMatchObject({ customer_id: null, customer_name: 'MIXED' });
  });

  it('选了客户：用选的（不看订单）；抬头填了就不覆盖；选的客户不存在 400、不建票', async () => {
    dsQuery = jest.fn(async (sql: string) => (sql.includes('FROM customer WHERE id') ? [{ id: 30, name: 'TARCO', legal_name: null }] : [{ customer_id: 21 }]));
    const svc = await build();
    await svc.create({ invoice_no: 'INV-3', customer_id: 30, customer_name: 'TARCO S.A.', items } as any, 1);
    expect(manager.save.mock.calls[0][1]).toMatchObject({ customer_id: 30, customer_name: 'TARCO S.A.' });
    expect(dsQuery.mock.calls.some((c) => /DISTINCT customer_id/.test(c[0]))).toBe(false);
    manager.save.mockClear();
    dsQuery = jest.fn(async () => []);
    await expect(svc.create({ invoice_no: 'INV-4', customer_id: 99, items } as any, 1)).rejects.toThrow(/客户 #99 不存在/);
    expect(manager.save).not.toHaveBeenCalled();
  });

  it('建票后重算这几张订单的「已结清」（多开一张未收汇的发票就不再结清）', async () => {
    dsQuery = jest.fn(async () => []);
    const svc = await build();
    await svc.create({ invoice_no: 'INV-5', items } as any, 1);
    const st = manager.query.mock.calls.find((c: any[]) => /FROM settlement WHERE deleted = 0/.test(c[0]));
    expect(st[1]).toEqual([7, 8]);
  });

  it('填了抬头客户但没选客户：按抬头客户精确匹配档案；未命中保持 customer_id=null，绝不把订单中间商硬塞进去', async () => {
    dsQuery = jest.fn(async (sql: string) => {
      if (sql.includes('LOWER(TRIM(name))')) return [];
      if (sql.includes('DISTINCT customer_id')) return [{ customer_id: 21 }]; // 若误查订单就会把中间商 21 挂进去
      return [];
    });
    const svc = await build();
    await svc.create({ invoice_no: 'INV-2B', customer_name: '  FASHION BUSINESS COMERCIO DE ROUPAS LTDA  ', items } as any, 1);
    expect(manager.save.mock.calls[0][1]).toMatchObject({
      customer_id: null,
      customer_name: 'FASHION BUSINESS COMERCIO DE ROUPAS LTDA',
    });
    expect(dsQuery.mock.calls.some((c) => /DISTINCT customer_id/.test(c[0]))).toBe(false);
  });

  it('列表按抬头客户精确筛选（customer_name）', async () => {
    dsQuery = jest.fn(async (sql: string) => {
      if (sql.includes('LOWER(TRIM(customer_name))')) return [{ id: 23 }, { id: 24 }];
      return [];
    });
    repo.findAndCount.mockResolvedValue([[], 0]);
    const svc = await build();
    await svc.findAll(1, 20, undefined, undefined, undefined, 'FASHION BUSINESS COMERCIO DE ROUPAS LTDA');
    expect(repo.findAndCount.mock.calls[0][0].where.id).toMatchObject({ _type: 'in', _value: [23, 24] });
  });

  it('列表按客户筛', async () => {
    dsQuery = jest.fn();
    repo.findAndCount.mockResolvedValue([[], 0]);
    const svc = await build();
    await svc.findAll(1, 20, undefined, undefined, 21);
    expect(repo.findAndCount.mock.calls[0][0].where).toMatchObject({ deleted: 0, customer_id: 21 });
  });
});

describe('#76 E 按客户应收', () => {
  it('同一回单分两票扣息，实收保留净额，客户余额仅保留无收汇的一票', async () => {
    dsQuery = jest.fn(async () => [
      { total_amount: '26580.40', received: '25756.79', confirmed_fee: '823.61', currency: 'USD', customer_id: 21 },
      { total_amount: '61856.75', received: '59940.09', confirmed_fee: '1916.66', currency: 'USD', customer_id: 21 },
      { total_amount: '17920.00', received: '0', confirmed_fee: '0', currency: 'USD', customer_id: 21 },
    ]);
    const svc = await build();
    expect((await svc.receivables())[0]).toMatchObject({
      received: 85696.88, confirmed_fee: 2740.27, outstanding: 17920, open_count: 1,
    });
  });

  it('按客户应收与抬头客户保持一致：抬头非空时以抬头客户归组（不被中间商 customer_id 覆盖）；抬头为空兜底档案名/未填客户；币种分开', async () => {
    dsQuery = jest.fn(async () => [
      // 同一抬头客户（忽略大小写与首尾空格）归为一组，即使 customer_id 挂了中间商 DATEX
      { id: 1, invoice_date: '2026-09-01', currency: 'USD', total_amount: '1000.0000', customer_id: '10', customer_name: 'FASHION BUSINESS COMERCIO DE ROUPAS LTDA', cust_name: 'DATEX INTERNATIONAL LIMITED', received: '1000.0000' },
      // 真库里 mysql2 把 DATE 列给成 Date 对象（本地零点）
      { id: 2, invoice_date: new Date(2026, 7, 15), currency: 'USD', total_amount: '2000', customer_id: 10, customer_name: ' fashion business comercio de roupas ltda ', cust_name: 'DATEX INTERNATIONAL LIMITED', received: '500' },
      // 抬头为空时兜底 customer_id 档案名
      { id: 3, invoice_date: '2026-09-20', currency: 'USD', total_amount: '300', customer_id: 21, customer_name: null, cust_name: 'BDS', received: '0' },
      { id: 4, invoice_date: null, currency: 'EUR', total_amount: '100', customer_id: 21, customer_name: null, cust_name: 'BDS', received: '0' },
      { id: 5, invoice_date: '2026-07-01', currency: 'USD', total_amount: '50', customer_id: null, customer_name: 'SALPIMAR S.A.', cust_name: null, received: '0' },
      { id: 6, invoice_date: '2026-07-02', currency: 'USD', total_amount: '70', customer_id: null, customer_name: '  ', cust_name: null, received: '70' },
      { id: 7, invoice_date: '2026-06-01', currency: 'USD', total_amount: '30', customer_id: null, customer_name: null, cust_name: null, received: '29.995' }, // 差半分算收齐
    ]);
    const svc = await build();
    const rows = await svc.receivables();
    expect(rows.map((r: any) => [r.customer, r.currency, r.invoice_count, r.invoiced, r.received, r.outstanding, r.open_count, r.oldest_open_date])).toEqual([
      ['FASHION BUSINESS COMERCIO DE ROUPAS LTDA', 'USD', 2, 3000, 1500, 1500, 1, '2026-08-15'],
      ['BDS', 'USD', 1, 300, 0, 300, 1, '2026-09-20'],
      ['BDS', 'EUR', 1, 100, 0, 100, 1, null],
      ['SALPIMAR S.A.', 'USD', 1, 50, 0, 50, 1, '2026-07-01'],
      ['未填客户', 'USD', 2, 100, 99.995, 0.005, 0, null],
    ]);
    expect(rows[0].customer_name).toBe('FASHION BUSINESS COMERCIO DE ROUPAS LTDA');
    expect(rows[0].customer_id).toBeNull();
    expect(rows[1].customer_id).toBe(21);
    expect(rows[1].customer_name).toBeNull();
    expect(rows[4].customer_name).toBe('__EMPTY__');
    expect(dsQuery.mock.calls[0][0]).toMatch(/WHERE e\.deleted = 0/);
  });
});

describe('#76 F 收汇增删、删票后重算已结清', () => {
  it('登记收汇：查这张发票的订单并重算；删收汇同样', async () => {
    dsQuery = jest.fn(async () => []);
    manager.findOne.mockResolvedValue({ id: 1, total_amount: 1000, deleted: 0 });
    manager.query.mockImplementation(async (sql: string) => (sql.includes('SELECT DISTINCT order_id') ? [{ order_id: 7 }] : []));
    const svc = await build();
    await svc.addReceipt(1, { amount: 1000, receipt_date: '2026-10-01' } as any);
    expect(settledSql(manager.query.mock.calls).length).toBeGreaterThan(0);
    manager.query.mockClear();
    manager.findOne.mockResolvedValue({ id: 5, invoice_id: 1, amount: 1000 });
    await svc.removeReceipt(1, 5);
    expect(settledSql(manager.query.mock.calls).some((c) => /settled_at = NULL/.test(c[0]) || /FROM settlement/.test(c[0]))).toBe(true);
  });

  it('删发票（没收汇的）后重算', async () => {
    manager.findOne.mockResolvedValue({ id: 3, invoice_no: 'INV-3', deleted: 0 });
    receiptRepo.count.mockResolvedValue(0);
    dsQuery = jest.fn(async (sql: string) => (sql.includes('SELECT DISTINCT order_id') ? [{ order_id: 9 }] : []));
    const svc = await build();
    manager.find.mockResolvedValue([{id:1, invoice_id:3,order_id:9}]);
    await svc.remove(3, {id:99, role:UserRole.ADMIN});
    expect(dsQuery.mock.calls.some((c) => /FROM settlement WHERE deleted = 0/.test(c[0]) && c[1][0] === 9)).toBe(true);
  });
});
