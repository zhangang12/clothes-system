import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import ElementPlus from 'element-plus';
import { canTransferDocument, UserRole } from '@i9/types';
import CompanyTransferButton from '../CompanyTransferButton.vue';
import { companyScopeApi, type PendingKind, type TransferPreview } from '@/api/companyScope';
import { initializeCompany, currentCompany } from '@/utils/companyScope';
import { useAuthStore } from '@/stores/auth';
import { useTabsStore } from '@/stores/tabs';
import { commonStubs } from '@/test-utils/el-stubs';

const companies = [{ id: 1, name: '甲公司' }, { id: 2, name: '乙公司' }];
const original: TransferPreview = {
  fromCompany: companies[0], toCompany: companies[1], version: 'version-1', blockers: [],
  documents: [
    { kind: 'contract', id: 7, label: '合同', no: 'HT-07' },
    { kind: 'reconciliation', id: 8, label: '对账单', no: 'DZ-08' },
    { kind: 'payment_request', id: 9, label: '付款申请', no: 'FK-09' },
  ],
};
async function fixture(kind: PendingKind = 'contract', owner: number | null = 1, dirty = false) {
  const Page = { template: '<div />' };
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/dashboard', component: Page },
    { path: '/contracts/:id/edit', component: Page, meta: { menu: 'contracts' } },
    { path: '/contracts', component: Page, meta: { menu: 'contracts' } },
    { path: '/reconciliations/:id/view', component: Page, meta: { menu: 'reconciliations' } },
  ] });
  await router.push('/contracts/7/edit');
  const tabs = useTabsStore();
  tabs.tabs = ['/contracts/7/edit', '/contracts', '/reconciliations/8/view', '/contracts/10/edit'].map(path => ({ path, title: path }));
  const wrapper = mount(CompanyTransferButton, {
    props: { kind, source: { id: 7, company_id: owner, created_by: 12 }, hasUnsavedChanges: () => dirty },
    global: { plugins: [ElementPlus, router], stubs: commonStubs },
  });
  return { wrapper, router, tabs };
}
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  setActivePinia(createPinia());
  useAuthStore().setAuth({ access_token: 'test', role: UserRole.SUPERVISOR, real_name: '测试主管' });
  initializeCompany(companies, 12);
});
afterEach(() => { vi.restoreAllMocks(); });
describe('修改公司主体', () => {
  it('共享、待归类、其他主体及未授权角色均无入口', async () => {
    const getPreview = vi.spyOn(companyScopeApi, 'previewTransfer');
    for (const kind of ['quotation', 'sample_garment', 'contract'] as const) {
      const { wrapper } = await fixture(kind, null);
      expect(wrapper.find('button').exists()).toBe(false);
      wrapper.unmount();
    }
    const { wrapper } = await fixture('contract', 2);
    expect(wrapper.find('button').exists()).toBe(false);
    await wrapper.setProps({ source: { id: 7, company_id: 1, created_by: 12 } });
    useAuthStore().role = UserRole.SHIPPING;
    await flushPromises();
    expect(wrapper.find('button').exists()).toBe(false);
    expect(getPreview).not.toHaveBeenCalled();
  });

  it('菜单授权、岗位与经办人范围与服务端相同', () => {
    const business = { id: 12, role: UserRole.BUSINESS };
    const finance = { id: 12, role: UserRole.FINANCE };
    for (const kind of ['payment_request', 'reconciliation', 'export_invoice']) {
      expect(canTransferDocument(kind, business, '12')).toBe(true);
      expect(canTransferDocument(kind, business, 88)).toBe(false);
      expect(canTransferDocument(kind, finance, 88)).toBe(true);
    }
    expect(canTransferDocument('contract', { ...business, menu_keys: [] }, 12)).toBe(false);
    expect(canTransferDocument('contract', { ...finance, menu_keys: ['contracts'] }, 12)).toBe(false);
    expect(canTransferDocument('prepayment', business, 88)).toBe(true);
    expect(canTransferDocument('customs_doc', { ...finance, menu_keys: ['ai-tools'] }, 12)).toBe(true);
    expect(canTransferDocument('customs_doc', { ...finance, menu_keys: ['ai-tools'] }, 88)).toBe(false);
  });

  it('核对整组单号后只提交一次，关闭已转移的页签并返回当前公司列表', async () => {
    const preview = vi.spyOn(companyScopeApi, 'previewTransfer').mockResolvedValue({ data: original });
    const apply = vi.spyOn(companyScopeApi, 'transfer').mockResolvedValue({ data: { count: 3 } });
    const { wrapper, router, tabs } = await fixture();
    await wrapper.get('button').trigger('click');
    await flushPromises();
    expect(preview).toHaveBeenCalledWith('contract', 7, 2);
    expect(wrapper.findAll('tbody tr').map(row => row.text())).toEqual(['合同HT-07本单', '对账单DZ-08', '付款申请FK-09']);
    await wrapper.get('textarea').setValue('按签章原件更正');
    const confirm = wrapper.findAll('button').find(b => b.text() === '确认修改 3 张单据')!;
    await Promise.all([confirm.trigger('click'), confirm.trigger('click')]);
    await flushPromises();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith('contract', 7, 2, original.version, '按签章原件更正');
    expect(wrapper.emitted('transferred')).toHaveLength(1);
    expect(tabs.tabs.map(t => t.path)).toEqual(['/contracts', '/contracts/10/edit']);
    expect(router.currentRoute.value.path).toBe('/contracts');
    expect(currentCompany.value?.id).toBe(1);
  });

  it('现有编辑未保存时保留表单，不发起预览', async () => {
    const preview = vi.spyOn(companyScopeApi, 'previewTransfer');
    const { wrapper } = await fixture('contract', 1, true);
    await wrapper.get('button').trigger('click');
    expect(preview).not.toHaveBeenCalled();
    expect(wrapper.find('.el-dialog-stub').exists()).toBe(false);
  });

  it('确认发生冲突后重查整组，仍有冲突时禁止提交', async () => {
    const updated = { ...original, version: 'version-2', blockers: ['该付款单已有跨主体引用'] };
    const preview = vi.spyOn(companyScopeApi, 'previewTransfer')
      .mockResolvedValueOnce({ data: original }).mockResolvedValueOnce({ data: updated });
    const apply = vi.spyOn(companyScopeApi, 'transfer').mockRejectedValue({ response: { status: 409 } });
    const { wrapper } = await fixture();
    await wrapper.get('button').trigger('click');
    await flushPromises();
    const confirm = wrapper.findAll('button').find(b => b.text().startsWith('确认修改'))!;
    await confirm.trigger('click');
    await flushPromises();
    expect(preview).toHaveBeenCalledTimes(2);
    expect(wrapper.text()).toContain(updated.blockers[0]);
    expect(confirm.element.disabled).toBe(true);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(wrapper.emitted('transferred')).toBeUndefined();
  });
});
