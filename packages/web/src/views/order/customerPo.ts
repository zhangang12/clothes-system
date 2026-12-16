import {toMatrix, type PoImportLine} from '@/utils/poImport';
export const paymentRoutes: Record<string,string> = {
  DIRECT:'达泰自营 · 美元', FEIWU:'南京非梧 · 人民币', HAIQI:'海企远东 · 人民币',
  JINJIANG:'晋江必迪斯 · 人民币', DOMESTIC:'其他内销 · 人民币',
};
export type SourceLine = PoImportLine & {date:string};
export type CustomerPo = {customer:string;currency:string;route:string;lines:SourceLine[];bds:string;url:string};
export function bdsNumber(name:string) {
  return name.toUpperCase().match(/\bAPP-(?:SS|FW)\d{2}-\d{3}(?:-\d+)?\b/)?.[0] || '';
}
const norm=(v:unknown)=>String(v??'').trim().toUpperCase();
const key=(r:any)=>JSON.stringify([r.style_no,r.color,r.article,r.size].map(norm));
export function mergePo(current:any, po:CustomerPo) {
  const fresh=toMatrix(po.lines,{defaultPo:''});
  const wanted=new Set(fresh.pos.map(p=>norm(p.po_no)));
  const old=current.pos as any[];
  const kept=old.map((p,j)=>({p,j})).filter(({p})=>!wanted.has(norm(p.po_no)));
  if(kept.some(({p,j})=>!norm(p.po_no)&&current.rows.some((r:any)=>Number(r.qtys[j])>0)))
    throw new Error('原尺码表已有数量，请先填好原 PO 号，再追加新 PO。');
  const keep=kept.filter(({p})=>norm(p.po_no));
  const pos=[...keep.map(x=>x.p),...fresh.pos.map(p=>{
    const prev=old.find(x=>norm(x.po_no)===norm(p.po_no));
    return {...p,destination:p.destination||prev?.destination||'',consignee:prev?.consignee||'',
      bds_order_no:po.bds||prev?.bds_order_no||'',payment_route:po.route};
  })];
  const rows=keep.length?current.rows.map((r:any)=>({...r,qtys:[...keep.map(({j})=>r.qtys[j]??0),...fresh.pos.map(()=>0)]})).filter((r:any)=>r.qtys.some(Number)):[];
  for(const src of fresh.rows) {
    const row=rows.find((r:any)=>key(r)===key(src));
    if(row)row.qtys.splice(keep.length,src.qtys.length,...src.qtys);
    else rows.push({...src,qtys:[...keep.map(()=>0),...src.qtys]});
  }
  const numbers=[...new Set<string>(pos.map(p=>p.po_no))].join(',');
  const bds=[...new Set<string>(pos.map(p=>p.bds_order_no).filter(Boolean))].join(',');
  if(numbers.length>255||bds.length>100)throw new Error('PO 或 BDS 编号合计超出订单栏位长度，请先核对。');
  return {matrix:{pos,rows},numbers,bds,kept:keep.length};
}
