import {describe,it,expect,vi} from 'vitest';
import {Workbook} from 'exceljs';
import {ledgerBook,readLedger} from '../financeLedger';
vi.mock('../companyScope',()=>({currentCompany:{value:{id:1}}}));
describe('财务清单工作簿',()=>{
  it('保留筛选并跨页，重复页不能重复合计',async()=>{
    const read=vi.fn(({page})=>Promise.resolve({data:[{id:page}],total:2}));
    expect(await readLedger(read,{keyword:'B34'})).toEqual([{id:1},{id:2}]);
    expect(read).toHaveBeenLastCalledWith({keyword:'B34',page:2,size:100});
    await expect(readLedger(async()=>({data:[{id:9}],total:2}),{})).rejects.toThrow('刷新');
  });
  it('真实写入再读取，同一票两款只算一次收汇，订单号保留前导零，筛选后可合计',async()=>{
    const b=await ledgerBook('invoice',[{invoice_no:'S26DTX0107',currency:'USD',total_amount:'26580.40',receipt_total:'25756.79',confirmed_fee:'823.61',
    items:[{po_no:'001',issued_refs:{po_no:'000'},order_qty:4500,po_order_qty:3400,quantity:3300,amount:19800},{po_no:'002',quantity:1012,amount:6780.4}]},
    {invoice_no:'B',currency:'EUR',total_amount:87.9}]);
    const actual=new Workbook();await actual.xlsx.load(await b.xlsx.writeBuffer());
    const items=actual.getWorksheet('款项明细 USD')!;
    expect(items.getCell('C2').value).toBe('001');
    expect(items.getCell('L2').value).toBe(3400);
    expect(items.getCell('N2').value).toBe('000');
    expect(items.getCell('I4').result).toBe(4312);
    expect(items.getCell('K4').value).toEqual({formula:'SUBTOTAL(109,K2:K3)',result:26580.4});
    expect(actual.getWorksheet('发票汇总 USD')!.getCell('G3').result).toBe(25756.79);
    expect(actual.getWorksheet('发票汇总 EUR')!.getCell('F3').result).toBe(87.9);
  });
  it('按结算单加总结算金额，单列内销实收，不再累加到总额或出口收汇',async()=>{
    const book=await ledgerBook('settlement',[
      {currency:'USD',settle_amount:2100,receipt_usd:100,cross_options:{domestic:{amount_cny:1400}}},
      {currency:'USD',settle_amount:300,receipt_usd:0,cross_options:{domestic:{amount_cny:300}}},
    ]);
    const s=book.worksheets[0];
    expect(s.getCell('I4').result).toBe(2400);
    expect(s.getCell('J4').result).toBe(100);
    expect(s.getCell('S4').result).toBe(1700);
  });
  it('结算草稿的预估数不进入实退合计，未出毛利为空',async()=>{
    const book=await ledgerBook('settlement',[{settlement_no:'JS1',currency:'USD',tax_refund:777,refund_status:'ESTIMATED'},
      {settlement_no:'JS2',currency:'USD',tax_refund:20424.95,refund_status:'RECEIVED'}]);
    const s=book.worksheets[0];expect(s.getCell('M4').result).toBe(20424.95);expect(s.getCell('N2').value).toBeNull();
  });
});
