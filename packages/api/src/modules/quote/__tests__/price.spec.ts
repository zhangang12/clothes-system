import {quotePrice} from '@i9/types';
import {QuoteService} from '../quote.service';

describe('反馈 228 报价按售价计算利润率',()=>{
  const calc=(rate:number)=>QuoteService.prototype['calcTotals']([{loss_amount:60} as any],[{rmb_price:10,quote_usage:2} as any],6.5,rate);
  it('含损材料 60 元、费用 20 元、利润率 20% 报价 100 元',()=>{
    expect(calc(20)).toEqual({rmb_total:100,usd_total:15.38});
    expect(calc(0)).toMatchObject({rmb_total:80});
    expect(quotePrice(1.005,0,0,0)).toEqual({rmb_total:1.01,usd_total:null});
    expect(quotePrice(80,0,12.5,6.5)).toEqual({rmb_total:91.43,usd_total:14.07});
    expect(()=>calc(100)).toThrow('利润率');
    expect(()=>calc(-1)).toThrow('利润率');
  });
});
