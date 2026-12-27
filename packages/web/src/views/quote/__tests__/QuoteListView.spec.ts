import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ElementPlus, { ElMessage, ElMessageBox, ElTooltip } from 'element-plus';
import QuoteListView from '../QuoteListView.vue';
import { useAuthStore } from '@/stores/auth';
import { currentCompany, initializeCompany, resetCompany } from '@/utils/companyScope';
import { companyScopeApi } from '@/api/companyScope';
import { quoteApi } from '@/api/quote';
import { UserRole } from '@i9/types';
import { commonStubs } from '@/test-utils/el-stubs';

// ── Mock vue-router ─────────────────────────────────────────────────────────
const mockPush = vi.fn();
const mockRoute = { params: {}, query: {} as Record<string, string> };
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: mockPush }),
  useRoute: () => mockRoute,
}));

// ── API mock ────────────────────────────────────────────────────────────────
const mockList = vi.fn();
const mockQuoteCreate = vi.fn().mockResolvedValue({ data: { id: 501 } });
vi.mock('@/api/quote', () => ({
  quoteApi: {
    list: (...a: any[]) => mockList(...a),
    get: vi.fn(),
    create: (...a: any[]) => mockQuoteCreate(...a),
    copy: vi.fn(),
    claimCompany: vi.fn().mockResolvedValue({ data: { id: 8, company_id: 1 } }),
    submit: vi.fn(),
    adjust: vi.fn(),
    approve: vi.fn(),
    remove: vi.fn(),
    importFromSample: vi.fn(),
    importBatch: vi.fn(),
  },
}));
vi.mock('@/api/sample', () => ({ sampleApi: { list: vi.fn() } }));
vi.mock('@/api/company', () => ({ companyApi: { getDefault: vi.fn() } }));
// 客户可见性探测（建报价前）：默认都看得见；个别用例把某个 id 设成「未授权」
const hiddenCustomers = new Set<number>();
vi.mock('@/api/customer', () => ({ customerApi: { get: vi.fn((id: number) => (hiddenCustomers.has(id) ? Promise.reject(new Error('404')) : Promise.resolve({ data: { id } }))) } }));

// 抓取写入 Blob 的 CSV 内容（套路同 utils/__tests__/sampleExcel.spec.ts）。
// 导出改成「当前筛选下全量、逐页拉取」（B152）后是异步的，这里要 await
async function captureBlob(fn: () => void | Promise<void>): Promise<string> {
  let captured = '';
  const OrigBlob = globalThis.Blob;
  // @ts-expect-error 测试替身
  globalThis.Blob = class { constructor(parts: any[]) { captured = parts.join(''); } };
  try { await fn(); } finally { globalThis.Blob = OrigBlob; }
  return captured;
}

function mountView(companyId?: number, role = UserRole.ADMIN) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const auth = useAuthStore();
  auth.setAuth({ access_token: 'tok', role, real_name: '测试用户' });
  if (companyId) currentCompany.value = { id: companyId, name: '测试公司' };
  return mount(QuoteListView, {
    global: { plugins: [pinia, ElementPlus], stubs: { ...commonStubs, RuleHint: true } },
  });
}

describe('#209 报价列表更正主体', () => {
  it('只从本公司报价打开关联预览，共享报价保留原入口', async () => {
    const rows = [
      { id: 7, company_id: 1, quote_no: 'Q-OWN', status: 'ORDERED' },
      { id: 8, company_id: null, quote_no: 'Q-SHARED', status: 'ORDERED' },
    ];
    mockList.mockResolvedValue({ data: rows, total: rows.length });
    const fromCompany = { id: 1, name: '甲公司' }, toCompany = { id: 2, name: '乙公司' };
    const preview = vi.spyOn(companyScopeApi, 'previewTransfer').mockResolvedValue({ data: {
      fromCompany, toCompany, documents: [{ kind: 'quotation', id: 7, label: '报价单', no: 'Q-OWN' }],
      blockers: [], version: 'reviewed',
    } });
    const wrapper = mountView(1, UserRole.BUSINESS);
    try {
      initializeCompany([fromCompany, toCompany], null);
      await flushPromises();
      const links = wrapper.findAll('button').filter(b => b.text() === '修改公司主体');
      expect(links).toHaveLength(1);
      expect(wrapper.text()).toContain('复制为本公司报价');
      await links[0].trigger('click');
      expect(preview).toHaveBeenCalledWith('quotation', 7, 2);
      expect(quoteApi.copy).not.toHaveBeenCalled();
    } finally {
      wrapper.unmount();
      preview.mockRestore();
      resetCompany();
    }
  });
});

describe('QuoteListView 导出 CSV', () => {
  beforeEach(() => {
    mockList.mockResolvedValue({ data: [], total: 0 });
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    HTMLAnchorElement.prototype.click = vi.fn();
  });

  afterEach(() => { vi.clearAllMocks(); });

  it('L22 回归：名称含内嵌双引号时转义为 ""，不再破列', async () => {
    mockList.mockResolvedValue({
      data: [{
        id: 1, quote_no: 'Q-20260719-001', middleman_name: '香港"恒升"贸易', buyer_name: 'B"2',
        style_no: 'ST-1', inquiry_date: '2026-07-01', quote_qty: 100, usd_total: 1234.5, status: 'DRAFT',
      }],
      total: 1,
    });
    const wrapper = mountView();
    await vi.waitFor(() => expect(wrapper.text()).toContain('Q-20260719-001'));

    const btn = wrapper.findAll('button').find((b) => b.text() === '导出');
    expect(btn).toBeTruthy();
    const csv = await captureBlob(async () => { await (wrapper.vm as any).exportCsv(); });

    // 内嵌引号翻倍（转义写法同 utils/exportAll.ts）
    expect(csv).toContain('"香港""恒升""贸易"');
    expect(csv).toContain('"B""2"');
    // 首字符 BOM（Excel 直接打开不乱码），表头同表体一并走引号包裹
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain('"报价单号","中间商"');
  });

  it('空列表导出只有表头一行', async () => {
    const wrapper = mountView();
    await vi.waitFor(() => expect(mockList).toHaveBeenCalled());

    const csv = await captureBlob(async () => { await (wrapper.vm as any).exportCsv(); });
    const lines = csv.replace(/^﻿/, '').split('\n');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('报价单号');
  });

  // ── B152：列表「导出」只导当前一页，文件名却像全量 ──
  it('B152 导出走全量分页拉取，不是只把当前页 20 行写出去', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, quote_no: `Q-${i + 1}`, status: 'DRAFT' }));
    const page2 = [{ id: 101, quote_no: 'Q-101', status: 'DRAFT' }];
    mockList.mockImplementation((p: any) => Promise.resolve(
      p?.page === 1 ? { data: page1, total: 101 } : { data: page2, total: 101 },
    ));
    const wrapper = mountView();
    await vi.waitFor(() => expect(mockList).toHaveBeenCalled());

    const csv = await captureBlob(async () => { await (wrapper.vm as any).exportCsv(); });
    const lines = csv.replace(/^﻿/, '').split('\n');
    expect(lines).toHaveLength(102);          // 表头 + 101 行，而不是一页 20/100 行
    expect(csv).toContain('"Q-101"');
    // 当前筛选条件要带进每一页的请求里
    expect(mockList).toHaveBeenCalledWith(expect.objectContaining({ page: 2, size: 100 }));
  });

  // ── B107 同类：点「搜索」不重置页码 ──
  it('B107 点搜索把页码拨回第 1 页', async () => {
    const wrapper: any = mountView();
    await vi.waitFor(() => expect(mockList).toHaveBeenCalled());
    wrapper.vm.query.page = 3;
    wrapper.vm.search();
    expect(wrapper.vm.query.page).toBe(1);
  });

  // ── B113：「从样衣建报价」选中后再搜别的关键字，点创建毫无反应 ──
  it('B113 选中样衣后又搜了别的关键字，点「创建」仍按选中的那张建单', async () => {
    const wrapper: any = mountView();
    await vi.waitFor(() => expect(mockList).toHaveBeenCalled());
    wrapper.vm.sampleOptions = [{ id: 7, sample_no: 'S-7', style_no: 'ST-7', customer_id: 42 }];
    wrapper.vm.fromSampleId = 7;
    wrapper.vm.onPickSample(7);
    wrapper.vm.sampleOptions = [{ id: 9, sample_no: 'S-9', style_no: 'ST-9', customer_id: 99 }]; // 又搜了别的关键字
    await wrapper.vm.createFromSample();
    expect(mockQuoteCreate).toHaveBeenCalledWith(expect.objectContaining({ sampleId: 7, middlemanId: 42 }));
  });

  it('样衣上的买家没授权给自己 → 不带买家照样建，并提示；中间商没授权 → 不发请求，说清找谁授权', async () => {
    const wrapper: any = mountView();
    await vi.waitFor(() => expect(mockList).toHaveBeenCalled());
    const warn = vi.spyOn(ElMessage, 'warning').mockImplementation(() => ({ id: '' } as any));
    hiddenCustomers.add(45);
    wrapper.vm.sampleOptions = [{ id: 7, style_no: 'ST-7', customer_id: '31', buyer_id: '45' }];
    wrapper.vm.onPickSample(7);
    await wrapper.vm.createFromSample();
    expect(mockQuoteCreate).toHaveBeenCalledWith(expect.objectContaining({ middlemanId: '31', buyerId: undefined, sampleId: 7 }));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('最终买家还没授权'));
    mockQuoteCreate.mockClear();
    hiddenCustomers.add(31);
    await wrapper.vm.createFromSample();
    expect(mockQuoteCreate).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('客户还没授权给你'));
    hiddenCustomers.clear();
    warn.mockRestore();
  });

  it('B113 一张都没选就点「创建」时给一句提示，而不是毫无反应', async () => {
    const wrapper: any = mountView();
    await vi.waitFor(() => expect(mockList).toHaveBeenCalled());
    const warn = vi.spyOn(ElMessage, 'warning').mockImplementation(() => ({ id: '' } as any));
    wrapper.vm.sampleOptions = [];
    wrapper.vm.fromSampleId = undefined;
    wrapper.vm.onPickSample(undefined);
    await wrapper.vm.createFromSample();
    expect(mockQuoteCreate).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('请先在下拉里选一张样衣'));
    warn.mockRestore();
  });

  it('#235 从样衣建报价搜样衣时传 exclude_abandoned=1 并过滤废弃样衣', async () => {
    const { sampleApi } = await import('@/api/sample');
    const spy = vi.spyOn(sampleApi, 'list').mockResolvedValueOnce({
      data: [
        { id: 1, sample_no: 'S-1', style_no: 'OK-1', status: 'SAMPLING' },
        { id: 2, sample_no: 'S-2', style_no: 'OLD-1', status: 'ABANDONED' },
      ],
    } as any);
    const wrapper: any = mountView();
    await vi.waitFor(() => expect(mockList).toHaveBeenCalled());
    await wrapper.vm.openFromSample();
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ exclude_abandoned: 1 }));
    expect(wrapper.vm.sampleOptions.map((s: any) => s.id)).toEqual([1]);
    spy.mockRestore();
  });
});

describe('报价列表 · 本人已收起', () => {
  beforeEach(() => {
    sessionStorage.clear();
    mockList.mockReset().mockResolvedValue({ data: [], total: 0 });
  });
  afterEach(() => {
    mockRoute.query = {};
    currentCompany.value = null;
    sessionStorage.clear();
  });

  it('同公司恢复收起视图与筛选，另一主体及登出重登使用各自的状态', async () => {
    const first = mountView(1);
    const vm = first.vm as any;
    vm.showHidden = true;
    vm.query.keyword = '款号A';
    vm.search();
    await flushPromises();
    first.unmount();

    const other = mountView(2);
    expect(mockList).toHaveBeenLastCalledWith(expect.objectContaining({ list_view: 'daily' }));
    expect((other.vm as any).query.keyword).toBe('');
    other.unmount();

    const back = mountView(1);
    expect(mockList).toHaveBeenLastCalledWith(expect.objectContaining({ list_view: 'hidden', keyword: '款号A' }));
    back.unmount();
    useAuthStore().clearAuth();
    const nextLogin = mountView(1);
    expect(mockList).toHaveBeenLastCalledWith(expect.objectContaining({ list_view: 'daily' }));
    nextLogin.unmount();
  });

  it('带参数跳转采用日常列表，临时调整不会覆盖此前保存的收起视图', async () => {
    sessionStorage.setItem('i9.list.quotes.company-1', JSON.stringify({ showHidden: true }));
    mockRoute.query = { from: 'detail' };
    const linked = mountView(1);
    expect(mockList).toHaveBeenLastCalledWith(expect.objectContaining({ list_view: 'daily' }));
    (linked.vm as any).query.keyword = '临时筛选';
    await flushPromises();
    linked.unmount();

    mockRoute.query = {};
    const back = mountView(1);
    expect(mockList).toHaveBeenLastCalledWith({ page: 1, size: 20, list_view: 'hidden' });
    back.unmount();
  });

  it('快速切换时，日常报价的迟到响应不能覆盖收起视图', async () => {
    let old!: (v: unknown) => void;
    mockList.mockImplementationOnce(() => new Promise(resolve => { old = resolve; }))
      .mockResolvedValueOnce({ data: [{ id: 9, quote_no: 'Q-HIDDEN' }], total: 1 });
    const w = mountView(1);
    const vm = w.vm as any;
    vm.showHidden = true;
    vm.search();
    await flushPromises();
    old({ data: [{ id: 3, quote_no: 'Q-DAILY' }], total: 1 });
    await flushPromises();
    expect(mockList.mock.calls.map(([params]) => params.list_view)).toEqual(['daily', 'hidden']);
    expect(vm.list.map((r: any) => r.quote_no)).toEqual(['Q-HIDDEN']);
    w.unmount();
  });
});

describe('历史共享标签说明（#219）', () => {
  it('历史共享报价的标签带悬浮说明：解释含义并指引「归属本公司」', async () => {
    const row = { id: 8, company_id: null, quote_no: 'Q-SHARED', status: 'DRAFT' };
    mockList.mockResolvedValue({ data: [row], total: 1 });
    const w = mountView(undefined, UserRole.ADMIN);
    try {
      await vi.waitFor(() => expect(w.text()).toContain('Q-SHARED'));
      const tips = w.findAllComponents(ElTooltip);
      const tip = tips.find(t => String(t.props('content') ?? '').includes('归属本公司'));
      expect(tip).toBeTruthy();
      const content = String(tip!.props('content'));
      expect(content).toContain('双主体分账');
      expect(content).toContain('可直接点击「归属本公司」');
      // 标签本身仍在原位置，不改变现有操作
      expect(w.findAll('.el-tag').some(t => t.text() === '历史共享')).toBe(true);
    } finally { w.unmount(); }
  });

  it('本公司报价不出现「历史共享」标签', async () => {
    mockList.mockResolvedValue({ data: [{ id: 9, company_id: 1, quote_no: 'Q-OWN', status: 'DRAFT' }], total: 1 });
    const w = mountView(1, UserRole.ADMIN);
    try {
      await vi.waitFor(() => expect(w.text()).toContain('Q-OWN'));
      expect(w.findAll('.el-tag').some(t => t.text() === '历史共享')).toBe(false);
    } finally { w.unmount(); }
  });
});

describe('历史共享报价直接归属本公司（#219 需求变更）', () => {
  it('共享报价操作列出现「归属本公司」；二次确认文案含当前公司，确认后调归属接口并刷新', async () => {
    const row = { id: 8, company_id: null, quote_no: 'Q-SHARED', status: 'DRAFT' };
    mockList.mockResolvedValue({ data: [row], total: 1 });
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as any);
    const w = mountView(1, UserRole.ADMIN);
    try {
      await vi.waitFor(() => expect(w.text()).toContain('Q-SHARED'));
      const claim = w.findAll('button').find(b => b.text() === '归属本公司');
      expect(claim).toBeTruthy();
      const loadsBefore = mockList.mock.calls.length;
      await claim!.trigger('click');
      await flushPromises();
      expect(confirm).toHaveBeenCalledWith(
        expect.stringContaining('确认将本报价归属至【测试公司】'),
        '归属本公司',
        expect.objectContaining({ confirmButtonText: '确认归属' }),
      );
      expect(confirm.mock.calls[0][0]).toContain('归属后将不再共享，另一家公司不可见');
      expect(quoteApi.claimCompany).toHaveBeenCalledWith(8);
      expect(mockList.mock.calls.length).toBeGreaterThan(loadsBefore);
    } finally { confirm.mockRestore(); w.unmount(); }
  });

  it('本公司报价不出现「归属本公司」按钮', async () => {
    mockList.mockResolvedValue({ data: [{ id: 9, company_id: 1, quote_no: 'Q-OWN', status: 'DRAFT' }], total: 1 });
    const w = mountView(1, UserRole.ADMIN);
    try {
      await vi.waitFor(() => expect(w.text()).toContain('Q-OWN'));
      expect(w.findAll('button').some(b => b.text() === '归属本公司')).toBe(false);
    } finally { w.unmount(); }
  });
});

describe('历史共享报价列表入口', () => {
  it.each([
    [UserRole.BUSINESS, 'DRAFT', 'QuoteEdit'], [UserRole.ADMIN, 'ADJUSTING', 'QuoteEdit'],
    [UserRole.BUSINESS, 'ORDERED', 'QuoteView'], [UserRole.FINANCE, 'DRAFT', 'QuoteView'],
  ] as const)('%s 打开 %s 跳转到 %s', async (role, status, expected) => {
    const row = { id: 8, company_id: null, quote_no: 'Q-SHARED', status };
    mockList.mockResolvedValue({ data: [row], total: 1 });
    const w = mountView(undefined, role);
    try {
      await vi.waitFor(() => expect(w.text()).toContain('Q-SHARED'));
      const edit = w.findAll('button').find(b => b.text() === '编辑');
      if (expected === 'QuoteEdit') {
        expect(edit).toBeDefined();
        await edit!.trigger('click');
      } else {
        expect(edit).toBeUndefined();
        (w.vm as any).goEdit(row);
      }
      expect(mockPush).toHaveBeenLastCalledWith({ name: expected, params: { id: 8 } });
    } finally { w.unmount(); }
  });
});
