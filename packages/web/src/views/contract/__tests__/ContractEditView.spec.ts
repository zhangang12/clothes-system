import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ElementPlus from 'element-plus';
import ContractEditView from '../ContractEditView.vue';
import { commonStubs } from '@/test-utils/el-stubs';
import { useAuthStore } from '@/stores/auth';
import { UserRole } from '@i9/types';

// #173 Nina「合同里面甲方无法填写」（合同 334）：
// ① 甲方住所 / 甲方代表/电话 取自工厂下拉，下拉原来只回编号和名称 → 永远是「—」（打印件同源）；
// ② 甲方挂的是一家类型对不上的工厂（占位工厂被改成了加工厂），材料合同的甲方下拉里没有它 → 框里只显示裸 ID「139」

const mockRoute: any = { params: { id: '334' }, query: {}, meta: {}, fullPath: '/contracts/334/edit' };
vi.mock('vue-router', () => ({
  useRoute: () => mockRoute,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

const mockContractGet = vi.fn();
const mockFactorySelect = vi.fn();
vi.mock('@/api/contract', () => ({
  contractApi: {
    get: (...a: any[]) => mockContractGet(...a),
    list: vi.fn().mockResolvedValue({ data: [] }),
    create: vi.fn(), update: vi.fn(), push: vi.fn(), priceHint: vi.fn().mockResolvedValue({ data: [] }),
  },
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
