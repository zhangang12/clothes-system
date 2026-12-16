import { JwtService } from '@nestjs/jwt';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { initApp, getApp, adminAuth, financeAuth } from './e2e-helpers';
import { withCompany } from '../src/common/company-scope';
import { ExportTaxReconcileService } from '../src/modules/export-tax/export-tax-reconcile.service';

describe('退税分片和合并结算（MySQL）', () => {
  const tag = 'AB' + Date.now().toString(36).toUpperCase();
  let db: DataSource, tax: ExportTaxReconcileService, company: number, cost: number;
  let order: number, other: number, contract: number;
  const inserted: [string, number][] = [];
  const insert = async (table: string, values: object): Promise<number> => {
    const fields = Object.keys(values).map(key => '`' + key + '`').join(',');
    const params = Object.values(values);
    const sql = 'INSERT INTO ' + table + ' (' + fields + ') VALUES (' + params.map(() => '?').join(',') + ')';
    const id = Number((await db.query(sql, params)).insertId);
    inserted.push([table, id]);
    return id;
  };
  const scoped = <T>(fn: () => Promise<T>) => withCompany(company, fn);
  const bank = (suffix: string, amount: number) => insert('bank_refund_statement', {
    company_id: company, bank_serial_no: tag + suffix, tx_date: '2026-05-12', tx_time: '2026-05-12 08:00:00',
    credit_amount: amount, source_values: '{}', source_file: 'test', imported_by: 1,
  });
  const scope = () => ({ ...adminAuth(), 'x-company-profile-id': String(company) });
  const url = '/api/v1/settlements';
  beforeAll(async () => {
    await initApp();
    db = getApp().get(DataSource);
    tax = getApp().get(ExportTaxReconcileService);
    company = await insert('company_profile', { name: '南京达泰服装有限公司', short_name: '达泰', tax_no: tag + 'A' });
    cost = await insert('company_profile', { name: '江苏滔远体育户外用品有限公司', short_name: '滔远', tax_no: tag + 'B' });
    const users = await db.query("SELECT id,role FROM sys_user WHERE username IN ('e2e_admin','e2e_finance')");
    for (const user of users) await insert('sys_config', {
      cfg_key: 'settlement_companies.' + user.id,
      cfg_value: JSON.stringify(user.role === 'ADMIN' ? [company, cost] : [company]),
    });
    for (const [i, id] of [company, cost].entries()) {
      const oid = await insert('order_main', { order_no: tag + i, style_no: tag, customer_id: 1, company_id: id, currency: 'USD', created_by: 1 });
      if (i) other = oid; else order = oid;
      await insert('order_shipment', { order_id: oid, shipment_date: '2026-05-01', qty: i ? 750 : 250, created_by: 1 });
    }
    for (const i of [0, 1]) {
      const invoice_id = await insert('export_invoice', { invoice_no: tag + i, company_id: company, total_amount: 1000, currency: 'USD' });
      await insert('export_invoice_item', { invoice_id, order_id: order, amount: i ? 1000 : 100 });
      if (!i) await insert('export_invoice_item', { invoice_id, amount: 900 });
      await insert('invoice_receipt', { invoice_id, amount: 1000, exchange_rate: 6 + i, receipt_date: '2026-05-03' });
    }
    const factory_id = await insert('factory', { factory_no: tag, name: '苏州新达泰拉链有限公司', tax_no: tag + 'C' });
    contract = await insert('contract', { company_id: cost, order_id: other, style_nos: tag, contract_no: tag, factory_id, type: 'MATERIAL', total_amount: 80000, created_by: 1 });
    await insert('reconciliation', { company_id: cost, contract_id: contract, reconcile_no: tag, factory_id, status: 'PAID', total_amount: 80000, created_by: 1 });
    await insert('reconciliation', { company_id: cost, style_no: tag, type: 'NO_CONTRACT', reconcile_no: tag + 'F', status: 'PAID', description: '运费', total_amount: 1000, created_by: 1 });
  });
  afterAll(async () => {
    if (company) {
      await db.query('DELETE FROM export_tax_refund_match WHERE company_id=?', [company]);
      for (const table of ['settlement_cost', 'settlement_receipt', 'settlement_refund_entry']) {
        await db.query('DELETE FROM ' + table + ' WHERE settlement_id IN (SELECT id FROM settlement WHERE company_id=?)', [company]);
      }
      await db.query('DELETE FROM settlement WHERE company_id=?', [company]);
    }
    for (const [table, id] of inserted.reverse()) {
      if (table !== 'settlement') await db.query('DELETE FROM ' + table + ' WHERE id=?', [id]);
    }
  });

  it('先撤第一笔，再补足，换水单并发重试只成功一次', async () => {
    const no = tag + '0';
    const id = await insert('settlement', { settlement_no: tag, order_id: order, company_id: company,
      tax_refund: 391777.84, profit_ready: 1, net_profit_ex_refund: 100 });
    const banks = [await bank('1', 315854.91), await bank('2', 75922.93)];
    const preview = () => scoped(() => tax.previewRefundFiling(
      { filename: 'p', rows: [['申报年月：202605', '申报批次：001'], ['关联号','进货凭证号','可退税额'], ['1234567890','F',391777.84]] },
      { filename: 'e', rows: [['关联号','出口发票号','出口货物报关单号'], ['1234567890',no,'D']] }));
    const state = async () => (await db.query('SELECT refund_status,tax_refund,net_profit FROM settlement WHERE id=?', [id]))[0];
    const submit = (p: Awaited<ReturnType<typeof preview>>, ids: number[]) => scoped(() => tax.match({
      bankStatementIds: ids, filingSignature: p.filingSignature, remark: '退税申报表自动核销（202605 批次001）',
      items: p.contracts.map(c => ({ ...c, settlementAllocations: c.defaultAllocations })),
    }, 1));
    const first = await preview();
    const saved = await submit(first, banks);
    expect((await state()).refund_status).toBe('RECEIVED');
    await scoped(() => tax.remove(saved.matchIds[0], 1));
    const partial = await state();
    expect(partial.refund_status).toBe('PARTIAL');
    expect(+partial.tax_refund).toBe(75922.93);
    expect(+partial.net_profit).toBe(76022.93);
    const next = await preview();
    expect(next.pendingAmount).toBe(315854.91);
    const extra = await bank('3', 315854.91);
    const attempts = await Promise.allSettled([submit(next, [banks[0]]), submit(next, [extra])]);
    expect(attempts.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    const duplicate = attempts.find(r => r.status === 'rejected') as PromiseRejectedResult;
    expect(duplicate.reason.getStatus()).toBe(409);
    expect((await preview()).pendingAmount).toBe(0);
    expect(+(await state()).tax_refund).toBe(391777.84);
    expect((await state()).refund_status).toBe('RECEIVED');
    const [summary] = await db.query('SELECT SUM(allocated_amount) AS total FROM bank_refund_statement WHERE company_id=?', [company]);
    expect(+summary.total).toBe(391777.84);
  });

  it('没有结算单时先核销，补回写第一笔禁止办结，最后一笔才办结', async () => {
    const no = tag + '1';
    const ids = [await bank('4', 60), await bank('5', 40)];
    const { matchIds } = await scoped(() => tax.match({ bankStatementIds: ids, items: [{ contractNo: no, matchedAmount: 100 }] }, 1));
    const id = await insert('settlement', { settlement_no: tag + '2', order_id: order, company_id: company });
    for (const [i, matchId] of matchIds.entries()) {
      await scoped(() => tax.syncSettlement(matchId, { settlementAllocations: [{ settlementId: id, amount: i ? 40 : 60, complete: true }] }, 1));
      const [s] = await db.query('SELECT refund_status,tax_refund FROM settlement WHERE id=?', [id]);
      expect(s.refund_status).toBe(i ? 'RECEIVED' : 'PARTIAL');
      expect(+s.tax_refund).toBe(i ? 100 : 60);
    }
  });

  it('双主体实查、重新同步、导出、权限与主动取消补选', async () => {
    const http = request(getApp().getHttpServer());
    const res = await http.post(url).set(scope()).send({
      order_id: order, settlement_scope: 'CROSS_COMPANY', cost_company_id: cost,
      manual_contract_ids: [contract], cross_style_no: tag,
    }).expect(201);
    const path = url + '/' + res.body.data.id;
    await http.post(path + '/sync-cross-company').set(scope()).send({}).expect(201);
    const detail = (await http.get(path + '/export-data').set(scope()).expect(200)).body.data;
    expect(+detail.goods_amount_tax).toBe(80000);
    expect(+detail.freight_fee).toBe(250);
    expect(+detail.settle_amount).toBe(7600);
    expect(detail.costs[0].source_company_id).toBe(cost);
    const limited = { ...financeAuth(), 'x-company-profile-id': String(company) };
    expect((await http.get(url).set(scope()).expect(200)).body.allowed_cost_company_ids).toEqual([cost]);
    const limitedPage = (await http.get(url).set(limited).expect(200)).body;
    expect(limitedPage.allowed_cost_company_ids).toEqual([]);
    const list = limitedPage.data;
    expect(list.some(row => +row.id === +res.body.data.id)).toBe(false);
    await http.get(url + '/cross-company-preview').query({ order_id: order, cost_company_id: cost }).set(limited).expect(403);
    await http.post(url).set(limited).send({ order_id: order, settlement_scope: 'CROSS_COMPANY', cost_company_id: cost }).expect(403);
    await http.get(path).set(limited).expect(403);
    await http.post(path + '/receipts').set(limited).send({ receipt_date: '2026-05-03', amount: 5 }).expect(403);
    await http.post(path + '/sync-cross-company').set(limited).send({}).expect(403);
    await http.patch(path + '/confirm').set(limited).send({}).expect(403);
    await http.get(path + '/export-data').set(limited).expect(403);
    await http.post(path + '/sync-cross-company').set(scope()).send({ manual_contract_ids: [] }).expect(201);
    expect(+(await http.get(path).set(scope()).expect(200)).body.data.goods_amount_tax).toBe(0);
  });

  it('缺税号的内部往来须明确勾选，重同步保留选择，单主体账号无法借退税写入或撤销', async () => {
    const oid = await insert('order_main', { order_no: tag + 'Z', style_no: tag + 'Z', customer_id: 1, company_id: company, currency: 'USD', created_by: 1 });
    const factory_id = await insert('factory', { factory_no: tag + 'Z', name: '南京达泰服装有限公司' });
    const contract_id = await insert('contract', { company_id: cost, order_id: oid, contract_no: tag + 'Z', factory_id, type: 'MATERIAL', total_amount: 1000, created_by: 1 });
    await insert('reconciliation', { company_id: cost, contract_id, reconcile_no: tag + 'Z', factory_id, status: 'PAID', total_amount: 1000, created_by: 1 });
    const http = request(getApp().getHttpServer());
    const res = await http.post(url).set(scope()).send({
      order_id: oid, settlement_scope: 'CROSS_COMPANY', cost_company_id: cost,
    }).expect(201);
    const id = Number(res.body.data.id);
    const path = url + '/' + id;
    const amount = async () => +(await http.get(path).set(scope()).expect(200)).body.data.goods_amount_tax;
    const sync = (body: object) => http.post(path + '/sync-cross-company').set(scope()).send(body).expect(201);
    expect(await amount()).toBe(1000);
    await sync({ internal_factory_ids: [factory_id] });
    await sync({});
    expect(await amount()).toBe(0);
    await sync({ internal_factory_ids: [] });
    expect(await amount()).toBe(1000);
    const invoice_id = await insert('export_invoice', { invoice_no: tag + 'Z', company_id: company, total_amount: 1000, currency: 'USD' });
    await insert('export_invoice_item', { invoice_id, order_id: oid, amount: 1000 });
    const [admin] = await db.query("SELECT id FROM sys_user WHERE username='e2e_admin'");
    const [limited] = await db.query("SELECT id FROM sys_user WHERE username='e2e_finance'");
    const bankId = await bank('Z', 90);
    const match = (userId: number) => scoped(() => tax.match({ bankStatementId: bankId, items: [{
      contractNo: tag + 'Z', matchedAmount: 90,
      settlementAllocations: [{ settlementId: id, amount: 90, complete: true }],
    }] }, userId));
    await expect(match(limited.id)).rejects.toMatchObject({ status: 403 });
    const { matchIds } = await match(admin.id);
    await expect(scoped(() => tax.remove(matchIds[0], limited.id))).rejects.toMatchObject({ status: 403 });
    const [row] = await db.query('SELECT allocated_amount FROM bank_refund_statement WHERE id=?', [bankId]);
    expect(+row.allocated_amount).toBe(90);
    await scoped(() => tax.remove(matchIds[0], admin.id));
  });

  it('财务无额外账号配置，单人办理两公司同步、确认、重开、两笔核销和最终利润核定', async () => {
    const http = request(getApp().getHttpServer());
    const username = tag + '_fin';
    const uid = await insert('sys_user', { username, password: 'disabled', role: 'FINANCE', real_name: '测试财务', status: 1 });
    const token = getApp().get(JwtService).sign({ sub: uid, username, role: 'FINANCE', type: 'admin' });
    const headers = { Authorization: 'Bearer ' + token, 'x-company-profile-id': String(company) };
    const one = await insert('order_main', { order_no: tag + 'X', style_no: tag + 'X', customer_id: 1, company_id: company, currency: 'USD', created_by: uid });
    const invoice_id = await insert('export_invoice', { invoice_no: tag + 'X', company_id: company, total_amount: 1000, currency: 'USD' });
    await insert('export_invoice_item', { invoice_id, order_id: one, amount: 1000 });
    await insert('invoice_receipt', { invoice_id, amount: 1000, exchange_rate: 7, receipt_date: '2026-05-03',
      conversion_rate: 7, conversion_amount: 1000, conversion_date: '2026-05-04', available_cny: 7000 });
    const factory_id = await insert('factory', { factory_no: tag + 'X', name: tag + '外协加工厂', tax_no: tag + 'X' });
    const contract_id = await insert('contract', { company_id: cost, order_id: one, contract_no: tag + 'X', factory_id, type: 'MATERIAL', total_amount: 1000, created_by: uid });
    await insert('reconciliation', { company_id: cost, contract_id, reconcile_no: tag + 'X', factory_id, status: 'PAID', total_amount: 1000, created_by: uid });
    const page = (await http.get(url).set(headers).expect(200)).body;
    expect(page.allowed_cost_company_ids).toEqual([cost]);
    const created = await http.post(url).set(headers).send({
      order_id: one, settlement_scope: 'CROSS_COMPANY', cost_company_id: cost,
    }).expect(201);
    const id = Number(created.body.data.id);
    const path = url + '/' + id;
    const patch = async (action: string, data = {}) => {
      const res = await http.patch(path + '/' + action).set(headers).send(data);
      if (res.status !== 200) throw new Error(action + ' ' + res.status + ' ' + res.body.msg);
      return res.body.data;
    };
    await http.post(path + '/sync-cross-company').set(headers).send({}).expect(201);
    await patch('pull-invoice-receipts');
    await patch('confirm');
    await patch('reopen');
    await patch('confirm');
    const match = await http.post('/api/v1/export-tax/reconcile/match').set(headers).send({
      bankStatementIds: [await bank('X1', 60), await bank('X2', 40)],
      items: [{ contractNo: tag + 'X', matchedAmount: 100, settlementAllocations: [{ settlementId: id, amount: 100, complete: true }] }],
    }).expect(201);
    const reviewed = await patch('review-profit');
    expect(+reviewed.profit_reviewed_by).toBe(uid);
    expect(+reviewed.tax_refund).toBe(100);
    expect(+reviewed.goods_amount_tax).toBe(1000);
    expect(+reviewed.final_profit).toBeGreaterThan(0);
    await http.patch(path + '/reopen').set(headers).expect(403);
    await http.delete('/api/v1/export-tax/reconcile/' + match.body.data.matchIds[0]).set(headers).expect(400);
    await http.get(path + '/export-data').set(headers).expect(200);
    await db.query('UPDATE sys_user SET menu_keys=? WHERE id=?', ['["export-tax"]', uid]);
    await http.get(path).set(headers).expect(403);
  });
});
