import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { defineComponent, h, nextTick, onMounted, onUnmounted } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { createRouter, createMemoryHistory, useRoute } from 'vue-router';
import MainLayout from '../MainLayout.vue';
import ApprovalInbox from '@/components/ApprovalInbox.vue';
import SidebarMenu from '../SidebarMenu.vue';
import TabsBar from '@/components/TabsBar.vue';
import ElementPlus from 'element-plus';
import { useAuthStore } from '@/stores/auth';
import { UserRole } from '@i9/types';
vi.mock('@/api/companyScope', () => ({ companyScopeApi: { options: async () => ({ data: [{ id: 1, name: '达泰' }] }) } }));

// ── H2 回归：同一路由换 :id 必须重建组件 ─────────────────────────────────────
// MainLayout 的 <component :is="Component" :key="$route.fullPath" /> 是根因修复：
// 没有 key 时「编辑样衣 #5」切「#7」Vue 复用实例，onMounted 不重跑、表单串数据。
// 这里用挂载/卸载计数探针直接断言重建行为。

let mountedCount = 0;
let unmountedCount = 0;

// 探针组件：把当前 :id 渲染出来，并记录挂载/卸载次数
const EditProbe = defineComponent({
  name: 'EditProbe',
  setup() {
    const route = useRoute();
    onMounted(() => { mountedCount += 1; });
    onUnmounted(() => { unmountedCount += 1; });
    return () => h('div', `edit-${String(route.params.id)}`);
  },
});

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/samples/:id/edit', component: EditProbe, meta: { title: '编辑样衣' } }],
  });
}

describe('MainLayout 路由视图', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    mountedCount = 0;
    unmountedCount = 0;
  });

  it.each([
    [UserRole.BUSINESS, ['reconciliations'], 'review'],
    [UserRole.SUPERVISOR, null, 'approval'],
    [UserRole.BUSINESS, ['samples'], null],
    [UserRole.FINANCE, ['reconciliations'], null],
    [UserRole.ADMIN, null, null],
  ] as const)('账号 %s 根据对账菜单和职责展示对应提醒（%j）', async (role, menu, mode) => {
    const auth = useAuthStore();
    auth.setAuth({ access_token: 't.' + btoa('{"sub":12}') + '.t', real_name: '测试', role, menu_keys: menu ? [...menu] : null });
    const router = makeRouter();
    await router.push('/samples/5/edit');
    const wrapper = mount(MainLayout, { global: { plugins: [router, ElementPlus], stubs: {
      TabsBar: true, FeedbackWidget: true, ChangePasswordDialog: true, SidebarMenu: true, ApprovalInbox: true,
    } } });
    try {
      await flushPromises();
      const inbox = wrapper.findComponent(ApprovalInbox);
      expect(inbox.exists()).toBe(!!mode);
      if (mode) expect(inbox.props()).toMatchObject({ userId: 12, mode });
    } finally {
      wrapper.unmount();
      auth.clearAuth();
    }
  });

  it('单据编辑页高亮所属模块，侧栏只展示该账号可访问的模块', async () => {
    useAuthStore().setAuth({ access_token: 'tok', real_name: '业务', role: UserRole.BUSINESS, menu_keys: ['samples'] });
    const router = makeRouter();
    await router.push('/samples/5/edit');
    const wrapper = mount(SidebarMenu, { global: { plugins: [router, ElementPlus] } });
    await flushPromises();
    expect(wrapper.get('.el-menu-item.is-active').text()).toBe('样衣管理');
    expect(wrapper.text()).not.toContain('付款管理');
    wrapper.unmount();
  });

  it('页签支持键盘打开菜单，按 Escape 回到原页签，关闭后聚焦相邻页签', async () => {
    const router = makeRouter();
    await router.push('/samples/5/edit');
    const wrapper = mount(TabsBar, { attachTo: document.body, global: { plugins: [router], stubs: { ElIcon: true } } });
    try {
      await router.push('/samples/6/edit');
      await nextTick();
      const link = wrapper.get('button[aria-current="page"]');
      await link.trigger('keydown', { key: 'F10', shiftKey: true });
      await nextTick();
      expect(document.activeElement).toBe(wrapper.get('.tab-menu button').element);
      await wrapper.get('.tab-menu button').trigger('keydown', { key: 'Escape' });
      expect(document.activeElement).toBe(link.element);
      expect(wrapper.find('.tab-menu').exists()).toBe(false);
      await wrapper.get('button[aria-label="关闭编辑样衣 #6页签"]').trigger('click');
      await flushPromises();
      expect(router.currentRoute.value.path).toBe('/samples/5/edit');
      expect(document.activeElement).toBe(wrapper.get('button[aria-current="page"]').element);
    } finally {
      wrapper.unmount();
      sessionStorage.removeItem('i9.tabs');
    }
  });

  it('窄屏主菜单单独开关，恢复宽屏后沿用桌面折叠偏好', async () => {
    localStorage.setItem('i9.side.collapsed', '1');
    const viewport = Object.assign(new EventTarget(), { matches: true });
    vi.stubGlobal('matchMedia', () => viewport);
    const router = makeRouter();
    await router.push('/samples/5/edit');
    const wrapper = mount(MainLayout, { global: { plugins: [router, ElementPlus], stubs: {
      TabsBar: true, FeedbackWidget: true, ChangePasswordDialog: true, SidebarMenu: true,
      ElDrawer: { props: ['modelValue'], template: '<aside v-if="modelValue" data-testid="mobile-menu"><slot /></aside>' },
    } } });
    try {
      const toggle = wrapper.get('.side-toggle');
      expect(toggle.attributes('aria-expanded')).toBe('false');
      await toggle.trigger('click');
      expect(wrapper.find('[data-testid="mobile-menu"]').exists()).toBe(true);
      expect(localStorage.getItem('i9.side.collapsed')).toBe('1');
      viewport.dispatchEvent(Object.assign(new Event('change'), { matches: false }));
      await nextTick();
      expect(toggle.attributes('aria-label')).toBe('展开菜单');
      expect(wrapper.find('[data-testid="mobile-menu"]').exists()).toBe(false);
    } finally {
      wrapper.unmount();
      vi.unstubAllGlobals();
      localStorage.removeItem('i9.side.collapsed');
    }
  });

  it('同一路由换 :id 时组件强制重建（H2：不重建会跨单据串数据）', async () => {
    const router = makeRouter();
    router.push('/samples/5/edit');
    await router.isReady();

    const wrapper = mount(MainLayout, {
      global: {
        plugins: [router],
        // 页签栏/反馈/改密弹窗与本次断言无关，stub 掉避免引入 API 调用
        stubs: { TabsBar: true, FeedbackWidget: true, ChangePasswordDialog: true },
      },
    });
    await flushPromises();

    expect(wrapper.text()).toContain('edit-5');
    expect(mountedCount).toBe(1);
    expect(unmountedCount).toBe(0);

    // 页签互切场景：URL 从 #5 换到 #7
    await router.push('/samples/7/edit');
    await nextTick();

    // 旧实例必须卸载、新实例必须挂载，且渲染的是新单据
    expect(unmountedCount).toBe(1);
    expect(mountedCount).toBe(2);
    expect(wrapper.text()).toContain('edit-7');
    expect(wrapper.text()).not.toContain('edit-5');
  });
});
