import { domesticShares } from '../../invoice/domestic-allocations';
import { applyDerived } from '../settlement-amounts';
import { orderProgress } from '../settlement-progress';
import type { Settlement } from '../settlement.entity';

describe('人民币实收与出口收汇分列',()=>{
  it('历史单款实收自动归到唯一订单，多款缺少明细不重复分配',()=>{
    expect(domesticShares({amount:17.63},[42])).toEqual([{order_id:42,amount:17.63,offset_usd:0}]);
    expect(()=>domesticShares({amount:17.63},[42,45])).toThrow('全部关联订单');
    const data={amount:0.3,offset_usd:0.16,order_allocations:[
      {order_id:42,amount:0.1,offset_usd:0.1},{order_id:45,amount:0.2,offset_usd:0.06}]};
    expect(domesticShares(data,[42,45])).toEqual(data.order_allocations);
    expect(()=>domesticShares({...data,amount:0.31},[42,45])).toThrow('合计');
    expect(()=>domesticShares({...data,offset_usd:0.17},[42,45])).toThrow('合计');
    expect(()=>domesticShares({...data,order_allocations:[{order_id:42,amount:0.3},{order_id:45,amount:0,offset_usd:0.16}]},[42,45])).toThrow('未收人民币');
  });

  it('内销与自营并存，按两类实收重算两次也不会累加',()=>{
    const s={cross_options:{domestic:{amount_cny:200,mixed:true,complete:true}},receipt_usd:100,exchange_rate:7} as Settlement;
    for(let i=0;i<2;i++) {
      applyDerived(s,113,100,[],7);
      expect(s).toMatchObject({receipt_usd:100,settle_amount:900,profit_ready:1,net_profit:737});
    }
    s.cross_options.domestic.complete=false;
    applyDerived(s,113,100,[],7);
    expect(s).toMatchObject({settle_amount:900,profit_ready:0,net_profit:0});
  });
  it('内销未收齐，出口票已结清仍标部分收款',async()=>{
    const db={query:jest.fn().mockResolvedValueOnce([{order_id:1,total_amount:100,received:100,converted:100,fees:0}])
      .mockResolvedValueOnce([{order_id:1,amount:600,received:400},{order_id:2,amount:800,received:800}])};
    const progress=await orderProgress(db,[1,2]);
    expect(progress.get(1)).toEqual({collection_status:'部分收款',conversion_status:'已结汇'});
    expect(progress.get(2)).toEqual({collection_status:'已结清',conversion_status:'无需结汇'});
  });
});
