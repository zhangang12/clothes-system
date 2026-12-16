import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ElementPlus, { ElMessageBox } from 'element-plus';
import SettlementListView from '../SettlementListView.vue';
import { useAuthStore } from '@/stores/auth';
import { UserRole } from '@i9/types';
import { commonStubs } from '@/test-utils/el-stubs';
import { companyOptions, currentCompany } from '@/utils/companyScope';

// ── Mock vue-router ─────────────────────────────────────────────────────────
// 组件用 useRoute 读 :id / query 决定是否自动打开详情；不 mock 的话 useRoute() 返回
// undefined，onMounted 里读 route.params 会抛（写法同 LoginView.spec）。
const mockPush = vi.fn();
const mockRoute: any = { params: {}, query: {} };
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: mockPush }),
  useRoute: () => mockRoute,
}));

// ── API mocks ────────────────────────────────────────────────────────────────
const mockList = vi.fn();
const mockGet = vi.fn();
const mockCreate = vi.fn();
const mockConfirm = vi.fn();
const mockRemove = vi.fn();
const mockAddCost = vi.fn();
const mockAddReceipt = vi.fn();
const mockUpdate = vi.fn();
const mockCostPreview = vi.fn();
const mockCrossPreview = vi.fn();
const mockLinkedOrders = vi.fn();
const mockSyncCross = vi.fn();
const mockExportData = vi.fn();
const mockChangeLogs = vi.fn();
const mockStats = vi.fn();
const mockOrderList = vi.fn();
const mockOrderGet = vi.fn();

// 订单接口此前没打桩，测试里会真的发请求（jsdom XHR 噪音），B102/B108 也要靠它断言
vi.mock('@/api/order', () => ({
  orderApi: {
    list: (...a: any[]) => mockOrderList(...a),
    get: (...a: any[]) => mockOrderGet(...a),
  },
}));

vi.mock('@/api/settlement', () => ({
  settlementApi: {
    list: (...a: any[]) => mockList(...a),
    get: (...a: any[]) => mockGet(...a),
    create: (...a: any[]) => mockCreate(...a),
    confirm: (...a: any[]) => mockConfirm(...a),
    remove: (...a: any[]) => mockRemove(...a),
    addCost: (...a: any[]) => mockAddCost(...a),
    addReceipt: (...a: any[]) => mockAddReceipt(...a),
    update: (...a: any[]) => mockUpdate(...a),
    costPreview: (...a: any[]) => mockCostPreview(...a),
    crossCompanyPreview: (...a: any[]) => mockCrossPreview(...a),
    linkedOrders: (...a: any[]) => mockLinkedOrders(...a),
    syncCrossCompany: (...a: any[]) => mockSyncCross(...a),
    exportData: (...a: any[]) => mockExportData(...a),
    changeLogs: (...a: any[]) => mockChangeLogs(...a),
    stats: (...a: any[]) => mockStats(...a),
    refreshCost: vi.fn(),
    removeCost: vi.fn(),
    removeReceipt: vi.fn(),
    reopen: vi.fn(),
    refundReceived: vi.fn(),
    pullInvoiceReceipts: vi.fn(),
    aggregate: vi.fn(),
  },
}));

// ── Fixtures ─────────────────────────────────────────────────────────────────
const makeSettlement = (overrides: Record<string, unknown> = {}) => ({
  id: 1,
  settlement_no: 'JS-2024-001',
  order_id: 100,
  revenue: '10000.00',
  total_cost: '7000.00',
  estimated_profit: '3000.00',
  status: 'DRAFT',
  confirmed_at: null,
  ...overrides,
});

function mountView(role: UserRole) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const auth = useAuthStore();
  auth.setAuth({ access_token: 'tok', role, real_name: '测试用户' });

  return mount(SettlementListView, {
    global: {
      plugins: [pinia, ElementPlus],
      // RuleHint 是 main.ts 全局注册的组件，测试环境未注册需 stub，否则报 resolve 警告
      stubs: { ...commonStubs, RuleHint: true },
    },
  });
}

describe('SettlementListView', () => {
  beforeEach(() => {
    mockList.mockResolvedValue({ data: [], total: 0 });
    mockGet.mockResolvedValue({ costs: [], receipts: [] });
    mockCreate.mockResolvedValue({});
    mockConfirm.mockResolvedValue({});
    mockRemove.mockResolvedValue({});
    mockUpdate.mockResolvedValue({});
    mockCostPreview.mockResolvedValue({ data: { rows: [], paid_tax: 0, unpaid_tax: 0, unpaid_count: 0 } });
    mockCrossPreview.mockResolvedValue({ data: { export_company: { id: 1, short_name: '达泰' }, cost_company: { id: 2, short_name: '滔远' }, contracts: [], reconciliations: [], payments: [], tax_invoices: [], external_fees: { rows: [], buckets: { freight: 0, express: 0, sample: 0, other: 0 }, total: 0 }, revenue: {}, refunds: {}, totals: { paid_goods_tax: 0, paid_goods_extax: 0, unpaid_goods_tax: 0, unpaid_count: 0, period_fees: { freight: 0, express: 0, sample: 0, other: 0 } }, cost_rows: [], internal_transactions: [] } });
    mockSyncCross.mockResolvedValue({ data: {} });
    mockExportData.mockResolvedValue({ data: {} });
    mockChangeLogs.mockResolvedValue({ data: [] });
    mockStats.mockResolvedValue({ data: { pending: 0, loss: 0, recalc: 0 } });
    mockOrderList.mockResolvedValue({ data: [] });
    mockLinkedOrders.mockResolvedValue({ data: [] });
    mockOrderGet.mockResolvedValue({ data: { shipments: [], currency: 'USD' } });
  });

  afterEach(() => {
    vi.clearAllMocks();
    // 用例会改 mockRoute，不复位会串味
    mockRoute.params = {};
    mockRoute.query = {};
  });

  it('从核对页建结算时拉回旧订单、预选并清除建单参数', async () => {
    window.history.replaceState({ invoiceSettlementOrder: 999, position: 3 }, '');
    mockOrderGet.mockResolvedValue({data:{id:'999',order_no:'YS-999',style_no:'JKT',shipments:[]}});
    const w:any=mountView(UserRole.FINANCE);
    await vi.waitFor(()=>expect(w.vm.createVisible).toBe(true));
    expect(w.vm.createForm.order_id).toBe(999);
    expect(w.vm.orders.find((o:any)=>Number(o.id)===999).order_no).toBe('YS-999');
    expect(window.history.state).toMatchObject({invoiceSettlementOrder:null, position:3});
    w.unmount();
  });
  // ─────────────────────────────────────── list loading
  it('calls settlementApi.list on mount', async () => {
    mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockList).toHaveBeenCalledTimes(1));
  });

  it('renders settlement rows returned by the API', async () => {
    mockList.mockResolvedValue({ data: [makeSettlement({ settlement_no: 'JS-001' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('JS-001'));
  });

  // ─────────────────────────────────── estimated_profit colour classes
  it('applies text-success class to a positive estimated_profit', async () => {
    mockList.mockResolvedValue({ data: [makeSettlement({ estimated_profit: '3000.00' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('3000.00'));

    const positiveSpan = wrapper.findAll('span').find(
      (s) => s.text() === '3000.00' && s.classes().includes('text-success'),
    );
    expect(positiveSpan).toBeTruthy();
  });

  it('applies text-danger class to a negative estimated_profit', async () => {
    mockList.mockResolvedValue({ data: [makeSettlement({ estimated_profit: '-500.00' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('-500.00'));

    const negativeSpan = wrapper.findAll('span').find(
      (s) => s.text() === '-500.00' && s.classes().includes('text-danger'),
    );
    expect(negativeSpan).toBeTruthy();
  });

  it('applies neither class when net_profit is zero', async () => {
    mockList.mockResolvedValue({ data: [makeSettlement({ estimated_profit: '0.00' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('0.00'));

    // Find the span inside the net_profit column template (not any other 0.00 text)
    const zeroSpans = wrapper.findAll('span').filter((s) => s.text() === '0.00');
    // At least one should exist; none should have colour classes
    const hasColorClass = zeroSpans.some(
      (s) => s.classes().includes('text-success') || s.classes().includes('text-danger'),
    );
    expect(hasColorClass).toBe(false);
  });

  // ─────────────────────────────────── 确认 button visibility
  it('shows "确认" button for DRAFT row as ADMIN', async () => {
    mockList.mockResolvedValue({ data: [makeSettlement({ status: 'DRAFT' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('JS-2024-001'));
    expect(wrapper.findAll('button').find((b) => b.text() === '确认')).toBeTruthy();
  });

  it('shows "确认" button for DRAFT row as FINANCE', async () => {
    mockList.mockResolvedValue({ data: [makeSettlement({ status: 'DRAFT' })], total: 1 });
    const wrapper = mountView(UserRole.FINANCE);
    await vi.waitFor(() => expect(wrapper.text()).toContain('JS-2024-001'));
    expect(wrapper.findAll('button').find((b) => b.text() === '确认')).toBeTruthy();
  });

  it('hides "确认" button for CONFIRMED row', async () => {
    mockList.mockResolvedValue({ data: [makeSettlement({ status: 'CONFIRMED' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('JS-2024-001'));
    expect(wrapper.findAll('button').find((b) => b.text() === '确认')).toBeUndefined();
  });

  it('hides "确认" button for BUSINESS even on DRAFT', async () => {
    mockList.mockResolvedValue({ data: [makeSettlement({ status: 'DRAFT' })], total: 1 });
    const wrapper = mountView(UserRole.BUSINESS);
    await vi.waitFor(() => expect(wrapper.text()).toContain('JS-2024-001'));
    expect(wrapper.findAll('button').find((b) => b.text() === '确认')).toBeUndefined();
  });

  // ─────────────────────────────────── 删除草稿
  it.each([UserRole.ADMIN, UserRole.SUPERVISOR])('%s 保留删除草稿入口', async role => {
    mockList.mockResolvedValue({ data: [makeSettlement({ status: 'DRAFT' })], total: 1 });
    const wrapper = mountView(role);
    await vi.waitFor(() => expect(wrapper.text()).toContain('JS-2024-001'));
    expect(wrapper.findAll('button').find((b) => b.text() === '删除')).toBeTruthy();
  });

  it('财务可在更多中删除草稿，核对单号并确认后才提交', async () => {
    mockList.mockResolvedValue({ data: [makeSettlement({ id: 12, refund_status: 'ESTIMATED' })], total: 1 });
    const wrapper = mountView(UserRole.FINANCE);
    await vi.waitFor(() => expect(wrapper.text()).toContain('JS-2024-001'));
    const confirm = vi.spyOn(ElMessageBox, 'confirm')
      .mockRejectedValueOnce('cancel')
      .mockResolvedValueOnce('confirm' as Awaited<ReturnType<typeof ElMessageBox.confirm>>);
    try {
      const button = wrapper.findAll('button').find(b => b.text() === '删除')!;
      await button.trigger('click');
      expect(confirm).toHaveBeenCalledWith('确认删除这张结算草稿？', '删除 · JS-2024-001', expect.any(Object));
      expect(mockRemove).not.toHaveBeenCalled();
      await wrapper.vm.$nextTick();
      await button.trigger('click');
      await vi.waitFor(() => expect(mockList).toHaveBeenCalledTimes(2));
      expect(mockRemove).toHaveBeenCalledWith(12);
      expect(mockRemove).toHaveBeenCalledTimes(1);
    } finally {
      confirm.mockRestore();
      wrapper.unmount();
    }
  });

  it('业务或未获结算菜单授权的财务均不显示删除入口', async () => {
    mockList.mockResolvedValue({ data: [makeSettlement({ status: 'DRAFT' })], total: 1 });
    const wrapper = mountView(UserRole.BUSINESS);
    await vi.waitFor(() => expect(wrapper.text()).toContain('JS-2024-001'));
    expect(wrapper.findAll('button').find(b => b.text() === '删除')).toBeUndefined();
    useAuthStore().setAuth({ access_token: 'tok', role: UserRole.FINANCE, menu_keys: ['payments'], real_name: '财务' });
    await wrapper.vm.$nextTick();
    expect(wrapper.findAll('button').find(b => b.text() === '删除')).toBeUndefined();
    wrapper.unmount();
  });

  it.each(['PARTIAL', 'RECEIVED'])('退税状态为 %s 时财务不能删除草稿', async refund_status => {
    mockList.mockResolvedValue({ data: [makeSettlement({ refund_status })], total: 1 });
    const wrapper = mountView(UserRole.FINANCE);
    await vi.waitFor(() => expect(wrapper.text()).toContain('JS-2024-001'));
    const button = wrapper.findAll('button').find(b => b.text().includes('已登记退税到账'))!;
    expect(button.attributes('disabled')).toBeDefined();
    await button.trigger('click');
    expect(mockRemove).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it.each([UserRole.ADMIN, UserRole.FINANCE])('%s 不能删除已确认结算单', async role => {
    mockList.mockResolvedValue({ data: [makeSettlement({ status: 'CONFIRMED' })], total: 1 });
    const wrapper = mountView(role);
    await vi.waitFor(() => expect(wrapper.text()).toContain('JS-2024-001'));
    expect(wrapper.findAll('button').find((b) => b.text() === '删除')).toBeUndefined();
  });

  // ──────────────────────────────── "新建结算单" visibility
  it('"新建结算单" is visible for ADMIN', async () => {
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockList).toHaveBeenCalled());
    expect(wrapper.text()).toContain('新建结算单');
  });

  it('"新建结算单" is shown for BUSINESS (出货后业务可建·结算串流程 rec)', async () => {
    const wrapper = mountView(UserRole.BUSINESS);
    await vi.waitFor(() => expect(mockList).toHaveBeenCalled());
    expect(wrapper.text()).toContain('新建结算单');
  });

  // ─────────────────────────────── cost lines can be added and removed
  it('adds a cost line when "+ 添加费用行" is clicked', async () => {
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockList).toHaveBeenCalled());

    // Open create dialog
    const createBtn = wrapper.findAll('button').find((b) => b.text() === '新建结算单')!;
    await createBtn.trigger('click');
    await wrapper.vm.$nextTick();

    // No cost rows yet
    const addCostBtn = wrapper.findAll('button').find((b) => b.text() === '+ 添加费用行')!;
    const beforeCount = wrapper.findAll('button').filter((b) => b.text() === '删除').length;

    await addCostBtn.trigger('click');
    await wrapper.vm.$nextTick();

    const afterCount = wrapper.findAll('button').filter((b) => b.text() === '删除').length;
    expect(afterCount).toBe(beforeCount + 1);
  });

  it('removes a cost line when its 删除 button is clicked', async () => {
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockList).toHaveBeenCalled());

    const createBtn = wrapper.findAll('button').find((b) => b.text() === '新建结算单')!;
    await createBtn.trigger('click');
    await wrapper.vm.$nextTick();

    const addCostBtn = wrapper.findAll('button').find((b) => b.text() === '+ 添加费用行')!;
    await addCostBtn.trigger('click');
    await addCostBtn.trigger('click');
    await wrapper.vm.$nextTick();

    const before = wrapper.findAll('button').filter((b) => b.text() === '删除').length;
    expect(before).toBe(2);

    const firstDelete = wrapper.findAll('button').find((b) => b.text() === '删除')!;
    await firstDelete.trigger('click');
    await wrapper.vm.$nextTick();

    const after = wrapper.findAll('button').filter((b) => b.text() === '删除').length;
    expect(after).toBe(1);
  });

  // ─────────────────────────────────────────────── pagination
  it('renders pagination when total > 0', async () => {
    mockList.mockResolvedValue({ data: [makeSettlement()], total: 30 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('30'));
    expect(wrapper.find('.el-pagination-stub').exists()).toBe(true);
  });

  // ─────────────────────────── 单据间快速跳转：/settlements/:id/view 自动开详情
  it('从别的单据跳来(:id/view)时自动拉取并打开该结算单详情', async () => {
    mockRoute.params = { id: '7' };
    mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockGet).toHaveBeenCalledWith(7));
  });

  it('直接进列表(无 :id)时不拉详情', async () => {
    mockRoute.params = {};
    mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockList).toHaveBeenCalled());
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('跳来的结算单已删除时提示而不是整页崩', async () => {
    mockRoute.params = { id: '999' };
    mockGet.mockRejectedValue({ response: { data: { msg: '结算单不存在' } } });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockGet).toHaveBeenCalledWith(999));
    expect(wrapper.exists()).toBe(true);
  });

  // ══════════════════════════ 2026-09-20 审查修复回归 ══════════════════════════

  it('B107 点「搜索」时页码归 1（翻到第 3 页再搜会得到一张空表）', async () => {
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockList).toHaveBeenCalledTimes(1));
    const vm = wrapper.vm as any;
    vm.query.page = 3;
    vm.query.keyword = 'LM';
    await wrapper.vm.$nextTick();

    await wrapper.findAll('button').find((b) => b.text().trim() === '搜索')!.trigger('click');
    await vi.waitFor(() => expect(mockList).toHaveBeenCalledTimes(2));
    expect(mockList).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, keyword: 'LM' }));
  });

  it('B161 「确认」要先二次确认——误点一次就得走红冲重开', async () => {
    const confirmBox = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as any);
    mockList.mockResolvedValue({ data: [makeSettlement({ id: 8, status: 'DRAFT' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('JS-2024-001'));

    await wrapper.findAll('button').find((b) => b.text() === '确认')!.trigger('click');
    await vi.waitFor(() => expect(mockConfirm).toHaveBeenCalledWith(8));
    expect(confirmBox).toHaveBeenCalled();
    expect(String(confirmBox.mock.calls[0][0])).toContain('红冲重开'); // 说清后果
  });

  it('B161 二次确认点「再看看」就不发请求', async () => {
    vi.spyOn(ElMessageBox, 'confirm').mockRejectedValue(new Error('cancel'));
    mockList.mockResolvedValue({ data: [makeSettlement({ id: 8, status: 'DRAFT' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('JS-2024-001'));

    await wrapper.findAll('button').find((b) => b.text() === '确认')!.trigger('click');
    await new Promise((r) => setTimeout(r, 0));
    expect(mockConfirm).not.toHaveBeenCalled();
  });

  it('B161 确认在途时不给点第二次（防重）', async () => {
    vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as any);
    let release!: (v: unknown) => void;
    mockConfirm.mockImplementation(() => new Promise((res) => { release = res; }));
    mockList.mockResolvedValue({ data: [makeSettlement({ id: 8, status: 'DRAFT' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('JS-2024-001'));

    const btn = wrapper.findAll('button').find((b) => b.text() === '确认')!;
    await btn.trigger('click');
    await vi.waitFor(() => expect(mockConfirm).toHaveBeenCalledTimes(1));
    await btn.trigger('click');
    await new Promise((r) => setTimeout(r, 0));
    expect(mockConfirm).toHaveBeenCalledTimes(1);
    release({});
  });

  it('B115 编辑结算单清空出口退税/运杂费要发 0，后端才写得进去（原来只能改成 0）', async () => {
    mockGet.mockResolvedValue({
      id: 5, settlement_no: 'JS-005', status: 'DRAFT', costs: [], receipts: [],
      tax_refund: '800.00', freight_fee: '120.00', exchange_rate: '7.1000',
    });
    mockList.mockResolvedValue({ data: [makeSettlement({ id: 5, status: 'DRAFT' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('JS-2024-001'));

    await wrapper.findAll('button').find((b) => b.text() === '详情')!.trigger('click');
    await vi.waitFor(() => expect(mockGet).toHaveBeenCalledWith(5));
    await wrapper.findAll('button').find((b) => b.text().includes('编辑'))!.trigger('click');
    await wrapper.vm.$nextTick();

    const vm = wrapper.vm as any;
    expect(vm.editForm.tax_refund).toBe(800); // 先确认带出来了
    vm.editForm.tax_refund = null;            // el-input-number 清空给的就是 null
    vm.editForm.freight_fee = null;
    await wrapper.vm.$nextTick();

    await wrapper.findAll('button').find((b) => b.text().includes('保存并重算'))!.trigger('click');
    await vi.waitFor(() => expect(mockUpdate).toHaveBeenCalled());
    const dto = mockUpdate.mock.calls[0][1];
    expect(dto.tax_refund).toBe(0);
    expect(dto.freight_fee).toBe(0);
  });

  it('B115 没清空的费用原样发，不会被强行归零', async () => {
    mockGet.mockResolvedValue({
      id: 5, settlement_no: 'JS-005', status: 'DRAFT', costs: [], receipts: [],
      tax_refund: '800.00', freight_fee: '120.00',
    });
    mockList.mockResolvedValue({ data: [makeSettlement({ id: 5, status: 'DRAFT' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('JS-2024-001'));
    await wrapper.findAll('button').find((b) => b.text() === '详情')!.trigger('click');
    await vi.waitFor(() => expect(mockGet).toHaveBeenCalledWith(5));
    await wrapper.findAll('button').find((b) => b.text().includes('编辑'))!.trigger('click');
    await wrapper.vm.$nextTick();

    await wrapper.findAll('button').find((b) => b.text().includes('保存并重算'))!.trigger('click');
    await vi.waitFor(() => expect(mockUpdate).toHaveBeenCalled());
    expect(mockUpdate.mock.calls[0][1].tax_refund).toBe(800);
    expect(mockUpdate.mock.calls[0][1].freight_fee).toBe(120);
  });

  it('B102 关联订单下拉走后端搜索，不再只拉前 100 张当「全部」', async () => {
    mockOrderList.mockResolvedValue({ data: [{ id: 1, order_no: 'DD-1', style_no: 'LM' }] });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockOrderList).toHaveBeenCalled());
    // 进页面先摆一批（无关键词）
    expect(mockOrderList).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, size: 100 }));
    expect(mockOrderList.mock.calls[0][0].keyword).toBeUndefined();

    await (wrapper.vm as any).searchOrders('DD-2026');
    expect(mockOrderList).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: 'DD-2026' }));
  });

  // 2026-09-22 复查：B080 对业务把预览金额置 null，页面原来把 null 显示成 ¥0.00
  it('成本预览金额被脱敏（业务账号）→ 认出是脱敏，不显示成 0.00；财务看到的照常', async () => {
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockList).toHaveBeenCalled());
    const vm = wrapper.vm as any;
    vm.costPreview = { rows: [{ cost_name: 'A', amount: null }], paid_tax: null, unpaid_tax: null, unpaid_count: null };
    expect(vm.previewMasked).toBe(true);
    vm.costPreview = { rows: [{ cost_name: 'A', amount: '100.0000' }], paid_tax: 100, unpaid_tax: 0, unpaid_count: 0 };
    expect(vm.previewMasked).toBe(false);
  });

  it('人民币订单追加美元 PO，按唯一出口发票币种预填，切换预览不改手工收汇的币种', async () => {
    mockOrderGet.mockResolvedValue({ data: { shipments: [], currency: 'CNY' } });
    mockCostPreview.mockResolvedValue({ data: { rows: [], invoice_currency: 'USD' } });
    const wrapper = mountView(UserRole.FINANCE);
    const vm = wrapper.vm as any;
    try {
      vm.createForm.order_id = 12;
      await vi.waitFor(() => expect(vm.costPreview?.invoice_currency).toBe('USD'));
      expect(vm.createForm.currency).toBe('USD');
      vm.createForm.receipt_usd = 100;
      vm.costPreview = { rows: [], invoice_currency: 'EUR' };
      await wrapper.vm.$nextTick();
      expect(vm.createForm.currency).toBe('USD');
    } finally { wrapper.unmount(); }
  });

  it('B108 连切两个订单：先发的慢响应不能盖掉后发的成本预览', async () => {
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockList).toHaveBeenCalled());
    const vm = wrapper.vm as any;

    let releaseSlow!: (v: any) => void;
    mockOrderGet
      .mockImplementationOnce(() => new Promise((res) => { releaseSlow = res; }))
      .mockImplementationOnce(async () => ({ data: { shipments: [], currency: 'USD' } }));
    mockCostPreview.mockResolvedValue({ data: { rows: [{ cost_name: '第二个订单的成本', amount: 1 }], paid_tax: 1 } });

    vm.createForm.order_id = 11;
    await wrapper.vm.$nextTick();
    vm.createForm.order_id = 22;
    await vi.waitFor(() => expect(mockCostPreview).toHaveBeenCalledWith(22));

    releaseSlow({ data: { shipments: [{ id: 99, qty: 5, shipment_date: '2026-09-01' }], currency: 'CNY' } });
    await new Promise((r) => setTimeout(r, 0));

    expect(mockCostPreview).not.toHaveBeenCalledWith(11);   // 旧订单的预览根本不该发
    expect(vm.orderShipments).toEqual([]);                  // 慢到的旧出货批没盖上来
    expect(vm.createForm.currency).not.toBe('CNY');
  });
});

describe('SettlementListView 跨公司合并结算', () => {
  beforeEach(() => { vi.clearAllMocks(); mockLinkedOrders.mockResolvedValue({data:[]}); });
  const crossSnapshot = () => ({
    settlement_scope: 'CROSS_COMPANY',
    export_company: { id: 1, name: '南京达泰服装有限公司', short_name: '达泰' },
    cost_company: { id: 2, name: '江苏滔远体育户外用品有限公司', short_name: '滔远' },
    contracts: [{
      id: 10, contract_no: 'HT-INT-001', type: 'PROCESS', total_amount: '50000.00',
      source_company_id: 1, source_company_name: '南京达泰服装有限公司', source_company_short_name: '达泰',
      supplier_name: '江苏滔远体育户外用品有限公司', internal: true, internal_transaction: true,
      internal_reason: '内部往来（滔远）· 不计成本',
    }, {
      id: 11, contract_no: 'HT-MAT-001', type: 'MATERIAL', total_amount: '221299.35',
      source_company_id: 2, source_company_name: '江苏滔远体育户外用品有限公司', source_company_short_name: '滔远',
      supplier_name: '杭州面料有限公司', internal: false, internal_transaction: false,
    }],
    reconciliations: [{
      id: 101, reconcile_no: 'DZ-MAT-001', status: 'PAID', total_amount: '221299.35',
      source_company_id: 2, source_company_name: '江苏滔远体育户外用品有限公司', source_company_short_name: '滔远',
      supplier_name: '杭州面料有限公司', internal: false, internal_transaction: false,
    }],
    payments: [],
    tax_invoices: [{
      id: 801, invoice_no: '26322000010268210191', contract_no: 'S26DTX0108',
      seller_name: '江苏滔远体育户外用品有限公司', buyer_name: '南京达泰服装有限公司',
      total_amount: '411775.00', refundable_amount: '47372.35', invoice_status: '正常',
      source_company_id: 2, source_company_name: '江苏滔远体育户外用品有限公司', source_company_short_name: '滔远',
      internal: true, internal_transaction: true, internal_reason: '内部往来专票（滔远 开给 达泰）· 仅供退税核验，不计成本',
    }],
    external_fees: { rows: [], buckets: { freight: 0, express: 0, sample: 0, other: 0 }, total: 0 },
    revenue: {
      invoice_order_amount_usd: 61856.75, receipt_order_amount_usd: 59940.09,
      available_cny_allocated: 400000, confirmed_fee_allocated: 1916.66,
      invoices: [], receipts: [], fees: [],
    },
    refunds: { matches: [], total: 47372.34, estimated_total: 47372.35 },
    totals: {
      paid_goods_tax: 379884.35, paid_goods_extax: 336180.84, unpaid_goods_tax: 0, unpaid_count: 0,
      period_fees: { freight: 0, express: 0, sample: 0, other: 0 },
    },
    cost_rows: [{
      cost_name: '对账 DZ-MAT-001', amount: '221299.35', supplier_name: '杭州面料有限公司',
      included: 1, source_company_id: 2, source_company_short_name: '滔远',
    }],
    internal_transactions: [{ kind: 'CONTRACT', doc_no: 'HT-INT-001', title: 'PROCESS 合同 HT-INT-001', amount: 50000, reason: '内部往来（滔远）· 不计成本' }],
    candidate_contracts: [{
      id: 13, contract_no: 'HT-OTHER-001', type: 'MATERIAL', total_amount: '50000.00', order_id: 200,
      source_company_id: 2, source_company_name: '江苏滔远体育户外用品有限公司', source_company_short_name: '滔远',
      supplier_name: '杭州面料有限公司', internal: false, internal_transaction: false,
      selection_source: 'STYLE_NO_CANDIDATE', requires_manual_confirmation: true,
      candidate_reason: '仅按款号「I27.230.03929」匹配到同款其他订单/未挂订单合同，需人工勾选确认后才计入成本',
      referenced_by_settlements: ['JS-OTHER-001'],
    }],
  });

  const crossDetail = (overrides: Record<string, unknown> = {}) => ({
    id: 8, settlement_no: 'JS-CROSS-001', order_id: 100, status: 'DRAFT',
    settlement_scope: 'CROSS_COMPANY', cost_company_id: 2, export_company_id: 1,
    export_company_name: '南京达泰服装有限公司', export_company_short_name: '达泰',
    cost_company_name: '江苏滔远体育户外用品有限公司', cost_company_short_name: '滔远',
    profit_ready: 1, net_profit: '12345.67', consolidated_net_profit: '12345.67',
    goods_amount_tax: '379884.35', goods_amount_extax: '336180.84', tax_refund: '47372.34',
    costs: [
      {
        id: 1, cost_name: '对账 DZ-MAT-001', amount: '221299.35', included: 1, pay_status: 'PAID',
        has_invoice: 1, tax_rate: 13, source_company_id: 2,
        source_company_name: '江苏滔远体育户外用品有限公司', source_company_short_name: '滔远',
      },
      {
        id: 2, cost_name: '对账 DZ-INT-001', amount: '50000.00', included: 1, pay_status: 'PAID',
        has_invoice: 1, tax_rate: 13, source_company_id: 1,
        source_company_name: '南京达泰服装有限公司', source_company_short_name: '达泰',
      },
    ],
    receipts: [], refunds: [],
    cross_company: crossSnapshot(),
    ...overrides,
  });

  function mountWithCompanies(role: UserRole) {
    // 登录清空上一账号的公司列表，按实际顺序在登录后加载主体。
    const wrapper = mountView(role);
    companyOptions.value = [
      { id: 1, name: '南京达泰服装有限公司', short_name: '达泰' },
      { id: 2, name: '江苏滔远体育户外用品有限公司', short_name: '滔远' },
    ];
    currentCompany.value = companyOptions.value[0];
    return wrapper;
  }

  afterEach(() => {
    companyOptions.value = [];
    currentCompany.value = null;
  });

  it('详情展示跨公司模式/双主体徽标/内部往来灰态与退税专票，并可一键同步双主体数据', async () => {
    mockGet.mockResolvedValue({ data: crossDetail() });
    mockList.mockResolvedValue({ data: [makeSettlement({ id: 8, settlement_scope: 'CROSS_COMPANY' })], total: 1 });
    const wrapper = mountWithCompanies(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('JS-2024-001'));

    await wrapper.findAll('button').find(b => b.text() === '详情')!.trigger('click');
    await vi.waitFor(() => expect(mockGet).toHaveBeenCalledWith(8));
    await vi.waitFor(() => expect(wrapper.text()).toContain('跨公司合并'));

    expect(wrapper.text()).toContain('南京达泰服装有限公司'.slice(0, 4));
    expect(wrapper.findAll('.company-badge').some(el => el.text().includes('达泰'))).toBe(true);
    expect(wrapper.findAll('.company-badge').some(el => el.text().includes('滔远'))).toBe(true);
    expect(wrapper.text()).toContain('内部往来·不计成本');
    expect(wrapper.text()).toContain('26322000010268210191');
    expect(wrapper.text()).toContain('合并含退税净利');
    expect(wrapper.find('[data-role="included-costs"]').exists()).toBe(true);
    expect(wrapper.find('[data-role="excluded-internal"]').text()).toContain('已剔除内部往来清单');
    expect(wrapper.find('[data-role="excluded-internal"]').text()).toContain('内部往来·不计成本');
    expect(wrapper.find('[data-role="style-candidates"]').text()).toContain('仅按款号候选·需人工确认');
    expect(wrapper.find('[data-role="style-candidates"]').text()).toContain('已被结算单引用：JS-OTHER-001');

    const syncBtn = wrapper.findAll('button').find(b => b.text() === '同步双主体数据')!;
    expect(syncBtn).toBeTruthy();
    await syncBtn.trigger('click');
    await vi.waitFor(() => expect(mockSyncCross).toHaveBeenCalledWith(8, {}));
    await vi.waitFor(() => expect(mockGet.mock.calls.length).toBeGreaterThanOrEqual(2));
    wrapper.unmount();
  });

  it('重新打开草稿保留补选合同与已确认内部单位，取消选择必须显式提交空数组', async () => {
    mockGet.mockResolvedValue({ data: { ...crossDetail(), cross_options: { contractIds: [13], internalFactoryIds: [9] } } });
    const wrapper = mountWithCompanies(UserRole.FINANCE);
    const vm = wrapper.vm as any;
    await vm.viewDetail(8);
    await wrapper.vm.$nextTick();
    expect(vm.detailContracts).toEqual([13]);
    expect(vm.detailInternal).toEqual([9]);
    vm.detailContracts = [];
    vm.detailInternal = [];
    await vm.doSyncCross();
    expect(mockSyncCross).toHaveBeenCalledWith(8, { manual_contract_ids: [], internal_factory_ids: [] });
    wrapper.unmount();
  });

  it('财务只有单主体权限时不提供合并选项，仍可新建普通结算单', async () => {
    mockList.mockResolvedValue({ data: [], total: 0, allowed_cost_company_ids: [] });
    const wrapper = mountWithCompanies(UserRole.FINANCE);
    await vi.waitFor(() => expect(mockList).toHaveBeenCalled());
    expect((wrapper.vm as any).costCompanyOptions).toEqual([]);
    expect(wrapper.text()).toContain('新建结算单');
    wrapper.unmount();
  });

  const taoOrder = { id:220, order_no:'O-20261204-006', customer_po:'6800182950', style_no:'I27.105.00563',
    invoice_nos:'S26DTX0107', currency:'USD', company_id:2 };
  it('滔远原单人民币，达泰按实际出口发票美元结算；有多种币种时禁止整单保存', async () => {
    mockList.mockResolvedValue({ data: [], total: 0, allowed_cost_company_ids: [2] });
    mockLinkedOrders.mockResolvedValue({ data: [{ ...taoOrder, currency: 'CNY' }] });
    mockCrossPreview.mockResolvedValue({ data: { ...crossSnapshot(), order: taoOrder, invoice_currency: 'USD' } });
    window.history.replaceState({ invoiceSettlementOrder: 220, invoiceSettlementCost: 2 }, '');
    const w = mountWithCompanies(UserRole.FINANCE);
    const vm = w.vm as any;
    try {
      await vi.waitFor(() => expect(vm.crossPreview?.invoice_currency).toBe('USD'));
      expect(vm.createForm.currency).toBe('USD');
      vm.crossPreview.currency_issue = 'USD 与 EUR 不能合计';
      await vm.doCreate();
      expect(mockCreate).not.toHaveBeenCalled();
    } finally { w.unmount(); }
  });
  it('从达泰单票核对进入，按原订单 ID 查滔远并保存，不发起本司订单详情请求', async () => {
    mockList.mockResolvedValue({ data: [], total: 0, allowed_cost_company_ids: [2] });
    mockLinkedOrders.mockResolvedValue({data:[taoOrder]});
    mockCrossPreview.mockResolvedValue({data:{...crossSnapshot(), order:taoOrder}});
    window.history.replaceState({invoiceSettlementOrder:220, invoiceSettlementCost:2}, '');
    const w = mountWithCompanies(UserRole.FINANCE);
    const vm = w.vm as any;
    await vi.waitFor(() => expect(vm.linkedSelection?.order_no).toBe(taoOrder.order_no));
    expect(mockLinkedOrders).toHaveBeenCalledWith({cost_company_id:2,order_id:220});
    expect(mockOrderGet).not.toHaveBeenCalledWith(220);
    expect(vm.orderLabel(taoOrder)).toContain('[滔远原单]');
    expect(vm.orderLabel(taoOrder)).toContain('S26DTX0107');
    expect(w.text()).toContain('按达泰逐笔收汇自动计算');
    await vm.doCreate();
    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({order_id:220,cost_company_id:2,settlement_scope:'CROSS_COMPANY'}));
    w.unmount();
  });

  it('可搜出口合同号，切回单主体清除滔远原单、预览及合同选择', async () => {
    mockList.mockResolvedValue({ data: [], total: 0, allowed_cost_company_ids: [2] });
    mockLinkedOrders.mockResolvedValue({data:[taoOrder]});
    mockCrossPreview.mockResolvedValue({data:{...crossSnapshot(), order:taoOrder}});
    const w = mountWithCompanies(UserRole.FINANCE);
    const vm=w.vm as any;
    await vi.waitFor(()=>expect(vm.costCompanyOptions).toHaveLength(1));
    vm.openCreate();
    vm.createForm.settlement_scope='CROSS_COMPANY';
    await w.vm.$nextTick();
    await vm.searchOrders('S26DTX0107');
    expect(mockLinkedOrders).toHaveBeenCalledWith({cost_company_id:2,keyword:'S26DTX0107'});
    vm.createForm.order_id=220;
    await vi.waitFor(()=>expect(vm.crossPreview?.order?.id).toBe(220));
    vm.createForm.manual_contract_ids=[35];
    vm.createForm.settlement_scope='SINGLE';
    await w.vm.$nextTick();
    expect(vm.createForm.order_id).toBeUndefined();
    expect(vm.createForm.manual_contract_ids).toEqual([]);
    expect(vm.crossPreview).toBeNull();
    expect(vm.orders.some((o:{id:number})=>o.id===220)).toBe(false);
    w.unmount();
  });

  it('新建弹窗切换跨公司合并：展示成本主体下拉，选择后自动同步双主体数据，保存携带模式与成本主体', async () => {
    mockList.mockResolvedValue({ data: [], total: 0, allowed_cost_company_ids: [2] });
    mockCreate.mockResolvedValue({ data: { id: 1 } });
    mockCrossPreview.mockResolvedValue({ data: crossSnapshot() });
    const wrapper = mountWithCompanies(UserRole.FINANCE);
    await vi.waitFor(() => expect(mockList).toHaveBeenCalled());

    await wrapper.findAll('button').find(b => b.text() === '新建结算单')!.trigger('click');
    await wrapper.vm.$nextTick();
    const vm = wrapper.vm as any;
    expect(vm.createForm.settlement_scope).toBe('SINGLE');
    expect(vm.costCompanyOptions.map((c: any) => c.id)).toEqual([2]);

    vm.createForm.settlement_scope = 'CROSS_COMPANY';
    await wrapper.vm.$nextTick();
    expect(vm.createForm.cost_company_id).toBe(2);
    const canReopen = (overrides: object) => !vm.settlementDetailActions({
      status: 'CONFIRMED', settlement_scope: 'CROSS_COMPANY', ...overrides,
    }).find((a: any) => a.label === '红冲重开').hidden;
    expect(canReopen({})).toBe(true);
    expect(canReopen({ profit_reviewed_at: '2026-12-16' })).toBe(false);
    expect(canReopen({ settlement_scope: 'SINGLE' })).toBe(false);
    vm.createForm.order_id = 100;
    await vi.waitFor(() => expect(mockCrossPreview).toHaveBeenCalledWith({ order_id: 100, cost_company_id: 2 }));

    await vi.waitFor(() => expect(wrapper.text()).toContain('已计入合并成本清单'));
    expect(wrapper.text()).toContain('内部往来·不计成本');
    expect(wrapper.findAll('.company-badge').some(el => el.text().includes('滔远'))).toBe(true);

    await wrapper.findAll('button').find(b => b.text() === '保存')!.trigger('click');
    await vi.waitFor(() => expect(mockCreate).toHaveBeenCalled());
    expect(mockCreate.mock.calls[0][0]).toMatchObject({
      order_id: 100, settlement_scope: 'CROSS_COMPANY', cost_company_id: 2,
    });
    wrapper.unmount();
  });

  it('新建弹窗从跨公司切回单主体：清空跨公司预览并重新拉取单主体成本预览', async () => {
    mockList.mockResolvedValue({ data: [], total: 0 });
    mockCrossPreview.mockResolvedValue({ data: crossSnapshot() });
    mockCostPreview.mockResolvedValue({ data: { rows: [{ cost_name: '单主体自动聚合行', amount: 100 }], paid_tax: 100, unpaid_tax: 0, unpaid_count: 0 } });
    const wrapper = mountWithCompanies(UserRole.FINANCE);
    await vi.waitFor(() => expect(mockList).toHaveBeenCalled());
    await wrapper.findAll('button').find(b => b.text() === '新建结算单')!.trigger('click');
    await wrapper.vm.$nextTick();
    const vm = wrapper.vm as any;
    vm.createForm.settlement_scope = 'CROSS_COMPANY';
    vm.createForm.cost_company_id = 2;
    await wrapper.vm.$nextTick();
    vm.createForm.order_id = 100;
    await vi.waitFor(() => expect(mockCrossPreview).toHaveBeenCalledWith({ order_id: 100, cost_company_id: 2 }));
    await vi.waitFor(() => expect(wrapper.text()).toContain('已计入合并成本清单'));

    vm.createForm.settlement_scope = 'SINGLE';
    await wrapper.vm.$nextTick();
    await vi.waitFor(() => expect(mockCostPreview).toHaveBeenCalledWith(100));
    expect(vm.crossPreview).toBeNull();
    await vi.waitFor(() => expect(wrapper.text()).toContain('单主体自动聚合行'));
    expect(wrapper.text()).not.toContain('已计入合并成本清单');
    wrapper.unmount();
  });

  it('编辑结算单可切换结算模式/成本主体，保存时随 DTO 提交', async () => {
    mockGet.mockResolvedValue({ data: crossDetail() });
    mockList.mockResolvedValue({ data: [makeSettlement({ id: 8, settlement_scope: 'CROSS_COMPANY' })], total: 1 });
    mockUpdate.mockResolvedValue({ data: {} });
    const wrapper = mountWithCompanies(UserRole.FINANCE);
    await vi.waitFor(() => expect(wrapper.text()).toContain('JS-2024-001'));

    await wrapper.findAll('button').find(b => b.text() === '详情')!.trigger('click');
    await vi.waitFor(() => expect(mockGet).toHaveBeenCalledWith(8));
    await wrapper.findAll('button').find(b => b.text().includes('编辑'))!.trigger('click');
    await wrapper.vm.$nextTick();
    const vm = wrapper.vm as any;
    expect(vm.editForm.settlement_scope).toBe('CROSS_COMPANY');
    expect(vm.editForm.cost_company_id).toBe(2);
    vm.editForm.settlement_scope = 'SINGLE';
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).toContain('切换结算模式/成本主体后');
    await wrapper.findAll('button').find(b => b.text().includes('保存并重算'))!.trigger('click');
    await vi.waitFor(() => expect(mockUpdate).toHaveBeenCalled());
    expect(mockUpdate.mock.calls[0][0]).toBe(8);
    expect(mockUpdate.mock.calls[0][1]).toMatchObject({ settlement_scope: 'SINGLE' });
    expect(mockUpdate.mock.calls[0][1].cost_company_id).toBeUndefined();
    wrapper.unmount();
  });

  it('BUSINESS 导出 Excel 走单主体 get 接口（不触发 exportData 403）；SUPERVISOR 可见「新建结算单」', async () => {
    mockList.mockResolvedValue({ data: [makeSettlement({ id: 9 })], total: 1 });
    mockGet.mockResolvedValue({ data: makeSettlement({ id: 9 }) });
    const bizWrapper = mountWithCompanies(UserRole.BUSINESS);
    await vi.waitFor(() => expect(bizWrapper.text()).toContain('JS-2024-001'));
    await bizWrapper.findAll('button').find(b => b.text() === '导出Excel')!.trigger('click');
    await vi.waitFor(() => expect(mockGet).toHaveBeenCalledWith(9));
    expect(mockExportData).not.toHaveBeenCalled();
    bizWrapper.unmount();

    const supWrapper = mountWithCompanies(UserRole.SUPERVISOR);
    await vi.waitFor(() => expect(supWrapper.text()).toContain('JS-2024-001'));
    expect(supWrapper.findAll('button').some(b => b.text() === '新建结算单')).toBe(true);
    supWrapper.unmount();
  });
});
