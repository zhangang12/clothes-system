import {it,expect} from 'vitest';
import {bdsNumber,mergePo,poAmounts,checkPoPrices,type CustomerPo} from '../customerPo';
const sample=(poNo:string,qty:number,route='FEIWU'):CustomerPo=>({customer:'BDS',currency:'USD',route,bds:'APP-SS27-058-1',url:'',
 lines:[{poNo,qty,style:'S',styleName:'',size:'L',color:'红',date:'2027-01-01',article:'',price:10,destination:'南京',srcRow:1}]});
it('同款不同 PO 保留收款路径，重复上传只替换该 PO',()=>{
 const first=mergePo({pos:[],rows:[]},sample('A',20));
 const next=mergePo(first.matrix,sample('B',30,'DIRECT'));
 const last=mergePo(next.matrix,sample('B',24,'DIRECT'));
 expect(last.matrix.rows[0].qtys).toEqual([20,24]);
 expect(last.matrix.pos.map(p=>p.payment_route)).toEqual(['FEIWU','DIRECT']);
 expect(last.numbers).toBe('A,B');
 expect(bdsNumber('BDS和非梧美金结算 APP-SS27-058-1 REPLAY.xlsx')).toBe('APP-SS27-058-1');
 expect(()=>mergePo({pos:[{po_no:''}],rows:[{qtys:[15]}]},sample('A',20))).toThrow('原 PO');
});

it('同款多 PO 分币种记录单价，不同 PO 可使用不同单价、同一文件可含多个币种',()=>{
 const po=sample('A',5);
 po.lines.push({...po.lines[0],poNo:'B',price:12.3456,qty:2},{...po.lines[0],poNo:'C',currency:'CNY',price:89.23,qty:3});
 const mix=mergePo({pos:[],rows:[]},po);
 expect(mix.matrix.pos.map(p=>[p.po_no,p.unit_price,p.currency])).toEqual([['A',10,'USD'],['B',12.3456,'USD'],['C',89.23,'CNY']]);
 expect(poAmounts(mix.matrix.pos,mix.matrix.rows)).toEqual([{currency:'USD',amount:'74.6912'},{currency:'CNY',amount:'267.69'}]);
 const extra=sample('B',4,'JINJIANG');
 extra.lines[0].price=50;
 extra.currency='CNY';
 mix.matrix.pos[1].original_po_no='B-OLD';
 const update=mergePo(mix.matrix,extra);
 expect(update.changed).toEqual(['B（USD 12.3456 → CNY 50）']);
 expect(update.matrix.pos[1].original_po_no).toBe('B-OLD');
 expect(update.matrix.rows[0].qtys).toEqual([5,4,3]);
 expect(poAmounts(update.matrix.pos,update.matrix.rows)).toEqual([{currency:'USD',amount:'50.00'},{currency:'CNY',amount:'467.69'}]);
 expect(mix.matrix.pos[1].currency).toBe('USD');
 expect(mix.matrix.rows[0].qtys).toEqual([5,2,3]);
});
it('同一 PO 出现多个单价或币种、单价精度不合法时拦截，未定价金额不按零计',()=>{
 const po=sample('A',10);
 po.lines.push({...po.lines[0],price:11,size:'M'});
 expect(()=>mergePo({pos:[],rows:[]},po)).toThrow('PO A 有多个单价或币种');
 po.lines[1].price=10; po.lines[1].currency='CNY';
 expect(()=>mergePo({pos:[],rows:[]},po)).toThrow('PO A 有多个单价或币种');
 expect(checkPoPrices([{po_no:'C',unit_price:12.34567,currency:'USD'}])).toContain('四位小数');
 expect(poAmounts([{unit_price:12,currency:'CNY'},{unit_price:null,currency:'CNY'}],[{qtys:[10,15]}])).toEqual([{currency:'CNY',amount:'待核对'}]);
});
