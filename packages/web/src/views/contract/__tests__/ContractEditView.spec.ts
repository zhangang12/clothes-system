import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ElementPlus, { ElMessage, ElMessageBox } from 'element-plus';
import ContractEditView from '../ContractEditView.vue';
import { orderApi } from '@/api/order';
import { commonStubs } from '@/test-utils/el-stubs';
import { useAuthStore } from '@/stores/auth';
import { UserRole } from '@i9/types';

// #173 Nina「合同里面甲方无法填写」（合同 334）：
// ① 甲方住所 / 甲方代表/电话 取自工厂下拉，下拉原来只回编号和名称 → 永远是「—」（打印件同源）；
// ② 甲方挂的是一家类型对不上的工厂（占位工厂被改成了加工厂），材料合同的甲方下拉里没有它 → 框里只显示裸 ID「139」

const mockRoute: any = { params: { id: '334' }, query: {}, meta: {}, fullPath: '/contracts/334/edit', hash: '' };
vi.mock('vue-router', () => ({
  useRoute: () => mockRoute,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

const mockContractGet = vi.fn();
const mockFactorySelect = vi.fn();
const mockPaperStamp = vi.fn();
const mockUpload = vi.fn();
vi.mock('@/api/contract', () => ({
  contractApi: {
    get: (...a: any[]) => mockContractGet(...a),
    list: vi.fn().mockResolvedValue({ data: [] }),
    create: vi.fn(), update: vi.fn(), push: vi.fn(), priceHint: vi.fn().mockResolvedValue({ data: [] }),
    paperStamp: (...a: any[]) => mockPaperStamp(...a),
  },
}));
// 纸质盖章件上传：组件只用 uploadApi.upload 与 uploadErrMsg，其余走真实实现会发网络请求
vi.mock('@/api/upload', () => ({
  uploadApi: { upload: (...a: any[]) => mockUpload(...a) },
  uploadErrMsg: (e: any, fallback = '上传失败') => e?.response?.data?.msg ?? fallback,
  checkUploadSize: () => null,
}));
vi.mock('@/api/factory', () => ({ factoryApi: { select: (...a: any[]) => mockFactorySelect(...a) } }));
vi.mock('@/api/order', () => ({
  orderApi: { list: vi.fn().mockResolvedValue({ data: [] }), get: vi.fn().mockResolvedValue({ data: { id: 148, order_no: 'O-20261021-001' } }) },
}));
vi.mock('@/api/reconciliation', () => ({ reconciliationApi: { list: vi.fn().mockResolvedValue({ data: [] }) } }));
vi.mock('@/api/company', () => ({
  companyApi: {
    list: vi.fn().mockResolvedValue({ data: [{ id: 1, name: '南京达泰服装有限公司', is_default: 1 }] }),
    getDefault: vi.fn().mockResolvedValue({ data: null }),
  },
}));

const FACTORIES = [
  { id: '12', factory_no: 'S012', name: '苏州市坤业纺织有限公司', type: 'FABRIC', extra_types: null,
    address: '苏州市吴江区盛泽镇', contact_name: '王经理', contact_phone: '0512-6000000' },
  { id: '139', factory_no: 'S236', name: '金湖县德泰制衣有限公司', type: 'OUTSOURCE', extra_types: null,
    address: '金湖县衡阳南路85号', contact_name: '李长宝', contact_phone: '0517-80905008' },
  { id: '140', factory_no: 'S237', name: '另一家加工厂', type: 'OUTSOURCE', extra_types: null, address: 'x', contact_name: '', contact_phone: '' },
];
const contract = (o: any = {}) => ({
  id: 334, contract_no: 'HT-20261021-002', type: 'MATERIAL', factory_id: '139', order_id: '148', portal_status: 'DRAFT',
  approval_status: 'NONE', currency: 'CNY', deposit_ratio: 0, mid_ratio: 0, final_ratio: 100, materials: [], terms_json: {}, ...o,
});

function mountView() {
  const pinia = createPinia();
  setActivePinia(pinia);
  useAuthStore().setAuth({ access_token: 'tok', role: UserRole.BUSINESS, real_name: '大王' });
  return mount(ContractEditView, {
    global: { plugins: [pinia, ElementPlus], stubs: { ...commonStubs, FileUpload: true, RuleHint: true, DocLinks: true } },
  });
}
const valueOf = (w: any, label: string) =>
  (w.findAll('.el-form-item').find((i: any) => i.find('.el-form-item__label').text() === label)?.find('input').element as HTMLInputElement)?.value;

beforeEach(() => {
  localStorage.clear(); // 编辑页有本地草稿
  mockFactorySelect.mockReset().mockResolvedValue({ data: FACTORIES });
  mockContractGet.mockReset();
  mockPaperStamp.mockReset();
  mockUpload.mockReset();
});

describe('ContractEditView 甲方信息（#173）', () => {
  it('甲方住所、甲方代表/电话按所选工厂的资料带出（原来下拉不带地址，永远是「—」）', async () => {
    mockContractGet.mockResolvedValue({ data: contract({ factory_id: '12' }) });
    const w = mountView();
    await flushPromises();
    expect(valueOf(w, '甲方住所')).toBe('苏州市吴江区盛泽镇');
    expect(valueOf(w, '甲方代表/电话')).toBe('王经理 / 0512-6000000');
  });

  it('甲方挂着类型对不上的工厂：仍出现在选项里（显示名称不显示裸 ID），别的类型不对的照旧不列', async () => {
    mockContractGet.mockResolvedValue({ data: contract({ factory_id: '139' }) });
    const w = mountView();
    await flushPromises();
    const ids = (w.vm as any).$.setupState.filteredFactories.map((f: any) => f.id);
    expect(ids).toEqual(['12', '139']);
    expect(valueOf(w, '甲方住所')).toBe('金湖县衡阳南路85号');
  });
});

// 2026-11-03：几张订单的料合进一张合同后，其余订单原来显示「未订」；带入弹窗也看不出哪行下过，再勾一次就重复下单
describe('ContractEditView 选订单款号带入：已下过合同的料', () => {
  // 订单 156 的三行料：2286 已合进订单 157 名下的 HT-20261102-008；2295 没下过；2300 在本合同（路由 334）里
  const ORDER156 = {
    id: 156, order_no: 'O-20261028-004', style_no: 'LM1156.000.82972R', qty_total: 1223, delivery_date: '2026-12-30',
    matrix: { matrix_data: { rows: [] } },
    materials: [
      { id: 2286, item_name: '240T再生春亚纺涂层', supplier: '苏州誉绸纺织有限公司', unit: '米', net_usage: 0.72, split_mode: 'NONE',
        total_purchase: 906.98, final_purchase: 0, unit_price: 10, contracted: true,
        contracts: [{ id: 386, contract_no: 'HT-20261102-008', order_id: 157, order_no: 'O-20261028-005' }] },
      { id: 2295, item_name: '4号尼龙勿尾P头', supplier: '开易（广东）服装配件有限公司', unit: '条', net_usage: 1, split_mode: 'NONE',
        total_purchase: 1260, final_purchase: 0, unit_price: 1.2, puller: '勿尾P头', zipper_teeth: '4号尼龙', code_band: '白色码带',
        contracted: false, contracts: [] },
      { id: 2300, item_name: '洗标+进口标', supplier: '嘉兴古美印刷有限公司', unit: '套', net_usage: 1, split_mode: 'NONE',
        total_purchase: 1260, final_purchase: 0, unit_price: 0.3, contracted: true,
        contracts: [{ id: 334, contract_no: 'HT-20261021-002', order_id: 148, order_no: 'O-20261021-001' }] },
    ],
  };
  let confirmSpy: any; // ElMessageBox.confirm 的重载类型对不上 vi.spyOn 的默认 MockInstance
  async function openDialog() {
    mockContractGet.mockResolvedValue({ data: contract({ factory_id: '12' }) });
    vi.mocked(orderApi.get).mockResolvedValue({ data: ORDER156 } as any);
    const w = mountView();
    await flushPromises();
    const st = (w.vm as any).$.setupState;
    st.importOrderId = 156;
    st.importDialogVisible = true;
    await st.loadImportMaterials();
    await flushPromises();
    return { w, st };
  }
  const pick = (st: any, ...ids: number[]) => { st.importChecked = st.importMaterials.filter((m: any) => ids.includes(m.raw.id)); };
  afterEach(() => {
    confirmSpy?.mockRestore();
    vi.mocked(orderApi.get).mockResolvedValue({ data: { id: 148, order_no: 'O-20261021-001' } } as any);
  });

  it('弹窗每行标出「已订」和供应商；拉链三件套显示订单上的值（原来恒为「—」）', async () => {
    const { w } = await openDialog();
    const dlg = w.find('.el-dialog-stub');
    expect(dlg.findAll('.ordered-tag')).toHaveLength(2); // 2286（别的订单的合同）、2300（本合同）
    expect(dlg.text()).toContain('苏州誉绸纺织有限公司');
    expect(dlg.text()).toContain('开易（广东）服装配件有限公司');
    expect(dlg.text()).toContain('勿尾P头');
    expect(dlg.text()).toContain('白色码带');
  });

  it('勾了已下过合同的料：先点名确认；点取消就不带入，连订单都不再去取', async () => {
    const { st } = await openDialog();
    confirmSpy = vi.spyOn(ElMessageBox, 'confirm').mockRejectedValue('cancel');
    pick(st, 2286, 2295);
    const getCalls = vi.mocked(orderApi.get).mock.calls.length;
    await st.doImport();
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(String(confirmSpy.mock.calls[0][0])).toMatch(/1 行已经下过合同：240T再生春亚纺涂层（HT-20261102-008）/);
    expect(st.form.materials).toEqual([]);
    expect(st.importDialogVisible).toBe(true);
    expect(vi.mocked(orderApi.get).mock.calls.length).toBe(getCalls);
  });

  it('确认后照常带入：行上带着溯源 id 和拉链三件套', async () => {
    const { st } = await openDialog();
    confirmSpy = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as any);
    pick(st, 2286, 2295);
    await st.doImport();
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(st.form.materials.map((l: any) => l.order_material_id)).toEqual([2286, 2295]);
    expect(st.form.materials[1]).toMatchObject({ puller: '勿尾P头', zipper_teeth: '4号尼龙', code_band: '白色码带' });
  });

  it('只勾本合同自己已有的行（编辑草稿时重新带入替换）不弹确认', async () => {
    const { st } = await openDialog();
    confirmSpy = vi.spyOn(ElMessageBox, 'confirm');
    pick(st, 2300, 2295);
    await st.doImport();
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(st.form.materials.map((l: any) => l.order_material_id)).toEqual([2295, 2300]);
  });

  it('追加模式再带入本合同已有的行要确认（否则同一行料在本合同里出现两次）', async () => {
    const { st } = await openDialog();
    st.importMode = 'append';
    confirmSpy = vi.spyOn(ElMessageBox, 'confirm').mockRejectedValue('cancel');
    pick(st, 2300);
    await st.doImport();
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(String(confirmSpy.mock.calls[0][0])).toMatch(/洗标\+进口标（HT-20261021-002）/);
    expect(st.form.materials).toEqual([]);
  });

  it('补料合同带入已下过的料不弹确认（补料本来就是对下过的料再下一次）', async () => {
    const { st } = await openDialog();
    st.form.type = 'SUPPLEMENT';
    confirmSpy = vi.spyOn(ElMessageBox, 'confirm');
    pick(st, 2286);
    await st.doImport();
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(st.form.materials.map((l: any) => l.order_material_id)).toEqual([2286]);
  });
});

// 2026-12-09 单票核对业务闭环：PC 端合同页「落款 · 盖章」补传纸质盖章件（写库走 PATCH /contracts/:id/paper-stamp）
describe('ContractEditView 落款 · 盖章（纸质盖章件补传）', () => {
  const STAMPED_PAPER = contract({ stamp_mode: 'PAPER', stamp_paper_url: '/uploads/paper-stamp.pdf', stamped_at: '2026-12-01 10:00:00', stamped_by_supplier: 'PC补录:大王' });
  const STAMPED_ESEAL = contract({ stamp_mode: 'ESEAL', stamped_at: '2026-12-01 10:00:00', stamped_by_supplier: 'supplier1' });
  const state = (w: any) => (w.vm as any).$.setupState;

  it('按签章留痕展示状态：纸质件 / 电子章 / 尚未签章，并给出补传入口', async () => {
    mockContractGet.mockResolvedValue({ data: STAMPED_PAPER });
    let w = mountView();
    await flushPromises();
    expect(w.text()).toContain('已有纸质盖章件');
    expect(w.text()).toContain('补录人 PC补录:大王');
    expect(w.text()).toContain('预览盖章件');
    expect(w.text()).toContain('重新上传纸质盖章件');
    w.unmount();

    mockContractGet.mockResolvedValue({ data: STAMPED_ESEAL });
    w = mountView();
    await flushPromises();
    expect(w.text()).toContain('已盖电子章');
    expect(w.text()).toContain('签章人 supplier1');
    expect(w.text()).toContain('上传纸质盖章件');
    w.unmount();

    mockContractGet.mockResolvedValue({ data: contract() });
    w = mountView();
    await flushPromises();
    expect(w.text()).toContain('尚未签章（供应商可在门户电子签章，或由业务/管理员在此上传纸质盖章件）');
    w.unmount();
  });

  it('改版合同（revised=1）额外标出「改版待重签」', async () => {
    mockContractGet.mockResolvedValue({ data: contract({ ...STAMPED_ESEAL, revised: 1 }) });
    const w = mountView();
    await flushPromises();
    expect(w.text()).toContain('改版待重签');
    w.unmount();
  });

  it('草稿有未保存修改时先拦下，不发上传请求', async () => {
    mockContractGet.mockResolvedValue({ data: contract() });
    const w = mountView();
    await flushPromises();
    state(w).form.remark = '改了还没保存';
    const warn = vi.spyOn(ElMessage, 'warning').mockImplementation(() => ({} as any));
    const onError = vi.fn();
    try {
      await state(w).uploadPaperStamp({ file: new File(['x'], 'stamp.png'), onError });
      expect(warn).toHaveBeenCalledWith('草稿有未保存修改，请先点击『保存』再上传纸质盖章件');
      expect(mockUpload).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalled();
    } finally { warn.mockRestore(); w.unmount(); }
  });

  it('已有有效电子签章时先二次确认；取消则不上传、不改库', async () => {
    mockContractGet.mockResolvedValue({ data: STAMPED_ESEAL });
    const w = mountView();
    await flushPromises();
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockRejectedValue('cancel');
    const onError = vi.fn();
    try {
      await state(w).uploadPaperStamp({ file: new File(['x'], 'stamp.png'), onError });
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(String(confirm.mock.calls[0][0])).toBe('当前合同已有电子签章，上传纸质件将覆盖为纸质盖章记录，确认继续？');
      expect(mockUpload).not.toHaveBeenCalled();
      expect(mockPaperStamp).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalled();
    } finally { confirm.mockRestore(); w.unmount(); }
  });

  it('选择文件后上传 → 调 paper-stamp 接口 → 刷新详情并回填纸质盖章件', async () => {
    mockContractGet
      .mockResolvedValueOnce({ data: contract() })
      .mockResolvedValueOnce({ data: contract({ stamp_mode: 'PAPER', stamp_paper_url: '/uploads/paper-stamp-1.png' }) });
    mockUpload.mockResolvedValue({ data: { url: '/uploads/paper-stamp-1.png' } });
    mockPaperStamp.mockResolvedValue({ data: contract({ stamp_mode: 'PAPER', stamp_paper_url: '/uploads/paper-stamp-1.png' }) });
    const w = mountView();
    await flushPromises();
    const onSuccess = vi.fn();
    await state(w).uploadPaperStamp({ file: new File(['x'], 'stamp.png'), onSuccess, onError: vi.fn() });
    expect(mockUpload).toHaveBeenCalledTimes(1);
    expect(mockPaperStamp).toHaveBeenCalledWith(334, { stamp_paper_url: '/uploads/paper-stamp-1.png' });
    expect(onSuccess).toHaveBeenCalled();
    expect(state(w).form.stamp_mode).toBe('PAPER');
    expect(state(w).form.stamp_paper_url).toBe('/uploads/paper-stamp-1.png');
    w.unmount();
  });

  it('带 #contract-stamp 进入时自动滚到「落款 · 盖章」', async () => {
    mockRoute.hash = '#contract-stamp';
    const anchor = document.createElement('div');
    anchor.id = 'contract-stamp';
    const scroll = vi.fn();
    (anchor as any).scrollIntoView = scroll;
    document.body.appendChild(anchor);
    try {
      mockContractGet.mockResolvedValue({ data: contract() });
      const w = mountView();
      await flushPromises();
      expect(scroll).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });
      w.unmount();
    } finally {
      anchor.remove();
      mockRoute.hash = '';
    }
  });
});
