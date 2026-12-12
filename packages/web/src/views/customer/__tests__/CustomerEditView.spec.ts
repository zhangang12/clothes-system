import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ElementPlus, { ElMessage } from 'element-plus';
import CustomerEditView from '../CustomerEditView.vue';
import { commonStubs } from '@/test-utils/el-stubs';

// ── Mock vue-router ─────────────────────────────────────────────────────────
// 组件用 useRoute 读 :id / meta.readonly / query.copy_from；copyAsNew 用
// useRouter().currentRoute 推导 /new 路径，不 mock 的话 currentRoute 是 undefined。
const mockPush = vi.fn();
const mockReplace = vi.fn();
const mockRoute: any = { params: {}, query: {}, meta: {} };
const mockCurrentRoute = { value: { path: '/customers/new' } };
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace, currentRoute: mockCurrentRoute }),
  useRoute: () => mockRoute,
}));

// ── API mocks ────────────────────────────────────────────────────────────────
const mockCustomerGet = vi.fn();
const mockCustomerList = vi.fn();
vi.mock('@/api/customer', () => ({
  customerApi: {
    get: (...a: any[]) => mockCustomerGet(...a),
    list: (...a: any[]) => mockCustomerList(...a),
    create: vi.fn(),
    update: vi.fn(),
  },
}));

const mockFactorySelect = vi.fn();
vi.mock('@/api/factory', () => ({
  factoryApi: {
    select: (...a: any[]) => mockFactorySelect(...a),
  },
}));

// ── ElMessage spy ──────────────────────────────────────────────────────────
const ElMessageMock = {
  info: vi.spyOn(ElMessage, 'info').mockImplementation(() => ({ id: '' } as any)),
};

// ── Fixtures ─────────────────────────────────────────────────────────────────
const makeCustomer = (overrides: Record<string, unknown> = {}) => ({
  id: 5,
  customer_no: 'CN005',
  name: '测试客户',
  type: 'MIDDLEMAN',
  contacts: [{ name: '李四', department: '', gender: '', title: '', phone: '', mobile: '13900000000', mobile1: '', mobile2: '', email: '', remark: '' }],
  banks: [],
  expresses: [],
  ...overrides,
});

function mountView() {
  const pinia = createPinia();
  setActivePinia(pinia);
  return mount(CustomerEditView, {
    global: {
      plugins: [pinia, ElementPlus],
      // DictField 内部挂载即拉字典接口，这里直接打桩
      stubs: { ...commonStubs, DictField: true },
    },
  });
}

const findCopyBtn = (wrapper: any) =>
  wrapper.findAll('button').find((b: any) => b.text().includes('复制为新建'));

describe('CustomerEditView', () => {
  beforeEach(() => {
    mockCustomerGet.mockResolvedValue({ data: makeCustomer() });
    mockCustomerList.mockResolvedValue({ data: [] });
    mockFactorySelect.mockResolvedValue({ data: [] });
    ElMessageMock.info.mockClear();
  });

  afterEach(() => {
    vi.clearAllMocks();
    // 用例会改 mockRoute / currentRoute，不复位会串味
    mockRoute.params = {};
    mockRoute.query = {};
    mockRoute.meta = {};
    mockCurrentRoute.value.path = '/customers/new';
  });

  // L25：设计稿占位后缀 etSecret 不得残留；「🔒 机密」为真实口径
  // （设计稿 01：客户资料属机密单据，与列表页「加密」列一致）
  it('显示「🔒 机密」标签且无 etSecret 占位残留', async () => {
    mockRoute.params = { id: '5' };
    mockCurrentRoute.value.path = '/customers/5/edit';
    const wrapper = mountView();
    await vi.waitFor(() => expect(mockCustomerGet).toHaveBeenCalledWith(5));

    expect(wrapper.text()).toContain('🔒 机密');
    expect(wrapper.text()).not.toContain('etSecret');
  });

  // L17：查看态路径(/:id/view)点「复制为新建」必须真正跳 /new?copy_from=
  // （原正则只匹配 /edit$，查看页复制静默无效且清空编号显示）
  it('查看页点「复制为新建」跳转 /new?copy_from= 且清空编号显示', async () => {
    mockRoute.params = { id: '5' };
    mockRoute.meta = { readonly: true };
    mockCurrentRoute.value.path = '/customers/5/view';
    const wrapper = mountView();
    await vi.waitFor(() => expect(wrapper.text()).toContain('CN005'));

    await findCopyBtn(wrapper)!.trigger('click');

    expect(mockReplace).toHaveBeenCalledWith({
      path: '/customers/new',
      query: { copy_from: '5' },
    });
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).not.toContain('CN005');
    expect(ElMessageMock.info).toHaveBeenCalled();
  });

  // L17：编辑态路径(/:id/edit)原有复制行为不回归
  it('编辑页点「复制为新建」同样跳转 /new?copy_from=', async () => {
    mockRoute.params = { id: '5' };
    mockCurrentRoute.value.path = '/customers/5/edit';
    const wrapper = mountView();
    await vi.waitFor(() => expect(wrapper.text()).toContain('CN005'));

    await findCopyBtn(wrapper)!.trigger('click');

    expect(mockReplace).toHaveBeenCalledWith({
      path: '/customers/new',
      query: { copy_from: '5' },
    });
  });

  // ── B100：客户的数字字段清空后发 undefined，付款期限、佣金率清不掉 ──
  it('B100 清空付款期限/默认佣金率后保存发 null（发 undefined 后端当「不改」，重开还在）', async () => {
    mockRoute.params = { id: '5' };
    mockCustomerGet.mockResolvedValue({ data: makeCustomer({ payment_days: 30, commission_rate: 2.5 }) });
    const wrapper: any = mountView();
    await vi.waitFor(() => expect(wrapper.vm.form.commissionRate).toBe(2.5));
    expect(wrapper.vm.buildDto().paymentDays).toBe(30);
    expect(wrapper.vm.buildDto().commissionRate).toBe(2.5);

    wrapper.vm.form.paymentDays = '';
    wrapper.vm.form.commissionRate = undefined;
    const dto = wrapper.vm.buildDto();
    expect(dto.paymentDays).toBeNull();
    expect(dto.commissionRate).toBeNull();
  });

  // ── B097：默认日期用 toISOString() 取 UTC，早 8 点前打开页面日期是昨天 ──
  it('B097 新建页「开发时间」默认取本地今天，不是 UTC 日期', async () => {
    const wrapper: any = mountView();
    await vi.waitFor(() => expect(mockCustomerList).toHaveBeenCalled());
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    expect(wrapper.vm.form.developDate).toBe(`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`);
  });

  // L17：整页重挂载(router-view 带 :key)落 /new?copy_from= 时，load 重新载入源数据且编号留空
  it('新建页带 copy_from 时载入源数据且编号留空', async () => {
    mockRoute.query = { copy_from: '5' };
    mockCurrentRoute.value.path = '/customers/new';
    const wrapper = mountView();
    await vi.waitFor(() => expect(mockCustomerGet).toHaveBeenCalledWith(5));
    await vi.waitFor(() =>
      expect((wrapper.find('input[placeholder="不可与已有客户重复"]').element as HTMLInputElement).value).toBe('测试客户'),
    );

    expect(wrapper.text()).not.toContain('CN005');
  });
});

describe('CustomerEditView 客户名称必填（2026-09-21 Helen：空名称发到后端才被拦）', () => {
  it('名称为空或只有空格：前端表单校验就拦下，不发请求', async () => {
    const wrapper: any = mountView();
    await wrapper.vm.$nextTick();
    const rule = (wrapper.vm.rules?.name ?? [])[0];
    expect(rule?.required).toBe(true);
    expect(rule?.whitespace).toBe(true);
  });
});


// ── 2026-10 #76 qiao：报关/清关单据上的客户抬头（全称、多行英文地址、税号、CONSIGNEE、NOTIFY PARTY）──
describe('#76 单据抬头字段', () => {
  beforeEach(() => {
    mockCustomerList.mockResolvedValue({ data: [] });
    mockFactorySelect.mockResolvedValue({ data: [] });
  });
  afterEach(() => { vi.clearAllMocks(); mockRoute.params = {}; mockRoute.query = {}; mockRoute.meta = {}; });

  const header = {
    legal_name: 'SALPIMAR S.A.', legal_address: 'PLAZA CAGANCHA 1335 OF/404\nMONTEVIDEO URUGUAY\nCP 11.100',
    tax_id: 'RUT NUMBER (TAX ID): 217134370012', consignee: '', notify_party: 'SAME AS CONSIGNEE',
  };

  it('详情回显五个字段（多行原样）；保存带上；清空发空串（发 undefined 后端当「不改」，与本页其它文本字段同口径）', async () => {
    mockRoute.params = { id: '5' };
    mockCustomerGet.mockResolvedValue({ data: makeCustomer(header) });
    const w: any = mountView();
    await vi.waitFor(() => expect(w.vm.form.legalName).toBe('SALPIMAR S.A.'));
    expect(w.vm.form.legalAddress).toBe('PLAZA CAGANCHA 1335 OF/404\nMONTEVIDEO URUGUAY\nCP 11.100');
    expect(w.vm.form.taxId).toBe('RUT NUMBER (TAX ID): 217134370012');
    expect(w.vm.form.notifyParty).toBe('SAME AS CONSIGNEE');
    const dto = w.vm.buildDto();
    expect(dto).toMatchObject({ legalName: 'SALPIMAR S.A.', taxId: 'RUT NUMBER (TAX ID): 217134370012', notifyParty: 'SAME AS CONSIGNEE' });
    expect(dto.legalAddress).toContain('\nMONTEVIDEO URUGUAY');
    w.vm.form.notifyParty = '';
    w.vm.form.taxId = null;
    const cleared = w.vm.buildDto();
    expect(cleared.notifyParty).toBe('');
    expect(cleared.taxId).toBe('');
  });

  it('CONSIGNEE 空着时可一键照抄全称、地址、税号（逐行）；已经填了就不出按钮、不覆盖；查看页不出按钮', async () => {
    mockRoute.params = { id: '5' };
    mockCustomerGet.mockResolvedValue({ data: makeCustomer(header) });
    const w: any = mountView();
    await vi.waitFor(() => expect(w.vm.form.legalName).toBe('SALPIMAR S.A.'));
    const btn = () => w.findAll('button').find((b: any) => b.text() === '照抄全称、地址、税号');
    expect(btn()).toBeTruthy();
    await btn()!.trigger('click');
    expect(w.vm.form.consignee).toBe('SALPIMAR S.A.\nPLAZA CAGANCHA 1335 OF/404\nMONTEVIDEO URUGUAY\nCP 11.100\nRUT NUMBER (TAX ID): 217134370012');
    await w.vm.$nextTick();
    expect(btn()).toBeUndefined();
    w.vm.form.consignee = 'OTHER CO.';
    w.vm.copyHeaderToConsignee();
    expect(w.vm.form.consignee).toBe('OTHER CO.');

    mockRoute.meta = { readonly: true };
    const ro: any = mountView();
    await vi.waitFor(() => expect(ro.vm.form.legalName).toBe('SALPIMAR S.A.'));
    expect(ro.findAll('button').find((b: any) => b.text() === '照抄全称、地址、税号')).toBeUndefined();
  });

  it('#221 客户类型可同时勾选中间商和最终买家（BOTH），显示关联中间商且过滤掉自己', async () => {
    mockRoute.params = { id: '5' };
    mockCustomerGet.mockResolvedValue({ data: makeCustomer({ id: 5, type: 'BOTH', related_middleman: '8' }) });
    mockCustomerList.mockResolvedValue({
      data: [
        { id: 5, customer_no: 'CM005', name: '自己' },
        { id: 8, customer_no: 'CM008', name: '其他中间商' },
      ],
    });
    const w: any = mountView();
    await vi.waitFor(() => expect(w.vm.form.type).toBe('BOTH'));

    expect(w.vm.selectedTypes).toEqual(['MIDDLEMAN', 'BUYER']);
    expect(w.vm.availableMiddlemen.map((m: any) => m.id)).toEqual([8]);
    expect(w.vm.buildDto().type).toBe('BOTH');

    // 取消勾选最终买家 → 退回 MIDDLEMAN 且清空关联中间商
    w.vm.selectedTypes = ['MIDDLEMAN'];
    expect(w.vm.form.type).toBe('MIDDLEMAN');
    expect(w.vm.form.relatedMiddleman).toBe('');

    // 重新勾选两者 → BOTH
    w.vm.selectedTypes = ['MIDDLEMAN', 'BUYER'];
    expect(w.vm.form.type).toBe('BOTH');
  });
});
