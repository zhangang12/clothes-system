import { alignOrderRefs, currentInvoiceRefs } from '../order-po-refs';
import { orderLines } from '../order-po-lines';

describe('客户更正编号只影响该订单显示，不覆盖发票原件', () => {
  const order = { style_no:'S', customer_po:'001, 002', bds_order_no:'X, Y', qty_total:2400, order_no:'O-01' };
  const pos = [{po_no:'001',bds_order_no:'X'},{po_no:'002',bds_order_no:'Y'}];
  const mx = {pos,rows:[{qtys:[1500,900]}]};
  const invoice = { ...pos[0], style_no:'S', amount:12226.2,quantity:1491 };
  it('对调列再改号，保留原始款号、PO 和 BDS，连续更正直接显示最终号码',()=>{
    const next = { ...order,style_no:'S1' };
    const revised = alignOrderRefs(order,next,mx,{
      pos:[pos[1],{po_no:'003',original_po_no:'001',bds_order_no:'Z'}],rows:[{qtys:[900,1500]}],
      po_corrections:[{from:pos[1],to:pos[0]}],
    });
    expect(next).toMatchObject({customer_po:'002, 003',bds_order_no:'Y, Z',order_no:'O-01'});
    expect(revised.pos[1]).not.toHaveProperty('original_po_no');
    const last = {...next};
    const done = alignOrderRefs(next,last,revised,{pos:[pos[1],{po_no:'004',original_po_no:'003',bds_order_no:'Z'}],rows:revised.rows});
    const show = (line:any) => currentInvoiceRefs(last,done,line,orderLines(last,done));
    expect(show(invoice)).toMatchObject({style_no:'S1',po_no:'004',bds_order_no:'Z',quantity:1491,amount:12226.2,
      issued_refs:{po_no:'001',style_no:'S',bds_order_no:'X'}});
    expect(show({...pos[1],style_no:'S'})).toMatchObject({po_no:'002',style_no:'S1',bds_order_no:'Y'});
    expect(show({po_no:'900'})).toEqual({po_no:'900'});
    expect(invoice.po_no).toBe('001');
  });
  it('加 PO、修改数量、单价、交期、工厂均不更换已有号码；忽略外来历史记录',()=>{
    const next = { ...order,qty_total:2500,unit_price:7,delivery_date:'2027-01-01',factory_id:22 };
    const current = alignOrderRefs(order,next,mx,{pos:[...pos,{po_no:'003'}],rows:[{qtys:[1550,900,50]}],
      po_corrections:[{from:pos[0],to:pos[1]}]});
    expect(current).not.toHaveProperty('po_corrections');
    expect(currentInvoiceRefs(next,current,invoice,orderLines(next,current))).toEqual(invoice);
    expect(next.order_no).toBe('O-01');
    expect(alignOrderRefs(null,{...order},null,{...current,po_corrections:[{}]})).not.toHaveProperty('po_corrections');
  });
  it('单 PO 表头更正，恢复原号和重复保存后仍按实际开票号查阅',()=>{
    const a = {...order,customer_po:'A',bds_order_no:''};
    const b = {...a,customer_po:'B'};
    const fixed = alignOrderRefs(a,b,undefined,undefined);
    const undone = alignOrderRefs(b,a,fixed,undefined);
    const same = alignOrderRefs(a,{...a},undone,undefined);
    expect(currentInvoiceRefs(a,same,{po_no:'B'},orderLines(a,same))).toMatchObject({po_no:'A',issued_refs:{po_no:'B'}});
    expect(currentInvoiceRefs(a,same,{po_no:'A',style_no:'S'},orderLines(a,same))).not.toHaveProperty('issued_refs');
  });
  it('不能用过期的列改号，也不能把已更正的旧号重复用于另一个批次',()=>{
    expect(()=>alignOrderRefs(order,{...order},mx,{pos:[{po_no:'003',original_po_no:'999'},pos[1]]})).toThrow('刷新');
    const next = {...order};
    const fixed = alignOrderRefs(order,next,mx,{pos:[{po_no:'003',original_po_no:'001'},pos[1]]});
    expect(()=>alignOrderRefs(next,{...next},fixed,{pos:[...fixed.pos,pos[0]]})).toThrow('重复');
  });
});
