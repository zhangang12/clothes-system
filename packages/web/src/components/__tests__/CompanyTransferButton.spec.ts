import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import ElementPlus, { ElTooltip } from 'element-plus';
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
  it('滔远出口票须明确选择修改范围，仅转发票时展示保留订单并以本次预览确认', async () => {
    const invoice = { kind: 'export_invoice' as const, id: 7, label: '出口发票', no: 'S26DTX0107' };
    const group = { ...original, canKeepOrderCompany: true, documents: [invoice, ...original.documents] };
    const split = { ...group, version: 'invoice-only', retainedOrders: ['O-220', 'O-221'], documents: [invoice] };
    const preview = vi.spyOn(companyScopeApi, 'previewTransfer')
      .mockResolvedValueOnce({ data: group }).mockResolvedValueOnce({ data: split });
    const apply = vi.spyOn(companyScopeApi, 'transfer').mockResolvedValue({ data: { count: 1 } });
    const { wrapper } = await fixture('export_invoice');
    await wrapper.get('button').trigger('click');
    await flushPromises();
    const confirm = () => wrapper.findAll('button').find(b => b.text().startsWith('确认'))!;
    expect(confirm().attributes('disabled')).toBeDefined();
    await wrapper.get('input[type="radio"][value="invoice"]').setValue(true);
    await flushPromises();
    expect(preview).toHaveBeenLastCalledWith('export_invoice', 7, 2, true);
    expect(wrapper.text()).toContain('O-220、O-221');
    expect(wrapper.findAll('tbody tr').map(row => row.text())).toEqual(['出口发票S26DTX0107本单']);
    expect(confirm().text()).toBe('确认仅转出口发票');
    await confirm().trigger('click');
    await flushPromises();
    expect(apply).toHaveBeenCalledWith('export_invoice', 7, 2, 'invoice-only', undefined, true);
    wrapper.unmount();
  });

  it('已有退税核销时提示先撤销，切回整组也必须按新的预览确认', async () => {
    const group = { ...original, canKeepOrderCompany: true };
    const split = { ...group, retainedOrders: ['O-220'], version: 'blocked', blockers: ['请先撤销原核销'] };
    const preview = vi.spyOn(companyScopeApi, 'previewTransfer').mockResolvedValueOnce({ data: group })
      .mockResolvedValueOnce({ data: split }).mockResolvedValueOnce({ data: { ...group, version: 'updated' } });
    const apply = vi.spyOn(companyScopeApi, 'transfer').mockResolvedValue({ data: { count: 3 } });
    const { wrapper } = await fixture('export_invoice');
    await wrapper.get('button').trigger('click');
    await flushPromises();
    await wrapper.get('input[type="radio"][value="invoice"]').setValue(true);
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain('请先撤销原核销');
    const confirm = () => wrapper.findAll('button').find(b => b.text().startsWith('确认'))!;
    expect(confirm().attributes('disabled')).toBeDefined();
    expect(apply).not.toHaveBeenCalled();
    await wrapper.get('input[type="radio"][value="group"]').setValue(true);
    await flushPromises();
    expect(preview).toHaveBeenLastCalledWith('export_invoice', 7, 2);
    expect(wrapper.text()).not.toContain('O-220');
    await confirm().trigger('click');
    expect(apply).toHaveBeenCalledWith('export_invoice', 7, 2, 'updated', undefined);
    wrapper.unmount();
  });

  it('历史共享样衣/报价、其他主体及未授权角色均无入口', async () => {
    const getPreview = vi.spyOn(companyScopeApi, 'previewTransfer');
    // 双主体分账前的历史共享样衣/报价：company_id=null 是正式状态，不是「待归类」，维持无声隐藏
    for (const kind of ['quotation', 'sample_garment'] as const) {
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

  // #210 daisy：历史未归类单据以前连按钮一起消失，用户以为功能没上线；现在给灰态入口 + 归类提示
  it('历史未归类单据显示禁用入口和「待归类」提示，不再无声隐藏', async () => {
    const getPreview = vi.spyOn(companyScopeApi, 'previewTransfer');
    const { wrapper } = await fixture('contract', null);
    const button = wrapper.get('button');
    expect(button.text()).toBe('修改公司主体');
    expect(button.attributes('disabled')).toBeDefined();
    const tip = wrapper.findComponent(ElTooltip);
    expect(tip.exists()).toBe(true);
    expect(String(tip.props('content'))).toContain('历史单据待归类');
    expect(String(tip.props('content'))).toContain('工作台');
    await button.trigger('click');
    expect(getPreview).not.toHaveBeenCalled();
    expect(wrapper.find('.el-dialog-stub').exists()).toBe(false);
    wrapper.unmount();
  });

  it('归类后也无权办理的账号不显示误导性提示', async () => {
    useAuthStore().role = UserRole.FINANCE; // 财务对合同没有主体更正权限
    const { wrapper } = await fixture('contract', null);
    expect(wrapper.find('button').exists()).toBe(false);
    wrapper.unmount();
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

  it('达泰订单改到滔远时展示保留在达泰的出口发票提示，正常确认提交不传 keepOrderCompany', async () => {
    const orderTransfer: TransferPreview = {
      ...original,
      documents: [{ kind: 'order_main', id: 7, label: '订单', no: 'O-20261204-018' }],
      retainedInvoices: ['S26DTX0110'],
    };
    const preview = vi.spyOn(companyScopeApi, 'previewTransfer').mockResolvedValue({ data: orderTransfer });
    const apply = vi.spyOn(companyScopeApi, 'transfer').mockResolvedValue({ data: { count: 1 } });
    const { wrapper } = await fixture('order_main');
    await wrapper.get('button').trigger('click');
    await flushPromises();
    expect(preview).toHaveBeenCalledWith('order_main', 7, 2);
    expect(wrapper.text()).toContain('关联的达泰出口发票保留在达泰，不会随本次修改转入滔远');
    expect(wrapper.text()).toContain('S26DTX0110');
    const confirm = wrapper.findAll('button').find(b => b.text() === '确认修改')!;
    expect(confirm.attributes('disabled')).toBeUndefined();
    await confirm.trigger('click');
    await flushPromises();
    expect(apply).toHaveBeenCalledWith('order_main', 7, 2, orderTransfer.version, undefined);
    wrapper.unmount();
  });
});
