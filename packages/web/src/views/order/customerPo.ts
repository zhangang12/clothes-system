import { toMatrix, type PoImportLine } from '@/utils/poImport';
export const paymentRoutes: Record<string,string> = {
  DIRECT:'达泰自营 · 美元', FEIWU:'南京非梧 · 人民币', HAIQI:'海企远东 · 人民币',
  JINJIANG:'晋江必迪斯 · 人民币', DOMESTIC:'其他内销 · 人民币',
};
export type SourceLine = PoImportLine & {date:string; currency?:string};
export type CustomerPo = {customer:string;currency:string;route:string;lines:SourceLine[];bds:string;url:string};
export function bdsNumber(name:string) {
  return name.toUpperCase().match(/\bAPP-(?:SS|FW)\d{2}-\d{3}(?:-\d+)?\b/)?.[0] || '';
}
const norm=(v:unknown)=>String(v??'').trim().toUpperCase();
const key=(r:any)=>JSON.stringify([r.style_no,r.color,r.article,r.size].map(norm));
export type PoPrice = { unit_price: number | null; currency: string };

export function poPrice(raw: unknown, currency: unknown): PoPrice {
  return {unit_price: String(raw??'').trim() ? Number(raw) : null, currency: norm(currency)};
}

// 允许旧订单暂缺单价。相同 PO 按目的地分列时价格应一致，不能取第一列代替。
export function checkPoPrices(pos: Array<PoPrice & {po_no:string}>) {
  const seen=new Map<string,PoPrice>();
  for (const [i,p] of pos.entries()) {
    const id=norm(p.po_no);
    const label=id ? 'PO '+id : '第 '+(i+1)+' 列';
    if (!/^[A-Z]{3}$/.test(p.currency)) return label+' 请填写三位币种代码，如 USD、CNY。';
    const price=p.unit_price;
    if (price!==null && (!Number.isFinite(price) || price<0 || price>=1e11 || +price.toFixed(4)!==price))
      return label+' 单价须为非负数，最多保留四位小数。';
    if (!id) continue;
    const previous=seen.get(id);
    if (previous && (previous.currency!==p.currency || previous.unit_price!==price))
      return label+' 有多个单价或币种，请核对同一 PO 的明细。';
    seen.set(id,p);
  }
  return '';
}

export function importedPoPrices(lines: SourceLine[], currency: string) {
  const values=lines.map(l=>({po_no:l.poNo, ...poPrice(l.price,l.currency || currency)}));
  if (!values.length || values.some(v=>!norm(v.po_no) || v.unit_price===null))
    throw new Error('未识别到 PO 号或单价，请核对原件。');
  const error=checkPoPrices(values);
  if (error) throw new Error(error);
  return new Map(values.map(v=>[norm(v.po_no), v]));
}

// 以万分之一为单位相加，保留每种币种自己的小计。未定价的数量不能按零价处理。
export function poAmounts(prices: PoPrice[], rows: {qtys:unknown[]}[]) {
  const sums=new Map<string,bigint|null>();
  for (const [i,{unit_price:price,currency}] of prices.entries()) {
    const quantity=rows.reduce((n,row)=>n+Number(row.qtys?.[i] || 0),0);
    if (!quantity || !currency) continue;
    const prev=sums.get(currency);
    const valid=price!==null && Number.isFinite(price) && price>=0 && price<1e11
      && +price.toFixed(4)===price && Number.isSafeInteger(quantity) && quantity>0;
    sums.set(currency,prev===null || !valid ? null : (prev??0n)+BigInt(Math.round(price*10000))*BigInt(quantity));
  }
  return Array.from(sums,([currency, n])=>{
    const amount=n===null ? '待核对' : (n/10000n).toLocaleString('en-US')+'.'+String(n%10000n).padStart(4,'0').replace(/^(\d{2}\d*?)0+$/,'$1');
    return {currency,amount};
  });
}

export function mergePo(current:any, po:CustomerPo) {
  const prices=importedPoPrices(po.lines, po.currency);
  const fresh=toMatrix(po.lines.map(l=>({...l,poNo:prices.get(norm(l.poNo))!.po_no.trim()})),{defaultPo:''});
  const old=current.pos as any[];
  const kept=old.map((p,j)=>({p,j})).filter(({p})=>!prices.has(norm(p.po_no)));
  if(kept.some(({p,j})=>!norm(p.po_no)&&current.rows.some((r:any)=>Number(r.qtys[j])>0)))
    throw new Error('原尺码表已有数量，请先填好原 PO 号，再追加新 PO。');
  const keep=kept.filter(({p})=>norm(p.po_no));
  const changed:string[]=[];
  const pos=[...keep.map(x=>x.p),...fresh.pos.map(p=>{
    const id=norm(p.po_no);
    const originals=old.filter(x=>norm(x.po_no)===id);
    if(originals.length>1) throw new Error('PO '+p.po_no+' 已分成多列，请按原分配手动核对，避免合并不同目的地。');
    const prev=originals[0];
    const {unit_price,currency}=prices.get(id)!;
    if(prev && prev.unit_price!=null && (Number(prev.unit_price)!==unit_price || norm(prev.currency)!==currency))
      changed.push(p.po_no+'（'+prev.currency+' '+prev.unit_price+' → '+currency+' '+unit_price+'）');
    return {...prev,...p,unit_price,currency,destination:p.destination||prev?.destination||'',consignee:prev?.consignee||'',
      bds_order_no:po.bds||prev?.bds_order_no||'',payment_route:po.route};
  })];
  const rows=keep.length?current.rows.map((r:any)=>({...r,qtys:[...keep.map(({j})=>r.qtys[j]??0),...fresh.pos.map(()=>0)]})).filter((r:any)=>r.qtys.some(Number)):[];
  for(const src of fresh.rows) {
    const row=rows.find((r:any)=>key(r)===key(src));
    if(row)row.qtys.splice(keep.length,src.qtys.length,...src.qtys);
    else rows.push({...src,qtys:[...keep.map(()=>0),...src.qtys]});
  }
  // 同号更新仍在原列，数量随列一起排序，避免错配原单、首列价格或原号。
  const index=pos.map((p,i)=>{
    const j=old.findIndex(v=>norm(v.po_no)===norm(p.po_no));
    return {i,order:j<0?old.length+i:j};
  }).sort((a,b)=>a.order-b.order);
  for(const row of rows) row.qtys=index.map(({i})=>row.qtys[i]);
  const ordered=index.map(({i})=>pos[i]);
  const numbers=[...new Set<string>(ordered.map(p=>p.po_no))].join(',');
  const bds=[...new Set<string>(ordered.map(p=>p.bds_order_no).filter(Boolean))].join(',');
  if(numbers.length>255||bds.length>100)throw new Error('PO 或 BDS 编号合计超出订单栏位长度，请先核对。');
  return {matrix:{pos:ordered,rows},numbers,bds,kept:keep.length,changed};
}
