import { conversionStatus, refundFigures } from '../settlement-progress';
import { Settlement } from '../settlement.entity';

const amounts = (fields: Partial<Settlement>) => refundFigures({
  profit_ready: 1, net_profit_ex_refund: 50, tax_refund: 90, ...fields,
} as Settlement);

describe('银行结汇、退税实到和财务核定', () => {
  it('客户付款和实际结汇分别核对', () => {
    expect(conversionStatus(1000,0)).toBe('待登记结汇');
    expect(conversionStatus(1000,500)).toBe('部分结汇');
    expect(conversionStatus(1000,1000)).toBe('已结汇');
  });
  it('预估和实到分别列示，历史已到账不推算原预估', () => {
    expect(amounts({refund_status:'ESTIMATED'})).toMatchObject({estimated_refund:90,actual_refund:0,estimated_profit:140,final_profit:null});
    expect(amounts({refund_status:'PARTIAL',refund_estimate:150})).toMatchObject({estimated_refund:150,actual_refund:90,estimated_profit:200});
    expect(amounts({refund_status:'RECEIVED',refund_estimate:null})).toMatchObject({estimated_refund:null,actual_refund:90,estimated_profit:null});
  });
  it('待重算的旧核定值不再作为最终利润显示', () => {
    expect(amounts({refund_status:'RECEIVED',final_profit:125,profit_reviewed_at:new Date(),needs_recalc:1}).final_profit).toBeNull();
    expect(amounts({refund_status:'RECEIVED',final_profit:125,profit_reviewed_at:new Date(),needs_recalc:0}).final_profit).toBe(125);
  });
});
