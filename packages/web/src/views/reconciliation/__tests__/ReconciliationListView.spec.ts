import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { enableAutoUnmount, mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ElementPlus, { ElMessage, ElMessageBox } from 'element-plus';
import ReconciliationListView from '../ReconciliationListView.vue';
import { useAuthStore } from '@/stores/auth';
import { UserRole } from '@i9/types';
import { commonStubs } from '@/test-utils/el-stubs';

enableAutoUnmount(afterEach); // 每次卸载时移除待办详情的 window 监听

// ── Mock vue-router ─────────────────────────────────────────────────────────
// 组件用 useRoute 读 :id / query 决定是否自动打开详情；不 mock 的话 useRoute() 返回
// undefined，onMounted 里读 route.params 会抛（写法同 LoginView.spec）。
const mockPush = vi.fn();
const mockReplace = vi.fn();
const mockRoute: any = { params: {}, query: {} };
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
  useRoute: () => mockRoute,
}));

// ── API mock ────────────────────────────────────────────────────────────────
const mockList = vi.fn();
const mockGet = vi.fn();
const mockCreate = vi.fn();
const mockConfirm = vi.fn();
const mockRemove = vi.fn();
const mockReturnContract = vi.fn().mockResolvedValue({ data: { contract_no: 'HT-1' } });
const mockSubmit = vi.fn();
const mockReview = vi.fn().mockResolvedValue({}); // #178 业务复核
const mockSampleList = vi.fn();
const mockOwners = vi.fn().mockResolvedValue({ data: [] }); // #171 业务下拉

// 样衣（工时对账候选池）、合同、付款申请此前没打桩，测试里会真的发请求（jsdom XHR 报错噪音）
vi.mock('@/api/sample', () => ({ sampleApi: { list: (...a: any[]) => mockSampleList(...a) } }));
vi.mock('@/api/contract', () => ({ contractApi: { byStyle: vi.fn().mockResolvedValue({ data: [] }) } }));
const mockPRListForLinks = vi.fn().mockResolvedValue({ data: [] });
vi.mock('@/api/payment', () => ({ paymentRequestApi: { list: (...a: any[]) => mockPRListForLinks(...a) } }));

vi.mock('@/api/reconciliation', () => ({
  OPEN_APPROVAL_DETAIL: 'i9:open-approval-detail',
  APPROVAL_CHANGED: 'i9:reconciliation-approval-changed',
  reconciliationApi: {
    list: (...a: any[]) => mockList(...a),
    get: (...a: any[]) => mockGet(...a),
    create: (...a: any[]) => mockCreate(...a),
    confirm: (...a: any[]) => mockConfirm(...a),
    remove: (...a: any[]) => mockRemove(...a),
    returnContract: (...a: any[]) => mockReturnContract(...a),
    submit: (...a: any[]) => mockSubmit(...a),
    review: (...a: any[]) => mockReview(...a),
    generateLabor: vi.fn().mockResolvedValue({}),
    updateDraft: vi.fn().mockResolvedValue({}),
    owners: (...a: any[]) => mockOwners(...a),
  },
}));

// ── Fixtures ─────────────────────────────────────────────────────────────────
const makeItem = (overrides: Record<string, unknown> = {}) => ({
  id: 1,
  reconcile_no: 'RC-2024-001',
  type: 'CONTRACT',
  factory_id: 10,
  total_amount: '5000.00',
  tax_rate: 13,
  tax_amount: '650.00',
  has_invoice: true,
  status: 'DRAFT',
  created_at: '2024-01-01 10:00:00',
  ...overrides,
});

function mountView(role: UserRole, userId?: number) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const auth = useAuthStore();
  // 带 userId 时给一个能解出 sub 的令牌（页面按它判断「是不是归属业务员 / 复核人」）
  const token = userId ? `h.${btoa(JSON.stringify({ sub: userId })).replace(/=+$/, '')}.s` : 'tok';
  auth.setAuth({ access_token: token, role, real_name: '测试用户' });

  return mount(ReconciliationListView, {
    global: {
      plugins: [pinia, ElementPlus],
      stubs: { ...commonStubs, FactorySelect: true, RuleHint: true, DocLinks: true },
    },
  });
}

describe('ReconciliationListView', () => {
  beforeEach(() => {
    mockList.mockResolvedValue({ data: [], total: 0 });
    mockGet.mockResolvedValue({});
    mockCreate.mockResolvedValue({});
    mockConfirm.mockResolvedValue({});
    mockRemove.mockResolvedValue({});
    mockSubmit.mockResolvedValue({});
    mockSampleList.mockResolvedValue({ data: [], total: 0 });
    mockPRListForLinks.mockClear();
    mockPRListForLinks.mockResolvedValue({ data: [] });
    vi.spyOn(ElMessage, 'error').mockImplementation(() => ({ id: '' } as any));
    vi.spyOn(ElMessage, 'warning').mockImplementation(() => ({ id: '' } as any));
    vi.spyOn(ElMessage, 'success').mockImplementation(() => ({ id: '' } as any));
  });

  afterEach(() => {
    vi.clearAllMocks();
    // 用例会改 mockRoute，不复位会串味
    mockRoute.params = {};
    mockRoute.query = {};
  });

  // ─────────────────────────────────────── basic render & list loading
  it('calls reconciliationApi.list on mount', async () => {
    mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockList).toHaveBeenCalledTimes(1));
  });

  it('renders rows returned by the API (row count and action buttons)', async () => {
    const items = [
      makeItem({ id: 1, status: 'DRAFT' }),
      makeItem({ id: 2, status: 'CONFIRMED' }),
    ];
    mockList.mockResolvedValue({ data: items, total: 2 });

    const wrapper = mountView(UserRole.ADMIN);
    // Each row renders a "详情" button in its #default scoped slot
    await vi.waitFor(() => {
      const detailBtns = wrapper.findAll('button').filter((b) => b.text() === '详情');
      expect(detailBtns).toHaveLength(2);
    });
  });

  // ───────────────────────────────────── "新建对账单" button visibility
  it('shows "新建对账单" button for ADMIN', async () => {
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockList).toHaveBeenCalled());
    expect(wrapper.text()).toContain('新建对账单');
  });

  it('shows "新建对账单" button for FINANCE', async () => {
    const wrapper = mountView(UserRole.FINANCE);
    await vi.waitFor(() => expect(mockList).toHaveBeenCalled());
    expect(wrapper.text()).toContain('新建对账单');
  });

  it('shows "新建对账单" button for BUSINESS (业务员可新建·补充确认v1.1)', async () => {
    const wrapper = mountView(UserRole.BUSINESS);
    await vi.waitFor(() => expect(mockList).toHaveBeenCalled());
    expect(wrapper.text()).toContain('新建对账单');
  });

  it('hides "新建对账单" button for PATTERNMAKER', async () => {
    const wrapper = mountView(UserRole.PATTERNMAKER);
    await vi.waitFor(() => expect(mockList).toHaveBeenCalled());
    expect(wrapper.text()).not.toContain('新建对账单');
  });

  // ──────────────────────────────────────────────── status tag labels
  it('shows "草稿" text for DRAFT status', async () => {
    mockList.mockResolvedValue({ data: [makeItem({ status: 'DRAFT' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('草稿'));
  });

  it('shows "已确认" text for CONFIRMED status', async () => {
    mockList.mockResolvedValue({ data: [makeItem({ status: 'CONFIRMED' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('已确认'));
  });

  it('shows "已付款" text for PAID status', async () => {
    mockList.mockResolvedValue({ data: [makeItem({ status: 'PAID' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('已付款'));
  });

  // ─────────────────────────────────────── status tag Element Plus types
  it('DRAFT status tag has el-tag--info class', async () => {
    mockList.mockResolvedValue({ data: [makeItem({ status: 'DRAFT' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    // Wait for table rows to render (not just option text which appears immediately)
    await vi.waitFor(() => expect(wrapper.findAll('button').some((b) => b.text() === '详情')).toBe(true));

    const tags = wrapper.findAll('.el-tag');
    // ElTag wraps text in a child span; t.text() returns concatenated child text
    const draftTag = tags.find((t) => t.text().trim() === '草稿');
    expect(draftTag).toBeTruthy();
    expect(draftTag!.classes()).toContain('el-tag--info');
  });

  it('CONFIRMED status tag does NOT have el-tag--info or el-tag--success', async () => {
    mockList.mockResolvedValue({ data: [makeItem({ status: 'CONFIRMED' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.findAll('button').some((b) => b.text() === '详情')).toBe(true));

    const tags = wrapper.findAll('.el-tag');
    const tag = tags.find((t) => t.text().trim() === '已确认');
    expect(tag).toBeTruthy();
    expect(tag!.classes()).not.toContain('el-tag--info');
    expect(tag!.classes()).not.toContain('el-tag--success');
  });

  it('PAID status tag has el-tag--success class', async () => {
    mockList.mockResolvedValue({ data: [makeItem({ status: 'PAID' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.findAll('button').some((b) => b.text() === '详情')).toBe(true));

    const tags = wrapper.findAll('.el-tag');
    const tag = tags.find((t) => t.text().trim() === '已付款');
    expect(tag).toBeTruthy();
    expect(tag!.classes()).toContain('el-tag--success');
  });

  // ────────────────────────────── 确认 button only shown for DRAFT + canEdit
  it('shows "提交审批" on DRAFT and "业务复核" on PENDING (ADMIN 可代复核，#178)', async () => {
    mockList.mockResolvedValue({
      data: [
        makeItem({ id: 1, status: 'DRAFT' }),
        makeItem({ id: 2, reconcile_no: 'RC-002', status: 'PENDING' }),
      ],
      total: 2,
    });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => {
      const detailBtns = wrapper.findAll('button').filter((b) => b.text() === '详情');
      expect(detailBtns).toHaveLength(2);
    });

    const submitBtns = wrapper.findAll('button').filter((b) => b.text() === '提交审批');
    const reviewBtns = wrapper.findAll('button').filter((b) => b.text() === '业务复核');
    expect(submitBtns.length).toBe(1); // DRAFT row
    expect(reviewBtns.length).toBe(1); // PENDING row
  });

  it('财务看待业务复核的单：没有「业务复核」，只露出灰掉的说明按钮', async () => {
    mockList.mockResolvedValue({ data: [makeItem({ status: 'PENDING', created_by: 8 })], total: 1 });
    const wrapper = mountView(UserRole.FINANCE, 3);
    await vi.waitFor(() => expect(wrapper.text()).toContain('RC-2024-001'));
    expect(wrapper.findAll('button').filter((b) => b.text() === '业务复核')).toHaveLength(0);
    expect(wrapper.text()).toContain('业务复核（需归属业务员）');
  });

  it('#178 归属业务员看自己的待复核单有「业务复核」「整单退回」；别人的没有', async () => {
    mockList.mockResolvedValue({ data: [
      makeItem({ id: 1, status: 'PENDING', created_by: 8 }), makeItem({ id: 2, reconcile_no: 'RC-002', status: 'PENDING', created_by: 9 }),
    ], total: 2 });
    const wrapper = mountView(UserRole.BUSINESS, 8);
    await vi.waitFor(() => expect(wrapper.text()).toContain('RC-002'));
    expect(wrapper.findAll('button').filter((b) => b.text() === '业务复核')).toHaveLength(1);
    expect(wrapper.findAll('button').filter((b) => b.text() === '整单退回')).toHaveLength(1);
  });

  it('#178 待主管审批：主管看到「主管审批」「退回业务」；自己复核的不能批；管理员只能看说明', async () => {
    mockList.mockResolvedValue({ data: [
      makeItem({ id: 1, status: 'REVIEWED', reviewed_by: 8 }), makeItem({ id: 2, reconcile_no: 'RC-002', status: 'REVIEWED', reviewed_by: 2 }),
    ], total: 2 });
    const sup = mountView(UserRole.SUPERVISOR, 2);
    await vi.waitFor(() => expect(sup.text()).toContain('RC-002'));
    expect(sup.findAll('button').filter((b) => b.text() === '主管审批')).toHaveLength(1);       // 只有 8 复核的那张
    expect(sup.text()).toContain('主管审批（需另一位主管）');                                   // 自己复核的
    expect(sup.findAll('button').filter((b) => b.text() === '退回业务')).toHaveLength(2);
    sup.unmount();
    const admin = mountView(UserRole.ADMIN, 1);
    await vi.waitFor(() => expect(admin.text()).toContain('RC-002'));
    expect(admin.findAll('button').filter((b) => b.text() === '主管审批')).toHaveLength(0);
    expect(admin.text()).toContain('主管审批（需主管）');
  });

  it('#178 业务复核弹窗：没动扣款就不提交扣款；加了扣款就整组带上', async () => {
    mockList.mockResolvedValue({ data: [makeItem({ id: 56, status: 'PENDING', created_by: 8, type: 'CONTRACT' })], total: 1 });
    mockGet.mockResolvedValue({ data: { id: 56, type: 'CONTRACT', shipments: [{ amount: '344292.0000' }], expenseItems: [] } });
    const wrapper: any = mountView(UserRole.BUSINESS, 8);
    await vi.waitFor(() => expect(wrapper.text()).toContain('RC-2024-001'));
    const st = wrapper.vm.$.setupState;
    await st.openReview({ id: 56, status: 'PENDING', type: 'CONTRACT', created_by: 8 });
    await st.submitReview();
    expect(mockReview).toHaveBeenLastCalledWith(56, undefined);
    await st.openReview({ id: 56, status: 'PENDING', type: 'CONTRACT', created_by: 8 });
    expect(st.reviewGoods).toBe(344292);
    st.reviewDeductions.push({ reason: '次品退货', amount: -2292.5, style_no: '', attach_url: '' });
    await st.submitReview();
    expect(mockReview).toHaveBeenLastCalledWith(56, [{ reason: '次品退货', amount: -2292.5, style_no: undefined, attach_url: undefined }]);
  });

  it('#234 业务复核可填写备注并提交、详情回显、主管审批遇超发自动预填业务复核备注', async () => {
    mockList.mockResolvedValue({
      data: [makeItem({ id: 116, reconcile_no: 'DZ-MNA263M522-002', status: 'PENDING', created_by: 8, type: 'CONTRACT' })],
      total: 1,
    });
    mockGet.mockResolvedValue({
      data: {
        id: 116, reconcile_no: 'DZ-MNA263M522-002', status: 'PENDING', type: 'CONTRACT', created_by: 8,
        review_remark: '发货超合同数', business_remark: '', shipments: [{ amount: '77718.70' }], expenseItems: [],
      },
    });
    const wrapper: any = mountView(UserRole.BUSINESS, 8);
    await vi.waitFor(() => expect(wrapper.text()).toContain('DZ-MNA263M522-002'));
    const st = wrapper.vm.$.setupState;
    await st.openReview({ id: 116, status: 'PENDING', type: 'CONTRACT', created_by: 8 });
    st.reviewBusinessRemark = '  客人临时加单 30 件，已确认按实发结算  ';
    await st.submitReview();
    expect(mockReview).toHaveBeenLastCalledWith(116, undefined, '客人临时加单 30 件，已确认按实发结算');
    wrapper.unmount();

    // 主管查看详情 & 审批遇 OVER_SHIP 自动带上业务复核备注预填
    mockList.mockResolvedValue({
      data: [makeItem({ id: 116, reconcile_no: 'DZ-MNA263M522-002', status: 'REVIEWED', reviewed_by: 8, business_remark: '客人临时加单 30 件' })],
      total: 1,
    });
    mockGet.mockResolvedValue({
      data: {
        id: 116, reconcile_no: 'DZ-MNA263M522-002', status: 'REVIEWED', type: 'CONTRACT', total_amount: '77718.70',
        reviewed_by: 8, reviewed_by_name: 'Grace', business_remark: '客人临时加单 30 件', shipments: [], expenseItems: [],
      },
    });
    mockConfirm
      .mockRejectedValueOnce({ response: { data: { msg: 'OVER_SHIP:累计实发 530 超过合同量 500' } } })
      .mockResolvedValueOnce({});
    const promptSpy = vi.spyOn(ElMessageBox, 'prompt').mockResolvedValue({ value: '客人临时加单 30 件' } as any);
    const sup: any = mountView(UserRole.SUPERVISOR, 5);
    try {
      await vi.waitFor(() => expect(sup.text()).toContain('DZ-MNA263M522-002'));
      const supSt = sup.vm.$.setupState;
      await supSt.viewDetail({ id: 116 });
      await sup.vm.$nextTick();
      expect(sup.text()).toContain('客人临时加单 30 件');

      await supSt.doConfirm({ id: 116, business_remark: '客人临时加单 30 件' });
      expect(promptSpy).toHaveBeenCalledWith(
        expect.stringContaining('业务复核备注：客人临时加单 30 件'),
        '超发确认放行',
        expect.objectContaining({ inputValue: '客人临时加单 30 件' }),
      );
      expect(mockConfirm).toHaveBeenLastCalledWith(116, '客人临时加单 30 件');
    } finally {
      promptSpy.mockRestore();
      sup.unmount();
    }
  });

  it.each([UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE])('%s 可删除草稿、退回单一合同的已确认对账', async (role) => {
    const rows = [
      makeItem({ id: 1, status: 'DRAFT' }),
      makeItem({ id: 2, status: 'CONFIRMED', contract_id: 10 }),
      makeItem({ id: 3, status: 'CONFIRMED', contract_id: 10, invoice_group: 'G1' }),
      makeItem({ id: 4, status: 'PAID', contract_id: 10 }),
      makeItem({ id: 5, status: 'CONFIRMED', type: 'NO_CONTRACT' }),
    ];
    mockList.mockResolvedValue({ data: rows, total: rows.length });
    const wrapper = mountView(role);
    await vi.waitFor(() => expect(wrapper.text()).toContain('RC-2024-001'));
    const buttons = wrapper.findAll('button');
    expect(buttons.filter(b => b.text() === '删除')).toHaveLength(1);
    const returnButtons = buttons.filter(b => b.text() === '退回合同');
    expect(returnButtons).toHaveLength(1);
    await returnButtons[0].trigger('click');
    const state = (wrapper.vm as any).$.setupState;
    expect(state.returnVisible).toBe(true);
    await state.submitReturn();
    expect(mockReturnContract).not.toHaveBeenCalled();
    state.returnReason = '  数量错误  ';
    await state.submitReturn();
    expect(mockReturnContract).toHaveBeenCalledWith(2, '数量错误', false);
  });

  it.each([UserRole.BUSINESS, UserRole.FINANCE])('%s 缺岗位或对账菜单时不能删除或退回合同', async (role) => {
    mockList.mockResolvedValue({ data: [makeItem(), makeItem({ id: 2, status: 'CONFIRMED', contract_id: 10 })], total: 2 });
    const wrapper = mountView(role);
    if (role === UserRole.FINANCE) {
      useAuthStore().setAuth({ access_token: 'tok', role, real_name: '财务', menu_keys: ['payments'] });
    }
    await vi.waitFor(() => expect(wrapper.text()).toContain('RC-2024-001'));
    expect(wrapper.findAll('button').filter(b => ['删除', '退回合同'].includes(b.text()))).toHaveLength(0);
  });

  it('hides "删除" button for CONFIRMED row even as ADMIN', async () => {
    mockList.mockResolvedValue({ data: [makeItem({ status: 'CONFIRMED' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('RC-2024-001'));

    const btn = wrapper.findAll('button').find((b) => b.text() === '删除');
    expect(btn).toBeUndefined();
  });

  // ─────────────────────────────────────── 详情 → calls reconciliationApi.get
  it('clicking "详情" calls reconciliationApi.get with the row id', async () => {
    const item = makeItem({ id: 42 });
    mockList.mockResolvedValue({ data: [item], total: 1 });
    mockGet.mockResolvedValue({ reconcile_no: 'RC-042', status: 'DRAFT', shipments: [] });

    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('RC-2024-001'));

    const detailBtn = wrapper.findAll('button').find((b) => b.text() === '详情');
    expect(detailBtn).toBeTruthy();

    await detailBtn!.trigger('click');
    await vi.waitFor(() => expect(mockGet).toHaveBeenCalledWith(42));
  });

  // ──────────────────────────────────────────────────────── search form
  it('clicking 搜索 re-calls list', async () => {
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockList).toHaveBeenCalledTimes(1));

    const searchBtn = wrapper.findAll('button').find((b) => b.text().trim() === '搜索');
    await searchBtn!.trigger('click');
    await vi.waitFor(() => expect(mockList).toHaveBeenCalledTimes(2));
  });

  it('clicking 重置 re-calls list', async () => {
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockList).toHaveBeenCalledTimes(1));

    const resetBtn = wrapper.findAll('button').find((b) => b.text().trim() === '重置');
    await resetBtn!.trigger('click');
    await vi.waitFor(() => expect(mockList).toHaveBeenCalledTimes(2));
  });

  // ─────────────────────────────────────────────────────── pagination
  it('renders pagination total when data is loaded', async () => {
    mockList.mockResolvedValue({ data: [makeItem()], total: 50 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('50'));
    expect(wrapper.find('.el-pagination-stub').exists()).toBe(true);
  });

  // ─────────────────────── 单据间快速跳转：/reconciliations/:id/view 自动开详情
  it('从别的单据跳来(:id/view)时自动拉取并打开该对账单详情', async () => {
    mockRoute.params = { id: '5' };
    mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockGet).toHaveBeenCalledWith(5));
  });

  it('待复核提醒可在当前页以外打开、关闭后重开，再经本人确认提交并刷新详情和列表', async () => {
    mockRoute.params = { id: '56' };
    const pending = makeItem({ id: 56, created_by: '8', status: 'PENDING' });
    mockGet.mockResolvedValue({ data: pending });
    const wrapper = mountView(UserRole.BUSINESS, 8);
    const button = (label: string) => wrapper.findAll('.el-dialog-stub button').find(b => b.text() === label);
    await flushPromises();
    expect(button('业务复核')).toBeTruthy();
    await button('关闭')!.trigger('click');
    window.dispatchEvent(new CustomEvent('i9:open-approval-detail', { detail: 57 }));
    await flushPromises();
    expect(button('业务复核')).toBeUndefined();
    window.dispatchEvent(new CustomEvent('i9:open-approval-detail', { detail: '56' }));
    await flushPromises();
    await button('业务复核')!.trigger('click');
    await flushPromises();
    expect(mockReview).not.toHaveBeenCalled();
    const reviewed = { ...pending, status: 'REVIEWED', reviewed_by: 8 };
    mockGet.mockResolvedValue({ data: reviewed });
    mockList.mockResolvedValue({ data: [reviewed], total: 1 });
    await button('复核通过，交主管审批')!.trigger('click');
    await flushPromises();
    expect(mockReview).toHaveBeenCalledTimes(1);
    expect(mockReview).toHaveBeenCalledWith(56, undefined);
    expect(mockList).toHaveBeenCalledTimes(2);
    expect(wrapper.get('.el-dialog-stub').text()).toContain('待主管审批');
    expect(button('业务复核')).toBeUndefined();
    expect(button('主管审批')).toBeUndefined();
  });

  it.each([
    { role: UserRole.BUSINESS, user: 9 },
    { role: UserRole.FINANCE, user: 8 },
  ])('详情复核入口排除非归属业务员及无复核权限的角色 $role', async ({ role, user }) => {
    mockRoute.params = { id: '56' };
    mockGet.mockResolvedValue({ data: makeItem({ id: 56, created_by: 8, status: 'PENDING' }) });
    const wrapper = mountView(role, user);
    await flushPromises();
    expect(wrapper.get('.el-dialog-stub').text()).toContain('待业务复核');
    expect(wrapper.findAll('button').some(b => b.text() === '业务复核')).toBe(false);
  });

  it('打开复核时如已由其他人处理，刷新原详情和待办，不再允许提交', async () => {
    mockRoute.params = { id: '56' };
    const pending = makeItem({ id: 56, created_by: 8, status: 'PENDING' });
    mockGet.mockResolvedValueOnce({ data: pending }).mockResolvedValue({ data: { ...pending, status: 'REVIEWED' } });
    const wrapper = mountView(UserRole.BUSINESS, 8);
    await flushPromises();
    const refresh = vi.fn();
    window.addEventListener('i9:reconciliation-approval-changed', refresh, { once: true });
    await wrapper.findAll('button').find(b => b.text() === '业务复核')!.trigger('click');
    await flushPromises();
    expect(wrapper.get('.el-dialog-stub').text()).toContain('待主管审批');
    expect(wrapper.findAll('.el-dialog-stub')).toHaveLength(1);
    expect(refresh).toHaveBeenCalledOnce();
    expect(mockReview).not.toHaveBeenCalled();
  });

  it('复核明细未加载时禁止提交，取消后换单不接受前一单的迟到响应', async () => {
    const first = makeItem({ id: 56, created_by: 8, status: 'PENDING' });
    const second = { ...first, id: 57 };
    let finish!: (response: unknown) => void;
    mockGet.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValue({ data: { ...second, shipments: [{ amount: 200 }] } });
    const wrapper = mountView(UserRole.BUSINESS, 8);
    const state = (wrapper.vm as any).$.setupState;
    const pending = state.openReview(first);
    await flushPromises();
    await state.submitReview();
    expect(mockReview).not.toHaveBeenCalled();
    await wrapper.findAll('button').find(b => b.text() === '取消')!.trigger('click');
    await state.openReview(second);
    finish({ data: { ...first, shipments: [{ amount: 100 }] } });
    await pending;
    expect(state.reviewGoods).toBe(200);
    await state.submitReview();
    expect(mockReview).toHaveBeenCalledWith(57, undefined);
  });

  it('直接进列表(无 :id)时不拉详情', async () => {
    mockRoute.params = {};
    mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockList).toHaveBeenCalled());
    expect(mockGet).not.toHaveBeenCalled();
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

  it('B156 版师看不到草稿的「修改」按钮（后端限 ADMIN/主管/财务/业务，点了必 403）', async () => {
    mockList.mockResolvedValue({ data: [makeItem({ status: 'DRAFT' })], total: 1 });
    const wrapper = mountView(UserRole.PATTERNMAKER);
    await vi.waitFor(() => expect(wrapper.text()).toContain('RC-2024-001'));
    expect(wrapper.findAll('button').find((b) => b.text() === '修改')).toBeUndefined();
  });

  it('B156 业务/财务/管理员仍能看到「修改」', async () => {
    mockList.mockResolvedValue({ data: [makeItem({ status: 'DRAFT' })], total: 1 });
    for (const role of [UserRole.ADMIN, UserRole.FINANCE, UserRole.BUSINESS]) {
      const wrapper = mountView(role);
      await vi.waitFor(() => expect(wrapper.text()).toContain('RC-2024-001'));
      expect(wrapper.findAll('button').find((b) => b.text() === '修改')).toBeTruthy();
    }
  });

  it('B028 工时对账候选样衣分页拉全，不是只取最近 100 条', async () => {
    // 289 件已对账样衣（生产实况）：第 101 条起的老样衣原来永远进不了候选池
    const page1 = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, sample_no: `S-${i + 1}`, labor_amount: 10, patternmaker_id: 1 }));
    const page2 = Array.from({ length: 100 }, (_, i) => ({ id: i + 101, sample_no: `S-${i + 101}`, labor_amount: 10, patternmaker_id: 1 }));
    const page3 = Array.from({ length: 89 }, (_, i) => ({ id: i + 201, sample_no: `S-${i + 201}`, labor_amount: 10, patternmaker_id: 1 }));
    mockSampleList.mockImplementation(async (p: any) => ({ data: [page1, page2, page3][p.page - 1] ?? [], total: 289 }));

    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockList).toHaveBeenCalled());
    await wrapper.findAll('button').find((b) => b.text().includes('生成工时对账'))!.trigger('click');
    await vi.waitFor(() => expect(mockSampleList).toHaveBeenCalledTimes(3));

    expect(mockSampleList).toHaveBeenNthCalledWith(1, expect.objectContaining({ status: 'RECONCILED', page: 1, size: 100 }));
    expect(mockSampleList).toHaveBeenNthCalledWith(3, expect.objectContaining({ page: 3 }));
    expect((wrapper.vm as any).laborSamples).toHaveLength(289);
  });

  it('B028 一页就拉完时不多打一次请求', async () => {
    mockSampleList.mockResolvedValue({ data: [{ id: 1, sample_no: 'S-1', labor_amount: 5, patternmaker_id: 1 }], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockList).toHaveBeenCalled());
    await wrapper.findAll('button').find((b) => b.text().includes('生成工时对账'))!.trigger('click');
    await vi.waitFor(() => expect(mockSampleList).toHaveBeenCalledTimes(1));
  });

  it('B028 候选样衣拉失败时说一声，不是给一张空表让人以为没样衣', async () => {
    mockSampleList.mockRejectedValue(new Error('samples down'));
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockList).toHaveBeenCalled());
    await wrapper.findAll('button').find((b) => b.text().includes('生成工时对账'))!.trigger('click');
    await vi.waitFor(() => expect(ElMessage.error).toHaveBeenCalledWith(expect.stringContaining('候选样衣加载失败')));
  });

  it('B110 「提交审批」连点两次只发一次请求', async () => {
    let release!: (v: unknown) => void;
    mockSubmit.mockImplementation(() => new Promise((res) => { release = res; }));
    mockList.mockResolvedValue({ data: [makeItem({ id: 3, status: 'DRAFT' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('RC-2024-001'));

    const btn = wrapper.findAll('button').find((b) => b.text() === '提交审批')!;
    await btn.trigger('click');
    await btn.trigger('click');
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    release({});
  });

  it('B110 「主管审批」连点两次只发一次请求', async () => {
    let release!: (v: unknown) => void;
    mockConfirm.mockImplementation(() => new Promise((res) => { release = res; }));
    mockList.mockResolvedValue({ data: [makeItem({ id: 4, status: 'REVIEWED', reviewed_by: 8 })], total: 1 });
    const wrapper = mountView(UserRole.SUPERVISOR, 2);
    await vi.waitFor(() => expect(wrapper.text()).toContain('RC-2024-001'));

    const btn = wrapper.findAll('button').find((b) => b.text() === '主管审批')!;
    await btn.trigger('click');
    await btn.trigger('click');
    expect(mockConfirm).toHaveBeenCalledTimes(1);
    release({});
  });

  it('MenuAccess 无 payments 菜单时详情不反查付款申请（查了必 403，红字会糊在详情弹框上）', async () => {
    mockList.mockResolvedValue({ data: [makeItem({ id: 42 })], total: 1 });
    mockGet.mockResolvedValue({ reconcile_no: 'RC-042', status: 'DRAFT', shipments: [] });
    const wrapper = mountView(UserRole.SHIPPING); // 船务默认菜单没有 payments
    await vi.waitFor(() => expect(wrapper.text()).toContain('RC-2024-001'));

    await wrapper.findAll('button').find((b) => b.text() === '详情')!.trigger('click');
    await vi.waitFor(() => expect(mockGet).toHaveBeenCalledWith(42));
    await new Promise((r) => setTimeout(r, 0));
    expect(mockPRListForLinks).not.toHaveBeenCalled();
  });

  it('MenuAccess 有 payments 菜单时照常反查关联付款申请', async () => {
    mockList.mockResolvedValue({ data: [makeItem({ id: 42 })], total: 1 });
    mockGet.mockResolvedValue({ reconcile_no: 'RC-042', status: 'DRAFT', shipments: [] });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('RC-2024-001'));

    await wrapper.findAll('button').find((b) => b.text() === '详情')!.trigger('click');
    await vi.waitFor(() => expect(mockPRListForLinks).toHaveBeenCalledWith(
      expect.objectContaining({ reconcile_id: 42 }),
    ));
  });
});

// ── 2026-10-22 #171 YSM「对账中不能按照业务筛选么」 ──
describe('#171 对账单按业务筛', () => {
  beforeEach(() => {
    mockList.mockReset().mockResolvedValue({ data: [], total: 0 });
    mockSampleList.mockResolvedValue({ data: [], total: 0 });
    mockOwners.mockReset().mockResolvedValue({ data: [{ id: 6, name: '金小涵' }, { id: 9, name: '姚霜梅' }] });
    localStorage.clear(); // 筛选条件会被 listState 记住，别串到下一条
  });

  it('进页面拉业务选项；选了按业务查（回第 1 页），可与状态一起用；重置清掉', async () => {
    const w: any = mountView(UserRole.BUSINESS);
    await flushPromises();
    expect(mockOwners).toHaveBeenCalledTimes(1);
    const st = w.vm.$.setupState;
    expect(st.owners).toEqual([{ id: 6, name: '金小涵' }, { id: 9, name: '姚霜梅' }]);
    st.query.page = 3;
    st.query.status = 'PENDING';
    st.query.created_by = 9;
    st.search();
    await flushPromises();
    expect(mockList).toHaveBeenLastCalledWith(expect.objectContaining({ created_by: 9, status: 'PENDING', page: 1 }));
    st.reset();
    await flushPromises();
    expect(mockList.mock.calls.at(-1)[0].created_by).toBeUndefined();
  });

  it('选项拉不到：下拉空着，列表照常', async () => {
    mockOwners.mockRejectedValueOnce(new Error('403'));
    const w: any = mountView(UserRole.BUSINESS);
    await flushPromises();
    expect(w.vm.$.setupState.owners).toEqual([]);
    expect(mockList).toHaveBeenCalled();
  });

  it('检索区有「业务」下拉', async () => {
    const w: any = mountView(UserRole.BUSINESS);
    await flushPromises();
    expect(w.findAll('.el-form-item__label').map((l: any) => l.text())).toContain('业务');
  });
});

describe('对账单详情 · 合同数量与发货数量对照', () => {
  beforeEach(() => {
    mockList.mockReset().mockResolvedValue({ data: [], total: 0 });
    mockGet.mockReset();
    mockSampleList.mockResolvedValue({ data: [], total: 0 });
    mockOwners.mockResolvedValue({ data: [] });
    localStorage.clear();
  });

  it('出货明细展示「合同数量」与「发货数量」，去除多余尾零并在超发时给出提示', async () => {
    mockRoute.params = { id: '303' };
    mockGet.mockResolvedValue({
      data: makeItem({
        id: 303,
        reconcile_no: 'DZ-I27.115.08538-001',
        contract_id: 10,
        contract_no: 'HT-20261216-004',
        contract_qty: 2000,
        total_amount: '6720.00',
        shipments: [{
          shipment_id: 303,
          contract_id: 10,
          contract_no: 'HT-20261216-004',
          style_no: 'I27.115.08538',
          item_name: 'FH-I27.115.08538-002',
          snapshot_unit_price: '3.2000',
          contract_qty: '2000.0000',
          qty: '2100.0000',
          amount: '6720.0000',
          items: [
            { item_name: '主面料', unit_price: '3.2000', contract_qty: '2000.0000', qty: '2100.0000', amount: '6720.0000' },
          ],
        }],
      }),
    });

    const w: any = mountView(UserRole.ADMIN);
    await flushPromises();
    const dlg = w.get('.el-dialog-stub');
    const colLabels = dlg.findAllComponents({ name: 'ElTableColumn' }).map((c: any) => c.props('label'));
    expect(colLabels).toContain('合同数量');
    expect(colLabels).toContain('发货数量');
    const dlgText = dlg.text();
    expect(dlgText).toContain('本次发货合计 2100');
    expect(dlgText).toContain('合同数量 2000');
    expect(dlgText).toContain('超发 +100');
    expect(dlgText).not.toContain('2100.0000');
    const st = w.vm.$.setupState;
    expect(st.fmtQty('2100.0000')).toBe('2100');
    expect(st.fmtQty('12.5000')).toBe('12.5');
    expect(st.fmtQty(null)).toBe('—');
    expect(st.shipmentDetailRows).toHaveLength(2);
    expect(st.shipmentDetailRows[1].contract_qty).toBe('2000.0000');
    expect(st.isOverContractQty(st.shipmentDetailRows[0])).toBe(true);
  });
});
