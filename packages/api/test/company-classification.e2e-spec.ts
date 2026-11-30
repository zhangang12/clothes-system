import { UserRole } from '@i9/types';
import { DataSource, QueryRunner } from 'typeorm';
import { withCompany } from '../src/common/company-scope';
import { FileService } from '../src/common/services/file.service';
import { CompanyQueueService } from '../src/modules/company/company-queue.service';
import { CustomerService } from '../src/modules/customer/customer.service';

describe('#188 历史归类（真库事务）', () => {
  const db = new DataSource({
    type: 'mysql', host: process.env.DB_HOST ?? 'localhost', port: Number(process.env.DB_PORT ?? 3306),
    database: process.env.DB_NAME ?? 'i9_test', username: process.env.DB_USER ?? 'i9test',
    password: process.env.DB_PASS ?? 'i9test123', charset: 'utf8mb4',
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
      {visibleCustomerIds: async () => null} as unknown as CustomerService, {} as FileService);
    code = 'H' + Date.now().toString(36);
    company = await insert('INSERT INTO company_profile(name) VALUES(?)',[code+'A']);
    otherCompany = await insert('INSERT INTO company_profile(name) VALUES(?)',[code+'B']);
  });
  afterEach(async () => { await runner.rollbackTransaction(); await runner.release(); });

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
