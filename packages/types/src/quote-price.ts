/** 利润率以售价为分母。材料金额已按行保留四位小数，先合计再一次舍入到分。 */
export function quotePrice(material:number, fees:number, profit:number, rate:number) {
  if (![material,fees,profit,rate].every(Number.isFinite) || profit<0 || profit>=100 || Math.round(profit*100)>=10000) return null;
  if(!Number.isFinite((material+fees)*1e8) || !Number.isFinite(rate*1e4))return null;
  const divisor=BigInt(10000-Math.round(profit*100));
  const base=BigInt(Math.round((material+fees)*1e8));
  const rmb=Number((base+divisor*BigInt(50))/(divisor*BigInt(100)))/100;
  if(!Number.isFinite(rmb) || rmb>=1e11)return null;
  const fx=rate>0?Math.round(rate*1e4):0;
  const usd=fx>0?Number((BigInt(Math.round(rmb*100))*BigInt(10000)+BigInt(Math.floor(fx/2)))/BigInt(fx))/100:null;
  return {rmb_total:rmb,usd_total:usd};
}
