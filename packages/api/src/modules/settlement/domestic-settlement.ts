import { BadRequestException } from '@nestjs/common';
import { EntityManager, In } from 'typeorm';
import { currentCompanyId } from '../../common/company-scope';
import { cents } from '../invoice/domestic-invoice';
import { domesticShares } from '../invoice/domestic-allocations';
import { receiptOrder, receiptOrderColumns } from '../invoice/receipt-po';
import { Settlement } from './settlement.entity';
import { SettlementReceipt } from './settlement-receipt.entity';
import { checkRefundAccess } from './settlement-access';
import { applyDerived } from './settlement-amounts';

type Local = NonNullable<Settlement['cross_options']>['domestic'];
type Reader = Pick<EntityManager,'query'>;
const norm = (x: unknown) => String(x ?? '').trim().toUpperCase();
const localRoutes = new Set(['FEIWU','HAIQI','JINJIANG','DOMESTIC']);

// 内销发票和收款按订单读取一次，不能和多行出口发票、PO 做笛卡尔积。
export interface DomesticSource {
  invoice_no:string;
  received_on:string;
  amount_cny:number;
  offset_usd:number;
  export_contract_no:string|null;
}
export async function readLocal(db:Reader,s:Settlement,sources?:DomesticSource[]): Promise<Local> {
  const company=currentCompanyId(), order=Number(s.order_id);
  if (!company || !order || company !== Number(s.company_id)) return;
  const [header] = await db.query(`SELECT ${receiptOrderColumns}
    FROM order_main o JOIN order_size_matrix mx ON mx.order_id=o.id
    WHERE o.id=? AND o.company_id=? AND o.deleted=0`,[order,company]) ?? [];
  const { routes: pos, current } = receiptOrder(header);
  const bills:any[] = await db.query(`SELECT b.id,b.amount,b.invoice_no,
    (SELECT JSON_ARRAYAGG(l.order_id) FROM domestic_invoice_order l WHERE l.invoice_id=b.id) ids
    FROM domestic_invoice_order x JOIN domestic_invoice b ON b.id=x.invoice_id
    WHERE x.order_id=? AND b.company_id=?`,[order,company]) ?? [];
  const domestic=pos.filter(p=>localRoutes.has(p.route));
  if (!bills.length && !domestic.length) return;
  const direct=pos.filter(p=>p.route==='DIRECT');
  const snapshot:Local={amount_cny:0,complete:!!bills.length,mixed:!!direct.length,invoice_count:bills.length,direct_contracts:[]};
  if(!bills.length) snapshot.issue='请先在内销页关联本款发票并登记人民币收款。';
  if(direct.length && !domestic.length) snapshot.issue='请先在订单中区分内销和自营出口 PO。';
  const lines:any[]=await db.query(`SELECT e.invoice_no,i.po_no,i.style_no,i.bds_order_no,
    EXISTS(SELECT 1 FROM invoice_receipt r WHERE r.invoice_id=e.id) bank,
    EXISTS(SELECT 1 FROM domestic_receipt d WHERE d.export_invoice_id=e.id AND d.company_id=e.company_id AND d.voided_at IS NULL) reduced
    FROM export_invoice_item i JOIN export_invoice e ON e.id=i.invoice_id
    WHERE e.company_id=? AND e.deleted=0 AND i.order_id=? ORDER BY e.invoice_no,i.id`,[company,order]);
  const matched=new Set<string>(), localContracts=new Set<string>();
  for (const r of lines) {
    const po=norm(current(r).po_no);
    const self=!!po && direct.some(p=>norm(p.po_no)===po);
    const agent=!!po && domestic.some(p=>norm(p.po_no)===po);
    if (snapshot.mixed && self===agent) snapshot.issue='请按客户 PO 区分自营和内销出口合同，避免重复计入。';
    if(self) {
      matched.add(po);
      if (!snapshot.direct_contracts.includes(r.invoice_no)) snapshot.direct_contracts.push(r.invoice_no);
      if (+r.reduced) snapshot.issue='自营出口合同已有人民币抵减，请先核对收款。';
    } else {
      localContracts.add(r.invoice_no);
      if (+r.bank) snapshot.issue='内销对应的出口合同已有银行收汇，请核实实际收款方及原收款。';
    }
  }
  if (direct.some(p=>!matched.has(norm(p.po_no)))) snapshot.issue='自营 PO 尚未关联对应的出口合同。';
  if (snapshot.direct_contracts.some(x=>localContracts.has(x))) {
    snapshot.issue='同一出口合同含两种收款方式，请按 PO 分开核对。';
    snapshot.direct_contracts=snapshot.direct_contracts.filter(x=>!localContracts.has(x));
  }
  if(!bills.length)return snapshot;
  const rows=await db.query(`SELECT r.invoice_id,r.amount,r.order_allocations,r.offset_usd,r.bank_ref,
    DATE_FORMAT(r.received_on,'%Y-%m-%d') received_on, e.invoice_no export_contract_no
    FROM domestic_receipt r LEFT JOIN export_invoice e ON e.id=r.export_invoice_id AND e.company_id=r.company_id AND e.deleted=0
    WHERE r.company_id=? AND r.invoice_id IN (?) AND r.voided_at IS NULL ORDER BY r.received_on,r.id`,
    [company,bills.map(b=>b.id)]);
  let total=0;
  for(const b of bills) {
    const ids=(typeof b.ids==='string'? JSON.parse(b.ids) : b.ids).map(Number);
    let paid=0,part=0;
    for(const r of rows.filter(row=>+row.invoice_id===+b.id)){
      if(!r.received_on||!String(r.bank_ref||'').trim()) {
        snapshot.issue='请补齐内销收款日期及银行流水。';
        continue;
      }
      paid+=cents(r.amount);
      try {
        const share=domesticShares(r,ids).find(a=>a.order_id===order);
        if(share && cents(share.amount)) {
          part+=cents(share.amount);
          sources?.push({invoice_no:b.invoice_no,received_on:r.received_on,amount_cny:+share.amount,
            offset_usd:+share.offset_usd||0,export_contract_no:r.export_contract_no});
        }
      } catch (err) {
        if(!(err instanceof BadRequestException))throw err;
        snapshot.issue='内销发票 '+b.invoice_no+' 缺少有效的分款金额，请撤销原收款后按款登记。';
      }
    }
    if (paid!==cents(b.amount)) snapshot.complete=false;
    if (paid===cents(b.amount)&&!part) snapshot.issue='内销发票 '+b.invoice_no+' 已收齐，本款未分到收款，请核实关联。';
    total+=part;
  }
  snapshot.amount_cny=total/100;
  return snapshot;
}

export async function syncDomestic(m:EntityManager,s:Settlement) {
  const local=await readLocal(m,s);
  if(!local) {
    if(s.cross_options?.domestic) delete s.cross_options.domestic;
    return;
  }
  const [other]=await m.query('SELECT id FROM settlement WHERE company_id=? AND order_id=? AND deleted=0 AND id<>? LIMIT 1',
    [s.company_id,s.order_id,s.id||0]);
  if(s.shipment_ids || other)
    throw new BadRequestException('该款含人民币收款，请合并为一张整单结算，避免分批重复带入。');
  s.cross_options={...s.cross_options,domestic:local};
  // 内销货款已含退税。混合单只有自营 PO 可登记实到，不能按整单成本估算。
  if(s.refund_status==='ESTIMATED')s.tax_refund=0;
  return local;
}

// 内销登记、撤销、改关联，与在办草稿在同一事务中更新。已确认的原单必须先重开。
export async function refreshDomesticDrafts(m:EntityManager, company:number, orders:number[], feeRate:number, user:number) {
  if(!orders.length)return;
  const ids=[...new Set(orders)];
  await m.query('SELECT id FROM order_main WHERE company_id=? AND id IN (?) AND deleted=0 ORDER BY id FOR UPDATE',[company,ids]);
  const drafts=await m.find(Settlement,{where:{company_id:company,order_id:In(ids),deleted:0},
    order:{id:'ASC'},lock:{mode:'pessimistic_write'}});
  for(const s of drafts) {
    if(s.settlement_scope==='CROSS_COMPANY')await checkRefundAccess(m,user,company,Number(s.cost_company_id));
    if(s.status!=='DRAFT'||s.profit_reviewed_at)
      throw new BadRequestException('本款结算已确认，请先重开原结算单再修改内销收款或关联。');
    await syncDomestic(m,s);
    const receipts=await m.find(SettlementReceipt,{where:{settlement_id:s.id}});
    applyDerived(s,+s.goods_amount_tax,+s.goods_amount_extax,receipts,feeRate);
    await m.save(Settlement,s);
  }
}

async function verifyContract(db:Reader,s:Settlement,local:Local,key:string,bank:string) {
  if(!local)return;
  const match=/^tax-match-(\d+)-(\d+)$/.exec(key);
  const contract=match? (await db.query('SELECT contract_no FROM export_tax_refund_match WHERE company_id=? AND id=?',[s.company_id,match[1]]))[0]?.contract_no
    : /\[([^\]]+)\]$/.exec(bank||'')?.[1];
  if (!local.mixed || !contract || !local.direct_contracts.includes(contract))
    throw new BadRequestException('人民币内销货款已含退税，只有本款自营 PO 对应的出口合同可另计退税。');
}

export async function checkDomesticRefund(db:Reader,s:Settlement,key:string,bank?:string) {
  const local=await readLocal(db,s);
  if(!local)return;
  if(local.issue && (local.invoice_count || !local.direct_contracts.length))throw new BadRequestException(local.issue);
  await verifyContract(db,s,local,key,bank);
}

export async function validateDomestic(m:EntityManager,s:Settlement) {
  const local=await readLocal(m,s);
  const old=s.cross_options?.domestic;
  if(!local && !old)return;
  if(local?.issue) throw new BadRequestException(local.issue);
  if(!local?.complete || !local.amount_cny)
    throw new BadRequestException('本款内销货款尚未收齐，请核实人民币到账及银行流水。');
  if(!old || old.mixed!==local.mixed || old.amount_cny!==local.amount_cny || old.complete!==local.complete ||
     old.invoice_count!==local.invoice_count || old.issue)
    throw new BadRequestException('内销资料有变动，请刷新结算单后重新核对。');
  if(!local.mixed && (+s.receipt_usd || +s.tax_refund))
    throw new BadRequestException('内销货款按实收人民币结算，请清除重复的收汇及退税。');
  if(local.mixed && +s.tax_refund>0) {
    const rows=await m.query('SELECT request_key,bank_ref,amount FROM settlement_refund_entry WHERE settlement_id=?',[s.id]);
    for(const r of rows)await verifyContract(m,s,local,r.request_key,r.bank_ref);
    if(Math.abs(rows.reduce((n,r)=>n+Number(r.amount),0)-Number(s.tax_refund))>0.00005)
      throw new BadRequestException('请核实自营出口合同对应的退税凭证，内销部分不得另计。');
  }
  return local;
}
