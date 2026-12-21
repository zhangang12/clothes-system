import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { UserRole } from '@i9/types';
import { useAuthStore } from '@/stores/auth';
import { currentCompany } from '@/utils/companyScope';
import { APPROVAL_CHANGED, OPEN_APPROVAL_DETAIL, reconciliationApi } from '../../api/reconciliation';
import ApprovalInbox from '../ApprovalInbox.vue';

const route = vi.hoisted(() => ({ name: 'Dashboard', params: { id: '' } }));
vi.mock('vue-router', () => ({ useRouter: () => ({ currentRoute: { value: route } }) }));
vi.mock('../../api/reconciliation', () => ({
  OPEN_APPROVAL_DETAIL: 'i9:open-approval-detail',
  APPROVAL_CHANGED: 'i9:reconciliation-approval-changed',
  reconciliationApi: { approvalInbox: vi.fn(), reviewInbox: vi.fn() },
}));

const approval = vi.mocked(reconciliationApi.approvalInbox);
const review = vi.mocked(reconciliationApi.reviewInbox);
const item = (id: number, reviewed_at = '2026-11-30T09:00:00Z') => ({
  id, reconcile_no: 'DZ-' + id, style_no: 'K1', reviewed_at,
});
const pending = (id: number, updated_at = '2026-12-21T10:00:00Z') => ({
  ...item(id), reviewed_at: null, updated_at,
});

describe('对账待办提醒', () => {
  let wrapper: VueWrapper;
  async function show(userId: number, mode: 'approval' | 'review' = 'approval') {
    wrapper = mount(ApprovalInbox, { props: { userId, mode }, global: { stubs: {
      ElPopover: {
        props: ['visible'],
        template: '<div><slot name="reference"/><div v-if="visible"><slot/></div></div>',
      },
      RouterLink: { props: ['to'], template: '<a :href="String(to.params.id)"><slot/></a>' },
    } } });
    await flushPromises();
  }
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    vi.resetAllMocks();
    route.name = 'Dashboard';
  });
  afterEach(() => {
    wrapper?.unmount();
    vi.useRealTimers();
    currentCompany.value = null;
  });
  async function refresh() {
    window.dispatchEvent(new Event(APPROVAL_CHANGED));
    await flushPromises();
  }
  const expanded = () => wrapper.get('.inbox-trigger').attributes('aria-expanded') === 'true';
  const close = () => wrapper.get('.close-inbox').trigger('click');

  it('主管登录自动展开，新增和退回重审时重新展开，关闭不清除红标，全部处理后关闭清单', async () => {
    approval.mockResolvedValue({ data: [item(7)] });
    await show(3);
    expect(review).not.toHaveBeenCalled();
    expect(wrapper.get('a').attributes('href')).toBe('7');
    expect(wrapper.text()).toContain('待我审批');
    await close();
    await refresh();
    expect(expanded()).toBe(false);
    expect(wrapper.get('.count.pending').text()).toBe('1');
    approval.mockResolvedValue({ data: [item(8), item(7)] });
    await refresh();
    expect(wrapper.get('.count.pending').text()).toBe('2');
    expect(wrapper.text()).toContain('DZ-8');
    approval.mockRejectedValueOnce(new Error('网络中断'));
    await refresh();
    expect(wrapper.findAll('a')).toHaveLength(2);
    expect(wrapper.text()).toContain('更新失败');
    await close();
    approval.mockResolvedValue({ data: [item(7, '2026-11-30T10:00:00Z')] });
    await refresh();
    expect(expanded()).toBe(true);
    expect(wrapper.text()).not.toContain('DZ-8');
    approval.mockResolvedValue({ data: [] });
    await refresh();
    expect(expanded()).toBe(false);
    expect(wrapper.find('.count.pending').exists()).toBe(false);
    expect(wrapper.get('.count').text()).toBe('0');
  });

  it('业务员只读复核清单；轮询发现新单、主管退回时弹出，未变化不重复打扰', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    review.mockResolvedValue({ data: [] });
    await show(2, 'review');
    expect(approval).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain('待我复核');
    expect(expanded()).toBe(false);
    review.mockResolvedValue({ data: [pending(21)] });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(wrapper.get('a').attributes('href')).toBe('21');
    expect(wrapper.text()).toContain('去复核');
    await close();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(expanded()).toBe(false);
    review.mockResolvedValue({ data: [pending(21, '2026-12-21T10:05:00Z')] });
    await refresh();
    expect(expanded()).toBe(true);
    review.mockResolvedValue({ data: [] });
    await refresh();
    expect(wrapper.get('.count').text()).toBe('0');
  });

  it('同一页刷新不重复展开，重新登录即使原单未变也要展开', async () => {
    approval.mockResolvedValue({ data: [item(7)] });
    await show(3);
    await close();
    wrapper.unmount();
    await show(3);
    expect(expanded()).toBe(false);
    wrapper.unmount();
    useAuthStore(createPinia()).setAuth({ access_token: 'token', role: UserRole.SUPERVISOR, real_name: '主管' });
    await show(3);
    expect(expanded()).toBe(true);
  });

  it('按账号、公司分开记录；旧公司迟到的查询不会覆盖新公司', async () => {
    currentCompany.value = { id: 1, name: '甲' };
    let done!: (v: { data: ReturnType<typeof pending>[] }) => void;
    review.mockReturnValueOnce(new Promise(resolve => { done = resolve; }));
    await show(2, 'review');
    wrapper.unmount();
    currentCompany.value = { id: 2, name: '乙' };
    review.mockResolvedValue({ data: [pending(9)] });
    await show(2, 'review');
    done({ data: [pending(8)] });
    await flushPromises();
    expect(wrapper.text()).toContain('DZ-9');
    expect(wrapper.text()).not.toContain('DZ-8');
    expect(localStorage.getItem('i9:review-inbox:2.company-2')).not.toContain('8/');
    wrapper.unmount();
    await show(4, 'review');
    expect(expanded()).toBe(true);
    expect(localStorage.getItem('i9:review-inbox:4.company-2')).toContain('9/');
  });

  it('已在同一单据路由时可从提醒重新打开详情，查看不会代替审批', async () => {
    route.name = 'ReconciliationView';
    route.params.id = '7';
    approval.mockResolvedValue({ data: [item(7)] });
    await show(3);
    const openDetail = vi.fn();
    window.addEventListener(OPEN_APPROVAL_DETAIL, openDetail, { once: true });
    await wrapper.get('a').trigger('click.prevent');
    expect(openDetail).toHaveBeenCalledWith(expect.objectContaining({ detail: 7 }));
    expect(expanded()).toBe(false);
    expect(wrapper.get('.count.pending').text()).toBe('1');
  });
});
