/**
 * #76 qiao「筛选客户名称，可统计出每个款的下单件数，单价和总价」：选客户、建单日期、状态 → 每款件数/单价/金额，可导出 Excel。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import CustomerStyleStats from '../CustomerStyleStats.vue';
import { commonStubs } from '@/test-utils/el-stubs';
import { customerStyleBlocks, priceText } from '@/utils/customerStyleExcel';

const mockStats = vi.fn();
const mockList = vi.fn();
const mockExport = vi.fn();
const mockErr = vi.fn();
vi.mock('@/api/stats', () => ({ statsApi: { customerStyles: (...a: any[]) => mockStats(...a) } }));
vi.mock('@/api/customer', () => ({ customerApi: { list: (...a: any[]) => mockList(...a) } }));
vi.mock('@/api', () => ({ errToast: (...a: any[]) => mockErr(...a) }));
vi.mock('@/utils/customerStyleExcel', async (orig) => ({
  ...(await orig<typeof import('@/utils/customerStyleExcel')>()),
  exportCustomerStyles: (...a: any[]) => mockExport(...a),
}));

const RESULT = {
  rows: [
    { style_no: 'I27.230.03929', style_name: 'JACKET', currency: 'USD', order_count: 2, order_nos: ['SO-1', 'SO-2'], qty: 1500, amount: 18000, unit_price: 12, multi_price: true, min_price: 10, max_price: 12.5 },
    { style_no: 'B2', style_name: '', currency: 'USD', order_count: 1, order_nos: ['SO-3'], qty: 30, amount: 240, unit_price: 8, multi_price: false, min_price: 8, max_price: 8 },
  ],
  totals: [{ currency: 'USD', qty: 1530, amount: 18240, style_count: 2 }],
  order_count: 3,
};

const mountCard = () => mount(CustomerStyleStats, { global: { plugins: [ElementPlus], stubs: commonStubs } });

beforeEach(() => {
  vi.clearAllMocks();
  mockList.mockResolvedValue({ data: [{ id: '5', name: 'BDS', customer_no: 'CM-005' }], total: 1 });
  mockStats.mockResolvedValue({ data: RESULT });
});

describe('#76 客户款号统计卡片', () => {
  it('没选客户不能查；选了客户、日期、状态后查询参数对；表格与合计显示；多价显示均价', async () => {
    const w: any = mountCard();
    expect(w.findAll('button').find((b: any) => b.text() === '查询')!.attributes('disabled')).toBeDefined();
    await w.vm.searchCustomers('BD');
    expect(mockList).toHaveBeenCalledWith({ keyword: 'BD', size: 50 });
    w.vm.$.setupState.customerId = 5;
    w.vm.$.setupState.range = ['2026-09-01', '2026-09-30'];
    w.vm.$.setupState.statuses = ['CONFIRMED', 'CONTRACTED'];
    await w.vm.query();
    await flushPromises();
    expect(mockStats).toHaveBeenCalledWith({ customer_id: 5, start: '2026-09-01', end: '2026-09-30', status: 'CONFIRMED,CONTRACTED' });
    expect(w.text()).toContain('USD 2 款 · 1,530 件 · 18,240.00');
    expect(w.text()).toContain('（3 张订单）');
  });

  it('不选日期和状态：不带这两个参数；导出用查询那一刻的条件（查完又改筛选也不串）', async () => {
    const w: any = mountCard();
    await w.vm.searchCustomers('');
    w.vm.$.setupState.customerId = 5;
    await w.vm.query();
    expect(mockStats).toHaveBeenCalledWith({ customer_id: 5, start: undefined, end: undefined, status: undefined });
    w.vm.$.setupState.statuses = ['DRAFT'];
    await w.vm.$nextTick();
    await w.findAll('button').find((b: any) => b.text().includes('导出 Excel'))!.trigger('click');
    await flushPromises();
    expect(mockExport).toHaveBeenCalledWith(expect.objectContaining({ customerName: 'BDS', statusText: '全部', start: undefined, end: undefined, rows: RESULT.rows, totals: RESULT.totals }));
  });

  it('查询失败给出后端的话', async () => {
    mockStats.mockRejectedValueOnce({ response: { data: { msg: '客户 #5 不存在' } } });
    const w: any = mountCard();
    w.vm.$.setupState.customerId = 5;
    await w.vm.query();
    expect(mockErr).toHaveBeenCalledWith('客户 #5 不存在');
  });
});

describe('#76 客户款号统计导出内容', () => {
  it('抬头写客户、日期区间、状态；明细逐款；单价不一致写均价和区间；合计按币种', () => {
    const blocks: any[] = customerStyleBlocks({ customerName: 'BDS', start: '2026-09-01', end: undefined, statusText: '已下单、已生成合同', rows: RESULT.rows, totals: RESULT.totals });
    expect(blocks[0].pairs).toEqual([['客户', 'BDS'], ['建单日期', '2026-09-01 至 不限'], ['订单状态', '已下单、已生成合同']]);
    expect(blocks[1].head).toEqual(['款号', '款名', '币种', '订单数', '件数', '单价', '金额', '订单号']);
    expect(blocks[1].rows[0][0]).toBe('I27.230.03929');
    expect(blocks[1].rows[0][5]).toBe('均价 12（10~12.5）');
    expect(blocks[1].rows[0][7]).toBe('SO-1、SO-2');
    expect(blocks[1].rows[1][5]).toEqual({ num: 8, fmt: '#,##0.00##' });
    expect(blocks[2].rows).toEqual([['USD', { num: 2, fmt: '0' }, { num: 1530, fmt: '#,##0' }, { num: 18240, fmt: '#,##0.00' }]]);
    expect(customerStyleBlocks({ customerName: 'X', statusText: '全部', rows: [], totals: [] })[0]).toMatchObject({ pairs: [['客户', 'X'], ['建单日期', '不限'], ['订单状态', '全部']] });
    expect(priceText({ unit_price: 3, multi_price: false, min_price: 3, max_price: 3 })).toBe('3');
  });
});
