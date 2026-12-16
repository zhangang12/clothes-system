import { JwtService } from '@nestjs/jwt';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { adminAuth, authHeader, financeAuth, getApp, initApp } from './e2e-helpers';

describe('反馈 #222 跨款合同行核实订单用料（MySQL）', () => {
  const tag = 'L' + Date.now().toString(36).toUpperCase();
  const records: [string, number][] = [];
  let db: DataSource, company: number, other: number, contract: number, line: number,
    target: number, wrongCustomer: number, draft: number, order: number;
  const url = () => '/api/v1/settlements/material-link/' + line;
  const auth = () => ({ ...financeAuth(), 'x-company-profile-id': String(company) });
  const web = () => request(getApp().getHttpServer());
  async function add(table: string, row: Record<string, unknown>) {
    const sql = 'INSERT INTO ' + table + ' (' + Object.keys(row).join(',') + ') VALUES (' + Object.keys(row).map(() => '?').join(',') + ')';
    const result = await db.query(sql, Object.values(row));
    const id = Number(result.insertId);
    records.push([table, id]);
    return id;
  }
  const preview = async () => (await web().get(url()).set(auth()).expect(200)).body.data;
  const bind = (revision: string, materialId = target) => web().patch(url()).set(auth())
    .send({ materialId, revision, basis: '核对合同明细及原订单用料' });

  beforeAll(async () => {
    await initApp();
    db = getApp().get(DataSource);
    company = await add('company_profile', { name: tag + '本司' });
    other = await add('company_profile', { name: tag + '其他公司' });
    const createOrder = (n: string, style_no: string, customer_id = 1, company_id = company) =>
      add('order_main', { order_no: tag + n, style_no, company_id, customer_id, created_by: 1 });
    const head = await createOrder('H', 'MNA263M520');
    order = await createOrder('T', 'MNA263F522');
    const createMaterial = (order_id: number, item_name = '0.1双面胶') =>
      add('order_material', { order_id, item_name, total_purchase: 66.1878, unit_price: 15 });
    target = await createMaterial(order);
    await createMaterial(head);
    await createMaterial(order, '0.3双面胶');
    wrongCustomer = await createMaterial(await createOrder('W', 'MNA263F522', 2));
    await createMaterial(await createOrder('X', 'MNA263F522', 1, other));
    contract = await add('contract', { contract_no: tag + 'C', order_id: head, company_id: company,
      type: 'MATERIAL', factory_id: 1, total_amount: 2700, created_by: 1, portal_status: 'STAMPED' });
    const row = { contract_id: contract, item_name: '0.1双面胶', unit_price: 15 };
    line = await add('contract_material', { ...row, style_no: 'MNA263F522', qty: 70, amount: 1050 });
    await add('contract_material', { ...row, style_no: 'MNA263M522', qty: 110, amount: 1650 });
    const shipment_id = await add('contract_shipment', { contract_id: contract, qty: 70, approval_status: 'APPROVED' });
    await add('contract_shipment_item', { shipment_id, material_id: line, qty: 70 });
    draft = await add('settlement', { settlement_no: tag + 'D', order_id: order, company_id: company });
  });

  afterAll(async () => {
    if (contract) await db.query("DELETE FROM change_log WHERE biz_type='CONTRACT' AND biz_id=?", [contract]);
    for (const [table, id] of records.reverse()) await db.query('DELETE FROM ' + table + ' WHERE id=?', [id]);
  });

  it('只允许本司财务及管理岗并校验结算菜单', async () => {
    await web().get(url()).set({ ...adminAuth(), 'x-company-profile-id': String(other) }).expect(404);
    for (const [role, menus] of [['BUSINESS', ['settlements']], ['FINANCE', ['orders']]] as const) {
      const username = tag + role;
      const sub = await add('sys_user', { username, password: 'unusable', real_name: tag, role, status: 1, menu_keys: JSON.stringify(menus) });
      const token = getApp().get(JwtService).sign({ sub, username, role, type: 'admin' });
      const headers = { ...authHeader(token), 'x-company-profile-id': String(company) };
      await web().get(url()).set(headers).expect(403);
      await web().patch(url()).set(headers).send({}).expect(403);
    }
  });

  it('排除同名异款、同款异客、异司用料，拦截过期、重复手填、已确认及利润锁', async () => {
    const { candidates, revision } = await preview();
    expect(candidates.map(m => +m.id)).toEqual([target]);
    await bind(revision, wrongCustomer).expect(400);
    await bind('0'.repeat(64)).expect(409);
    await web().patch(url()).set(auth()).send({ revision, materialId: target, basis: ' ' }).expect(400);
    const edits = JSON.stringify({ rows: [{ key: String(target), amount: 1050 }] });
    await db.query('UPDATE settlement SET cost_sheet_edits=? WHERE id=?', [edits, draft]);
    await bind(revision).expect(409);
    await db.query("UPDATE settlement SET status='CONFIRMED',cost_sheet_edits=NULL WHERE id=?", [draft]);
    await bind(revision).expect(409);
    await db.query("UPDATE settlement SET status='DRAFT',profit_reviewed_at=NOW() WHERE id=?", [draft]);
    await bind(revision).expect(409);
    await db.query('UPDATE settlement SET profit_reviewed_at=NULL WHERE id=?', [draft]);
  });

  it('同一行并发只写一次，保留合同与订单各自数量，刷新后来源、实发及金额一致', async () => {
    const sheet = async () => (await web().get('/api/v1/settlements/' + draft + '/order-costs').set(auth()).expect(200)).body.data.worksheet;
    const before = await sheet();
    expect(before.pending.map(p => p.missing_material_line_id)).toEqual([String(line)]);
    const { revision } = await preview();
    const responses = await Promise.all([bind(revision), bind(revision)]);
    expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
    const after = await sheet();
    expect(after.pending).toHaveLength(0);
    expect(after.sources.find(s => +s.key === target)).toMatchObject({
      ordered: 66.1878, shipped: 70, contract_amount: 1050, price: 15, documents: [tag + 'C'],
    });
    const rows = await db.query('SELECT order_material_id,qty,amount FROM contract_material WHERE contract_id=? ORDER BY id', [contract]);
    expect(rows.map(r => [+r.order_material_id, +r.qty, +r.amount])).toEqual([[target, 70, 1050], [0, 110, 1650]]);
    expect(await db.query("SELECT id FROM change_log WHERE biz_type='CONTRACT' AND biz_id=? AND field='补充用料来源'", [contract])).toHaveLength(1);
  });
});
