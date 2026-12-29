import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ElementPlus, { ElMessage, ElMessageBox } from 'element-plus';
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
const mockQuoteList = vi.fn();
const mockQuoteGet = vi.fn();
const mockQuoteCreate = vi.fn();
const mockQuoteUpdate = vi.fn();
const mockImportFromSample = vi.fn();
const mockClaimCompany = vi.fn().mockResolvedValue({ data: { id: 7, company_id: 1 } });
vi.mock('@/api/quote', () => ({
  quoteApi: {
    list: (...a: any[]) => mockQuoteList(...a),
    get: (...a: any[]) => mockQuoteGet(...a),
    create: (...a: any[]) => mockQuoteCreate(...a),
    update: (...a: any[]) => mockQuoteUpdate(...a),
    copy: vi.fn(),
    claimCompany: (...a: any[]) => mockClaimCompany(...a),
    submit: vi.fn(),
    adjust: vi.fn(),
    toContract: vi.fn(),
    importFromSample: (...a: any[]) => mockImportFromSample(...a),
  },
}));
// #218/#215：报价明细供应商下拉复用样衣管理的工厂档案口径 /factories/select
const mockFactorySelect = vi.fn();
vi.mock('@/api/factory', () => ({ factoryApi: { select: (...a: any[]) => mockFactorySelect(...a) } }));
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

// 供应商下拉默认可选两家工厂（#218/#215）；个别用例可覆盖
mockFactorySelect.mockResolvedValue({ data: [{ id: 1, name: '甲供应商' }, { id: 2, name: '乙供应商' }] });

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

  it('#228 人民币和外销报价同步试算，利润率 100% 不生成无效报价',async()=>{
    const w=await open();
    const vm:any=w.vm;
    vm.form.profitRate=20;vm.form.exchangeRate=6.5;
    vm.form.items=[{itemName:'面料',rmbPrice:30,quoteUsage:2,lossRate:0}];
    vm.form.fees=[{feeName:'加工费',rmbPrice:20,quoteUsage:1}];
    expect(vm.rmbTotal).toBe('100.00');expect(vm.usdTotal).toBe('15.38');
    await vm.$nextTick();
    expect(w.text()).toContain('含损材料 60.00 ＋ 费用 20.00');
    vm.form.profitRate=100;
    expect(vm.rmbTotal).toBe('-');
    w.unmount();
  });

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
      ['codeBand', 'color', 'itemName', 'lossRate', 'part', 'puller', 'quoteUsage', 'remark', 'rmbPrice', 'sampleMaterialId', 'sortOrder', 'supplier', 'unit', 'width', 'zipperTeeth']);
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


// ── #218/#215 ZYT/Amanda：报价明细供应商改下拉选择，并与样衣管理同步 ──
describe('QuoteEditView 供应商下拉与样衣同步（#218/#215）', () => {
  beforeEach(() => {
    mockCustomerList.mockResolvedValue({ data: [{ id: 1, customer_no: 'C-001', name: '在列客户' }] });
    mockSampleList.mockResolvedValue({ data: [{ id: 1, sample_no: 'S-001', style_no: 'ST-001' }] });
    mockCustomerGet.mockResolvedValue({ data: { id: 1, customer_no: 'C-001', name: '在列客户', contacts: [] } });
    mockSampleGet.mockResolvedValue({ data: { id: 1, sample_no: 'S-001', style_no: 'ST-001', materials: [] } });
    mockQuoteGet.mockResolvedValue({ data: { ...detail, customer_id: 1, buyer_id: null, sample_id: 1, items: [
      { item_name: '面料', part: '大身', supplier: '历史手填供应商', quote_usage: 2, rmb_price: 11, loss_rate: 3 },
      { item_name: '拉链', part: '门襟', supplier: '', quote_usage: 1, rmb_price: 2, loss_rate: 3 },
    ] } });
  });
  afterEach(() => { vi.clearAllMocks(); mockQuoteUpdate.mockReset(); mockRoute.params = { id: '7' }; mockRoute.meta = {}; });

  it('供应商列是可筛选/可清空/可新建的下拉，选项来自工厂档案，历史手填名称不丢', async () => {
    const w = mountView();
    const vm = w.vm as any;
    await vi.waitFor(() => expect(vm.form.items.length).toBe(2));
    expect(mockFactorySelect).toHaveBeenCalled();
    expect(vm.supplierFactories.map((f: any) => f.name)).toEqual(['甲供应商', '乙供应商']);
    // 供应商列的 el-select 必须带 allow-create：历史手填文本才不会在重开后变成空
    const selects = w.findAllComponents({ name: 'ElSelect' });
    const supplierSelect = selects.find((s) => s.attributes('allow-create') !== undefined);
    expect(supplierSelect).toBeTruthy();
    expect(supplierSelect!.props('clearable')).not.toBeUndefined();
    expect(supplierSelect!.attributes('filterable')).not.toBeUndefined();
    expect(supplierSelect!.attributes('default-first-option')).not.toBeUndefined();
    expect(w.text()).toContain('甲供应商');
    // 历史手填供应商名不在工厂档案里 → 原样保留，且保存不丢
    expect(vm.form.items[0].supplier).toBe('历史手填供应商');
    expect(vm.buildDto().items[0].supplier).toBe('历史手填供应商');
    w.unmount();
  });

  it('「从样衣同步供应商」只刷供应商列，不动报价耗用/单价/损耗', async () => {
    mockSampleGet.mockResolvedValue({ data: { id: 1, sample_no: 'S-001', materials: [
      { id: 101, item_name: '面料', part: '大身', supplier_name: '甲供应商' },
      { id: 102, item_name: '拉链', part: '门襟', supplier_name: '乙供应商' },
    ] } });
    const success = vi.spyOn(ElMessage, 'success').mockImplementation(() => ({}) as any);
    const w = mountView();
    const vm = w.vm as any;
    await vi.waitFor(() => expect(vm.form.items.length).toBe(2));
    const before = vm.form.items.map((i: any) => [i.quoteUsage, i.rmbPrice, i.lossRate]);
    const button = w.findAll('button').find((b) => b.text() === '从样衣同步供应商')!;
    expect(button).toBeTruthy();
    await button.trigger('click');
    await flushPromises();
    expect(mockSampleGet).toHaveBeenCalledWith(1);
    expect(vm.form.items.map((i: any) => i.supplier)).toEqual(['甲供应商', '乙供应商']);
    expect(vm.form.items.map((i: any) => [i.quoteUsage, i.rmbPrice, i.lossRate])).toEqual(before);
    expect(success).toHaveBeenCalledWith('已从样衣同步 2 行供应商');
    success.mockRestore();
    w.unmount();
  });

  it('有 sample_material_id 时按关联键精确匹配，同名同部位也不会串行', async () => {
    mockQuoteGet.mockResolvedValue({ data: { ...detail, customer_id: 1, buyer_id: null, sample_id: 1, items: [
      { item_name: '面料', part: '大身', supplier: '旧供应商', sample_material_id: 202, quote_usage: 2, rmb_price: 11, loss_rate: 3 },
    ] } });
    mockSampleGet.mockResolvedValue({ data: { id: 1, sample_no: 'S-001', materials: [
      { id: 101, item_name: '面料', part: '大身', supplier_name: '甲供应商' }, // 同名同部位，但不是这一行
      { id: 202, item_name: '面料', part: '大身', supplier_name: '乙供应商' },
    ] } });
    const w = mountView();
    const vm = w.vm as any;
    await vi.waitFor(() => expect(vm.form.status).toBe('DRAFT'));
    await w.findAll('button').find((b) => b.text() === '从样衣同步供应商')!.trigger('click');
    await flushPromises();
    expect(vm.form.items[0].supplier).toBe('乙供应商'); // 按关联键命中 202，而不是按名称猜第一行
    w.unmount();
  });

  it('历史数据没有 sample_material_id 时按品名+部位唯一匹配，不唯一就跳过（不乱猜）', async () => {
    mockSampleGet.mockResolvedValue({ data: { id: 1, sample_no: 'S-001', materials: [
      { item_name: '面料', part: '大身', supplier_name: '甲供应商' },
      { item_name: '面料', part: '大身', supplier_name: '乙供应商' }, // 同名同部位两行 → 不能确定
      { item_name: '拉链', part: '门襟', supplier_name: '乙供应商' },
    ] } });
    const info = vi.spyOn(ElMessage, 'info').mockImplementation(() => ({}) as any);
    const success = vi.spyOn(ElMessage, 'success').mockImplementation(() => ({}) as any);
    const w = mountView();
    const vm = w.vm as any;
    await vi.waitFor(() => expect(vm.form.items.length).toBe(2));
    await w.findAll('button').find((b) => b.text() === '从样衣同步供应商')!.trigger('click');
    await flushPromises();
    expect(vm.form.items[0].supplier).toBe('历史手填供应商'); // 不唯一 → 保持原值
    expect(vm.form.items[1].supplier).toBe('乙供应商');       // 唯一 → 同步
    expect(success.mock.calls.at(-1)?.[0]).toContain('已从样衣同步 1 行供应商');
    expect(String(success.mock.calls.at(-1)?.[0])).toContain('1 行品名+部位在样衣中不唯一，已跳过');
    expect(info).not.toHaveBeenCalled();
    success.mockRestore(); info.mockRestore();
    w.unmount();
  });

  it('保存返回 supplierSync.sampleLocked 时提示「关联样衣已锁定，未回写」且保存照常成功', async () => {
    const info = vi.spyOn(ElMessage, 'info').mockImplementation(() => ({}) as any);
    mockQuoteUpdate.mockResolvedValue({ data: { id: 7, supplierSync: { sampleLocked: true, synced: 0 } } });
    const w = mountView();
    const vm = w.vm as any;
    await vi.waitFor(() => expect(vm.form.status).toBe('DRAFT'));
    await vm.save();
    expect(mockQuoteUpdate).toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith('报价已保存；关联样衣已锁定，未回写样衣供应商');
    expect(mockPush).toHaveBeenCalledWith({ name: 'Quotes' });
    info.mockRestore();
    w.unmount();
  });

  it('保存返回 supplierSync.synced>0 时提示已回写样衣的行数', async () => {
    const success = vi.spyOn(ElMessage, 'success').mockImplementation(() => ({}) as any);
    mockQuoteUpdate.mockResolvedValue({ data: { id: 7, supplierSync: { sampleLocked: false, synced: 2 } } });
    const w = mountView();
    const vm = w.vm as any;
    await vi.waitFor(() => expect(vm.form.status).toBe('DRAFT'));
    await vm.save();
    expect(success).toHaveBeenCalledWith('报价已保存，已回写 2 行供应商到样衣');
    success.mockRestore();
    w.unmount();
  });

  it('从样衣导入的行回传 sampleMaterialId（bigint 字符串归一为 number），手填行为 null', async () => {
    mockQuoteGet.mockResolvedValue({ data: { ...detail, customer_id: 1, buyer_id: null, sample_id: 1, items: [
      { item_name: '面料', part: '大身', supplier: '甲', sample_material_id: '202', quote_usage: 1, rmb_price: 2, loss_rate: 3 },
      { item_name: '手填辅料', supplier: '乙', quote_usage: 1, rmb_price: 1, loss_rate: 3 },
    ] } });
    const vm = mountView().vm as any;
    await vi.waitFor(() => expect(vm.form.status).toBe('DRAFT'));
    expect(vm.form.items[0].sampleMaterialId).toBe(202);
    const dto = vm.buildDto();
    expect(dto.items[0].sampleMaterialId).toBe(202);
    expect(dto.items[1].sampleMaterialId).toBeNull();
  });

  it('复制行不继承样衣材料关联键（否则回写供应商会误改原样衣行）', async () => {
    mockQuoteGet.mockResolvedValue({ data: { ...detail, customer_id: 1, buyer_id: null, sample_id: 1, items: [
      { item_name: '面料', part: '大身', supplier: '甲', sample_material_id: 202, quote_usage: 1, rmb_price: 2, loss_rate: 3 },
    ] } });
    const vm = mountView().vm as any;
    await vi.waitFor(() => expect(vm.form.status).toBe('DRAFT'));
    vm.selItems = [vm.form.items[0]];
    vm.copyItems();
    expect(vm.form.items[1].sampleMaterialId).toBeUndefined();
    expect(vm.buildDto().items[1].sampleMaterialId).toBeNull();
  });

  it('未关联样衣时「从样衣同步供应商」禁用，避免误以为能同步', async () => {
    mockQuoteGet.mockResolvedValue({ data: { ...detail, customer_id: 1, buyer_id: null, sample_id: null, items: [
      { item_name: '面料', supplier: '甲', quote_usage: 1, rmb_price: 1, loss_rate: 3 },
    ] } });
    const w = mountView();
    const vm = w.vm as any;
    await vi.waitFor(() => expect(vm.form.status).toBe('DRAFT'));
    const button = w.findAll('button').find((b) => b.text() === '从样衣同步供应商')!;
    expect(button).toBeTruthy();
    expect(button.attributes('disabled')).not.toBeUndefined();
    w.unmount();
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
      expect(mockSampleList).toHaveBeenCalledWith({ page: 1, size: 100, exclude_abandoned: 1, scope: 'shared' });
      await vm.searchSamples('S-091');
      expect(mockSampleList).toHaveBeenLastCalledWith({ page: 1, size: 100, exclude_abandoned: 1, scope: 'shared', keyword: 'S-091' });
      vm.form.items[0].rmbPrice = 10;
      await vm.save();
      expect(mockQuoteUpdate).toHaveBeenCalledWith(7, expect.objectContaining({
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
      expect(mockQuoteUpdate).not.toHaveBeenCalled();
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
  it('历史共享报价顶栏提供「归属本公司」：二次确认后调归属接口并刷新（#219 需求变更）', async () => {
    // 清掉其它用例遗留的表单草稿，避免挂载时先弹「恢复未保存草稿」把 confirm 的第一次调用占掉
    localStorage.clear();
    shared();
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as any);
    const w = mountView(UserRole.BUSINESS);
    try {
      const vm = w.vm as any;
      await vi.waitFor(() => expect(vm.form.status).toBe('DRAFT'));
      const claim = w.findAll('.ops button').find(b => b.text() === '归属本公司');
      expect(claim).toBeTruthy();
      await claim!.trigger('click');
      await vi.waitFor(() => {
        expect(confirm.mock.calls.some((c: any[]) => c[1] === '归属本公司')).toBe(true);
      });
      const [message, title, options] = confirm.mock.calls.find((c: any[]) => c[1] === '归属本公司') as any[];
      expect(message).toContain('确认将本报价归属至');
      expect(message).toContain('归属后将不再共享，另一家公司不可见');
      expect(title).toBe('归属本公司');
      expect(options).toEqual(expect.objectContaining({ confirmButtonText: '确认归属' }));
      expect(mockClaimCompany).toHaveBeenCalledWith(7);
      await vi.waitFor(() => expect(mockQuoteGet).toHaveBeenCalledTimes(2));
    } finally { confirm.mockRestore(); w.unmount(); }
  });
});

describe('QuoteEditView 从其它报价勾选导入明细与费用', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    mockCustomerList.mockResolvedValue({ data: [{ id: 1, customer_no: 'C-001', name: '在列客户' }], total: 1 });
    mockSampleList.mockResolvedValue({ data: [{ id: 1, sample_no: 'S-001', style_no: 'ST-001' }], total: 1 });
    mockQuoteList.mockResolvedValue({ data: [] });
    mockQuoteGet.mockResolvedValue({
      data: {
        ...detail,
        customer_id: 1,
        buyer_id: null,
        sample_id: null,
        profit_rate: 10,
        items: [],
        fees: [],
      },
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
    mockRoute.params = { id: '7' };
    mockRoute.meta = {};
  });

  it('编辑态展示「从其它报价导入」与「从其它报价导入费用」，只读/已报价状态不显示', async () => {
    const w = mountView(UserRole.BUSINESS);
    try {
      await vi.waitFor(() => expect((w.vm as any).form.status).toBe('DRAFT'));
      const btnTexts = w.findAll('button').map((b) => b.text());
      expect(btnTexts).toContain('从其它报价导入');
      expect(btnTexts).toContain('从其它报价导入费用');
    } finally { w.unmount(); }

    mockQuoteGet.mockResolvedValue({ data: { ...detail, customer_id: 1, status: 'QUOTED', items: [], fees: [] } });
    const wLocked = mountView(UserRole.BUSINESS);
    try {
      await vi.waitFor(() => expect((wLocked.vm as any).form.status).toBe('QUOTED'));
      const btnTexts = wLocked.findAll('button').map((b) => b.text());
      expect(btnTexts).not.toContain('从其它报价导入');
      expect(btnTexts).not.toContain('从其它报价导入费用');
    } finally { wLocked.unmount(); }
  });

  it('导入明细会替换初始空占位行、清理样衣关联并保留已填费用，同名空白费用自动填入不重复', async () => {
    const msgSpy = vi.spyOn(ElMessage, 'success').mockImplementation(() => ({}) as any);
    const w = mountView(UserRole.BUSINESS);
    try {
      const vm = w.vm as any;
      await vi.waitFor(() => expect(vm.form.status).toBe('DRAFT'));
      // 模拟业务先手动填了「加工费」28 元，其它预设费用为空
      const procFee = vm.form.fees.find((f: any) => f.feeName === '加工费');
      procFee.rmbPrice = 28;

      vm.applyImportedQuoteLines({
        sourceQuoteNo: 'Q-20261229-019',
        items: [
          {
            item_name: '主标', part: '主标垫布上', supplier: '商标厂', unit: '个',
            quote_usage: '1.0000', rmb_price: '0.7900', loss_rate: '3.00',
            sample_material_id: 999, deviated_from_sample: true,
          },
          {
            item_name: '胶袋', part: '1件1包装', supplier: '包装厂', unit: '个',
            quote_usage: '1.0000', rmb_price: '0.5000', loss_rate: null,
          },
        ],
        fees: [
          { fee_name: '包装', rmb_price: '2.0000', quote_usage: '1.0000' },
          { fee_name: '运费', rmb_price: '2.5000', quote_usage: '1.0000' },
          { fee_name: '加工费', rmb_price: '30.0000', quote_usage: '1.0000' },
          { fee_name: '验货费', rmb_price: '1.5000', quote_usage: '1.0000' },
        ],
      });

      // 初始单条空行已被替换，不含空行；样衣关联键已剥离；数值去尾零
      expect(vm.form.items).toHaveLength(2);
      expect(vm.form.items[0]).toMatchObject({
        itemName: '主标', part: '主标垫布上', supplier: '商标厂',
        quoteUsage: 1, rmbPrice: 0.79, lossRate: 3,
        sampleMaterialId: undefined, deviatedFromSample: false, usageIsEstimate: false,
      });
      expect(vm.form.items[1]).toMatchObject({ itemName: '胶袋', quoteUsage: 1, rmbPrice: 0.5, lossRate: 3 });

      // 空白预设「包装」「运费」原地填入（不产生重复行）
      const packRows = vm.form.fees.filter((f: any) => f.feeName === '包装');
      expect(packRows).toHaveLength(1);
      expect(packRows[0].rmbPrice).toBe(2);
      const shipRows = vm.form.fees.filter((f: any) => f.feeName === '运费');
      expect(shipRows).toHaveLength(1);
      expect(shipRows[0].rmbPrice).toBe(2.5);

      // 已填价格的「加工费 28」原样保留不被覆盖，新导入的另行追加；自定义「验货费」追加
      const procRows = vm.form.fees.filter((f: any) => f.feeName === '加工费');
      expect(procRows.map((r: any) => r.rmbPrice)).toEqual([28, 30]);
      expect(vm.form.fees.some((f: any) => f.feeName === '验货费' && f.rmbPrice === 1.5)).toBe(true);

      // 提示文案准确
      expect(msgSpy).toHaveBeenCalledWith(expect.stringContaining('已从 Q-20261229-019 导入 2 行报价明细、4 行费用明细'));
    } finally { msgSpy.mockRestore(); w.unmount(); }
  });
});
