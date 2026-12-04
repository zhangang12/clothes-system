import { UserRole } from '@i9/types';
import { DataSource, QueryRunner } from 'typeorm';
import { sampleCompanyWhere, withCompany } from '../src/common/company-scope';
import { SampleGarment } from '../src/modules/sample/sample-garment.entity';
import { FileService } from '../src/common/services/file.service';
import { CompanyQueueService } from '../src/modules/company/company-queue.service';
import { CustomerService } from '../src/modules/customer/customer.service';

describe('#188 历史归类（真库事务）', () => {
  const db = new DataSource({
    type: 'mysql', host: process.env.DB_HOST ?? 'localhost', port: Number(process.env.DB_PORT ?? 3306),
    database: process.env.DB_NAME ?? 'i9_test', username: process.env.DB_USER ?? 'i9test',
    password: process.env.DB_PASS ?? 'i9test123', charset: 'utf8mb4', entities: [SampleGarment],
  });
  const admin = { id: 1, role: UserRole.ADMIN };
  let runner: QueryRunner, service: CompanyQueueService, code: string, company: number, otherCompany: number;
  const insert = async (sql: string, args: unknown[]) => Number((await runner.query(sql,args)).insertId);
  beforeAll(() => db.initialize());
  afterAll(() => db.destroy());
  beforeEach(async () => {
    runner = db.createQueryRunner();
    await runner.connect(); await runner.startTransaction();
    const manager = runner.manager;
    const ownedTransaction = { manager, query: manager.query.bind(manager), transaction: (fn: Function) => fn(manager) };
    service = new CompanyQueueService(ownedTransaction as unknown as DataSource,
      {visibleCustomerIds: async () => null} as unknown as CustomerService, Object.create(FileService.prototype) as FileService);
    code = 'H' + Date.now().toString(36);
    company = await insert('INSERT INTO company_profile(name) VALUES(?)',[code+'A']);
    otherCompany = await insert('INSERT INTO company_profile(name) VALUES(?)',[code+'B']);
  });
  afterEach(async () => { await runner.rollbackTransaction(); await runner.release(); });

  it('历史样衣在两个主体各显示一次，不能从旧归类入口改变样衣及其报价的归属', async () => {
    const ids: number[] = [];
    for (const [i, owner] of [null,company,otherCompany].entries()) {
      ids.push(await insert('INSERT INTO sample_garment(sample_no,customer_id,style_no,company_id,created_by) VALUES (?,1,?,?,1)',
        [code+i,code,owner]));
    }
    const sample = {kind:'sample_garment' as const,id:ids[0]};
    const quote = await insert('INSERT INTO quotation(quote_no,sample_id,customer_id,created_by) VALUES (?,?,1,1)',[code+'Q',sample.id]);
    const list = (owner: number) => withCompany(owner, () => runner.manager.findBy(SampleGarment,{...sampleCompanyWhere(),style_no:code,deleted:0}));
    expect((await list(company)).map(s=>Number(s.id)).sort()).toEqual([ids[0],ids[1]].sort());
    expect((await list(otherCompany)).map(s=>Number(s.id)).sort()).toEqual([ids[0],ids[2]].sort());
    expect((await service.list(admin,undefined,code,1,10)).total).toBe(0);
    await expect(service.assign(admin,sample,company)).rejects.toThrow('共享');
    await expect(service.assign(admin,{kind:'quotation',id:quote},otherCompany)).rejects.toThrow('历史共享报价');
    const addOrder = (no: string) => insert('INSERT INTO order_main(order_no,quote_id,customer_id,created_by) VALUES (?,?,1,1)',[code+no,quote]);
    const first = await addOrder('1'), second = await addOrder('2');
    expect((await service.list(admin,'quotation',code,1,10)).total).toBe(0);
    await expect(service.detail(admin,{kind:'quotation',id:quote})).rejects.toThrow('共享报价');
    const order = {kind:'order_main' as const,id:first};
    const contract = async (no: string, owner: number | null) => insert(
      'INSERT INTO contract(contract_no,order_id,factory_id,company_id,created_by,total_amount) VALUES (?,?,1,?,1,55)', [code+no,first,owner]);
    await contract('CA',company);
    await contract('CB',otherCompany);
    const unassignedContract = await contract('CU',null);
    const detail = await service.detail(admin,order);
    expect(detail.sources).toContainEqual(expect.objectContaining({id:quote,shared:true}));
    expect(detail.contractEvidence.state).toBe('mixed');
    expect(detail.canAssign).toBe(true);
    expect(await service.assign(admin,order,company,'经办人核对接单记录')).toEqual({assignedCount:1});
    expect(await service.assign(admin,{kind:'order_main',id:second},company)).toEqual({assignedCount:1});
    expect((await service.list(admin,'order_main',code,1,10)).total).toBe(0);
    expect((await runner.query('SELECT company_id FROM quotation WHERE id=?',[quote]))[0].company_id).toBeNull();
    expect((await runner.query('SELECT company_id FROM contract WHERE id=?',[unassignedContract]))[0].company_id).toBeNull();
    expect((await runner.query('SELECT company_id FROM sample_garment WHERE id=?',[sample.id]))[0].company_id).toBeNull();
  });

  it('共享样衣无需先归类即可核对工时对账；失效来源仍须核实', async () => {
    const sample = await insert('INSERT INTO sample_garment(sample_no,customer_id,style_no,created_by) VALUES (?,1,?,1)',[code+'S',code]);
    const id = await insert("INSERT INTO reconciliation(reconcile_no,type,total_amount,created_by) VALUES (?,'LABOR',18,1)",[code+'R']);
    await insert('INSERT INTO reconciliation_labor_item(reconcile_id,sample_id) VALUES (?,?)',[id,sample]);
    const ref = {kind:'reconciliation' as const,id};
    const finance = {id:1,role:UserRole.FINANCE,menu_keys:['reconciliations']};
    expect(await service.detail(admin,ref)).toMatchObject({canAssign:true,sources:[{id:sample,shared:true}]});
    expect(await service.detail(finance,ref)).toMatchObject({canAssign:true,sources:[]});
    await runner.query('UPDATE sample_garment SET deleted=1 WHERE id=?',[sample]);
    expect((await service.detail(admin,ref)).canAssign).toBe(false);
  });

  it('归类合同带入唯一来源的对账和已付申请，凭证有疑点的预付保留在清单', async () => {
    const c = await insert('INSERT INTO contract(contract_no,factory_id,created_by,total_amount) VALUES (?,1,1,6000)',[code+'-C']);
    const r = await insert('INSERT INTO reconciliation(reconcile_no,contract_id,total_amount,created_by) VALUES (?,?,6000,1)',[code+'-R',c]);
    const p = await insert("INSERT INTO payment_request(pr_no,reconcile_id,amount,factory_id,paid_total,approval_status,created_by) VALUES (?,?,3000,1,3000,'PAID',1)",[code+'-P',r]);
    const h = await insert('INSERT INTO prepayment(factory_id,contract_id,amount,balance,pay_date,created_by) VALUES(1,?,180,180,CURRENT_DATE,1)',[c]);
    await runner.query("INSERT INTO change_log(biz_type,biz_id,field,new_value) VALUES('PREPAYMENT',?,'company_review_pending','CHECK_RECEIPT:0')",[h]);
    expect((await service.list(admin,undefined,code+'-',1,50)).total).toBe(3);
    const restricted = { id:1,role:UserRole.SHIPPING,menu_keys:['orders'] };
    expect((await service.list(restricted,undefined,code+'-',1,50)).total).toBe(0);
    expect((await service.detail(admin,{kind:'payment_request',id:p})).canAssign).toBe(false);
    expect((await service.detail(admin,{kind:'contract',id:c})).related.map(x=>x.kind)).toEqual(['reconciliation','payment_request']);
    expect(await service.assign(admin,{kind:'contract',id:c},company)).toEqual({assignedCount:3});
    const [paid] = await runner.query('SELECT paid_total,approval_status FROM payment_request WHERE id=?',[p]);
    expect(Number(paid.paid_total)).toBe(3000); expect(paid.approval_status).toBe('PAID');
    await expect(service.assign(admin,{kind:'prepayment',id:h},company)).rejects.toThrow('依据');
    expect(await service.assign(admin,{kind:'prepayment',id:h},company,'核实原始凭证')).toEqual({assignedCount:1});
    expect(await withCompany(company,() => service.history(admin,{kind:'prepayment',id:h}))).toHaveLength(1);
    await expect(withCompany(otherCompany,() => service.history(admin,{kind:'prepayment',id:h}))).rejects.toThrow();
    await expect(service.assign(admin,{kind:'contract',id:c},otherCompany)).rejects.toThrow();
  });

  it('已归类的下游单据保留原归属，上游不得选入其他公司', async () => {
    const c = await insert('INSERT INTO contract(contract_no,factory_id,created_by,total_amount) VALUES (?,1,1,1200)',[code+'-C']);
    await insert('INSERT INTO reconciliation(reconcile_no,company_id,contract_id,total_amount,created_by) VALUES (?,?,?,1200,1)',[code+'-R',company,c]);
    await expect(service.assign(admin,{kind:'contract',id:c},otherCompany)).rejects.toThrow('已归类的下游');
    expect((await runner.query('SELECT company_id FROM contract WHERE id=?',[c]))[0].company_id).toBeNull();
    expect(await service.assign(admin,{kind:'contract',id:c},company)).toEqual({assignedCount:1});
  });

  it('主体更正记录均显示原公司与目标公司，完整的描述不重复拼接', async () => {
    const id = await insert('INSERT INTO contract(contract_no,factory_id,total_amount,created_by,company_id) VALUES (?,1,100,1,?)',[code+'-C',company]);
    for (const description of ['新公司 · 经办说明','原公司 → 新公司 · 再次核实']) {
      await runner.query("INSERT INTO change_log(biz_type,biz_id,field,old_value,new_value) VALUES('CONTRACT',?,'company_id','原公司',?)",[id,description]);
    }
    const logs = await withCompany(company,()=>service.history(admin,{kind:'contract',id}));
    expect(logs.map((log: {description:string})=>log.description)).toEqual(['原公司 → 新公司 · 再次核实','原公司 → 新公司 · 经办说明']);
  });

  it('签章有疑点时展示原登记公司，留待经办人核对', async () => {
    const id = await insert('INSERT INTO contract(contract_no,factory_id,total_amount,created_by) VALUES (?,1,800,1)',[code+'-C']);
    await runner.query("INSERT INTO change_log(biz_type,biz_id,field,old_value,new_value) VALUES('CONTRACT',?,'company_review_pending',?,'CHECK_TITLE:0')",[id,company]);
    const detail = await service.detail(admin,{kind:'contract',id});
    expect(detail.evidence).toContain(code+'A');
    expect(detail.evidence).toContain('签章原件');
    expect(detail.companyId).toBeNull();
    expect(detail.needsNote).toBe(true);
  });

  it('分批付款的凭证标明付款日期，明细发票标明所在行和票号', async () => {
    const voucher = '/api/v1/uploads/file?p=public%2Fvoucher.pdf';
    const invoice = '/api/v1/uploads/file?p=public%2Finvoice.pdf';
    const id = await insert('INSERT INTO payment_request(pr_no,factory_id,amount,created_by,slip_url) VALUES (?,1,800,1,?)',[code+'-P',voucher]);
    await runner.query("INSERT INTO payment_record(pr_id,pay_date,amount,slip_url,created_by) VALUES (?,'2026-11-18',600,?,1)",[id,voucher]);
    await runner.query("INSERT INTO payment_request_line(pr_id,line_no,amount,invoice_no,invoice_url,created_by) VALUES (?,2,600,'INV-12',?,1)",[id,invoice]);
    const {files} = await service.detail(admin,{kind:'payment_request',id});
    expect(files).toEqual([{name:'付款凭证 · 2026-11-18',url:voucher},{name:'第 2 行发票 · INV-12',url:invoice}]);
  });
});
