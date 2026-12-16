import { JwtService } from '@nestjs/jwt';
import { UserRole } from '@i9/types';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { initApp, getApp, financeAuth } from './e2e-helpers';
import { withCompany } from '../src/common/company-scope';
import { ExportInvoiceService } from '../src/modules/invoice/export-invoice.service';

describe('出口发票跨主体引用原订单（MySQL）', () => {
  const tag = 'CI' + Date.now().toString(36).toUpperCase();
  const url = '/api/v1/export-invoices';
  const http = () => request(getApp().getHttpServer());
  let db: DataSource, company: number, cost: number, order: number, own: number, fin: number;
  let restricted: { Authorization: string; 'x-company-profile-id': string };
  const finance = (id = company) => ({ ...financeAuth(), 'x-company-profile-id': String(id) });
  const created: [string, number][] = [];
  const insert = async (table: string, fields: object) => {
    const params = Object.values(fields);
    const columns = Object.keys(fields).map(k => '`' + k + '`').join(',');
    const result = await db.query('INSERT INTO ' + table + ' (' + columns + ') VALUES (' + params.map(() => '?').join(',') + ')', params);
    const id = Number(result.insertId);
    created.push([table, id]);
    return id;
  };
  const row = () => ({ order_id: order, style_no: tag, po_no: 'PO-1', bds_order_no: 'BDS-1', amount: 19800 });
  const payload = () => ({ invoice_no: tag, order_company_id: cost, items: [row()] });

  beforeAll(async () => {
    await initApp();
    db = getApp().get(DataSource);
    company = await insert('company_profile', { name: '南京达泰服装有限公司', short_name: '达泰', tax_no: tag + 'A' });
    cost = await insert('company_profile', { name: '江苏滔远体育户外用品有限公司', short_name: '滔远', tax_no: tag + 'B' });
    fin = +(await db.query("SELECT id FROM sys_user WHERE username='e2e_finance'"))[0].id;
    const limit = await insert('sys_user', { username: tag, password: 'disabled', role: 'FINANCE', real_name: '单主体财务', status: 1 });
    await insert('sys_config', { cfg_key: 'settlement_companies.' + limit, cfg_value: JSON.stringify([company]) });
    const token = getApp().get(JwtService).sign({ sub: limit, username: tag, role: 'FINANCE', type: 'admin' });
    restricted = { Authorization: 'Bearer ' + token, 'x-company-profile-id': String(company) };
    for (const id of [company, cost]) {
      const oid = await insert('order_main', { order_no: tag + id, company_id: id, style_no: tag, customer_id: 1, customer_po: 'PO-1', qty_total: 2400, created_by: fin });
      if (id === company) own = oid;
      else order = oid;
      const pos = [{ po_no: 'PO-1', bds_order_no: 'BDS-1', payment_route: 'DIRECT' }, { po_no: 'PO-2', payment_route: 'FEIWU' }];
      await insert('order_size_matrix', { order_id: oid, matrix_data: JSON.stringify({ pos }) });
    }
  });
  afterAll(async () => {
    if (company && cost) {
      const invoices = (await db.query('SELECT id FROM export_invoice WHERE company_id IN (?)', [[company, cost]])).map(r => r.id);
      if (invoices.length) {
        for (const table of ['invoice_receipt', 'export_invoice_item']) await db.query('DELETE FROM ' + table + ' WHERE invoice_id IN (?)', [invoices]);
        await db.query('DELETE FROM export_invoice WHERE id IN (?)', [invoices]);
      }
    }
    for (const [table, id] of created.reverse()) await db.query('DELETE FROM ' + table + ' WHERE id=?', [id]);
  });

  it('同款同 PO 默认只查本司，明确选择滔远才查原订单，附件不会按款号盲选', async () => {
    const endpoint = url + '/order-options';
    const sources = await http().get(url + '/cost-order-source').set(finance()).expect(200);
    expect(sources.body.data.id).toBe(cost);
    const local = await http().get(endpoint).set(finance()).query({ keyword: tag }).expect(200);
    expect(local.body.data.map(r => +r.id)).toEqual([own]);
    const query = { keyword: tag, order_company_id: cost };
    const foreign = await http().get(endpoint).set(finance()).query(query).expect(200);
    expect(foreign.body.data.map(r => +r.id)).toEqual([order]);
    await http().get(endpoint).set(restricted).query(query).expect(403);
    await http().get(endpoint).set(finance(cost)).query({ ...query, order_company_id: company }).expect(403);
    const invoice = getApp().get(ExportInvoiceService);
    const matches = await withCompany(company, () => invoice.matchImportOrders(
      [{ ...row(), order_no: '' }, { style_no: tag, order_no: '', amount: 1 },
        { style_no: tag, po_no: 'PO-2', order_no: '', amount: 1 }], cost, { id: fin, role: UserRole.FINANCE }));
    expect(matches.map(i => i.order_id)).toEqual([order, null, null]);
  });

  it('拒绝越权、异司、漏选、款号、PO、BDS 不实及人民币收款订单', async () => {
    const post = (body: object) => http().post(url).set(finance()).send(body);
    await http().post(url).set(restricted).send(payload()).expect(403);
    await post({ ...payload(), order_company_id: undefined }).expect(400);
    await post({ ...payload(), order_company_id: 999999 }).expect(403);
    for (const field of [{ order_id: own }, { order_id: null }, { style_no: 'X' }, { po_no: 'X' }, { po_no: 'PO-2', bds_order_no: null }, { bds_order_no: 'X' }]) {
      await post({ ...payload(), items: [row(), { ...row(), ...field }] }).expect(400);
    }
  });

  it('达泰登记并修改，保留滔远订单，限制跨公司重开票及移除已结算订单', async () => {
    const res = await http().post(url).set(finance()).send(payload()).expect(201);
    const id = +res.body.data.id;
    const path = url + '/' + id;
    const detail = async () => (await http().get(path).set(finance()).expect(200)).body.data;
    const invoice = await detail();
    expect(+invoice.company_id).toBe(company);
    expect(+invoice.items[0].order_id).toBe(order);
    expect(invoice.items[0]).toMatchObject({ order_company_id: cost, order_company_name: '滔远', order_no: tag + cost, order_qty: 2400 });
    const redacted = (await http().get(path).set(restricted).expect(200)).body.data;
    expect(redacted.items[0]).toMatchObject({ order_id: null, order_restricted: true });
    expect(redacted.items[0].order_no).toBeUndefined();
    expect((await http().get(url).set(restricted).expect(200)).body.data[0].items[0].order_id).toBeNull();
    await http().get(path).set(finance(cost)).expect(404);
    await http().put(path).set(restricted).send({ edit_version: invoice.edit_version, invoice_no: tag, items: [{ amount: 1 }] }).expect(403);
    await http().delete(path).set(restricted).expect(403);
    await http().put(path).set(finance()).send({ ...payload(), order_company_id: undefined, edit_version: invoice.edit_version }).expect(400);
    await http().put(path).set(finance()).send({ ...payload(), edit_version: invoice.edit_version, remark: '核对' }).expect(200);
    await http().post(url).set(finance(cost)).send({ invoice_no: tag + 'C', items: [row()] }).expect(409);
    const check = (await http().get(path + '/check').set(finance()).expect(200)).body.data;
    expect(JSON.stringify(check)).toContain('order_id=' + order + '&create=1&cost_company_id=' + cost);
    const settlement = await insert('settlement', { settlement_no: tag, company_id: company, order_id: order, settlement_scope: 'CROSS_COMPANY', cost_company_id: cost });
    await http().delete(path).set(finance()).expect(400);
    await http().put(path).set(finance()).send({ edit_version: (await detail()).edit_version, invoice_no: tag, items: [{ amount: 1, po_no: null, bds_order_no: null }] }).expect(400);
    const receipt = { amount: 19800, receipt_date: '2026-11-18', exchange_rate: 6.6622 };
    await http().post(path + '/receipts').set(restricted).send(receipt).expect(403);
    const paid = await http().post(path + '/receipts').set(finance()).send(receipt).expect(201);
    await insert('settlement_receipt', { settlement_id: settlement, amount: receipt.amount, receipt_date: receipt.receipt_date,
      source: 'INVOICE', invoice_no: tag, source_receipt_id: paid.body.data.id });
    const updated = (await http().get(path + '/check').set(finance()).expect(200)).body.data;
    const items = updated.stages.find(s => s.key === 'settlement').items;
    expect(items.find(item => item.key === 'settlement-' + settlement)).toMatchObject({ state_label: '结算草稿' });
    expect(items.some(item => item.key === 'create-' + order)).toBe(false);
    const hidden = (await http().get(path + '/check').set(restricted).expect(200)).body.data;
    expect(JSON.stringify(hidden)).not.toContain('/settlements/' + settlement + '/view');
    expect((await detail()).receipt_total).toBe(19800);
    expect(+(await db.query('SELECT company_id FROM order_main WHERE id=?', [order]))[0].company_id).toBe(cost);
  });
});
