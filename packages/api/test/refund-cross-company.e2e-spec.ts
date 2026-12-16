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
  const bank = (suffix: string, amount: number, date = '2026-05-12') => insert('bank_refund_statement', {
    company_id: company, bank_serial_no: tag + suffix, tx_date: date, tx_time: date+' 08:00:00',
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
    // 初始发票含 900 元尚未关联的款，不能将整笔默认分给唯一已挂订单。
    const incomplete=await scoped(()=>tax.settlementCandidates(tag+'0',391777.84));
    expect(incomplete.items).toHaveLength(0);
    const no=tag+'READY';
    const invoice_id=await insert('export_invoice',{invoice_no:no,company_id:company,total_amount:1000,currency:'USD'});
    await insert('export_invoice_item',{invoice_id,order_id:order,amount:1000});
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

  it.each([false,true])('S26DTX0107 达泰收汇、滔远成本，两款分摊，银行资料补齐并确认两款才结清（关联滔远原单 %s）',async(linked)=>{
    const http=request(getApp().getHttpServer());
    const no=linked?'S26DTX0107':tag+'107';
    const key=linked?tag+'L':tag;
    const limited = { ...financeAuth(), 'x-company-profile-id': String(company) };
    const candidates=async()=>(await http.get('/api/v1/export-tax/reconcile/settlement-candidates')
      .set(scope()).query({contractNo:no,amount:20424.95}).expect(200)).body.data;
    const inv=await insert('export_invoice',{invoice_no:no,company_id:company,total_amount:26580.4,currency:'USD',customer_name:'LOJAS RIACHUELO S.A.'});
    const rc=await insert('invoice_receipt',{invoice_id:inv,amount:25756.79,exchange_rate:6.6622,receipt_date:'2026-11-18',
      conversion_date:'2026-11-19',conversion_rate:6.6622,conversion_amount:25756.79});
    await insert('invoice_receipt_fee',{invoice_id:inv,receipt_id:rc,fee_type:'DISCOUNT_INTEREST',payer:'COMPANY',status:'CONFIRMED',amount:823.61,updated_by:1});
    const factory_id=await insert('factory',{factory_no:key+'107',name:key+'测试外部工厂'});
    const ids:number[]=[],orders:number[]=[],contracts:number[]=[];
    for (const [j,style] of ['I27.105.00563','I27.115.08567'].entries()) {
      const po=j?'6800183511':'6800182950';
      const oid=await insert('order_main',{order_no:key+'R'+j,style_no:style,customer_id:1,customer_po:po,middleman_name:'RIACHUELO',company_id:linked?cost:company,
        currency:'USD',qty_total:j?1012:3300,created_by:1});
      orders.push(oid);
      await insert('export_invoice_item',{invoice_id:inv,order_id:oid,po_no:po,style_no:style,amount:j?6780.4:19800,quantity:j?1012:3300});
      // 历史采购与出口分别建单。相同款号只提供候选，财务核对后再计入。
      const source=linked&&j?oid:await insert('order_main',{order_no:key+'C'+j,style_no:style,customer_id:1,
        middleman_name:'RIACHUELO',company_id:cost,currency:'USD',qty_total:j?1012:3300,created_by:1});
      const contract_id=await insert('contract',{company_id:cost,order_id:source,style_nos:style,contract_no:key+'R'+j,factory_id,type:j?'PROCESS':'MATERIAL',total_amount:1000,created_by:1});
      contracts.push(contract_id);
      const reconcile_id=await insert('reconciliation',{company_id:cost,contract_id,reconcile_no:key+'R'+j,factory_id,status:'PAID',total_amount:1000,created_by:1});
      if(linked){
        // 模拟供应商发货、逐批对账和付款，不能用只有单头的历史对账代替。
        const shipment_id=await insert('contract_shipment',{contract_id,qty:1000,reconcile_id});
        await insert('reconciliation_shipment',{reconcile_id,shipment_id,contract_id,item_name:j?'加工费':'面料',snapshot_unit_price:1,qty:1000,amount:1000});
        await insert('payment_request',{company_id:cost,pr_no:key+'P'+j,reconcile_id,factory_id,amount:1000,paid_total:1000,created_by:1});
      }
    }
    if(linked){
      const q={keyword:no,cost_company_id:cost};
      const options=(await http.get(url+'/linked-orders').set(scope()).query(q).expect(200)).body.data;
      expect(options.map(o=>+o.id).sort()).toEqual([...orders].sort());
      await http.get(url+'/linked-orders').set(limited).query(q).expect(403);
      await http.get(url+'/cross-company-preview').set(scope()).query({order_id:other,cost_company_id:cost}).expect(404);
      await http.post(url).set(limited).send({order_id:orders[0],settlement_scope:'CROSS_COMPANY',cost_company_id:cost}).expect(403);
    }
    for(const oid of orders){
      await http.post(url).set(scope()).send({order_id:oid}).expect(linked?404:400);
      const style=['I27.105.00563','I27.115.08567'][ids.length];
      const preview=(await http.get(url+'/cross-company-preview').set(scope()).query({
        order_id:oid,cost_company_id:cost,style_no:style,
      }).expect(200)).body.data;
      const direct=linked && ids.length===1;
      expect(preview.contracts).toHaveLength(direct?1:0);
      expect(preview.order.company_id).toBe(linked?cost:company);
      if(!direct)expect(preview.candidate_contracts.map(c=>+c.id)).toContain(contracts[ids.length]);
      const r=await http.post(url).set(scope()).send({order_id:oid,settlement_scope:'CROSS_COMPANY',
        cost_company_id:cost,cross_style_no:style,manual_contract_ids:direct?[]:[contracts[ids.length]]}).expect(201);
      ids.push(+r.body.data.id);
      expect(+r.body.data.goods_amount_tax).toBe(1000);
      if(ids.length===1)expect((await candidates()).items).toHaveLength(0);
      if(linked){
        await http.post(url).set(scope()).send({order_id:oid,settlement_scope:'CROSS_COMPANY',cost_company_id:cost}).expect(409);
        await http.patch(url+'/'+ids[ids.length-1]).set(scope()).send({settlement_scope:'SINGLE'}).expect(400);
      }
    }
    const plan=await candidates();
    expect(plan.items.map(r=>r.defaultAmount)).toEqual([15214.75,5210.2]);
    if(linked) {
      const duplicate=await http.post(url+'/'+ids[1]+'/sync-cross-company').set(scope())
        .send({manual_contract_ids:[contracts[0]]}).expect(409);
      expect(duplicate.body.msg).toContain('不能重复计入');
      expect(+(await http.get(url+'/'+ids[1]).set(scope()).expect(200)).body.data.goods_amount_tax).toBe(1000);
    }
    await http.post('/api/v1/export-tax/reconcile/match').set(scope()).send({
      bankStatementIds:[await bank(linked?'L107':'107',20424.95,'2026-12-09')],items:[{contractNo:no,matchedAmount:20424.95,
      settlementAllocations:plan.items.map(r=>({settlementId:r.settlementId,amount:r.defaultAmount,complete:true}))}],
    }).expect(201);
    const status=async()=>Number((await db.query('SELECT COUNT(*) n FROM order_main WHERE id IN (?) AND settled_at IS NOT NULL',[orders]))[0].n);
    const act=(idx:number,op='confirm')=>http.patch(url+'/'+ids[idx]+'/'+op).set(scope()).send({});
    expect(await status()).toBe(0);
    const missing=await act(0).expect(400);
    expect(missing.body.msg).toContain('可用人民币');
    expect(await status()).toBe(0);
    // 仅为验证确认流程补入模拟银行可用人民币。
    await db.query('UPDATE invoice_receipt SET available_cny=171000 WHERE id=?',[rc]);
    if(linked){
      expect((await act(0).expect(400)).body.msg).toContain('出货');
      for(const [j,order_id] of orders.entries())await insert('order_shipment',{order_id,shipment_date:'2026-11-05',qty:j?1012:3300,created_by:1});
      const extra = await insert('contract',{company_id:cost,order_id:orders[1],style_nos:'I27.115.08567',
        contract_no:key+'UNPAID',factory_id,type:'MATERIAL',total_amount:80,created_by:1});
      await http.post(url+'/'+ids[1]+'/sync-cross-company').set(scope()).send({}).expect(201);
      expect((await act(1).expect(400)).body.msg).toContain(key+'UNPAID');
      await db.query('UPDATE contract SET deleted=1 WHERE id=?',[extra]);
    }
    for(const [j,id] of ids.entries()){
      if(linked)await http.post(url+'/'+id+'/sync-cross-company').set(scope()).send({}).expect(201);
      await http.post(url+'/'+id+'/sync-cross-company').set(scope()).send({}).expect(201);
      const d=(await http.get(url+'/'+id).set(scope()).expect(200)).body.data;
      expect(+d.tax_refund).toBe(plan.items[j].defaultAmount);
      expect(+d.cross_company.refunds.total).toBe(+d.tax_refund);
      expect(+d.receipt_usd).toBe(j?6570.3051:19186.4849);
      if(linked){
        expect(+d.company_id).toBe(company);
        expect(+d.order_company_id).toBe(cost);
        expect(+d.shipped_qty).toBe(j?1012:3300);
        expect(d.collection_status).toBe('已结清');
        expect(d.conversion_status).toBe('已结汇');
        expect(d.receipts).toHaveLength(1);
        expect(+d.receipts[0].source_receipt_id).toBe(rc);
        expect(d.costs).toHaveLength(1);
        expect(+d.costs[0].source_company_id).toBe(cost);
      }
      await act(j).expect(200);
      expect(await status()).toBe(j?2:0);
    }
    await act(1,'reopen').expect(200);
    expect(await status()).toBe(0);
    if(linked){
      await act(1).expect(200);
      expect(await status()).toBe(2);
      for (const j of [0,1]) {
        const final = (await act(j,'review-profit').expect(200)).body.data;
        expect(final.profit_reviewed_at).toBeTruthy();
        expect(Number(final.final_profit)).toBeGreaterThan(0);
        const exported=(await http.get(url+'/'+ids[j]+'/export-data').set(scope()).expect(200)).body.data;
        expect(+exported.consolidated_net_profit).toBe(+final.final_profit);
        expect(exported.refunds[0].received_date).toBe('2026-12-09');
      }
      const {stages}=(await http.get('/api/v1/export-invoices/'+inv+'/check').set(scope()).expect(200)).body.data;
      const checks=stages.find(s=>s.key==='settlement').items;
      expect(checks.filter(c=>c.key.startsWith('settlement-') && c.status==='done')).toHaveLength(2);
      expect(checks.filter(c=>c.key.startsWith('create-') || c.key.startsWith('allocation-'))).toHaveLength(0);
      const refund=stages.find(s=>s.key==='refund');
      expect(refund.status).toBe('done');
      expect(refund.items.filter(c=>c.key.startsWith('profit-') && c.status==='done')).toHaveLength(2);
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
