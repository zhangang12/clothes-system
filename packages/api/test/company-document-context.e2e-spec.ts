import { UserRole } from '@i9/types';
import { DataSource, QueryRunner } from 'typeorm';
import { FileService } from '../src/common/services/file.service';
import { DocRef, InternalUser } from '../src/modules/company/company-document';
import { CompanyQueueService } from '../src/modules/company/company-queue.service';
import { CustomerService } from '../src/modules/customer/customer.service';

describe('历史归类原单资料（MySQL 事务）', () => {
  const db = new DataSource({
    type:'mysql',host:process.env.DB_HOST ?? 'localhost',port:Number(process.env.DB_PORT ?? 3306),
    database:process.env.DB_NAME ?? 'i9_test',username:process.env.DB_USER ?? 'i9test',
    password:process.env.DB_PASS ?? 'i9test123',charset:'utf8mb4',
  });
  const admin = { id:1,role:UserRole.ADMIN };
  let runner: QueryRunner, service: CompanyQueueService, code: string, customer: number, creator: number;
  const insert = async (sql: string, params: unknown[]) => Number((await runner.query(sql,params)).insertId);
  beforeAll(() => db.initialize());
  afterAll(() => db.destroy());
  beforeEach(async () => {
    runner = db.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    const manager = runner.manager;
    service = new CompanyQueueService({manager,query:manager.query.bind(manager)} as unknown as DataSource,
      {visibleCustomerIds:async (actor:InternalUser) => actor.role===UserRole.ADMIN ? null : []} as unknown as CustomerService,{} as FileService);
    code = 'E' + Date.now().toString(36);
    creator = await insert("INSERT INTO sys_user(username,password,real_name) VALUES (?,'x','制单员甲')",[code]);
    customer = await insert('INSERT INTO customer(customer_no,name) VALUES (?,?)',[code,code+'客户']);
  });
  afterEach(async () => { await runner.rollbackTransaction(); await runner.release(); });

  it('区分原单号、款号、往来单位、PO 和建单人；搜索不能命中未授权客户名', async () => {
    const id = await insert(`INSERT INTO order_main(order_no,customer_po,customer_id,middleman_name,style_no,qty_total,delivery_date,
      make_date,total_amount,currency,created_by) VALUES (?,?,?,?,?,24,'2026-01-08','2025-12-12',240,'USD',?)`,
      [code+'O',code+'PO',customer,code+'客户',code+'ST',creator]);
    const factory = await insert('INSERT INTO factory(factory_no,name) VALUES (?,?)',[code,code+'工厂']);
    await runner.query('UPDATE order_main SET factory_id=? WHERE id=?',[factory,id]);
    const result = await service.list(admin,'order_main',code+'客户',1,2);
    expect(result.items).toEqual([expect.objectContaining({no:code+'O',styleNo:code+'ST',customerPo:code+'PO',party:code+'客户 / 生产工厂 '+code+'工厂',
      creatorName:'制单员甲',dateLabel:'制单日期',businessDate:'2025-12-12',amount:240,currency:'USD'})]);
    for (const term of [code+'O',code+'PO',code+'ST',code+'工厂']) expect((await service.list(admin,'order_main',term,1,2)).total).toBe(1);
    const maker = {id:creator,role:UserRole.SAMPLE_MAKER};
    expect((await service.list(maker,'order_main',code+'客户',1,2)).total).toBe(0);
    const masked = await service.detail(maker,{kind:'order_main',id});
    expect(masked.amount).toBeNull();
    expect(JSON.stringify(masked)).not.toContain(code+'客户');
    expect(masked.facts).toContainEqual({label:'交货日期',value:'2026-01-08'});
    const sample = await insert("INSERT INTO sample_garment(sample_no,customer_id,style_no,middleman_name,created_by,image1) VALUES (?,?,?,?,?,'/api/v1/uploads/file?p=public/sample-proof.png')",
      [code+'S',customer,code+'ST',code+'客户',creator]);
    expect((await service.detail(admin,{kind:'sample_garment',id:sample})).files).toEqual([expect.objectContaining({url:'/api/v1/uploads/file?p=public/sample-proof.png'})]);
    expect((await service.detail({id:creator,role:UserRole.BUSINESS},{kind:'sample_garment',id:sample})).files).toEqual([]);
    expect((await service.list(maker,'sample_garment',code+'客户',1,2)).total).toBe(0);
    expect((await service.detail(maker,{kind:'sample_garment',id:sample})).party).toBeNull();
    const q = await insert('INSERT INTO quotation(quote_no,customer_id,created_by) VALUES (?,?,?)',[code+'Q',customer,creator]);
    const business = {id:creator,role:UserRole.BUSINESS};
    expect((await service.list(business,'quotation',code+'Q',1,5)).total).toBe(0);
    await expect(service.detail(business,{kind:'quotation',id:q})).rejects.toThrow();
  });

  it('付款区分申请、应付和累计已付，查看原件资料不会返回银行账号；有付款能力的受限角色也要遮蔽金额', async () => {
    const factory = await insert('INSERT INTO factory(factory_no,name) VALUES (?,?)',[code,code+'工厂']);
    const contract = await insert("INSERT INTO contract(contract_no,type,factory_id,total_amount,currency,created_by) VALUES (?,'PROCESS',?,5000,'USD',?)",[code+'C',factory,creator]);
    const id = await insert(`INSERT INTO payment_request(pr_no,type,contract_id,factory_id,amount,actual_pay,paid_total,
      bank_account,created_by) VALUES (?,'CONTRACT',?,?,900,800,0,'123456789098765432',?)`,[code+'P',contract,factory,creator]);
    await insert("INSERT INTO payment_record(pr_id,pay_method,pay_date,amount,created_by) VALUES (?,'BANK','2026-03-17',125.5,?)",[id,creator]);
    await insert("INSERT INTO payment_request_line(pr_id,line_type,amount,invoice_no,created_by) VALUES (?,'CONTRACT',900,'INV-123',?)",[id,creator]);
    const detail = await service.detail(admin,{kind:'payment_request',id});
    expect(detail).toMatchObject({amount:900,currency:'USD',party:code+'工厂'});
    expect(detail.facts).toEqual(expect.arrayContaining([
      {label:'应付总额',value:'USD 800.00'},{label:'累计已付金额',value:'USD 125.50'},
      {label:'最近付款日期',value:'2026-03-17'},{label:'付款明细发票号',value:'INV-123'},
    ]));
    expect(JSON.stringify(detail)).not.toContain('123456789098765432');
    const otherRec = await insert("INSERT INTO reconciliation(reconcile_no,currency,total_amount,created_by) VALUES (?,'EUR',300,?)",[code+'R',creator]);
    await insert("INSERT INTO payment_request_line(pr_id,line_type,reconcile_id,amount,created_by) VALUES (?,'RECONCILE',?,300,?)",[id,otherRec,creator]);
    expect((await service.detail(admin,{kind:'payment_request',id})).currency).toBeNull();
    const secondContract = await insert("INSERT INTO contract(contract_no,type,factory_id,total_amount,currency,created_by) VALUES (?,'PROCESS',?,5000,'EUR',?)",[code+'C2',factory,creator]);
    const prepay = await insert("INSERT INTO prepayment(factory_id,contract_id,amount,balance,pay_date,created_by) VALUES (?,?,100,100,'2025-03-12',?)",[factory,contract,creator]);
    for (const c of [contract,secondContract]) await insert('INSERT INTO prepayment_contract(prepayment_id,contract_id) VALUES (?,?)',[prepay,c]);
    expect((await service.detail(admin,{kind:'prepayment',id:prepay})).currency).toBeNull();
    const masked = await service.detail({id:creator,role:UserRole.SAMPLE_MAKER},{kind:'payment_request',id});
    expect(masked.amount).toBeNull();
    expect(masked.facts.map(f=>f.label)).not.toContain('累计已付金额');
  });

  it('十类历史单据均能打开实际字段；关联出口发票和清关单按款号、PO 搜索不产生重复行', async () => {
    const o = await insert('INSERT INTO order_main(order_no,customer_id,customer_po,style_no,qty_total,created_by) VALUES (?,?,?,?,10,?)',
      [code+'O',customer,code+'PO',code+'ST',creator]);
    const invoice = await insert('INSERT INTO export_invoice(invoice_no,customer_id,created_by,currency) VALUES (?,?,?,\'EUR\')',[code+'I',customer,creator]);
    await insert("INSERT INTO invoice_receipt(invoice_id,amount,receipt_date,slip_url) VALUES (?,47,'2026-03-22','/api/v1/uploads/file?p=public/inv-slip.pdf')",[invoice]);
    const settlement = await insert("INSERT INTO settlement(settlement_no,order_id,order_qty,created_by,currency,receipt_usd,settle_amount) VALUES (?,?,11,?,'EUR',10,80)",[code+'X',o,creator]);
    await insert("INSERT INTO settlement_receipt(settlement_id,amount,receipt_date,slip_url) VALUES (?,10,'2026-03-22','/api/v1/uploads/file?p=public/settlement-slip.pdf')",[settlement]);
    const restricted = {id:creator,role:UserRole.FINANCE};
    for (const [kind,id,file] of [['export_invoice',invoice,'inv-slip.pdf'],['settlement',settlement,'settlement-slip.pdf']] as const) {
      expect((await service.detail(admin,{kind,id})).files).toEqual([expect.objectContaining({url:'/api/v1/uploads/file?p=public/'+file})]);
      expect((await service.detail(restricted,{kind,id})).files).toEqual([]);
    }
    expect(await service.detail(admin,{kind:'settlement',id:settlement})).toMatchObject({amount:80,currency:'CNY',facts:expect.arrayContaining([{label:'实际收汇',value:'EUR 10.00'}])});
    expect((await service.detail(admin,{kind:'export_invoice',id:invoice})).facts).toContainEqual({label:'累计收汇',value:'EUR 47.00'});
    for (const suffix of ['','-2']) await insert('INSERT INTO export_invoice_item(invoice_id,order_id,style_no,amount) VALUES (?,?,?,10)',[invoice,o,code+'ST'+suffix]);
    const customs = await insert('INSERT INTO customs_doc(title,customer_id,po_nos,total_qty,created_by) VALUES (?,?,?,10,?)',[code+'CC',customer,code+'PO',creator]);
    await insert('INSERT INTO customs_doc_order(doc_id,order_id) VALUES (?,?)',[customs,o]);
    for (const term of [code+'ST',code+'PO']) {
      for (const kind of ['export_invoice','customs_doc'] as const) expect((await service.list(admin,kind,term,1,1)).total).toBe(1);
    }
    const kinds: [DocRef['kind'],number,string][] = [
      ['order_main',o,'订单数量'],['export_invoice',invoice,'发票款项行数'],['customs_doc',customs,'总件数'],
      ['sample_garment',await insert("INSERT INTO sample_garment(sample_no,customer_id,style_no,sample_size,created_by) VALUES (?,?,?,'M',?)",[code+'S',customer,code+'ST',creator]),'尺码'],
      ['quotation',await insert('INSERT INTO quotation(quote_no,customer_id,quote_qty,created_by) VALUES (?,?,13,?)',[code+'Q',customer,creator]),'报价数量'],
      ['contract',await insert("INSERT INTO contract(contract_no,type,factory_id,total_amount,created_by) VALUES (?,'PROCESS',1,900,?)",[code+'C',creator]),'合同类型'],
      ['reconciliation',await insert("INSERT INTO reconciliation(reconcile_no,invoice_no,total_amount,created_by) VALUES (?,'INV-X',900,?)",[code+'R',creator]),'发票号码'],
      ['prepayment',await insert("INSERT INTO prepayment(factory_id,amount,balance,pay_date,created_by) VALUES (1,200,0,'2026-04-09',?)",[creator]),'预付余额'],
      ['payment_request',await insert("INSERT INTO payment_request(pr_no,factory_id,amount,created_by) VALUES (?,1,100,?)",[code+'P',creator]),'应付总额'],
      ['settlement',settlement,'订单数量'],
    ];
    for (const [kind,id,label] of kinds) expect((await service.detail(admin,{kind,id})).facts.map(f=>f.label)).toContain(label);
  });
});
