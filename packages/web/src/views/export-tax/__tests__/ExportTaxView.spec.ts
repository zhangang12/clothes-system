/**
 * 出口退税三源自动对账与闭环 — 4-Tab 工作台前端单测。
 * 覆盖：4 Tab 切换 / URL Query 初始化筛选 / 业务员只读隐藏写操作 / 核销弹窗分摊不一致禁用 /
 *       单票核对 linked_records 系统核验条渲染。
 */
import { mount, flushPromises } from '@vue/test-utils';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import ElementPlus from 'element-plus';
import ExportTaxView from '../ExportTaxView.vue';
import ConfirmMatchDialog from '../components/ConfirmMatchDialog.vue';
import InvoiceChecklist from '@/views/invoice/InvoiceChecklist.vue';
import { commonStubs } from '@/test-utils/el-stubs';
import { useAuthStore } from '@/stores/auth';
import { UserRole } from '@i9/types';
import { currentCompany } from '@/utils/companyScope';

const mockRoute: any = { query: {}, params: {} };
const mockReplace = vi.fn();
vi.mock('vue-router', () => ({
  useRoute: () => mockRoute,
  useRouter: () => ({
    replace: mockReplace,
    push: vi.fn(),
    resolve: (route: any) => ({ href: typeof route === 'string' ? route : route.path }),
  }),
}));

const api = vi.hoisted(() => ({
  list: vi.fn(), preview: vi.fn(), confirm: vi.fn(),
  uploadPreview: vi.fn(), uploadConfirm: vi.fn(),
  listInvoices: vi.fn(), bindInvoiceContract: vi.fn(), listBankStatements: vi.fn(),
  reconcile: vi.fn(), reconcileDetail: vi.fn(), settlementCandidates: vi.fn(),
  confirmMatch: vi.fn(), syncMatchSettlement: vi.fn(), revokeMatch: vi.fn(),
}));
vi.mock('@/api/exportTax', () => ({ exportTaxApi: api }));
vi.mock('@/api', () => ({ errToast: vi.fn() }));

const invoiceApi = vi.hoisted(() => ({ check: vi.fn(), archive: vi.fn(), removeCheckDoc: vi.fn() }));
vi.mock('@/api/exportInvoice', () => ({ exportInvoiceApi: invoiceApi }));
vi.mock('@/utils/docExcel', () => ({ exportDocExcel: vi.fn() }));

const summary = {
  pendingRefundTotal: 68420,
  readyCount: 2,
  unmatchedInvoiceLines: 5,
  openBankCount: 3,
  openBankTotal: 89200,
};

const suggestion = {
  type: 'EXACT_SINGLE',
  bankStatementId: 11,
  bankSerialNo: '0121G2950000001',
  txDate: '2026-12-09',
  creditAmount: 20424.96,
  remainingAmount: 20424.96,
  contracts: [{ contractNo: 'S26DTX0107', refundableTotal: 20424.96, exportDate: '2026-11-20' }],
};

const reconcileRow = {
  contractNo: 'S26DTX0107',
  declarationCount: 2,
  declaredQty: 4312,
  declaredUsd: 26580.4,
  declaredRmb: 178354.48,
  exportDate: '2026-11-20',
  taxStatus: '可使用',
  invoiceLineCount: 2,
  invoiceCount: 2,
  invoicedQty: 4312,
  invoicedTotalAmount: 177540,
  refundableTotal: 20424.96,
  sellerNames: ['江苏滔远供应链有限公司'],
  abnormalInvoiceCount: 0,
  invoiceCheckStatus: 'MATCHED',
  diffDetails: [],
  reconcileStatus: 'READY_TO_MATCH',
  taxSyncReminder: false,
  matchedAmount: 0,
  matchedAt: null,
  bankSerialNo: null,
  settlementSynced: false,
  matchId: null,
  suggestion,
};

const candidates = {
  contractNo: 'S26DTX0107',
  amount: 20424.96,
  totalOrderAmount: 177540,
  hasSettlement: true,
  items: [
    { settlementId: 1, settlementNo: 'JS-20261201-001', orderId: 101, orderNo: 'O-20261001-001', styleNo: 'A001',
      orderAmount: 132000, defaultAmount: 15185.84, refundStatus: 'ESTIMATED', taxRefund: 0, actualRefund: 0,
      profitReviewedAt: null, writable: true },
    { settlementId: 2, settlementNo: 'JS-20261201-002', orderId: 102, orderNo: 'O-20261001-002', styleNo: 'A002',
      orderAmount: 45540, defaultAmount: 5239.12, refundStatus: 'ESTIMATED', taxRefund: 0, actualRefund: 0,
      profitReviewedAt: null, writable: true },
  ],
};

const detail = {
  contractNo: 'S26DTX0107',
  declarations: [
    { declarationNo: '223120260005228389001', contractNo: 'S26DTX0107', exportDate: '2026-11-20', goodsName: '女上衣',
      quantity: 3300, usdAmount: 16600, rmbAmount: 100000, taxState: '已使用', sourceValues: {} },
  ],
  invoices: [
    { id: 1, invoiceNo: '26322000000000000001', lineSeq: 1, sellerTaxNo: null, sellerName: '江苏滔远供应链有限公司',
      buyerTaxNo: null, buyerName: '南京达泰服装有限公司', issueDate: '2026-11-20', taxCategoryCode: null,
      goodsName: '*服装*女上衣', goodsNameNorm: '女上衣', unit: '件', quantity: 3300, unitPrice: 35.39823,
      amount: 116814.2, taxRate: 13, taxAmount: 15185.84, totalAmount: 132000, refundableAmount: 15185.84,
      invoiceStatus: '正常', isPositive: 1, remark: 'S26DTX0107', contractNo: 'S26DTX0107', matchSource: 'AUTO_REMARK',
      sourceFile: '全量发票查询导出结果.xlsx' },
  ],
  matches: [],
  settlementCandidates: [],
  totals: { declaredQty: 4312, declaredUsd: 26580.4, declaredRmb: 178354.48, invoicedQty: 4312,
    invoicedTotalAmount: 177540, refundableTotal: 20424.96, matchedAmount: 0, diffAmount: -20424.96 },
  suggestion,
};

function setCompany() {
  currentCompany.value = { id: 7, name: '南京达泰服装有限公司' };
}
function mountAs(role: UserRole) {
  const pinia = createPinia();
  setActivePinia(pinia);
  useAuthStore().setAuth({ access_token: 't.' + btoa(JSON.stringify({ sub: 15 })) + '.t', role, real_name: '测试' });
  setCompany();
  return mount(ExportTaxView, { global: { plugins: [pinia, ElementPlus], stubs: commonStubs } });
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(mockRoute, { query: {}, params: {} });
  window.history.replaceState({}, '', '/');
  setCompany();
  api.reconcile.mockResolvedValue({ data: [reconcileRow], total: 1, summary });
  api.list.mockResolvedValue({ data: [], total: 0 });
  api.listInvoices.mockResolvedValue({ data: [], total: 0 });
  api.listBankStatements.mockResolvedValue({ data: [], total: 0 });
  api.settlementCandidates.mockResolvedValue({ data: candidates });
  api.reconcileDetail.mockResolvedValue({ data: detail });
  api.syncMatchSettlement.mockResolvedValue({ data: {} });
  api.confirmMatch.mockResolvedValue({ data: { matchIds: [1], settlementSynced: true, bankMatchStatus: 'MATCHED' } });
  invoiceApi.check.mockResolvedValue({ data: null });
});

describe('出口退税 4-Tab 工作台', () => {
  it('渲染 4 张 KPI 卡与 4 个页签，可切换并同步 URL Query（且不新增布局页签）', async () => {
    const w = mountAs(UserRole.FINANCE);
    await flushPromises();
    expect(w.findAll('.kpi-card')).toHaveLength(4);
    const tabs = w.findAll('.tab-btn');
    expect(tabs).toHaveLength(4);
    expect(tabs[0].text()).toContain('三源对账闭环');
    expect(tabs[1].text()).toContain('报关明细');
    expect(tabs[2].text()).toContain('退税进项发票');
    expect(tabs[3].text()).toContain('银行退库流水');
    // 首屏 Tab1 拉对账列表，summary 驱动 KPI
    expect(api.reconcile).toHaveBeenCalled();
    expect(w.text()).toContain('S26DTX0107');
    expect(w.text()).toContain('¥20,424.96');

    await w.get('[data-tab="invoices"]').trigger('click');
    await flushPromises();
    expect(w.get('[data-tab-panel]').attributes('data-tab-panel')).toBe('invoices');
    expect(api.listInvoices).toHaveBeenCalledWith(expect.objectContaining({ page: 1, size: 20 }));
    // 内部 Tab 只写地址栏（replaceState），不得 router.replace，否则 MainLayout 会新增布局页签
    expect(new URLSearchParams(window.location.search).get('tab')).toBe('invoices');
    expect(mockReplace).not.toHaveBeenCalled();

    await w.get('[data-tab="bank"]').trigger('click');
    await flushPromises();
    expect(w.get('[data-tab-panel]').attributes('data-tab-panel')).toBe('bank');
    expect(api.listBankStatements).toHaveBeenCalled();

    await w.get('[data-tab="declarations"]').trigger('click');
    await flushPromises();
    expect(w.get('[data-tab-panel]').attributes('data-tab-panel')).toBe('declarations');
    expect(api.list).toHaveBeenCalled();
    expect(new URLSearchParams(window.location.search).get('tab')).toBe('declarations');
    expect(mockReplace).not.toHaveBeenCalled();
    w.unmount();
  });

  it('打开三源明细抽屉：三段对照（报关 / 进项专票 / 退库回写）与合同号', async () => {
    const w = mountAs(UserRole.FINANCE);
    await flushPromises();
    await w.get('.contract-link').trigger('click');
    await flushPromises();
    expect(api.reconcileDetail).toHaveBeenCalledWith('S26DTX0107');
    expect(w.text()).toContain('电子税务局报关明细');
    expect(w.text()).toContain('电子税务局进项专票明细');
    expect(w.text()).toContain('银行电子退库与结算回写');
    expect(w.text()).toContain('26322000000000000001');
    w.unmount();
  });

  it('一键导入弹窗：拖拽区与三类原始文件提示', async () => {
    const w = mountAs(UserRole.FINANCE);
    await flushPromises();
    await w.get('.page-head .el-button').trigger('click');
    await flushPromises();
    expect(w.text()).toContain('电子税务局报关单');
    expect(w.text()).toContain('全量发票查询导出结果');
    expect(w.text()).toContain('银行对账流水（自动筛电子退库）');
    expect(w.text()).toContain('确认导入');
    w.unmount();
  });

  it('从单票核对跳入：按 ?tab=invoices&keyword=S26DTX0107 初始化并自动筛选', async () => {
    Object.assign(mockRoute, { query: { tab: 'invoices', keyword: 'S26DTX0107' } });
    const w = mountAs(UserRole.FINANCE);
    await flushPromises();
    expect(w.get('[data-tab-panel]').attributes('data-tab-panel')).toBe('invoices');
    expect(api.listInvoices).toHaveBeenCalledWith(expect.objectContaining({ keyword: 'S26DTX0107' }));
    w.unmount();
  });

  it('业务员只读：隐藏导入/一键核销/撤销等写操作，保留明细查看；财务可见', async () => {
    const biz = mountAs(UserRole.BUSINESS);
    await flushPromises();
    expect(biz.text()).toContain('S26DTX0107');
    const bizOps = biz.findAll('.row-ops .el-button').map((button) => button.text());
    expect(bizOps).toContain('明细');
    expect(bizOps).not.toContain('一键核销');
    expect(bizOps).not.toContain('撤销');
    expect(biz.text()).not.toContain('一键导入原始文件');
    biz.unmount();

    const finance = mountAs(UserRole.FINANCE);
    await flushPromises();
    expect(finance.text()).toContain('一键导入原始文件');
    expect(finance.findAll('.row-ops .el-button').map((button) => button.text())).toContain('一键核销');
    finance.unmount();
  });

  it('核销弹窗：结算单分摊合计与本次核销金额不一致时禁用确认按钮', async () => {
    const w = mountAs(UserRole.FINANCE);
    await flushPromises();
    await w.get('.row-ops .el-button').trigger('click');
    await flushPromises();
    const dialog = w.findComponent(ConfirmMatchDialog);
    const inputs = dialog.findAllComponents({ name: 'ElInputNumber' });
    // 第 1 个是本次核销金额，后两个是两张结算单的分摊金额
    expect(inputs.length).toBe(3);
    const confirmButton = () => dialog.findAll('button').find((button) => button.text().includes('确认核销'));
    expect(confirmButton()?.attributes('disabled')).toBeUndefined();
    expect(dialog.text()).toContain('分摊合计');
    expect(dialog.text()).toContain('¥20,424.96');

    // 分摊只差一分钱也不能提交
    await inputs[1].vm.$emit('update:modelValue', 15185.83);
    await flushPromises();
    expect(dialog.text()).toContain('分摊合计');
    expect(dialog.text()).toContain('差额');
    expect(confirmButton()?.attributes('disabled')).toBeDefined();
    w.unmount();
  });
});

describe('分笔退库补回写', () => {
  const mountSync = () => mount(ConfirmMatchDialog, {
    props: {
      modelValue: true, mode: 'sync',
      row: { ...reconcileRow, matchId: 11, matchedAmount: 20424.96 } as any,
      detail: { ...detail, matches: [{ matchId: 11, pendingFragments: true }] } as any,
    },
    global: { plugins: [ElementPlus], stubs: commonStubs },
  });

  it('同批仍有分片未回写时，本笔仅登记到账', async () => {
    const w = mountSync();
    await flushPromises();
    expect(w.text()).toContain('暂不办结');
    await w.findAll('button').find(b => b.text().includes('确认回写'))!.trigger('click');
    expect(api.syncMatchSettlement).toHaveBeenCalledWith(11, { settlementAllocations: [
      { settlementId: 1, amount: 15185.84, complete: false },
      { settlementId: 2, amount: 5239.12, complete: false },
    ] });
    w.unmount();
  });

  it('候选结算单均已锁定时禁用回写', async () => {
    api.settlementCandidates.mockResolvedValueOnce({ data: {
      ...candidates, items: candidates.items.map(item => ({ ...item, writable: false })),
    } });
    const w = mountSync();
    await flushPromises();
    expect(w.findAll('button').find(b => b.text().includes('确认回写'))?.attributes('disabled')).toBeDefined();
    w.unmount();
  });
});

describe('单票核对 linked_records', () => {
  it('系统核验记录以浅绿条展示并可查看（携带 invoice_company）', async () => {
    invoiceApi.check.mockResolvedValue({
      data: {
        invoice_no: 'S26DTX0107',
        summary: { closed: false, business_done: false, headline: '待核对', todo_count: 0, archive_count: 2, archive_required: 2, blockers: [], missing_archives: [] },
        stages: [],
        archives: [
          {
            kind: '报关单', required: true, status: 'done', source_files: [], uploaded_docs: [],
            linked_records: [{
              label: '电子税务局报关单（2 条 · 4,312 件）',
              detail: 'USD 26,580.40 · 状态：已使用',
              route: '/export-tax?tab=declarations&keyword=S26DTX0107',
            }],
          },
          {
            kind: '采购发票', required: true, status: 'done', source_files: [], uploaded_docs: [],
            linked_records: [{
              label: '电子税务局进项专票（2 行）',
              detail: '价税 ¥177,540.00 · 应退 ¥20,424.96',
              route: '/export-tax?tab=invoices&keyword=S26DTX0107',
            }],
          },
        ],
      },
    });
    const w = mount(InvoiceChecklist, {
      props: { invoiceId: 1, canArchive: true },
      global: { plugins: [ElementPlus], stubs: { ...commonStubs, FilePreviewDialog: true } },
    });
    await flushPromises();
    await w.get('.toggle').trigger('click');
    const strips = w.findAll('.linked-record');
    expect(strips).toHaveLength(2);
    expect(w.text()).toContain('电子税务局报关单（2 条 · 4,312 件）');
    expect(w.text()).toContain('应退 ¥20,424.96');
    expect(w.text()).not.toContain('待补原件');
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    await strips[0].get('.linked-view').trigger('click');
    expect(open).toHaveBeenCalledWith(
      '/export-tax?tab=declarations&keyword=S26DTX0107&invoice_company=7', '_blank', 'noopener');
    open.mockRestore();
    w.unmount();
  });
});
