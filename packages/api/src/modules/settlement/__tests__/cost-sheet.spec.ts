import { calculateCostSheet, type CostSheetSource } from '@i9/types';
const material: CostSheetSource = {
  key: '88',
  name: '面料',
  category: '材料',
  usage: 1.5,
  ordered: 99,
  shipped: 30,
  price: 10,
  confirmed: 310,
  supplier: '工厂',
  documents: [],
};
describe('业务结算成本表', () => {
  it('材料用量按单耗和订单数计算；带入已确认的对账金额', () => {
    const result = calculateCostSheet([material], 100, 20);
    expect(result.rows[0]).toMatchObject({ ordered: 150, amount: 310 });
    expect(result.unit).toBe(15.5);
  });
  it('改实发或单价后重新计算，手填金额优先；零值有效', () => {
    const calc = (changes: object) =>
      calculateCostSheet([material], 100, 20, { rows: [{ key: '88', ...changes }] });
    expect(calc({ usage: 2, price: 12 }).rows[0]).toMatchObject({ ordered: 200, amount: 360 });
    expect(calc({ price: 12, amount: 0 }).total).toBe(0);
    expect(calc({ price: null }).missing).toBe(1);
    expect(calc({ amount: -5 }).total).toBe(-5);
  });
  it('缺金额或零出货不计算单件成本', () => {
    expect(calculateCostSheet([material], 100, 20, { shipped_qty: 0 }).unit).toBeNull();
    expect(calculateCostSheet([{ ...material, price: null, confirmed: null }], 100, 20)).toMatchObject({
      unit: null,
      total: null,
      missing: 1,
    });
  });
});
