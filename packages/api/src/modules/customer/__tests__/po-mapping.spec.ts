/**
 * #76 qiao「上传 PO-客人源文件（每个客人的 PO 版本都不相同）」：第一次导入时人工指定列对应，系统按客户记住。
 * 存表头文字；只收认识的字段；long 要款号/尺码/数量，wide 要款号 + 至少一个尺码列头；机密客户看不见就 404。
 */
import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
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
import { SavePoMappingDto } from '../dto/po-mapping.dto';
import { CreateCustomerDto } from '../dto/create-customer.dto';
import { UpdateCustomerDto } from '../dto/update-customer.dto';

const repo = { findOne: jest.fn(), find: jest.fn(), update: jest.fn() };
const grantRepo = { find: jest.fn(), findOne: jest.fn() };
const sub = () => ({ find: jest.fn().mockResolvedValue([]) });

async function build() {
  const mod = await Test.createTestingModule({
    providers: [
      CustomerService, NumberingService,
      { provide: getRepositoryToken(Customer), useValue: repo },
      { provide: getRepositoryToken(CustomerGrant), useValue: grantRepo },
      { provide: getRepositoryToken(CustomerContact), useValue: sub() },
      { provide: getRepositoryToken(CustomerBank), useValue: sub() },
      { provide: getRepositoryToken(CustomerExpress), useValue: sub() },
      { provide: getRepositoryToken(OrderMain), useValue: {} },
      { provide: getRepositoryToken(Quotation), useValue: {} },
      { provide: getRepositoryToken(SampleGarment), useValue: {} },
      { provide: DataSource, useValue: {} },
      { provide: REDIS_CLIENT, useValue: {} },
    ],
  }).compile();
  return mod.get(CustomerService);
}
const admin = { id: 1, role: 'ADMIN' };
const biz = { id: 9, role: 'BUSINESS' };

describe('#76 客人 PO 列对应：记住 / 读取', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    repo.findOne.mockResolvedValue({ id: 5 });
    repo.find.mockResolvedValue([]);
    repo.update.mockResolvedValue({ affected: 1 });
    grantRepo.find.mockResolvedValue([]);
  });

  it('long：去空白、丢空值，只存认识的字段，带上保存时间与保存人', async () => {
    const svc = await build();
    const res = await svc.savePoMapping(5, {
      layout: 'long', cols: { style: ' Style Code ', color: 'Colour', size: 'Size', qty: 'Qty', price: '' },
    } as any, admin);
    const saved = repo.update.mock.calls[0][1].po_mapping;
    expect(repo.update.mock.calls[0][0]).toBe(5);
    expect(saved).toMatchObject({ layout: 'long', cols: { style: 'Style Code', color: 'Colour', size: 'Size', qty: 'Qty' }, saved_by: 1 });
    expect(saved.cols).not.toHaveProperty('price');
    expect(saved).not.toHaveProperty('sizeHeaders');
    expect(typeof saved.saved_at).toBe('string');
    expect(res.po_mapping).toBe(saved);
  });

  it('wide：尺码列头去重去空；没有尺码列头 / long 缺尺码或数量 / 不认识的字段 / 表头太长 都 400，且不写库', async () => {
    const svc = await build();
    await svc.savePoMapping(5, { layout: 'wide', cols: { style: 'STYLE', color: 'COLOR' }, sizeHeaders: [' S ', 'M', 'M', ''] } as any, admin);
    expect(repo.update.mock.calls[0][1].po_mapping.sizeHeaders).toEqual(['S', 'M']);
    repo.update.mockClear();
    const bad: [any, RegExp][] = [
      [{ layout: 'wide', cols: { style: 'STYLE' }, sizeHeaders: [] }, /至少要指定一个尺码列/],
      [{ layout: 'long', cols: { style: 'STYLE', size: 'SIZE' } }, /缺 qty/],
      [{ layout: 'long', cols: { color: 'C', size: 'S', qty: 'Q' } }, /缺 style/],
      [{ layout: 'long', cols: { style: 'S', size: 'S', qty: 'Q', bogus: 'X' } }, /不认识的列：bogus/],
      [{ layout: 'long', cols: { style: 'x'.repeat(101), size: 'S', qty: 'Q' } }, /太长/],
    ];
    for (const [dto, msg] of bad) await expect(svc.savePoMapping(5, dto, admin)).rejects.toThrow(msg);
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('机密客户：业务看不见这家客户时读、记都 404，不写库', async () => {
    const svc = await build();
    grantRepo.find.mockResolvedValue([]);      // 没有授权
    repo.find.mockResolvedValue([]);           // 也不是自己建的
    await expect(svc.getPoMapping(5, biz)).rejects.toThrow(/不存在/);
    await expect(svc.savePoMapping(5, { layout: 'long', cols: { style: 'S', size: 'Z', qty: 'Q' } } as any, biz)).rejects.toThrow(/不存在/);
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('看得见（有授权，哪怕只读）就能读能记；没记过时读到 null', async () => {
    const svc = await build();
    grantRepo.find.mockResolvedValue([{ customer_id: 5, can_edit: 0, expire_at: null }]);
    repo.findOne.mockResolvedValue({ id: 5, po_mapping: null });
    expect(await svc.getPoMapping(5, biz)).toEqual({ po_mapping: null });
    await svc.savePoMapping(5, { layout: 'long', cols: { style: 'S', size: 'Z', qty: 'Q' } } as any, biz);
    expect(repo.update).toHaveBeenCalledTimes(1);
  });

  it('客户已删除：404', async () => {
    const svc = await build();
    repo.findOne.mockResolvedValue(null);
    await expect(svc.getPoMapping(5, admin)).rejects.toThrow(/不存在/);
    await expect(svc.savePoMapping(5, { layout: 'long', cols: { style: 'S', size: 'Z', qty: 'Q' } } as any, admin)).rejects.toThrow(/不存在/);
  });
});

const check = (cls: any, body: any) => validate(plainToInstance(cls, body), { whitelist: true, forbidNonWhitelisted: true });
const flat = (errs: any[]): string[] => errs.flatMap((e) => [...Object.values(e.constraints ?? {}) as string[], ...flat(e.children ?? [])]);

describe('#76 单据抬头字段落库', () => {
  it('五个字段 camelCase → 列名逐个映射；没传的不动', async () => {
    const svc: any = await build();
    expect(svc.mapDto({ legalName: 'A', legalAddress: 'B\nC', taxId: 'CUIT 30-1', consignee: 'D', notifyParty: 'E' }))
      .toEqual({ legal_name: 'A', legal_address: 'B\nC', tax_id: 'CUIT 30-1', consignee: 'D', notify_party: 'E' });
    expect(svc.mapDto({ notifyParty: '' })).toEqual({ notify_party: '' });
    expect(svc.mapDto({ city: 'X' })).not.toHaveProperty('legal_name');
  });
});

describe('#76 DTO', () => {
  it('SavePoMappingDto：前端发的形状通过；布局只能 long/wide；尺码列头超过 80 个或单个超 100 字被拦；未知顶层字段被拦', async () => {
    expect(flat(await check(SavePoMappingDto, { layout: 'wide', cols: { style: 'STYLE' }, sizeHeaders: ['S', 'M'] }))).toEqual([]);
    expect(flat(await check(SavePoMappingDto, { layout: 'long', cols: { style: 'A', size: 'B', qty: 'C' } }))).toEqual([]);
    expect(flat(await check(SavePoMappingDto, { layout: 'tall', cols: {} })).join()).toMatch(/layout/);
    expect(flat(await check(SavePoMappingDto, { layout: 'wide', cols: {}, sizeHeaders: Array(81).fill('S') })).join()).toMatch(/sizeHeaders/);
    expect(flat(await check(SavePoMappingDto, { layout: 'wide', cols: {}, sizeHeaders: ['x'.repeat(101)] })).join()).toMatch(/sizeHeaders/);
    expect(flat(await check(SavePoMappingDto, { layout: 'long', cols: {}, x: 1 })).join()).toMatch(/x/);
  });

  it('客户单据抬头五个字段：编辑页发的形状通过（多行地址），超长被拦', async () => {
    const body = {
      type: 'BUYER', legalName: 'FASHION BUSINESS COMERCIO DE ROUPAS LTDA',
      legalAddress: 'AV.OSVALDO JOSE DO AMARAL, DOCAS 89 E 90\nCEP 88113-848,SAO JOSE - SANTA CATARINA, BRAZIL',
      taxId: 'CNPJ 17.574.231/0029-02', consignee: 'SAME AS BUYER', notifyParty: null,
    };
    expect(flat(await check(CreateCustomerDto, body))).toEqual([]);
    expect(flat(await check(UpdateCustomerDto, { legalName: '' }))).toEqual([]);
    expect(flat(await check(UpdateCustomerDto, { legalName: 'x'.repeat(201) })).join()).toMatch(/legalName/);
    expect(flat(await check(UpdateCustomerDto, { taxId: 'x'.repeat(101) })).join()).toMatch(/taxId/);
    expect(flat(await check(UpdateCustomerDto, { consignee: 'x'.repeat(2001) })).join()).toMatch(/consignee/);
  });
});

describe('#76 客户单据抬头（船务可看，老板 10-08）', () => {
  const orderRepo = { count: jest.fn() };
  async function buildWithOrders() {
    const mod = await Test.createTestingModule({
      providers: [
        CustomerService, NumberingService,
        { provide: getRepositoryToken(Customer), useValue: repo },
        { provide: getRepositoryToken(CustomerGrant), useValue: grantRepo },
        { provide: getRepositoryToken(CustomerContact), useValue: sub() },
        { provide: getRepositoryToken(CustomerBank), useValue: sub() },
        { provide: getRepositoryToken(CustomerExpress), useValue: sub() },
        { provide: getRepositoryToken(OrderMain), useValue: orderRepo },
        { provide: getRepositoryToken(Quotation), useValue: {} },
        { provide: getRepositoryToken(SampleGarment), useValue: {} },
        { provide: DataSource, useValue: {} },
        { provide: REDIS_CLIENT, useValue: {} },
      ],
    }).compile();
    return mod.get(CustomerService);
  }
  const ship = { id: 7, role: 'SHIPPING' };
  beforeEach(() => {
    jest.resetAllMocks();
    repo.findOne.mockResolvedValue({ id: 21, name: 'BDS', legal_name: 'BDS TRADE LIMITED', legal_address: 'HK', tax_id: 'CR 1', consignee: 'C', notify_party: null, contact_name: '不该给', remark: '不该给' });
    grantRepo.find.mockResolvedValue([]); // 船务没有这家客户的机密授权
  });

  it('船务：不看授权，挂在订单上的客户就给；只给抬头字段', async () => {
    orderRepo.count.mockResolvedValue(1);
    const svc = await buildWithOrders();
    const h = await svc.docHeader(21, ship);
    expect(h).toEqual({ id: 21, name: 'BDS', legal_name: 'BDS TRADE LIMITED', legal_address: 'HK', tax_id: 'CR 1', consignee: 'C', notify_party: null });
    expect(repo.findOne.mock.calls[0][0].select).toEqual(['id', 'name', 'legal_name', 'legal_address', 'tax_id', 'consignee', 'notify_party']);
    expect(orderRepo.count.mock.calls[0][0].where).toEqual([{ customer_id: 21, deleted: 0 }, { buyer_id: 21, deleted: 0 }]);
    expect(grantRepo.find).not.toHaveBeenCalled();
  });

  it('船务：没挂在任何订单上的客户 404（防拿 id 探客户库）；管理员不受这条限制；客户删了 404', async () => {
    orderRepo.count.mockResolvedValue(0);
    const svc = await buildWithOrders();
    await expect(svc.docHeader(21, ship)).rejects.toThrow(/客户 #21 不存在/);
    await expect(svc.docHeader(21, { id: 1, role: 'SUPERVISOR' })).resolves.toMatchObject({ legal_name: 'BDS TRADE LIMITED' });
    repo.findOne.mockResolvedValue(null);
    await expect(svc.docHeader(21, { id: 1, role: 'ADMIN' })).rejects.toThrow(/不存在/);
  });

  it('接口只给管理员和船务（业务等照旧走客户详情、按授权）', () => {
    const { CustomerController } = require('../customer.controller');
    const roles = Reflect.getMetadata('roles', CustomerController.prototype.docHeader);
    expect(roles).toEqual(['ADMIN', 'SHIPPING']);
  });
});
