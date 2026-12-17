import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { commonStubs } from '@/test-utils/el-stubs';
import { currentCompany } from '@/utils/companyScope';
import QuoteMaterialsPicker from '../QuoteMaterialsPicker.vue';

const { list, get } = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn() }));
vi.mock('@/api/quote', () => ({ quoteApi: { list, get } }));
enableAutoUnmount(afterEach);
beforeEach(() => { currentCompany.value = { id: 2, name: '测试公司' }; });
afterEach(() => {
  currentCompany.value = null;
  vi.resetAllMocks();
});

const shared = {
  id: '11', company_id: null, customer_id: '30', style_no: 'I27.115.08567',
  quote_no: 'Q-20260920-011', status: 'ORDERED',
};
const owned = { ...shared, id: '12', company_id: '2', quote_no: 'Q-002', status: 'ADJUSTING' };
const items = [{ id: 901, item_name: '弹力布', part: '前片', supplier: '面料厂', quote_usage: '0.95', loss_rate: 0, rmb_price: '11.80' }];
function setup(props: Record<string, unknown> = {}) {
  return mount(QuoteMaterialsPicker, {
    props: { styleNo: ' i27.115.08567 ', customerId: 30, ...props },
    global: { plugins: [ElementPlus], stubs: commonStubs },
  });
}
function button(w: VueWrapper, text: string) {
  return w.findAll('button').find(b => b.text() === text)!;
}
async function open(w: VueWrapper) {
  await button(w, '从报价补入材料').trigger('click');
  await flushPromises();
}

it('同客户同款唯一历史共享报价仅作预选，预览并确认后只返回材料行', async () => {
  list.mockResolvedValue({ data: [
    shared,
    { ...owned, status: 'DRAFT' }, { ...owned, status: 'VOID' }, { ...owned, company_id: 5 },
    { ...owned, style_no: shared.style_no + 'A' }, { ...owned, customer_id: 31 },
  ] });
  get.mockResolvedValue({ data: { ...shared, items, fees: [{ fee_name: '运费' }] } });
  const w = setup();
  expect(list).not.toHaveBeenCalled();
  await open(w);
  expect(list).toHaveBeenCalledWith({ style_no: 'i27.115.08567', customer_id: 30, page: 1, size: 100 });
  expect(get).toHaveBeenCalledWith(11, { silent: true });
  expect(w.text()).toContain('Q-20260920-011 · 历史共享');
  expect(w.text()).toContain('弹力布');
  expect(w.text()).toContain('0.95');
  expect(w.text()).not.toContain('运费');
  expect(w.emitted('fill')).toBeUndefined();
  await button(w, '填入材料明细').trigger('click');
  expect(w.emitted('fill')).toEqual([[{ quoteNo: shared.quote_no, items }]]);
  expect(w.find('.el-dialog-stub').exists()).toBe(false);
});

it('关联报价不在第一页时继续查找，绝不替换成另一张同款报价', async () => {
  list.mockResolvedValueOnce({ data: [shared], total: 101 })
    .mockResolvedValueOnce({ data: [owned], total: 101 });
  get.mockResolvedValue({ data: { ...owned, items } });
  const w = setup({ quoteId: 12 });
  await open(w);
  expect(list).toHaveBeenNthCalledWith(2, expect.objectContaining({ page: 2 }));
  expect(get).toHaveBeenCalledWith(12, { silent: true });
  expect(w.text()).toContain('Q-002 · 本公司');
  expect(w.text()).not.toContain(shared.quote_no);
  await button(w, '取消').trigger('click');
  list.mockResolvedValue({ data: [shared] });
  await open(w);
  expect(get).toHaveBeenCalledTimes(1);
  expect(w.text()).toContain('关联报价不可用');
  expect(button(w, '填入材料明细').element.disabled).toBe(true);
});

it('多张有效报价须手选，切换报价后只允许填入最后选中报价的材料', async () => {
  const other = { ...owned, status: 'QUOTED' };
  list.mockResolvedValue({ data: [shared, other] });
  let finish!: (res: unknown) => void;
  get.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ data: { ...other, items } });
  const w = setup();
  await open(w);
  expect(get).not.toHaveBeenCalled();
  const radios = w.findAll('input[type=radio]');
  await radios[0].setValue(true);
  await flushPromises();
  expect(button(w, '填入材料明细').element.disabled).toBe(true);
  await radios[1].setValue(true);
  await flushPromises();
  finish({ data: { ...shared, items: [{ item_name: '旧料' }] } });
  await flushPromises();
  expect(w.text()).not.toContain('旧料');
  await button(w, '填入材料明细').trigger('click');
  expect(w.emitted('fill')).toEqual([[{ quoteNo: other.quote_no, items }]]);
});

it.each([{ items: [] }, { customer_id: 99 }, { style_no: 'A' }, { company_id: 5 }, { status: 'VOID' }, { id: 13 }])(
  '报价详情为空或与当前订单不再匹配时拒绝填入 %o', async change => {
    list.mockResolvedValue({ data: [shared] });
    get.mockResolvedValue({ data: { ...shared, items, ...change } });
    const w = setup();
    await open(w);
    expect(w.get('[role=alert]').text()).toBeTruthy();
    expect(button(w, '填入材料明细').element.disabled).toBe(true);
    expect(w.text()).not.toContain('弹力布');
    expect(w.emitted('fill')).toBeUndefined();
  },
);

it('切换订单清空预览，迟到的报价查询不能为新订单填料', async () => {
  let finish!: (res: unknown) => void;
  list.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ data: [] });
  const w = setup();
  await open(w);
  await w.setProps({ styleNo: 'S-2' });
  expect(w.find('.el-dialog-stub').exists()).toBe(false);
  await open(w);
  finish({ data: [shared] });
  await flushPromises();
  expect(get).not.toHaveBeenCalled();
  expect(w.text()).toContain('未找到同客户、同款号');
  await w.setProps({ disabled: true });
  expect(button(w, '从报价补入材料').element.disabled).toBe(true);
});

it('列表或明细加载失败时不能填料，允许重新打开查询', async () => {
  list.mockRejectedValueOnce(new Error()).mockResolvedValue({ data: [owned] });
  get.mockRejectedValueOnce(new Error()).mockResolvedValueOnce({ data: { ...owned, items } });
  const w = setup();
  for (const message of ['报价查询失败', '无法读取该报价']) {
    await open(w);
    expect(w.text()).toContain(message);
    expect(button(w, '填入材料明细').element.disabled).toBe(true);
    await button(w, '取消').trigger('click');
  }
  await open(w);
  expect(w.text()).toContain('弹力布');
  currentCompany.value = { id: 3, name: '其他公司' };
  await flushPromises();
  expect(w.find('.el-dialog-stub').exists()).toBe(false);
});
