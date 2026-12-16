import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { getApp, initApp, financeAuth } from './e2e-helpers';

describe('内销与混合 PO 结算（MySQL）',()=>{
  const tag='LOCAL'+Date.now().toString(36).toUpperCase();
  let db:DataSource, company:number, seq=0;
  const inserted:[string,number][]=[];
  async function add(table:string,data:Record<string,unknown>){
    const keys=Object.keys(data).map(k=>'`'+k+'`').join(',');
    const sql='INSERT INTO '+table+' ('+keys+') VALUES ('+Object.keys(data).map(()=>'?').join(',')+')';
    const id=Number((await db.query(sql,Object.values(data))).insertId);
    inserted.push([table,id]);
    return id;
  }
  const web=()=>request(getApp().getHttpServer());
  const headers=()=>({...financeAuth(),'x-company-profile-id':String(company)});
  const base='/api/v1/settlements';
  const url=(id:number)=>'/api/v1/domestic-invoices/'+id+'/receipts';
  async function order(pos:any[],currency='USD'){
    const no=tag+(++seq);
    const order_id=await add('order_main',{company_id:company,order_no:no,style_no:no,currency,customer_id:1,created_by:1});
    await add('order_size_matrix',{order_id,matrix_data:JSON.stringify({pos})});
    return order_id;
  }
  async function bill(orders:number[],amount:number){
    const id=await add('domestic_invoice',{company_id:company,amount,invoice_no:tag+(++seq),buyer:'测试国内购方',issued_on:'2026-12-10',created_by:1});
    for(const order_id of orders)await add('domestic_invoice_order',{invoice_id:id,order_id,linked_by:1});
    return id;
  }
  async function invoke(req:any,status:number=201) {
    const r=await req;
    if(r.status!==status)throw Error([r.status, r.body.msg || JSON.stringify(r.body)].join(' '));
    return r.body.data;
  }
  const create=(order_id:number)=>web().post(base).set(headers()).send({order_id,goods_amount_tax:113,sync_invoice:true});
  const confirm=(id:number)=>web().patch(base+'/'+id+'/confirm').set(headers()).send({});
  const read=(id:number)=>invoke(web().get(base+'/'+id).set(headers()),200);
  const pay=(id:number,amount:number,extra={})=>web().post(url(id)).set(headers()).send({amount,bank_ref:tag+(++seq),received_on:'2026-12-11',...extra});
  const undo=(id:number,receipt:number)=>web().patch(url(id)+'/'+receipt+'/void').set(headers()).send({});
  beforeAll(async()=>{
    await initApp();
    db=getApp().get(DataSource);
    company=await add('company_profile',{name:tag,tax_no:tag,short_name:tag});
  });
  afterAll(async()=>{
    if(company){
      await db.query('DELETE FROM domestic_receipt WHERE company_id=?',[company]);
      for(const table of ['settlement_receipt','settlement_refund_entry','settlement_cost'])
        await db.query('DELETE FROM '+table+' WHERE settlement_id IN (SELECT id FROM settlement WHERE company_id=?)',[company]);
      await db.query('DELETE FROM settlement WHERE company_id=?',[company]);
    }
    for(const [table,id] of inserted.reverse())await db.query('DELETE FROM '+table+' WHERE id=?',[id]);
  });
  it('纯人民币分次到账、撤销回退、收齐后确认并核定利润，不虚增收汇或退税',async()=>{
    const o=await order([{po_no:'J',payment_route:'JINJIANG'}],'CNY');
    const b=await bill([o],1000);
    const {id}=await invoke(create(o));
    await create(o).expect(400);
    const first=await invoke(pay(b,400));
    let r=await read(id);
    expect(+r.settle_amount).toBe(400);
    expect(r.collection_status).toBe('部分收款');
    expect(r.conversion_status).toBe('无需结汇');
    expect(+r.profit_ready).toBe(0);
    await confirm(id).expect(400);
    await undo(b,first.id).expect(200);
    expect(+(await read(id)).settle_amount).toBe(0);
    const final=await invoke(pay(b,1000));
    r=await read(id);
    expect([+r.receipt_usd,+r.settle_amount,+r.tax_refund,r.collection_status]).toEqual([0,1000,0,'已结清']);
    await invoke(confirm(id),200);
    await undo(b,final.id).expect(400);
    const reviewed=await invoke(web().patch(base+'/'+id+'/review-profit').set(headers()).send({no_refund:true}),200);
    expect(+reviewed.final_profit).toBe(830);
  });
  it('一票两款，同款多 PO，按财务输入分配人民币与抵减美元，全部结算后同时完结',async()=>{
    const a=await order([{po_no:'A',payment_route:'HAIQI'},{po_no:'B',payment_route:'HAIQI'}]);
    const b=await order([{po_no:'C',payment_route:'HAIQI'}]);
    const inv=await add('export_invoice',{company_id:company,invoice_no:tag+(++seq),currency:'USD',total_amount:100});
    for(const [po_no,order_id,amount] of [['A',a,20],['B',a,30],['C',b,50]])
      await add('export_invoice_item',{invoice_id:inv,po_no,order_id,amount});
    const billId=await bill([a,b],690);
    const ab=(n:number,m:number)=>({export_invoice_id:inv,offset_usd:n+m,order_allocations:[
      {order_id:a,amount:350,offset_usd:n},{order_id:b,amount:340,offset_usd:m}]});
    await pay(billId,690).expect(400);
    await pay(billId,690,ab(51,49)).expect(400);
    // 同票分次收款，累计抵减不能透支任一款，且不按汇率推算各款。
    const split=(n:number,m:number)=>({export_invoice_id:inv,offset_usd:n+m,order_allocations:[
      {order_id:a,amount:175,offset_usd:n},{order_id:b,amount:170,offset_usd:m}]});
    await pay(billId,345,split(20,30)).expect(201);
    await pay(billId,345,split(31,19)).expect(400);
    await pay(billId,345,split(30,20)).expect(201);
    const x=await invoke(create(a)), y=await invoke(create(b));
    expect([+x.settle_amount,+y.settle_amount,+x.receipt_usd,+y.receipt_usd]).toEqual([350,340,0,0]);
    const sources=(await read(x.id)).domestic_receipts;
    expect(sources.map(r=>[r.amount_cny,r.offset_usd])).toEqual([[175,20],[175,30]]);
    const closed=async()=>Number((await db.query('SELECT COUNT(*) n FROM order_main WHERE id IN (?) AND settled_at IS NOT NULL',[[a,b]]))[0].n);
    await invoke(confirm(x.id),200);
    expect(await closed()).toBe(0);
    await invoke(confirm(y.id),200);
    expect(await closed()).toBe(2);
  });
  it('分开的两张内销票分别抵减同一出口合同的两款',async()=>{
    const a=await order([{po_no:'A',payment_route:'FEIWU'}]);
    const b=await order([{po_no:'B',payment_route:'FEIWU'}]);
    const inv=await add('export_invoice',{company_id:company,invoice_no:tag+(++seq),currency:'USD',total_amount:100});
    for(const [po_no,order_id,amount] of [['A',a,40],['B',b,60]])
      await add('export_invoice_item',{invoice_id:inv,po_no,order_id,amount});
    const first=await bill([a],300),second=await bill([b],390);
    const offset=(n:number)=>({export_invoice_id:inv,offset_usd:n});
    await pay(first,300,offset(41)).expect(400);
    await pay(first,300,offset(40)).expect(201);
    await pay(second,390,offset(60)).expect(201);
    expect(+(await invoke(create(a))).settle_amount).toBe(300);
    expect(+(await invoke(create(b))).settle_amount).toBe(390);
  });
  it('同款自营与代理按 PO 核对，人民币只计一次，仅自营合同可退税',async()=>{
    const o=await order([{po_no:'D',payment_route:'DIRECT'},{po_no:'L',payment_route:'FEIWU'}]);
    const direct=await add('export_invoice',{company_id:company,invoice_no:tag+'SELF',currency:'USD',total_amount:100});
    const local=await add('export_invoice',{company_id:company,invoice_no:tag+'AGENT',currency:'USD',total_amount:200});
    for(const [invoice_id,po_no,amount] of [[direct,'D',100],[local,'L',200]])
      await add('export_invoice_item',{invoice_id,po_no,order_id:o,amount});
    await add('invoice_receipt',{invoice_id:direct,amount:100,receipt_date:'2026-12-11',exchange_rate:7,
      conversion_date:'2026-12-11',conversion_rate:7,conversion_amount:100,available_cny:690});
    const b=await bill([o],1400);
    await pay(b,1400,{export_invoice_id:direct,offset_usd:100}).expect(400);
    await invoke(pay(b,1400,{export_invoice_id:local,offset_usd:200}));
    const {id}=await invoke(create(o));
    const refund=(no:string)=>web().patch(base+'/'+id+'/refund-received').set(headers()).send({
      amount:13,request_key:tag+no,mode:'ACTUAL',received_date:'2026-12-14',bank_ref:'BANK ['+tag+no+']',complete:true});
    await refund('AGENT').expect(400);
    await invoke(refund('SELF'),200);
    const r=await read(id);
    expect([+r.receipt_usd,+r.settle_amount,+r.tax_refund]).toEqual([100,2100,13]);
    await invoke(confirm(id),200);
    const reviewed=await invoke(web().patch(base+'/'+id+'/review-profit').set(headers()).send({no_refund:false}),200);
    expect(+reviewed.final_profit).toBe(1856.7);
  });
});
