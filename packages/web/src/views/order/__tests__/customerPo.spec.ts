import {it,expect} from 'vitest';
import {bdsNumber,mergePo,type CustomerPo} from '../customerPo';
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
