import { mount, flushPromises } from '@vue/test-utils';
import { beforeEach, expect, it, vi } from 'vitest';
import Vant from 'vant';
import LoginView from '../LoginView.vue';

const { post, setAuth, replace, route } = vi.hoisted(() => ({
  post: vi.fn(), setAuth: vi.fn(), replace: vi.fn(), route: { query: {} as { expired?: string } },
}));
vi.mock('../../api/index', () => ({ http: { post } }));
vi.mock('../../stores/auth', () => ({ usePortalAuthStore: () => ({ setAuth }) }));
vi.mock('vue-router', () => ({ useRouter: () => ({ replace }), useRoute: () => route }));

beforeEach(() => {
  vi.clearAllMocks();
  route.query = {};
});

it('只清理账号两端的空白，登录失败原因保留在页面，成功后打开合同', async () => {
  route.query.expired = '1';
  const view = mount(LoginView, { global: { plugins: [Vant] } });
  expect(view.text()).toContain('登录已失效');
  const username = view.get('input[name=username]');
  const password = view.get('input[name=password]');
  expect(username.attributes('autocapitalize')).toBe('none');
  await username.setValue('  \u200bs001　');
  await password.setValue(' field ');
  await view.get('button.show-password').trigger('click');
  expect(password.attributes('type')).toBe('text');
  expect(post).not.toHaveBeenCalled();
  for (const [status, message] of [
    [401, '大小写与空格'],
    [429, '登录服务繁忙，请 34 秒后重试。'],
    [400, '至少 6 位'],
    [503, '暂时不可用'],
    [0, '网络'],
  ]) {
    post.mockRejectedValueOnce({ response: { status, headers: { 'retry-after-global': '34' } } });
    await view.get('form').trigger('submit');
    await flushPromises();
    expect(view.get('[role=alert]').text()).toContain(message);
    expect(password.attributes('type')).toBe('password');
    expect(setAuth).not.toHaveBeenCalled();
  }
  post.mockResolvedValueOnce({ data: { access_token: 'test-token', factory_id: 1 } });
  await view.get('form').trigger('submit');
  await flushPromises();
  expect(post).toHaveBeenCalledWith('/auth/portal/login', { username: 's001', password: ' field ' });
  expect(replace).toHaveBeenCalledWith('/portal/contracts');
  expect(view.find('[role=alert]').exists()).toBe(false);
  view.unmount();
});

it('账号为空、密码过短不提交，连续点击登录只提交一次', async () => {
  const view = mount(LoginView, { global: { plugins: [Vant] } });
  const state = (view.vm as any).$.setupState;
  state.form.username = '  ';
  state.form.password = '123456';
  await state.handleLogin();
  state.form.username = 's001';
  state.form.password = '123';
  await state.handleLogin();
  expect(post).not.toHaveBeenCalled();
  state.form.password = '123456';
  post.mockResolvedValueOnce({ data: {} });
  await Promise.all([state.handleLogin(), state.handleLogin()]);
  expect(post).toHaveBeenCalledTimes(1);
  expect(setAuth).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
  view.unmount();
});
