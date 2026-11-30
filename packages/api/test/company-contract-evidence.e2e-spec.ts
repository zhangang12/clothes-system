import { UserRole } from '@i9/types';
import { DataSource, QueryRunner } from 'typeorm';
import { readContractEvidence } from '../src/modules/company/company-contract-evidence';
import { DocumentKind, InternalUser } from '../src/modules/company/company-document';

describe('历史单据关联合同依据（真库事务）', () => {
  const db = new DataSource({
    type: 'mysql', host: process.env.DB_HOST ?? 'localhost', port: Number(process.env.DB_PORT ?? 3306),
    database: process.env.DB_NAME ?? 'i9_test', username: process.env.DB_USER ?? 'i9test',
    password: process.env.DB_PASS ?? 'i9test123', charset: 'utf8mb4',
  });
  const admin = { id: 1, role: UserRole.ADMIN };
  let runner: QueryRunner, code: string, company: number, otherCompany: number;
  const insert = async (sql: string, params: unknown[]) => Number((await runner.query(sql, params)).insertId);
  const evidence = (kind: DocumentKind, id: number, actor: InternalUser = admin, visible: number[] | null = null) =>
    readContractEvidence(runner.manager, actor, { kind, id }, visible);
  const contract = (suffix: string, order: number | null, owner: number | null) =>
    insert('INSERT INTO contract(contract_no,type,factory_id,order_id,company_id,total_amount,created_by) VALUES (?,\'MATERIAL\',1,?,?,100,1)', [code+suffix, order, owner]);
  const order = (suffix: string, quote: number | null) =>
    insert('INSERT INTO order_main(order_no,customer_id,quote_id,created_by) VALUES (?,1,?,1)', [code+suffix, quote]);
  const quote = (suffix: string, sample: number, customer: number, buyer: number | null = null) =>
    insert('INSERT INTO quotation(quote_no,sample_id,customer_id,buyer_id,created_by) VALUES (?,?,?,?,1)', [code+suffix, sample, customer, buyer]);
  const sample = () =>
    insert('INSERT INTO sample_garment(sample_no,style_no,customer_id,created_by) VALUES (?,\'款号\',1,1)', [code+'S']);
  const material = async (orderId: number, contractId: number) => {
    const om = await insert("INSERT INTO order_material(order_id,item_name) VALUES (?,'面料')", [orderId]);
    await insert("INSERT INTO contract_material(contract_id,order_material_id,item_name,qty,unit_price,amount) VALUES (?,?,'面料',1,10,10)", [contractId, om]);
  };
  beforeAll(() => db.initialize());
  afterAll(() => db.destroy());
  beforeEach(async () => {
    runner = db.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    code = 'E'+Date.now().toString(36);
    company = await insert('INSERT INTO company_profile(name) VALUES(?)', [code+'甲']);
    otherCompany = await insert('INSERT INTO company_profile(name) VALUES(?)', [code+'乙']);
  });
  afterEach(async () => { await runner.rollbackTransaction(); await runner.release(); });

  it('按报价和订单查表头及用料，同一合同计一次，保留每种路径', async () => {
    const s = await sample(), q = await quote('Q', s, 1), o = await order('O', q);
    const c = await contract('C', o, company);
    await material(o, c);
    const c2 = await contract('D', null, company);
    await material(o, c2);
    for (const [kind, id] of [['sample_garment', s], ['quotation', q], ['order_main', o]] as const) {
      const data = await evidence(kind, id);
      expect(data.state).toBe('single');
      expect(data.contracts.map(x => x.id)).toEqual([c, c2]);
      expect(data.contracts[0].paths).toHaveLength(2);
      expect(data.contracts[1].paths[0]).toContain(code+'O → 合同用料');
      expect(data.contracts[0].companyName).toBe(code+'甲');
    }
  });

  it('同一签章原件只签发一次，受限合同不签发', async () => {
    const s = await sample(), q = await quote('Q', s, 1), o = await order('O', q);
    const c = await contract('C', o, company);
    await material(o,c);
    await runner.query('UPDATE contract SET stamp_paper_url=? WHERE id=?', ['原件', c]);
    const files = [{ name: '签章原件', url: '/verified-url' }];
    const sign = jest.fn(() => files);
    expect((await readContractEvidence(runner.manager, admin, {kind: 'quotation',id:q}, null, sign)).contracts[0].files).toEqual(files);
    expect(sign).toHaveBeenCalledTimes(1);
    sign.mockClear();
    const actor = { id: 1, role: UserRole.BUSINESS, menu_keys: ['quotes','orders','contracts'] };
    expect(await readContractEvidence(runner.manager, actor, {kind: 'quotation',id:q}, [], sign)).toMatchObject({state: 'restricted',contracts: []});
    expect(sign).not.toHaveBeenCalled();
  });

  it('区分缺少合同、全部未归类、部分缺失和不同主体，包括没有合同的兄弟订单', async () => {
    const s = await sample(), q = await quote('Q', s, 1), o = await order('O', q);
    expect((await evidence('quotation', q)).state).toBe('none');
    const c = await contract('C', o, null);
    expect((await evidence('sample_garment', s)).state).toBe('unknown');
    const other = await order('P', q);
    await runner.query('UPDATE contract SET company_id=? WHERE id=?', [company, c]);
    expect(await evidence('quotation', q)).toMatchObject({ state: 'partial', summary: expect.stringContaining(code+'P') });
    const missing = await contract('D', other, null);
    expect((await evidence('quotation', q)).contracts.find(x=>x.id===missing)?.companyName).toBeNull();
    await runner.query('UPDATE contract SET company_id=? WHERE id=?', [otherCompany, missing]);
    expect((await evidence('sample_garment', s)).state).toBe('mixed');
    await runner.query('UPDATE contract SET deleted=1 WHERE id=?', [missing]);
    expect((await evidence('quotation', q)).state).toBe('partial');
    await runner.query('UPDATE order_main SET deleted=1 WHERE id=?', [other]);
    expect((await evidence('sample_garment', s)).state).toBe('single');
    await quote('Q2', s, 1);
    expect((await evidence('sample_garment', s)).state).toBe('partial');
  });

  it('缺少途经菜单，或报价客户、买家超出可见范围时，不返回受限编号或合同', async () => {
    const s = await sample(), q = await quote('Q', s, 1), o = await order('O', q);
    await contract('C', o, company);
    const actor = { id: 1, role: UserRole.BUSINESS, menu_keys: ['samples','quotes','orders','contracts'] };
    const limited = (menus: string[]) => ({ ...actor, menu_keys: menus });
    for (const menu of ['quotes', 'orders', 'contracts']) {
      const data = await evidence('sample_garment', s, limited(actor.menu_keys.filter(m => m!==menu)), [1]);
      expect(data).toMatchObject({ state: 'restricted', contracts: [] });
    }
    expect((await evidence('sample_garment', s, actor, [1])).state).toBe('single');
    await quote('restricted', s, 1, 9);
    expect(await evidence('sample_garment', s, actor, [1])).toMatchObject({ state: 'restricted', contracts: [] });
    expect(await evidence('quotation', q, actor, [])).toMatchObject({ state: 'restricted', contracts: [] });
  });

  it('付款核对直接合同和经对账明细取得的合同，未授权对账时不暴露合同', async () => {
    const c = await contract('C', null, company), d = await contract('D', null, otherCompany);
    const r = await insert('INSERT INTO reconciliation(reconcile_no,contract_id,total_amount,created_by) VALUES (?,NULL,100,1)',[code+'R']);
    const sh = await insert('INSERT INTO contract_shipment(contract_id,qty) VALUES (?,1)', [d]);
    await insert("INSERT INTO reconciliation_shipment(reconcile_id,shipment_id,item_name,snapshot_unit_price,qty,amount) VALUES (?,?,'面料',10,1,10)", [r,sh]);
    const p = await insert('INSERT INTO payment_request(pr_no,contract_id,amount,factory_id,created_by) VALUES (?,?,10,1,1)',[code+'P',c]);
    await insert("INSERT INTO payment_request_line(pr_id,reconcile_id,line_type,amount,created_by) VALUES (?,?,'RECONCILE',10,1)", [p,r]);
    expect((await evidence('reconciliation', r)).contracts[0].paths).toEqual(['对账单 '+code+'R → 发货批次']);
    const data = await evidence('payment_request', p);
    expect(data.state).toBe('mixed');
    expect(data.contracts.map(x=>x.id)).toEqual([c,d]);
    const clerk = {id:1,role:UserRole.FINANCE,menu_keys:['payments','contracts']};
    expect(await evidence('payment_request', p, clerk)).toMatchObject({state:'restricted',contracts:[]});
    await runner.query("UPDATE payment_request_line SET line_status='REJECTED' WHERE pr_id=?",[p]);
    expect((await evidence('payment_request', p, clerk)).state).toBe('single');
    await insert("INSERT INTO payment_request_line(pr_id,line_type,amount,created_by) VALUES (?,'EXPENSE',10,1)", [p]);
    expect((await evidence('payment_request', p, clerk)).state).toBe('partial');
    await runner.query("UPDATE payment_request_line SET line_status='REJECTED' WHERE pr_id=?",[p]);
    expect((await evidence('payment_request', p)).state).toBe('single');
  });

  it('出口发票保留未关联合同的款项，清关单据仅列实际关联订单', async () => {
    const o = await order('O',null), c = await contract('C',o,company);
    const inv = await insert('INSERT INTO export_invoice(invoice_no) VALUES (?)', [code+'I']);
    await insert('INSERT INTO export_invoice_item(invoice_id,order_id,amount) VALUES (?,?,10)', [inv,o]);
    await insert('INSERT INTO export_invoice_item(invoice_id,order_id,amount) VALUES (?,NULL,10)', [inv]);
    expect(await evidence('export_invoice', inv)).toMatchObject({state:'partial', contracts:[{id:c}]});
    const customs = await insert('INSERT INTO customs_doc(title) VALUES (?)', [code+'清关']);
    await insert('INSERT INTO customs_doc_order(doc_id,order_id) VALUES (?,?)', [customs,o]);
    expect(await evidence('customs_doc', customs)).toMatchObject({state:'single', contracts:[{id:c}]});
  });

  it('预付款分摊合同、补料原合同和结算订单都可核对', async () => {
    const o = await order('O',null), c = await contract('C',o,company), d = await contract('D',null,null);
    await runner.query('UPDATE contract SET parent_id=? WHERE id=?',[c,d]);
    expect((await evidence('contract', d)).contracts[0].id).toBe(c);
    const h = await insert('INSERT INTO prepayment(factory_id,contract_id,amount,balance,pay_date,created_by) VALUES(1,?,10,10,CURRENT_DATE,1)',[c]);
    await insert('INSERT INTO prepayment_contract(prepayment_id,contract_id,allocated_amount) VALUES (?,?,5)',[h,d]);
    expect((await evidence('prepayment', h)).state).toBe('partial');
    const st = await insert('INSERT INTO settlement(settlement_no,order_id,created_by) VALUES (?,?,1)',[code+'ST',o]);
    expect((await evidence('settlement', st)).contracts[0].id).toBe(c);
  });
});
