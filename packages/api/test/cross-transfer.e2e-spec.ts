import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { initApp, getApp, financeAuth, adminAuth } from './e2e-helpers';

describe('达泰出口、滔远接单，历史出口票定向更正（MySQL）', () => {
  const tag = 'TX' + Date.now().toString(36).toUpperCase();
  let db: DataSource;
  let datex: number, taoyuan: number, invoice: number, first: number, second: number;
  let no: string, receipt: number;
  const inserted: [string, number][] = [];
  const add = async (table: string, obj: object) => {
    const fields = Object.keys(obj).map(key => '`' + key + '`=?').join(',');
    const id = Number((await db.query('INSERT INTO ' + table + ' SET ' + fields, Object.values(obj))).insertId);
    inserted.push([table, id]);
    return id;
  };
  const post = (path: string, data: object, company = taoyuan, auth = financeAuth()) =>
    request(getApp().getHttpServer()).post('/api/v1/company-scope/' + path)
      .set({ ...auth, 'x-company-profile-id': String(company) }).send(data);
  const preview = (keepOrderCompany = true) =>
    post('export_invoice/' + invoice + '/transfer-preview', { companyId: datex, keepOrderCompany });
  const apply = (version: string, keepOrderCompany = true) =>
    post('export_invoice/' + invoice + '/transfer', { companyId: datex, keepOrderCompany, version });
  beforeAll(async () => {
    await initApp();
    db = getApp().get(DataSource);
    datex = await add('company_profile', { name: '南京达泰服装有限公司', short_name: '达泰', tax_no: tag + 'A' });
    taoyuan = await add('company_profile', { name: '江苏滔远体育户外用品有限公司', short_name: '滔远', tax_no: tag + 'B' });
    const [admin] = await db.query("SELECT id FROM sys_user WHERE username='e2e_admin'");
    await add('sys_config', { cfg_key: 'settlement_companies.' + admin.id, cfg_value: JSON.stringify([taoyuan]) });
  });
  beforeEach(async () => {
    no = tag.slice(-4) + inserted.length + 'S26DTX0107';
    invoice = await add('export_invoice', { invoice_no: no, company_id: taoyuan, total_amount: 26580.4 });
    const order = (style_no: string, suffix: string) => add('order_main', {
      company_id: taoyuan, order_no: no + suffix, customer_id: 1, style_no, created_by: 1,
    });
    first = await order('I27.105.00563', '-1');
    second = await order('I27.115.08567', '-2');
    await add('export_invoice_item', { invoice_id: invoice, order_id: first, amount: 19800 });
    await add('export_invoice_item', { invoice_id: invoice, order_id: second, amount: 6780.4 });
    receipt = await add('invoice_receipt', { invoice_id: invoice, amount: 25756.79, conversion_rate: 6.6622, receipt_date: '2026-11-18' });
    await add('invoice_receipt_fee', { invoice_id: invoice, receipt_id: receipt, fee_type: 'DISCOUNT_INTEREST',
      amount: 823.61, payer: 'COMPANY', status: 'CONFIRMED', updated_by: 1 });
  });
  afterAll(async () => {
    for (const [table, id] of inserted.reverse()) {
      if (table === 'export_invoice') await db.query("DELETE FROM change_log WHERE biz_type='EXPORT_INVOICE' AND biz_id=?", [id]);
      await db.query('DELETE FROM ' + table + ' WHERE id=?', [id]);
    }
  });

  it('财务仅转发票，保留原订单、合同和扣费，不能再从订单或发票整组改回', async () => {
    const contract = await add('contract', { company_id: taoyuan, order_id: first, type: 'MATERIAL', factory_id: 1,
      contract_no: no, total_amount: 500, created_by: 1 });
    const group = (await preview(false).expect(201)).body.data;
    expect(group.canKeepOrderCompany).toBe(true);
    expect(group.documents).toHaveLength(4);
    await apply(group.version).expect(409);
    const split = (await preview().expect(201)).body.data;
    expect(split.blockers).toEqual([]);
    expect(split.documents.map(row => row.no)).toEqual([no]);
    expect(split.retainedOrders).toEqual([no + '-1', no + '-2']);
    await apply(split.version, false).expect(409);
    await apply(split.version).expect(201);
    const [row] = await db.query(`SELECT e.company_id,r.amount,f.amount fee,f.status FROM export_invoice e
      JOIN invoice_receipt r ON r.invoice_id=e.id JOIN invoice_receipt_fee f ON f.receipt_id=r.id WHERE e.id=?`, [invoice]);
    expect([+row.company_id, +row.amount, +row.fee, row.status]).toEqual([datex, 25756.79, 823.61, 'CONFIRMED']);
    const original = await db.query('SELECT company_id FROM order_main WHERE id IN (?,?) UNION ALL SELECT company_id FROM contract WHERE id=?',
      [first,second,contract]);
    expect(original.map(r => +r.company_id)).toEqual([taoyuan,taoyuan,taoyuan]);
    const reverse = await post('export_invoice/' + invoice + '/transfer-preview', { companyId: taoyuan }, datex).expect(201);
    expect(reverse.body.data.blockers.join()).toContain('跨公司');
    const linked = await post('order_main/' + first + '/transfer-preview', { companyId: datex }, taoyuan, adminAuth()).expect(201);
    expect(linked.body.data.blockers.join()).toContain('跨公司');
  });

  it('原核销即使在达泰也拦截，原滔远草稿和已确认记录不能随票更正', async () => {
    const id = await add('settlement', { company_id: taoyuan, order_id: first, settlement_no: no });
    const match = await add('export_tax_refund_match', { company_id: datex, contract_no: no, bank_statement_id: 1,
      matched_amount: 20424.95, invoice_tax_total: 20424.95, created_by: 1, settlement_synced: 1,
      sync_detail: JSON.stringify([{ settlement_id: id, order_id: first, amount: 20424.95 }]) });
    const split = (await preview().expect(201)).body.data;
    expect(split.blockers.join()).toContain('撤销原核销');
    expect(split.blockers.join()).toContain('旧草稿');
    await apply(split.version).expect(409);
    const group = (await preview(false).expect(201)).body.data;
    expect(group.blockers.join()).toContain('退税核销');
    await db.query("UPDATE export_tax_refund_match SET contract_no=?,sync_detail=? WHERE id=?",
      [no + '-extra', JSON.stringify({ entries: [{ settlement_id: id }] }),match]);
    expect((await preview(false).expect(201)).body.data.blockers.join()).toContain('退税核销');
    await db.query("UPDATE settlement SET status='CONFIRMED' WHERE id=?", [id]);
    expect((await preview().expect(201)).body.data.blockers.join()).toContain('确认结算');
  });

  it('无双主体授权、伪造参数、失效订单和预览后收汇改动均拦截', async () => {
    await post('export_invoice/' + invoice + '/transfer-preview', { companyId: datex, keepOrderCompany: true }, taoyuan, adminAuth()).expect(403);
    await post('export_invoice/' + invoice + '/transfer-preview', { companyId: datex, keepOrderCompany: 'false' }).expect(400);
    await post('order_main/' + first + '/transfer-preview', { companyId: datex, keepOrderCompany: true }, taoyuan, adminAuth()).expect(403);
    const split = (await preview().expect(201)).body.data;
    await db.query('UPDATE invoice_receipt SET available_cny=150000 WHERE id=?', [receipt]);
    await apply(split.version).expect(409);
    await db.query('UPDATE order_main SET deleted=1 WHERE id=?', [second]);
    expect((await preview().expect(201)).body.data.blockers.join()).toContain('有效原订单');
    expect(+(await db.query('SELECT company_id FROM export_invoice WHERE id=?', [invoice]))[0].company_id).toBe(taoyuan);
  });

  it('同一订单上还有滔远的其他发票，或 PO 为非梧人民币收款时不能转出', async () => {
    const other = await add('export_invoice', { invoice_no: no + '-2', company_id: taoyuan, total_amount: 500 });
    await add('export_invoice_item', { invoice_id: other, order_id: second, amount: 500 });
    await add('order_size_matrix', { order_id: first, matrix_data: JSON.stringify({ pos: [{ payment_route: 'FEIWU' }] }) });
    const plan = (await preview().expect(201)).body.data;
    expect(plan.blockers.join()).toContain('另有未归入达泰');
    expect(plan.blockers.join()).toContain('人民币收款');
    await apply(plan.version).expect(409);
  });
});
