import { readFileSync } from 'node:fs';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { initApp, getApp, adminAuth } from './e2e-helpers';
import { withCompany } from '../src/common/company-scope';
import { ExportInvoiceService } from '../src/modules/invoice/export-invoice.service';
import { inspectTransferDependencies } from '../src/modules/company/company-transfer-dependencies';

describe('订单、出口发票、内销和结算联查（MySQL）', () => {
  const tag = 'D' + Date.now().toString(36).toUpperCase();
  let db: DataSource, company: number, other: number, a: number, b: number, invoice_id: number;
  const records: [string, number][] = [];
  async function add(table: string, values: Record<string, unknown>) {
    const keys = Object.keys(values);
    const id = Number(
      (
        await db.query(
          'INSERT INTO ' + table + ' (' + keys.join(',') + ') VALUES (' + keys.map(() => '?').join(',') + ')',
          Object.values(values),
        )
      ).insertId,
    );
    records.push([table, id]);
    return id;
  }
  const web = () => request(getApp().getHttpServer());
  const auth = (id = company) => ({ ...adminAuth(), 'x-company-profile-id': String(id) });
  const url = '/api/v1/settlements';
  beforeAll(async () => {
    await initApp();
    db = getApp().get(DataSource);
    company = await add('company_profile', { name: '江苏滔远体育户外用品有限公司', short_name: tag + 'Y' });
    other = await add('company_profile', { name: '南京达泰服装有限公司', short_name: tag + 'D' });
    const order = { company_id: company, customer_id: 1, created_by: 1, currency: 'USD' };
    a = await add('order_main', {
      ...order,
      order_no: tag + 'A',
      style_no: 'I27.105.00563',
      customer_po: '6800182950',
      qty_total: 3300,
    });
    b = await add('order_main', {
      ...order,
      order_no: tag + 'B',
      style_no: 'I27.115.08567',
      customer_po: '6800183511',
      qty_total: 1012,
    });
    invoice_id = await add('export_invoice', {
      company_id: company,
      invoice_no: tag + '-S26DTX0107',
      total_amount: 26580.4,
      currency: 'USD',
    });
    for (const [order_id, amount] of [
      [a, 19800],
      [b, 6780.4],
    ])
      await add('export_invoice_item', { invoice_id, order_id, amount });
    const receipt_id = await add('invoice_receipt', {
      invoice_id,
      amount: 25756.79,
      exchange_rate: 6.6622,
      receipt_date: '2026-11-18',
      conversion_amount: 25756.79,
      conversion_rate: 6.6622,
      conversion_date: '2026-11-18',
    });
    await add('invoice_receipt_fee', {
      invoice_id,
      receipt_id,
      fee_type: 'OTHER',
      amount: 823.61,
      payer: 'COMPANY',
      status: 'CONFIRMED',
      updated_by: 1,
    });
  });
  afterAll(async () => {
    if (company) {
      for (const table of ['settlement_receipt', 'settlement_refund_entry', 'settlement_cost']) {
        await db.query(
          'DELETE FROM ' + table + ' WHERE settlement_id IN (SELECT id FROM settlement WHERE company_id=?)',
          [company],
        );
      }
      await db.query(
        "DELETE FROM change_log WHERE biz_type='SETTLEMENT' AND biz_id IN (SELECT id FROM settlement WHERE company_id=?)",
        [company],
      );
      await db.query('DELETE FROM settlement WHERE company_id=?', [company]);
    }
    if (other) {
      await db.query(
        'DELETE FROM domestic_invoice_order WHERE invoice_id IN (SELECT id FROM domestic_invoice WHERE company_id=?)',
        [other],
      );
      await db.query('DELETE FROM domestic_receipt WHERE company_id=?', [other]);
      await db.query('DELETE FROM domestic_invoice WHERE company_id=?', [other]);
    }
    for (const [table, id] of records.reverse()) await db.query('DELETE FROM ' + table + ' WHERE id=?', [id]);
  });
  it('S26DTX0107 原草稿补入第一款，第二款整单自动同步，扣费、退税不重复入账', async () => {
    const id = await add('settlement', {
      company_id: company,
      order_id: a,
      settlement_no: tag + 'S',
      currency: 'USD',
      tax_refund: 20424.95,
      refund_status: 'RECEIVED',
    });
    await add('settlement_refund_entry', {
      settlement_id: id,
      request_key: tag,
      mode: 'ACTUAL',
      amount: 20424.95,
      received_date: '2026-12-09',
      complete: 1,
      created_by: 1,
    });
    const path = url + '/' + id;
    const preview = (
      await web()
        .get(path + '/receipt-allocation')
        .set(auth())
        .expect(200)
    ).body.data;
    expect(preview.invoiceAmount).toBe(19800);
    expect(preview.rows[0].available).toBe(19186.4849);
    const input = {
      revision: preview.revision,
      sync_invoice_amount: true,
      lines: preview.rows.map((r) => ({ source_receipt_id: r.source_receipt_id, amount: r.available })),
    };
    const saved = (
      await web()
        .patch(path + '/pull-invoice-receipts')
        .set(auth())
        .send(input)
        .expect(200)
    ).body.data;
    expect(+saved.receipt_usd).toBe(19186.4849);
    expect(+saved.invoice_amount_usd).toBe(19800);
    expect(+saved.exchange_rate).toBe(6.6622);
    expect(+saved.tax_refund).toBe(20424.95);
    expect(saved.status).toBe('DRAFT');
    await web()
      .patch(path + '/pull-invoice-receipts')
      .set(auth())
      .send(input)
      .expect(409);
    await web()
      .patch(path + '/pull-invoice-receipts')
      .set(auth())
      .send({})
      .expect(200);
    const full = (await web().get(path).set(auth()).expect(200)).body.data;
    expect(full.receipts).toHaveLength(1);
    expect(full.refunds).toHaveLength(1);
    expect(full.collection_status).toBe('已结清');
    expect(Number(full.shipped_qty)).toBe(0);
    expect(full.profit_reviewed_at).toBeFalsy();
    const create = async () =>
      (await web().post(url).set(auth()).send({ order_id: b, sync_invoice: true }).expect(201)).body.data;
    const second = await create();
    expect(+second.invoice_amount_usd).toBe(6780.4);
    expect(+second.receipt_usd).toBe(6570.3051);
    expect(+second.tax_refund).toBe(0);
    expect(+(+second.receipt_usd + +saved.receipt_usd).toFixed(4)).toEqual(25756.79);
    const next = await create();
    expect(+next.receipt_usd).toBe(0);
    expect(+next.invoice_amount_usd).toBe(0);
    await web().post(url).set(auth()).send({ order_id: b, sync_invoice: true, receipt_usd: 10 }).expect(400);
    await web().post(url).set(auth(other)).send({ order_id: b, sync_invoice: true }).expect(404);
    await web()
      .delete('/api/v1/orders/' + a)
      .set(auth())
      .expect(400);
    await add('export_tax_refund_match', {
      company_id: company,
      bank_statement_id: 1,
      contract_no: tag + '-S26DTX0107',
      matched_amount: 20424.95,
      invoice_tax_total: 20424.95,
      created_by: 1,
      sync_detail: JSON.stringify([{ settlement_id: id }]),
    });
    const transfer = await inspectTransferDependencies(db.manager, [{ kind: 'settlement', id }], company, other);
    expect(transfer.blockers.join()).toContain('退税核销');
  });
  it('合同材料按明细累计，排除驳回和撤回，旧整批数仅限单材料', async () => {
    const order_id = a;
    const mid = await add('order_material', { order_id, item_name: '拉链' });
    const contract_id = await add('contract', {
      company_id: company,
      order_id,
      contract_no: tag + 'C',
      type: 'MATERIAL',
      factory_id: 1,
      total_amount: 80,
      created_by: 1,
    });
    const material_id = await add('contract_material', {
      contract_id,
      order_material_id: mid,
      item_name: '拉链',
      qty: 80,
      unit_price: 1,
      amount: 80,
    });
    for (const [qty, approval_status] of [
      [30.1122, 'APPROVED'],
      [40.88, 'PENDING'],
      [99, 'REJECTED'],
    ] as const) {
      const shipment_id = await add('contract_shipment', { contract_id, qty, approval_status });
      await add('contract_shipment_item', { material_id, shipment_id, qty });
    }
    const legacy = await add('contract_shipment', { contract_id, qty: 5 });
    const get = async () =>
      (
        await web()
          .get('/api/v1/orders/' + a)
          .set(auth())
          .expect(200)
      ).body.data.materials[0];
    expect((await get()).shipped_qty).toBe(75.9922);
    await add('contract_material', { contract_id, item_name: '同名', qty: 10, unit_price: 1, amount: 10 });
    expect((await get()).shipped_qty).toBe(70.9922);
    await db.query('DELETE FROM contract_shipment WHERE contract_id=? AND approval_status=? AND id<>?', [
      contract_id,
      'PENDING',
      legacy,
    ]);
    expect((await get()).shipped_qty).toBe(30.1122);
  });
  it('款号、中文逗号分隔的多个 PO 和 BDS 编号匹配，冲突不猜', async () => {
    const order_id = await add('order_main', {
      order_no: tag + 'C',
      company_id: company,
      style_no: 'I27.340.07736 ',
      customer_po: '6800183718，6800183719',
      bds_order_no: 'BDS-0001',
      customer_id: 1,
      created_by: 1,
    });
    const service = getApp().get(ExportInvoiceService);
    const base = { style_no: '', order_no: '', amount: 1 };
    const items = await withCompany(company, () =>
      service.matchImportOrders([
        { ...base, po_no: '6800183719' },
        { ...base, bds_order_no: 'BDS-0001' },
        { ...base, style_no: 'I27.340.07736', po_no: '6800183718', bds_order_no: 'BDS-0002' },
      ]),
    );
    expect(items.map((i) => i.order_id)).toEqual([order_id, order_id, null]);
    await add('order_size_matrix',{order_id,matrix_data:JSON.stringify({pos:[
      {po_no:'6800183718',payment_route:'DIRECT',bds_order_no:'BDS-0001'},
      {po_no:'6800183719',payment_route:'FEIWU',bds_order_no:'BDS-0002'}]})});
    const byPo=await withCompany(company,()=>service.matchImportOrders([
      {...base,po_no:'6800183719'},{...base,po_no:'6800183718',bds_order_no:'BDS-0002'},
      {...base,bds_order_no:'BDS-0002'}]));
    expect(byPo[0].bds_order_no).toBe('BDS-0002');
    expect(byPo.map(i=>i.order_id)).toEqual([order_id,null,order_id]);
    const inv=await add('export_invoice',{company_id:company,invoice_no:tag+'F',total_amount:100,currency:'USD'});
    await add('export_invoice_item',{invoice_id:inv,order_id,amount:100,po_no:'6800183719'});
    await expect(withCompany(company,()=>service.addReceipt(inv,{amount:100,receipt_date:'2026-11-02'} as any))).rejects.toThrow('人民币收款');
    await web().post('/api/v1/orders').set(auth()).send({customer_id:1,style_no:'i27.340.07736',qty_total:2384}).expect(400);

  });
  it('同款 PO 追加不同报价，分币种查询、开票及改价均按原订单办理', async () => {
    const style_no = tag + 'P';
    const old = { po_no:tag+'A0', payment_route:'JINJIANG', unit_price:56.75, currency:'CNY' };
    const newer = { po_no:tag+'B1', payment_route:'DIRECT', unit_price:8.2, currency:'USD' };
    const third = { ...newer, po_no:tag+'C2', unit_price:8.55 };
    const matrix = (pos:any[], qtys:number[]) => ({pos, rows:[{style_no,color:'蓝',size:'M',qtys}]});
    const created = (await web().post('/api/v1/orders').set(auth(other)).send({
      style_no, customer_id:1, customer_po:old.po_no, qty_total:10, currency:'CNY', unit_price:56.75,
      matrix_data:matrix([{po_no:old.po_no,payment_route:old.payment_route}],[10]),
    }).expect(201)).body.data;
    const id = Number(created.id), path='/api/v1/orders/'+id;
    const getOrder = async () => (await web().get(path).set(auth(other)).expect(200)).body.data;
    const all = [old,newer,third];
    const data = matrix(all,[10,100,50]);
    const customer_po = all.map(p=>p.po_no).join(',');
    try {
      await web().put(path).set(auth(other)).send({qty_total:160, customer_po, matrix_data:data}).expect(200);
      const saved = await getOrder();
      expect(saved).toMatchObject({order_no:created.order_no, qty_total:160,total_amount:null});
      expect(saved.po_details).toMatchObject([
        {po_no:old.po_no,currency:'CNY',unit_price:56.75,amount:567.5},
        {po_no:newer.po_no,currency:'USD',unit_price:8.2,amount:820},
        {po_no:third.po_no,currency:'USD',unit_price:8.55,amount:427.5},
      ]);
      expect(saved.po_totals).toEqual([{currency:'CNY',amount:567.5},{currency:'USD',amount:1247.5}]);
      const list = (await web().get('/api/v1/orders').query({keyword:third.po_no}).set(auth(other)).expect(200)).body.data;
      expect(list).toHaveLength(1);
      expect(list[0].po_totals).toEqual(saved.po_totals);
      const stats = async (dimension:string) =>
        (await web().get('/api/v1/stats/orders').query({dimension}).set(auth(other)).expect(200)).body.data;
      expect(await stats('po')).toContainEqual(expect.objectContaining({key:third.po_no,currency:'USD',qtyTotal:50,amountTotal:427.5}));
      expect(await stats('currency')).toContainEqual(expect.objectContaining({key:'CNY',qtyTotal:10,amountTotal:567.5}));
      const opts = (await web().get('/api/v1/export-invoices/order-options').query({keyword:newer.po_no}).set(auth(other)).expect(200)).body.data;
      expect(opts.find(i=>+i.id===id)).toMatchObject({po_no:newer.po_no,unit_price:8.2,currency:'USD',order_qty:100});
      const items = all.map(p => ({order_id:id,style_no,po_no:p.po_no,quantity:1,unit_price:p.unit_price,amount:p.unit_price}));
      const mixed = await web().post('/api/v1/export-invoices').set(auth(other)).send({
        invoice_no:tag+'MIX',items,
      }).expect(400);
      expect(JSON.stringify(mixed.body)).toContain('币种');
      await web().put(path).set(auth(other)).send({matrix_data:matrix([old,{...newer,currency:'12X'},third],[10,100,50])}).expect(400);
      await db.query("UPDATE order_main SET status='CONTRACTED' WHERE id=?", [id]);
      const dto = {base:(await getOrder()).revision_key,customer_po,
        matrix:matrix([old,{...newer,unit_price:8.35},third],[10,100,50])};
      const preview = await web().post(path+'/revisions').set(auth(other)).send(dto).expect(201);
      expect((await getOrder()).po_totals).toEqual(saved.po_totals);
      await web().post(path+'/revisions').set(auth(other)).send({...dto,token:preview.body.data.token}).expect(201);
      const result = await getOrder();
      expect(result.order_no).toBe(created.order_no);
      expect(result.po_totals).toEqual([{currency:'CNY',amount:567.5},{currency:'USD',amount:1262.5}]);
      expect(result.po_details.map(r=>r.unit_price)).toEqual([56.75,8.35,8.55]);
    } finally {
      await db.query("DELETE FROM change_log WHERE biz_type='ORDER' AND biz_id=?",[id]);
      await db.query('DELETE FROM order_revision WHERE order_id=?',[id]);
      await db.query('DELETE FROM order_size_matrix WHERE order_id=?',[id]);
      await db.query('DELETE FROM order_main WHERE id=?',[id]);
    }
  });

  it('人民币 PO 在前，美元 PO 开票后按美元同步，不按订单的默认币种丢掉收汇', async () => {
    const style_no=tag+'FX';
    const order_id=await add('order_main',{company_id:other,customer_id:1,created_by:1,order_no:tag+'FX',style_no,
      customer_po:'001,002',qty_total:30,currency:'CNY',unit_price:55});
    await add('order_size_matrix',{order_id,matrix_data:JSON.stringify({
      pos:[{po_no:'001',payment_route:'JINJIANG',unit_price:55,currency:'CNY'},
        {po_no:'002',payment_route:'DIRECT',unit_price:8.2,currency:'USD'}],
      rows:[{style_no,qtys:[10,20]}],
    })});
    const invoice_id=await add('export_invoice',{company_id:other,invoice_no:tag+'FX',total_amount:164,currency:'USD',created_by:1});
    await add('export_invoice_item',{invoice_id,order_id,style_no,po_no:'002',quantity:20,unit_price:8.2,amount:164});
    await add('invoice_receipt',{invoice_id,receipt_date:'2026-11-18',amount:164,exchange_rate:6.88});
    try {
      const preview=await web().get(url+'/cost-preview').query({order_id}).set(auth(other)).expect(200);
      expect(preview.body.data.currency).toBe('USD');
      const created=await web().post(url).set(auth(other)).send({order_id,sync_invoice:true}).expect(201);
      const result=created.body.data;
      expect(result.currency).toBe('USD');
      expect(+result.invoice_amount_usd).toBe(164);
      expect(+result.receipt_usd).toBe(164);
    } finally {
      const [s]=await db.query('SELECT id FROM settlement WHERE order_id=?',[order_id]);
      if (s) {
        await db.query("DELETE FROM change_log WHERE biz_type='SETTLEMENT' AND biz_id=?",[s.id]);
        await db.query('DELETE FROM settlement_receipt WHERE settlement_id=?',[s.id]);
        await db.query('DELETE FROM settlement WHERE id=?',[s.id]);
      }
    }
  });

  it('S26DTX0106 两批实发共 2384 件关联同一原订单，订货 2400 件保留',async()=>{
    const style_no='I27.340.07736';
    const order_id=await add('order_main',{order_no:tag+'OR',style_no,company_id:other,customer_id:1,
      customer_po:'6800183718,6800183719',qty_total:2400,currency:'USD',unit_price:8.2,created_by:1});
    await add('order_main',{order_no:tag+'DEL',style_no,company_id:other,customer_id:1,qty_total:2384,deleted:1,created_by:1});
    const service=getApp().get(ExportInvoiceService);
    const lines=[{po_no:'6800183718',quantity:1491},{po_no:'6800183719',quantity:893}].map(x=>({
      ...x,style_no,order_no:'',amount:x.quantity*8.2,unit_price:8.2
    }));
    const items=await withCompany(other,()=>service.matchImportOrders(lines));
    expect(items.map(i=>i.order_id)).toEqual([order_id,order_id]);
    const eid=await add('export_invoice',{company_id:other,invoice_no:tag+'-S26DTX0106',currency:'USD',total_amount:19548.8});
    for(const item of items){
      const {order_id,style_no,po_no,amount}=item;
      const {quantity,unit_price}=lines.find(x=>x.po_no===po_no)!;
      await add('export_invoice_item',{invoice_id:eid,order_id,style_no,po_no,amount,quantity,unit_price});
    }
    const bill=await withCompany(other,()=>service.findOne(eid));
    // 旧资料只有总数，不能把 2400 重复写到两行。
    expect(bill.items.map(i=>Number(i.order_qty))).toEqual([2400,2400]);
    expect(bill.items.map(i=>i.po_order_qty)).toEqual([null,null]);
    expect(bill.items.reduce((s,r)=>s+Number(r.quantity),0)).toBe(2384);
    expect(+bill.total_amount).toBe(19548.8);
    const pos = lines.map((l,i) => ({ po_no:l.po_no,bds_order_no:'00'+(i+1),payment_route:'DIRECT' }));
    const matrix = { pos, rows:[{style_no,color:'red',size:'M',qtys:[1500,900]}] };
    await add('order_size_matrix',{order_id,matrix_data:JSON.stringify(matrix)});
    const get = async(route:string,keyword:string) =>
      (await web().get('/api/v1/'+route).query({keyword}).set(auth(other)).expect(200)).body.data;
    const order = (await get('orders','001')).find(i=>+i.id===order_id);
    expect(order.po_details.map(p=>[p.po_no,p.order_qty,p.invoice_qty])).toEqual([
      ['6800183718',1500,1491],['6800183719',900,893],
    ]);
    const opts = (await get('export-invoices/order-options','6800183719')).find(i=>+i.id===order_id);
    expect(opts).toMatchObject({po_no:'6800183719',bds_order_no:'002',order_qty:900});
    const revised = { ...matrix, pos:[{ ...pos[0],original_po_no:pos[0].po_no,po_no:tag+'001',bds_order_no:'0003' },pos[1]] };
    await web().put('/api/v1/orders/'+order_id).set(auth(other)).send({matrix_data:revised}).expect(200);
    const current = (await get('orders',tag+'001')).find(i=>+i.id===order_id);
    expect(current.order_no).toBe(tag+'OR');
    expect(current.po_details.map(p=>[p.po_no,p.bds_order_no,p.order_qty,p.invoice_qty])).toEqual([
      [tag+'001','0003',1500,1491],['6800183719','002',900,893],
    ]);
    for (const key of [tag+'001','6800183718','0003']) {
      const invoice = (await get('export-invoices',key)).find(i=>+i.id===eid);
      expect(invoice.items[0]).toMatchObject({po_no:tag+'001',bds_order_no:'0003',issued_refs:{po_no:'6800183718'},order_qty:2400,po_order_qty:1500,quantity:1491});
      expect(invoice.items[1]).toMatchObject({po_no:'6800183719',bds_order_no:'002',order_qty:2400,po_order_qty:900,quantity:893});
      expect(+invoice.total_amount).toBe(19548.8);
    }
    await web().put('/api/v1/orders/'+order_id).set(auth(other)).send({unit_price:8.3}).expect(200);
    const latest = await withCompany(other,()=>service.findOne(eid));
    expect(latest.items[0]).toMatchObject({po_no:tag+'001',issued_refs:{po_no:'6800183718'},order_no:tag+'OR'});
    expect(+latest.total_amount).toBe(19548.8);
    const stored = await db.query('SELECT po_no,quantity FROM export_invoice_item WHERE invoice_id=? ORDER BY id',[eid]);
    expect(stored).toEqual([{po_no:'6800183718',quantity:1491},{po_no:'6800183719',quantity:893}]);
    expect((await web().get('/api/v1/export-invoices').query({keyword:tag+'001'}).set(auth(company)).expect(200)).body.total).toBe(0);

  });
  it('已生成合同后更正 PO，预览不改原票，已收汇的发票保留原号和收款记录',async()=>{
    const order_no=tag+'REV',style_no=tag+'S';
    const before=tag+'A',after=tag+'B';
    const order_id=await add('order_main',{order_no,style_no,status:'CONTRACTED',company_id:other,
      customer_id:1,customer_po:before,qty_total:12,currency:'USD',unit_price:10,created_by:1});
    await add('order_size_matrix',{order_id,matrix_data:JSON.stringify({pos:[{po_no:before,payment_route:'DIRECT'}],
      rows:[{style_no,color:'蓝',size:'M',qtys:[12]}]})});
    const invoice_id=await add('export_invoice',{company_id:other,invoice_no:tag+'REV',currency:'USD',total_amount:120});
    await add('export_invoice_item',{invoice_id,order_id,style_no,po_no:before,amount:120,quantity:12});
    const rid=await add('invoice_receipt',{invoice_id,receipt_date:'2026-11-18',amount:120,exchange_rate:6.6622});
    const path='/api/v1/orders/'+order_id;
    const getBill=async()=> (await web().get('/api/v1/export-invoices/'+invoice_id).set(auth(other)).expect(200)).body.data;
    try {
      const {body}=await web().get(path).set(auth(other)).expect(200);
      const dto={base:body.data.revision_key,customer_po:after};
      const preview=await web().post(path+'/revisions').set(auth(other)).send(dto).expect(201);
      expect((await getBill()).items[0].po_no).toBe(before);
      await web().post(path+'/revisions').set(auth(other)).send({...dto,token:preview.body.data.token}).expect(201);
      const result=await getBill();
      expect(result.items[0]).toMatchObject({po_no:after,issued_refs:{po_no:before},order_no,quantity:12});
      expect(Number(result.receipt_total)).toBe(120);
      expect(result.mutation_block_reason).toBeTruthy();
      expect((await db.query('SELECT amount FROM invoice_receipt WHERE id=?',[rid])).map(r=>+r.amount)).toEqual([120]);
      expect((await db.query('SELECT po_no FROM export_invoice_item WHERE invoice_id=?',[invoice_id]))[0].po_no).toBe(before);
      await web().post(path+'/revisions').set(auth(other)).send({...dto,token:preview.body.data.token}).expect(409);
    } finally {
      await db.query("DELETE FROM change_log WHERE biz_type='ORDER' AND biz_id=?",[order_id]);
      await db.query('DELETE FROM order_revision WHERE order_id=?',[order_id]);
    }
  });
  it('修改未收汇发票备注时保留原 PO，防止跨发票借用原始明细',async()=>{
    const order_no=tag+'EM',style_no=tag+'M',invoice_no=tag+'EDIT';
    const order_id=await add('order_main',{order_no,style_no,company_id:other,customer_id:1,customer_po:'0001',qty_total:4,created_by:1});
    const invoice_id=await add('export_invoice',{company_id:other,invoice_no,currency:'USD',total_amount:40,created_by:1});
    const source_item_id=await add('export_invoice_item',{invoice_id,order_id,style_no,po_no:'0001',amount:40,quantity:4});
    const path='/api/v1/export-invoices/'+invoice_id;
    try {
      await web().put('/api/v1/orders/'+order_id).set(auth(other)).send({customer_po:'0002'}).expect(200);
      const getBill=async()=> (await web().get(path).set(auth(other)).expect(200)).body.data;
      const first=await getBill();
      const item={order_id,style_no,po_no:'0002',quantity:4,amount:40};
      const payload={invoice_no,remark:'订单数量保持原值',edit_version:first.edit_version};
      await web().put(path).set(auth(other)).send({...payload,items:[{...item,source_item_id:source_item_id+1}]}).expect(409);
      await web().put(path).set(auth(other)).send({...payload,items:[{...item,source_item_id}]}).expect(200);
      expect((await getBill()).items[0]).toMatchObject({po_no:'0002',issued_refs:{po_no:'0001'},order_no,quantity:4});
    } finally {
      await db.query('DELETE FROM order_size_matrix WHERE order_id=?',[order_id]);
      await db.query('DELETE FROM export_invoice_item WHERE invoice_id=?',[invoice_id]);
    }
  });
  if (process.env.DATEX_PO_FIXTURES) it('客户原始六份 PO 上传，逐份核对收款路径、款数、总数和货值',async()=>{
    const files:string[]=JSON.parse(readFileSync(process.env.DATEX_PO_FIXTURES!, 'utf8'));
    const expected=[
      ['JINJIANG','CNY',1,95,1053550],['DIRECT','USD',2,1011,2270030],
      ['FEIWU','USD',2,1266,2136164],['HAIQI','USD',1,1786,1739564],
      ['HAIQI','USD',1,1188,689040],['DIRECT','USD',42,83395,50645450],
    ];
    expect(files).toHaveLength(6);
    for (const [i,path] of files.entries()) {
      const {body}=await web().post('/api/v1/orders/po-preview').set(auth()).attach('file',path).expect(201);
      const {route,currency,lines}=body.data;
      expect([route,currency,new Set(lines.map(r=>r.style)).size,lines.reduce((t,r)=>t+r.qty,0),
        Math.round(lines.reduce((t,r)=>t+r.qty*r.price,0)*100)]).toEqual(expected[i]);
    }
  },60000);
  it('非 PO 内容不进入解析程序',async()=>{
    await web().post('/api/v1/orders/po-preview').set(auth()).attach('file',Buffer.from('invalid'),'test.xlsx').expect(400);
  });
  if (process.env.DATEX_DOMESTIC_FIXTURE) {
    it('税务样表实测，原表预览、识别、幂等、跨公司隔离、分笔收款与撤销', async () => {
      const order_id = await add('order_main', {
        order_no: tag + 'D',
        company_id: other,
        customer_po: '4200549704',
        style_no: tag,
        customer_id: 1,
        created_by: 1,
      });
      const eid = await add('export_invoice', {
        company_id: other,
        invoice_no: '26FW0501B34',
        total_amount: 100,
        currency: 'USD',
      });
      await add('export_invoice_item', { invoice_id: eid, order_id, amount: 100, po_no: '4200549704' });
      const api = '/api/v1/domestic-invoices';
      const upload = (companyId: number, revision?: string) => {
        const r = web()
          .post(api + (revision ? '/import' : '/preview'))
          .set(auth(companyId));
        if (revision) r.field('revision', revision);
        return r.attach('file', process.env.DATEX_DOMESTIC_FIXTURE!);
      };
      await upload(company).expect(400);
      const preview = await upload(other);
      if (preview.status !== 201) throw new Error(preview.status + ' ' + preview.body.msg);
      const { items, revision } = preview.body.data;
      expect(items.length).toBe(56);
      expect(items.reduce((n, r) => n + r.cents, 0)).toBe(1597579323);
      expect(items.find((r) => r.orders.includes(order_id))).toBeDefined();
      const result = await upload(other, revision);
      if (result.status !== 201) throw new Error(result.status + ' ' + result.body.msg);
      expect(result.body.data.count).toBe(56);
      await upload(other, revision).expect(409);
      const repeated = (await upload(other).expect(201)).body.data;
      expect(repeated.items.every((i) => i.issue)).toBeTruthy();
      const list = async () => (await web().get(api).set(auth(other)).expect(200)).body.data.bills;
      const bills = await list();
      expect(bills.length).toBe(56);
      const target = bills.find((r) => !r.orders.length && +r.amount > 10);
      const base = api + '/' + target.id;
      await web()
        .patch(base + '/orders')
        .set(auth(other))
        .send({ orders: [a], previous: [] })
        .expect(400);
      await web()
        .patch(base + '/orders')
        .set(auth(other))
        .send({ orders: [order_id], previous: [] })
        .expect(200);
      const data = { received_on: '2026-12-15', amount: 5, bank_ref: tag + 'PAY' };
      const pay = (d: any) =>
        web()
          .post(base + '/receipts')
          .set(auth(other))
          .send(d);
      await web()
        .post(base + '/receipts')
        .set(auth())
        .send(data)
        .expect(404);
      const first = await pay(data).expect(201);
      await pay(data).expect(409);
      const read=()=>withCompany(other,()=>getApp().get(ExportInvoiceService).findOne(eid));
      const reduction={...data,amount:1,bank_ref:tag+'FEIWU',export_invoice_id:eid,offset_usd:37.2};
      const rr=await pay(reduction).expect(201);
      expect(await read()).toMatchObject({receipt_total:0,domestic_offset:37.2,receipt_balance:62.8});
      await pay({...reduction,bank_ref:tag+'x',offset_usd:62.81}).expect(400);
      await web().patch(base+'/receipts/'+rr.body.data.id+'/void').set(auth(other)).send({}).expect(200);
      expect(await read()).toMatchObject({receipt_total:0,receipt_balance:100});
      await pay({ ...data, bank_ref: 'over', amount: +target.amount }).expect(400);
      const last = await Promise.all(
        ['A', 'B'].map((bank_ref) => pay({ ...data, bank_ref, amount: +(target.amount - 5).toFixed(2) })),
      );
      expect(last.map((r) => r.status).sort()).toEqual([201, 400]);
      const updated = async () => (await list()).find((r) => r.id === target.id);
      expect((await updated()).balance).toBe(0);
      await web()
        .patch(base + '/receipts/' + first.body.data.id + '/void')
        .set(auth(other))
        .send({})
        .expect(200);
      expect((await updated()).balance).toBe(5);
      expect(await db.query('SELECT id FROM invoice_receipt WHERE invoice_id=?', [eid])).toEqual([]);
    }, 40000);
  }

  describe('订单材料的自动采购量及空表补入', () => {
    const cloth = { item_name: '面料', unit: '米', unit_price: 2, net_usage: 1.23, loss_rate: 0, final_purchase_manual: 0 };
    const purchase = (order: any) => order.materials.map(m => [
      Number(m.total_purchase), Number(m.final_purchase), m.final_purchase_manual, Number(m.budget),
    ]);
    const ids: number[] = [];
    afterEach(async () => {
      for (const id of ids.splice(0)) {
        await db.query('DELETE cm FROM contract_material cm JOIN contract c ON c.id=cm.contract_id WHERE c.order_id=? AND c.company_id=?', [id, company]);
        await db.query('DELETE FROM contract WHERE order_id=? AND company_id=?', [id, company]);
        await db.query("DELETE FROM change_log WHERE biz_type='ORDER' AND biz_id=?", [id]);
        await db.query('DELETE FROM order_material WHERE order_id=?', [id]);
        await db.query('DELETE FROM order_size_matrix WHERE order_id=?', [id]);
        await db.query('DELETE FROM order_main WHERE id=? AND company_id=?', [id, company]);
      }
    });

    async function createOrder(key: string, materials: object[]) {
      const style_no = tag + key;
      const po = { po_no: tag + key, payment_route: 'JINJIANG', currency: 'CNY', unit_price: 56.75 };
      const matrix = (qty: number) => ({ pos: [po], rows: [{ style_no, color: '蓝', size: 'M', qtys: [qty] }] });
      const created = (await web().post('/api/v1/orders').set(auth()).send({
        customer_id: 1, style_no, customer_po: po.po_no, currency: po.currency, unit_price: po.unit_price,
        qty_total: 10, matrix_data: matrix(10), materials,
      }).expect(201)).body.data;
      const id = Number(created.id);
      ids.push(id);
      const path = '/api/v1/orders/' + id;
      const read = async () => (await web().get(path).set(auth()).expect(200)).body.data;
      return { id, path, read, matrix };
    }

    it('新建按行默认进一，草稿改件数、下单后改耗用只重算自动量，已订行保持签约数量', async () => {
      const materials = [
        cloth,
        { ...cloth, item_name: '里布', round_up: 0 },
        { ...cloth, item_name: '衬布', final_purchase_manual: 1, final_purchase: 12.8 },
        { ...cloth, item_name: '网布', final_purchase_manual: 1, final_purchase: 13 },
      ];
      const { id, path, read, matrix } = await createOrder('MAT', materials);
      const initial = await read();
      expect(purchase(initial)).toEqual([
        [12.3, 13, 0, 26], [12.3, 12.3, 0, 24.6], [12.3, 12.8, 1, 25.6], [12.3, 13, 1, 26],
      ]);
      const rows = materials.map((m, i) => ({ ...m, id: initial.materials[i].id }));
      await web().put(path).set(auth()).send({ qty_total: 12, matrix_data: matrix(12), materials: rows }).expect(200);
      expect(purchase(await read())).toEqual([
        [14.76, 15, 0, 30], [14.76, 14.76, 0, 29.52], [14.76, 12.8, 1, 25.6], [14.76, 13, 1, 26],
      ]);
      await web().patch(path + '/advance').set(auth()).expect(200);
      const contract_id = await add('contract', {
        company_id: company, order_id: id, contract_no: tag + 'MAT', type: 'MATERIAL',
        factory_id: 1, total_amount: 26, created_by: 1,
      });
      await add('contract_material', {
        contract_id, order_material_id: rows[3].id, item_name: '网布', qty: 13, unit_price: 2, amount: 26,
      });
      const revised = [
        { ...rows[0], net_usage: 1.08 }, { ...rows[1], net_usage: 1.08 },
        { ...rows[2], final_purchase: 14.25 }, { ...rows[3], net_usage: 9, final_purchase: 99 },
      ];
      await web().put(path + '/materials').set(auth()).send({ materials: revised }).expect(200);
      const saved = await read();
      expect(saved.materials.map(m => m.id)).toEqual(rows.map(m => m.id));
      expect(saved.materials[3].contracted).toBe(true);
      expect(purchase(saved)).toEqual([
        [12.96, 13, 0, 26], [12.96, 12.96, 0, 25.92], [14.76, 14.25, 1, 28.5], [14.76, 13, 1, 26],
      ]);
      const reset = { ...cloth, item_name: '衬布', id: rows[2].id };
      await web().put(path + '/materials').set(auth()).send({ materials: [revised[0], revised[1], reset, rows[3]] }).expect(200);
      expect(purchase(await read())[2]).toEqual([14.76, 15, 0, 30]);
    });

    it.each(['DRAFT', 'CONFIRMED'])('%s 空表补料保留订单价格，拒绝跨公司和重复补入', async status => {
      const { path, read } = await createOrder('EMPTY' + status, []);
      const confirmed = status === 'CONFIRMED';
      if (confirmed) await web().patch(path + '/advance').set(auth()).expect(200);
      const endpoint = confirmed ? path + '/materials' : path;
      const before = await read();
      expect(before.materials).toHaveLength(0);
      const body = { expect_empty_materials: true, materials: [cloth] };
      await web().put(endpoint).set(auth(other)).send(body).expect(404);
      await web().put(endpoint).set(auth()).send(body).expect(200);
      const saved = await read();
      expect(purchase(saved)).toEqual([[12.3, 13, 0, 26]]);
      expect(saved.po_details).toEqual(before.po_details);
      expect(saved.po_totals).toEqual([{ currency: 'CNY', amount: 567.5 }]);
      expect(Number(saved.unit_price)).toBe(56.75);
      expect(saved.status).toBe(status);
      await web().put(endpoint).set(auth()).send({
        ...body, materials: [{ ...cloth, item_name: '另一个页面的材料' }],
      }).expect(400);
      expect((await read()).materials).toEqual(saved.materials);
    });
  });
});
