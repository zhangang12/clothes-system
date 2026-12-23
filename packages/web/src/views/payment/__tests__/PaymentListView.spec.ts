import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ElementPlus, { ElMessage, ElMessageBox } from 'element-plus';
import PaymentListView from '../PaymentListView.vue';
import { paymentStubs } from '@/test-utils/el-stubs';
import { useAuthStore } from '@/stores/auth';
import { companyOptions } from '@/utils/companyScope';
import { UserRole } from '@i9/types';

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

vi.mock('@/api/factory', () => ({ factoryApi: { select: vi.fn().mockResolvedValue({ data: [] }) } }));
const mockContractSearch = vi.fn().mockResolvedValue({ data: [] });
vi.mock('@/api/contract', () => ({ contractApi: { search: (...a: any[]) => mockContractSearch(...a), byStyle: vi.fn().mockResolvedValue({ data: [] }) } }));

// ── API mocks ────────────────────────────────────────────────────────────────
const mockPrepayList = vi.fn();
const mockPrepayGetBalance = vi.fn();
// 需求 2（2026-12-09）：预付款余额拆解（横幅文案 + 明细浮层）。默认不设置返回 → 组件降级走 getBalance，
// 既有用例保持原口径；新用例需要拆解时再 mockResolvedValue。
const mockPrepayBalanceBreakdown = vi.fn();
const mockPrepayCreate = vi.fn();
const mockPrepayUpdate = vi.fn();
const mockPrepayRemove = vi.fn();
const mockContractBalances = vi.fn();
const mockConfirmAllocations = vi.fn();
const mockPrepayAttachInvoice = vi.fn(); // 2026-10-19 #170

const mockPRList = vi.fn();
const mockPRCreate = vi.fn();
const mockPRUpdate = vi.fn();
const mockOffsetOptions = vi.fn().mockResolvedValue({data:{items:[],plan:'[]'}});
const mockPRSubmit = vi.fn();
const mockPRApprove = vi.fn();
const mockPRReject = vi.fn();
const mockPRMarkPaid = vi.fn();
const mockPRAddRecord = vi.fn();
const mockPRGetRecords = vi.fn().mockResolvedValue({ data: [] });
const mockPRRemove = vi.fn();
const mockPRVoid = vi.fn().mockResolvedValue({});
const mockPRLinkContract = vi.fn().mockResolvedValue({ data: { contract_no: 'HT-20260916-007' } });
const mockPRGetDetail = vi.fn();
const mockPRAttachInvoice = vi.fn().mockResolvedValue({ data: {} });
// 2026-10 #157 明细行
const mockPRAppendLine = vi.fn().mockResolvedValue({ data: {} });
const mockPRWithdrawLine = vi.fn().mockResolvedValue({});
const mockPRAttachLineInvoice = vi.fn().mockResolvedValue({ data: {} });
const mockPRClose = vi.fn().mockResolvedValue({ data: {} });
const mockPRPayableRecs = vi.fn().mockResolvedValue({ data: [] });
// 2026-10 #160 已批准未付清的用预付冲抵
const mockPROffsetPrepay = vi.fn();
// 2026-10-12 #166 业务传水单即付清
const mockPRAttachSlip = vi.fn();
// 2026-10-14 #167 申请人筛选
const mockPRApplicants = vi.fn().mockResolvedValue({ data: [] });
// #214 水单 OCR：上传走 /uploads，识别走 POST /payments/ocr-slip
const mockSlipUpload = vi.fn();
const mockSlipOcr = vi.fn();

vi.mock('@/api/upload', () => ({
  uploadApi: { upload: (...a: any[]) => mockSlipUpload(...a) },
  uploadErrMsg: (_e: any, fallback = '上传失败') => fallback,
}));

vi.mock('@/api/payment', () => ({
  paymentSlipApi: { ocr: (...a: any[]) => mockSlipOcr(...a) },
  prepaymentApi: {
    list: (...a: any[]) => mockPrepayList(...a),
    contractBalances: (...a: any[]) => mockContractBalances(...a),
    confirmAllocations: (...a: any[]) => mockConfirmAllocations(...a),
    getBalance: (...a: any[]) => mockPrepayGetBalance(...a),
    getBalanceBreakdown: (...a: any[]) => mockPrepayBalanceBreakdown(...a),
    create: (...a: any[]) => mockPrepayCreate(...a),
    update: (...a: any[]) => mockPrepayUpdate(...a),
    remove: (...a: any[]) => mockPrepayRemove(...a),
    attachSlip: vi.fn(),
    attachStatement: vi.fn(),
    attachInvoice: (...a: any[]) => mockPrepayAttachInvoice(...a),
  },
  paymentRequestApi: {
    list: (...a: any[]) => mockPRList(...a),
    create: (...a: any[]) => mockPRCreate(...a),
    update: (...a: any[]) => mockPRUpdate(...a),
    attachSlip: (...a: any[]) => mockPRAttachSlip(...a),
    applicants: (...a: any[]) => mockPRApplicants(...a),
    offsetOptions: (...a:any[])=>mockOffsetOptions(...a),
    submit: (...a: any[]) => mockPRSubmit(...a),
    approve: (...a: any[]) => mockPRApprove(...a),
    reject: (...a: any[]) => mockPRReject(...a),
    markPaid: (...a: any[]) => mockPRMarkPaid(...a),
    addRecord: (...a: any[]) => mockPRAddRecord(...a),
    getRecords: (...a: any[]) => mockPRGetRecords(...a),
    remove: (...a: any[]) => mockPRRemove(...a),
    voidRequest: (...a: any[]) => mockPRVoid(...a),
    linkContract: (...a: any[]) => mockPRLinkContract(...a),
    getDetail: (...a: any[]) => mockPRGetDetail(...a),
    attachInvoice: (...a: any[]) => mockPRAttachInvoice(...a),
    appendLine: (...a: any[]) => mockPRAppendLine(...a),
    withdrawLine: (...a: any[]) => mockPRWithdrawLine(...a),
    attachLineInvoice: (...a: any[]) => mockPRAttachLineInvoice(...a),
    close: (...a: any[]) => mockPRClose(...a),
    payableReconciliations: (...a: any[]) => mockPRPayableRecs(...a),
    offsetPrepay: (...a: any[]) => mockPROffsetPrepay(...a),
  },
}));

// 导出走真实排版会去解 Blob，这里只关心「有没有导出」，把出口打桩；
// payableOf 是被测口径（B146），保留真实实现
const mockExportPR = vi.fn();
vi.mock('@/utils/paymentExcel', async (orig) => ({
  ...(await orig<typeof import('@/utils/paymentExcel')>()),
  exportPaymentRequestExcel: (...a: any[]) => mockExportPR(...a),
  exportPrepaymentExcel: vi.fn(),
}));

// 敏感附件签名（B027）：如实模拟「private/ 才加令牌」
const mockSignedUrl = vi.fn(async (u: string) => (u.includes('private') ? `${u}&t=tok` : u));
vi.mock('@/utils/secureFile', () => ({
  signedUrl: (u: string) => mockSignedUrl(u),
  openFile: vi.fn(),
  isPrivateFile: (u: string) => u.includes('private'),
}));

// ── ElMessage spy ──────────────────────────────────────────────────────────
// The view imports ElMessage directly from 'element-plus'. vi.stubGlobal won't
// intercept module-level bindings, so we spy on the real ElMessage object.
const ElMessageMock = {
  success: vi.spyOn(ElMessage, 'success').mockImplementation(() => ({ id: '' } as any)),
  error: vi.spyOn(ElMessage, 'error').mockImplementation(() => ({ id: '' } as any)),
  warning: vi.spyOn(ElMessage, 'warning').mockImplementation(() => ({ id: '' } as any)),
  info: vi.spyOn(ElMessage, 'info').mockImplementation(() => ({ id: '' } as any)),
};

// ── Fixtures ─────────────────────────────────────────────────────────────────
const makePrepay = (overrides: Record<string, unknown> = {}) => ({
  id: 1,
  factory_id: 10,
  contract_id: null,
  amount: '5000.00',
  used_amount: '1000.00',
  balance: '4000.00',
  pay_date: '2024-01-15',
  remark: '',
  created_at: '2024-01-01',
  ...overrides,
});

const makePR = (overrides: Record<string, unknown> = {}) => ({
  id: 1,
  pr_no: 'PR-2024-001',
  type: 'CONTRACT',
  factory_id: 10,
  amount: '3000.00',
  prepay_offset: '0.00',
  actual_pay: null,
  approval_status: 'DRAFT',
  ...overrides,
});

function mountView(role: UserRole, menuKeys?: string[]) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const auth = useAuthStore();
  auth.setAuth({ access_token: 'tok', role, real_name: '测试用户', menu_keys: menuKeys });

  return mount(PaymentListView, {
    global: {
      plugins: [pinia, ElementPlus],
      stubs: paymentStubs,
    },
  });
}

// 带 sub 的假令牌：前端按 sub 认「本人」（#152 删除按钮只给本人草稿）
const tokenFor = (sub: number) => `h.${btoa(JSON.stringify({ sub })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')}.s`;
function mountViewAs(role: UserRole, sub: number) {
  const pinia = createPinia();
  setActivePinia(pinia);
  useAuthStore().setAuth({ access_token: tokenFor(sub), role, real_name: '测试用户' });
  return mount(PaymentListView, { global: { plugins: [pinia, ElementPlus], stubs: paymentStubs } });
}

describe('#151 / #152 / #155 付款申请：详情、删除草稿、补传发票（2026-09-24 YSM）', () => {
  beforeEach(() => {
    mockPrepayList.mockResolvedValue({ data: [], total: 0 });
    mockPrepayGetBalance.mockResolvedValue(0);
    mockPRRemove.mockClear(); mockPRGetDetail.mockReset(); mockPRAttachInvoice.mockClear();
  });

  it('#152 删除：业务只在自己建的草稿上看得到；财务看得到所有草稿；已提交的谁都没有', async () => {
    mockPRList.mockResolvedValue({ data: [
      makePR({ id: 1, pr_no: 'PR-MINE', created_by: '42' }),
      makePR({ id: 2, pr_no: 'PR-OTHER', created_by: '7' }),
      makePR({ id: 3, pr_no: 'PR-SENT', created_by: '42', approval_status: 'PENDING' }),
    ], total: 3 });
    const biz = mountViewAs(UserRole.BUSINESS, 42);
    await vi.waitFor(() => expect(biz.text()).toContain('PR-OTHER'));
    const del = biz.findAll('button').filter((b) => b.text() === '删除');
    expect(del).toHaveLength(1);
    const confirm = vi.spyOn(ElMessageBox, 'confirm');
    confirm.mockRejectedValueOnce('cancel');
    await del[0].trigger('click');
    await flushPromises();
    expect(mockPRRemove).not.toHaveBeenCalled();
    confirm.mockResolvedValueOnce('confirm' as Awaited<ReturnType<typeof ElMessageBox.confirm>>);
    await del[0].trigger('click');
    await flushPromises();
    expect(mockPRRemove).toHaveBeenCalledWith(1);
    const fin = mountViewAs(UserRole.FINANCE, 3);
    await vi.waitFor(() => expect(fin.text()).toContain('PR-OTHER'));
    expect(fin.findAll('button').filter((b) => b.text() === '删除')).toHaveLength(2);
  });

  it('#151 详情：点「详情」取详情接口，显示对账单号、经办人与付款记录', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ approval_status: 'PAID' })], total: 1 });
    mockPRGetDetail.mockResolvedValue({ data: {
      ...makePR({ approval_status: 'PAID', paid_total: '3000.00' }), reconcile_no: 'DZ-001', contract_no: 'HT-009',
      created_by_name: '姚霜梅', approved_by_name: '管理员', factory_name: '浙江点线面',
      records: [{ id: 1, pay_method: 'BANK', pay_date: '2026-09-20', amount: '3000.0000', remark: '首付' }],
    } });
    const w = mountViewAs(UserRole.BUSINESS, 42);
    await vi.waitFor(() => expect(w.text()).toContain('PR-2024-001'));
    await w.findAll('button').find((b) => b.text() === '详情')!.trigger('click');
    await vi.waitFor(() => expect(mockPRGetDetail).toHaveBeenCalledWith(1));
    await vi.waitFor(() => expect(w.text()).toContain('DZ-001'));
    for (const t of ['HT-009', '姚霜梅', '管理员', '浙江点线面', '首付']) expect(w.text()).toContain(t);
  });

  it('#155/#163 传发票：待审批/已批准/已付款的行有按钮（业务也有），保存只提交发票号与附件；草稿/已驳回没有', async () => {
    mockPRList.mockResolvedValue({ data: [
      makePR({ id: 5, pr_no: 'PR-OK', approval_status: 'APPROVED' }),
      makePR({ id: 6, pr_no: 'PR-WAIT', approval_status: 'PENDING' }),
      makePR({ id: 7, pr_no: 'PR-DRAFT', approval_status: 'DRAFT' }),
      makePR({ id: 8, pr_no: 'PR-REJ', approval_status: 'REJECTED' }),
    ], total: 4 });
    const w = mountViewAs(UserRole.BUSINESS, 42);
    await vi.waitFor(() => expect(w.text()).toContain('PR-REJ'));
    const btns = w.findAll('button').filter((b) => b.text() === '传发票');
    expect(btns).toHaveLength(2); // 10-01 #163：待审批也开放
    const targets: string[] = [];
    for (const b of btns) { await b.trigger('click'); targets.push((w.vm as any).prInvoiceTarget?.pr_no); }
    expect(targets.sort()).toEqual(['PR-OK', 'PR-WAIT']); // 草稿、已驳回的行没有
    await btns[0].trigger('click');
    const vm = w.vm as any;
    vm.prInvoiceForm.invoice_no = ' 26332000009 ';
    vm.prInvoiceForm.invoice_url = '/api/v1/uploads/file?p=misc/a.pdf';
    await vm.doAttachPRInvoice();
    expect(mockPRAttachInvoice).toHaveBeenCalledWith(5, { invoice_no: '26332000009', invoice_url: '/api/v1/uploads/file?p=misc/a.pdf' });
  });
});

describe('PaymentListView', () => {
  beforeEach(() => {
    mockPrepayList.mockResolvedValue({ data: [], total: 0 });
    mockPrepayGetBalance.mockResolvedValue(0);
    mockPRList.mockResolvedValue({ data: [], total: 0 });
    // Use mockClear (not mockReset) to preserve the spy implementation
    ElMessageMock.success.mockClear();
    ElMessageMock.warning.mockClear();
    ElMessageMock.error.mockClear();
    mockExportPR.mockClear();
    mockSignedUrl.mockClear();
    mockPRGetRecords.mockResolvedValue({ data: [] });
    mockPRSubmit.mockResolvedValue({});
    mockPRApprove.mockResolvedValue({});
    mockPRUpdate.mockResolvedValue({});
  });

  afterEach(() => {
    vi.clearAllMocks();
    // 用例会改 mockRoute，不复位会串味
    mockRoute.params = {};
    mockRoute.query = {};
  });

  // ─────────────────────────────────────── tabs render
  it('renders both "预付款管理" and "付款申请" tab labels', async () => {
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockPrepayList).toHaveBeenCalled());

    expect(wrapper.text()).toContain('预付款管理');
    expect(wrapper.text()).toContain('付款申请');
  });

  it('loads prepayment list on mount', async () => {
    mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockPrepayList).toHaveBeenCalledTimes(1));
  });

  it('loads payment-request list on mount', async () => {
    mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockPRList).toHaveBeenCalledTimes(1));
  });

  // ───────────────────────── prepayment tab — section always visible
  it('prepayment tab renders its section', async () => {
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockPrepayList).toHaveBeenCalled());
    // The prepayment tab section always renders a "创建预付款" button for ADMIN
    // and the pagination stub showing a total
    expect(
      wrapper.text().includes('创建预付款') ||
      wrapper.find('.el-pagination-stub').exists(),
    ).toBe(true);
  });

  it('renders prepayment rows', async () => {
    mockPrepayList.mockResolvedValue({ data: [makePrepay({ balance: '4000.00' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('4000.00'));
  });

  // ─────────────────── payment-request tab — action buttons per status
  it('shows "提交" button for DRAFT request (canEdit role)', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ approval_status: 'DRAFT' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));

    expect(wrapper.findAll('button').find((b) => b.text() === '提交')).toBeTruthy();
  });

  it('业务可提交本人草稿，其他申请人的草稿不给提交入口', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ id: 1, pr_no: 'PR-OWN', created_by: '42', approval_status: 'DRAFT' }),
      makePR({ id: 2, pr_no: 'PR-OTHER', created_by: 41, approval_status: 'DRAFT' })], total: 2 });
    const wrapper = mountViewAs(UserRole.BUSINESS, 42);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-OWN'));
    const submit = wrapper.findAll('button').filter(button => button.text() === '提交');
    expect(submit).toHaveLength(1);
    expect(wrapper.text()).toContain('提交（限经办人）');
    await submit[0].trigger('click');
    expect(mockPRSubmit).toHaveBeenCalledWith(1,expect.objectContaining({sources:[]}));
  });

  it('shows "批准" and "驳回" for PENDING request as ADMIN', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ approval_status: 'PENDING' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));

    expect(wrapper.findAll('button').find((b) => b.text() === '批准')).toBeTruthy();
    expect(wrapper.findAll('button').find((b) => b.text() === '驳回')).toBeTruthy();
  });

  it.each([UserRole.SUPERVISOR, UserRole.ADMIN, UserRole.FINANCE])('#204 %s 可核对单号并填写作废原因，已有实付、冲抵或水单的行无入口', async role => {
    mockPRList.mockResolvedValue({ data: [
      makePR({ approval_status: 'APPROVED' }),
      makePR({ id: 2, approval_status: 'APPROVED', paid_total: 2 }),
      makePR({ id: 3, approval_status: 'APPROVED', prepay_offset: 2 }),
      makePR({ id: 4, approval_status: 'APPROVED', slip_url: 'receipt.pdf' }),
      makePR({ id: 5, approval_status: 'VOIDED' }),
    ], total: 5 });
    const wrapper = mountView(role);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));
    const buttons = wrapper.findAll('button').filter(b => b.text() === '作废重复申请');
    expect(buttons).toHaveLength(1);
    const prompt = vi.spyOn(ElMessageBox, 'prompt').mockResolvedValue({ value: ' 保留正确原单 ', action: 'confirm' } as any);
    try {
      await buttons[0].trigger('click');
      await vi.waitFor(() => expect(mockPRVoid).toHaveBeenCalledWith(1, '保留正确原单'));
      expect(prompt.mock.calls[0][0]).toContain('PR-2024-001');
    } finally { prompt.mockRestore(); }
  });

  it('财务在详情中可作废，无付款管理菜单或业务员不可作废', async () => {
    const row = makePR({ approval_status: 'APPROVED' });
    mockPRList.mockResolvedValue({ data: [row], total: 1 });
    mockPRGetDetail.mockResolvedValue({ data: { ...row, records: [] } });
    for (const [role, menus, expected] of [
      [UserRole.FINANCE, ['payments'], 2],
      [UserRole.FINANCE, ['dashboard'], 0],
      [UserRole.BUSINESS, ['payments'], 0],
    ] as [UserRole, string[], number][]) {
      const wrapper = mountView(role, menus);
      await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));
      await wrapper.findAll('button').find(b => b.text() === '详情')!.trigger('click');
      await vi.waitFor(() => expect((wrapper.vm as any).prDetail?.id).toBe(1));
      expect(wrapper.findAll('button').filter(b => b.text() === '作废重复申请')).toHaveLength(expected);
      wrapper.unmount();
    }
  });

  // #159（2026-09-29 老板拍板 A）：财务也能批准/驳回（后端 approve/reject 一直是 ADMIN/FINANCE）；业务仍然不行
  it('#159 财务在待审批的申请上看得到「批准」「驳回」，点批准走审批接口；不再显示灰色「付款（待批准）」', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ approval_status: 'PENDING' })], total: 1 });
    mockPRApprove.mockResolvedValue({});
    const wrapper = mountView(UserRole.FINANCE);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));

    expect(wrapper.findAll('button').find((b) => b.text() === '驳回')).toBeTruthy();
    expect(wrapper.findAll('button').find((b) => b.text() === '付款（待批准）')).toBeUndefined();
    await wrapper.findAll('button').find((b) => b.text() === '批准')!.trigger('click');
    await vi.waitFor(() => expect(mockPRApprove).toHaveBeenCalledWith(1));
  });

  // 10-01：全额冲抵预付款、实付 0 的申请批准即已付——提示里说清楚，免得财务回头找「付款」按钮
  it('批准后后端回「已付款」（实付为 0）：提示说明已直接转已付款；普通批准仍只说「审批通过」', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ approval_status: 'PENDING' })], total: 1 });
    const wrapper = mountView(UserRole.FINANCE);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));
    const approveBtn = () => wrapper.findAll('button').find((b) => b.text() === '批准')!;

    mockPRApprove.mockResolvedValueOnce({ code: 0, data: { id: 1, approval_status: 'PAID' } });
    await approveBtn().trigger('click');
    await vi.waitFor(() => expect(ElMessageMock.success).toHaveBeenCalledWith(expect.stringContaining('已直接转为「已付款」')));

    ElMessageMock.success.mockClear();
    mockPRApprove.mockResolvedValueOnce({ code: 0, data: { id: 1, approval_status: 'APPROVED' } });
    await approveBtn().trigger('click');
    await vi.waitFor(() => expect(ElMessageMock.success).toHaveBeenCalledWith('审批通过'));
  });

  it('#159 业务在待审批的申请上仍然看不到「批准」「驳回」', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ approval_status: 'PENDING' })], total: 1 });
    const wrapper = mountView(UserRole.BUSINESS);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));
    expect(wrapper.findAll('button').find((b) => b.text() === '批准')).toBeUndefined();
    expect(wrapper.findAll('button').find((b) => b.text() === '驳回')).toBeUndefined();
  });

  it('shows "付款" for APPROVED request as ADMIN', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ approval_status: 'APPROVED' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));

    expect(wrapper.findAll('button').find((b) => b.text() === '付款')).toBeTruthy();
  });

  it('shows "付款" for APPROVED request as FINANCE', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ approval_status: 'APPROVED' })], total: 1 });
    const wrapper = mountView(UserRole.FINANCE);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));

    expect(wrapper.findAll('button').find((b) => b.text() === '付款')).toBeTruthy();
  });

  it('hides "付款" for APPROVED request as BUSINESS', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ approval_status: 'APPROVED' })], total: 1 });
    const wrapper = mountView(UserRole.BUSINESS);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));

    // 组件里的文案是「付款」不是「标记付款」；写错文案会让这条 toBeUndefined 恒真、等于没测
    expect(wrapper.findAll('button').find((b) => b.text() === '付款')).toBeUndefined();
  });

  // ── 建单入口的角色门（2026-08-04 反馈 #12）────────────────────────────
  // 后端 POST /payments/requests 是 @Roles(ADMIN, FINANCE, BUSINESS)，注释写明
  // 「业务可发起无合同付款」，而前端曾按 canEdit(仅 ADMIN/FINANCE) 关掉入口。
  it('BUSINESS 能看到「新建付款申请」——后端本就允许业务发起无合同付款', async () => {
    mockPRList.mockResolvedValue({ data: [makePR()], total: 1 });
    const wrapper = mountView(UserRole.BUSINESS);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));
    expect(wrapper.findAll('button').find((b) => b.text() === '新建付款申请')).toBeTruthy();
  });

  // 2026-08-22 用户拍板放开：后端 POST /payments/prepayments 已改为
  // @Roles(ADMIN, FINANCE, BUSINESS)。登记一笔预付是发起动作，钱要真花出去仍须走
  // 付款申请并被审批（冲抵发生在 approve 那一步），所以业务能登记、动不了钱。
  it('BUSINESS 能看到「创建预付款」——已与「新建付款申请」放到同一档', async () => {
    mockPRList.mockResolvedValue({ data: [makePR()], total: 1 });
    const wrapper = mountView(UserRole.BUSINESS);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));
    expect(wrapper.findAll('button').find((b) => b.text() === '创建预付款')).toBeTruthy();
  });

  it('版师看不到「创建预付款」——放开只到业务，别顺手放给所有能进这页的角色', async () => {
    mockPRList.mockResolvedValue({ data: [makePR()], total: 1 });
    const wrapper = mountView(UserRole.PATTERNMAKER);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));
    expect(wrapper.findAll('button').find((b) => b.text() === '创建预付款')).toBeUndefined();
  });

  it('shows no transition-action buttons for PAID request', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ approval_status: 'PAID' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));

    for (const text of ['提交', '批准', '驳回', '付款', '删除']) {   // 同上：文案是「付款」
      expect(wrapper.findAll('button').find((b) => b.text() === text)).toBeUndefined();
    }
  });

  // ─────────────────────── status labels
  it('shows "草稿" tag for DRAFT payment request', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ approval_status: 'DRAFT' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));
    expect(wrapper.text()).toContain('草稿');
  });

  it('shows "待审批" tag for PENDING payment request', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ approval_status: 'PENDING' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));
    expect(wrapper.text()).toContain('待审批');
  });

  it('shows "待付款" tag for APPROVED payment request', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ approval_status: 'APPROVED' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));
    expect(wrapper.text()).toContain('待付款');
  });

  it('shows "已驳回" tag for REJECTED payment request', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ approval_status: 'REJECTED' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));
    expect(wrapper.text()).toContain('已驳回');
  });

  it('shows "已付款" tag for PAID payment request', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ approval_status: 'PAID' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));
    expect(wrapper.text()).toContain('已付款');
  });

  // ─────────────────────── reject dialog
  it('opens reject dialog when "驳回" is clicked', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ approval_status: 'PENDING' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));

    const rejectBtn = wrapper.findAll('button').find((b) => b.text() === '驳回')!;
    await rejectBtn.trigger('click');
    await wrapper.vm.$nextTick();

    expect(wrapper.text()).toContain('驳回原因');
  });

  it('warns when reject dialog submitted without a reason', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ id: 5, approval_status: 'PENDING' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));

    await wrapper.findAll('button').find((b) => b.text() === '驳回')!.trigger('click');
    await wrapper.vm.$nextTick();

    // Submit without filling reason
    const confirmBtn = wrapper.findAll('button').find((b) => b.text() === '确认驳回')!;
    await confirmBtn.trigger('click');
    await wrapper.vm.$nextTick();

    expect(ElMessageMock.warning).toHaveBeenCalledWith('请填写驳回原因');
    expect(mockPRReject).not.toHaveBeenCalled();
  });

  it('calls paymentRequestApi.reject with the reason text', async () => {
    mockPRReject.mockResolvedValue({});
    mockPRList.mockResolvedValue({
      data: [makePR({ id: 5, approval_status: 'PENDING' })],
      total: 1,
    });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));

    await wrapper.findAll('button').find((b) => b.text() === '驳回')!.trigger('click');
    await wrapper.vm.$nextTick();

    // The reject dialog has a textarea for the reason
    const textarea = wrapper.find('textarea');
    await textarea.setValue('质量不合格');

    await wrapper.findAll('button').find((b) => b.text() === '确认驳回')!.trigger('click');
    await vi.waitFor(() => expect(mockPRReject).toHaveBeenCalledWith(5, '质量不合格'));
  });

  // ─────────────────────── 财务付款（分批 v1.1）
  it('opens installment-pay dialog with payable/paid/balance when 付款 clicked', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ approval_status: 'APPROVED', actual_pay: 5000, paid_total: 2000 })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));

    await wrapper.findAll('button').find((b) => b.text() === '付款')!.trigger('click');
    await vi.waitFor(() => expect(wrapper.text()).toContain('财务付款'));
    expect(wrapper.text()).toContain('应付总额');
    expect(wrapper.text()).toContain('未付余额');
    expect(mockPRGetRecords).toHaveBeenCalled(); // 打开即加载分批记录
  });

  it('submits installment record with default amount = balance', async () => {
    mockPRAddRecord.mockResolvedValue({ data: { balance: 0, paid_total: 5000, request: { approval_status: 'PAID' } } });
    mockPRList.mockResolvedValue({ data: [makePR({ id: 7, approval_status: 'APPROVED', actual_pay: 5000, paid_total: 3000 })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));

    await wrapper.findAll('button').find((b) => b.text() === '付款')!.trigger('click');
    await vi.waitFor(() => expect(wrapper.text()).toContain('财务付款'));

    await wrapper.findAll('button').find((b) => b.text().includes('确认付款'))!.trigger('click');
    await vi.waitFor(() => expect(mockPRAddRecord).toHaveBeenCalledWith(7, expect.objectContaining({
      amount: 2000, // 默认=未付余额 5000-3000
      pay_method: 'BANK',
    })));
  });

  it('shows history records table inside pay dialog', async () => {
    mockPRGetRecords.mockResolvedValueOnce({ data: [
      { id: 1, pay_method: 'BANK', pay_date: '2026-07-01', amount: 1000, slip_url: '', remark: '首批' },
    ] });
    mockPRList.mockResolvedValue({ data: [makePR({ approval_status: 'APPROVED', actual_pay: 5000, paid_total: 1000 })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));

    await wrapper.findAll('button').find((b) => b.text() === '付款')!.trigger('click');
    await vi.waitFor(() => expect(wrapper.text()).toContain('银行转账'));
    expect(wrapper.text()).toContain('首批');
  });

  // ────────────── 单据间快速跳转：对账单详情 →「付款申请」按来源对账单过滤
  it('带 reconcile_id 跳来时切到付款申请页签并按该对账单过滤', async () => {
    mockRoute.query = { tab: 'request', reconcile_id: '33' };
    mountView(UserRole.ADMIN);
    await vi.waitFor(() =>
      expect(mockPRList).toHaveBeenCalledWith(expect.objectContaining({ reconcile_id: 33 })),
    );
  });

  it('过滤生效时给出可见的来源提示（隐藏的过滤条件会让人以为查不到数据）', async () => {
    mockRoute.query = { reconcile_id: '33' };
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('仅显示对账单 #33 关联的付款申请'));
  });

  it('直接进付款页时不带 reconcile_id、不显示来源提示', async () => {
    mockRoute.query = {};
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockPRList).toHaveBeenCalled());
    expect(mockPRList).toHaveBeenCalledWith(expect.objectContaining({ reconcile_id: undefined }));
    expect(wrapper.text()).not.toContain('仅显示对账单');
  });

  // ══════════════════════════ 2026-09-20 审查修复回归 ══════════════════════════

  it('B107 点「搜索」时页码归 1（翻到第 3 页再搜会得到一张空表）', async () => {
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockPRList).toHaveBeenCalledTimes(1));
    const vm = wrapper.vm as any;
    vm.prQuery.page = 3;
    await wrapper.vm.$nextTick();

    const searchBtns = wrapper.findAll('button').filter((b) => b.text().trim() === '搜索');
    await searchBtns[searchBtns.length - 1].trigger('click'); // 付款申请页签那个
    await vi.waitFor(() => expect(mockPRList).toHaveBeenCalledTimes(2));
    expect(mockPRList).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 }));
    expect(vm.prQuery.page).toBe(1);
  });

  it('B107 预付款页签的搜索同样归 1', async () => {
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockPrepayList).toHaveBeenCalledTimes(1));
    const vm = wrapper.vm as any;
    vm.prepayQuery.page = 2;
    await wrapper.vm.$nextTick();

    const searchBtns = wrapper.findAll('button').filter((b) => b.text().trim() === '搜索');
    await searchBtns[0].trigger('click');
    await vi.waitFor(() => expect(mockPrepayList).toHaveBeenCalledTimes(2));
    expect(vm.prepayQuery.page).toBe(1);
  });

  it('B154 「重置」把四个日期筛选一起清掉（原来点了重置列表还是筛过的）', async () => {
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockPRList).toHaveBeenCalledTimes(1));
    const vm = wrapper.vm as any;
    Object.assign(vm.prQuery, {
      factory_id: 7, approval_status: 'PAID',
      due_start: '2026-09-01', due_end: '2026-09-30',
      paid_start: '2026-09-02', paid_end: '2026-09-20',
    });
    vm.prDateRange = ['2026-09-01', '2026-09-30'];
    await wrapper.vm.$nextTick();

    const resetBtns = wrapper.findAll('button').filter((b) => b.text().trim() === '重置');
    await resetBtns[resetBtns.length - 1].trigger('click');
    await vi.waitFor(() => expect(mockPRList).toHaveBeenCalledTimes(2));

    for (const k of ['due_start', 'due_end', 'paid_start', 'paid_end']) expect(vm.prQuery[k]).toBe('');
    expect(vm.prQuery.factory_id).toBeUndefined();
    expect(vm.prDateRange).toBeNull();
    expect(mockPRList).toHaveBeenLastCalledWith(expect.objectContaining({
      due_start: '', due_end: '', paid_start: '', paid_end: '', page: 1,
    }));
  });

  it('B109 改草稿时清空的收款银行/账号/款号要发空串，不能 delete（后端 ?? 会保留旧值）', async () => {
    mockPRCreate.mockResolvedValue({});
    mockPRList.mockResolvedValue({
      data: [makePR({
        id: 12, approval_status: 'DRAFT', type: 'NO_CONTRACT', factory_id: 10, amount: '3000.00',
        bank_name: '工行某支行', bank_account: '6222001', related_style_no: 'LM-01',
      })],
      total: 1,
    });
    // 2026-10 #157：非合同付款按行编辑，打开时从详情取明细行
    mockPRGetDetail.mockResolvedValue({ data: { id: 12, lines: [{ expense_name: '进仓费', amount: '3000.0000', invoice_url: '/u/inv.pdf' }] } });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));

    await wrapper.findAll('button').find((b) => b.text() === '编辑')!.trigger('click');
    await vi.waitFor(() => expect((wrapper.vm as any).prForm.lines).toHaveLength(1));

    const vm = wrapper.vm as any;
    expect(vm.prForm.bank_account).toBe('6222001'); // 先确认带出来了
    vm.prForm.bank_name = '';
    vm.prForm.bank_account = '';
    vm.prForm.related_style_no = '';
    await wrapper.vm.$nextTick();

    await wrapper.findAll('button').find((b) => b.text() === '保存')!.trigger('click');
    await vi.waitFor(() => expect(mockPRUpdate).toHaveBeenCalled());
    const dto = mockPRUpdate.mock.calls[0][1];
    expect(dto.bank_name).toBe('');
    expect(dto.bank_account).toBe('');
    expect(dto.related_style_no).toBe('');
    // #157：整批替换明细时，行上已传的发票附件要原样带回，不能被冲掉
    expect(dto.lines).toEqual([expect.objectContaining({ expense_name: '进仓费', amount: 3000, invoice_url: '/u/inv.pdf' })]);
  });

  it('B109 新建时空的收款信息仍然不发（保持建单口径）', async () => {
    mockPRCreate.mockResolvedValue({});
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(mockPRList).toHaveBeenCalled());

    await wrapper.findAll('button').find((b) => b.text() === '新建付款申请')!.trigger('click');
    await wrapper.vm.$nextTick();
    const vm = wrapper.vm as any;
    Object.assign(vm.prForm, { factory_id: 3, amount: 100 });
    await wrapper.vm.$nextTick();

    await wrapper.findAll('button').find((b) => b.text() === '保存')!.trigger('click');
    await vi.waitFor(() => expect(mockPRCreate).toHaveBeenCalled());
    const dto = mockPRCreate.mock.calls[0][0];
    expect('bank_name' in dto).toBe(false);
    expect('bank_account' in dto).toBe(false);
  });

  it('B146 未付余额按 amount − prepay_offset 回退（老单 actual_pay 为空时不能只退回 amount）', async () => {
    mockPRList.mockResolvedValue({
      data: [makePR({ actual_pay: null, amount: '3000.00', prepay_offset: '3000.00', paid_total: '0.00' })],
      total: 1,
    });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));
    // 「已付 / 余额」列：0.00 / 0.00，而不是 0.00 / 3000.00
    expect(wrapper.text()).toContain('0.00 / 0.00');
    expect(wrapper.text()).not.toContain('0.00 / 3000.00');
  });

  it('B153 发票传了 3 份时逐份给入口（原来只开第一份）', async () => {
    mockPRList.mockResolvedValue({
      data: [makePR({ invoice_no: 'FP-1', invoice_url: '/f?p=private%2Fa.pdf,/f?p=private%2Fb.pdf,/f?p=private%2Fc.pdf' })],
      total: 1,
    });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));
    expect(wrapper.text()).toContain('第1份');
    expect(wrapper.text()).toContain('第2份');
    expect(wrapper.text()).toContain('第3份');
  });

  it('B153 只有一份时仍显示「查看」', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ invoice_url: '/f?p=private%2Fa.pdf' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));
    expect(wrapper.text()).toContain('查看');
    expect(wrapper.text()).not.toContain('第1份');
  });

  // 2026-10 #157：导出改取详情（一次带回付款记录和明细行）
  it('B155 详情（含付款记录）拉不到就不出 Excel（财务不能拿到一份缺记录的文件）', async () => {
    // 用默认文案那条路径：'网络错误' 会撞上 errToast 的 800ms 去重（本文件里未 mock 的真请求也在喊这句）
    mockPRGetDetail.mockRejectedValueOnce(new Error('detail down'));
    mockPRList.mockResolvedValue({ data: [makePR({ id: 9 })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));

    await wrapper.findAll('button').find((b) => b.text() === '导出Excel')!.trigger('click');
    await vi.waitFor(() => expect(ElMessageMock.error)
      .toHaveBeenCalledWith(expect.stringContaining('详情获取失败')));
    expect(mockExportPR).not.toHaveBeenCalled();
  });

  it('B155 详情拉得到时照常导出，付款记录与明细行都带上', async () => {
    mockPRGetDetail.mockResolvedValueOnce({ data: { id: 9, records: [{ id: 1, amount: 100 }], lines: [{ line_no: 1, amount: 100 }] } });
    mockPRList.mockResolvedValue({ data: [makePR({ id: 9 })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));

    await wrapper.findAll('button').find((b) => b.text() === '导出Excel')!.trigger('click');
    await vi.waitFor(() => expect(mockExportPR).toHaveBeenCalled());
    expect(mockExportPR.mock.calls[0][0].records).toHaveLength(1);
    expect(mockExportPR.mock.calls[0][0].lines).toHaveLength(1);
  });

  it('B110 「提交」连点两次只发一次请求', async () => {
    let release!: (v: unknown) => void;
    mockPRSubmit.mockImplementation(() => new Promise((res) => { release = res; }));
    mockPRList.mockResolvedValue({ data: [makePR({ id: 3, approval_status: 'DRAFT' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));

    // 【别只点两次按钮】点完第一次按钮就 :disabled 了，VTU 对 disabled 元素不再派发事件——
    // 那样测的是 disabled 绑定，把函数里的防重闸删掉照样绿（变异实测）。这里直接连调两次处理函数。
    const btn = wrapper.findAll('button').find((b) => b.text() === '提交')!;
    await btn.trigger('click');
    await (wrapper.vm as any).doSubmit({ id: 3 });
    expect(mockPRSubmit).toHaveBeenCalledTimes(1);
    await wrapper.vm.$nextTick();
    expect(wrapper.findAll('button').find((b) => b.text() === '提交')!.attributes('disabled')).toBeDefined();
    release({});
  });

  it('B110 「批准」连点两次只发一次请求', async () => {
    let release!: (v: unknown) => void;
    mockPRApprove.mockImplementation(() => new Promise((res) => { release = res; }));
    mockPRList.mockResolvedValue({ data: [makePR({ id: 4, approval_status: 'PENDING' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));

    const btn = wrapper.findAll('button').find((b) => b.text() === '批准')!;
    await btn.trigger('click');
    await (wrapper.vm as any).doApprove({ id: 4 }); // 同上：绕开 disabled，直接考防重闸
    expect(mockPRApprove).toHaveBeenCalledTimes(1);
    release({});
  });

  it('B027 付款弹窗里的水单用签名链接显示（裸 private 地址必 403 裂图）', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ approval_status: 'APPROVED', actual_pay: 5000, paid_total: 0 })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));

    await wrapper.findAll('button').find((b) => b.text() === '付款')!.trigger('click');
    await vi.waitFor(() => expect(wrapper.text()).toContain('财务付款'));

    const vm = wrapper.vm as any;
    vm.slipUrl = '/api/v1/uploads/file?p=private%2F2026%2F09%2Fslip.png';
    await vi.waitFor(() => expect(mockSignedUrl).toHaveBeenCalled());
    await wrapper.vm.$nextTick();
    const img = wrapper.find('.slip-preview img');
    expect(img.exists()).toBe(true);
    expect(img.attributes('src')).toContain('t=tok');
  });

  it('B027 PDF 水单不套 <img>（套了必然裂图），给可点开的占位', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ approval_status: 'APPROVED', actual_pay: 5000, paid_total: 0 })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));

    await wrapper.findAll('button').find((b) => b.text() === '付款')!.trigger('click');
    await vi.waitFor(() => expect(wrapper.text()).toContain('财务付款'));

    const vm = wrapper.vm as any;
    vm.slipUrl = '/api/v1/uploads/file?p=private%2F2026%2F09%2Fslip.pdf';
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();
    expect(wrapper.find('.slip-preview img').exists()).toBe(false);
    expect(wrapper.text()).toContain('PDF 水单已上传');
  });

  it('B097 付款日期默认取本地今天，不是 UTC 今天（早 8 点前会差一天）', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ approval_status: 'APPROVED', actual_pay: 5000, paid_total: 0 })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));

    await wrapper.findAll('button').find((b) => b.text() === '付款')!.trigger('click');
    await vi.waitFor(() => expect(wrapper.text()).toContain('财务付款'));

    const d = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    expect((wrapper.vm as any).payForm.pay_date).toBe(`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`);
  });

  it('B099 当天到期不算逾期（原来按 UTC 零点解析，早上 8:01 起就标逾期）', async () => {
    // 把「现在」钉在本地 10:00：此刻 new Date('YYYY-MM-DD')（UTC 零点）已经早于现在，
    // 旧写法必判逾期、新写法不判——不钉时间的话半夜跑这条用例两种实现都说「没逾期」，等于没测
    const d = new Date();
    d.setHours(10, 0, 0, 0);
    vi.setSystemTime(d);
    const p = (n: number) => String(n).padStart(2, '0');
    const today = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    mockPRList.mockResolvedValue({ data: [makePR({ due_date: today, approval_status: 'APPROVED' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));
    expect(wrapper.text()).not.toContain('逾期');
    vi.useRealTimers();
  });

  it('B099 昨天到期照旧标逾期', async () => {
    const d = new Date(Date.now() - 24 * 3600 * 1000);
    const p = (n: number) => String(n).padStart(2, '0');
    const yesterday = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    mockPRList.mockResolvedValue({ data: [makePR({ due_date: yesterday, approval_status: 'APPROVED' })], total: 1 });
    const wrapper = mountView(UserRole.ADMIN);
    await vi.waitFor(() => expect(wrapper.text()).toContain('PR-2024-001'));
    expect(wrapper.text()).toContain('逾期');
  });
});

// ── 2026-10 一期 #157 qiao「付款管理里边可以一张表格里边反复添加付款申请吗」──────────────
describe('#157 付款申请明细行', () => {
  beforeEach(() => {
    mockPrepayList.mockResolvedValue({ data: [], total: 0 });
    mockPrepayGetBalance.mockResolvedValue(0);
    mockPRGetDetail.mockReset();
    [mockPRAppendLine, mockPRWithdrawLine, mockPRAttachLineInvoice, mockPRClose, mockPRCreate, mockPRApprove, mockPRReject].forEach((m) => m.mockClear());
    ElMessageMock.success.mockClear(); ElMessageMock.warning.mockClear();
  });
  const btn = (w: any, text: string) => w.findAll('button').filter((b: any) => b.text() === text);

  it('新建非合同付款：按行填费用，提交的金额 = 各行合计、行原样带上；有行没填名称就拦下并说第几行', async () => {
    mockPRCreate.mockResolvedValue({});
    mockPRList.mockResolvedValue({ data: [], total: 0 });
    const w = mountView(UserRole.FINANCE);
    await vi.waitFor(() => expect(mockPRList).toHaveBeenCalled());
    const vm = w.vm as any;
    vm.openCreatePR();
    vm.prForm.type = 'NO_CONTRACT';
    vm.prForm.factory_id = 5;
    await w.vm.$nextTick();
    expect(vm.prForm.lines).toHaveLength(1); // 切到非合同付款自动给一行
    Object.assign(vm.prForm.lines[0], { expense_name: '国际快递费', period: '2026-07', amount: 17043.45 });
    vm.addPrLine();
    Object.assign(vm.prForm.lines[1], { expense_name: '', amount: 25702.88 });
    await vm.doCreatePR();
    expect(ElMessageMock.warning).toHaveBeenCalledWith('第 2 行：请填写费用名称和金额');
    expect(mockPRCreate).not.toHaveBeenCalled();
    vm.prForm.lines[1].expense_name = '国际快递费';
    vm.prForm.lines[1].period = '2026-08';
    vm.prForm.lines[1].invoice_no = ' 2632200000074 ';
    await vm.doCreatePR();
    const dto = mockPRCreate.mock.calls[0][0];
    expect(dto.amount).toBe(42746.33);
    expect(dto.lines).toEqual([
      expect.objectContaining({ expense_name: '国际快递费', period: '2026-07', amount: 17043.45 }),
      expect.objectContaining({ expense_name: '国际快递费', period: '2026-08', amount: 25702.88, invoice_no: '2632200000074' }),
    ]);
  });

  it('合同付款不发 lines', async () => {
    mockPRCreate.mockResolvedValue({});
    mockPRList.mockResolvedValue({ data: [], total: 0 });
    const w = mountView(UserRole.FINANCE);
    await vi.waitFor(() => expect(mockPRList).toHaveBeenCalled());
    const vm = w.vm as any;
    vm.openCreatePR();
    Object.assign(vm.prForm, { type: 'CONTRACT', factory_id: 5, amount: 100 });
    await vm.doCreatePR();
    expect(mockPRCreate.mock.calls[0][0].lines).toBeUndefined();
  });

  it('「追加一行」：非合同付款、批准后、未结束；财务都能加，业务只在自己建的单上；合同付款与已结束的没有', async () => {
    const rows = [
      makePR({ id: 1, pr_no: 'NC-MINE', type: 'NO_CONTRACT', approval_status: 'PAID', created_by: '42' }),
      makePR({ id: 2, pr_no: 'NC-OTHER', type: 'NO_CONTRACT', approval_status: 'APPROVED', created_by: '7' }),
      makePR({ id: 3, pr_no: 'C-1', type: 'CONTRACT', approval_status: 'APPROVED', created_by: '42' }),
      makePR({ id: 4, pr_no: 'NC-CLOSED', type: 'NO_CONTRACT', approval_status: 'PAID', created_by: '42', closed_at: '2026-10-07 10:00:00' }),
      makePR({ id: 5, pr_no: 'NC-PEND', type: 'NO_CONTRACT', approval_status: 'PENDING', created_by: '42' }),
    ];
    mockPRList.mockResolvedValue({ data: rows, total: rows.length });
    const biz = mountViewAs(UserRole.BUSINESS, 42);
    await vi.waitFor(() => expect(biz.text()).toContain('NC-PEND'));
    const bvm = biz.vm as any;
    expect(rows.filter((r) => bvm.canAppendLine(r)).map((r) => r.pr_no)).toEqual(['NC-MINE']);
    expect(btn(biz, '追加一行')).toHaveLength(1);
    expect(biz.text()).toContain('已结束');
    const fin = mountViewAs(UserRole.FINANCE, 3);
    await vi.waitFor(() => expect(fin.text()).toContain('NC-PEND'));
    expect(rows.filter((r) => (fin.vm as any).canAppendLine(r)).map((r) => r.pr_no)).toEqual(['NC-MINE', 'NC-OTHER']);
  });

  it('追加一行：提交费用、月份、金额、发票；没填名称或金额不发', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ id: 8, type: 'NO_CONTRACT', approval_status: 'PAID', created_by: '42' })], total: 1 });
    const w = mountViewAs(UserRole.BUSINESS, 42);
    await vi.waitFor(() => expect(btn(w, '追加一行')).toHaveLength(1));
    await btn(w, '追加一行')[0].trigger('click');
    const vm = w.vm as any;
    await vm.doAppendLine();
    expect(ElMessageMock.warning).toHaveBeenCalledWith('请填写费用名称');
    Object.assign(vm.appendForm, { expense_name: ' 国际快递费 ', period: '2026-08', amount: 25702.88, invoice_no: '2632200000074' });
    await vm.doAppendLine();
    expect(mockPRAppendLine).toHaveBeenCalledWith(8, expect.objectContaining({
      expense_name: '国际快递费', period: '2026-08', amount: 25702.88, invoice_no: '2632200000074',
    }));
    expect(ElMessageMock.success).toHaveBeenCalledWith(expect.stringContaining('等审批'));
  });

  it('已批准的单上有追加行：列表标「N 行待审批」，财务看得到批准/驳回；驳回框标题说清只驳追加的行；批准提示行数', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ id: 9, type: 'NO_CONTRACT', approval_status: 'APPROVED', pending_line_count: 2 })], total: 1 });
    mockPRApprove.mockResolvedValueOnce({ code: 0, data: { id: 9, approval_status: 'APPROVED', approved_line_count: 2 } });
    const w = mountView(UserRole.FINANCE);
    await vi.waitFor(() => expect(w.text()).toContain('2 行待审批'));
    expect(btn(w, '驳回')).toHaveLength(1);
    await btn(w, '驳回')[0].trigger('click');
    expect((w.vm as any).rejectTitle).toBe('驳回追加的 2 行');
    await btn(w, '批准')[0].trigger('click');
    await vi.waitFor(() => expect(ElMessageMock.success).toHaveBeenCalledWith('已批准追加的 2 行，计入应付'));
  });

  it('详情：列出明细行；追加的待审批行可撤回（本人），已批准的不行；已付清无待审批行时财务能「结束本单」', async () => {
    const detail = {
      id: 11, pr_no: 'PR-NC-1', type: 'NO_CONTRACT', approval_status: 'PAID', created_by: '42', pending_line_count: 0,
      lines: [
        { id: 1, line_no: 1, line_type: 'EXPENSE', expense_name: '国际快递费', period: '2026-06', amount: '33459.0300', line_status: 'APPROVED', added_after_approval: 0, created_by: '42' },
        { id: 2, line_no: 2, line_type: 'EXPENSE', expense_name: '国际快递费', period: '2026-07', amount: '17043.4500', line_status: 'PENDING', added_after_approval: 1, created_by: '42' },
        { id: 3, line_no: 3, line_type: 'EXPENSE', expense_name: '国际快递费', period: '2026-08', amount: '25702.8800', line_status: 'PENDING', added_after_approval: 1, created_by: '7' },
      ],
    };
    mockPRList.mockResolvedValue({ data: [makePR({ id: 11, type: 'NO_CONTRACT', approval_status: 'PAID' })], total: 1 });
    mockPRGetDetail.mockResolvedValue({ data: detail });
    const w = mountViewAs(UserRole.BUSINESS, 42);
    await vi.waitFor(() => expect(btn(w, '详情')).toHaveLength(1));
    await btn(w, '详情')[0].trigger('click');
    await vi.waitFor(() => expect(w.text()).toContain('明细（3 行）'));
    const vm = w.vm as any;
    // 已批准的不能撤；自己追加的能撤；别人追加的（业务）不能撤
    expect(detail.lines.map((l) => vm.canWithdrawLine(l))).toEqual([false, true, false]);
    expect((mountViewAs(UserRole.FINANCE, 3).vm as any).canWithdrawLine(detail.lines[2])).toBe(true);
    await vm.doWithdrawLine(detail.lines[1]);
    expect(mockPRWithdrawLine).toHaveBeenCalledWith(11, 2);
    // 业务不能结束本单；财务在已付清、无待审批行时可以
    expect(vm.canCloseRequest(detail)).toBe(false);
    const fin = mountViewAs(UserRole.FINANCE, 3);
    expect((fin.vm as any).canCloseRequest(detail)).toBe(true);
    expect((fin.vm as any).canCloseRequest({ ...detail, pending_line_count: 1 })).toBe(false);
    expect((fin.vm as any).canCloseRequest({ ...detail, closed_at: '2026-10-07' })).toBe(false);
  });
});

// ── 2026-10 二期 #135 daisy「不同订单号同一家供应商一张付款申请单就行…开票是否可以统一开一张」──────
describe('#135 预付挂多张合同 / 合同付款挑多张对账单', () => {
  beforeEach(() => {
    mockPrepayList.mockResolvedValue({ data: [], total: 0 });
    mockPrepayGetBalance.mockResolvedValue(0);
    mockPRList.mockResolvedValue({ data: [], total: 0 });
    mockPRGetDetail.mockReset();
    [mockPRCreate, mockPRUpdate, mockPRPayableRecs].forEach((m) => m.mockClear());
    ElMessageMock.warning.mockClear();
  });

  const pick = (id: number) => ({ id, factory_id: 5, contract_no: 'HT-' + id });
  const balance = (id: number, remaining: number | null) => ({
    contract_id: id, contract_no: 'HT-' + id, currency: 'CNY', contract_amount: 10000,
    prepaid_amount: 3000, cash_paid_amount: 2000, remaining, reason: remaining == null ? '历史合同分摊待核实' : null,
  });
  beforeEach(() => { mockPrepayCreate.mockClear(); mockContractBalances.mockReset(); });

  it('#189 已付预付与另付货款均扣减，逐合同带余额、可改低、按四位小数合计并提交', async () => {
    mockPrepayList.mockResolvedValue({ data: [{ id: 31, factory_id: 5, contract_nos: ['HT-033', 'HT-028'], amount: 5000, balance: 5000 }], total: 1 });
    mockContractBalances.mockResolvedValue({ data: { contracts: [balance(189, 5000), balance(184, 1645.4155)], group_remaining: 6645.4155, issues: [] } });
    const w = mountView(UserRole.BUSINESS);
    await vi.waitFor(() => expect(w.text()).toContain('HT-033、HT-028'));
    const vm = w.vm as any;
    vm.openCreatePrepay();
    await vm.onPrepayPickContracts([pick(189), pick(184)]);
    expect(mockContractBalances).toHaveBeenCalledWith(5, [189, 184]);
    expect(w.text()).toContain('6,645.4155');
    expect(vm.prepayForm.amount).toBe(6645.4155);
    vm.setPrepayAllocation(189, 5001);
    await vm.doCreatePrepay();
    expect(mockPrepayCreate).not.toHaveBeenCalled();
    vm.setPrepayAllocation(189, 2499.9955);
    vm.prepayForm.pay_date = '2026-11-30';
    await vm.doCreatePrepay();
    expect(mockPrepayCreate).toHaveBeenCalledWith(expect.objectContaining({ factory_id: 5, contract_ids: [189, 184], amount: 4145.411,
      contract_allocations: [{ contract_id: 189, amount: 2499.9955 }, { contract_id: 184, amount: 1645.4155 }] }));
  });

  it('#189 旧合并单逐份待核、整组未付为零，显示原付款待核提示并阻止重复登记', async () => {
    mockContractBalances.mockResolvedValue({ data: { contracts: [balance(1, null), balance(2, null)], group_remaining: 0,
      issues: [{ type: 'prepayment', source_id: 30, source_no: 'YF-30', amount: 257367.1, contract_ids: [1, 2] }] } });
    const w = mountView(UserRole.FINANCE);
    const vm = w.vm as any;
    vm.openCreatePrepay();
    await vm.onPrepayPickContracts([pick(1), pick(2)]);
    await w.vm.$nextTick();
    expect(w.text()).toContain('YF-30');
    expect(w.text()).toContain('所选合同未付合计 ¥0.00');
    expect(w.text()).toContain('所选合同已付清');
    expect(vm.prepayForm.amount).toBe(0);
    await vm.doCreatePrepay();
    expect(mockPrepayCreate).not.toHaveBeenCalled();
  });

  it('#189 换合同和工厂时忽略过期返回；查询失败保留重试，取消关联后仍可手填', async () => {
    let finishFirst!: (v: any) => void;
    mockContractBalances.mockImplementationOnce(() => new Promise(r => { finishFirst = r; }))
      .mockRejectedValueOnce(new Error('暂不可用'))
      .mockResolvedValueOnce({ data: { contracts: [balance(2, 20)], group_remaining: 20, issues: [] } });
    const w = mountView(UserRole.FINANCE);
    const vm = w.vm as any;
    vm.openCreatePrepay();
    const first = vm.onPrepayPickContracts([pick(1)]);
    await vm.onPrepayPickContracts([pick(2)]);
    expect(vm.prepayProblem).toContain('查询失败');
    await vm.doCreatePrepay();
    expect(mockPrepayCreate).not.toHaveBeenCalled();
    await vm.loadContractBalances();
    expect(vm.prepayForm.amount).toBe(20);
    vm.changePrepayFactory(9);
    finishFirst({ data: { contracts: [balance(1, 55)], group_remaining: 55, issues: [] } });
    await first;
    expect(vm.prepayReport).toBeNull();
    expect(vm.prepayForm.contract_ids).toEqual([]);
    expect(vm.prepayForm.amount).toBeUndefined();
    Object.assign(vm.prepayForm, { pay_date: '2026-11-30', amount: 12 });
    await vm.doCreatePrepay();
    expect(mockPrepayCreate.mock.lastCall?.[0].factory_id).toBe(9);
    expect(mockPrepayCreate.mock.lastCall?.[0].contract_allocations).toBeUndefined();
  });

  it('#189 实际表单选择器与分摊输入联动，重新选合同时保留已调整金额，保存冲突后按最新余额校验', async () => {
    const w = mountView(UserRole.FINANCE);
    const vm = w.vm as any;
    mockContractBalances.mockResolvedValueOnce({ data: { contracts: [balance(1, 1200)], group_remaining: 1200, issues: [] } })
      .mockResolvedValueOnce({ data: { contracts: [balance(1, 1200), balance(2, 20)], group_remaining: 1220, issues: [] } })
      .mockResolvedValueOnce({ data: { contracts: [balance(1, 80), balance(2, 20)], group_remaining: 100, issues: [] } });
    vm.openCreatePrepay();
    await w.vm.$nextTick();
    const picker = w.findComponent({ name: 'ContractMultiPicker' });
    picker.vm.$emit('pick', [pick(1)]);
    await flushPromises();
    // 需求 3 起合同余额表上方多了「自定义比例」输入框，这里按 aria-label 精确定位各合同的「本次预付」输入
    const field = w.findAllComponents({ name: 'ElInputNumber' })
      .find((c: any) => String(c.props('ariaLabel') ?? '').includes('本次预付'));
    expect(field).toBeTruthy();
    field!.vm.$emit('update:modelValue', 500);
    picker.vm.$emit('pick', [pick(1), pick(2)]);
    await flushPromises();
    expect(vm.prepayForm.amount).toBe(520);
    mockPrepayCreate.mockRejectedValueOnce({ response: { status: 409 } });
    vm.prepayForm.pay_date = '2026-11-30';
    await vm.doCreatePrepay();
    expect(vm.createPrepayVisible).toBe(true);
    expect(vm.prepayProblem).toContain('HT-1');
    await vm.doCreatePrepay();
    expect(mockPrepayCreate).toHaveBeenCalledTimes(1);
    vm.setPrepayAllocation(1, 80);
    expect(vm.prepayForm.amount).toBe(100);
    expect(vm.prepayProblem).toBe('');
  });

  it('#189 普通货款：直接选合同可留存；改草稿时可清除；有对账来源时以对账单归属', async () => {
    const w = mountView(UserRole.FINANCE);
    const vm = w.vm as any;
    vm.openCreatePR();
    vm.onPrPickContract(pick(189));
    vm.prForm.amount = 2000;
    await vm.doCreatePR();
    expect(mockPRCreate.mock.lastCall?.[0].contract_id).toBe(189);
    vm.resetPRForm();
    mockPRGetDetail.mockResolvedValue({ data: { lines: [] } });
    const draft = makePR({ id: 11, contract_id: 189, contract_no: 'HT-189' });
    await vm.openEditPR(draft);
    expect(w.text()).toContain('HT-189');
    await vm.doCreatePR();
    expect(mockPRUpdate.mock.lastCall?.[1].contract_id).toBe(189);
    await vm.openEditPR(draft);
    vm.clearPrContract();
    await vm.doCreatePR();
    expect(mockPRUpdate.mock.lastCall?.[1].contract_id).toBeNull();
    vm.resetPRForm();
    vm.openCreatePR();
    vm.onPrPickContract(pick(184));
    vm.recPickerRows = [{ _picked: true, id: 7, remaining: 50 }];
    vm.confirmRecPicker();
    await vm.doCreatePR();
    expect(mockPRCreate.mock.lastCall?.[0]).toMatchObject({ reconcile_lines: [{ reconcile_id: 7, amount: 50 }] });
    expect(mockPRCreate.mock.lastCall?.[0].contract_id).toBeUndefined();
  });

  it('合同付款挑对账单：只列这家可申请的，加入后默认填可申请额；提交 reconcile_lines、金额=合计、不带单张 reconcile_id；换工厂清掉', async () => {
    mockPRCreate.mockResolvedValue({});
    mockPRPayableRecs.mockResolvedValue({ data: [
      { id: '7', reconcile_no: 'DZ-7', contract_no: 'HT-028', total_amount: 1645.41, requested: 0, remaining: 1645.41 },
      { id: '9', reconcile_no: 'DZ-9', contract_no: 'HT-033', total_amount: 9936, requested: 1000, remaining: 8936 },
    ] });
    const w = mountView(UserRole.FINANCE);
    await vi.waitFor(() => expect(mockPRList).toHaveBeenCalled());
    const vm = w.vm as any;
    vm.openCreatePR();
    await vm.openRecPicker();
    expect(ElMessageMock.warning).toHaveBeenCalledWith('请先选工厂');
    vm.prForm.factory_id = 5;
    await w.vm.$nextTick();
    await vm.openRecPicker();
    expect(mockPRPayableRecs).toHaveBeenCalledWith(5);
    vm.recPickerRows.forEach((r: any) => { r._picked = true; });
    vm.confirmRecPicker();
    expect(vm.prForm.recLines.map((l: any) => [l.reconcile_id, l.amount])).toEqual([[7, 1645.41], [9, 8936]]);
    // 挑了对账单后：不显示「对账单ID / 申请金额」，也不能冒出非合同付款的「费用明细」（浏览器实测踩到过 v-else 挂错）
    await w.vm.$nextTick();
    const labels = w.findAll('.el-form-item__label').map((l: any) => l.text());
    expect(labels).not.toContain('费用明细');
    expect(labels).not.toContain('对账单ID');
    expect(labels).not.toContain('申请金额');
    vm.prForm.recLines[1].amount = 5300;
    vm.prForm.reconcile_id = 77; // 老的手填框里残留的值不能跟着发出去
    await vm.doCreatePR();
    const dto = mockPRCreate.mock.calls[0][0];
    expect(dto.reconcile_lines).toEqual([{ reconcile_id: 7, amount: 1645.41 }, { reconcile_id: 9, amount: 5300 }]);
    expect(dto.amount).toBe(6945.41);
    expect(dto.reconcile_id).toBeUndefined();
    expect(dto.recLines).toBeUndefined();
    // 已挑过的再打开选择框时标成已加入，不会重复加
    await vm.openRecPicker();
    expect(vm.recPickerRows.every((r: any) => r._already)).toBe(true);
    vm.recPickerRows.forEach((r: any) => { r._picked = true; });
    vm.confirmRecPicker();
    expect(vm.prForm.recLines).toHaveLength(2);
    vm.prForm.factory_id = 6;
    await w.vm.$nextTick();
    expect(vm.prForm.recLines).toHaveLength(0);
  });

  it('业务跨关键词选择对账单，保留可申请额和原草稿金额，连续确认只加入一次', async () => {
    mockPRPayableRecs.mockResolvedValueOnce({ data: [
      { id: 7, reconcile_no: 'DZ-7', contract_no: 'HT-001', style_no: 'AB-7', total_amount: 132, requested: 2, remaining: 130 },
      { id: 9, reconcile_no: 'DZ-9', contract_no: 'HT-002', style_no: 'CD-9', total_amount: 38.25, requested: 0, remaining: 38.25 },
      { id: 11, reconcile_no: 'DZ-11', contract_no: 'HT-003', style_no: 'EF-11', total_amount: 62.5, requested: 25, remaining: 37.5 },
    ] });
    const w = mountView(UserRole.BUSINESS);
    try {
      const vm = w.vm as any;
      await w.findAll('button').find(b => b.text() === '新建付款申请')!.trigger('click');
      vm.prForm.factory_id = 5;
      vm.prForm.recLines = [{ reconcile_id: 7, reconcile_no: 'DZ-7', amount: 100 }];
      await vm.openRecPicker();
      await w.vm.$nextTick();
      const dialog = w.findAll('.el-dialog-stub').find(d => d.get('.el-dialog__title').text() === '挑对账单')!;
      const search = dialog.get('input[placeholder*="搜索对账单号"]');
      expect(dialog.get('[aria-label="DZ-7"] input').attributes('disabled')).toBeDefined();
      await search.setValue('ht-002');
      expect(dialog.text()).toContain('38.25');
      await dialog.get('[aria-label="DZ-9"] input').setValue(true);
      await search.setValue(' ef-11 ');
      expect(dialog.text()).toContain('37.50');
      await dialog.get('[aria-label="DZ-11"] input').setValue(true);
      await search.setValue('');
      await dialog.get('.rec-search input[type=checkbox]').setValue(true);
      expect(dialog.text()).not.toContain('DZ-7');
      expect(dialog.text()).toContain('DZ-9');
      expect(dialog.text()).toContain('DZ-11');
      const add = dialog.findAll('button').find(b => b.text() === '加入（2 张）')!;
      await add.trigger('click');
      vm.confirmRecPicker();
      expect(vm.prForm.recLines.map((line: any) => [line.reconcile_id, line.amount])).toEqual([[7, 100], [9, 38.25], [11, 37.5]]);
      expect(vm.prRecTotal).toBe(175.75);
      expect(mockPRCreate).not.toHaveBeenCalled();
    } finally { w.unmount(); }
  });

  it('加载失败可重试，换工厂后的迟到结果不覆盖新工厂，不自动加入对账单', async () => {
    const w = mountView(UserRole.FINANCE);
    try {
      const vm = w.vm as any;
      vm.openCreatePR();
      vm.prForm.factory_id = 5;
      mockPRPayableRecs.mockRejectedValueOnce(new Error('temporary'));
      await vm.openRecPicker();
      await w.vm.$nextTick();
      const error = w.get('.rec-retry');
      expect(error.text()).toContain('加载失败');
      let finishOld!: (data: unknown) => void;
      mockPRPayableRecs.mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }));
      await error.get('button').trigger('click');
      expect(vm.recPickerLoading).toBe(true);
      vm.prForm.factory_id = 6;
      mockPRPayableRecs.mockResolvedValueOnce({ data: [{ id: 4, reconcile_no: 'DZ-NEW', remaining: 60 }] });
      await vm.openRecPicker();
      finishOld({ data: [{ id: 5, reconcile_no: 'DZ-OLD', remaining: 1000 }] });
      await flushPromises();
      expect(vm.visibleRecRows.map((r: any) => r.reconcile_no)).toEqual(['DZ-NEW']);
      expect(vm.recLoadFailed).toBe(false);
      expect(vm.prForm.recLines).toEqual([]);
    } finally { w.unmount(); }
  });

  it('改合并付款的草稿：从详情带出挑的对账单与金额', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ id: 21, type: 'CONTRACT', reconcile_id: null, approval_status: 'DRAFT', factory_id: 5 })], total: 1 });
    mockPRGetDetail.mockResolvedValue({ data: { id: 21, lines: [
      { reconcile_id: '7', reconcile_no: 'DZ-7', contract_no: 'HT-028', amount: '1645.4100' },
      { reconcile_id: '9', reconcile_no: 'DZ-9', contract_no: 'HT-033', amount: '5300.0000' },
    ] } });
    const w = mountView(UserRole.FINANCE);
    await vi.waitFor(() => expect(w.text()).toContain('PR-2024-001'));
    await (w.vm as any).openEditPR(makePR({ id: 21, type: 'CONTRACT', reconcile_id: null, approval_status: 'DRAFT', factory_id: 5 }));
    expect((w.vm as any).prForm.recLines.map((l: any) => [l.reconcile_id, l.amount])).toEqual([[7, 1645.41], [9, 5300]]);
  });
});

// ── 2026-10 #160 qiao「预付款发票上传后可以更改为货款吧」（老板 10-07 拍板 A：批准时冲抵）──────
describe('#160 批准时冲抵预付 / 已批准的用预付冲抵', () => {
  beforeEach(() => {
    mockPrepayList.mockResolvedValue({ data: [], total: 0 });
    mockPrepayGetBalance.mockReset().mockResolvedValue(0);
    [mockPRApprove, mockPROffsetPrepay, mockPRGetRecords].forEach((m) => m.mockReset());
    mockPRGetRecords.mockResolvedValue({ data: [] });
    ElMessageMock.success.mockClear(); ElMessageMock.warning.mockClear();
  });
  const btn = (w: any, text: string) => w.findAll('button').filter((b: any) => b.text() === text);
  const pending = (over: Record<string, unknown> = {}) => makePR({ approval_status: 'PENDING', amount: '3000.00', actual_pay: '3000.00', factory_name: '上海携新', ...over });

  it('工厂没有预付余额、建单也没填冲抵：照旧点一下即批（不弹窗、不带冲抵）', async () => {
    mockPRList.mockResolvedValue({ data: [pending()], total: 1 });
    mockPRApprove.mockResolvedValue({ data: { approval_status: 'APPROVED' } });
    const w = mountView(UserRole.FINANCE);
    await vi.waitFor(() => expect(w.text()).toContain('PR-2024-001'));
    await btn(w, '批准')[0].trigger('click');
    await vi.waitFor(() => expect(mockPRApprove).toHaveBeenCalled());
    expect(mockOffsetOptions).toHaveBeenCalledWith(1);
    expect(mockPRApprove.mock.calls[0]).toEqual([1]);
    expect((w.vm as any).offsetVisible).toBe(false);
  });

  const options = () => mockOffsetOptions.mockResolvedValueOnce({ data:{plan:'plan',items:[
    {id:2,balance:5000,suggested:0},{id:3,balance:600,suggested:600}
  ]}});
  it('旧申请批准时只默认匹配本合同，明细可修改', async()=>{
    options();
    mockPRApprove.mockResolvedValue({data:{approval_status:'APPROVED'}});
    const vm=mountView(UserRole.FINANCE).vm as any;
    await vm.doApprove(pending());
    expect(vm.offsetSum).toBe(600);
    expect(vm.offsetRows[0].take).toBeUndefined();
    vm.offsetRows[1].take=500;
    await vm.confirmSources();
    expect(mockPRApprove).toHaveBeenCalledWith(1,expect.objectContaining({prepay_offset:500,sources:[{prepayment_id:3,amount:500}]}));
  });
  it('手工金额不能超过来源余额或未付金额',async()=>{
    options();
    const vm=mountView(UserRole.FINANCE).vm as any;
    await vm.doApprove(pending());
    vm.offsetRows[1].take=601;
    expect(vm.offsetProblem).toContain('余额');
    vm.offsetRows[1].take=600;
    vm.offsetRows[0].take=2500;
    expect(vm.offsetProblem).toContain('待付');
    await vm.confirmSources();
    expect(mockPRApprove).not.toHaveBeenCalled();
  });
  it('填入只补剩余待付，清空后可不冲抵',async()=>{
    options();
    const vm=mountView(UserRole.FINANCE).vm as any;
    await vm.doApprove(pending({prepay_offset:100}));
    vm.fillSource(vm.offsetRows[0]);
    expect(vm.offsetSum).toBe(3000);
    vm.fillSource(vm.offsetRows[0]);
    vm.fillSource(vm.offsetRows[1]);
    expect(vm.offsetSum).toBe(0);
  });
  it('批准失败保留选择',async()=>{
    options();
    mockPRApprove.mockRejectedValueOnce(new Error('changed'));
    const vm=mountView(UserRole.FINANCE).vm as any;
    await vm.doApprove(pending());
    await vm.confirmSources();
    expect(vm.offsetVisible).toBe(true);
    expect(vm.offsetSum).toBe(600);
  });
  it('没有同合同，旧拟抵金额不自动占用其他预付',async()=>{
    mockOffsetOptions.mockResolvedValueOnce({data:{items:[{id:3,balance:600,suggested:0}]}});
    const vm=mountView(UserRole.FINANCE).vm as any;
    await vm.doApprove(pending({prepay_offset:500}));
    expect(vm.offsetSum).toBe(0);
    expect(vm.offsetVisible).toBe(true);
  });
  it('已批准的单审追加行：不查余额、不弹窗，直接批', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ id: 9, type: 'NO_CONTRACT', approval_status: 'APPROVED', pending_line_count: 1 })], total: 1 });
    mockPrepayGetBalance.mockResolvedValue({ data: 9999 });
    mockPRApprove.mockResolvedValue({ data: { approval_status: 'APPROVED', approved_line_count: 1 } });
    const w = mountView(UserRole.FINANCE);
    await vi.waitFor(() => expect(w.text()).toContain('1 行待审批'));
    await btn(w, '批准')[0].trigger('click');
    await vi.waitFor(() => expect(mockPRApprove).toHaveBeenCalled());
    expect(mockPRApprove.mock.calls[0]).toEqual([9]);
    expect(mockPrepayGetBalance).not.toHaveBeenCalled();
  });

  it('补冲抵手工选择后提交，明确来源并保留其他余额',async()=>{
    mockOffsetOptions.mockResolvedValueOnce({data:{items:[{id:2,balance:5000,suggested:0}]}});
    mockPROffsetPrepay.mockResolvedValue({data:{request:{approval_status:'PAID'}}});
    const vm=mountView(UserRole.FINANCE).vm as any;
    await vm.openMarkPaid(makePR({id:4,approval_status:'APPROVED',amount:3000,actual_pay:3000,paid_total:1000}));
    await vm.openOffset();
    expect(vm.offsetSum).toBe(0);
    vm.fillSource(vm.offsetRows[0]);
    expect(vm.offsetSum).toBe(2000);
    await vm.confirmSources();
    expect(mockPROffsetPrepay).toHaveBeenCalledWith(4,2000,expect.objectContaining({sources:[{prepayment_id:2,amount:2000}]}));
    expect(vm.offsetVisible).toBe(false);
  });
  it('业务员只能办理本人申请，财务可办理他人申请',()=>{
    const b=mountViewAs(UserRole.BUSINESS,12).vm as any;
    expect(b.canManageDraft({created_by:12})).toBe(true);
    expect(b.canManageDraft({created_by:15})).toBe(false);
    expect((mountView(UserRole.FINANCE).vm as any).canManageDraft({created_by:15})).toBe(true);
  });
  it('没有预付余额 / 业务只传水单 / 已付清：都不显示「用预付冲抵」，业务和已付清的也不去查余额', async () => {
    const approved = makePR({ id: 4, approval_status: 'APPROVED', amount: '100.00', actual_pay: '100.00', paid_total: '0' });
    mockPRList.mockResolvedValue({ data: [approved], total: 1 });
    const w = mountView(UserRole.FINANCE);
    await vi.waitFor(() => expect(w.text()).toContain('PR-2024-001'));
    const vm = w.vm as any;
    await vm.openMarkPaid(approved);
    await vi.waitFor(() => expect(mockPrepayGetBalance).toHaveBeenCalledWith(10));
    // 页头说明里也有「用预付冲抵」字样，所以看提示条与按钮本身
    expect(w.find('.prepay-offset-hint').exists()).toBe(false);
    expect(btn(w, '用预付冲抵')).toHaveLength(0);
    mockPrepayGetBalance.mockClear().mockResolvedValue({ data: 500 });
    await vm.openMarkPaid(makePR({ id: 5, approval_status: 'PAID', amount: '100.00', actual_pay: '100.00', paid_total: '100' }));
    expect(mockPrepayGetBalance).not.toHaveBeenCalled();
    expect(w.find('.prepay-offset-hint').exists()).toBe(false);

    const biz = mountView(UserRole.BUSINESS);
    await vi.waitFor(() => expect(biz.text()).toContain('PR-2024-001'));
    await (biz.vm as any).openMarkPaid(approved);
    expect(mockPrepayGetBalance).not.toHaveBeenCalled();
    expect(biz.find('.prepay-offset-hint').exists()).toBe(false);
  });

  it('连点两张单：先点那张的余额回来得慢，不会盖掉后点那张的余额', async () => {
    const a = makePR({ id: 4, factory_id: 10, approval_status: 'APPROVED', actual_pay: '100.00', paid_total: '0' });
    const b = makePR({ id: 5, factory_id: 11, approval_status: 'APPROVED', actual_pay: '100.00', paid_total: '0' });
    mockPRList.mockResolvedValue({ data: [a], total: 1 });
    let releaseA!: (v: any) => void;
    mockPrepayGetBalance.mockImplementation((fid: number) => (fid === 10 ? new Promise((r) => { releaseA = r; }) : Promise.resolve({ data: 7 })));
    const w = mountView(UserRole.FINANCE);
    await vi.waitFor(() => expect(w.text()).toContain('PR-2024-001'));
    const vm = w.vm as any;
    vm.openMarkPaid(a);
    await vm.openMarkPaid(b);
    await vi.waitFor(() => expect(vm.payPrepayBalance).toBe(7));
    releaseA({ data: 99999 });
    await new Promise((r) => setTimeout(r, 0));
    expect(vm.payPrepayBalance).toBe(7);
  });
});

// ── 2026-10-12 #166 qiao「上传水单以后能不能直接显示已付清」（老板拍板「乙」）──
describe('#166 业务传水单即付清', () => {
  const confirmSpy = vi.spyOn(ElMessageBox, 'confirm');
  beforeEach(() => {
    mockPrepayList.mockResolvedValue({ data: [], total: 0 });
    mockPrepayGetBalance.mockReset().mockResolvedValue(0);
    mockPRGetRecords.mockReset().mockResolvedValue({ data: [] });
    mockPRAttachSlip.mockReset();
    confirmSpy.mockReset().mockResolvedValue('confirm' as any);
    ElMessageMock.success.mockClear();
  });
  const approved = () => makePR({ id: 4, approval_status: 'APPROVED', amount: '3000.00', actual_pay: '3000.00', paid_total: '1000', slip_url: null });

  it('业务在已批准的单上传水单：弹窗说清按未付余额付清、按钮是「上传并付清」；先确认金额，再传，提示已付清', async () => {
    mockPRList.mockResolvedValue({ data: [approved()], total: 1 });
    mockPRAttachSlip.mockResolvedValue({ data: { approval_status: 'PAID', auto_paid: 2000 } });
    const w: any = mountView(UserRole.BUSINESS);
    await vi.waitFor(() => expect(w.text()).toContain('PR-2024-001'));
    await w.findAll('button').find((b: any) => b.text() === '传水单')!.trigger('click');
    await flushPromises();
    expect(w.text()).toContain('上传后按未付余额 ¥2000.00 记为已付清（付款日期记今天），整单转「已付款」');
    expect(w.findAll('button').some((b: any) => b.text() === '上传并付清')).toBe(true);
    w.vm.$.setupState.slipUrl = '/api/v1/uploads/file?p=private%2Fslip.png';
    await w.vm.doAttachSlip();
    expect(confirmSpy.mock.calls[0][0]).toContain('确认这张水单已付清未付余额 ¥2000.00');
    expect(mockPRAttachSlip).toHaveBeenCalledWith(4, '/api/v1/uploads/file?p=private%2Fslip.png');
    expect(ElMessageMock.success).toHaveBeenCalledWith('已付清 ¥2000.00，整单转「已付款」');
  });

  it('确认框点取消：不传', async () => {
    mockPRList.mockResolvedValue({ data: [approved()], total: 1 });
    confirmSpy.mockRejectedValueOnce('cancel');
    const w: any = mountView(UserRole.BUSINESS);
    await vi.waitFor(() => expect(w.text()).toContain('PR-2024-001'));
    await w.vm.openMarkPaid(approved());
    w.vm.$.setupState.slipUrl = '/u/s.png';
    await w.vm.doAttachSlip();
    expect(mockPRAttachSlip).not.toHaveBeenCalled();
  });

  it('已付款的单只是换水单：不弹确认，提示「水单已更换」，按钮是「保存水单」', async () => {
    const paid = makePR({ id: 5, approval_status: 'PAID', amount: '3000.00', actual_pay: '3000.00', paid_total: '3000', slip_url: '/u/old.png' });
    mockPRList.mockResolvedValue({ data: [paid], total: 1 });
    mockPRAttachSlip.mockResolvedValue({ data: { approval_status: 'PAID' } });
    const w: any = mountView(UserRole.BUSINESS);
    await vi.waitFor(() => expect(w.text()).toContain('PR-2024-001'));
    await w.vm.openMarkPaid(paid);
    await flushPromises();
    expect(w.text()).toContain('这笔已付清，这里只是补传/更换水单');
    expect(w.findAll('button').some((b: any) => b.text() === '保存水单')).toBe(true);
    w.vm.$.setupState.slipUrl = '/u/new.png';
    await w.vm.doAttachSlip();
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(mockPRAttachSlip).toHaveBeenCalledWith(5, '/u/new.png');
    expect(ElMessageMock.success).toHaveBeenCalledWith('水单已更换');
  });
});

// ── 2026-10-14 #167 YSM「申请付款中查找，申请人能筛选么」──
describe('#167 付款申请按申请人筛', () => {
  beforeEach(() => {
    mockPrepayList.mockResolvedValue({ data: [], total: 0 });
    mockPRList.mockReset().mockResolvedValue({ data: [], total: 0 });
    mockPRApplicants.mockReset().mockResolvedValue({ data: [{ id: 6, name: '金小涵' }, { id: 9, name: '姚霜梅' }] });
    localStorage.clear(); // 筛选条件会被 listState 记住，别串到下一条
  });

  it('进页面拉申请人选项；选了按申请人查（回第 1 页），重置清掉', async () => {
    const w: any = mountView(UserRole.BUSINESS);
    await flushPromises();
    expect(mockPRApplicants).toHaveBeenCalledTimes(1);
    expect(w.vm.$.setupState.applicants).toEqual([{ id: 6, name: '金小涵' }, { id: 9, name: '姚霜梅' }]);
    w.vm.$.setupState.prQuery.page = 3;
    w.vm.$.setupState.prQuery.created_by = 9;
    w.vm.searchPR();
    await flushPromises();
    expect(mockPRList).toHaveBeenLastCalledWith(expect.objectContaining({ created_by: 9, page: 1 }));
    w.vm.resetPR();
    await flushPromises();
    expect(mockPRList.mock.calls.at(-1)[0].created_by).toBeUndefined();
  });

  it('选项拉不到：下拉空着，列表照常', async () => {
    mockPRApplicants.mockRejectedValueOnce(new Error('403'));
    const w: any = mountView(UserRole.BUSINESS);
    await flushPromises();
    expect(w.vm.$.setupState.applicants).toEqual([]);
    expect(mockPRList).toHaveBeenCalled();
  });
});

// ── 10-15 yao：没有预付余额的工厂填了冲抵 680，提交 5 次都被后端以「超过可用余额 0.00」拒掉 ──
describe('付款申请「冲抵预付款」栏：没余额不显示', () => {
  beforeEach(() => {
    mockPrepayList.mockResolvedValue({ data: [], total: 0 });
    mockPRList.mockReset().mockResolvedValue({ data: [], total: 0 });
    mockPRGetDetail.mockReset();
    mockPrepayGetBalance.mockReset().mockImplementation(async (fid: number) => ({ data: fid === 6 ? 1000 : 0 }));
    localStorage.clear();
  });
  const hasOffsetField = (w: any) => w.findAll('.el-form-item__label').some((l: any) => l.text() === '原拟冲抵金额');

  it('新建：工厂没余额不出这一栏；有余额在提交时选择，原拟冲抵超额提示', async () => {
    const w: any = mountView(UserRole.BUSINESS);
    await flushPromises();
    const vm = w.vm as any;
    vm.openCreatePR();
    vm.prForm.type = 'NO_CONTRACT';
    vm.prForm.factory_id = 5;
    await flushPromises();
    expect(mockPrepayGetBalance).toHaveBeenLastCalledWith(5);
    expect(hasOffsetField(w)).toBe(false);
    vm.prForm.factory_id = 6;
    await flushPromises();
    expect(hasOffsetField(w)).toBe(false);
    expect(w.text()).not.toContain('超过该工厂可用预付余额');
    vm.prForm.prepay_offset = 1500;
    await flushPromises();
    expect(w.text()).toContain('超过该工厂可用预付余额 ¥1000.00，请改小');
  });

  it('改无合同草稿：先等明细再开弹窗，余额照样拉到（原来只盯工厂，弹窗没开就早退，余额一直是 0）', async () => {
    mockPRGetDetail.mockResolvedValue({ data: { id: 31, lines: [{ expense_name: '翻箱擦霉斑', amount: '680.0000' }] } });
    const w: any = mountView(UserRole.BUSINESS);
    await flushPromises();
    await w.vm.openEditPR(makePR({ id: 31, type: 'NO_CONTRACT', approval_status: 'DRAFT', factory_id: 6, amount: '680.00' }));
    await flushPromises();
    expect(mockPrepayGetBalance).toHaveBeenCalledWith(6);
    expect(w.vm.$.setupState.prPrepayBalance).toBe(1000);
    expect(hasOffsetField(w)).toBe(false);
    // 需求 2 文案：拆解接口不可用（本用例只 mock 了原余额接口）时降级为工厂合计口径
    expect(w.text()).toContain('该工厂全部未冲抵预付款余额 ¥1000.00');
  });

  it('改草稿：接口里的工厂 ID 是字符串 "6"，带进表单要转成数字，工厂下拉才认得出（原来框里显示成 6）', async () => {
    mockPRGetDetail.mockResolvedValue({ data: { id: 31, lines: [] } });
    const w: any = mountView(UserRole.BUSINESS);
    await flushPromises();
    await w.vm.openEditPR(makePR({ id: 31, type: 'NO_CONTRACT', approval_status: 'DRAFT', factory_id: '6', amount: '500.00' }));
    await flushPromises();
    expect(w.vm.$.setupState.prForm.factory_id).toBe(6);
  });

  it('老草稿已填了冲抵、工厂却没余额：栏照常显示并提示，方便改回 0', async () => {
    mockPRGetDetail.mockResolvedValue({ data: { id: 62, lines: [{ expense_name: '翻箱擦霉斑', amount: '680.0000' }] } });
    const w: any = mountView(UserRole.BUSINESS);
    await flushPromises();
    await w.vm.openEditPR(makePR({ id: 62, type: 'NO_CONTRACT', approval_status: 'DRAFT', factory_id: 5, amount: '680.00', prepay_offset: '680.00' }));
    await flushPromises();
    expect(hasOffsetField(w)).toBe(true);
    expect(w.text()).toContain('超过该工厂可用预付余额 ¥0.00，请改小');
    w.vm.$.setupState.prForm.prepay_offset = 0;
    await flushPromises();
    expect(hasOffsetField(w)).toBe(false);
  });
});

// ── 2026-10-19 #170 qiao「预付款上传发票在哪边上传」（老板拍板 A）──
describe('#170 预付款发票', () => {
  const prepayRow = (o: any = {}) => ({ id: 41, factory_id: 5, factory_name: '于爱军', amount: '5000.00', balance: '5000.00', used_amount: '0.00', ...o });
  beforeEach(() => {
    mockPRList.mockReset().mockResolvedValue({ data: [], total: 0 });
    mockPrepayGetBalance.mockResolvedValue(0);
    mockPrepayCreate.mockReset().mockResolvedValue({});
    mockPrepayAttachInvoice.mockReset().mockResolvedValue({});
    ElMessageMock.success.mockClear();
    localStorage.clear();
  });
  const btn = (w: any, text: string) => w.findAll('button').filter((b: any) => b.text() === text);

  it('列表：有发票的显示发票号与附件（多份逐份点开），没有的显示 —；按钮分「传发票 / 换发票」', async () => {
    mockPrepayList.mockResolvedValue({ data: [
      prepayRow({ id: 41, invoice_no: '26322000000123', invoice_url: '/u/i1.pdf,/u/i2.jpg' }),
      prepayRow({ id: 42 }),
    ], total: 2 });
    const w = mountView(UserRole.BUSINESS);
    await vi.waitFor(() => expect(w.text()).toContain('26322000000123'));
    expect(w.text()).toContain('第1份');
    expect(w.text()).toContain('第2份');
    expect(btn(w, '换发票')).toHaveLength(1);
    expect(btn(w, '传发票')).toHaveLength(1);
  });

  it('补传：弹窗带出原值；保存提交发票号（去空格）与附件，刷新列表；两项都清空即清除', async () => {
    mockPrepayList.mockResolvedValue({ data: [prepayRow({ invoice_no: 'OLD-1', invoice_url: '/u/old.pdf' })], total: 1 });
    const w = mountView(UserRole.BUSINESS);
    await vi.waitFor(() => expect(btn(w, '换发票')).toHaveLength(1));
    await btn(w, '换发票')[0].trigger('click');
    const st = (w.vm as any).$.setupState;
    expect(st.prepayInvoiceVisible).toBe(true);
    expect({ ...st.prepayInvoiceForm }).toEqual({ invoice_no: 'OLD-1', invoice_url: '/u/old.pdf' });
    st.prepayInvoiceForm.invoice_no = ' 26322000000123 ';
    st.prepayInvoiceForm.invoice_url = '/u/i1.pdf,/u/i2.jpg';
    const listCalls = mockPrepayList.mock.calls.length;
    await st.doAttachPrepayInvoice();
    expect(mockPrepayAttachInvoice).toHaveBeenCalledWith(41, { invoice_no: '26322000000123', invoice_url: '/u/i1.pdf,/u/i2.jpg' });
    expect(ElMessageMock.success).toHaveBeenLastCalledWith('发票已保存');
    expect(st.prepayInvoiceVisible).toBe(false);
    expect(mockPrepayList.mock.calls.length).toBeGreaterThan(listCalls);
    st.openPrepayInvoice(prepayRow({ invoice_no: 'OLD-1', invoice_url: '/u/old.pdf' }));
    st.prepayInvoiceForm.invoice_no = '';
    st.prepayInvoiceForm.invoice_url = '';
    await st.doAttachPrepayInvoice();
    expect(mockPrepayAttachInvoice).toHaveBeenLastCalledWith(41, { invoice_no: '', invoice_url: '' });
    expect(ElMessageMock.success).toHaveBeenLastCalledWith('已清除发票');
  });

  it('登记预付时可直接带发票号与附件；关掉弹窗后清空，下次新建不残留', async () => {
    mockPrepayList.mockResolvedValue({ data: [], total: 0 });
    const w = mountView(UserRole.BUSINESS);
    await flushPromises();
    const vm = w.vm as any;
    vm.openCreatePrepay();
    Object.assign(vm.prepayForm, { factory_id: 5, amount: 5000, pay_date: '2026-10-19', invoice_no: '26322000000123', invoice_url: '/u/i1.pdf' });
    await vm.doCreatePrepay();
    expect(mockPrepayCreate).toHaveBeenCalledWith(expect.objectContaining({ invoice_no: '26322000000123', invoice_url: '/u/i1.pdf' }));
    vm.resetPrepayForm();
    expect(vm.prepayForm.invoice_no).toBe('');
    expect(vm.prepayForm.invoice_url).toBe('');
  });

  it('没有传附件权限的角色看不到「传发票」', async () => {
    mockPrepayList.mockResolvedValue({ data: [prepayRow()], total: 1 });
    const w = mountView(UserRole.PATTERNMAKER);
    await flushPromises();
    expect(btn(w, '传发票')).toHaveLength(0);
  });
});

// ── 2026-12-08 #214 qiao「付款里上传的银行水单可以直接读取银行流水号、日期及金额」──
describe('#214 付款/预付款水单 OCR 预填', () => {
  const SLIP_URL = '/api/v1/uploads/file?p=private%2F2026%2F12%2Fslip.png';
  const OCR: Record<string, unknown> = { bankSerialNo: 'SN-20261201-0001', txDate: '2026-12-01', amount: '3000.00' };
  const btn = (w: any, text: string) => w.findAll('button').filter((b: any) => b.text() === text);
  const slipFile = () => new File(['x'], 'slip.png', { type: 'image/png' });

  beforeEach(() => {
    mockPRList.mockResolvedValue({ data: [makePR({ id: 9, pr_no: 'PR-OCR', approval_status: 'APPROVED', amount: '3000.00', prepay_offset: '0.00', paid_total: '0.00' })], total: 1 });
    mockPrepayList.mockResolvedValue({ data: [], total: 0 });
    mockPrepayGetBalance.mockResolvedValue(0);
    mockPRGetRecords.mockResolvedValue({ data: [] });
    mockSlipUpload.mockReset().mockResolvedValue({ data: { url: SLIP_URL } });
    mockSlipOcr.mockReset().mockResolvedValue({ data: { ...OCR } });
    mockPRAddRecord.mockReset().mockResolvedValue({ data: { balance: 0 } });
    mockPRAttachSlip.mockReset().mockResolvedValue({ data: { auto_paid: 3000 } });
    ElMessageMock.success.mockClear();
    localStorage.clear();
  });

  it('财务付款传水单：调 /payments/ocr-slip，预填流水号/付款日期/金额并提示核对；保存记录带 bank_serial_no', async () => {
    const w: any = mountViewAs(UserRole.FINANCE, 3);
    await vi.waitFor(() => expect(w.text()).toContain('PR-OCR'));
    await btn(w, '付款')[0].trigger('click');
    await flushPromises();
    const file = slipFile();
    await w.vm.uploadSlipFile(file);
    await flushPromises();

    expect(mockSlipUpload).toHaveBeenCalledWith(file, { sensitive: true });
    expect(mockSlipOcr).toHaveBeenCalledWith(file);
    expect(w.vm.slipBankSerialNo).toBe('SN-20261201-0001');
    expect(w.vm.payForm.pay_date).toBe('2026-12-01');
    expect(w.vm.payForm.amount).toBe(3000);
    expect(w.vm.slipOcrNote).toContain('OCR 已预填');
    expect(w.text()).toContain('OCR 已预填');
    // 预填字段要有浅绿高亮（流水号/付款日期/金额）
    expect(w.findAll('.ocr-filled').length).toBeGreaterThanOrEqual(2);

    await w.vm.doAddRecord();
    await flushPromises();
    expect(mockPRAddRecord).toHaveBeenCalledWith(9, expect.objectContaining({
      bank_serial_no: 'SN-20261201-0001', pay_date: '2026-12-01', amount: 3000,
      slip_url: expect.stringContaining('slip.png'),
    }));
  });

  it('业务传水单（只挂水单）：流水号预填并随 attachSlip 提交，不改付款日期/金额', async () => {
    const w: any = mountViewAs(UserRole.BUSINESS, 42);
    await vi.waitFor(() => expect(w.text()).toContain('PR-OCR'));
    await btn(w, '传水单')[0].trigger('click');
    await flushPromises();
    const formBefore = { ...w.vm.payForm };
    await w.vm.uploadSlipFile(slipFile());
    await flushPromises();
    expect(w.vm.slipBankSerialNo).toBe('SN-20261201-0001');
    expect(w.vm.payForm.pay_date).toBe(formBefore.pay_date);
    expect(w.vm.payForm.amount).toBe(formBefore.amount);

    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValueOnce('confirm' as any);
    await w.vm.doAttachSlip();
    await flushPromises();
    expect(mockPRAttachSlip).toHaveBeenCalledWith(9, SLIP_URL, 'SN-20261201-0001');
    confirm.mockRestore();
  });

  it('OCR 失败不阻断水单上传：提示手工填写，流水号手输后照样保存', async () => {
    mockSlipOcr.mockRejectedValueOnce(new Error('识别服务不可用'));
    const w: any = mountViewAs(UserRole.FINANCE, 3);
    await vi.waitFor(() => expect(w.text()).toContain('PR-OCR'));
    await btn(w, '付款')[0].trigger('click');
    await flushPromises();
    await w.vm.uploadSlipFile(slipFile());
    await flushPromises();
    expect(mockSlipOcr).toHaveBeenCalled();
    expect(w.vm.slipOcrNote).toContain('识别失败');
    expect(w.vm.slipBankSerialNo).toBe('');
    w.vm.slipBankSerialNo = 'HAND-0001';
    await w.vm.doAddRecord();
    expect(mockPRAddRecord).toHaveBeenCalledWith(9, expect.objectContaining({ bank_serial_no: 'HAND-0001' }));
  });

  it('付款申请详情展示水单流水号（单头与付款记录）', async () => {
    mockPRList.mockResolvedValue({ data: [makePR({ id: 11, pr_no: 'PR-DETAIL-OCR', approval_status: 'PAID' })], total: 1 });
    mockPRGetDetail.mockResolvedValue({ data: {
      ...makePR({ id: 11, pr_no: 'PR-DETAIL-OCR', approval_status: 'PAID' }),
      bank_serial_no: 'SN-DETAIL-1',
      records: [{ id: 1, pay_method: 'BANK', pay_date: '2026-12-01', amount: '3000.0000', bank_serial_no: 'SN-DETAIL-1' }],
    } });
    const w: any = mountViewAs(UserRole.FINANCE, 3);
    await vi.waitFor(() => expect(w.text()).toContain('PR-DETAIL-OCR'));
    await btn(w, '详情')[0].trigger('click');
    await vi.waitFor(() => expect(w.text()).toContain('SN-DETAIL-1'));
  });

  it('创建预付款：FileUpload 上传成功事件触发 OCR，预填流水号/付款日期/金额（未挂合同时）', async () => {
    const w: any = mountViewAs(UserRole.FINANCE, 3);
    await flushPromises();
    await btn(w, '创建预付款')[0].trigger('click');
    await flushPromises();
    await w.vm.onPrepaySlipUploaded({ file: slipFile() });
    await flushPromises();
    expect(mockSlipOcr).toHaveBeenCalled();
    expect(w.vm.prepayForm.bank_serial_no).toBe('SN-20261201-0001');
    expect(w.vm.prepayForm.pay_date).toBe('2026-12-01');
    expect(w.vm.prepayForm.amount).toBe(3000);
    expect(w.vm.prepayOcrNote).toContain('OCR 已预填');
  });
});

// ===== 需求 2（2026-12-09）：预付款余额横幅拆解 + 明细浮层 =====
// 原横幅只显示跨合同预付池合计（S171 案例 ¥124,520），业务拿它跟单张合同（定金 86,000）对不上。
// 新口径：工厂合计 +（选了合同时）关联本合同估算额，并给只读明细；拆解接口失败仍要能填表单。
describe('需求2 预付款余额拆解横幅与明细浮层（2026-12-09）', () => {
  const BREAKDOWN = {
    factory_balance: 124520,
    open_count: 2,
    contract_balance: 86000,
    items: [
      { id: 1, pay_date: '2026-09-01', amount: 86000, used_amount: 0, balance: 86000, contract_nos: ['HT-20260901-002'], is_multi_contract: false, remark: '定金' },
      { id: 2, pay_date: '2026-09-10', amount: 38520, used_amount: 0, balance: 38520, contract_nos: ['HT-20260801-001', 'HT-20260815-003'], is_multi_contract: true, remark: null },
    ],
  };
  beforeEach(() => {
    mockPrepayList.mockResolvedValue({ data: [], total: 0 });
    mockPRList.mockResolvedValue({ data: [], total: 0 });
    mockPrepayGetBalance.mockReset();
    mockPrepayBalanceBreakdown.mockReset();
    localStorage.clear();
  });
  afterEach(() => { vi.clearAllMocks(); mockRoute.params = {}; mockRoute.query = {}; });
  async function openPR(fid = 5) {
    const w: any = mountView(UserRole.BUSINESS);
    await flushPromises();
    const vm = w.vm as any;
    vm.openCreatePR();
    vm.prForm.factory_id = fid;
    await flushPromises();
    return { w, vm };
  }

  it('未选合同：横幅＝工厂跨合同合计 + 笔数，并给出「查看明细 / 选择说明」', async () => {
    mockPrepayBalanceBreakdown.mockResolvedValue({ data: BREAKDOWN });
    const { w, vm } = await openPR();
    expect(mockPrepayBalanceBreakdown).toHaveBeenLastCalledWith(5, undefined);
    expect(vm.prPrepayBalance).toBe(124520);
    expect(w.text()).toContain('该工厂全部未冲抵预付款余额 ¥124520.00（跨合同合计，共 2 笔）');
    expect(w.text()).toContain('查看明细');
    expect(w.text()).toContain('其他预付款需手工选择');
    w.unmount();
  });

  it('已选合同：横幅再点出「其中关联本合同约 ¥多少」', async () => {
    mockPrepayBalanceBreakdown.mockResolvedValue({ data: BREAKDOWN });
    const { w, vm } = await openPR();
    vm.onPrPickContract({ id: 189, factory_id: 5, contract_no: 'HT-20260901-002' });
    await flushPromises();
    expect(mockPrepayBalanceBreakdown).toHaveBeenLastCalledWith(5, 189);
    expect(w.text()).toContain('该工厂全部未冲抵预付款余额 ¥124520.00（跨合同共 2 笔；其中关联本合同约 ¥86000.00）');
    w.unmount();
  });

  it('「查看明细」只读浮层列付款日期/关联合同/预付/已冲抵/可冲抵/备注，不离开表单', async () => {
    mockPrepayBalanceBreakdown.mockResolvedValue({ data: BREAKDOWN });
    const { w, vm } = await openPR();
    await w.findAll('button').find((b: any) => b.text() === '查看明细')!.trigger('click');
    await flushPromises();
    expect(vm.prBalanceDetailVisible).toBe(true);
    expect(vm.createPRVisible).toBe(true); // 仍在新建付款申请表单上
    const txt = w.text();
    expect(txt).toContain('未冲抵预付款明细（只读）');
    expect(txt).toContain('HT-20260901-002');
    expect(txt).toContain('HT-20260801-001、HT-20260815-003');
    expect(txt).toContain('多合同合并');
    expect(txt).toContain('86000.00');
    expect(txt).toContain('38520.00');
    expect(txt).toContain('定金');
    await w.findAll('button').find((b: any) => b.text() === '关闭')!.trigger('click');
    expect(vm.prBalanceDetailVisible).toBe(false);
    w.unmount();
  });

  it('拆解接口失败：降级为原纯数字余额，不卡表单、不出现 NaN', async () => {
    mockPrepayBalanceBreakdown.mockRejectedValue(new Error('breakdown down'));
    mockPrepayGetBalance.mockResolvedValue({ data: 1000 });
    const { w, vm } = await openPR();
    expect(mockPrepayGetBalance).toHaveBeenLastCalledWith(5);
    expect(vm.prForm.factory_id).toBe(5);
    expect(vm.prPrepayBalance).toBe(1000);
    expect(w.text()).toContain('该工厂全部未冲抵预付款余额 ¥1000.00');
    expect(w.text()).not.toContain('查看明细'); // 没有明细数据就不给假入口
    expect(w.text()).not.toContain('NaN');
    w.unmount();
  });

  it('无可用预付：横幅不显示，也不出现 NaN', async () => {
    mockPrepayBalanceBreakdown.mockResolvedValue({ data: { factory_balance: 0, open_count: 0, contract_balance: null, items: [] } });
    const { w } = await openPR();
    expect(w.text()).not.toContain('该工厂全部未冲抵预付款余额');
    expect(w.text()).not.toContain('NaN');
    w.unmount();
  });

  it('「按款号选合同」下方提示超发尾款/按实发结算走「＋ 挑对账单」', async () => {
    mockPrepayBalanceBreakdown.mockResolvedValue({ data: BREAKDOWN });
    const { w } = await openPR();
    expect(w.text()).toContain('超发尾款或按实发结算，请点下方「＋ 挑对账单」按对账金额申请付款并冲抵预付。');
    w.unmount();
  });
});

// ===== 需求 3（2026-12-09）：创建预付款按比例快捷填入定金 =====
describe('需求3 创建预付款按比例快捷填入（2026-12-09）', () => {
  const balanceRow = (id: number, over: Record<string, unknown> = {}) => ({
    contract_id: id, contract_no: 'HT-' + id, currency: 'CNY', contract_amount: 10000,
    prepaid_amount: 0, cash_paid_amount: 0, remaining: 10000, reason: null, deposit_ratio: 0, ...over,
  });
  const btn = (w: any, text: string) => w.findAll('button').filter((b: any) => b.text() === text);
  beforeEach(() => {
    mockPrepayList.mockResolvedValue({ data: [], total: 0 });
    mockPRList.mockResolvedValue({ data: [], total: 0 });
    mockPrepayGetBalance.mockReset().mockResolvedValue(0);
    mockContractBalances.mockReset();
    ElMessageMock.info.mockClear();
    ElMessageMock.warning.mockClear();
    localStorage.clear();
  });
  afterEach(() => { vi.clearAllMocks(); mockRoute.params = {}; mockRoute.query = {}; });
  async function openPrepay(contracts: any[]) {
    mockContractBalances.mockResolvedValue({ data: { contracts, group_remaining: null, issues: [] } });
    const w: any = mountView(UserRole.FINANCE);
    await flushPromises();
    const vm = w.vm as any;
    vm.openCreatePrepay();
    await vm.onPrepayPickContracts(contracts.map((c) => ({ id: c.contract_id, factory_id: 5, contract_no: c.contract_no })));
    await flushPromises();
    return { w, vm };
  }

  it('30%：逐行 min(未付, 合同额×30%)，超 remaining 的按 remaining，底部汇总同步', async () => {
    const { w, vm } = await openPrepay([
      balanceRow(1, { contract_amount: 10000, remaining: 10000 }),
      balanceRow(2, { contract_amount: 20000, remaining: 1000 }),
    ]);
    expect(w.text()).toContain('按比例填入本次预付');
    await btn(w, '30%')[0].trigger('click');
    expect(vm.prepayAllocations[1]).toBe(3000);
    expect(vm.prepayAllocations[2]).toBe(1000); // 不超未付 1000
    expect(vm.prepayForm.amount).toBe(4000);
    expect(vm.prepayProblem).toBe('');
    w.unmount();
  });

  it('按合同定金%：逐行用各自 deposit_ratio（30% / 50%）', async () => {
    const { w, vm } = await openPrepay([
      balanceRow(1, { contract_amount: 10000, remaining: 10000, deposit_ratio: 30 }),
      balanceRow(2, { contract_amount: 20000, remaining: 20000, deposit_ratio: 50 }),
    ]);
    await btn(w, '按合同定金%')[0].trigger('click');
    expect(vm.prepayAllocations[1]).toBe(3000);
    expect(vm.prepayAllocations[2]).toBe(10000);
    expect(vm.prepayForm.amount).toBe(13000);
    w.unmount();
  });

  it('按合同定金%：所选合同全为 0% 时只提示、不清空已填金额', async () => {
    const { w, vm } = await openPrepay([
      balanceRow(1, { contract_amount: 10000, remaining: 10000, deposit_ratio: 0 }),
      balanceRow(2, { contract_amount: 20000, remaining: 20000, deposit_ratio: 0 }),
    ]);
    vm.setPrepayAllocation(1, 500);
    await btn(w, '按合同定金%')[0].trigger('click');
    expect(ElMessageMock.info).toHaveBeenCalledWith('所选合同定金比例均为 0%，请使用快捷比例或手工填写');
    expect(vm.prepayAllocations[1]).toBe(500);
    expect(vm.prepayAllocations[2]).toBe(20000); // 原有默认值也不动
    w.unmount();
  });

  it('全额未付：恢复每行 remaining；自定义比例 12.5% 与非法比例提示', async () => {
    const { w, vm } = await openPrepay([
      balanceRow(1, { contract_amount: 10000, remaining: 10000 }),
      balanceRow(2, { contract_amount: 20000, remaining: 20000 }),
    ]);
    await btn(w, '30%')[0].trigger('click');
    expect(vm.prepayForm.amount).toBe(3000 + 6000);
    await btn(w, '全额未付')[0].trigger('click');
    expect(vm.prepayAllocations[1]).toBe(10000);
    expect(vm.prepayAllocations[2]).toBe(20000);
    expect(vm.prepayForm.amount).toBe(30000);
    vm.prepayCustomRatio = 12.5;
    await btn(w, '应用')[0].trigger('click');
    expect(vm.prepayAllocations[1]).toBe(1250);
    expect(vm.prepayAllocations[2]).toBe(2500);
    const infoCalls = ElMessageMock.warning.mock.calls.length;
    vm.prepayCustomRatio = 0;
    await btn(w, '应用')[0].trigger('click');
    expect(ElMessageMock.warning.mock.calls.length).toBe(infoCalls + 1);
    expect(ElMessageMock.warning).toHaveBeenLastCalledWith('自定义比例须在 1~100 之间');
    expect(vm.prepayAllocations[1]).toBe(1250); // 非法比例不改已有输入
    w.unmount();
  });

  it('金额精度：合同额×比例按两位小数四舍五入，且不超未付', async () => {
    const { w, vm } = await openPrepay([balanceRow(1, { contract_amount: 1234.56, remaining: 5000 })]);
    vm.prepayCustomRatio = 30;
    await btn(w, '应用')[0].trigger('click');
    expect(vm.prepayAllocations[1]).toBe(370.37); // 1234.56×30% = 370.368 → 370.37
    expect(vm.prepayForm.amount).toBe(370.37);
    expect(Number.isFinite(vm.prepayForm.amount)).toBe(true);
    w.unmount();
  });

  it('合同余额待核（remaining 为空）时不出比例工具栏；底部「预付金额」旁有灰字说明', async () => {
    const { w } = await openPrepay([balanceRow(1, { remaining: null, reason: '历史合同分摊待核实' })]);
    expect(w.text()).not.toContain('按比例填入本次预付');
    expect(w.text()).toContain('由上方各合同「本次预付」自动汇总，请修改上表金额或使用上方比例快捷填入');
    w.unmount();
  });
});

describe('PaymentListView · #220 预付款编辑与删除', () => {
  beforeEach(() => {
    mockPrepayUpdate.mockReset().mockResolvedValue({ data: { id: 125 } });
    mockPrepayRemove.mockReset().mockResolvedValue({ data: { deleted: true, id: 125 } });
    mockContractBalances.mockReset();
    mockPrepayList.mockResolvedValue({ data: [], total: 0 });
    mockPRList.mockResolvedValue({ data: [], total: 0 });
  });

  it('经办人可编辑/删除本人未冲抵未传水单的预付款；他人业务员不可见；已冲抵或已传水单时隐藏删除', async () => {
    const w = mountViewAs(UserRole.BUSINESS, 20);
    const vm = w.vm as any;

    const mineClean = { id: 125, factory_id: 10, amount: 76860, used_amount: 0, balance: 76860, pay_date: '2026-12-11', created_by: 20, slip_count: 0, slip_url: null };
    const acts1 = vm.prepaymentActions(mineClean).filter((a: any) => !a.hidden).map((a: any) => a.label);
    expect(acts1).toContain('编辑');
    expect(acts1).toContain('删除');

    const mineSlipped = { ...mineClean, slip_count: 1 };
    const acts2 = vm.prepaymentActions(mineSlipped).filter((a: any) => !a.hidden).map((a: any) => a.label);
    expect(acts2).toContain('编辑');
    expect(acts2).not.toContain('删除');

    const othersClean = { ...mineClean, created_by: 99 };
    const acts3 = vm.prepaymentActions(othersClean).filter((a: any) => !a.hidden).map((a: any) => a.label);
    expect(acts3).not.toContain('编辑');
    expect(acts3).not.toContain('删除');

    w.unmount();
  });

  it('编辑预付款回显字段、查询合同余额传 exclude_prepayment_id，保存走 update 且校验不小于已冲抵金额', async () => {
    mockContractBalances.mockResolvedValue({
      data: {
        contracts: [{ contract_id: 101, contract_no: 'HT-101', currency: 'CNY', contract_amount: 100000, deposit_ratio: 30, prepaid_amount: 0, cash_paid_amount: 0, remaining: 100000 }],
        group_remaining: 100000, issues: [], unlinked_cash_count: 0,
      },
    });
    const w = mountView(UserRole.FINANCE);
    const vm = w.vm as any;
    vm.openEditPrepay({
      id: 125, factory_id: 10, amount: 30000, used_amount: 10000, balance: 20000,
      pay_date: '2026-12-11', remark: '旧备注', created_by: 20, slip_count: 0,
      contract_allocations: [{ contract_id: 101, contract_no: 'HT-101', amount: 30000 }],
    });
    await flushPromises();

    expect(vm.editingPrepayId).toBe(125);
    expect(vm.editingPrepayLockedFactory).toBe(true);
    expect(mockContractBalances).toHaveBeenCalledWith(10, [101], 125);
    expect(vm.prepayForm.amount).toBe(30000);

    // 金额改到小于已冲抵 10000 → prepayProblem 拦截
    vm.setPrepayAllocation(101, 5000);
    expect(vm.prepayProblem).toContain('不能小于已冲抵金额');

    // 改到合法值 35000 → 提交调用 prepaymentApi.update
    vm.setPrepayAllocation(101, 35000);
    expect(vm.prepayProblem).toBe('');
    vm.prepayForm.remark = '新备注';
    await vm.doCreatePrepay();
    expect(mockPrepayUpdate).toHaveBeenCalledWith(125, expect.objectContaining({
      factory_id: 10,
      amount: 35000,
      remark: '新备注',
      contract_ids: [101],
      contract_allocations: [{ contract_id: 101, amount: 35000 }],
    }));

    w.unmount();
  });

  it('#230/#231 非合同付款支持「补关联合同」，拉取同工厂合同提交绑定且保留原发票明细行展示', async () => {
    mockContractSearch.mockResolvedValue({
      data: [{ id: 268, contract_no: 'HT-20260916-007', factory_id: 119, style_nos: 'DTFW264043', total_amount: 3984.3 }],
    });
    mockPRLinkContract.mockResolvedValue({ data: { id: 85, contract_id: 268, contract_no: 'HT-20260916-007' } });
    const w = mountViewAs(UserRole.BUSINESS, 9);
    const vm = w.vm as any;

    const mineNoContract = makePR({ id: 85, pr_no: 'PR-NC-20261123-003', type: 'NO_CONTRACT', factory_id: 119, approval_status: 'APPROVED', created_by: 9, reconcile_id: null });
    const otherNoContract = { ...mineNoContract, created_by: 99 };
    const contractPR = { ...mineNoContract, type: 'CONTRACT', contract_id: 268 };
    const voidedPR = { ...mineNoContract, approval_status: 'VOIDED' };

    expect(vm.paymentActions(mineNoContract).some((a: any) => a.label === '补关联合同' && !a.hidden)).toBe(true);
    expect(vm.paymentActions(otherNoContract).some((a: any) => a.label === '补关联合同' && !a.hidden)).toBe(false);
    expect(vm.paymentActions(contractPR).some((a: any) => a.label === '补关联合同' && !a.hidden)).toBe(false);
    expect(vm.paymentActions(voidedPR).some((a: any) => a.label === '补关联合同' && !a.hidden)).toBe(false);

    await vm.openLinkContract(mineNoContract);
    expect(mockContractSearch).toHaveBeenCalledWith('', 119);
    expect(vm.linkContractOptions).toHaveLength(1);
    vm.linkContractId = 268;
    await vm.doLinkContract();
    expect(mockPRLinkContract).toHaveBeenCalledWith(85, 268);

    // 补关联转为 CONTRACT 后，原单行带发票号仍显示明细行
    vm.prDetail = { ...contractPR, lines: [{ id: 117, line_no: 1, invoice_no: '26322000008844278761', amount: 1439.9 }] };
    expect(vm.showDetailLines).toBeTruthy();
    w.unmount();
  });

  it('付款申请列表去掉「应付总额」并将「已付/余额」前移至「账期」前；预付款列表展示「我方抬头」', async () => {
    const prevCompanies = companyOptions.value;
    try {
      mockPrepayList.mockResolvedValue({
        data: [makePrepay({ id: 501, company_id: 1, factory_name: '测试工厂A' })],
        total: 1,
      });
      mockPRList.mockResolvedValue({
        data: [makePR({ id: 601, pr_no: 'PR-COL-001', company_id: 3, amount: '5000.00', prepay_offset: '0.00', actual_pay: '5000.00', paid_total: '1000.00' })],
        total: 1,
      });
      const w = mountView(UserRole.ADMIN);
      companyOptions.value = [
        { id: 1, name: '南京达泰服装有限公司' } as any,
        { id: 3, name: '江苏滔远体育户外用品有限公司' } as any,
      ];
      await vi.waitFor(() => expect(w.text()).toContain('PR-COL-001'));
      await flushPromises();

      const tables = w.findAllComponents({ name: 'ElTable' });
      // 预付款管理表：含「我方抬头」列并显示公司名称
      const prepayLabels = tables[0].findAllComponents({ name: 'ElTableColumn' }).map((c) => c.props('label'));
      expect(prepayLabels).toContain('我方抬头');
      expect(tables[0].text()).toContain('南京达泰服装有限公司');

      // 付款申请表：去掉「应付总额」列，且「已付/余额」排在「冲抵预付」后、「账期」「到期日」前
      const prLabels = tables[1].findAllComponents({ name: 'ElTableColumn' }).map((c) => c.props('label'));
      expect(prLabels).not.toContain('应付总额');
      expect(prLabels.indexOf('已付/余额')).toBeGreaterThan(prLabels.indexOf('冲抵预付'));
      expect(prLabels.indexOf('已付/余额')).toBeLessThan(prLabels.indexOf('账期'));
      expect(prLabels.indexOf('已付/余额')).toBeLessThan(prLabels.indexOf('到期日'));
      w.unmount();
    } finally {
      companyOptions.value = prevCompanies;
    }
  });
});
