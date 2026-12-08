import { conversionStatus, orderProgress, refundFigures } from '../settlement-progress';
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
  it('分票核定只核对选中发票，订单总览保留整单口径', async () => {
    const paid = {order_id: 2, total_amount: 100, received: 100, converted: 100, fees: 0};
    const unpaid = {...paid, total_amount: 450, received: 0, converted: 0};
    const db = {query: jest.fn().mockResolvedValueOnce([paid]).mockResolvedValueOnce([paid, unpaid])};
    const ticket = await orderProgress(db, [2], [81]);
    expect(db.query).toHaveBeenNthCalledWith(1, expect.stringContaining('AND e.id IN (?)'), [[2], [81]]);
    expect(ticket.get(2)).toMatchObject({collection_status: '已收齐', conversion_status: '已结汇'});
    expect((await orderProgress(db, [2])).get(2)?.collection_status).toBe('部分收汇');
    expect(db.query).toHaveBeenNthCalledWith(2, expect.not.stringContaining('AND e.id IN (?)'), [[2]]);
    expect((await orderProgress(db, [2], [])).size).toBe(0);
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
