import { withCompany } from '../src/common/company-scope';
import { DataSource, QueryRunner } from 'typeorm';
import { readContractPrepaymentBalances } from '../src/modules/payment/contract-prepayment-balance';

describe('#189 合同未付金额（MySQL 回滚事务）', () => {
  const db = new DataSource({
    type: 'mysql', host: process.env.DB_HOST ?? 'localhost', port: Number(process.env.DB_PORT ?? 3306),
    username: process.env.DB_USER ?? 'i9test', password: process.env.DB_PASS ?? 'i9test123',
    database: process.env.DB_NAME ?? 'i9_test',
  });
  let tx: QueryRunner, factory: number, seq = 0;
  const ref = () => 'T189' + Date.now().toString(36) + (++seq);
  async function insert(table: string, data: Record<string, unknown>) {
    const keys = Object.keys(data);
    const result = await tx.query('INSERT INTO ' + table + ' (' + keys.join(',') + ') VALUES (' +
      keys.map(() => '?').join(',') + ')', Object.values(data));
    return +result.insertId;
  }
  const contract = (amount: number, extra = {}) => insert('contract', {contract_no: ref(), type: 'MATERIAL',
    factory_id: factory, total_amount: amount, created_by: 1, ...extra});
  const advance = (id: number, amount: number, extra = {}) => insert('prepayment', {factory_id: factory, contract_id: id,
    amount, balance: amount, pay_date: '2026-11-30', created_by: 1, ...extra});
  const link = (pid: number, cid: number, amount?: number) => insert('prepayment_contract',
    {prepayment_id: pid, contract_id: cid, allocated_amount: amount ?? null});
  const payment = (amount: number, extra = {}) => insert('payment_request', {factory_id: factory, type: 'CONTRACT',
    pr_no: ref(), amount, created_by: 1, ...extra});
  const rec = (cid: number | null, amount: number, extra = {}) => insert('reconciliation', {factory_id: factory,
    contract_id: cid, reconcile_no: ref(), type: 'CONTRACT', total_amount: amount, created_by: 1, ...extra});
  const line = (pr: number, rid: number, amount: number, extra = {}) => insert('payment_request_line', {pr_id: pr,
    reconcile_id: rid, amount, line_status: 'APPROVED', line_type: 'RECONCILE', created_by: 1, ...extra});
  const cashRow = (pr: number, amount: number) => insert('payment_record', {pr_id: pr, amount, pay_date: '2026-11-30', created_by: 1});
  async function batch(rid: number, cid: number, amount: number) {
    const shipment = await insert('contract_shipment', {contract_id: cid, qty: 1, amount});
    await insert('reconciliation_shipment', {reconcile_id: rid, contract_id: cid, shipment_id: shipment,
      amount, qty: 1, snapshot_unit_price: amount, item_name: '样布'});
  }
  const read = (...ids: number[]) => readContractPrepaymentBalances(tx.manager, factory, ids);
  beforeAll(() => db.initialize());
  beforeEach(async () => {
    tx = db.createQueryRunner();
    await tx.connect();
    await tx.startTransaction();
    factory = await insert('factory', {factory_no: ref(), name: '回滚测试'});
  });
  afterEach(async () => { await tx.rollbackTransaction(); await tx.release(); });
  afterAll(() => db.isInitialized && db.destroy());

  it('#188 同厂分公司：已付的待归类货款只冻结相关合同余额，归类后才计入所属公司', async () => {
    const companyA = await insert('company_profile', { name: ref() });
    const companyB = await insert('company_profile', { name: ref() });
    const a = await contract(6000, { company_id: companyA });
    const otherA = await contract(100, { company_id: companyA });
    const b = await contract(3200, { company_id: companyB });
    const pending = await contract(200);
    await advance(b, 200, { company_id: companyB });
    const rid = await rec(a, 4000, { company_id: companyA });
    const pr = await payment(3000, { paid_total: 3000, approval_status: 'PAID' });
    await line(pr, rid, 3000);
    await withCompany(companyA, async () => {
      await expect(read(b)).rejects.toThrow();
      await expect(read(pending)).rejects.toThrow();
      const account = await read(a, otherA);
      expect(account.contracts.map(r => r.remaining)).toEqual([null, 100]);
      expect(account.contracts[0].cash_paid_amount).toBe(0);
      expect(account.group_remaining).toBeNull();
    });
    await withCompany(companyB, async () => {
      expect((await read(b)).group_remaining).toBe(3000);
      await expect(read(a)).rejects.toThrow();
    });
    await tx.query('UPDATE payment_request SET company_id=? WHERE id=?', [companyA, pr]);
    // 单头有付款凭证，但关联对账仍待核对时，同样不能把已经转出的 3,000 元再次作为可预付余额。
    await tx.query('UPDATE reconciliation SET company_id=NULL WHERE id=?', [rid]);
    expect((await withCompany(companyA, () => read(a))).group_remaining).toBeNull();
    await tx.query('UPDATE reconciliation SET company_id=? WHERE id=?', [companyA, rid]);
    expect((await withCompany(companyA, () => read(a))).contracts[0])
      .toMatchObject({ cash_paid_amount: 3000, prepaid_amount: 0, remaining: 3000 });
  });

  it('1 万元合同预付 3 千，另转 2 千后余 5 千；仅审批、预付冲抵和未关联货款均不重复扣除', async () => {
    const c = await contract(10000);
    const p = await advance(c, 3000, {used_amount: 1500, balance: 1500});
    await link(p, c);
    const rid = await rec(c, 3500);
    const pr = await payment(3500, {reconcile_id: rid, prepay_offset: 1500, actual_pay: 2000, approval_status: 'APPROVED'});
    await line(pr, rid, 3500);
    await payment(1500, {contract_id: c, prepay_offset: 1500, actual_pay: 0, approval_status: 'PAID'});
    const unknown = await payment(80, {approval_status: 'PAID', actual_pay: 80});
    await cashRow(unknown, 80);
    await payment(900, {type: 'NO_CONTRACT', paid_total: 900});
    expect((await read(c)).group_remaining).toBe(7000);
    await cashRow(pr, 500);
    await tx.query('UPDATE payment_request SET paid_total=500 WHERE id=?', [pr]);
    expect((await read(c)).group_remaining).toBe(6500);
    await cashRow(pr, 1500);
    await tx.query("UPDATE payment_request SET paid_total=2000,approval_status='PAID' WHERE id=?", [pr]);
    const report = await read(c);
    expect(report.contracts[0]).toMatchObject({prepaid_amount: 3000, cash_paid_amount: 2000, remaining: 5000});
    expect(report.unlinked_cash_count).toBe(1);
    const direct = await payment(21.0001, {contract_id: c, paid_total: 21.0001, approval_status: 'APPROVED'});
    await cashRow(direct, 21.0001);
    await payment(10, {contract_id: c, prepay_offset: 7, approval_status: 'PAID'}); // early PAID without cash record
    expect((await read(c)).group_remaining).toBe(4975.9999);
  });

  it('反馈原例的两份合同合计已付清，历史合并款仅计一次；逐份核实后余额可查', async () => {
    const a = await contract(325467), b = await contract(169885.1), other = await contract(50);
    await advance(a, 151360);
    await advance(b, 86625);
    expect((await read(a,b)).contracts.map(c => c.remaining)).toEqual([174107,83260.1]);
    const shared = await advance(a, 257367.1);
    await link(shared, a); await link(shared, b);
    expect((await read(a)).group_remaining).toBeNull();
    const report = await read(a, b);
    expect(report.group_remaining).toBe(0);
    expect(report.contracts.map(c => c.remaining)).toEqual([null,null]);
    expect(report.issues).toHaveLength(1);
    expect(report.issues[0]).toMatchObject({type: 'prepayment', source_id: shared, amount: 257367.1});
    expect((await read(a,b,other)).group_remaining).toBe(50);
    await tx.query('UPDATE prepayment_contract SET allocated_amount=IF(contract_id=?,174107,83260.1) WHERE prepayment_id=?', [a,shared]);
    expect((await read(a,b)).contracts.map(c => c.remaining)).toEqual([0,0]);
  });

  it('合并付款分批到账时仅能计算整组余额，整笔付清后按已批对账单行确认各合同金额', async () => {
    const a = await contract(1000), b = await contract(1000), c = await contract(40);
    const ra = await rec(a,300), rb = await rec(b,200), rc = await rec(c,40);
    const p = await payment(500, {paid_total: 100, approval_status: 'APPROVED'});
    await line(p,ra,300); await line(p,rb,200);
    await line(p,rc,40,{line_status:'REJECTED'});
    await line(p,rc,40,{line_status:'PENDING',added_after_approval:1});
    expect((await read(a)).group_remaining).toBeNull();
    expect((await read(a,b)).group_remaining).toBe(1900);
    expect((await read(c)).group_remaining).toBe(40);
    await tx.query("UPDATE payment_request SET paid_total=500,approval_status='PAID' WHERE id=?", [p]);
    expect((await read(a,b)).contracts.map(r => r.remaining)).toEqual([700,800]);
    await tx.query('UPDATE payment_request SET paid_total=400,prepay_offset=100 WHERE id=?',[p]);
    expect((await read(a,b)).group_remaining).toBe(1600);
    expect((await read(a)).contracts[0].remaining).toBeNull();
  });

  it('跨合同发货批次全额付款按行归属，含整单调整时只认整组，补料并入原合同按母合同记账', async () => {
    const a = await contract(1000), b = await contract(1000), child = await contract(100,{type:'SUPPLEMENT',parent_id:a});
    const r = await rec(null,250);
    await batch(r,a,90); await batch(r,b,160);
    const p = await payment(250,{reconcile_id:r,paid_total:250,approval_status:'PAID'});
    expect((await read(a,b)).contracts.map(c => c.cash_paid_amount)).toEqual([90,160]);
    await tx.query('UPDATE reconciliation SET total_amount=240 WHERE id=?',[r]);
    await tx.query('UPDATE payment_request SET amount=240,paid_total=240 WHERE id=?',[p]);
    expect((await read(a)).group_remaining).toBeNull();
    expect((await read(a,b)).group_remaining).toBe(1760);
    const parent = await rec(a,50);
    await batch(parent,child,50);
    await payment(50,{reconcile_id:parent,paid_total:50,approval_status:'PAID'});
    expect((await read(child)).group_remaining).toBe(100);
    expect((await read(a,b)).group_remaining).toBe(1710);
  });

  it('异厂、无效编号和外币合同均不能误算人民币余额',async () => {
    const c = await contract(100,{currency:'USD'});
    expect((await read(c)).contracts[0]).toMatchObject({currency:'USD',remaining:null});
    expect((await read(c)).group_remaining).toBeNull();
    await expect(readContractPrepaymentBalances(tx.manager,factory+1,[c])).rejects.toThrow('不属于该工厂');
    await expect(read(1.1)).rejects.toThrow('请选择');
  });

  it('早期对账单缺工厂标记时按合同核实；含未知来源的合并付款只能认已明确的实付行', async () => {
    const a = await contract(500);
    const legacy = await rec(a, 20, {factory_id: null});
    await payment(20, {reconcile_id: legacy, paid_total: 20});
    const old = await rec(null, 15);
    const both = await payment(35, {paid_total: 10});
    await line(both, legacy, 20);
    await line(both, old, 15);
    const partial = await read(a);
    expect(partial.group_remaining).toBeNull();
    expect(partial.contracts[0].cash_paid_amount).toBe(20);
    expect(partial.unlinked_cash_count).toBe(1);
    await tx.query('UPDATE payment_request SET paid_total=35 WHERE id=?', [both]);
    const full = await read(a);
    expect(full.contracts[0].remaining).toBe(460);
    expect(full.unlinked_cash_count).toBe(1);
  });
});
