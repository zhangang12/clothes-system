import { afterEach, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick, ref } from 'vue';
import { createPinia } from 'pinia';
import ElementPlus from 'element-plus';
import { commonStubs } from '@/test-utils/el-stubs';
import OrderEditView from '../OrderEditView.vue';
import { useMaterialColumns } from '../materialColumns';

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { id: '1' }, meta: {}, query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('@/api', () => ({ errToast: vi.fn() }));
vi.mock('@/api/order', () => ({ orderApi: {
  get: async () => ({ data: {
    order_no: 'O-1', status: 'DONE',
    materials: [{ id: 11, item_name: '拉链', composition: '尼龙', puller: '金属', zipper_teeth: '5号', code_band: '黑' }],
  } }),
} }));
vi.mock('@/api/quote', () => ({ quoteApi: { list: async () => ({ data: [] }) } }));
vi.mock('@/api/factory', () => ({ factoryApi: { select: async () => ({ data: [] }) } }));
vi.mock('@/api/exportInvoice', () => ({ exportInvoiceApi: { list: async () => ({ data: [] }) } }));
afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

it('默认隐藏四列，重新打开按账号恢复。切换账号不覆盖其他人的偏好', async () => {
  const id = ref<number | null>(11);
  const edited = ref(true);
  const c = useMaterialColumns(() => id.value, () => edited.value);
  expect(c.optionalMatColumns.value.filter(x => !c.matVisible(x.key)).map(x => x.label))
    .toEqual(['成份', '拉头', '拉齿', '码带']);
  c.toggleMatColumn('puller');
  c.toggleMatColumn('shippedQty');
  c.toggleMatColumn('part');
  expect(c.hiddenMatCount.value).toBe(5);
  edited.value = false;
  expect(c.hiddenMatCount.value).toBe(4);
  expect(c.optionalMatColumns.value.some(x => x.key === 'shippedQty')).toBe(false);
  id.value = 12;
  await nextTick();
  expect(c.matVisible('puller')).toBe(false);
  c.showAllMatColumns();
  expect(c.hiddenMatCount.value).toBe(0);
  id.value = 11;
  await nextTick();
  expect(c.matVisible('puller')).toBe(true);
  expect(c.matVisible('part')).toBe(false);
  expect(useMaterialColumns(() => 11, () => true).hiddenMatCount.value).toBe(5);
  expect(useMaterialColumns(() => 12, () => true).hiddenMatCount.value).toBe(0);
});

it('存储不可用时本页仍可切换，账号不明时不持久化', () => {
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Quota'); });
  useMaterialColumns(() => null, () => false).showAllMatColumns();
  expect(write).not.toHaveBeenCalled();
  const c = useMaterialColumns(() => 11, () => true);
  c.showAllMatColumns();
  expect(write).toHaveBeenCalledOnce();
  expect(c.hiddenMatCount.value).toBe(0);
  c.restoreMatColumns();
  expect(c.hiddenMatCount.value).toBe(4);
});

it('查看订单也能设置显示列，实际表格保留原值、采购量及只读状态', async () => {
  const w = mount(OrderEditView, {
    global: {
      plugins: [createPinia(), ElementPlus],
      stubs: {
        ...commonStubs, ElTable: false, ElTableColumn: false, ElDropdown: true,
        teleport: true,
        CompanyTransferButton: true, FileUpload: true, DictSelect: true,
      },
    },
  });
  try {
    await flushPromises();
    const headers = () => w.findAll('.business-list-table thead th').map(h => h.text());
    await w.get('.mat-columns-trigger').trigger('click');
    await vi.waitFor(() => expect(w.find('.mat-columns-list').exists()).toBe(true));
    const labels = w.findAll('.mat-columns-list label');
    const rows = () => w.findAll('.business-list-table tbody input.el-input__inner');
    const table = (w.vm as any).materialLookupTable;
    const material = (w.vm as any).form.materials[0];
    table.toggleRowSelection(material, true);
    table.toggleRowExpansion(material, true);
    await flushPromises();
    const initial = headers();
    expect(initial).toEqual(expect.arrayContaining(['品名', '系统采购量', '最终采购量']));
    expect(initial).not.toContain('拉头');
    expect(w.find('.mat-columns-trigger').attributes('disabled')).toBeUndefined();
    await labels.find(l => l.text() === '拉头')!.find('input').setValue(true);
    await flushPromises();
    expect(headers()).toContain('拉头');
    expect(rows().find(i => (i.element as HTMLInputElement).value === '金属')!.attributes('disabled')).toBeDefined();
    const all = w.findAll('.mat-columns-head button')[0];
    await all.trigger('click');
    await flushPromises();
    expect(headers()).toEqual(expect.arrayContaining(['成份', '拉头', '拉齿', '码带']));
    expect(rows().map(i => (i.element as HTMLInputElement).value)).toEqual(expect.arrayContaining(['尼龙', '金属', '5号', '黑']));
    await w.findAll('.mat-columns-head button')[1].trigger('click');
    await flushPromises();
    expect(headers()).toEqual(initial);
    expect(table.getSelectionRows()).toEqual([material]);
    expect(w.find('.business-list-table .split-preview').exists()).toBe(true);
    expect((w.vm as any).buildDto().materials[0]).toMatchObject({ composition: '尼龙', puller: '金属', zipper_teeth: '5号', code_band: '黑' });
  } finally { w.unmount(); }
});
