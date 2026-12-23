import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ElementPlus, { ElMessage, ElMessageBox } from 'element-plus';
import { h, defineComponent, Fragment, Comment } from 'vue';
import type { VNode } from 'vue';
import OrderEditView from '../OrderEditView.vue';
import { commonStubs } from '@/test-utils/el-stubs';
import { useAuthStore } from '@/stores/auth';
import { UserRole } from '@i9/types';

// ── Mock vue-router（写法同 SettlementListView.spec）────────────────────────
const mockPush = vi.fn();
const mockReplace = vi.fn();
const mockRoute: any = { params: { id: '1' }, query: {}, meta: {} };
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
  useRoute: () => mockRoute,
}));

// ── API mocks ────────────────────────────────────────────────────────────────
const mockGet = vi.fn();
const mockUpdate = vi.fn().mockResolvedValue({ data: { id: 1 } });
const mockOrderCreate = vi.fn();
const mockAdvance = vi.fn();
const mockRevise = vi.fn();
const mockGenerate = vi.fn();
const mockImportFromQuote = vi.fn();
const mockUpdateMaterials = vi.fn().mockResolvedValue({ data: { saved: 1 } }); // #172
const mockUpdateCustomerPo = vi.fn(); // #176
const mockUpdatePoAllocation = vi.fn().mockResolvedValue({ data: {} }); // #177
const mockErrToast = vi.fn();
vi.mock('@/api', () => ({ errToast: (...a: any[]) => mockErrToast(...a) }));
vi.mock('@/api/order', () => ({
  orderApi: {
    get: (...a: any[]) => mockGet(...a),
    list: vi.fn().mockResolvedValue({ data: [], total: 0 }),
    create: (...a: any[]) => mockOrderCreate(...a),
    update: (...a: any[]) => mockUpdate(...a),
    importFromQuote: (...a: any[]) => mockImportFromQuote(...a),
    advance: (...a: any[]) => mockAdvance(...a),
    revise: (...a: any[]) => mockRevise(...a),
    updateMaterials: (...a: any[]) => mockUpdateMaterials(...a),
    updateCustomerPo: (...a: any[]) => mockUpdateCustomerPo(...a),
    updatePoAllocation: (...a: any[]) => mockUpdatePoAllocation(...a),
  },
}));
const mockQuoteGet = vi.fn().mockResolvedValue({ data: {} });
vi.mock('@/api/quote', () => ({ quoteApi: { list: vi.fn().mockResolvedValue({ data: [] }), get: (...a: any[]) => mockQuoteGet(...a) } }));
const mockFactorySelect = vi.fn().mockResolvedValue({ data: [] });
vi.mock('@/api/factory', () => ({ factoryApi: { select: (...a: any[]) => mockFactorySelect(...a) } }));
vi.mock('@/api/contract', () => ({ contractApi: {
  list: vi.fn().mockResolvedValue({ data: [] }),
  generateFromOrder: (...a: any[]) => mockGenerate(...a),
} }));
vi.mock('@/api/settlement', () => ({ settlementApi: { list: vi.fn().mockResolvedValue({ data: [] }) } }));
vi.mock('@/api/exportInvoice', () => ({ exportInvoiceApi: { list: vi.fn().mockResolvedValue({ data: [] }) } }));
const mockCustomsDocList = vi.fn().mockResolvedValue({ data: [] });
vi.mock('@/api/customsDoc', () => ({ customsDocApi: { list: (...a: any[]) => mockCustomsDocList(...a) } }));
vi.mock('@/utils/orderPrint', () => ({ printOrder: vi.fn() }));

// ── 带表尾合计的 ElTable stub ────────────────────────────────────────────────
// commonStubs 的 ElTable 不触发 summary-method，无法回归 H3（表尾「各PO合计」错位）。
// 这里从默认插槽的列 vnode 还原列定义（label/type，对齐真实 summary-method 入参 TableColumnCtx），
// 按 el-table 契约调用 summary-method 并渲染合计行。
function collectColumns(vnodes: VNode[]): Array<{ label?: string; type?: string }> {
  const out: Array<{ label?: string; type?: string }> = [];
  for (const v of vnodes) {
    if (v.type === Comment) continue; // v-if=false 占位（如只读时的选择列）
    if (v.type === Fragment) { out.push(...collectColumns(v.children as VNode[])); continue; } // v-for 的各 PO 列
    if (typeof v.type !== 'object' && typeof v.type !== 'function') continue; // 文本等杂项
    out.push({ label: (v.props as any)?.label, type: (v.props as any)?.type });
  }
  return out;
}

const ElTableSummaryStub = defineComponent({
  name: 'ElTable',
  props: {
    data: { type: Array, default: () => [] },
    showSummary: { type: Boolean, default: false },
    summaryMethod: { type: Function, default: null },
  },
  setup(props, { slots }) {
    return () => {
      const kids: any[] = [];
      if (props.showSummary && typeof props.summaryMethod === 'function') {
        const columns = collectColumns(slots.default?.() ?? []);
        const sums = (props.summaryMethod as any)({ columns, data: props.data }) as string[];
        kids.push(
          h('div', { class: 'matrix-summary-row' },
            sums.map((s, i) => h('span', { class: 'matrix-summary-cell', 'data-idx': i }, s))),
        );
      }
      return h('div', { class: 'el-table-stub' }, kids);
    };
  },
});

// ── Fixtures ─────────────────────────────────────────────────────────────────
const makeDetail = (status: string, pos: any[], rows: any[]) => ({
  order_no: 'O-2026-001',
  status,
  matrix: { matrix_data: { pos, rows } },
  materials: [],
});
const PO_A = { po_no: 'PO-A', destination: '', consignee: '' };
const PO_B = { po_no: 'PO-B', destination: '', consignee: '' };
const matrixRow = (qtys: any[]) => ({ style_no: 'KH-1', color: '黑', article: 'ART-1', size: 'S', qtys });

// 真实 ElDropdown 在 jsdom 中会触发递归更新（Maximum recursive updates）， stub 成纯渲染
const ElDropdownStub = { name: 'ElDropdown', template: '<div class="el-dropdown-stub"><slot /><slot name="dropdown" /></div>' };
const ElDropdownMenuStub = { name: 'ElDropdownMenu', template: '<div><slot /></div>' };
const ElDropdownItemStub = { name: 'ElDropdownItem', props: ['command'], template: '<div><slot /></div>' };

function mountView() {
  const pinia = createPinia();
  setActivePinia(pinia);
  return mount(OrderEditView, {
    global: {
      plugins: [pinia, ElementPlus],
      stubs: {
        ...commonStubs,
        ElTable: ElTableSummaryStub,
        ElDropdown: ElDropdownStub,
        ElDropdownMenu: ElDropdownMenuStub,
        ElDropdownItem: ElDropdownItemStub,
      },
    },
  });
}

async function summaryTexts(wrapper: any, expectedTotal: string) {
  await vi.waitFor(() => {
    const cells = wrapper.findAll('.matrix-summary-cell');
    expect(cells.length).toBeGreaterThan(0);
    expect(cells[cells.length - 1].text()).toBe(expectedTotal); // 等 load() 回填后再断言
  });
  return wrapper.findAll('.matrix-summary-cell').map((c: any) => c.text());
}

describe('OrderEditView · 尺码矩阵表尾合计（H3 回归）', () => {
  beforeEach(() => {
    mockRoute.params = { id: '1' };
    mockRoute.meta = {};
  });
  afterEach(() => { vi.clearAllMocks(); });

  it('单独刷新实发数不会覆盖手填采购量，BDS 订单号随订单保存', async()=>{
    const doc={...makeDetail('DRAFT',[PO_A],[matrixRow([5])]),bds_order_no:'BDS-09',
      materials:[{id:1,item_name:'拉链',final_purchase:12,shipped_qty:5}]};
    mockGet.mockResolvedValue({data:doc});
    const w:any=mountView();await flushPromises();
    expect(w.vm.form.materials[0].shippedQty).toBe(5);
    w.vm.form.materials[0].finalPurchase='18';
    mockGet.mockResolvedValueOnce({data:{materials:[{id:'1',shipped_qty:7}]}});
    await w.vm.refreshShipped();
    expect(w.vm.form.materials[0]).toMatchObject({shippedQty:7,finalPurchase:'18'});
    expect(w.vm.buildDto().bds_order_no).toEqual('BDS-09');
    expect(w.vm.buildDto().materials[0]).not.toHaveProperty('shipped_qty');
    w.unmount();
  });

  it('编辑态·单 PO：合计落在 PO 列，不串到「尺码」列', async () => {
    mockGet.mockResolvedValue({ data: makeDetail('DRAFT', [PO_A], [matrixRow([5]), matrixRow([2])]) });
    const wrapper = mountView();
    // 列序：[选择] 款号 颜色 洗标号 尺码 | PO-A | TOTAL
    expect(await summaryTexts(wrapper, '7')).toEqual(['', '各PO合计', '', '', '', '7', '7']);
  });

  it('编辑态·多 PO：每列显示本列合计', async () => {
    mockGet.mockResolvedValue({ data: makeDetail('DRAFT', [PO_A, PO_B], [matrixRow([3, 4]), matrixRow([1, 2])]) });
    const wrapper = mountView();
    // 列序：[选择] 款号 颜色 洗标号 尺码 | PO-A PO-B | TOTAL
    expect(await summaryTexts(wrapper, '10')).toEqual(['', '各PO合计', '', '', '', '4', '6', '10']);
  });

  it('只读态·单 PO：无选择列，合计仍对齐 PO 列', async () => {
    mockGet.mockResolvedValue({ data: makeDetail('DONE', [PO_A], [matrixRow([5]), matrixRow([2])]) });
    const wrapper = mountView();
    // 列序：款号 颜色 洗标号 尺码 | PO-A | TOTAL
    expect(await summaryTexts(wrapper, '7')).toEqual(['各PO合计', '', '', '', '7', '7']);
  });

  it('只读态·多 PO：无选择列，每列显示本列合计', async () => {
    mockGet.mockResolvedValue({ data: makeDetail('DONE', [PO_A, PO_B], [matrixRow([3, 4]), matrixRow([1, 2])]) });
    const wrapper = mountView();
    // 列序：款号 颜色 洗标号 尺码 | PO-A PO-B | TOTAL
    expect(await summaryTexts(wrapper, '10')).toEqual(['各PO合计', '', '', '', '4', '6', '10']);
  });
});


// ── #113：拆分选「颜色+尺码」时，界面让填的「尺寸」保存时被丢掉 ──────────────
// 界面按 hasSizeDim（BY_SIZE 或 BY_BOTH）显示尺寸列，而 buildDto 里只发 BY_SIZE，
// 于是选「颜色+尺码」填的尺寸存不进去，合同明细带不出尺寸（YSM 实测）。
// 后端本就支持：contract.service.ts 写着「BY_BOTH 时按尺码维度取」。
describe('用料核算 · 各码尺寸的保存', () => {
  const orderWith = (split: string) => ({
    data: {
      id: 1, order_no: 'O-1', style_no: 'WR02ADM4420', qty_total: 100, split_mode: 'NONE',
      matrix: { matrix_data: { pos: [{ po_no: 'PO-1' }], rows: [{ style_no: 'WR02ADM4420', color: '黑色', size: 'S', qtys: [100] }] } },
      materials: [{ id: 7, item_name: '拉链1', split_mode: split, size_specs: { S: '18cm' }, net_usage: 1, loss_rate: 1.5 }],
      shipments: [],
    },
  });

  const savedMaterial = async (split: string) => {
    mockUpdate.mockClear();
    mockGet.mockResolvedValue(orderWith(split));
    const w = mountView();
    await vi.waitFor(() => expect(mockGet).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    const btn = w.findAll('button').find((b) => b.text() === '保存');
    await btn!.trigger('click');
    await vi.waitFor(() => expect(mockUpdate).toHaveBeenCalled());
    return (mockUpdate.mock.calls.at(-1)![1] as any).materials?.[0];
  };

  it('UT-ORD-SS1: 拆分=颜色+尺码 时，各码尺寸要存下去', async () => {
    expect((await savedMaterial('BY_BOTH'))?.size_specs).toEqual({ S: '18cm' });
  });

  it('UT-ORD-SS2: 拆分=按尺码 时照旧能存（别把老路走坏）', async () => {
    expect((await savedMaterial('BY_SIZE'))?.size_specs).toEqual({ S: '18cm' });
  });

  it('UT-ORD-SS3: 不拆分时不发尺寸——那一列界面上根本不显示', async () => {
    expect((await savedMaterial('NONE'))?.size_specs).toBeUndefined();
  });
});

// ── 2026-09-20 审查：订单编辑页 ────────────────────────────────────────────────
describe('OrderEditView · 2026-09-20 审查', () => {
  const baseDetail = (over: Record<string, unknown> = {}) => ({
    id: 1, order_no: 'O-1', status: 'DRAFT', style_no: 'ST-1', customer_po: 'PO-1', delivery_date: '2026-10-01',
    quote_id: 9, customer_id: 42, unit_price: 12.5, factory_id: 7, qty_total: 100,
    matrix: { matrix_data: { pos: [{ po_no: 'PO-1' }], rows: [{ style_no: 'ST-1', color: '黑', size: 'S', qtys: [60] }, { style_no: 'ST-1', color: '红', size: 'S', qtys: [40] }] } },
    materials: [], ...over,
  });

  beforeEach(() => { mockRoute.params = { id: '1' }; mockRoute.meta = {}; });
  afterEach(() => { vi.clearAllMocks(); });

  async function mounted(detail: any) {
    mockGet.mockResolvedValue({ data: detail });
    const w: any = mountView();
    await vi.waitFor(() => expect(mockGet).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    return w;
  }

  // ── B024：清空「生产工厂」「单品单价」发 undefined＝不改，清不掉 ──
  it('B024 清空单品单价 / 生产工厂时发 null（发 undefined 后端当「不改」，清不掉）', async () => {
    const w = await mounted(baseDetail());
    expect(w.vm.buildDto().unit_price).toBe(12.5);
    expect(w.vm.buildDto().factory_id).toBe(7);
    w.vm.form.unitPrice = '';
    w.vm.form.factoryId = undefined;
    const dto = w.vm.buildDto();
    expect(dto.unit_price).toBeNull();
    expect(dto.factory_id).toBeNull();
  });

  // ── B105：保存时去远程搜索结果里找 customer_id，搜过别的关键字就找不到了 ──
  it('B105 选中报价后又搜了别的关键字，保存仍带得出 customer_id', async () => {
    const w = await mounted(baseDetail());
    await vi.waitFor(() => expect(w.vm.form.quoteId).toBe(9));
    w.vm.quotes = [{ id: 9, quote_no: 'Q-9', customer_id: 42 }];
    w.vm.onQuoteChange(9);
    expect(w.vm.buildDto().customer_id).toBe(42);
    w.vm.quotes = [{ id: 77, quote_no: 'Q-77', customer_id: 99 }];   // 又搜了别的关键字，选项被整体替换
    expect(w.vm.buildDto().customer_id).toBe(42);                     // 框里还显示着 Q-9，就该还是 42
  });

  // ── B104：单件耗用为空时前端预览全是 0，后端却按件数占比分摊已核算采购量 ──
  it('B104 没填单耗、只填了最终采购量时，分组预览按件数占比分摊而不是全 0', async () => {
    const w = await mounted(baseDetail({
      materials: [{ id: 5, item_name: '面料', split_mode: 'BY_COLOR', net_usage: null, loss_rate: 0, final_purchase: 100, unit: '米' }],
    }));
    await vi.waitFor(() => expect(w.vm.form.materials[0].itemName).toBe('面料'));
    const preview = w.vm.splitPreview(w.vm.form.materials[0]);
    expect(preview.map((p: any) => [p.label, p.qty])).toEqual([['黑', 60], ['红', 40]]);
    expect(preview.every((p: any) => p.qty > 0)).toBe(true);
    expect(w.vm.splitSummary(w.vm.form.materials[0])).toContain('黑 60');
  });

  it('B104 填了单耗时仍按 件数×单耗×(1+损耗) 出量（老路不能走坏）', async () => {
    const w = await mounted(baseDetail({
      materials: [{ id: 5, item_name: '面料', split_mode: 'BY_COLOR', net_usage: 2, loss_rate: 0, unit: '米' }],
    }));
    await vi.waitFor(() => expect(w.vm.form.materials[0].itemName).toBe('面料'));
    expect(w.vm.splitPreview(w.vm.form.materials[0]).map((p: any) => [p.label, p.qty])).toEqual([['黑', 120], ['红', 80]]);
  });

  // ── B159：数值列自检按「有品名的行」编号，报错行号与表格行号对不上 ──
  it('B159 报错行号＝表格行号（第 1 行是空占位行时不能把第 2 行说成第 1 行）', async () => {
    const w = await mounted(baseDetail());
    w.vm.form.materials = [
      { ...w.vm.form.materials[0], itemName: '', netUsage: '' },
      { ...w.vm.form.materials[0], itemName: '拉链', netUsage: '若干' },
    ];
    expect(w.vm.checkOrderNumbers()).toContain('第 2 行');
    expect(w.vm.checkOrderNumbers()).not.toContain('第 1 行');
  });

  // ── G1 配合项：已生成合同的材料行不能删（后端会 400） ──
  it('已生成合同的材料行「删除」不删它并点名，其余行照常删', async () => {
    const w = await mounted(baseDetail({
      materials: [
        { id: 1, item_name: '面料', contracted: true, contracts: [{ id: 3, contract_no: 'HT-3' }] },
        { id: 2, item_name: '拉链' },
      ],
    }));
    await vi.waitFor(() => expect(w.vm.form.materials.length).toBe(2));
    const warn = vi.spyOn(ElMessage, 'warning').mockImplementation(() => ({ id: '' } as any));
    w.vm.selMats = [...w.vm.form.materials];
    w.vm.delMats();
    expect(w.vm.form.materials.map((m: any) => m.itemName)).toEqual(['面料']);   // 已订的那行留下
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('已生成合同，不能删除'));
    warn.mockRestore();
  });

  // ── B106：参考数据任一接口失败就不加载单据，空白表单还可编辑并保存 ──
  it('B106 单据装载失败时整页转只读，不给在空白表单上保存的机会', async () => {
    mockGet.mockRejectedValue({ response: { data: { msg: '订单不存在' } } });
    const w: any = mountView();
    await vi.waitFor(() => expect(mockGet).toHaveBeenCalled());
    await vi.waitFor(() => expect(w.vm.readonly).toBe(true));
    expect(w.vm.form.orderNo).toBe('');
  });

  it('B106 工厂下拉接口挂了也照常装载单据（只少几个下拉选项）', async () => {
    mockFactorySelect.mockRejectedValue(new Error('500'));
    const w = await mounted(baseDetail());
    expect(w.vm.form.orderNo).toBe('O-1');
    expect(w.vm.readonly).toBe(false);
  });

  // ── B025：新建页「从报价导入」先 router.replace 再导入，请求落在已销毁的旧实例上 ──
  it('B025 新建页导入：先建草稿、再导入，最后才跳转（跳转会整页重建，导入不能落在旧实例上）', async () => {
    mockRoute.params = {};                       // 新建页
    mockGet.mockResolvedValue({ data: baseDetail() });
    mockQuoteGet.mockResolvedValue({ data: { id: 9, customer_id: 42, style_no: 'ST-1' } });
    mockOrderCreate.mockResolvedValue({ data: { id: 77 } });
    const order: string[] = [];
    mockImportFromQuote.mockImplementation(() => { order.push('import'); return Promise.resolve({}); });
    mockReplace.mockImplementation(() => { order.push('replace'); return Promise.resolve(); });

    const w: any = mountView();
    await new Promise((r) => setTimeout(r, 0));
    w.vm.importQuoteId = 9;
    await w.vm.doImport();

    expect(order).toEqual(['import', 'replace']);   // 导入在跳转之前
    expect(mockImportFromQuote).toHaveBeenCalledWith(77, 9);
    expect(mockOrderCreate).toHaveBeenCalledTimes(1);
  });

  it('B025 草稿建好但导入失败：照样把人送到那张草稿，并说清可以再点一次导入（不再建第二张）', async () => {
    mockRoute.params = {};
    mockQuoteGet.mockResolvedValue({ data: { id: 9, customer_id: 42, style_no: 'ST-1' } });
    mockOrderCreate.mockResolvedValue({ data: { id: 88 } });
    mockImportFromQuote.mockRejectedValue({ response: { data: { msg: '报价状态不对' } } });

    const w: any = mountView();
    await new Promise((r) => setTimeout(r, 0));
    w.vm.importQuoteId = 9;
    await w.vm.doImport();

    expect(mockErrToast).toHaveBeenCalledWith(expect.stringContaining('已按报价建立草稿订单'));
    expect(mockErrToast).toHaveBeenCalledWith(expect.stringContaining('再点「从报价导入」'));
    expect(mockReplace).toHaveBeenCalledWith({ name: 'OrderEdit', params: { id: 88 } });
    expect(mockOrderCreate).toHaveBeenCalledTimes(1);
  });

  // ── B103：「关联报价单」远程下拉缺当前值补拉，老订单显示裸 ID ──
  it('B103 关联报价不在搜到的那批里时按 id 补拉进选项（否则回显裸数字 ID）', async () => {
    mockQuoteGet.mockResolvedValue({ data: { id: 9, quote_no: 'Q-9', style_no: 'ST-1', customer_id: 42 } });
    const w = await mounted(baseDetail());
    // 必须静默：看不到这张报价（客户未授权）时后端回 404，不带 silent 拦截器会冒「报价单不存在」红字
    await vi.waitFor(() => expect(mockQuoteGet).toHaveBeenCalledWith(9, { silent: true }));
    expect((w.vm as any).quotes.some((q: any) => String(q.id) === '9')).toBe(true);
    expect(w.vm.buildDto().customer_id).toBe(42);    // 补拉的同时把客户也记下来（B105）
  });

  // ── B150：模板里每行重复调用 splitPreview 两三次，大矩阵下每敲一个字都重算几千次 ──
  it('B150 同一行的分组预览走缓存，连续两次调用返回同一个结果对象', async () => {
    const w = await mounted(baseDetail({
      materials: [{ id: 5, item_name: '面料', split_mode: 'BY_COLOR', net_usage: 2, loss_rate: 0, unit: '米' }],
    }));
    await vi.waitFor(() => expect(w.vm.form.materials[0].itemName).toBe('面料'));
    const row = w.vm.form.materials[0];
    expect(w.vm.splitPreview(row)).toBe(w.vm.splitPreview(row));
  });

  // ── B151：采购量精度三处不同（页面 2 位 / 订单库 4 位 / 合同拆行 2 位）──
  it('B151 系统采购量按 4 位算，跟库里 total_purchase 同精度', async () => {
    const w = await mounted(baseDetail({
      materials: [{ id: 5, item_name: '面料', split_mode: 'NONE', net_usage: 0.3433, loss_rate: 0, unit: '米' }],
    }));
    await vi.waitFor(() => expect(w.vm.form.materials[0].itemName).toBe('面料'));
    expect(w.vm.sysPurchase(w.vm.form.materials[0])).toBe(34.33);        // 100 件 × 0.3433
    w.vm.form.materials[0].netUsage = 0.34329;
    expect(w.vm.sysPurchase(w.vm.form.materials[0])).toBe(34.329);       // 2 位的话会变成 34.33
  });
});

// ── 2026-10 #76 qiao「上传 PO-客人源文件」：导入客人 PO → 尺码数量搭配；原件挂「客人 PO 原件」──
import PoImportDialog from '@/components/PoImportDialog.vue';
describe('#76 导入客人 PO（订单页）', () => {
  const detail = (over: Record<string, unknown> = {}) => ({
    id: 1, order_no: 'O-1', status: 'DRAFT', style_no: 'ST-1', customer_po: 'PO-1, PO-2', quote_id: 9, customer_id: '42',
    att_po: '/api/v1/uploads/file?p=private%2Fold.xlsx',
    matrix: { matrix_data: { pos: [{ po_no: 'PO-1' }], rows: [{ style_no: 'ST-1', color: '黑', size: 'S', qtys: [60] }, { style_no: '', color: '', size: '', qtys: [0] }] } },
    materials: [], ...over,
  });
  // 报价补拉不带客户：确认对话框拿的是订单自己的客户（前面的用例会把报价 mock 成带 customer_id 的，这里复位）
  beforeEach(() => { mockRoute.params = { id: '1' }; mockRoute.meta = {}; mockQuoteGet.mockResolvedValue({ data: {} }); });
  afterEach(() => { vi.clearAllMocks(); });

  async function mounted(d: any) {
    mockGet.mockResolvedValue({ data: d });
    const w: any = mountView();
    await vi.waitFor(() => expect(w.vm.form.orderNo).toBe('O-1'));
    return w;
  }

  it('按钮打开对话框；客户按订单自己的客户（详情里是字符串 id）、本单款号、客户 PO、尺码表里有内容的行数传进去', async () => {
    const w = await mounted(detail());
    await w.findAll('button').find((b: any) => b.text().includes('手动选列'))!.trigger('click');
    const dlg = w.findComponent(PoImportDialog);
    expect(dlg.props()).toMatchObject({ modelValue: true, customerId: 42, orderStyleNo: 'ST-1', defaultPo: 'PO-1, PO-2', existingRows: 1 });
    expect(w.vm.form.att6).toBe('/api/v1/uploads/file?p=private%2Fold.xlsx');
  });

  it('导入完成：尺码表整体替换、原件追加到「客人 PO 原件」、客户 PO 按新 PO 列带入；保存时 att_po 一起发', async () => {
    const w = await mounted(detail());
    w.findComponent(PoImportDialog).vm.$emit('confirm', {
      pos: [{ po_no: '4500123', destination: 'BRAZIL', consignee: '' }, { po_no: '4500124', destination: '', consignee: '' }],
      rows: [{ style_no: 'ST-1', color: 'PRETO', article: '', size: 'P', qtys: [10, 5] }],
      total: 15, fileUrl: '/api/v1/uploads/file?p=private%2Fnew.xlsx', fileName: 'PO.xlsx',
    });
    await w.vm.$nextTick();
    expect(w.vm.form.matrix.rows).toEqual([{ style_no: 'ST-1', color: 'PRETO', article: '', size: 'P', qtys: [10, 5] }]);
    expect(w.vm.form.matrix.pos.map((p: any) => p.po_no)).toEqual(['4500123', '4500124']);
    expect(w.vm.form.att6).toBe('/api/v1/uploads/file?p=private%2Fold.xlsx,/api/v1/uploads/file?p=private%2Fnew.xlsx');
    expect(w.vm.form.customerPo).toBe('4500123, 4500124');
    expect(w.vm.buildDto().att_po).toBe(w.vm.form.att6);
  });

  it('附件档案里有「客人 PO 原件」，按敏感附件传；没挂过时保存发空串（可清空）', async () => {
    const w = await mounted(detail({ att_po: null }));
    expect(w.text()).toContain('客人 PO 原件');
    const up = w.findAllComponents({ name: 'FileUpload' }).find((c: any) => c.props('modelValue') === w.vm.form.att6 && c.props('sensitive'));
    expect(up).toBeTruthy();
    expect(w.vm.buildDto().att_po).toBe('');
  });
});

describe('#76 F 订单页的「已结清」', () => {
  beforeEach(() => { mockRoute.params = { id: '1' }; mockRoute.meta = {}; mockQuoteGet.mockResolvedValue({ data: {} }); });
  afterEach(() => { vi.clearAllMocks(); });
  const base = { id: 1, order_no: 'O-1', status: 'CONTRACTED', style_no: 'ST-1', matrix: { matrix_data: { pos: [], rows: [] } }, materials: [] };

  it('打了 settled_at：表头多一个「已结清」，时间按本地显示；没打的没有', async () => {
    mockGet.mockResolvedValue({ data: { ...base, settled_at: '2026-10-07T16:30:00.000Z' } });
    const w: any = mountView();
    await vi.waitFor(() => expect(w.vm.form.orderNo).toBe('O-1'));
    const d = new Date('2026-10-07T16:30:00.000Z');
    const p = (n: number) => String(n).padStart(2, '0');
    expect(w.vm.settledAt).toBe(`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`);
    expect(w.findAll('.el-tag').some((t: any) => t.text() === '已结清')).toBe(true);

    mockGet.mockResolvedValue({ data: { ...base, settled_at: null } });
    const w2: any = mountView();
    await vi.waitFor(() => expect(w2.vm.form.orderNo).toBe('O-1'));
    expect(w2.vm.settledAt).toBe('');
    expect(w2.findAll('.el-tag').some((t: any) => t.text() === '已结清')).toBe(false);
  });
});

describe('#76 D 订单页的「清关单据」', () => {
  beforeEach(() => { mockRoute.params = { id: '1' }; mockRoute.meta = {}; mockQuoteGet.mockResolvedValue({ data: {} }); });
  afterEach(() => { vi.clearAllMocks(); });
  const base = { id: 1, order_no: 'O-1', status: 'CONTRACTED', style_no: 'ST-1', matrix: { matrix_data: { pos: [], rows: [] } }, materials: [] };

  it('有 AI 工具集菜单：按订单查存档，有就出一个「清关单据 N 份」链到清关工具（只看这张订单）', async () => {
    mockGet.mockResolvedValue({ data: base });
    mockCustomsDocList.mockResolvedValue({ data: [{ id: 5 }, { id: 6 }] });
    const w: any = mountView();
    useAuthStore().setAuth({ access_token: 't', role: UserRole.ADMIN, real_name: '管理员' }); // 管理员默认有全部菜单
    await vi.waitFor(() => expect(w.vm.form.orderNo).toBe('O-1'));
    await vi.waitFor(() => expect(mockCustomsDocList).toHaveBeenCalledWith({ order_id: 1, page: 1, size: 100 }));
    await vi.waitFor(() => expect(w.vm.docLinks.some((l: any) => l.key === 'cd')).toBe(true));
    const link = w.vm.docLinks.find((l: any) => l.key === 'cd');
    expect(link.text).toBe('清关单据 2 份');
    expect(link.to).toEqual({ path: '/ai-tools/customs-docs', query: { order_id: '1' } });
  });
});

// 没有 AI 工具集菜单（如财务默认菜单）：不发存档请求，免得 403 冒红字
describe('#76 D 订单页的「清关单据」· 无菜单', () => {
  beforeEach(() => { mockRoute.params = { id: '1' }; mockRoute.meta = {}; mockQuoteGet.mockResolvedValue({ data: {} }); });
  afterEach(() => { vi.clearAllMocks(); });
  it('财务（默认菜单没有 AI 工具集）不查存档', async () => {
    mockGet.mockResolvedValue({ data: { id: 1, order_no: 'O-1', status: 'DRAFT', matrix: { matrix_data: { pos: [], rows: [] } }, materials: [] } });
    const w: any = mountView();
    useAuthStore().setAuth({ access_token: 't', role: UserRole.FINANCE, real_name: '财务' });
    await vi.waitFor(() => expect(w.vm.form.orderNo).toBe('O-1'));
    await new Promise((r) => setTimeout(r, 20));
    expect(mockCustomsDocList).not.toHaveBeenCalled();
  });
});

// ── 10-23 #172 daisy（老板拍板 A）：已生成合同/生产中的订单，还没下合同的材料行仍可改 ──
describe('#172 已生成合同的订单改未下合同的材料行', () => {
  beforeEach(() => {
    mockRoute.params = { id: '148' };
    mockRoute.meta = { readonly: true }; // 非草稿订单从列表进的是查看页
    mockUpdateMaterials.mockClear().mockResolvedValue({ data: { saved: 1 } });
    localStorage.clear();
  });
  afterEach(() => { vi.clearAllMocks(); mockRoute.meta = {}; mockRoute.params = { id: '1' }; });
  const detail = (status = 'CONTRACTED') => ({
    id: 148, order_no: 'O-20261021-001', status, customer_po: 'PO-1', style_no: 'LM003T', qty_total: 600,
    matrix: { matrix_data: { pos: [], rows: [] } },
    materials: [
      { id: '11', item_name: '面料A', supplier: '坤业', unit: '米', net_usage: '1.2000', loss_rate: '3.00', split_mode: 'NONE', contracted: true, contracts: [{ id: 3, contract_no: 'HT-1' }] },
      { id: '12', item_name: '里布B', supplier: '', unit: '米', net_usage: '1.0000', loss_rate: '3.00', split_mode: 'NONE' },
    ],
  });
  const mountAs = (role: UserRole) => {
    const pinia = createPinia();
    setActivePinia(pinia);
    useAuthStore().setAuth({ access_token: 't', role, real_name: '测试' });
    return mount(OrderEditView, {
      global: {
        plugins: [pinia, ElementPlus],
        stubs: { ...commonStubs, ElDropdown: ElDropdownStub, ElDropdownMenu: ElDropdownMenuStub, ElDropdownItem: ElDropdownItemStub },
      },
    });
  };
  const inputByValue = (w: any, v: string) => w.findAll('input').find((i: any) => (i.element as HTMLInputElement).value === v);
  const btn = (w: any, t: string) => w.findAll('button').filter((b: any) => b.text() === t);

  it('业务打开已生成合同的订单：有「保存用料」没有「保存」；已订行和未订行均可修改参数（已订行不可删除）；查看页抬头仍锁', async () => {
    mockGet.mockResolvedValue({ data: detail() });
    const w: any = mountAs(UserRole.BUSINESS);
    await vi.waitFor(() => expect(w.vm.form.materials.length).toBe(2));
    await flushPromises();
    expect(btn(w, '保存用料')).toHaveLength(1);
    expect(btn(w, '保存')).toHaveLength(0);
    expect((inputByValue(w, '面料A').element as HTMLInputElement).disabled).toBe(false);
    expect((inputByValue(w, '里布B').element as HTMLInputElement).disabled).toBe(false);
    expect((inputByValue(w, 'PO-1').element as HTMLInputElement).disabled).toBe(true);
    expect(w.text()).toContain('绿色「已订」行已生成合同：可修改参数');
    expect(btn(w, '添加行')).toHaveLength(1);
    // 用料区的按钮跟用料区走，不跟抬头一起锁
    expect((btn(w, '添加行')[0].element as HTMLButtonElement).disabled).toBe(false);
  });

  // 11-03：料合进了挂在别的订单名下的合同，详情接口标已订；提示写明合同挂在哪张订单名下，且方案 B 允许编辑参数
  it('合进别的订单合同的行：显示已订提示并写明合同挂在哪张订单名下', async () => {
    const d = detail();
    d.materials[1] = { ...d.materials[1], contracted: true,
      contracts: [{ id: 386, contract_no: 'HT-20261102-008', order_id: 157, order_no: 'O-20261028-005' }] } as any;
    d.materials[0] = { ...d.materials[0], contracts: [{ id: 3, contract_no: 'HT-1', order_id: 148, order_no: 'O-20261021-001' }] } as any;
    mockGet.mockResolvedValue({ data: d });
    const w: any = mountAs(UserRole.BUSINESS);
    await vi.waitFor(() => expect(w.vm.form.materials.length).toBe(2));
    await flushPromises();
    expect((inputByValue(w, '里布B').element as HTMLInputElement).disabled).toBe(false);
    expect(w.vm.contractedTip(w.vm.form.materials[1])).toBe('已生成合同：HT-20261102-008（挂在订单 O-20261028-005 名下）');
    expect(w.vm.contractedTip(w.vm.form.materials[0])).toBe('已生成合同：HT-1'); // 本订单名下的合同照旧只写合同号
  });

  it('保存用料：整张材料表提交（带行 ID），存完重新装载；数值不合法先拦下不发请求', async () => {
    mockGet.mockResolvedValue({ data: detail() });
    const w: any = mountAs(UserRole.BUSINESS);
    await vi.waitFor(() => expect(w.vm.form.materials.length).toBe(2));
    const st = w.vm.$.setupState;
    st.form.materials[1].supplier = '吴江丝绸';
    st.form.materials[1].netUsage = '若干';
    await st.saveMaterials();
    expect(mockUpdateMaterials).not.toHaveBeenCalled();
    st.form.materials[1].netUsage = '1.5';
    const gets = mockGet.mock.calls.length;
    await st.saveMaterials();
    expect(mockUpdateMaterials).toHaveBeenCalledTimes(1);
    const [id, mats] = mockUpdateMaterials.mock.calls[0];
    expect(id).toBe(148);
    expect(mats.map((m: any) => [m.id, m.item_name])).toEqual([['11', '面料A'], ['12', '里布B']]);
    expect(mats[1]).toMatchObject({ supplier: '吴江丝绸', net_usage: 1.5 });
    expect(mockGet.mock.calls.length).toBe(gets + 1);
  });

  it('批量设置应用到所有可编辑行（方案 B 放开已订行编辑）', async () => {
    mockGet.mockResolvedValue({ data: detail() });
    const w: any = mountAs(UserRole.BUSINESS);
    await vi.waitFor(() => expect(w.vm.form.materials.length).toBe(2));
    const st = w.vm.$.setupState;
    st.selMats = [...st.form.materials];
    st.batchField.loss = '5';
    const ok = vi.spyOn(ElMessage, 'success').mockImplementation(() => ({ id: '' } as any));
    st.applyBatchMats();
    expect(st.form.materials.map((m: any) => m.lossRate)).toEqual(['5', '5']);
    expect(ok).toHaveBeenCalledWith('已批量设置 2 行');
    ok.mockRestore();
  });

  it('方案 B：修改已订行后点保存用料 → 弹出合同影响预览与同步勾选框，确认后带 token+sync 提交并刷新', async () => {
    mockGet.mockResolvedValue({ data: detail() });
    mockUpdateMaterials
      .mockResolvedValueOnce({
        data: {
          needs_confirm: true,
          token: 'a'.repeat(64),
          changed_materials: [{ id: 11, item_name: '面料A', contracts: ['HT-1'], changes: [{ field: 'net_usage', label: '单件耗用', before: '1.2', after: '1.5' }] }],
          effects: [
            { id: 3, no: 'HT-1', currency: 'CNY', status: 'DRAFT', safe: true, total: 11124, changes: [{ id: 101, name: '面料A', before: 741.6, after: 927, priceBefore: 12, priceAfter: 12, unit: '米', amount: 11124 }], suggestions: [] },
          ],
        },
      })
      .mockResolvedValueOnce({ data: { saved: 2, synced_contracts: 1, synced_contract_nos: ['HT-1'] } });

    const w: any = mountAs(UserRole.BUSINESS);
    await vi.waitFor(() => expect(w.vm.form.materials.length).toBe(2));
    const st = w.vm.$.setupState;
    st.form.materials[0].netUsage = '1.5';
    await st.saveMaterials();
    await flushPromises();
    expect(mockUpdateMaterials).toHaveBeenCalledTimes(1);
    expect(w.text()).toContain('核对已订材料变更与合同同步');
    expect(w.text()).toContain('HT-1');
    expect(w.text()).toContain('确认保存并同步 1 份合同');
    await w.findAll('button').find((b: any) => b.text().includes('确认保存并同步 1 份合同'))!.trigger('click');
    await flushPromises();
    expect(mockUpdateMaterials).toHaveBeenCalledTimes(2);
    expect(mockUpdateMaterials.mock.calls[1][3]).toEqual({ token: 'a'.repeat(64), sync: [3] });
    w.unmount();
  });

  it('生产中/已完成（未结清）同样放开；财务与已结清全锁；草稿可整单编辑、已订材料保持锁定', async () => {
    mockGet.mockResolvedValue({ data: detail('PRODUCING') });
    const p: any = mountAs(UserRole.BUSINESS);
    await vi.waitFor(() => expect(p.vm.form.materials.length).toBe(2));
    expect(p.vm.$.setupState.matOpen).toBe(true);

    mockGet.mockResolvedValue({ data: detail() });
    const f: any = mountAs(UserRole.FINANCE);
    await vi.waitFor(() => expect(f.vm.form.materials.length).toBe(2));
    await flushPromises();
    expect(btn(f, '保存用料')).toHaveLength(0);
    expect((inputByValue(f, '里布B').element as HTMLInputElement).disabled).toBe(true);

    mockGet.mockResolvedValue({ data: detail('DONE') });
    const d: any = mountAs(UserRole.BUSINESS);
    await vi.waitFor(() => expect(d.vm.form.materials.length).toBe(2));
    expect(d.vm.$.setupState.matOpen).toBe(true);

    mockGet.mockResolvedValue({ data: { ...detail('DONE'), settled_at: '2026-12-20 10:00:00' } });
    const ds: any = mountAs(UserRole.BUSINESS);
    await vi.waitFor(() => expect(ds.vm.form.materials.length).toBe(2));
    expect(ds.vm.$.setupState.matOpen).toBe(false);

    mockRoute.meta = {};
    mockGet.mockResolvedValue({ data: detail('DRAFT') });
    const dr: any = mountAs(UserRole.BUSINESS);
    await vi.waitFor(() => expect(dr.vm.form.materials.length).toBe(2));
    await flushPromises();
    expect(btn(dr, '保存')).toHaveLength(1);
    expect(btn(dr, '保存用料')).toHaveLength(0);
    expect((inputByValue(dr, '面料A').element as HTMLInputElement).disabled).toBe(true);
    expect((inputByValue(dr, '里布B').element as HTMLInputElement).disabled).toBe(false);
  });
});

// ── 10-28 #175 EVA：尺码数量搭配整行复制（同款同色同洗标，只是尺码不同）──
describe('#175 尺码数量搭配复制行', () => {
  beforeEach(() => { mockRoute.params = { id: '154' }; mockRoute.meta = {}; localStorage.clear(); });
  afterEach(() => { vi.clearAllMocks(); mockRoute.params = { id: '1' }; });
  const PO_C = { po_no: '4200549853', destination: '意大利', consignee: '' };
  const row = (size: string, q: any[]) => ({ style_no: 'LM003T.000.727HL', color: 'C05Z', article: '2299929', size, qtys: q });

  it('复制勾选的行插到各自下方：带款号/颜色/洗标号，尺码和各 PO 数量留空；不勾选不能点', async () => {
    mockGet.mockResolvedValue({ data: { ...makeDetail('DRAFT', [PO_C, PO_A], [row('S', [10, 5]), row('M', [20, 0]), row('L', [30, 1])]) } });
    const w: any = mountView();
    await vi.waitFor(() => expect(w.vm.form.matrix.rows.length).toBe(3));
    const st = w.vm.$.setupState;
    const copyBtn = () => w.findAll('button').find((b: any) => b.text() === '复制行');
    expect(copyBtn().attributes('disabled')).toBeDefined();
    st.selSizes = [st.form.matrix.rows[0], st.form.matrix.rows[2]];
    await w.vm.$nextTick();
    expect(copyBtn().attributes('disabled')).toBeUndefined();
    st.copyMatrixRows();
    const rows = st.form.matrix.rows.map((r: any) => [r.style_no, r.color, r.article, r.size, r.qtys.join('/')]);
    expect(rows).toEqual([
      ['LM003T.000.727HL', 'C05Z', '2299929', 'S', '10/5'],
      ['LM003T.000.727HL', 'C05Z', '2299929', '', '/'],
      ['LM003T.000.727HL', 'C05Z', '2299929', 'M', '20/0'],
      ['LM003T.000.727HL', 'C05Z', '2299929', 'L', '30/1'],
      ['LM003T.000.727HL', 'C05Z', '2299929', '', '/'],
    ]);
    // 新行是独立对象，改它不带动原行；数量列数跟 PO 列数一致
    st.form.matrix.rows[1].size = 'XS';
    expect(st.form.matrix.rows[0].size).toBe('S');
    expect(st.form.matrix.rows[1].qtys).toHaveLength(2);
    expect(st.form.matrix.rows[1].qtys).not.toBe(st.form.matrix.rows[0].qtys);
  });

  it('查看页没有复制行', async () => {
    mockRoute.meta = { readonly: true };
    mockGet.mockResolvedValue({ data: makeDetail('CONTRACTED', [PO_A], [matrixRow([5])]) });
    const w: any = mountView();
    await vi.waitFor(() => expect(w.vm.form.matrix.rows.length).toBe(1));
    expect(w.findAll('button').some((b: any) => b.text() === '复制行')).toBe(false);
  });
});

// ── 10-28 #176 Nina（老板拍板 A）：已生成合同/生产中的订单单独改客户 PO ──
describe('#176 已生成合同的订单单独改客户PO', () => {
  beforeEach(() => {
    mockRoute.params = { id: '148' };
    mockRoute.meta = { readonly: true };
    mockUpdateCustomerPo.mockReset().mockImplementation(async (_id: number, po: string) => ({ data: { customer_po: po } }));
    localStorage.clear();
  });
  afterEach(() => { vi.clearAllMocks(); mockRoute.meta = {}; mockRoute.params = { id: '1' }; });
  const detail = (status = 'CONTRACTED', pos: any[] = [{ po_no: '4200549853', destination: '', consignee: '' }]) => ({
    id: 148, order_no: 'O-20261021-001', status, customer_po: 'Q-20260915-013', style_no: 'LM003T', qty_total: 600,
    matrix: { matrix_data: { pos, rows: [{ style_no: 'LM003T', color: '黑', article: '', size: 'S', qtys: pos.map(() => 10) }] } },
    materials: [{ id: '11', item_name: '面料A', unit: '米', net_usage: '1', loss_rate: '3', split_mode: 'NONE', contracted: true, contracts: [] }],
  });
  const mountAs = (role: UserRole) => {
    const pinia = createPinia();
    setActivePinia(pinia);
    useAuthStore().setAuth({ access_token: 't', role, real_name: '测试' });
    return mount(OrderEditView, {
      global: { plugins: [pinia, ElementPlus], stubs: { ...commonStubs, ElDropdown: ElDropdownStub, ElDropdownMenu: ElDropdownMenuStub, ElDropdownItem: ElDropdownItemStub } },
    });
  };
  const btn = (w: any, t: string) => w.findAll('button').filter((b: any) => b.text() === t);
  const loaded = async (w: any) => { await vi.waitFor(() => expect(w.vm.form.orderNo).toBe('O-20261021-001')); await flushPromises(); };

  it('业务打开已生成合同的订单：客户PO 栏有可点的「修改」；改了保存只发这一项（去空格），框里换成新值', async () => {
    mockGet.mockResolvedValue({ data: detail() });
    const w: any = mountAs(UserRole.BUSINESS);
    await loaded(w);
    const st = w.vm.$.setupState;
    const edit = btn(w, '修改');
    expect(edit).toHaveLength(1);
    expect((edit[0].element as HTMLButtonElement).disabled).toBe(false);
    await edit[0].trigger('click');
    expect(st.poEditVisible).toBe(true);
    expect(st.poEditValue).toBe('Q-20260915-013');
    st.poEditValue = '  4200549853, 4200549989 ';
    await st.savePoEdit();
    expect(mockUpdateCustomerPo).toHaveBeenCalledWith(148, '4200549853, 4200549989');
    expect(st.form.customerPo).toBe('4200549853, 4200549989');
    expect(st.poEditVisible).toBe(false);
    expect(st.draft.isDirty()).toBe(false); // 已存的值不算没保存的改动
  });

  it('保存失败：提示原因，弹窗不关，框里还是旧值；空值不发请求', async () => {
    mockGet.mockResolvedValue({ data: detail() });
    mockUpdateCustomerPo.mockRejectedValueOnce({ response: { data: { msg: '只有已生成合同或生产中的订单在这里单独改客户PO' } } });
    const w: any = mountAs(UserRole.BUSINESS);
    await loaded(w);
    const st = w.vm.$.setupState;
    st.openPoEdit();
    st.poEditValue = 'PO-NEW';
    await st.savePoEdit();
    expect(mockErrToast).toHaveBeenCalledWith('只有已生成合同或生产中的订单在这里单独改客户PO');
    expect(st.poEditVisible).toBe(true);
    expect(st.form.customerPo).toBe('Q-20260915-013');
    mockUpdateCustomerPo.mockClear();
    st.poEditValue = '   ';
    await st.savePoEdit();
    expect(mockUpdateCustomerPo).not.toHaveBeenCalled();
  });

  it('弹窗里可从尺码表的 PO 列带入', async () => {
    mockGet.mockResolvedValue({ data: detail('CONTRACTED', [
      { po_no: '4200549853', destination: '', consignee: '' }, { po_no: '4200549989', destination: '', consignee: '' },
    ]) });
    const w: any = mountAs(UserRole.BUSINESS);
    await loaded(w);
    const st = w.vm.$.setupState;
    st.openPoEdit();
    st.fillPoEditFromMatrix();
    expect(st.poEditValue).toBe('4200549853, 4200549989');
    expect(st.form.customerPo).toBe('Q-20260915-013'); // 没保存前不动表单
  });

  it('改用料没保存时改客户PO：草稿照旧留着（不把没保存的用料改动标成已保存）', async () => {
    mockGet.mockResolvedValue({ data: detail() });
    const w: any = mountAs(UserRole.BUSINESS);
    await loaded(w);
    const st = w.vm.$.setupState;
    st.draft.markClean();
    st.form.materials.push({ itemName: '新料' });
    expect(st.draft.isDirty()).toBe(true);
    st.openPoEdit();
    st.poEditValue = 'PO-NEW';
    await st.savePoEdit();
    expect(st.form.customerPo).toBe('PO-NEW');
    expect(st.draft.isDirty()).toBe(true);
  });

  it('只给未结清的已生成合同/生产中/已完成 + 管理员/业务：财务、已结清都没有「修改」；草稿照旧整栏可编辑、有「从 PO 列带入」', async () => {
    mockGet.mockResolvedValue({ data: detail('PRODUCING') });
    const p: any = mountAs(UserRole.ADMIN);
    await loaded(p);
    expect(btn(p, '修改')).toHaveLength(1);

    mockGet.mockResolvedValue({ data: detail() });
    const f: any = mountAs(UserRole.FINANCE);
    await loaded(f);
    expect(btn(f, '修改')).toHaveLength(0);

    mockGet.mockResolvedValue({ data: detail('DONE') });
    const d: any = mountAs(UserRole.BUSINESS);
    await loaded(d);
    expect(btn(d, '修改')).toHaveLength(1);

    mockGet.mockResolvedValue({ data: { ...detail('DONE'), settled_at: '2026-12-20 10:00:00' } });
    const ds: any = mountAs(UserRole.BUSINESS);
    await loaded(ds);
    expect(btn(ds, '修改')).toHaveLength(0);

    mockRoute.meta = {};
    mockGet.mockResolvedValue({ data: detail('DRAFT') });
    const dr: any = mountAs(UserRole.BUSINESS);
    await loaded(dr);
    expect(btn(dr, '修改')).toHaveLength(0);
    expect(btn(dr, '从 PO 列带入')).toHaveLength(1);
  });

  it('草稿里「从 PO 列带入」照旧：拼好写进客户PO；超出 255 的 PO 号整个不带并提示', async () => {
    mockRoute.meta = {};
    const long = Array.from({ length: 30 }, (_, i) => ({ po_no: `42005${String(i).padStart(5, '0')}`, destination: '', consignee: '' }));
    mockGet.mockResolvedValue({ data: detail('DRAFT', long) });
    const w: any = mountAs(UserRole.BUSINESS);
    await loaded(w);
    const st = w.vm.$.setupState;
    const warn = vi.spyOn(ElMessage, 'warning').mockImplementation(() => ({ id: '' } as any));
    st.fillPoFromMatrix();
    expect(st.form.customerPo.length).toBeLessThanOrEqual(255);
    expect(st.form.customerPo.split(', ').every((x: string) => /^42005\d{5}$/.test(x))).toBe(true); // 没有半截 PO 号
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^已带入 \d+ 个 PO 号；还有 \d+ 个因字段长度上限未带入/));
    warn.mockRestore();
  });
});

// ── 2026-11-03：查看页只有一个 PO 列时，PO 列头不显示库里的值（Nina #177 截图三格全空）──
// el-table 的表头只在自己读到的数据变化时重画；用 ElTable 桩测不出来，这里用真的 el-table
describe('查看页尺码数量表的 PO 列头', () => {
  beforeEach(() => { mockRoute.params = { id: '148' }; localStorage.clear(); });
  afterEach(() => { vi.clearAllMocks(); mockRoute.meta = {}; mockRoute.params = { id: '1' }; });
  const { ElTable: _t, ElTableColumn: _c, ...stubsWithRealTable } = commonStubs as any;
  const mountReal = () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    useAuthStore().setAuth({ access_token: 't', role: UserRole.BUSINESS, real_name: '测试' });
    return mount(OrderEditView, {
      attachTo: document.body,
      global: { plugins: [pinia, ElementPlus], stubs: { ...stubsWithRealTable, ElDropdown: ElDropdownStub, ElDropdownMenu: ElDropdownMenuStub, ElDropdownItem: ElDropdownItemStub } },
    });
  };
  const detail = (status: string, pos: any[]) => ({
    id: 148, order_no: 'O-20261021-001', status, customer_po: 'Q-20260915-013', style_no: 'LM003T', qty_total: 60,
    matrix: { matrix_data: { pos, rows: [{ style_no: 'LM003T.000.727HH', color: 'C044', article: '2299928', size: 'S', qtys: pos.map(() => 60) }] } },
    materials: [],
  });
  const headerValues = (w: any) => {
    const heads = w.findAll('.po-head');
    return heads.map((h: any) => ({
      po: (h.find('input').element as HTMLInputElement).value,
      dict: h.findAllComponents({ name: 'DictSelect' }).map((d: any) => d.props('modelValue')),
    }));
  };

  it('从列表点「查看」进来（一开始就是只读）、只有一个 PO 列：列头显示库里的 PO 号、目的地', async () => {
    mockRoute.meta = { readonly: true };
    // 接口晚一点回来：表格先按空矩阵挂好表头，再整块换成库里的矩阵（线上就是这个顺序；立刻返回测不出来）
    mockGet.mockImplementation(() => new Promise((r) => setTimeout(() =>
      r({ data: detail('CONTRACTED', [{ po_no: 'Q-20260915-013', destination: '4200549853', consignee: '' }]) }), 120)));
    const w: any = mountReal();
    // 真 el-table 挂载慢，全量并发跑时 1 秒默认超时不够（11-04 全量跑偶发超时），放宽到 5 秒
    await vi.waitFor(() => expect(w.vm.form.orderNo).toBe('O-20261021-001'), { timeout: 5000 });
    await flushPromises();
    await vi.waitFor(() => expect(headerValues(w)).toEqual([{ po: 'Q-20260915-013', dict: ['4200549853', ''] }]), { timeout: 5000 });
    w.unmount();
  });

  it('多 PO 表头按列显示价格和币种，手工改价只更新对应列及该币种合计', async () => {
    mockRoute.meta = {};
    mockGet.mockResolvedValue({ data: { ...detail('DRAFT', [
      { po_no: 'PO-A', unit_price: 8.2, currency: 'USD' },
      { po_no: 'PO-B', unit_price: 30, currency: 'CNY' },
    ]), customer_po:'PO-A,PO-B',qty_total:120,unit_price:8.2,currency:'USD' } });
    const w: any = mountReal();
    await vi.waitFor(() => expect(w.findAll('.po-pricing input[placeholder="单价"]')).toHaveLength(2),{timeout:5000});
    const prices = w.findAll('.po-pricing input[placeholder="单价"]');
    expect(prices.map((v:any)=>v.element.value)).toEqual(['8.2','30']);
    expect(w.find('.po-totals').text()).toContain('USD 492.00');
    expect(w.find('.po-totals').text()).toContain('CNY 1,800.00');
    await prices[1].setValue('31.50');
    const currency=w.findAll('.po-pricing')[1].findComponent({name:'DictSelect'});
    expect(currency.props('modelValue')).toBe('CNY');
    currency.vm.$emit('update:modelValue','EUR');
    await flushPromises();
    expect(w.find('.po-totals').text()).toContain('EUR 1,890.00');
    expect(w.find('.po-totals').text()).not.toContain('CNY');
    expect(w.vm.buildDto().matrix_data.pos).toMatchObject([
      {po_no:'PO-A',unit_price:8.2,currency:'USD'}, {po_no:'PO-B',unit_price:31.5,currency:'EUR'},
    ]);
    w.vm.delPoCol(0);
    expect(w.vm.buildDto()).toMatchObject({unit_price:31.5,currency:'EUR'});
    w.unmount();
  });

  it('草稿编辑页照常：改列头写回表单（保存时带上）', async () => {
    mockRoute.meta = {};
    mockGet.mockResolvedValue({ data: detail('DRAFT', [{ po_no: 'PO-A', destination: '意大利', consignee: '' }]) });
    const w: any = mountReal();
    await vi.waitFor(() => expect(w.vm.form.orderNo).toBe('O-20261021-001'), { timeout: 5000 });
    await flushPromises();
    await vi.waitFor(() => expect(headerValues(w)[0].po).toBe('PO-A'), { timeout: 5000 });
    await w.find('.po-head input').setValue('4200549853');
    expect(w.vm.form.matrix.pos[0].po_no).toBe('4200549853');
    await w.findAll('.po-head input')[1].setValue('APP-SS27-052');
    const dto = w.vm.$.setupState.buildDto();
    expect(dto.customer_po).toBe('4200549853');
    expect(dto.bds_order_no).toBe('APP-SS27-052');
    expect(dto.matrix_data.pos[0]).toMatchObject({po_no:'4200549853', bds_order_no:'APP-SS27-052', original_po_no:'PO-A'});
    w.unmount();
  });
});

// ── 11-04 #177 Nina（老板拍板）：已生成合同/生产中的订单调整 PO 分配 ──
describe('#177 调整 PO 分配', () => {
  beforeEach(() => {
    mockRoute.params = { id: '148' };
    mockRoute.meta = { readonly: true };
    mockUpdatePoAllocation.mockClear().mockResolvedValue({ data: {} });
    localStorage.clear();
  });
  afterEach(() => { vi.clearAllMocks(); mockRoute.meta = {}; mockRoute.params = { id: '1' }; });
  const detail = (status = 'CONTRACTED') => ({
    id: 148, order_no: 'O-20261021-001', status, customer_po: '4200549853', style_no: 'LM003T', qty_total: 600,
    matrix: { matrix_data: { pos: [{ po_no: '4200549853', destination: '意大利', consignee: '' }], rows: [
      { style_no: 'LM003T', color: 'C044', article: '2299928', size: 'S', qtys: [300] },
      { style_no: 'LM003T', color: 'C044', article: '2299928', size: 'M', qtys: [300] },
    ] } },
    materials: [],
  });
  const mountAs = (role: UserRole) => {
    const pinia = createPinia();
    setActivePinia(pinia);
    useAuthStore().setAuth({ access_token: 't', role, real_name: '测试' });
    return mount(OrderEditView, {
      global: {
        plugins: [pinia, ElementPlus],
        stubs: { ...commonStubs, ElDropdown: ElDropdownStub, ElDropdownMenu: ElDropdownMenuStub, ElDropdownItem: ElDropdownItemStub },
      },
    });
  };
  const btn = (w: any, t: string) => w.findAll('button').filter((b: any) => b.text() === t);
  const open = async (status = 'CONTRACTED', role = UserRole.BUSINESS) => {
    mockGet.mockResolvedValue({ data: detail(status) });
    const w: any = mountAs(role);
    await vi.waitFor(() => expect(w.vm.form.orderNo).toBe('O-20261021-001'));
    await flushPromises();
    return w;
  };

  it('已生成合同的查看页有「调整 PO 分配」；点开前数量格锁着，点开后能改，款号/尺码照旧锁', async () => {
    const w = await open();
    const qtyInput = () => w.findAll('input').find((i: any) => (i.element as HTMLInputElement).value === '300');
    expect((qtyInput().element as HTMLInputElement).disabled).toBe(true);
    await btn(w, '调整 PO 分配')[0].trigger('click');
    await flushPromises();
    expect((qtyInput().element as HTMLInputElement).disabled).toBe(false);
    const styleInput = w.findAll('input').find((i: any) => (i.element as HTMLInputElement).value === 'LM003T');
    expect((styleInput.element as HTMLInputElement).disabled).toBe(true);
  });

  it('草稿、已下单的订单没有这个按钮（草稿直接编辑）', async () => {
    for (const st of ['DRAFT', 'CONFIRMED']) {
      const w = await open(st);
      expect(btn(w, '调整 PO 分配')).toHaveLength(0);
      w.unmount();
    }
  });

  it('加一个 PO 列、把 S 码挪 100 件过去：合计对得上才能存，存的是整张矩阵', async () => {
    const w = await open();
    await btn(w, '调整 PO 分配')[0].trigger('click');
    w.vm.addPoCol();
    w.vm.form.matrix.pos[1].po_no = '4200549989';
    w.vm.form.matrix.rows[0].qtys = [250, 0];
    await flushPromises();
    expect(w.vm.poAllocDiffs).toEqual(['LM003T / C044 / S 原 300 件，现在 250 件']);
    expect((btn(w, '保存 PO 分配')[0].element as HTMLButtonElement).disabled).toBe(true);
    w.vm.form.matrix.rows[0].qtys = [200, 100];
    await flushPromises();
    expect(w.vm.poAllocDiffs).toEqual([]);
    await btn(w, '保存 PO 分配')[0].trigger('click');
    await flushPromises();
    expect(mockUpdatePoAllocation).toHaveBeenCalledWith(148, expect.objectContaining({
      pos: [expect.objectContaining({ po_no: '4200549853' }), expect.objectContaining({ po_no: '4200549989' })],
      rows: [expect.objectContaining({ size: 'S', qtys: [200, 100] }), expect.objectContaining({ size: 'M', qtys: [300, 0] })],
    }));
  });

  it('复制行时带上尺码（尺码锁着，复制是为了改洗标号）', async () => {
    const w = await open();
    await btn(w, '调整 PO 分配')[0].trigger('click');
    w.vm.$.setupState.selSizes = [w.vm.form.matrix.rows[0]];
    w.vm.copyMatrixRows();
    expect(w.vm.form.matrix.rows[1]).toMatchObject({ style_no: 'LM003T', color: 'C044', size: 'S', article: '2299928' });
  });
});

// ── 12-16 老板反馈：保存后留在本页；推进后仍能编辑材料/分批生成合同 ───────────────
describe('OrderEditView · 保存不退出 / 推进后仍可编辑与分批生成合同', () => {
  const detail = (status = 'DRAFT', materials: any[] = []) => ({
    id: 1, order_no: 'O-1', status, style_no: 'ST-1', customer_po: 'PO-1', delivery_date: '2026-10-01',
    quote_id: 9, customer_id: 42, unit_price: 12.5, factory_id: 7, qty_total: 100,
    matrix: { matrix_data: { pos: [{ po_no: 'PO-1' }], rows: [{ style_no: 'ST-1', color: '黑', size: 'S', qtys: [100] }] } },
    materials,
  });
  const btn = (w: any, t: string) => w.findAll('button').filter((b: any) => b.text() === t);

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('role', UserRole.BUSINESS);
    mockRoute.params = { id: '1' };
    mockRoute.meta = {};
    mockRoute.name = 'OrderEdit';
    mockPush.mockClear();
    mockReplace.mockClear();
    mockUpdate.mockClear().mockResolvedValue({ data: { id: 1 } });
    mockOrderCreate.mockReset();
    mockGet.mockReset();
  });
  afterEach(() => { vi.clearAllMocks(); mockRoute.name = undefined; mockRoute.params = { id: '1' }; mockRoute.meta = {}; });


  it('已下单从报价仅补入空表，按原件数预填，保留原客户PO和单价，保存前不写入', async () => {
    mockGet.mockResolvedValue({ data:{...detail('CONFIRMED'), quote_id:null, currency:'USD'} });
    const w:any = mountView();
    const st=w.vm.$.setupState;
    await vi.waitFor(()=>expect(st.canFillMaterials).toBe(true));
    const source={quoteNo:'Q-1',items:[{id:8,item_name:'织带',unit:'米',quote_usage:'0.1230',loss_rate:0,rmb_price:'0.0000',zipper_teeth:'细齿'}]};
    const before=JSON.stringify(st.form.matrix);
    st.fillMaterials(source);
    expect(mockUpdateMaterials).not.toHaveBeenCalled();
    expect(mockImportFromQuote).not.toHaveBeenCalled();
    expect(st.form).toMatchObject({customerPo:'PO-1',unitPrice:12.5,currency:'USD'});
    expect(JSON.stringify(st.form.matrix)).toBe(before);
    expect(st.canFillMaterials).toBe(false);
    st.fillMaterials({quoteNo:'Q-2',items:[{item_name:'不应覆盖'}]});
    expect(st.sysPurchase(st.form.materials[0])).toBe(12.3);
    expect(st.finalValue(st.form.materials[0])).toBe(13);
    await st.saveMaterials();
    expect(mockUpdateMaterials).toHaveBeenCalledWith(1, [expect.objectContaining({
      item_name:'织带',unit_price:0,quote_item_id:8,net_usage:0.123,loss_rate:0,zipper_teeth:'细齿',final_purchase_manual:0
    })],true);
    w.unmount();
  });

  it('默认量动态向上取整，不取整可保留小数，改价或修改单耗不覆盖手填，清空恢复自动', async () => {
    mockGet.mockResolvedValue({data:detail('DRAFT',[{id:8,item_name:'里布',net_usage:0.123,loss_rate:0,unit:'米'}])});
    const w:any=mountView();
    const st=w.vm.$.setupState;
    await vi.waitFor(()=>expect(st.form.materials[0].itemName).toBe('里布'));
    const row=st.form.materials[0];
    expect(st.finalValue(row)).toBe(13);
    row.roundUp=0;
    expect(st.finalValue(row)).toBe(12.3);
    row.roundUp=null;
    st.editFinal(row,'13');
    await st.checkDeviation(row);
    row.netUsage=0.157;
    expect(st.finalValue(row)).toBe('13');
    expect(st.buildDto().materials[0]).toMatchObject({final_purchase:13,final_purchase_manual:1});
    st.editFinal(row,'');
    await st.checkDeviation(row);
    expect(st.finalValue(row)).toBe(16);
    expect(st.buildDto().materials[0].final_purchase_manual).toBe(0);
    row.unit='个';
    row.netUsage=0.07;
    st.form.matrix.rows[0].qtys[0]=300;
    expect(st.sysPurchase(row)).toBe(21);
    expect(st.finalValue(row)).toBe(21);
    st.editFinal(row,'-1');
    expect(st.checkOrderNumbers()).toContain('最终采购量');
    w.unmount();
  });

  it('保留历史手调、已订数量，自动值与旧值有差异时先保存再生成合同', async () => {
    const ms=[{id:1,final_purchase:'12.3000'}, {id:2,final_purchase:'12.8000'},
      {id:3,final_purchase:'12.3000',contracted:true},{id:4,final_purchase:'12.3000',final_purchase_manual:1}];
    mockGet.mockResolvedValue({data:detail('CONFIRMED',ms.map(m=>({...m,total_purchase:'12.3000',item_name:'料'+m.id,unit:'米',net_usage:0.123,loss_rate:0})))});
    const w:any=mountView();
    const st=w.vm.$.setupState;
    await vi.waitFor(()=>expect(st.form.materials.length).toBe(4));
    expect(st.form.materials.map((r:any)=>Number(st.finalValue(r)))).toEqual([13,12.8,12.3,12.3]);
    expect(st.hasAutoChanges).toBe(true);
    await st.onGenContract('material');
    expect(mockGenerate).not.toHaveBeenCalled();
    st.copyMatLine(2);
    expect(st.finalValue(st.form.materials[3])).toBe(13);
    w.unmount();
  });

  const appendPo = {
    customer:'BDS',currency:'CNY',route:'JINJIANG',bds:'APP-SS27-052',url:'po-2.xlsx',
    lines:[{poNo:'PO-2',qty:25,style:'ST-1',size:'S',color:'黑',date:'2026-10-05',article:'',price:50}],
  };
  it('旧单追加人民币 PO 后保存，原美元单价和交期保留，再次导入原 PO 只改本列',async()=>{
    const original={...detail(),att_po:'po-1.xlsx',currency:'USD',bds_order_no:'APP-SS26-033'};
    mockGet.mockResolvedValue({data:original});
    const w:any=mountView();
    await flushPromises();
    const st=w.vm.$.setupState;
    await st.applyCustomerPo(appendPo);
    expect(st.buildDto()).toMatchObject({customer_po:'PO-1,PO-2',qty_total:125,delivery_date:'2026-10-01',unit_price:12.5,currency:'USD',att_po:'po-1.xlsx,po-2.xlsx',
      matrix_data:{pos:[{po_no:'PO-1',unit_price:12.5,currency:'USD',bds_order_no:'APP-SS26-033'},{po_no:'PO-2',unit_price:50,currency:'CNY',payment_route:'JINJIANG',bds_order_no:'APP-SS27-052'}],
        rows:[{qtys:[100,25]}]}});
    const saved=st.buildDto();
    mockGet.mockResolvedValue({data:{...original,...saved,matrix:{matrix_data:saved.matrix_data}}});
    await st.save();
    expect(mockUpdate).toHaveBeenCalledWith(1,saved);
    expect(st.orderTotals).toEqual([{currency:'USD',amount:'1,250.00'},{currency:'CNY',amount:'1,250.00'}]);
    const confirm=vi.spyOn(ElMessageBox,'confirm').mockRejectedValueOnce('cancel').mockResolvedValueOnce('confirm' as Awaited<ReturnType<typeof ElMessageBox.confirm>>);
    const revised={...appendPo,lines:[{...appendPo.lines[0],qty:15,price:45}]};
    await st.applyCustomerPo(revised);
    expect(st.form.matrix.rows[0].qtys).toEqual([100,25]);
    await st.applyCustomerPo(revised);
    expect(st.form.matrix.rows[0].qtys).toEqual([100,15]);
    expect(st.buildDto().matrix_data.pos).toMatchObject([{unit_price:12.5,currency:'USD'},{unit_price:45,currency:'CNY'}]);
    confirm.mockRestore();
    w.unmount();
  });
  it('历史订单只有一个 PO 和总件数时保留原数和原价，不虚填颜色尺码',async()=>{
    mockGet.mockResolvedValue({data:{...detail(),currency:'USD',matrix:null}});
    const w:any=mountView();
    await flushPromises();
    const st=w.vm.$.setupState;
    await st.applyCustomerPo(appendPo);
    expect(st.buildDto()).toMatchObject({qty_total:125,matrix_data:{
      pos:[{po_no:'PO-1',unit_price:12.5,currency:'USD'},{po_no:'PO-2',unit_price:50,currency:'CNY'}],
      rows:[{style_no:'ST-1',color:'',size:'',qtys:[100,0]},{style_no:'ST-1',color:'黑',size:'S',qtys:[0,25]}],
    }});
    w.unmount();
  });
  it('仅有表头的旧单更正原 PO 和 BDS 后追加，不丢原号对应关系',async()=>{
    mockGet.mockResolvedValue({data:{...detail('CONFIRMED'),bds_order_no:'B-OLD',currency:'USD',matrix:null}});
    const w:any=mountView();
    await flushPromises();
    const st=w.vm.$.setupState;
    await w.find('input[placeholder="PO号"]').setValue('PO-NEW');
    await w.find('input[placeholder="如有，请按客户订单填写"]').setValue('B-NEW');
    await st.applyCustomerPo(appendPo);
    expect(st.buildDto().matrix_data.pos).toMatchObject([
      {po_no:'PO-NEW',original_po_no:'PO-1',unit_price:12.5,currency:'USD',bds_order_no:'B-NEW'},
      {po_no:'PO-2',unit_price:50,currency:'CNY',bds_order_no:'APP-SS27-052'},
    ]);
    expect(st.form.orderNo).toBe('O-1');
    w.unmount();
  });
  it('删除原 PO 后再追加，保留列和新列均不得冒用已删除列的原号',async()=>{
    mockGet.mockResolvedValue({data:detail()});
    const w:any=mountView();
    await flushPromises();
    const st=w.vm.$.setupState;
    await st.applyCustomerPo(appendPo);
    st.delPoCol(0);
    st.addPoCol();
    st.form.matrix.pos[1].po_no='PO-3';
    expect(st.buildDto().matrix_data.pos.map((p:any)=>p.original_po_no)).toEqual([undefined,undefined]);
    w.unmount();
  });
  it('旧单多个 PO 共用表头 BDS 时，新 PO 的 BDS 不覆盖原列',async()=>{
    mockGet.mockResolvedValue({data:{...detail(),bds_order_no:'B-OLD',currency:'USD',customer_po:'A,B',matrix:{matrix_data:{
      pos:[{po_no:'A'},{po_no:'B'}],rows:[{style_no:'ST-1',qtys:[60,40]}],
    }}}});
    const w:any=mountView();
    await flushPromises();
    const st=w.vm.$.setupState;
    await st.applyCustomerPo(appendPo);
    expect(st.buildDto().matrix_data.pos.map((p:any)=>p.bds_order_no)).toEqual(['B-OLD','B-OLD','APP-SS27-052']);
    w.unmount();
  });
  it('历史订单只有多个表头 PO 和总件数时，先核对原数量，原单不变',async()=>{
    mockGet.mockResolvedValue({data:{...detail('CONFIRMED'),customer_po:'A,B',matrix:null}});
    const w:any=mountView();
    await flushPromises();
    const st=w.vm.$.setupState;
    await st.applyCustomerPo(appendPo);
    expect(mockErrToast).toHaveBeenCalledWith(expect.stringContaining('核对原 PO 和数量'));
    expect(st.form.customerPo).toBe('A,B');
    expect(st.displayTotal).toBe(100);
    expect(st.draft.isDirty()).toBe(false);
    w.unmount();
  });

  it('已下单后追加不同单价和币种的 PO，提交变更按列携带价格，预览分币种核对',async()=>{
    const original={...detail('CONFIRMED'),currency:'USD'};
    mockGet.mockResolvedValue({data:original});
    const w:any=mountView();
    await flushPromises();
    const st=w.vm.$.setupState;
    await st.applyCustomerPo(appendPo);
    const before={...original,total_amount:1250,matrix:original.matrix.matrix_data};
    const after={...before,...st.buildDto(),matrix:st.buildDto().matrix_data,total_amount:null};
    mockRevise.mockResolvedValueOnce({data:{before,after,progress:{},usage:[],effects:[]}});
    await st.previewRevision();
    expect(mockRevise).toHaveBeenCalledWith(1,expect.objectContaining({matrix:expect.objectContaining({pos:[
      expect.objectContaining({po_no:'PO-1',unit_price:12.5,currency:'USD'}),
      expect.objectContaining({po_no:'PO-2',unit_price:50,currency:'CNY'}),
    ]})}));
    const changes=st.revisionDialog.$.setupState.differences;
    expect(changes).toContainEqual(['PO PO-2 单价','—','CNY 50.00']);
    expect(changes).toContainEqual(['订单金额','USD 1,250.00','USD 1,250.00 / CNY 1,250.00']);
    w.unmount();
  });

  it('编辑已存在订单点保存：留在当前编辑页并重新装载，不再跳回订单列表', async () => {
    mockGet.mockResolvedValue({ data: detail('DRAFT') });
    const w: any = mountView();
    await vi.waitFor(() => expect(w.vm.form.orderNo).toBe('O-1'));
    await flushPromises();
    mockGet.mockClear();
    await w.vm.save();
    await flushPromises();
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockGet).toHaveBeenCalled(); // 保存后重新装载本单最新数据
    expect(mockPush).not.toHaveBeenCalledWith({ name: 'Orders' });
    expect(w.vm.form.orderNo).toBe('O-1');
  });

  it('新建订单点保存：留在该订单编辑页，不跳回列表，可直接点推进状态', async () => {
    mockRoute.params = {};
    mockOrderCreate.mockResolvedValue({ data: { id: 88 } });
    const w: any = mountView();
    await flushPromises();
    const st = w.vm.$.setupState;
    st.quotes = [{ id: 8, quote_no: 'Q-8', customer_id: 42 }];
    w.vm.onQuoteChange(8);
    Object.assign(w.vm.form, { customerPo: 'PO-1', styleNo: 'ST-1', deliveryDate: '2026-10-01' });
    await w.vm.save();
    await flushPromises();
    expect(mockOrderCreate).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith({ name: 'OrderEdit', params: { id: 88 } });
    expect(mockPush).not.toHaveBeenCalledWith({ name: 'Orders' });
  });

  it('推进到已下单后（编辑页）：抬头变更可用、材料可编辑、分批生成合同入口保留', async () => {
    mockGet.mockResolvedValue({ data: detail('CONFIRMED', [
      { id: 11, item_name: '面料A', supplier: '坤业', unit: '米', net_usage: 1, loss_rate: 3, split_mode: 'NONE', contracted: false },
      { id: 12, item_name: '里布B', supplier: '待定', unit: '米', net_usage: 1, loss_rate: 3, split_mode: 'NONE', contracted: false },
    ]) });
    const w: any = mountView();
    await vi.waitFor(() => expect(w.vm.form.materials.length).toBe(2));
    await flushPromises();
    const st = w.vm.$.setupState;
    expect(st.revising).toBe(true);
    expect(st.matOpen).toBe(true);
    expect(st.matReadonly).toBe(false);
    expect(st.canGenContract).toBe(true);
    expect(btn(w, '保存变更')).toHaveLength(1);
    expect(btn(w, '保存用料')).toHaveLength(1);
    expect(btn(w, '为未下单的材料生成')).toHaveLength(1);
    expect(btn(w, '生成加工合同')).toHaveLength(1);
    expect((btn(w, '为未下单的材料生成')[0].element as HTMLButtonElement).disabled).toBe(false);
    expect((btn(w, '生成加工合同')[0].element as HTMLButtonElement).disabled).toBe(false);
  });

  it('草稿保存后直接推进，继续在原页修改 PO、BDS 订单号和单价，变更核对后仍可生成加工合同', async () => {
    mockGet.mockResolvedValue({ data: detail('DRAFT') });
    const w: any = mountView();
    await flushPromises();
    await btn(w, '保存')[0].trigger('click');
    await flushPromises();
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    mockGet.mockResolvedValue({ data: detail('CONFIRMED') });
    await btn(w, '推进状态')[0].trigger('click');
    await flushPromises();
    expect(mockAdvance).toHaveBeenCalledWith(1);
    const st = w.vm.$.setupState;
    expect(st.draft.isDirty()).toBe(false);
    const po = w.find('input[placeholder="PO号"]');
    expect(po.element.disabled).toBe(false);
    await po.setValue('4200549704');
    await w.find('input[placeholder="如有，请按客户订单填写"]').setValue('APP-SS27-052');
    const price = w.findAll('input').find((x: any) => x.element.value === '12.5');
    expect(price.element.disabled).toBe(false);
    await price.setValue('13.5');
    st.form.factoryId = 15;
    await btn(w, '生成加工合同')[0].trigger('click');
    expect(mockPush).not.toHaveBeenCalled(); // 不把上次保存的工厂带到新合同
    const preview = vi.spyOn(st.revisionDialog, 'open').mockImplementation(() => {});
    mockRevise.mockResolvedValueOnce({ data: { token: 'test' } });
    await btn(w, '保存变更')[0].trigger('click');
    await flushPromises();
    expect(mockRevise).toHaveBeenCalledWith(1, expect.objectContaining({
      customer_po: '4200549704', bds_order_no: 'APP-SS27-052', unit_price: 13.5, factory_id: 15,
      matrix: expect.objectContaining({ pos: [expect.objectContaining({
        po_no: '4200549704', bds_order_no: 'APP-SS27-052', original_po_no: 'PO-1',
      })] }),
    }));
    expect(preview).toHaveBeenCalledTimes(1);
    mockGet.mockResolvedValue({ data: { ...detail('CONFIRMED'), factory_id: 15 } });
    st.revisionDialog.$emit('saved');
    await flushPromises();
    expect(st.draft.isDirty()).toBe(false);
    expect(st.form.factoryId).toBe(15);
    expect(mockPush).not.toHaveBeenCalled();
    await btn(w, '生成加工合同')[0].trigger('click');
    expect(mockPush).toHaveBeenCalledWith({ path: '/contracts/new', query: { type: 'PROCESS', order_id: 1 } });
    w.unmount();
  });

  it('多 PO 每列保留自己的原号。删列、换号、追加 PO 后不把原号按序号错配', async () => {
    const d = detail('CONTRACTED');
    d.matrix.matrix_data.pos = ['A', 'B', 'C'].map(po_no => ({ po_no }));
    d.matrix.matrix_data.rows[0].qtys = [30, 40, 30];
    mockGet.mockResolvedValue({ data: d });
    const w: any = mountView();
    await flushPromises();
    const st = w.vm.$.setupState;
    expect(w.find('input[placeholder="PO号"]').element.readOnly).toBe(true);
    expect(st.buildDto().matrix_data.pos.every((p: any) => !('original_po_no' in p))).toBe(true);
    st.delPoCol(0);
    st.form.matrix.pos[0].po_no = 'B2';
    st.form.matrix.pos[1].po_no = 'C2';
    st.addPoCol();
    st.form.matrix.pos[2].po_no = 'D';
    st.form.matrix.pos[2].bds_order_no = 'NEW';
    st.syncPoHeader('po_no');
    st.syncPoHeader('bds_order_no');
    const dto = st.buildDto();
    expect(dto.customer_po).toBe('B2, C2, D');
    expect(dto.bds_order_no).toBe('NEW');
    expect(dto.matrix_data.pos.map((p: any) => [p.po_no, p.original_po_no])).toEqual([
      ['B2', 'B'], ['C2', 'C'], ['D', undefined],
    ]);
    w.unmount();
  });

  it('单列误填多个编号时提示逐列填写，未修改历史表头时不阻止保存', async () => {
    mockGet.mockResolvedValue({ data: { ...detail('DRAFT'), customer_po: 'A, B' } });
    const w: any = mountView();
    await flushPromises();
    expect(w.vm.validPoColumns()).toBe(true);
    await w.find('input[placeholder="PO号"]').setValue('A, C');
    await w.vm.save();
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockErrToast).toHaveBeenCalledWith(expect.stringContaining('加 PO 列'));
    w.unmount();
  });

  it('同一供应商分两批生成材料合同，保留订单页，已订行不重复提交', async () => {
    const materials = [11, 12].map(id => ({ id, item_name: '材料' + id, supplier: '供应商甲' }));
    const saved = (n: number) => ({ data: detail(n ? 'CONTRACTED' : 'CONFIRMED',
      materials.map((m, i) => ({ ...m, contracted: i < n }))) });
    mockGet.mockResolvedValueOnce(saved(0)).mockResolvedValueOnce(saved(1)).mockResolvedValue(saved(2));
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as Awaited<ReturnType<typeof ElMessageBox.confirm>>);
    mockGenerate.mockResolvedValue({ data: { created: 1 } });
    const w: any = mountView();
    try {
      await flushPromises();
      const st = w.vm.$.setupState;
      st.selMats = [st.form.materials[0]];
      await w.vm.$nextTick();
      await btn(w, '为勾选的 1 行生成材料合同')[0].trigger('click');
      await flushPromises();
      expect(mockGenerate).toHaveBeenCalledWith(1, [11]);
      expect(st.selMats).toHaveLength(0);
      expect(st.form.materials[0].contracted).toBe(true);
      expect(st.form.materials[1].contracted).toBe(false);
      // 方案 B：已订行可编辑参数，但再次选它点「为勾选行生成材料合同」仍自动跳过
      expect(st.rowLocked(st.form.materials[0])).toBe(false);
      st.selMats = [st.form.materials[0]];
      await st.onGenContract('material-selected');
      expect(mockGenerate).toHaveBeenCalledTimes(1);
      st.selMats = [...st.form.materials];
      await w.vm.$nextTick();
      await btn(w, '为勾选的 1 行生成材料合同')[0].trigger('click');
      await flushPromises();
      expect(mockGenerate).toHaveBeenNthCalledWith(2, 1, [12]);
      expect(st.form.materials.every((m: any) => m.contracted)).toBe(true);
      expect(mockPush).not.toHaveBeenCalled();
      expect(st.revising).toBe(true);
    } finally { confirm.mockRestore(); w.unmount(); }
  });

  it('同时修改抬头与用料，先保存用料不丢失未保存的加工厂', async () => {
    const d = detail('PRODUCING', [{ id: 11, item_name: '面料', supplier: '甲' }]);
    mockGet.mockResolvedValue({ data: d });
    const w: any = mountView();
    await flushPromises();
    const st = w.vm.$.setupState;
    st.form.factoryId = 15;
    st.form.materials[0].supplier = '乙';
    await st.previewRevision();
    expect(mockRevise).not.toHaveBeenCalled();
    expect(mockErrToast).toHaveBeenCalledWith(expect.stringContaining('保存用料'));
    mockGet.mockResolvedValue({ data: detail('PRODUCING', [{ id: 11, item_name: '面料', supplier: '乙' }]) });
    await btn(w, '保存用料')[0].trigger('click');
    await flushPromises();
    expect(mockUpdateMaterials).toHaveBeenCalledTimes(1);
    expect(st.form.factoryId).toBe(15);
    expect(st.form.materials[0].supplier).toBe('乙');
    expect(st.draft.isDirty()).toBe(true);
    w.unmount();
  });

  it.each([{ settled_at: '2026-12-08' }, { approval_status: 'PENDING' }])('已结清或待审批时不能修改订单、用料或生成合同 %o', async flags => {
    mockGet.mockResolvedValue({ data: { ...detail('CONTRACTED'), ...flags } });
    const w: any = mountView();
    await flushPromises();
    for (const label of ['保存变更', '保存用料', '生成合同', '生成加工合同']) expect(btn(w, label)).toHaveLength(0);
    expect(w.vm.matReadonly).toBe(true);
    w.unmount();
  });

  it('材料明细工具栏提供「复制行」，可批量复制勾选行到各自正下方并剥离已订状态与独立拷贝尺寸规格', async () => {
    const d = detail('CONTRACTED', [
      { id: 11, item_name: '420T消光尼丝纺', color: '酒红色', supplier: '苏州坤业', contracted: true, contracts: [{ id: 5, contract_no: 'HT-001' }], final_purchase: 534, shipped_qty: 200, size_specs: { M: '60cm' } },
      { id: 12, item_name: '里布', color: '黑色', supplier: '华新纺织', contracted: false },
      { id: 13, item_name: '5#拉链', color: '酒红色', supplier: '拉链厂', contracted: false, size_specs: { S: '55cm', M: '60cm' } },
    ]);
    mockGet.mockResolvedValue({ data: d });
    const w: any = mountView();
    try {
      await flushPromises();
      const st = w.vm.$.setupState;
      const copyBtns = btn(w, '复制行');
      expect(copyBtns.length).toBeGreaterThanOrEqual(1);
      const matCopyBtn = copyBtns[copyBtns.length - 1];
      expect(matCopyBtn.attributes('disabled')).toBeDefined();

      // 乱序勾选第 3 行和第 1 行（含已订行）
      st.selMats = [st.form.materials[2], st.form.materials[0]];
      await w.vm.$nextTick();
      expect(matCopyBtn.attributes('disabled')).toBeUndefined();
      await matCopyBtn.trigger('click');
      await w.vm.$nextTick();

      expect(st.form.materials.map((m: any) => m.itemName)).toEqual([
        '420T消光尼丝纺', '420T消光尼丝纺', '里布', '5#拉链', '5#拉链',
      ]);
      // 已订行复制出的新行剥离 id/已订/合同/实发/手填最终采购量，解锁可改
      const copy0 = st.form.materials[1];
      expect(copy0.id).toBeUndefined();
      expect(copy0.contracted).toBe(false);
      expect(copy0.contracts).toEqual([]);
      expect(copy0.finalPurchase).toBe('');
      expect(copy0.savedFinal).toBeUndefined();
      expect(copy0.shippedQty).toBeUndefined();
      expect(st.rowLocked(copy0)).toBe(false);
      // sizeSpecs 独立拷贝，改新行不串改原行
      copy0.sizeSpecs.M = '65cm';
      expect(st.form.materials[0].sizeSpecs.M).toBe('60cm');
    } finally { w.unmount(); }
  });
});
