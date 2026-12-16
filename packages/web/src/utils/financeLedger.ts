import {currentCompany} from './companyScope';

// 旧接口没有 po_order_qty；新接口返回 null 表示没有分配依据，不能用整单数替代。
export function invoiceOrderQty(line?: {po_order_qty?: string | number | null; order_qty?: string | number | null} | null) {
  return line?.po_order_qty === undefined ? line?.order_qty : line.po_order_qty;
}

type Kind='invoice'|'settlement';
const n=(v:any)=>v===null||v===undefined||v===''||!Number.isFinite(+v)?null:Number(v);
const day=(v:any)=>v?String(v).slice(0,10):'';
export async function readLedger(fetch:(params:any)=>Promise<any>,filters:any) {
  const company=currentCompany.value?.id;
  const result:any[]=[];
  const seen=new Set<string>();
  let total=-1;
  for(let page=1;page===1||result.length<total;page++){
    const res=await fetch({...filters,page,size:100});
    const records=res?.data?.items??res?.data;
    const count=Number(res?.total??res?.data?.total);
    if(currentCompany.value?.id!==company||!Array.isArray(records)||!Number.isSafeInteger(count)||
       (total!==-1&&total!==count)||(!records.length&&count))throw new Error('公司或清单已变化，请重新导出。');
    total=count;
    for(const row of records){
      if(!row.id||seen.has(String(row.id)))throw new Error('清单已变化，请刷新后重新导出。');
      seen.add(String(row.id));result.push(row);
    }
  }
  if(!result.length)throw new Error('当前筛选条件下没有可导出的单据。');
  if(total!==result.length)throw new Error('清单已变化，请重新导出。');
  return result;
}

// 每种币种分别汇总。只给可累加的列设置小计，筛选后 Excel 自动更新。
export async function ledgerBook(kind:Kind, source:any[]){
  const ExcelJS=await import('exceljs');
  const book=new ExcelJS.Workbook();
  let index=0;
  for(const currency of new Set(source.map(x=>String(x.currency||'USD')))){
    const items=source.filter(x=>String(x.currency||'USD')===currency);
    const currencyLabel=/^[A-Z]{3,6}$/.test(currency)?currency:'币种'+(++index);
    function tab(name:string,head:string[],data:any[][],sum:number[],integers:number[]=[]) {
      if(!data.length)return;
      const sheet=book.addWorksheet(name+' '+currencyLabel,{views:[{state:'frozen',xSplit:1,ySplit:1}]});
      sheet.columns=head.map((h,k)=>({header:h,width:k===0?24:h.includes('客户')?32:h.includes('号')?21:18}));
      sheet.addRows(data);
      sheet.autoFilter={from:{row:1,column:1},to:{row:1+data.length,column:head.length}};
      const footer=sheet.addRow(['合计 · '+currencyLabel]);
      for(const k of sum){
        const col=sheet.getColumn(k);
        col.numFmt=integers.includes(k)?'#,##0':'#,##0.00##';
        const values=data.map(r=>r[k-1]).filter(x=>typeof x==='number');
        if(values.length)footer.getCell(k).value={formula:'SUBTOTAL(109,'+col.letter+'2:'+col.letter+(data.length+1)+')',result:+values.reduce((a,b)=>a+b,0).toFixed(4)};
      }
      for(const row of [sheet.getRow(1),footer]){
        row.height=25;
        for(let c=1;c<=head.length;c++){
          const cell=row.getCell(c);
          cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:row===footer?'FFE5F2EE':'FF1E3A5F'}};
          cell.font={bold:true,color:{argb:row===footer?'FF17554C':'FFFFFFFF'}};
          cell.alignment={vertical:'middle',horizontal:c===1?'left':'right'};
        }
      }
    }
    if(kind==='invoice'){
      tab('发票汇总',['出口合同号','开票日期','船期','抬头客户','币种','发票总额','银行实收','已核实扣费','内销抵减','客户待收余额','收款状态'],
        items.map(r=>[r.invoice_no,day(r.invoice_date),day(r.etd),r.customer_name||r.customer_label,currency,n(r.total_amount),n(r.receipt_total),n(r.confirmed_fee),n(r.domestic_offset),n(r.receipt_balance),r.collection_status]),[6,7,8,9,10]);
      tab('款项明细',['出口合同号','款号','PO号','BDS订单号','船期','抬头客户','币种','运费','开票数量','客人单价','货值','下单数量（按 PO）','开票时款号','开票时PO号','开票时BDS订单号'],
        items.flatMap(r=>(r.items||[]).map((x:any)=>[r.invoice_no,x.style_no,x.po_no,x.bds_order_no,day(r.etd),r.customer_name||r.customer_label,currency,n(x.freight),n(x.quantity),n(x.unit_price),n(x.amount),
          n(invoiceOrderQty(x)),...(x.issued_refs ? [x.issued_refs.style_no,x.issued_refs.po_no,x.issued_refs.bds_order_no] : [x.style_no,x.po_no,x.bds_order_no])])),[8,9,11],[9,12]);
      tab('逐笔结汇',['出口合同号','款项','币种','结汇金额','结汇汇率','结汇时间','折合人民币','可用人民币'],
        items.flatMap(r=>(r.conversions||[]).map((x:any)=>[r.invoice_no,x.receipt_type==='DEPOSIT'?'预付款':x.receipt_type==='BALANCE'?'尾款':'普通收款',currency,n(x.conversion_amount),n(x.conversion_rate),day(x.conversion_date),n(x.conversion_cny),n(x.available_cny)])),[4,7,8]);
    }else{
      tab('结算清单',['结算单编号','款号','品名','模式','状态','币种','订单件数','出货件数','结算金额（元）','出口收汇（原币）','含税货款（元）','不含税货款（元）','实到退税（元）','毛利（元）','测算净利（元）','最终净利（元）','收款状态','结汇状态','其中内销实收（元）'],
        items.map(r=>[r.settlement_no,r.style_no,r.style_name,r.settlement_scope==='CROSS_COMPANY'?'跨公司合并':'单主体',r.status==='CONFIRMED'?'已确认':'结算草稿',currency,n(r.order_qty),n(r.shipped_qty),n(r.settle_amount??r.revenue),n(r.receipt_usd),
        n(r.goods_amount_tax??r.total_cost),n(r.goods_amount_extax),['PARTIAL','RECEIVED'].includes(r.refund_status)?n(r.tax_refund):null,
        +r.profit_ready?n(r.gross_profit):null,n(r.estimated_profit),n(r.final_profit),r.collection_status,r.conversion_status,n(r.cross_options?.domestic?.amount_cny)]),[7,8,9,10,11,12,13,14,15,16,19],[7,8]);
    }
  }
  return book;
}
export async function downloadLedger(kind:Kind,fetch:(params:any)=>Promise<any>,filters:any){
  const book=await ledgerBook(kind,await readLedger(fetch,filters));
  const buffer=await book.xlsx.writeBuffer();
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([buffer],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
  a.download=(kind==='invoice'?'出口发票':'结算清单')+'.xlsx';
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),5000);
}
