import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/utils/docExcel', async (importOriginal) => {
  const actual: any = await importOriginal();
  return { ...actual, exportDocExcel: vi.fn() };
});

import { exportDocExcel } from '@/utils/docExcel';
import { exportSettlementExcel } from '../settlementExcel';

const crossDetail = () => ({
  settlement_no: 'JS-CROSS-001', status: 'CONFIRMED', order_id: 100,
  settlement_scope: 'CROSS_COMPANY',
  export_company_name: '南京达泰服装有限公司', export_company_short_name: '达泰',
  cost_company_name: '江苏滔远体育户外用品有限公司', cost_company_short_name: '滔远',
  collection_status: '已收齐', conversion_status: '已结汇',
  style_no: 'I27.230.03929', style_name: '羽绒服', order_qty: 4525, shipped_qty: 4525,
  profit_ready: 1, net_profit: 12345.67, consolidated_net_profit: 12345.67,
  net_profit_ex_refund: 10000, goods_amount_tax: 379884.35, goods_amount_extax: 336180.84,
  receipt_usd: 59940.09, invoice_amount_usd: 61856.75, settle_amount: 425574.64,
  tax_refund: 47372.34, refund_status: 'RECEIVED',
  costs: [
    {
      cost_name: '对账 DZ-MAT-001', amount: 221299.35, included: 1, pay_status: 'PAID',
      has_invoice: 1, tax_rate: 13, source: 'AUTO', reconcile_no: 'DZ-MAT-001',
      supplier_name: '杭州面料有限公司', source_company_short_name: '滔远',
    },
  ],
  receipts: [],
  cross_company: {
    internal_transactions: [
      { kind: 'CONTRACT', doc_no: 'HT-INT-001', title: 'PROCESS 合同 HT-INT-001', amount: 50000, source_company_short_name: '达泰', reason: '内部往来（滔远）· 不计成本' },
    ],
    tax_invoices: [
      {
        invoice_no: '26322000010268210191', contract_no: 'S26DTX0108', source_company_short_name: '滔远',
        seller_name: '江苏滔远体育户外用品有限公司', buyer_name: '南京达泰服装有限公司',
        total_amount: 411775, refundable_amount: 47372.35, invoice_status: '正常',
        internal_transaction: true,
      },
    ],
  },
});

describe('exportSettlementExcel 跨公司合并导出/打印模板', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('内销实收在结算总额中单列，明细按分配给本款的金额汇总',()=>{
    exportSettlementExcel({...crossDetail(),settle_amount:2100,receipt_usd:100,
      cross_options:{domestic:{mixed:true,amount_cny:1400}},
      domestic_receipts:[{invoice_no:'001',amount_cny:600,offset_usd:80},{invoice_no:'002',amount_cny:800,offset_usd:120}]});
    const blocks:any[]=(exportDocExcel as any).mock.calls[0][0].blocks;
    const amounts=blocks.find(b=>b.title==='财务收汇 · 毛利对比').pairs;
    expect(amounts).toEqual(expect.arrayContaining([['结算金额¥','2100.00'],['其中内销实收（元）','1400.00'],['实际收汇$','100.00']]));
    const part=blocks.find(b=>b.title.includes('内销实收明细'));
    expect(part.foot).toEqual(['合计','','1400.00','','200.00']);
  });

  it('导出基本信息透出结算模式与双主体、成本表带主体列、含内部往来抵消与退税专票核验、合并含退税净利', () => {
    exportSettlementExcel(crossDetail());
    expect(exportDocExcel).toHaveBeenCalledTimes(1);
    const payload: any = (exportDocExcel as any).mock.calls[0][0];
    const blocks: any[] = payload.blocks;
    const basic = blocks.find(block => block.title === '基本信息');
    expect(basic.pairs).toEqual(expect.arrayContaining([
      ['结算模式', '跨公司合并'],
      ['出口主体', '达泰'],
      ['成本主体', '滔远'],
    ]));
    expect(String(basic.pairs.find((pair: any[]) => pair[0] === '双主体来源标签')?.[1])).toContain('达泰');
    expect(String(basic.pairs.find((pair: any[]) => pair[0] === '双主体来源标签')?.[1])).toContain('滔远');

    const profit = blocks.find(block => block.title === '财务收汇 · 毛利对比');
    expect(profit.pairs.some((pair: any[]) => pair[0] === '合并含退税净利')).toBe(true);

    const costBlock = blocks.find(block => String(block.title).includes('成本明细行'));
    expect(costBlock.head).toContain('主体');
    expect(costBlock.rows[0][1]).toBe('滔远');

    const internalBlock = blocks.find(block => String(block.title).includes('内部往来抵消'));
    expect(internalBlock).toBeTruthy();
    expect(internalBlock.rows[0][0]).toBe('合同');
    expect(internalBlock.rows[0][5]).toContain('不计成本');

    const taxBlock = blocks.find(block => String(block.title).includes('退税专票核验'));
    expect(taxBlock).toBeTruthy();
    expect(taxBlock.rows[0][0]).toBe('26322000010268210191');
    expect(taxBlock.rows[0][7]).toContain('内部往来·不计成本');
  });

  it('单主体结算导出保持原口径，不输出内部往来/退税专票块', () => {
    exportSettlementExcel({ ...crossDetail(), settlement_scope: 'SINGLE', cross_company: undefined });
    const blocks: any[] = (exportDocExcel as any).mock.calls[0][0].blocks;
    expect(blocks.find(block => block.title === '基本信息').pairs).toEqual(expect.arrayContaining([['结算模式', '单主体']]));
    expect(blocks.some(block => String(block.title).includes('内部往来抵消'))).toBe(false);
    expect(blocks.some(block => String(block.title).includes('退税专票核验'))).toBe(false);
  });
});
