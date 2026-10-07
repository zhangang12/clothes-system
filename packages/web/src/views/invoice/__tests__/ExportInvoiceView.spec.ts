/**
 * #76 E qiao「收款后上传水单，可统计出已收汇金额和未收汇金额」：出口发票挂客户 + 按客户应收。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ElementPlus from 'element-plus';
import ExportInvoiceView from '../ExportInvoiceView.vue';
import { commonStubs } from '@/test-utils/el-stubs';
import { useAuthStore } from '@/stores/auth';
import { UserRole } from '@i9/types';

vi.mock('vue-router', () => ({ useRoute: () => ({ params: {}, query: {} }), useRouter: () => ({ push: vi.fn() }) }));
const mockList = vi.fn();
const mockRec = vi.fn();
const mockCreate = vi.fn();
vi.mock('@/api/exportInvoice', () => ({
  exportInvoiceApi: {
    list: (...a: any[]) => mockList(...a), receivables: (...a: any[]) => mockRec(...a), create: (...a: any[]) => mockCreate(...a),
    get: vi.fn(), addReceipt: vi.fn(), removeReceipt: vi.fn(), remove: vi.fn(),
  },
}));
vi.mock('@/api/order', () => ({ orderApi: { list: vi.fn().mockResolvedValue({ data: [] }) } }));
const mockCustomers = vi.fn();
vi.mock('@/api/customer', () => ({ customerApi: { list: (...a: any[]) => mockCustomers(...a) } }));
const mockErr = vi.fn();
vi.mock('@/api', () => ({ errToast: (...a: any[]) => mockErr(...a) }));

const REC = [
  { customer_id: 21, customer: 'BDS', currency: 'USD', invoice_count: 3, invoiced: 3300, received: 1500, outstanding: 1800, open_count: 2, oldest_open_date: '2026-08-15' },
  { customer_id: null, customer: 'SALPIMAR S.A.', currency: 'USD', invoice_count: 1, invoiced: 50, received: 0, outstanding: 50, open_count: 1, oldest_open_date: null },
  { customer_id: 21, customer: 'BDS', currency: 'EUR', invoice_count: 1, invoiced: 100, received: 100, outstanding: 0, open_count: 0, oldest_open_date: null },
];

function mountAs(role: UserRole) {
  const pinia = createPinia(); setActivePinia(pinia);
  useAuthStore().setAuth({ access_token: 't', role, real_name: '测试' });
  return mount(ExportInvoiceView, { global: { plugins: [pinia, ElementPlus], stubs: commonStubs } });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockList.mockResolvedValue({ data: [], total: 0 });
  mockRec.mockResolvedValue({ data: REC });
  mockCustomers.mockResolvedValue({ data: [{ id: '21', name: 'BDS', legal_name: 'BDS TRADE LIMITED' }, { id: '30', name: 'TARCO', legal_name: null }] });
  mockCreate.mockResolvedValue({});
});

describe('#76 E 按客户应收', () => {
  it('财务看得到「按客户应收」，切过去拉汇总、按币种合计；业务看不到这个入口', async () => {
    const w: any = mountAs(UserRole.FINANCE);
    await flushPromises();
    expect(w.text()).toContain('按客户应收');
    w.vm.$.setupState.view = 'receivables';
    w.vm.onViewChange('receivables');
    await flushPromises();
    expect(mockRec).toHaveBeenCalledTimes(1);
    expect(w.text()).toContain('2 张，最早 2026-08-15');
    expect(w.text()).toContain('都已收齐');
    expect(w.vm.recTotals).toEqual([
      { currency: 'USD', invoiced: 3350, received: 1500, outstanding: 1850 },
      { currency: 'EUR', invoiced: 100, received: 100, outstanding: 0 },
    ]);
    const biz: any = mountAs(UserRole.BUSINESS);
    await flushPromises();
    expect(biz.findAll('label, span').some((e: any) => e.text() === '按客户应收')).toBe(false);
  });

  it('「看发票」：挂了客户的按客户筛（可清掉）；只有抬头文字的按关键词搜；都回到发票列表第 1 页', async () => {
    const w: any = mountAs(UserRole.FINANCE);
    await flushPromises();
    w.vm.$.setupState.page = 3;
    w.vm.showCustomerInvoices(REC[0]);
    await flushPromises();
    expect(w.vm.$.setupState.view).toBe('list');
    expect(mockList).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, customer_id: 21, keyword: undefined }));
    expect(w.text()).toContain('客户：BDS');
    w.vm.clearCustomerFilter();
    await flushPromises();
    expect(mockList).toHaveBeenLastCalledWith(expect.objectContaining({ customer_id: undefined }));
    w.vm.showCustomerInvoices(REC[1]);
    await flushPromises();
    expect(mockList).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: 'SALPIMAR S.A.', customer_id: undefined }));
    w.vm.showCustomerInvoices({ customer_id: null, customer: '未填客户' });
    await flushPromises();
    expect(mockList).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: undefined, customer_id: undefined }));
  });

  it('汇总拉取失败给出后端的话', async () => {
    mockRec.mockRejectedValueOnce({ response: { data: { msg: '需要权限：ADMIN 或 FINANCE' } } });
    const w: any = mountAs(UserRole.FINANCE);
    await flushPromises();
    await w.vm.loadReceivables();
    expect(mockErr).toHaveBeenCalledWith('需要权限：ADMIN 或 FINANCE');
  });
});

describe('#76 E 登记发票挂客户', () => {
  it('选客户：抬头空着用英文全称（没有用名称）补；已经填了不动；登记时带上 customer_id', async () => {
    const w: any = mountAs(UserRole.FINANCE);
    await flushPromises();
    const form = w.vm.$.setupState.form;
    form.customer_id = 21; w.vm.onPickCustomer(21);
    expect(form.customer_name).toBe('BDS TRADE LIMITED');
    form.customer_name = '';
    form.customer_id = 30; w.vm.onPickCustomer(30);
    expect(form.customer_name).toBe('TARCO');
    form.customer_name = 'TARCO S.A.'; w.vm.onPickCustomer(21);
    expect(form.customer_name).toBe('TARCO S.A.');
    Object.assign(form, { invoice_no: 'INV-9', items: [{ order_id: undefined, style_no: 'A1', amount: 100 }] });
    await w.vm.doCreate();
    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ invoice_no: 'INV-9', customer_id: 30, customer_name: 'TARCO S.A.' }));
  });
});
