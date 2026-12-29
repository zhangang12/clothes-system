import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ElementPlus from 'element-plus';
import QuoteCopyLinesDialog from '../QuoteCopyLinesDialog.vue';
import { useAuthStore } from '@/stores/auth';
import { UserRole } from '@i9/types';
import { ElSelectStub, ElOptionStub, ElTabsStub, ElTabPaneStub, ElDialogStub } from '@/test-utils/el-stubs';

const mockQuoteList = vi.fn();
const mockQuoteGet = vi.fn();

vi.mock('@/api/quote', () => ({
  quoteApi: {
    list: (...a: any[]) => mockQuoteList(...a),
    get: (...a: any[]) => mockQuoteGet(...a),
  },
}));

const sampleQuotes = [
  { id: 7, quote_no: 'Q-20261229-007', style_no: 'CURRENT-STYLE', status: 'DRAFT', customer_id: 10 },
  { id: 19, quote_no: 'Q-20261229-019', style_no: 'FW27-M-1-CAZ-19', middleman_name: '客户甲', status: 'DRAFT', customer_id: 10, inquiry_date: '2026-12-29' },
  { id: 20, quote_no: 'Q-20261229-020', style_no: 'VOID-STYLE', status: 'VOID', customer_id: 10 },
  { id: 21, quote_no: 'Q-20261229-021', style_no: 'FW27-W-2-OTHER', middleman_name: '客户乙', status: 'QUOTED', customer_id: 22 },
];

const quote19Detail = {
  id: 19,
  quote_no: 'Q-20261229-019',
  style_no: 'FW27-M-1-CAZ-19',
  middleman_name: '客户甲',
  status: 'DRAFT',
  items: [
    { id: 101, item_name: '水洗PU革', part: '大身', supplier: '甲面料厂', unit: '米', quote_usage: '1.3200', rmb_price: '22.5000', loss_rate: '3.00' },
    { id: 102, item_name: '主标', part: '主标垫布上', supplier: '商标厂', unit: '个', quote_usage: '1.0000', rmb_price: '0.7900', loss_rate: '3.00', sample_material_id: 888 },
    { id: 103, item_name: '胶袋', part: '1件1包装', supplier: '包装厂', unit: '个', quote_usage: '1.0000', rmb_price: '0.5000', loss_rate: '3.00' },
  ],
  fees: [
    { id: 201, fee_name: '加工费', rmb_price: '30.0000', quote_usage: '1.0000' },
    { id: 202, fee_name: '包装', rmb_price: '2.0000', quote_usage: '1.0000' },
    { id: 203, fee_name: '运费', rmb_price: '2.0000', quote_usage: '1.0000' },
  ],
};

function mountDialog(props: { currentQuoteId?: number | null; currentMiddlemanId?: number | null } = { currentQuoteId: 7, currentMiddlemanId: 10 }) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const auth = useAuthStore();
  auth.setAuth({ access_token: 'tok', role: UserRole.BUSINESS, real_name: '业务员' });
  return mount(QuoteCopyLinesDialog, {
    props,
    global: {
      plugins: [pinia, ElementPlus],
      stubs: {
        teleport: true,
        ElSelect: ElSelectStub,
        ElOption: ElOptionStub,
        ElTabs: ElTabsStub,
        ElTabPane: ElTabPaneStub,
        ElDialog: ElDialogStub,
      },
    },
  });
}

describe('QuoteCopyLinesDialog 从其它报价勾选导入', () => {
  beforeEach(() => {
    sessionStorage.clear();
    mockQuoteList.mockResolvedValue({ data: sampleQuotes });
    mockQuoteGet.mockResolvedValue({ data: quote19Detail });
  });

  afterEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
  });

  it('打开后拉取来源报价，自动排除当前报价与已作废报价，支持切换仅看当前客户', async () => {
    const w = mountDialog();
    try {
      const vm = w.vm as any;
      await vm.open('items');
      await flushPromises();

      expect(mockQuoteList).toHaveBeenCalledWith({ page: 1, size: 30, list_view: 'daily' });
      const ids = vm.$.setupState.quoteOptions.map((q: any) => Number(q.id));
      expect(ids).toEqual([19, 21]);

      // 勾选「仅看当前客户」按 customer_id 重新检索
      vm.$.setupState.onlySameCustomer = true;
      vm.$.setupState.onToggleSameCustomer();
      await flushPromises();
      expect(mockQuoteList).toHaveBeenLastCalledWith({ page: 1, size: 30, list_view: 'daily', customer_id: 10 });
    } finally { w.unmount(); }
  });

  it('选定来源报价后可按品名筛选、跨页签同时勾选报价明细与费用，并按原行序输出', async () => {
    const w = mountDialog();
    try {
      const vm = w.vm as any;
      const st = vm.$.setupState;
      await vm.open('items');
      await flushPromises();

      st.selectedQuoteId = 19;
      st.onPickQuote(19);
      await flushPromises();

      expect(mockQuoteGet).toHaveBeenCalledWith(19, { silent: true });
      expect(st.sourceItems).toHaveLength(3);
      expect(st.sourceFees).toHaveLength(3);

      // 品名关键字筛选
      st.itemKeyword = '标';
      expect(st.filteredItems.map((r: any) => r.item_name)).toEqual(['主标']);
      st.itemKeyword = '';

      // 故意倒序勾选第 3 行、第 2 行，以及 2 行费用 → 输出须还原原表顺序
      st.onItemSelectionChange([st.sourceItems[2], st.sourceItems[1]]);
      st.onFeeSelectionChange([st.sourceFees[2], st.sourceFees[0]]);
      st.confirmImport();

      const emitted = w.emitted('import') as any[];
      expect(emitted).toHaveLength(1);
      const payload = emitted[0][0];
      expect(payload.sourceQuoteNo).toBe('Q-20261229-019');
      expect(payload.items.map((r: any) => r.item_name)).toEqual(['主标', '胶袋']);
      expect(payload.fees.map((f: any) => f.fee_name)).toEqual(['加工费', '运费']);
    } finally { w.unmount(); }
  });

  it('记住上次导入的来源报价与勾选行，在下一款打开时自动还原（费用入口仅还原费用行）', async () => {
    const w1 = mountDialog({ currentQuoteId: 7, currentMiddlemanId: 10 });
    try {
      const vm1 = w1.vm as any;
      const st1 = vm1.$.setupState;
      await vm1.open('items');
      await flushPromises();
      st1.selectedQuoteId = 19;
      st1.onPickQuote(19);
      await flushPromises();
      st1.onItemSelectionChange([st1.sourceItems[1], st1.sourceItems[2]]);
      st1.onFeeSelectionChange([st1.sourceFees[1]]);
      st1.confirmImport();
    } finally { w1.unmount(); }

    // 在新报价 #8 上从「报价明细」打开 → 自动载入 #19 并勾选上次 2 行明细 + 1 行费用
    const w2 = mountDialog({ currentQuoteId: 8, currentMiddlemanId: 10 });
    try {
      const vm2 = w2.vm as any;
      const st2 = vm2.$.setupState;
      await vm2.open('items');
      await flushPromises();

      expect(st2.selectedQuoteId).toBe(19);
      expect(st2.restoredHint).toContain('2 行报价明细');
      expect(st2.restoredHint).toContain('1 行费用明细');
      expect(st2.selectedItemRows.map((r: any) => r.item_name)).toEqual(['主标', '胶袋']);
      expect(st2.selectedFeeRows.map((f: any) => f.fee_name)).toEqual(['包装']);
    } finally { w2.unmount(); }

    // 从「费用明细」入口打开 → 只还原费用行，不误勾报价明细
    const w3 = mountDialog({ currentQuoteId: 8, currentMiddlemanId: 10 });
    try {
      const vm3 = w3.vm as any;
      const st3 = vm3.$.setupState;
      await vm3.open('fees');
      await flushPromises();

      expect(st3.activeTab).toBe('fees');
      expect(st3.selectedItemRows).toHaveLength(0);
      expect(st3.selectedFeeRows.map((f: any) => f.fee_name)).toEqual(['包装']);
    } finally { w3.unmount(); }
  });
});
