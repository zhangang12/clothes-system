import { readContractPrepaymentBalances } from '../contract-prepayment-balance';

describe('#189 合同未付金额返回定金比例', () => {
  it('contracts[] 携带 deposit_ratio，原余额口径不变', async () => {
    const query = jest.fn(async (sql: string) => {
      if (String(sql).includes('FROM contract')) {
        return [{ id: 1, contract_no: 'HT-20260901-002', currency: 'CNY', total_amount: '1000.0000', deposit_ratio: '35.00' }];
      }
      return [];
    });
    const report = await readContractPrepaymentBalances({ query } as any, 66, [1]);
    expect(report.contracts[0]).toMatchObject({
      contract_id: 1, contract_no: 'HT-20260901-002', deposit_ratio: 35, remaining: 1000,
    });
    expect(String(query.mock.calls[0][0])).toContain('deposit_ratio');
  });
});
