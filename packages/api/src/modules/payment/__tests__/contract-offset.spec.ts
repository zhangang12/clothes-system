import { planByContract } from '../contract-offset';
import { Prepayment } from '../prepayment.entity';

const pre = (id: number, contract_id: number | null, amount: number, used = 0) =>
  ({ id, contract_id, amount, balance: amount - used, used_amount: used }) as Prepayment;
const limits = [
  { contract_id: 11, amount: 600 },
  { contract_id: 22, amount: 400 },
];
const links = [
  { prepayment_id: 9, contract_id: 11, allocated_amount: 700 },
  { prepayment_id: 9, contract_id: 22, allocated_amount: 300 },
];
describe('按合同自动冲抵', () => {
  it('合并付款不能跨合同占用，也不取无合同和同厂其他合同的预付', () => {
    expect(planByContract(limits, [pre(1, null, 2000), pre(2, 33, 500), pre(3, 11, 1000)], [], [], 1000)).toEqual([
      { prepayment_id: 3, contract_id: 11, amount: 600 },
    ]);
  });
  it('同一合同多笔按顺序使用，合计不超过本次申请', () => {
    expect(planByContract(limits, [pre(1, 11, 189.4), pre(2, 11, 1000)], [], [], 200)).toEqual([
      { prepayment_id: 1, contract_id: 11, amount: 189.4 },
      { prepayment_id: 2, contract_id: 11, amount: 10.6 },
    ]);
  });
  it('合并预付款按合同分摊扣除以前已用金额', () => {
    const used = [{ prepayment_id: 9, contract_id: 11, amount: 450 }];
    expect(planByContract(limits, [pre(9, 11, 1000, 450)], links, used, 1000)).toEqual([
      { prepayment_id: 9, contract_id: 11, amount: 250 },
      { prepayment_id: 9, contract_id: 22, amount: 300 },
    ]);
  });
  it('合并预付款原分摊或原冲抵归属不明时留给人工选择', () => {
    expect(
      planByContract(
        limits,
        [pre(9, 11, 1000)],
        links.map((l) => ({ ...l, allocated_amount: null })),
        [],
        1000,
      ),
    ).toEqual([]);
    expect(planByContract(limits, [pre(9, 11, 1000, 100)], links, [], 1000)).toEqual([]);
  });
});
