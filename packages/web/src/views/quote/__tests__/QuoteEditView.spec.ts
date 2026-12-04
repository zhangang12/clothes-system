import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ElementPlus from 'element-plus';
import QuoteEditView from '../QuoteEditView.vue';
import { quoteApi } from '@/api/quote';
import { useAuthStore } from '@/stores/auth';
import { UserRole } from '@i9/types';
import { commonStubs } from '@/test-utils/el-stubs';

// DictSelect 在 script 里直接 h(ElSelect)/h(ElOption)，绕开模板 stub → 模块级替身（与 commonStubs 同款）
vi.mock('element-plus', async (importOriginal) => {
  const mod = await importOriginal<any>();
  const stubs = await import('@/test-utils/el-stubs');
  return { ...mod, ElSelect: stubs.ElSelectStub, ElOption: stubs.ElOptionStub };
});

// ── Mock vue-router：编辑态 :id=7 ───────────────────────────────────────────
const mockPush = vi.fn();
const mockRoute: any = { params: { id: '7' }, query: {}, meta: {} };
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: mockPush }),
  useRoute: () => mockRoute,
}));

// ── API mock ────────────────────────────────────────────────────────────────
const mockQuoteGet = vi.fn();
const mockQuoteCreate = vi.fn();
const mockImportFromSample = vi.fn();
vi.mock('@/api/quote', () => ({
  quoteApi: {
    get: (...a: any[]) => mockQuoteGet(...a),
    create: (...a: any[]) => mockQuoteCreate(...a),
    update: vi.fn(),
    copy: vi.fn(),
    submit: vi.fn(),
    adjust: vi.fn(),
    toContract: vi.fn(),
    importFromSample: (...a: any[]) => mockImportFromSample(...a),
  },
}));
// errToast 是模块级函数，组件直接从 '@/api' 引入 —— 打成替身才能断言提示文案
const mockErrToast = vi.fn();
vi.mock('@/api', async (importOriginal) => ({ ...(await importOriginal<any>()), errToast: (...a: any[]) => mockErrToast(...a) }));
const mockCustomerList = vi.fn();
const mockCustomerGet = vi.fn();
vi.mock('@/api/customer', () => ({
  customerApi: {
    list: (...a: any[]) => mockCustomerList(...a),
    get: (...a: any[]) => mockCustomerGet(...a),
  },
}));
const mockSampleList = vi.fn();
const mockSampleGet = vi.fn();
vi.mock('@/api/sample', () => ({
  sampleApi: {
    list: (...a: any[]) => mockSampleList(...a),
    get: (...a: any[]) => mockSampleGet(...a),
  },
}));
vi.mock('@/api/company', () => ({ companyApi: { getDefault: vi.fn() } }));
vi.mock('@/api/dict', () => ({ dictApi: { list: vi.fn() } }));

// 报价详情：中间商 999 / 买家 888 / 样衣 777 均不在前 100 条选项里（size:100 截断场景）
const detail = {
  id: 7, quote_no: 'Q-20260719-001', customer_id: 999, buyer_id: 888, sample_id: 777,
  inquiry_date: '2026-07-01', currency: 'USD', exchange_rate: 7, status: 'DRAFT',
  items: [], fees: [], related_orders: [],
};

function mountView(role = UserRole.ADMIN) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const auth = useAuthStore();
  auth.setAuth({ access_token: 'tok', role, real_name: '测试用户' });
  return mount(QuoteEditView, {
    global: {
      plugins: [pinia, ElementPlus],
      stubs: { ...commonStubs, FileUpload: true, RuleHint: true, DocLinks: true },
    },
  });
}

describe('QuoteEditView 下拉截断回显(L24)', () => {
  beforeEach(() => {
    mockCustomerList.mockResolvedValue({ data: [{ id: 1, customer_no: 'C-001', name: '在列客户' }], total: 200 });
    mockSampleList.mockResolvedValue({ data: [{ id: 1, sample_no: 'S-001', style_no: 'ST-001' }], total: 200 });
    mockQuoteGet.mockResolvedValue({ data: detail });
    mockCustomerGet.mockImplementation((id: number) => Promise.resolve({
      data: id === 999
        ? { id: 999, customer_no: 'C-999', name: '截断中间商', contacts: [] }
        : { id: 888, customer_no: 'C-888', name: '截断买家', contacts: [] },
    }));
    mockSampleGet.mockResolvedValue({ data: { id: 777, sample_no: 'S-777', style_no: 'ST-777' } });
  });

  afterEach(() => {
    vi.clearAllMocks();
    mockRoute.params = { id: '7' };
    mockRoute.meta = {};
  });

  it.each([false, true])('报价耗用与单价在编辑页前移，查看页保留原位置：只读 %s', async (readonly) => {
    mockRoute.meta = { readonly };
    mockQuoteGet.mockResolvedValue({ data: { ...detail, items: [{ item_name: '棉布', quote_usage: 2, rmb_price: 3 }] } });
    const w = mountView();
    await vi.waitFor(() => {
      const cols = w.findAllComponents({ name: 'ElTableColumn' }).map(c => c.props('label'));
      const at = cols.indexOf('部位');
      expect(at).toBeGreaterThan(-1);
      if (readonly) {
        expect(cols[at + 1]).toBe('门幅');
        expect(cols.indexOf('报价耗用')).toBeGreaterThan(cols.indexOf('单位'));
      } else expect(cols.slice(at + 1, at + 3)).toEqual(['报价耗用', '人民币单价']);
    });
    w.unmount();
  });
  it('当前值不在前 100 条选项时按 id 补拉并入选项，不回显裸 ID', async () => {
    const wrapper = mountView();
    // 买家补拉是本修复独有：修复前没有任何代码按 buyer_id 拉详情
    await vi.waitFor(() => expect(mockCustomerGet).toHaveBeenCalledWith(888));
    await vi.waitFor(() => {
      expect(wrapper.text()).toContain('C-999 · 截断中间商');
      expect(wrapper.text()).toContain('C-888 · 截断买家');
      expect(wrapper.text()).toContain('S-777 · ST-777');
    });
  });

  it('当前值已在选项里时不额外补拉（loadContacts 的 get(1) 除外）', async () => {
    mockQuoteGet.mockResolvedValue({ data: { ...detail, customer_id: 1, buyer_id: 1, sample_id: 1 } });
    const wrapper = mountView();
    await vi.waitFor(() => expect(wrapper.text()).toContain('Q-20260719-001'));
    // 让挂载流程的剩余微任务跑完再断言“没有多余拉取”
    await new Promise((r) => setTimeout(r, 0));
    // customerApi.get 只会因 loadContacts(1) 被调，绝不按缺失 id 补拉
    expect(mockCustomerGet.mock.calls.every((c) => c[0] === 1)).toBe(true);
    // 样衣 1 已在选项里且有 sample_no → loadSampleNo/补拉都不发请求
    expect(mockSampleGet).not.toHaveBeenCalled();
  });
});

describe('QuoteEditView 复制行（#137 daisy：加料要跟同类辅料排在一起）', () => {
  it('复制出的行落在原行正下方，不继承样衣比对标记', async () => {
    mockQuoteGet.mockResolvedValue({ data: { ...detail, customer_id: 1, buyer_id: 1, sample_id: 1, items: [
      { item_name: '面料', supplier: '甲', rmb_price: 11, loss_rate: 3, deviated_from_sample: 1, usage_is_estimate: 1, sample_usage: 1.2 },
      { item_name: '松紧带', supplier: '乙', rmb_price: 0.3, loss_rate: 3 },
      { item_name: '主标', supplier: '丙', rmb_price: 0.33, loss_rate: 3 },
    ] } });
    const wrapper = mountView();
    await vi.waitFor(() => expect(wrapper.text()).toContain('Q-20260719-001'));
    const vm: any = wrapper.vm;
    await vi.waitFor(() => expect(vm.form.items.length).toBe(3));
    vm.selItems = [vm.form.items[0], vm.form.items[1]];
    vm.copyItems();
    expect(vm.form.items.map((i: any) => i.itemName)).toEqual(['面料', '面料', '松紧带', '松紧带', '主标']);
    expect(vm.form.items[1]).toMatchObject({ supplier: '甲', deviatedFromSample: false, usageIsEstimate: false });
    expect(vm.form.items[1]).not.toBe(vm.form.items[0]); // 是新对象，改新行不带动原行
    expect(vm.form.items[0].deviatedFromSample).toBe(true);
  });
});

describe('QuoteEditView 报价行移入费用明细', () => {
  async function open(status = 'DRAFT') {
    mockCustomerList.mockResolvedValue({ data: [], total: 0 });
    mockSampleList.mockResolvedValue({ data: [], total: 0 });
    mockQuoteGet.mockResolvedValue({ data: { ...detail, customer_id: 1, sample_id: null, buyer_id: null, status } });
    const wrapper = mountView();
    await vi.waitFor(() => expect((wrapper.vm as any).form.status).toBe(status));
    return wrapper;
  }

  it('按原行顺序移动、同名空预设只用一次，原有材料和手填费用保留', async () => {
    const w = await open();
    const vm = w.vm as any;
    vm.form.profitRate = 0;
    vm.form.items = [
      { itemName: '面料', rmbPrice: 10, quoteUsage: 2, lossRate: 5 },
      { itemName: '费用明细', lossRate: 3 },
      { itemName: '加工费', rmbPrice: 45, quoteUsage: 1, lossRate: 3 },
      { itemName: '加工费', rmbPrice: 2, quoteUsage: 2, lossRate: 3 },
      { itemName: '国内运费', rmbPrice: 1.5, quoteUsage: '' },
      { itemName: '线', rmbPrice: 0.5, quoteUsage: 0 },
      { itemName: '样衣费', rmbPrice: '', quoteUsage: 1 },
      { itemName: '包装', rmbPrice: 0, quoteUsage: 1 },
    ];
    vm.form.fees.find((f: any) => f.feeName === '线').rmbPrice = 0;
    vm.form.fees.find((f: any) => f.feeName === '样衣费').quoteUsage = 2;
    vm.addFee();
    Object.assign(vm.form.fees.at(-1), { feeName: '快递费', rmbPrice: 5, quoteUsage: 1 });
    const selection = vm.form.items.slice(1).reverse();
    vm.moveItemsToFees(selection);
    vm.moveItemsToFees(selection); // 旧选择重复提交时，用当前仍在材料表的行复核
    const dto = vm.buildDto();
    expect(dto.items.map((row: any) => row.itemName)).toEqual(['面料']);
    expect(dto.fees.map((f: any) => [f.feeName, f.rmbPrice, f.quoteUsage])).toEqual([
      ['加工费', 45, 1], ['线', 0, 1], ['包装', 0, 1], ['样衣费', undefined, 2],
      ['测试费', undefined, 1], ['运费', undefined, 1], ['快递费', 5, 1],
      ['加工费', 2, 2], ['国内运费', 1.5, 1], ['线', 0.5, 0], ['样衣费', undefined, 1],
    ]);
    expect(vm.rmbTotal).toBe('76.50');
    w.unmount();
  });

  it('只跳过没有业务数据的费用标题，缺品名的待补行保留', async () => {
    const w = await open();
    const vm = w.vm as any;
    vm.form.items = [
      { itemName: '费用明细：', rmbPrice: '', quoteUsage: '' },
      { itemName: '费用明细', rmbPrice: 0, quoteUsage: 1 },
      { itemName: '', rmbPrice: 3 },
    ];
    vm.moveItemsToFees([...vm.form.items]);
    expect(vm.form.items).toEqual([{ itemName: '', rmbPrice: 3 }]);
    expect(vm.form.fees.at(-1)).toMatchObject({ feeName: '费用明细', rmbPrice: 0, quoteUsage: 1 });
    w.unmount();
  });

  it('已报价单不提供移动入口，调用移动也不会改动明细', async () => {
    const w = await open('QUOTED');
    const vm = w.vm as any;
    vm.form.items = [{ itemName: '胶袋', rmbPrice: 1.2, quoteUsage: 1 }];
    vm.moveItemsToFees(vm.form.items);
    expect(w.text()).not.toContain('移入费用明细');
    expect(vm.form.items).toHaveLength(1);
    expect(vm.form.fees.some((f: any) => f.feeName === '胶袋')).toBe(false);
    w.unmount();
  });
});

describe('QuoteEditView 最终买家（#142 Nina：带出了别家中间商的买家，还清不掉）', () => {
  beforeEach(() => {
    mockQuoteGet.mockResolvedValue({ data: { ...detail, customer_id: 1, buyer_id: null, sample_id: null, items: [] } });
  });

  it('报价中间商和样衣的中间商不同：样衣上的买家不带入', async () => {
    const wrapper = mountView();
    const vm: any = wrapper.vm;
    await vi.waitFor(() => expect(vm.form.middlemanId).toBe(1));
    mockSampleGet.mockResolvedValueOnce({ data: { id: 149, customer_id: 25, buyer_id: 26, style_no: 'WIA273F501' } });
    await vm.onSample(149);
    expect(vm.form.buyerId).toBeFalsy();
    expect(vm.form.middlemanId).toBe(1);
  });

  it('中间商一致（或报价还没选中间商）时照常带入买家', async () => {
    const wrapper = mountView();
    const vm: any = wrapper.vm;
    await vi.waitFor(() => expect(vm.form.middlemanId).toBe(1));
    mockSampleGet.mockResolvedValueOnce({ data: { id: 150, customer_id: 1, buyer_id: 33, style_no: 'X' } });
    await vm.onSample(150);
    expect(vm.form.buyerId).toBe(33);
  });

  it('清空最终买家后保存发 null（后端把 undefined 当不改，发 undefined 就清不掉）', async () => {
    const wrapper = mountView();
    const vm: any = wrapper.vm;
    await vi.waitFor(() => expect(vm.form.middlemanId).toBe(1));
    vm.form.buyerId = undefined;
    vm.form.sampleId = undefined;
    const dto = vm.buildDto();
    expect(dto.buyerId).toBeNull();
    expect(dto.sampleId).toBeNull();
  });
});

// ── 2026-09-20 审查 ──────────────────────────────────────────────────────────
describe('QuoteEditView · 2026-09-20 审查', () => {
  beforeEach(() => {
    mockCustomerList.mockResolvedValue({ data: [{ id: 1, customer_no: 'C-001', name: '在列客户' }] });
    mockSampleList.mockResolvedValue({ data: [] });
    mockCustomerGet.mockResolvedValue({ data: { id: 1, customer_no: 'C-001', name: '在列客户', contacts: [] } });
    mockQuoteGet.mockResolvedValue({ data: { ...detail, customer_id: 1, buyer_id: null, sample_id: null, quote_qty: 500, items: [] } });
  });
  afterEach(() => { vi.clearAllMocks(); mockRoute.params = { id: '7' }; mockRoute.meta = {}; });

  // ── B111：报价数量清空发 undefined，清不掉 ──
  it('B111 清空报价数量后保存发 null（发 undefined 后端当「不改」，重开数字还在）', async () => {
    const vm: any = mountView().vm;
    await vi.waitFor(() => expect(vm.form.quoteQty).toBe(500));
    expect(vm.buildDto().quoteQty).toBe(500);
    vm.form.quoteQty = '';
    expect(vm.buildDto().quoteQty).toBeNull();
  });

  // ── B159：数值列自检按「有品名的行」编号，报错行号与表格行号对不上 ──
  it('B159 报错行号＝表格行号（第 1 行是空占位行时不能把第 2 行说成第 1 行）', async () => {
    const vm: any = mountView().vm;
    await vi.waitFor(() => expect(vm.form.items.length).toBeGreaterThan(0));
    vm.form.items = [
      { itemName: '', quoteUsage: '', rmbPrice: '', lossRate: 3 },
      { itemName: '拉链', quoteUsage: '若干', rmbPrice: '', lossRate: 3 },
    ];
    expect(vm.checkQuoteNumbers()).toContain('第 2 行');
    expect(vm.checkQuoteNumbers()).not.toContain('第 1 行');
  });

  // ── B112：新建带样衣的报价，create 成功、导入失败却提示「保存失败」──
  it('B112 建单成功后样衣导入失败：提示「报价已创建…可再点从样衣导入」，不报保存失败，也不再建一张', async () => {
    mockRoute.params = {};                  // 新建页
    const vm: any = mountView().vm;
    await vi.waitFor(() => expect(mockCustomerList).toHaveBeenCalled());
    vm.form.middlemanId = 1;
    vm.form.styleNo = 'ST-1';
    vm.form.sampleId = 777;
    vm.form.items = [{ itemName: '', quoteUsage: '', rmbPrice: '', lossRate: 3 }];   // 无明细 → 走自动带入样衣材料那条路
    mockQuoteCreate.mockResolvedValue({ data: { id: 900 } });
    mockImportFromSample.mockRejectedValue({ response: { data: { msg: '样衣不存在' } } });

    await vm.save();

    expect(mockQuoteCreate).toHaveBeenCalledTimes(1);           // 只建了一张
    expect(mockErrToast).toHaveBeenCalledWith(expect.stringContaining('报价已创建'));
    expect(mockErrToast).toHaveBeenCalledWith(expect.stringContaining('从样衣导入'));
    expect(mockErrToast).not.toHaveBeenCalledWith(expect.stringContaining('保存失败'));
    expect(mockPush).toHaveBeenCalledWith({ name: 'QuoteEdit', params: { id: 900 } });  // 人落在那张报价上
  });

  // ── B106：参考数据任一接口失败就不加载单据，空白表单还可编辑并保存 ──
  it('B106 客户下拉接口挂了也照常装载报价（只少几个下拉选项）', async () => {
    mockCustomerList.mockRejectedValue(new Error('500'));
    const vm: any = mountView().vm;
    await vi.waitFor(() => expect(vm.form.quoteNo).toBe('Q-20260719-001'));
    expect(vm.contentDisabled).toBe(false);
  });

  it('B106 报价本体装载失败时整页转只读，不给在空白表单上保存的机会', async () => {
    mockQuoteGet.mockRejectedValue({ response: { data: { msg: '报价单不存在' } } });
    const vm: any = mountView().vm;
    await vi.waitFor(() => expect(vm.contentDisabled).toBe(true));
    expect(vm.form.quoteNo).toBe('');
  });
});

describe('QuoteEditView 选到未授权客户的样衣（2026-09-21 Amanda：报价存不上，提示「客户 #31 不存在」）', () => {
  it('样衣挂在未授权的中间商下：不带入中间商，当场弹窗说明要找主管授权', async () => {
    const { ElMessageBox } = await import('element-plus');
    const alertSpy = vi.spyOn(ElMessageBox, 'alert').mockResolvedValue('confirm' as any);
    mockQuoteGet.mockResolvedValue({ data: { ...detail, customer_id: 1, buyer_id: null, sample_id: null, items: [] } });
    const wrapper = mountView();
    const vm: any = wrapper.vm;
    await vi.waitFor(() => expect(vm.form.middlemanId).toBe(1));
    vm.form.middlemanId = undefined; // 模拟新建：还没选中间商
    mockSampleGet.mockResolvedValueOnce({ data: { id: 298, customer_id: 31, middleman_name: 'DATEX', buyer_id: 32, style_no: 'I27.115.08581' } });
    mockCustomerGet.mockImplementation((id: number) => (id === 31 ? Promise.reject({ response: { status: 404 } }) : Promise.resolve({ data: { id, customer_no: `C-${id}`, name: `客户${id}` } })));
    await vm.onSample(298);
    expect(vm.form.middlemanId).toBeFalsy();
    expect(vm.form.buyerId).toBeFalsy();
    expect(vm.form.styleNo).toBe('I27.115.08581'); // 款号照常带入
    expect(alertSpy).toHaveBeenCalled();
    expect(String(alertSpy.mock.calls[0][0])).toContain('DATEX');
    expect(String(alertSpy.mock.calls[0][0])).toContain('授权');
    // 探测是否可见要静默，不能再冒一条「客户不存在」红字
    expect(mockCustomerGet).toHaveBeenCalledWith(31, { silent: true });
    alertSpy.mockRestore();
  });

  it('中间商可用（在下拉里或能查到详情）时照常带入', async () => {
    mockQuoteGet.mockResolvedValue({ data: { ...detail, customer_id: 1, buyer_id: null, sample_id: null, items: [] } });
    const wrapper = mountView();
    const vm: any = wrapper.vm;
    await vi.waitFor(() => expect(vm.form.middlemanId).toBe(1));
    vm.form.middlemanId = undefined;
    mockSampleGet.mockResolvedValueOnce({ data: { id: 150, customer_id: 30, middleman_name: 'RIACHUELO', buyer_id: null, style_no: 'X' } });
    mockCustomerGet.mockImplementation((id: number) => Promise.resolve({ data: { id, customer_no: `C-${id}`, name: `客户${id}` } }));
    await vm.onSample(150);
    expect(String(vm.form.middlemanId)).toBe('30');
  });
});

describe('QuoteEditView 样衣上的最终买家未授权（生产上 Dean/Nina 建出了自己打不开的报价）', () => {
  it('中间商可用、买家未授权：带入中间商，不带入买家并提示', async () => {
    const { ElMessage } = await import('element-plus');
    const warn = vi.spyOn(ElMessage, 'warning').mockImplementation(() => ({}) as any);
    mockQuoteGet.mockResolvedValue({ data: { ...detail, customer_id: 1, buyer_id: null, sample_id: null, items: [] } });
    const wrapper = mountView();
    const vm: any = wrapper.vm;
    await vi.waitFor(() => expect(vm.form.middlemanId).toBe(1));
    vm.form.middlemanId = undefined;
    mockSampleGet.mockResolvedValueOnce({ data: { id: 160, customer_id: 31, middleman_name: 'DATEX', buyer_id: 27, buyer_name: 'LRS', style_no: 'X' } });
    mockCustomerGet.mockImplementation((id: number) => (id === 27 ? Promise.reject({ response: { status: 404 } }) : Promise.resolve({ data: { id, customer_no: `C-${id}`, name: `客户${id}` } })));
    await vm.onSample(160);
    expect(String(vm.form.middlemanId)).toBe('31');
    expect(vm.form.buyerId).toBeFalsy();
    expect(String(warn.mock.calls.at(-1)?.[0])).toContain('LRS');
    warn.mockRestore();
  });
});


// ── 2026-09-30 #161/#162 Helen：「报价里能不能插 PDF 资料，现在只能截图」；10-01 老板拍板只作为附件存档 ──
describe('QuoteEditView · PDF 资料（#161/#162）', () => {
  const PDF = '/api/v1/uploads/file?p=misc%2F2026%2F10%2Fspec.pdf';
  beforeEach(() => {
    mockCustomerList.mockResolvedValue({ data: [{ id: 1, customer_no: 'C-001', name: '在列客户' }] });
    mockSampleList.mockResolvedValue({ data: [] });
    mockCustomerGet.mockResolvedValue({ data: { id: 1, customer_no: 'C-001', name: '在列客户', contacts: [] } });
    mockQuoteGet.mockResolvedValue({ data: { ...detail, customer_id: 1, attachments: PDF, items: [] } });
  });
  afterEach(() => { vi.clearAllMocks(); mockRoute.params = { id: '7' }; mockRoute.meta = {}; });

  it('打开报价带出已存的资料，保存原样提交；删光发空串（发 undefined 后端当「不改」，删不掉）', async () => {
    const vm: any = mountView().vm;
    await vi.waitFor(() => expect(vm.form.attachments).toBe(PDF));
    expect(vm.buildDto().attachments).toBe(PDF);
    vm.form.attachments = '';
    expect(vm.buildDto().attachments).toBe('');
  });

  it('上传框收 PDF、可多份、按文件列表显示（PDF 不当图片画），并注明只存档', async () => {
    const w = mountView();
    await vi.waitFor(() => expect((w.vm as any).form.attachments).toBe(PDF));
    const up = w.findAllComponents({ name: 'FileUpload' }).find((c) => c.props('modelValue') === PDF || c.attributes('modelvalue') === PDF);
    expect(up).toBeTruthy();
    const attrs = { ...up!.attributes(), ...up!.props() } as any;
    expect(String(attrs.accept)).toContain('.pdf');
    expect(attrs['list-type'] ?? attrs.listType).toBe('text');
    expect(attrs.multiple === '' || attrs.multiple === 'true' || attrs.multiple === true).toBe(true);
    expect(String(attrs.tip)).toContain('只存档');
  });
});

// #168 YSM「样衣明细中有颜色分组，现在报价从样衣带入后颜色不分组」（老板 10-19 拍板 A）
describe('QuoteEditView 报价明细颜色按色组分格（#168）', () => {
  beforeEach(() => {
    mockCustomerList.mockResolvedValue({ data: [{ id: 1, customer_no: 'C-001', name: '在列客户' }] });
    mockSampleList.mockResolvedValue({ data: [] });
    mockCustomerGet.mockResolvedValue({ data: { id: 1, customer_no: 'C-001', name: '在列客户', contacts: [] } });
    mockQuoteGet.mockResolvedValue({ data: { ...detail, customer_id: 1, buyer_id: null, sample_id: null, items: [
      { item_name: '300春亚纺', part: '前后大身', width: '1.45', color: '深咖色，咖色', loss_rate: 3 },
      { item_name: 'PU', part: '拉链盖齿', width: '1.45', color: '', loss_rate: 3 },
    ] } });
    localStorage.clear(); // 报价编辑页有本地草稿，别串到下一条
  });
  afterEach(() => { vi.clearAllMocks(); mockRoute.params = { id: '7' }; mockRoute.meta = {}; });

  it('从样衣带进来的「深咖色，咖色」一组一格；改一格回写到行上，保存仍是一个逗号串、不多带字段', async () => {
    const w = mountView();
    const vm: any = w.vm;
    await vi.waitFor(() => expect(vm.form.items.length).toBe(2));
    await flushPromises();
    expect(vm.contentDisabled).toBe(false);
    const cells = w.findAllComponents({ name: 'ColorGroupsInput' });
    expect(cells).toHaveLength(2);
    const vals = (i: number) => cells[i].findAll('input').map((x) => (x.element as HTMLInputElement).value);
    expect(vals(0)).toEqual(['深咖色', '咖色']);
    expect(vals(1)).toEqual(['']);
    await cells[0].findAll('input')[1].setValue('黑色');
    expect(vm.form.items[0].color).toBe('深咖色，黑色');
    const dto = vm.buildDto();
    expect(dto.items[0].color).toBe('深咖色，黑色');
    expect(Object.keys(dto.items[0]).sort()).toEqual(
      ['codeBand', 'color', 'itemName', 'lossRate', 'part', 'puller', 'quoteUsage', 'remark', 'rmbPrice', 'sortOrder', 'supplier', 'unit', 'width', 'zipperTeeth']);
  });

  it('已报价锁定后色组格只读：不出「＋色组」和 ✕', async () => {
    mockQuoteGet.mockResolvedValue({ data: { ...detail, customer_id: 1, buyer_id: null, sample_id: null, status: 'QUOTED', items: [
      { item_name: '300春亚纺', color: '深咖色，咖色', loss_rate: 3 },
    ] } });
    const w = mountView();
    await vi.waitFor(() => expect((w.vm as any).form.items.length).toBe(1));
    await flushPromises();
    const cell = w.findComponent({ name: 'ColorGroupsInput' });
    expect(cell.props('disabled')).toBe(true);
    expect(cell.text()).not.toContain('＋色组');
    expect(cell.findAll('.cg-x')).toHaveLength(0);
  });
});

describe('历史共享报价原单编辑', () => {
  beforeEach(() => {
    mockCustomerList.mockResolvedValue({ data: [{ id: 999, name: '中间商' }], total: 1 });
    mockSampleList.mockResolvedValue({ data: [{ id: 91, company_id: null, sample_no: 'S-091' }], total: 1 });
    mockSampleGet.mockResolvedValue({ data: { id: 777, company_id: 8, sample_no: 'S-777' } });
    mockCustomerGet.mockResolvedValue({ data: { id: 999 } });
  });
  afterEach(() => { vi.clearAllMocks(); mockRoute.meta = {}; });

  function shared(status = 'DRAFT') {
    mockQuoteGet.mockResolvedValue({ data: {
      ...detail, company_id: null, status, style_no: 'S-1', buyer_id: null,
      items: [{ item_name: '拉链', rmb_price: 8, quote_usage: 1, puller: '方形', zipper_teeth: '金属', code_band: '黑' }],
    } });
  }
  it.each(['DRAFT', 'ADJUSTING'])('%s 业务修改原单，保留原样衣和拉链规格；发出和转单仍走本公司报价', async status => {
    shared(status);
    const w = mountView(UserRole.BUSINESS);
    try {
      const vm = w.vm as any;
      await vi.waitFor(() => expect(vm.form.status).toBe(status));
      const buttons = w.findAll('.ops button').map(b => b.text());
      expect(buttons).toContain('保存');
      expect(buttons).not.toContain('发出报价');
      expect(buttons).not.toContain('转销售合同');
      expect(vm.form.sampleId).toBe(777);
      expect(vm.importableSamples.map((s: any) => s.id)).toEqual([91]);
      expect(mockSampleList).toHaveBeenCalledWith({ page: 1, size: 100, scope: 'shared' });
      await vm.searchSamples('S-091');
      expect(mockSampleList).toHaveBeenLastCalledWith({ page: 1, size: 100, scope: 'shared', keyword: 'S-091' });
      vm.form.items[0].rmbPrice = 10;
      await vm.save();
      expect(quoteApi.update).toHaveBeenCalledWith(7, expect.objectContaining({
        sampleId: 777, items: [expect.objectContaining({ rmbPrice: 10, puller: '方形', zipperTeeth: '金属', codeBand: '黑' })],
      }));
      expect(mockQuoteCreate).not.toHaveBeenCalled();
      expect(quoteApi.copy).not.toHaveBeenCalled();
    } finally { w.unmount(); }
  });
  it.each([
    [UserRole.BUSINESS, 'QUOTED'], [UserRole.BUSINESS, 'ORDERED'],
    [UserRole.BUSINESS, 'VOID'], [UserRole.FINANCE, 'DRAFT'],
  ] as const)('%s 打开 %s 时按权限和状态保持只读', async (role, status) => {
    shared(status);
    const w = mountView(role);
    try {
      const vm = w.vm as any;
      await vi.waitFor(() => expect(vm.form.status).toBe(status));
      expect(vm.contentDisabled).toBe(true);
      expect(w.findAll('.ops button').map(b => b.text())).not.toContain('保存');
      await vm.save();
      expect(quoteApi.update).not.toHaveBeenCalled();
    } finally { w.unmount(); }
  });
  it('业务在查看页可以打开同一张可改的共享原单', async () => {
    shared();
    mockRoute.meta = { readonly: true };
    const w = mountView(UserRole.BUSINESS);
    try {
      await vi.waitFor(() => expect(w.text()).toContain('编辑原单'));
      await w.findAll('.ops button').find(b => b.text() === '编辑原单')!.trigger('click');
      expect(mockPush).toHaveBeenCalledWith({ name: 'QuoteEdit', params: { id: 7 } });
    } finally { w.unmount(); }
  });
});
