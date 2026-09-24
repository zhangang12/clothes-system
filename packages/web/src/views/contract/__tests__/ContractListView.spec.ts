import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ElementPlus from 'element-plus';
import ContractListView from '../ContractListView.vue';
import { useAuthStore } from '@/stores/auth';
import { UserRole } from '@i9/types';
import { commonStubs } from '@/test-utils/el-stubs';

const mockPush = vi.fn();
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: mockPush }),
  useRoute: () => ({ params: {}, query: {} }),
}));

// 列表行：bigint 主键经 mysql2 出来是字符串，这里按真实响应给字符串 id
const rows = [{ id: '68', contract_no: 'HT-20260801-001', type: 'MATERIAL', portal_status: 'SHIPPING', factory_id: '5', total_amount: '1000.0000' }];
vi.mock('@/api/contract', () => ({
  contractApi: {
    list: vi.fn(() => Promise.resolve({ data: rows, total: 1 })),
    get: vi.fn(), getLogs: vi.fn(), approve: vi.fn(), approveShipment: vi.fn(), push: vi.fn(), recall: vi.fn(), remove: vi.fn(),
  },
}));
vi.mock('@/api/factory', () => ({ factoryApi: { select: vi.fn(() => Promise.resolve({ data: [] })) } }));
vi.mock('@/api/company', () => ({ companyApi: { getDefault: vi.fn() } }));

const mounted: Array<{ unmount: () => void }> = [];
function mountView() {
  const pinia = createPinia();
  setActivePinia(pinia);
  useAuthStore().setAuth({ access_token: 'tok', role: UserRole.BUSINESS, real_name: '测试业务' });
  const w = mount(ContractListView, { global: { plugins: [pinia, ElementPlus], stubs: { ...commonStubs, RuleHint: true } } });
  mounted.push(w);
  return w;
}

describe('ContractListView 复制 / 补料跳转（#154）', () => {
  beforeEach(() => { mockPush.mockClear(); });
  afterEach(async () => { await flushPromises(); while (mounted.length) mounted.pop()!.unmount(); });

  // 2026-09-24 #154 YSM：`&copy_from` 写在模板里被当成 HTML 实体「©」，补料合同拿不到原合同 id
  it('补料：带上原合同 parent_id 与 copy_from，地址里不能出现 ©', async () => {
    const w = mountView();
    await flushPromises();
    const btn = w.findAll('button').find((b) => b.text() === '补料');
    expect(btn).toBeTruthy();
    await btn!.trigger('click');
    expect(mockPush).toHaveBeenCalledWith({ path: '/contracts/new', query: { type: 'SUPPLEMENT', parent_id: '68', copy_from: '68' } });
    expect(JSON.stringify(mockPush.mock.calls)).not.toContain('©');
  });

  it('复制：带上源合同 copy_from 与类型', async () => {
    const w = mountView();
    await flushPromises();
    await w.findAll('button').find((b) => b.text() === '复制')!.trigger('click');
    expect(mockPush).toHaveBeenCalledWith({ path: '/contracts/new', query: { type: 'MATERIAL', copy_from: '68' } });
  });
});
