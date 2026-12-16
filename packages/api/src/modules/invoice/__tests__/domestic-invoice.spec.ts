import { aggregateDomestic, indexDomesticOrders } from '../domestic-invoice';

const profile = { name: '测试出口公司', tax_no: 'A123' };
const row = {
  sellerName: profile.name,
  sellerTaxNo: 'A123',
  invoiceNo: '001',
  buyerName: '购方',
  buyerTaxNo: 'XXX',
  invoiceStatus: '正常',
  issueDate: '2026-12-01',
  isPositive: true,
  remark: 'BDS-A',
  totalAmount: 0.1,
  row: 2,
} as any;
describe('内销开票', () => {
  it('同票分行按分汇总、保留前导零、单独标记作废票', () => {
    const result = aggregateDomestic(
      [row, { ...row, totalAmount: 0.2 }, { ...row, invoiceNo: '002', invoiceStatus: '作废' }],
      profile,
    );
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ invoice_no: '001', cents: 30, remark: 'BDS-A', issue: '' });
    expect(result[1].issue).toContain('作废');
  });
  it('拒绝销方主体错误和同票购方冲突', () => {
    expect(() => aggregateDomestic([row], { ...profile, tax_no: 'B123' })).toThrow('销方');
    expect(() => aggregateDomestic([row, { ...row, buyerName: '另一购方' }], profile)).toThrow('不一致');
  });
  it('只接受完整编号唯一匹配，多个候选交由手工选择', () => {
    const example = {
      order_id: 1,
      order_no: 'O-1',
      invoice_no: 'EX01',
      style_no: 'F.001',
      po_no: '00345',
      bds_order_no: 'B-1',
    };
    const match = indexDomesticOrders([
      example,
      { ...example, order_id: 2, order_no: 'O-2', po_no: '00346', bds_order_no: 'B-2' },
    ]);
    expect(match('出货 00345 / B-1')).toEqual([1]);
    expect(match('合同 EX01')).toEqual([]);
    expect(match('00345 / 00346')).toEqual([]);
    expect(match('100345')).toEqual([]);
    expect(match('00345 / 6800183718')).toEqual([]);
    expect(match('F.001')).toEqual([]);
  });
});
