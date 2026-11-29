import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { ElMessage } from 'element-plus';
import { APPROVAL_CHANGED, reconciliationApi } from '../../api/reconciliation';
import ApprovalInbox from '../ApprovalInbox.vue';

vi.mock('vue-router', () => ({ useRouter: () => ({ currentRoute: { value: { name: 'Dashboard' } } }) }));
vi.mock('element-plus', () => ({ ElMessage: { info: vi.fn() } }));
vi.mock('../../api/reconciliation', () => ({
  OPEN_APPROVAL_DETAIL: 'i9:open-approval-detail',
  APPROVAL_CHANGED: 'i9:reconciliation-approval-changed',
  reconciliationApi: { approvalInbox: vi.fn() },
}));

const get = vi.mocked(reconciliationApi.approvalInbox);
const item = (id: number, reviewed_at = '2026-11-30T09:00:00Z') => ({
  id, reconcile_no: 'DZ-' + id, style_no: 'K1', reviewed_at,
});

describe('主管审批提醒', () => {
  let wrapper: VueWrapper;
  function show(userId: number) {
    wrapper = mount(ApprovalInbox, { props: { userId }, global: { stubs: {
      ElPopover: { template: '<div><slot name="reference"/><slot/></div>' },
      RouterLink: { props: ['to'], template: '<a :href="String(to.params.id)"><slot/></a>' },
    } } });
  }
  beforeEach(() => { localStorage.clear(); vi.clearAllMocks(); });
  afterEach(() => { wrapper?.unmount(); });
  async function refresh() {
    window.dispatchEvent(new Event(APPROVAL_CHANGED));
    await flushPromises();
  }
  it('首次展示已有任务；新增只提醒一次；退回重审可再次提醒；失败保留上次清单', async () => {
    get.mockResolvedValue({ data: [item(7)] });
    show(3);
    await flushPromises();
    expect(wrapper.get('a').attributes('href')).toBe('7');
    expect(ElMessage.info).not.toHaveBeenCalled();
    get.mockResolvedValue({ data: [item(8), item(7)] });
    await refresh();
    await refresh();
    expect(ElMessage.info).toHaveBeenCalledTimes(1);
    expect(ElMessage.info).toHaveBeenCalledWith(expect.stringContaining('DZ-8'));
    get.mockRejectedValueOnce(new Error('网络中断'));
    await refresh();
    expect(wrapper.findAll('a')).toHaveLength(2);
    expect(wrapper.text()).toContain('更新失败');
    get.mockResolvedValue({ data: [item(7, '2026-11-30T10:00:00Z')] });
    await refresh();
    expect(ElMessage.info).toHaveBeenCalledTimes(2);
    expect(wrapper.text()).not.toContain('DZ-8');
    get.mockResolvedValue({ data: [] });
    await refresh();
    expect(wrapper.text()).toContain('当前没有待您审批的对账单');
  });
  it('刷新页面后持续待审单不重复提示；新账号首次查看独立清单', async () => {
    localStorage.setItem('i9:approval-inbox:3', JSON.stringify(['7/2026-11-30T09:00:00Z']));
    get.mockResolvedValue({ data: [item(7), item(9)] });
    show(3);
    await flushPromises();
    expect(ElMessage.info).toHaveBeenCalledTimes(1);
    wrapper.unmount();
    show(3);
    await flushPromises();
    wrapper.unmount();
    show(4);
    await flushPromises();
    expect(ElMessage.info).toHaveBeenCalledTimes(1);
  });
});
