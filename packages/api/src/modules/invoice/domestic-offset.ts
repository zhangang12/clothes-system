import {BadRequestException} from '@nestjs/common';
import { domesticShares, type DomesticShare } from './domestic-allocations';
import { cents } from './domestic-invoice';
import {companySql} from '../../common/company-scope';
import type {EntityManager} from 'typeorm';
import {confirmedFeeSql} from './receipt-fees';

// 抵减仅影响应收。不得增加银行收汇、可用人民币、结汇金额或退税额。
export const offsetSql = '(SELECT COALESCE(SUM(dr.offset_usd),0) FROM domestic_receipt dr WHERE dr.company_id=e.company_id AND dr.export_invoice_id=e.id AND dr.voided_at IS NULL)';
export async function offsets(db:Pick<EntityManager,'query'>,ids:number[]) {
  if(!ids.length) return new Map<number,number>();
  const rows = await db.query(`SELECT e.id,${offsetSql} AS domestic_offset FROM export_invoice e WHERE e.id IN (?) AND e.deleted=0${companySql('e')}`,[ids]);
  const map=new Map<number,number>();
  for(const row of rows??[])if(+row.domestic_offset>0)map.set(+row.id,+row.domestic_offset);
  return map;
}
export const balanceSql = '(e.total_amount-COALESCE((SELECT SUM(ir.amount) FROM invoice_receipt ir WHERE ir.invoice_id=e.id),0)-'+confirmedFeeSql+'-'+offsetSql+')';

// 先按 PO 识别本公司的收款方式，客人付给代理出口方的美元不能登记成本公司收汇。
export async function checkReceiptRoute(m:EntityManager,id:number,company:number,domestic:boolean) {
  const rows=await m.query(`SELECT i.id,i.po_no,pm.po,pm.route FROM export_invoice_item i
    JOIN order_main o ON o.id=i.order_id AND o.company_id=? AND o.deleted=0
    JOIN order_size_matrix mx ON mx.order_id=o.id
    JOIN JSON_TABLE(mx.matrix_data,'$.pos[*]' COLUMNS(po VARCHAR(255) PATH '$.po_no',route VARCHAR(20) PATH '$.payment_route')) pm
    WHERE i.invoice_id=? AND pm.route IN ('FEIWU','DIRECT','JINJIANG','HAIQI','DOMESTIC')`,[company,id]);
  const norm=(x:unknown)=>String(x??'').trim().toUpperCase();
  const matches=rows.filter(r=>!norm(r.po_no)||norm(r.po)===norm(r.po_no));
  if(rows.some(r=>!matches.some(x=>x.id===r.id)))
    throw new BadRequestException('出口合同的 PO 与订单收款方式不符，请核对 PO 后再登记。');
  if(domestic&&matches.some(r=>r.route==='DIRECT'))
    throw new BadRequestException('本票含达泰自营美元 PO，请核对后分别登记。');
  if(!domestic&&matches.some(r=>r.route!=='DIRECT'))
    throw new BadRequestException('本票含人民币收款 PO，请在出口发票的内销页登记人民币到账及对应美元抵减。');
}

export async function guardOffset(m:EntityManager,id:number,company:number,orders:number[],amount:number,undo=false,shares?:DomesticShare[]) {
  const [doc]=await m.query("SELECT id FROM export_invoice WHERE id=? AND company_id=? AND deleted=0 AND currency='USD' FOR UPDATE",[id,company]);
  if(!doc)throw new BadRequestException('请选择本公司的美元出口合同号');
  if(undo)return;
  await checkReceiptRoute(m,id,company,true);
  const lines=await m.query(`SELECT i.order_id,i.amount,o.deleted,o.company_id FROM export_invoice_item i LEFT JOIN order_main o ON o.id=i.order_id WHERE i.invoice_id=?`,[id]);
  const linked = lines.filter(l=>orders.includes(+l.order_id)&&!+l.deleted&&+l.company_id===company);
  if(!linked.length || lines.some(l=>+l.deleted || +l.company_id!==company || !l.order_id))
    throw new BadRequestException('请先核实该出口合同中各款的有效订单。');
  const lock = await m.query("SELECT id FROM settlement WHERE company_id=? AND order_id IN (?) AND deleted=0 AND (status='CONFIRMED' OR profit_reviewed_at IS NOT NULL) LIMIT 1 FOR SHARE",[company,orders]);
  if(lock.length)throw new BadRequestException('结算已确认，请先核对并重开原结算单');
  const [row]=await m.query(`SELECT ${balanceSql} AS balance FROM export_invoice e WHERE e.id=? AND e.company_id=?`,[id,company]);
  if(Math.round(amount*10000)>Math.round(+row.balance*10000))throw new BadRequestException('抵减金额超过原美元应收余额，请核对已登记收汇和已抵减金额');

  // 同一出口合同的多款不能相互占用应收。以订单合计货值为限，汇总同款全部 PO 后仅扣一次。
  const ids=[...new Set<number>(lines.map(l=>Number(l.order_id)))];
  if(ids.length===1 && orders.length===1)return;
  if(!shares)throw new BadRequestException('多款收款请分别填写各款金额。');
  const previous=await m.query(`SELECT r.invoice_id,r.amount,r.offset_usd,r.order_allocations,
    (SELECT JSON_ARRAYAGG(l.order_id) FROM domestic_invoice_order l WHERE l.invoice_id=r.invoice_id) ids
    FROM domestic_receipt r WHERE r.export_invoice_id=? AND r.company_id=? AND r.voided_at IS NULL`,[id,company]);
  const used=new Map<number,number>();
  for(const row of previous) {
    const keys=typeof row.ids==='string'?JSON.parse(row.ids):row.ids;
    for(const s of domesticShares(row,(keys??[]).map(Number)))
      used.set(s.order_id,(used.get(s.order_id)||0)+cents(s.offset_usd||0));
  }
  const [summary]=await m.query(`SELECT e.total_amount,${confirmedFeeSql} fees,
     COALESCE((SELECT SUM(ir.amount) FROM invoice_receipt ir WHERE ir.invoice_id=e.id),0) paid
     FROM export_invoice e WHERE e.id=? AND e.company_id=?`,[id,company]);
  if(ids.length>1 && (+summary.paid || +summary.fees))throw new BadRequestException('该多款出口票已有收汇或扣费，请先核对各款实际收款方式。');
  for(const s of shares){
    const cap=lines.filter(l=>+l.order_id===s.order_id).reduce((n,l)=>n+Math.round(+l.amount*10000),0);
    if(((used.get(s.order_id)||0)+cents(s.offset_usd||0))*100>cap)
      throw new BadRequestException('本次抵减超过该款剩余美元应收，请按出口合同逐款核对。');
  }
}
