import { FileService } from '../../../common/services/file.service';
// DTO 装饰器靠 reflect-metadata，单测配置没全局引入，这里显式补一句
import 'reflect-metadata';
import { UserRole } from '@i9/types';
import { withCompany } from '../../../common/company-scope';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { CreateExportInvoiceDto, UpdateExportInvoiceDto } from '../dto/create-export-invoice.dto';
import { AddReceiptDto, ReceiptConversionDto } from '../dto/add-receipt.dto';
import { ExportInvoiceService } from '../export-invoice.service';
import { ExportInvoice } from '../export-invoice.entity';
import { ExportInvoiceItem } from '../export-invoice-item.entity';
import { InvoiceReceipt } from '../invoice-receipt.entity';

const mockRepo = {
  findOne: jest.fn(),
  findAndCount: jest.fn().mockResolvedValue([[], 0]),
  find: jest.fn().mockResolvedValue([]),
  save: jest.fn().mockImplementation((v) => Promise.resolve(v)),
  count: jest.fn().mockResolvedValue(0),
};
const mockItemRepo = {
  find: jest.fn().mockResolvedValue([]),
};
const mockReceiptRepo = {
  find: jest.fn().mockResolvedValue([]),
  count: jest.fn().mockResolvedValue(0),
};
// 事务 manager：按实体分派，收汇/发票的读写都走它（B048/B049 之后）
let mockManager: any;
const makeManager = () => ({
  create: jest.fn().mockImplementation((_, v) => v),
  save: jest.fn().mockImplementation((_, v) => Promise.resolve(Array.isArray(v) ? v : { id: 1, ...v })),
  findOne: jest.fn().mockResolvedValue(null),
  count: jest.fn().mockResolvedValue(0),
  find: jest.fn().mockResolvedValue([]),
  delete: jest.fn().mockResolvedValue({ affected: 1 }),
  query: jest.fn().mockResolvedValue([]),
});
const mockDataSource = {
  query: jest.fn().mockResolvedValue([]),
  transaction: jest.fn().mockImplementation((cb) => cb(mockManager)),
};

// 与 main.ts 全局 ValidationPipe 同一口径
const check = (cls: any, body: any) =>
  validate(plainToInstance(cls, body), { whitelist: true, forbidNonWhitelisted: true });
const props = (errs: any[]) => errs.map((e) => e.property);

describe('ExportInvoiceService', () => {
  let service: ExportInvoiceService;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockRepo.findAndCount.mockResolvedValue([[], 0]);
    mockRepo.find.mockResolvedValue([]);
    mockRepo.save.mockImplementation((v: any) => Promise.resolve(v));
    mockRepo.count.mockResolvedValue(0);
    mockItemRepo.find.mockResolvedValue([]);
    mockReceiptRepo.find.mockResolvedValue([]);
    mockReceiptRepo.count.mockResolvedValue(0);
    mockManager = makeManager();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ExportInvoiceService,
      { provide: FileService, useValue: {} },
        { provide: getRepositoryToken(ExportInvoice), useValue: mockRepo },
        { provide: getRepositoryToken(ExportInvoiceItem), useValue: mockItemRepo },
        { provide: getRepositoryToken(InvoiceReceipt), useValue: mockReceiptRepo },
        { provide: DataSource, useValue: mockDataSource },
      ],
    }).compile();

    service = module.get<ExportInvoiceService>(ExportInvoiceService);
  });

  describe('出口发票货值、预尾款及银行结汇', () => {
    const pos = [
      { po_no: '001', currency: 'USD', unit_price: 8.1234 },
      { po_no: '002', currency: 'CNY', unit_price: 56 },
      { po_no: '003', currency: 'USD', unit_price: 9 },
    ];
    const quotedOrder = {
      id: '41', order_no: 'O-41', style_no: 'ST', customer_po: '001,002,003', matrix_pos: pos.map(p => p.po_no),
      order_qty: 2900, currency: 'USD', unit_price: 123,
      matrix_data: { pos, rows: [{ qtys: [1500,900,500] }] },
    };

    it('整单搜索仅提供各 PO 的分项价币，精确搜索和导入按匹配 PO 取数，票面价格独立', async () => {
      mockDataSource.query.mockResolvedValueOnce([quotedOrder]).mockResolvedValueOnce([quotedOrder]).mockResolvedValueOnce([quotedOrder]);
      const [whole] = await service.orderOptions('ST');
      expect(whole).toMatchObject({ unit_price: null, currency: null, order_qty: null });
      expect(whole.po_options).toMatchObject(pos);
      const [selected] = await service.orderOptions('002');
      expect(selected).toMatchObject({ currency: 'CNY', unit_price: 56, order_qty: 900 });
      const input = [{ order_no: 'O-41', style_no: 'ST', po_no: '001', unit_price: 8, amount: 16 }];
      const [imported] = await service.matchImportOrders(input);
      expect(imported).toMatchObject({ ...input[0], order_currency: 'USD', order_unit_price: 8.1234, order_qty: 1500 });
    });

    it('新票可按 PO 确定币种，允许同币种不同价，拒绝跨币种相加和错填币种', async () => {
      mockRepo.findOne.mockResolvedValue(null);
      mockManager.query.mockImplementation(async (sql: string) => sql.includes('FROM order_main o LEFT JOIN order_size_matrix') ? [quotedOrder] : []);
      const create = (indexes: number[], currency?: string) => withCompany(2, () => service.create({
        invoice_no: 'TEST-PO', currency,
        items: indexes.map(i => ({ order_id: 41, style_no: 'ST', po_no: pos[i].po_no, amount: 0, quantity: 2, unit_price: pos[i].unit_price })),
      }, 1));
      await expect(create([0,1])).rejects.toThrow('第 2 行订单币种为 CNY');
      await expect(create([1],'USD')).rejects.toThrow('第 1 行订单币种为 CNY');
      expect(mockManager.save).not.toHaveBeenCalled();
      await expect(create([1])).resolves.toMatchObject({ currency: 'CNY', total_amount: 112 });
      await expect(create([0,2])).resolves.toMatchObject({ currency: 'USD', total_amount: 34.2468 });
    });

    it('原订单改币种和单价后仅修改备注，仍按开票日币种、价格和数量保存', async () => {
      const line = { order_id: 41, style_no: 'ST', po_no: '002', unit_price: 8, quantity: 2, amount: 16 };
      const invoice = { id: 8, company_id: 2, invoice_no: 'ORIGINAL', currency: 'USD', total_amount: 16, created_by: 5 };
      const rows = [{ id: 61, invoice_id: 8, ...line }];
      const query = async (sql: string) => sql.includes('FROM order_main o LEFT JOIN order_size_matrix') ? [quotedOrder] : [];
      mockDataSource.query.mockImplementation(query);
      mockManager.query.mockImplementation(query);
      mockRepo.findOne.mockResolvedValue(invoice);
      mockManager.findOne.mockResolvedValue(invoice);
      mockItemRepo.find.mockResolvedValue(rows);
      mockManager.find.mockResolvedValue(rows);
      const snapshot = await withCompany(2, () => service.findOne(8));
      expect(snapshot.items[0]).toMatchObject(line);
      expect(snapshot.items[0].po_options[1]).toMatchObject({ currency: 'CNY', unit_price: 56 });
      const edit = (amount: number) => withCompany(2, () => service.update(8, {
        edit_version: snapshot.edit_version, invoice_no: invoice.invoice_no, remark: '补充备注',
        items: [{ ...line, source_item_id: 61, amount, unit_price: amount / 2 }],
      }, { role: UserRole.BUSINESS, id: 5 }));
      await expect(edit(18)).rejects.toThrow('币种为 CNY');
      await expect(edit(16)).resolves.toMatchObject({ currency: 'USD', total_amount: 16, remark: '补充备注' });
      expect(mockManager.save.mock.calls[1][1][0]).toMatchObject(line);
      mockDataSource.query.mockResolvedValue([]);
    });

    it('可关联订单回传真实订单数量，单据件数独立，失效或其他主体的订单不带数量', async () => {
      mockRepo.findOne.mockResolvedValue({ id: 7, company_id: 2, total_amount: 80 });
      mockItemRepo.find.mockResolvedValue([{ id: 1, order_id: 51, quantity: 4 }, { id: 2, order_id: 60 }, { id: 3 }]);
      mockDataSource.query.mockImplementation(async (sql: string) => sql.includes('qty_total') ? [{ id: '51', order_no: 'O-1', order_qty: 200 }] : []);
      const result = await withCompany(2, () => service.findOne(7));
      expect(result.items.map(item => item.order_qty)).toEqual([200, null, null]);
      expect(result.items[0].quantity).toBe(4);
      const [query, params] = mockDataSource.query.mock.calls.find(([q]) => q.includes('qty_total'));
      expect(query).toContain('o.deleted=0 AND o.company_id <=> ? AND o.company_id = 2');
      expect(params).toEqual([[51,60], 2]);
    });

    it('附件同时有PO及款号时交叉核对，同名PO不能借用其他款号', async () => {
      mockDataSource.query.mockResolvedValue([{ id: 4, style_no: 'A', order_no: 'O1', customer_po: 'P', matrix_pos: ['X','Y','X'], order_qty: 100 },
        { id: 5, style_no: 'B', order_no: 'O2', customer_po: 'P', matrix_pos: '["Y"]', order_qty: 8 }]);
      const input = (order_no: string, po_no: string, style_no: string) => ({ order_no, po_no, style_no, amount: 8 });
      const result = await service.matchImportOrders([input('O2', 'P', 'B'),input('O2', 'X', 'B'),input('', 'P', ''),input('', 'x', 'A'),input('', 'Y', '')]);
      expect(result.map(row => row.order_id)).toEqual([5,null,null,4,null]);
      expect(result[3].po_no).toBe('x');
      expect(result[0].order_qty).toBe(8);
      mockDataSource.query.mockReset().mockResolvedValue([]);
    });

    it('按件数乘单价登记货值，运费单列，普通旧格式可混填，多款总额不重复计入运费', async () => {
      mockRepo.findOne.mockResolvedValue(null);
      await service.create({invoice_no:'EX1',deposit_rate:30,items:[
        {quantity:2976,unit_price:4.75,freight:150,po_no:'005959280',amount:999},
        {amount:100},
      ]}, 1);
      expect(mockManager.save.mock.calls[0][1]).toMatchObject({ total_amount:14236, deposit_rate:30 });
      expect(mockManager.save.mock.calls[1][1]).toEqual([
        expect.objectContaining({ quantity:2976,unit_price:4.75,freight:150,po_no:'005959280',amount:14136 }),
        expect.objectContaining({ quantity:null,unit_price:null,freight:null,amount:100 }),
      ]);
      await expect(service.create({invoice_no:'EX2',items:[{quantity:2147483647,unit_price:999999999,amount:1}]}, 1)).rejects.toThrow('有效范围');
    });

    it('每款独立登记BDS订单号，保留前导零，普通PO和系统订单号均不代填', async () => {
      mockRepo.findOne.mockResolvedValue(null);
      const body = {invoice_no:'EX-BDS',items:[
        {style_no:'A',amount:5,po_no:'P100',bds_order_no:' 000076 '},
        {style_no:'B',amount:8,po_no:'P101'},
      ]};
      expect(await check(CreateExportInvoiceDto, body)).toHaveLength(0);
      for (const bds_order_no of [12345, 'x'.repeat(101)]) {
        expect(await check(CreateExportInvoiceDto, {...body,items:[{amount:1,bds_order_no}]})).not.toHaveLength(0);
      }
      await service.create(body, 1);
      expect(mockManager.save.mock.calls[1][1]).toMatchObject([
        {po_no:'P100',bds_order_no:'000076',amount:5},
        {po_no:'P101',bds_order_no:null,amount:8},
      ]);
    });

    it('旧页面或过期编辑不能擦除BDS订单号，新页面可明确清空', async () => {
      const invoice = { id:7, created_by:1, total_amount:40 };
      const line = { id:3, invoice_id:7, amount:40, po_no:'P1', bds_order_no:'001' };
      const user = {id:1,role:UserRole.BUSINESS};
      mockRepo.findOne.mockResolvedValue(invoice);
      mockItemRepo.find.mockResolvedValue([line]);
      mockManager.findOne.mockResolvedValue(invoice);
      mockManager.find.mockResolvedValue([line]);
      const { edit_version } = await service.findOne(7);
      const dto = { invoice_no:'EX-BDS', edit_version,items:[{po_no:'P1',amount:40}] };
      await expect(service.update(7,dto,user)).rejects.toThrow('BDS');
      const clear = {...dto,items:[{...dto.items[0],bds_order_no:null}]};
      mockManager.find.mockResolvedValue([{...line,bds_order_no:'002'}]);
      await expect(service.update(7,clear,user)).rejects.toThrow('该发票已被修改');
      mockManager.find.mockResolvedValue([line]);
      await service.update(7,clear,user);
      expect(mockManager.save.mock.calls[1][1][0]).toMatchObject({amount:40,po_no:'P1',bds_order_no:null});
    });

    it('旧客户端不可静默覆盖款项资料；新版显式传null允许清空', async () => {
      const invoice = { id:7, created_by:1, total_amount:40, deposit_rate:30 };
      const lines = [{ id:2, invoice_id:7, amount:40, po_no:'A',quantity:10,unit_price:4 }];
      mockRepo.findOne.mockResolvedValue(invoice);
      mockItemRepo.find.mockResolvedValue(lines);
      mockManager.findOne.mockResolvedValue(invoice);
      mockManager.find.mockResolvedValue(lines);
      const { edit_version } = await service.findOne(7);
      const data = { invoice_no:'E7', edit_version,items:[{amount:40}] };
      const user = {id:1,role:UserRole.BUSINESS};
      await expect(service.update(7,data,user)).rejects.toThrow('请刷新');
      await service.update(7,{...data,items:[{amount:40,po_no:null,quantity:null,unit_price:null,freight:null}]},user);
      expect(mockManager.save.mock.calls[0][1].deposit_rate).toBe(30);
      expect(mockManager.save.mock.calls[1][1][0]).toMatchObject({po_no:null,quantity:null,unit_price:null,freight:null});
    });

    it('分期收汇须标明预尾款，分两次收预付且分别限额，普通收汇仍支持多次到账', async () => {
      mockManager.findOne.mockResolvedValue({ id:1, deposit_rate:30, total_amount:14136 });
      mockManager.find.mockResolvedValue([{receipt_type:'DEPOSIT',amount:1000},{receipt_type:'BALANCE',amount:100}]);
      const receipt = {receipt_date:'2026-02-25',amount:3240.8,receipt_type:'DEPOSIT' as const};
      await expect(service.addReceipt(1,receipt)).resolves.toMatchObject({ amount:3240.8, receipt_type:'DEPOSIT' });
      await expect(service.addReceipt(1,{...receipt,amount:3240.8001})).rejects.toThrow('预付款待收');
      await expect(service.addReceipt(1,{...receipt,receipt_type:'BALANCE',amount:9800})).rejects.toThrow('尾款待收');
      await expect(service.addReceipt(1,{...receipt,receipt_type:'GENERAL'})).rejects.toThrow('请选择预付款或尾款');
      mockManager.findOne.mockResolvedValue({ id:1, total_amount:14136 });
      await expect(service.addReceipt(1,receipt)).rejects.toThrow('普通收汇');
      await expect(service.addReceipt(1,{...receipt,receipt_type:undefined})).resolves.toMatchObject({receipt_type:'GENERAL'});

      mockRepo.findOne.mockResolvedValue({ id:1, total_amount:14136, deposit_rate:30 });
      mockReceiptRepo.find.mockResolvedValue([{receipt_type:'DEPOSIT',amount:2000,receipt_date:'2026-02-04'},{receipt_type:'DEPOSIT',amount:2240.8,receipt_date:'2026-02-10'}]);
      expect(await service.findOne(1)).toMatchObject({ deposit_due:4240.8,balance_due:9895.2,deposit_received:4240.8,balance_received:0,receipt_total:4240.8 });
    });

    it('银行结汇独立于到账、原汇率及结算，按两位计算，允许更正和清空，拒绝串票与金额超收汇', async () => {
      const stored={id:9,invoice_id:1,amount:14136,receipt_type:'GENERAL',exchange_rate:6.7,receipt_date:'2026-02-22'};
      mockManager.findOne.mockImplementation(async (entity: unknown, options: any) => entity === ExportInvoice ? {id:1} : options.where.id === 9 ? {...stored} : null);
      const conversion={conversion_amount:14124,conversion_rate:6.8534,conversion_date:'2026-02-25',available_cny:96485.07};
      const updated=await service.updateConversion(1,9,conversion);
      expect(updated).toMatchObject({...stored,...conversion,conversion_cny:96797.42});
      expect(mockManager.save).toHaveBeenCalledTimes(1);
      expect(mockManager.query).toHaveBeenCalledWith(expect.stringContaining('s.profit_reviewed_at IS NOT NULL'),[1]);
      await expect(service.updateConversion(1,9,{...conversion,conversion_amount:14136.0001})).rejects.toThrow('超过');
      await expect(service.updateConversion(1,9,{...conversion,conversion_date:'2026-02-30'})).rejects.toThrow('结汇日期');
      await expect(service.updateConversion(1,9,{conversion_rate:6.8})).rejects.toThrow('同时填写');
      await expect(service.updateConversion(1,10,conversion)).rejects.toThrow(NotFoundException);
      await expect(service.updateConversion(1,9,{})).rejects.toThrow('请提交');
      mockManager.findOne.mockImplementation(async (entity: unknown) => entity === ExportInvoice ? {id:1} : {...stored,...conversion});
      await expect(service.updateConversion(1,9,{available_cny:null})).resolves.toMatchObject({...conversion,available_cny:null,conversion_cny:96797.42});
      await expect(service.updateConversion(1,9,{available_cny:96000})).resolves.toMatchObject({...conversion,available_cny:96000,conversion_cny:96797.42});
      await expect(service.updateConversion(1,9,{conversion_date:null})).rejects.toThrow('同时填写');
      await expect(service.updateConversion(1,9,{conversion_amount:null,conversion_rate:null,conversion_date:null,available_cny:null})).resolves.toMatchObject({ ...stored,conversion_cny:null,conversion_amount:null,available_cny:null });
    });

    it('校验数值列精度和范围，清空可选数字保留 NULL', async () => {
      expect(await check(CreateExportInvoiceDto,{invoice_no:'T',deposit_rate:null,items:[{quantity:2,unit_price:4.45}]})).toHaveLength(0);
      expect(await check(CreateExportInvoiceDto,{invoice_no:'T',items:[{}]})).not.toHaveLength(0);
      for (const deposit_rate of [0,100,101,0.001]) expect(props(await check(CreateExportInvoiceDto,{invoice_no:'T',deposit_rate,items:[{amount:1}]}))).toContain('deposit_rate');
      expect(plainToInstance(ReceiptConversionDto,{conversion_amount:null,conversion_rate:null,available_cny:null})).toMatchObject({conversion_amount:null,conversion_rate:null,available_cny:null});
      expect(props(await check(ReceiptConversionDto,{conversion_rate:1.00001,conversion_amount:1e11,available_cny:1e13}))).toEqual(expect.arrayContaining(['conversion_rate','conversion_amount','available_cny']));
    });
  });

  // ── 关联单据（单据间跳转）：订单→出口发票反查 ──
  // order_id 挂在款项行(一票多款)上，故按行命中的发票 id 过滤主表

  // UT-INV-01: 订单→出口发票反查（关联单据 chip）
  it('UT-INV-01 findAll filters by order_id via invoice line items', async () => {
    mockItemRepo.find.mockResolvedValueOnce([{ invoice_id: 3 }, { invoice_id: 7 }, { invoice_id: 3 }]);
    await service.findAll(1, 20, undefined, 10);
    expect(mockItemRepo.find.mock.calls[0][0]).toMatchObject({ where: { order_id: 10 } });
    const arg = mockRepo.findAndCount.mock.calls.at(-1)[0];
    expect((arg.where.id as any).value).toEqual([3, 7]); // In([...]) 去重
  });

  // UT-INV-02: 该订单没有任何发票 → 直接空页，不落 In([]) 全表扫
  it('UT-INV-02 findAll returns an empty page when the order has no invoice', async () => {
    mockItemRepo.find.mockResolvedValueOnce([]);
    const res = await service.findAll(1, 20, undefined, 999);
    expect(res).toMatchObject({ items: [], total: 0 });
    expect(mockRepo.findAndCount).not.toHaveBeenCalled();
  });

  // UT-INV-03: 不传 order_id → 不加发票 id 过滤（保持既有列表行为）
  it('UT-INV-03 findAll applies no id filter when order_id is absent', async () => {
    await service.findAll(1, 20);
    const arg = mockRepo.findAndCount.mock.calls.at(-1)[0];
    expect(arg.where.id).toBeUndefined();
    expect(mockItemRepo.find).not.toHaveBeenCalled();
  });

  // ── #216：出口发票搜款号/款号片段（style_no 在款项行 export_invoice_item 上）──

  // UT-INV-04: 完整款号 → 并行查款项行三列，命中的发票 id 并入主表 OR 条件
  it('UT-INV-04 findAll searches full style_no in invoice line items', async () => {
    mockItemRepo.find.mockResolvedValueOnce([{ invoice_id: 21 }, { invoice_id: 21 }, { invoice_id: '34' }]);
    await service.findAll(1, 20, 'I27.290.14855');
    const child = mockItemRepo.find.mock.calls[0][0];
    expect(child.select).toEqual(['invoice_id']);
    expect(child.where.map((w: any) => w.style_no?.value ?? w.po_no?.value ?? w.bds_order_no?.value))
      .toEqual(['%I27.290.14855%', '%I27.290.14855%', '%I27.290.14855%']);
    const arg = mockRepo.findAndCount.mock.calls.at(-1)[0];
    expect(arg.where).toHaveLength(3);
    expect((arg.where[0] as any).invoice_no.value).toBe('%I27.290.14855%');
    expect((arg.where[1] as any).customer_name.value).toBe('%I27.290.14855%');
    expect(((arg.where[2] as any).id as any).value).toEqual([21, 34]); // 去重 + 数值化
  });

  // UT-INV-05: 片段缩写（后 5 位）同样命中
  it('UT-INV-05 findAll searches style_no fragment like 14855', async () => {
    mockItemRepo.find.mockResolvedValueOnce([{ invoice_id: 8 }]);
    await service.findAll(1, 20, '14855');
    const child = mockItemRepo.find.mock.calls[0][0];
    expect(child.where[0].style_no.value).toBe('%14855%');
    expect((mockRepo.findAndCount.mock.calls.at(-1)[0].where[2] as any).id.value).toEqual([8]);
  });

  // UT-INV-06: 只搜发票号/客户名时不应因款项行无命中就把它们过滤掉（where 仍是 2 个主表分支）
  it('UT-INV-06 findAll keeps invoice_no/customer_name branches when no line matches', async () => {
    mockItemRepo.find.mockResolvedValueOnce([]);
    await service.findAll(1, 20, 'EX091');
    const arg = mockRepo.findAndCount.mock.calls.at(-1)[0];
    expect(arg.where).toHaveLength(2);
    expect(arg.where.every((w: any) => w.id === undefined)).toBe(true);
  });

  // UT-INV-07: orderId + keyword 组合 → 款项行命中先与该订单的发票 id 取交集
  it('UT-INV-07 findAll intersects order_id invoices with keyword line hits', async () => {
    mockItemRepo.find
      .mockResolvedValueOnce([{ invoice_id: 3 }, { invoice_id: 7 }])       // order_id 命中
      .mockResolvedValueOnce([{ invoice_id: 3 }, { invoice_id: '9' }]);    // keyword 命中
    await service.findAll(1, 20, '14855', 10);
    expect(mockItemRepo.find).toHaveBeenCalledTimes(2);
    expect(mockItemRepo.find.mock.calls[0][0].where).toEqual({ order_id: 10 });
    const arg = mockRepo.findAndCount.mock.calls.at(-1)[0];
    expect(arg.where).toHaveLength(3);
    expect((arg.where[2] as any).id.value).toEqual([3]); // 3 在订单命中里，9 不在
    // 交集为空时，主表 invoice_no/customer_name 分支仍受该订单发票 id 约束
    mockItemRepo.find.mockReset()
      .mockResolvedValueOnce([{ invoice_id: 3 }, { invoice_id: 7 }])
      .mockResolvedValueOnce([{ invoice_id: 9 }]);
    await service.findAll(1, 20, '14855', 10);
    const arg2 = mockRepo.findAndCount.mock.calls.at(-1)[0];
    expect(arg2.where).toHaveLength(2);
    expect((arg2.where[0] as any).id.value).toEqual([3, 7]);
  });

  it('按发票分页，一票多款同一结汇只列一次，预收、尾款与普通结汇保留各自汇率和日期', async () => {
    const invoice = { id: 8, invoice_no: 'SPLIT', currency: 'EUR', total_amount: 100, deposit_rate: 30 };
    mockRepo.findAndCount.mockResolvedValue([[invoice, { ...invoice, id: 7, deposit_rate: null }], 9]);
    mockItemRepo.find.mockResolvedValue([{ id: 1, invoice_id: 8, amount: 60 }, { id: 2, invoice_id: 8, amount: 40 }]);
    const deposit = { id: 11, invoice_id: '8', receipt_type: 'DEPOSIT', amount: '20.00',
      conversion_amount: '18.00', conversion_rate: '7.5000', conversion_date: '2026-11-12', available_cny: '130.40' };
    const balance = { ...deposit, id: 13, receipt_type: 'BALANCE', amount: '25.00', conversion_amount: '22.00',
      conversion_rate: '7.5500', conversion_date: '2026-11-13', available_cny: null };
    const missing = { id: 10, invoice_id: 8, receipt_type: 'DEPOSIT', amount: '5.00',
      receipt_date: '2026-11-01', exchange_rate: '8.0000', slip_url: 'private/slip', remark: '原始水单备注' };
    mockReceiptRepo.find.mockResolvedValue([missing, { ...deposit, slip_url: 'private/11' },
      { ...deposit, id: 12, amount: '3.00', conversion_amount: '2.00', conversion_rate: '7.6000', available_cny: null }, balance,
      { ...deposit, id: 14, invoice_id: 7, receipt_type: 'GENERAL' }]);
    const result = await withCompany(2, () => service.findAll(2, 2));
    expect(mockRepo.findAndCount).toHaveBeenCalledWith(expect.objectContaining({ skip: 2, take: 2, where: { company_id: 2, deleted: 0 } }));
    expect(mockReceiptRepo.find).toHaveBeenCalledTimes(1);
    const query = mockReceiptRepo.find.mock.calls[0][0];
    expect(query.where.invoice_id.value).toEqual([8, 7]);
    expect(query.order).toEqual({ conversion_date: 'ASC', id: 'ASC' });
    expect(query.select).not.toContain('slip_url');
    expect(result).toMatchObject({ page: 2, size: 2, total: 9 });
    const first = result.items[0] as any;
    expect(first.items).toHaveLength(2);
    expect(first).toMatchObject({ currency: 'EUR', receipt_total: 53, receipt_count: 4, deposit_received: 28, balance_received: 25 });
    expect(first.conversions).toEqual([
      { id: 11, receipt_type: 'DEPOSIT', conversion_amount: '18.00', conversion_rate: '7.5000', conversion_date: '2026-11-12', conversion_cny: 135, available_cny: '130.40' },
      { id: 12, receipt_type: 'DEPOSIT', conversion_amount: '2.00', conversion_rate: '7.6000', conversion_date: '2026-11-12', conversion_cny: 15.2, available_cny: null },
      { id: 13, receipt_type: 'BALANCE', conversion_amount: '22.00', conversion_rate: '7.5500', conversion_date: '2026-11-13', conversion_cny: 166.1, available_cny: null },
    ]);
    expect(result.items[1]).toMatchObject({ conversions: [expect.objectContaining({ id: 14, receipt_type: 'GENERAL' })] });
  });

  describe('出口发票修改和删除', () => {
    const owner = { id: 12, role: UserRole.BUSINESS };
    const invoice = { id: 8, company_id: 2, invoice_no: 'EX080', source_url: 'legacy.pdf', currency: 'EUR', total_amount: '70.0000',
      customer_id: 18, customer_name: '原客户', created_by: '12', deleted: 0 };
    const lines = [{ id: 11, invoice_id: 8, order_id: 40, style_no: 'A', amount: 70 }];
    const data = { invoice_no: 'EX091', customer_id: 18, customer_name: '原客户', items: [{ order_id: 41, style_no: 'B', amount: 80 }] };
    async function currentVersion() {
      mockRepo.findOne.mockResolvedValue({ ...invoice });
      mockItemRepo.find.mockResolvedValue(lines);
      mockManager.findOne.mockResolvedValue({ ...invoice });
      mockManager.find.mockResolvedValue(lines);
      return (await service.findOne(8)).edit_version;
    }

    it('保留发票ID、登记人、原件与币种，替换款项、重算新旧订单，并允许保留已停用的原客户', async () => {
      const version = await currentVersion();
      mockManager.query.mockImplementation(async (sql: string) => sql.includes('FROM order_main o LEFT JOIN order_size_matrix') && sql.includes('o.company_id = 2') ? [{id: 41}] : []);
      await withCompany(2, () => service.update(8, { ...data, edit_version: version }, owner));
      expect(mockManager.findOne).toHaveBeenCalledWith(ExportInvoice, expect.objectContaining({where: {id:8, company_id:2, deleted:0},lock:{mode:'pessimistic_write'}}));
      expect(mockManager.save.mock.calls[0][1]).toMatchObject({...invoice, invoice_no: 'EX091', total_amount:80});
      expect(mockManager.delete).toHaveBeenCalledWith(ExportInvoiceItem,{invoice_id:8});
      expect(mockManager.query.mock.calls.find(([sql]) => sql.includes('UPDATE order_main SET settled_at'))[1]).toEqual([41,40]);
    });

    it('ETD 与开票日期独立：可新增、修改和清空，编辑时省略保留原船期', async () => {
      const payload = { ...data, invoice_date:'2026-12-02', etd:'2028-02-29' };
      mockRepo.findOne.mockResolvedValue(null);
      mockManager.query.mockImplementation(async (sql: string) =>
        sql.includes('FROM customer WHERE id') ? [{id:18,name:'原客户'}] : []);
      await service.create(payload, owner.id);
      expect(mockManager.save.mock.calls[0][1]).toMatchObject({ invoice_date:payload.invoice_date, etd:payload.etd });
      const before = await currentVersion();
      mockRepo.findOne.mockResolvedValue({ ...invoice, etd: payload.etd });
      mockManager.findOne.mockResolvedValue({ ...invoice, etd: payload.etd });
      const { edit_version } = await service.findOne(8);
      expect(edit_version).not.toBe(before);
      await expect(service.update(8, {...data, edit_version:before},owner)).rejects.toThrow('已被修改');
      for (const [change,expected] of [[{},payload.etd],[{etd:'2029-01-31'},'2029-01-31'],[{etd:''},null],[{etd:null},null]] as const) {
        mockManager.save.mockClear();
        await service.update(8, {...data,...change,edit_version}, owner);
        expect(mockManager.save.mock.calls[0][1].etd).toBe(expected);
      }
    });

    it('ETD 日期格式与日历合法性在落库前校验，旧请求可不填', async () => {
      for (const etd of [null, '', undefined, '2028-02-29']) expect(await check(CreateExportInvoiceDto,{...data,etd})).toHaveLength(0);
      for (const etd of ['2026/12/03', 0, false]) expect(props(await check(CreateExportInvoiceDto,{...data,etd}))).toContain('etd');
      mockRepo.findOne.mockResolvedValue(null);
      await expect(service.create({...data,etd:'2026-02-29'},owner.id)).rejects.toThrow('不是有效日期');
      expect(mockManager.save).not.toHaveBeenCalled();
    });

    it('同秒内明细改变，旧表单不能覆盖或删除，接口缺版本不可修改', async () => {
      const version = await currentVersion();
      mockManager.find.mockResolvedValue([{...lines[0], amount: 100}]);
      await expect(service.update(8, {...data, edit_version:version},owner)).rejects.toThrow('已被修改');
      await expect(service.remove(8,owner,version)).rejects.toThrow('已被修改');
      expect(props(await check(UpdateExportInvoiceDto, data))).toContain('edit_version');
      expect(mockManager.delete).not.toHaveBeenCalled();
    });

    it('已有任意收汇或有效结算引用时不可操作；手工收汇和已删除的结算不应参与', async () => {
      const version = await currentVersion();
      mockManager.count.mockResolvedValue(1);
      await expect(service.update(8, {...data, edit_version:version},owner)).rejects.toThrow('已有收汇记录');
      await expect(service.remove(8,owner)).rejects.toThrow('已有收汇记录');
      mockManager.count.mockResolvedValue(0);
      mockManager.query.mockImplementation(async (sql:string) => sql.includes('JOIN settlement_receipt') ? [{invoice_id:8,settlement_no:'JS-123'}] : []);
      await expect(service.remove(8,owner)).rejects.toThrow('JS-123');
      const [sql] = mockManager.query.mock.calls.find(([q])=>q.includes('JOIN settlement_receipt'));
      expect(sql).toContain("r.source='INVOICE'"); expect(sql).toContain('r.invoice_no=e.invoice_no'); expect(sql).toContain('s.deleted=0');
      expect(mockManager.save).not.toHaveBeenCalled();
    });

    it('业务仅可维护本人，财务可处理当前公司其他人发票', async () => {
      const version = await currentVersion();
      await expect(service.update(8,{...data,edit_version:version},{id:22,role:UserRole.BUSINESS})).rejects.toThrow('本人');
      await expect(service.remove(8,{id:22,role:UserRole.BUSINESS})).rejects.toThrow('本人');
      await expect(service.remove(8,{id:22,role:UserRole.FINANCE})).resolves.toBeUndefined();
    });

    it('失效订单仅允许保留原行，不能修改金额或复制失效行', async () => {
      const version = await currentVersion();
      await withCompany(2,async () => {
        await expect(service.update(8,{...data,edit_version:version},owner)).rejects.toThrow('当前公司');
        await expect(service.update(8,{...data,items:[{...lines[0],amount:71}],edit_version:version},owner)).rejects.toThrow('当前公司');
        await expect(service.update(8,{...data,items:[lines[0],lines[0]],edit_version:version},owner)).rejects.toThrow('当前公司');
        await service.update(8,{...data,items:lines,edit_version:version},owner);
      });
    });

    it('旧版 TypeORM 唯一键并发冲突被翻译，非票号唯一键保留原始错误', async () => {
      const version = await currentVersion();
      for (const key of ['uk_invoice_no','IDX_d2734d1214109b67df7b8dce6d','other_key']) {
        const dup = Object.assign(new Error('数据库错误'), {driverError:{code:'ER_DUP_ENTRY',sqlMessage:`Duplicate entry 'Q' for key 'export_invoice.${key}'`}});
        mockManager.save.mockRejectedValueOnce(dup);
        await expect(service.update(8,{...data,edit_version:version},owner)).rejects.toThrow(key==='other_key'?'数据库错误':'已存在');
      }
      expect(mockManager.delete).not.toHaveBeenCalled();
    });
  });

  // ── 2026-09-20 审查回归（B047/B048/B049/B127/B006/B069/B125/B136）──
  describe('审查回归', () => {
    const okInvoice = {
      invoice_no: 'INV-001', invoice_date: '2026-09-20', currency: 'USD', customer_name: 'ACME', remark: '',
      items: [{ order_id: 10, style_no: 'K-100', amount: 1000 }],
    };

    it('B047 登记出口发票的 DTO 真校验：漏填发票号 / 超 50 字 → 门口 400，不再 NOT NULL 或 Data too long 500', async () => {
      expect(await check(CreateExportInvoiceDto, okInvoice)).toHaveLength(0);
      expect(props(await check(CreateExportInvoiceDto, { ...okInvoice, invoice_no: '' }))).toContain('invoice_no');
      expect(props(await check(CreateExportInvoiceDto, { ...okInvoice, invoice_no: 'X'.repeat(51) }))).toContain('invoice_no');
      expect(props(await check(CreateExportInvoiceDto, { invoice_no: 'INV-2' }))).toContain('items');
    });

    it('B047 前端实际发的字段原样放行：日期留空串、order_id 未选、款号空', async () => {
      // ExportInvoiceView 的 form 整体发出（invoice_date/customer_name/remark 默认空串，order_id 为 undefined）
      expect(await check(CreateExportInvoiceDto, {
        invoice_no: 'INV-3', invoice_date: '', customer_name: '', remark: '',
        items: [{ order_id: undefined, style_no: '', amount: 12.5 }],
      })).toHaveLength(0);
    });

    it('B127/B136 日期格式与金额下限在 DTO 拦下（Excel 粘贴/接口直调）', async () => {
      expect(props(await check(CreateExportInvoiceDto, { ...okInvoice, invoice_date: '2026/09/20' }))).toContain('invoice_date');
      expect(await check(AddReceiptDto, { amount: 100, receipt_date: '2026-09-20' })).toHaveLength(0);
      expect(props(await check(AddReceiptDto, { amount: 100, receipt_date: '20260920' }))).toContain('receipt_date');
      expect(props(await check(AddReceiptDto, { amount: 100 }))).toContain('receipt_date');
      expect(props(await check(AddReceiptDto, { amount: 0, receipt_date: '2026-09-20' }))).toContain('amount');
      expect(props(await check(AddReceiptDto, { amount: 100, receipt_date: '2026-09-20', exchange_rate: -100 }))).toContain('exchange_rate');
    });

    it('B127 格式对但日历上不存在的日期（2026-02-30）也拦下，不写 DATE 列 500', async () => {
      mockManager.findOne.mockResolvedValue({ id: 1, total_amount: 1000, deleted: 0 });
      await expect(service.addReceipt(1, { amount: 100, receipt_date: '2026-02-30' } as any))
        .rejects.toThrow('不是有效日期');
      mockRepo.findOne.mockResolvedValue(null);
      await expect(service.create({ ...okInvoice, invoice_date: '2026-02-30' } as any, 1))
        .rejects.toThrow('不是有效日期');
    });

    it('B048 累计收汇 ≤ 发票金额：同一笔水单登记两次被拦（与付款侧超付闸门同口径）', async () => {
      mockManager.findOne.mockResolvedValue({ id: 1, total_amount: 1000, deleted: 0 });
      mockManager.find.mockResolvedValue([{ id: 1, invoice_id: 1, amount: 1000 }]); // 已收满
      await expect(service.addReceipt(1, { amount: 1000, receipt_date: '2026-09-20' } as any))
        .rejects.toThrow('累计收汇');
      expect(mockManager.save).not.toHaveBeenCalled();
    });

    it('B048 未超额照常登记，并锁发票行串行化并发', async () => {
      mockManager.findOne.mockResolvedValue({ id: 1, total_amount: 1000, deleted: 0 });
      mockManager.find.mockResolvedValue([{ id: 1, invoice_id: 1, amount: 400 }]);
      await service.addReceipt(1, { amount: 600, receipt_date: '2026-09-20' } as any);
      expect(mockManager.findOne).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ lock: { mode: 'pessimistic_write' } }));
      expect(mockManager.save).toHaveBeenCalled();
    });

    it('B049 收汇增 / 删都给已拉取的已确认结算单打「待重算」软锁', async () => {
      mockManager.findOne.mockResolvedValue({ id: 1, total_amount: 1000, deleted: 0 });
      await service.addReceipt(1, { amount: 100, receipt_date: '2026-09-20' } as any);
      let sql = mockManager.query.mock.calls.at(-1);
      expect(sql[0]).toContain('needs_recalc = 1');
      expect(sql[1]).toEqual([1]);

      mockManager.findOne.mockResolvedValue({ id: 5, invoice_id: 1, amount: 100 });
      await service.removeReceipt(1, 5);
      sql = mockManager.query.mock.calls.at(-1);
      expect(sql[0]).toContain('needs_recalc = 1');
      expect(mockManager.delete).toHaveBeenCalled();
    });

    it('B049 删不存在的收汇记录仍然 404，且不打软锁', async () => {
      mockManager.findOne.mockResolvedValue(null);
      await expect(service.removeReceipt(1, 99)).rejects.toThrow(NotFoundException);
      expect(mockManager.query).not.toHaveBeenCalled();
    });

    it('B069 软删发票时让出发票号（原号#del<id>），同号可重新登记', async () => {
      mockManager.findOne.mockResolvedValue({ id: 3, invoice_no: 'INV-001', deleted: 0 });
      mockReceiptRepo.count.mockResolvedValue(0);
      await service.remove(3, {id: 9, role: UserRole.ADMIN});
      expect(mockManager.save).toHaveBeenCalledWith(ExportInvoice, expect.objectContaining({ deleted: 1, invoice_no: 'INV-001#del3' }));
    });

    it('B069 改写后的发票号不超列宽 50', async () => {
      mockManager.findOne.mockResolvedValue({ id: 987, invoice_no: 'X'.repeat(50), deleted: 0 });
      await service.remove(987, {id: 9, role: UserRole.ADMIN});
      const saved = mockManager.save.mock.calls.at(-1)[1];
      expect(saved.invoice_no.length).toBeLessThanOrEqual(50);
      expect(saved.invoice_no.endsWith('#del987')).toBe(true);
    });

    it('B069 并发同号撞唯一索引 → 中文提示，不再 500', async () => {
      mockRepo.findOne.mockResolvedValue(null);
      mockManager.save.mockRejectedValueOnce(Object.assign(new Error('dup'), {
        code: 'ER_DUP_ENTRY', sqlMessage: "Duplicate entry 'INV-001' for key 'export_invoice.uk_invoice_no'",
      }));
      await expect(service.create(okInvoice as any, 1)).rejects.toThrow('已存在');
    });

    it('B125 结算拉收汇份额不再逐行 N+1：一次 In() 取齐发票与收汇', async () => {
      mockItemRepo.find.mockResolvedValue([
        { invoice_id: 1, order_id: 10, amount: 500 },
        { invoice_id: 1, order_id: 10, amount: 500 },
        { invoice_id: 2, order_id: 10, amount: 1000 },
      ]);
      mockRepo.find.mockResolvedValue([
        { id: 1, invoice_no: 'INV-1', total_amount: 1000, deleted: 0 },
        { id: 2, invoice_no: 'INV-2', total_amount: 1000, deleted: 0 },
      ]);
      mockReceiptRepo.find.mockResolvedValue([
        { invoice_id: 1, amount: 1000, exchange_rate: 7, receipt_date: '2026-09-20', slip_url: null },
        { invoice_id: 2, amount: 400, exchange_rate: null, receipt_date: '2026-09-21', slip_url: null },
      ]);
      const out = await service.allocatedReceiptsForOrder(10);
      expect(mockRepo.find).toHaveBeenCalledTimes(1);   // 旧实现：每个款项行一次 findOne
      expect(mockReceiptRepo.find).toHaveBeenCalledTimes(1);
      expect(mockRepo.findOne).not.toHaveBeenCalled();
      // 同订单的两行合并成一笔水单份额。
      expect(out.map((r) => r.amount)).toEqual([1000, 400]);
    });

    it('B134 同类：款项行先各自取整再求和，发票总额 = 明细合计', async () => {
      mockRepo.findOne.mockResolvedValue(null);
      await service.create({
        invoice_no: 'INV-9',
        items: [1, 2, 3].map(() => ({ amount: 1.23456 })),
      } as any, 1);
      const header = mockManager.save.mock.calls[0][1];
      expect(header.total_amount).toBe(3.7038);
    });
  });

  describe('需求5：已收汇发票修正归属客户', () => {
    const invoice = {
      id: 7, invoice_no: 'INV-7', customer_id: 1, customer_name: 'OLD NAME',
      total_amount: 800, deleted: 0,
    };
    beforeEach(() => {
      mockRepo.findOne.mockResolvedValue({ ...invoice, customer_id: 2, customer_name: 'NEW LEGAL' });
      mockItemRepo.find.mockResolvedValue([]);
      mockReceiptRepo.find.mockResolvedValue([]);
    });

    it('允许有收汇的发票改 customer_id：金额/收汇不动，可同步抬头并写审计', async () => {
      mockManager.findOne.mockResolvedValue({ ...invoice });
      mockManager.query.mockImplementation(async (sql: string) =>
        String(sql).includes('FROM customer') ? [{ id: 2, name: '客户B', legal_name: 'NEW LEGAL' }] : []);
      const result = await withCompany(2, () => service.updateCustomer(7,
        { customer_id: 2, sync_customer_name: true }, { id: 9, role: UserRole.FINANCE }));
      const saved = mockManager.save.mock.calls.at(-1)[1];
      expect(saved).toMatchObject({ customer_id: 2, customer_name: 'NEW LEGAL', total_amount: 800 });
      const audit = mockManager.query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO change_log'));
      expect(audit?.[1]).toEqual(['EXPORT_INVOICE', 7, 'customer_id', '1', '2', 9]);
      expect(result.customer_id).toBe(2);
    });

    it('不勾选同步抬头时只改 customer_id，保留原抬头', async () => {
      mockManager.findOne.mockResolvedValue({ ...invoice });
      mockManager.query.mockImplementation(async (sql: string) =>
        String(sql).includes('FROM customer') ? [{ id: 2, name: '客户B', legal_name: 'NEW LEGAL' }] : []);
      await service.updateCustomer(7, { customer_id: 2 }, { id: 9, role: UserRole.ADMIN });
      expect(mockManager.save.mock.calls.at(-1)[1]).toMatchObject({ customer_id: 2, customer_name: 'OLD NAME' });
    });

    it('跨公司/不存在发票：companyWhere 查不到 → NotFound，不写库', async () => {
      mockManager.findOne.mockResolvedValue(null);
      await expect(withCompany(2, () => service.updateCustomer(7, { customer_id: 2 }, { id: 9, role: UserRole.FINANCE })))
        .rejects.toThrow(NotFoundException);
      expect(mockManager.save).not.toHaveBeenCalled();
    });

    it('目标客户不存在 → 400，不写库', async () => {
      mockManager.findOne.mockResolvedValue({ ...invoice });
      mockManager.query.mockResolvedValue([]);
      await expect(service.updateCustomer(7, { customer_id: 999 }, { id: 9, role: UserRole.ADMIN }))
        .rejects.toThrow('客户 #999 不存在');
      expect(mockManager.save).not.toHaveBeenCalled();
    });

    it('列表返回 customer_label(name) 与 customer_legal_name(legal_name)，供前端「应收归属」标签使用', async () => {
      mockRepo.findAndCount.mockResolvedValue([[{ id: 7, customer_id: 2, customer_name: '客户B LEGAL', total_amount: 100 }], 1]);
      mockDataSource.query.mockImplementation(async (sql: string) =>
        String(sql).includes('FROM customer') ? [{ id: 2, name: '客户B', legal_name: '客户B LEGAL' }] : []);
      const result = await service.findAll(1, 20);
      expect((result.items as any[])[0]).toMatchObject({ customer_label: '客户B', customer_legal_name: '客户B LEGAL' });
    });

    it('findOne 也返回 customer_label(name) 与 customer_legal_name(legal_name)，name≠legal_name 时分别可判', async () => {
      mockRepo.findOne.mockResolvedValue({ id: 7, customer_id: 2, customer_name: '客户B LEGAL', total_amount: 100, deleted: 0 });
      mockItemRepo.find.mockResolvedValue([]);
      mockReceiptRepo.find.mockResolvedValue([]);
      mockDataSource.query.mockImplementation(async (sql: string) =>
        String(sql).includes('FROM customer') ? [{ name: '客户B', legal_name: '客户B LEGAL' }] : []);
      const result = await service.findOne(7);
      expect(result).toMatchObject({ customer_label: '客户B', customer_legal_name: '客户B LEGAL' });
    });

    it('orderOptions 带出订单客户 id/名称，供前端保存前预警', async () => {
      mockDataSource.query.mockResolvedValue([{
        id: '51', order_no: 'O-1', style_no: 'S-1', customer_po: '', matrix_pos: null,
        order_qty: 10, unit_price: 2, currency: 'USD', customer_id: '5', customer_name: '客户A',
      }]);
      const rows = await service.orderOptions('O-1');
      expect(rows[0]).toMatchObject({ id: '51', customer_id: 5, customer_name: '客户A' });
    });
  });
});
