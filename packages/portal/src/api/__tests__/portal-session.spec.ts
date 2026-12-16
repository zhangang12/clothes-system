import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { usePortalAuthStore } from '../../stores/auth';
import { http } from '../index';
import router from '../../router';

beforeEach(() => {
  localStorage.clear();
  setActivePinia(createPinia());
});
afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

it('浏览器拒绝读写存储时，已验证的登录仍可进入合同并发送凭据，退出后不可进入', async () => {
  for (const method of ['getItem', 'setItem', 'removeItem'] as const) {
    vi.spyOn(Storage.prototype, method).mockImplementation(() => { throw new DOMException('denied', 'SecurityError'); });
  }
  const auth = usePortalAuthStore();
  await router.push('/portal/contracts');
  expect(router.currentRoute.value.name).toBe('PortalLogin');
  auth.setAuth({ access_token: 'token-a', factory_id: 1 }, 's001');
  expect(auth.temporary).toBe(true);
  await router.push('/portal/contracts');
  expect(router.currentRoute.value.name).toBe('PortalContracts');
  await http.get('/portal/contracts', {
    adapter: async (config) => {
      expect(config.headers.Authorization).toBe('Bearer token-a');
      return { config, headers: {}, status: 200, statusText: 'OK', data: { code: 0, data: [] } };
    },
  });
  auth.clearAuth();
  await router.push('/portal/mine');
  expect(router.currentRoute.value.name).toBe('PortalLogin');
  expect(auth.currentToken()).toBeNull();
});

it('旧会话请求迟到的 401 或重新登录失败不能注销新账号', async () => {
  const auth = usePortalAuthStore();
  auth.setAuth({ access_token: 'previous', factory_id: 1 }, 's001');
  await expect(http.get('/portal/contracts', {
    adapter: async (config) => {
      expect(config.headers.Authorization).toBe('Bearer previous');
      auth.setAuth({ access_token: 'fresh', factory_id: 2 }, 's002');
      throw { config, response: { status: 401 } };
    },
  })).rejects.toMatchObject({ response: { status: 401 } });
  await expect(http.post('/auth/portal/login', {}, {
    adapter: async (config) => {
      expect(config.headers.Authorization).toBeUndefined();
      throw { config, response: { status: 401 } };
    },
  })).rejects.toMatchObject({ response: { status: 401 } });
  expect(auth.currentToken()).toBe('fresh');
  expect(auth.temporary).toBe(false);
  setActivePinia(createPinia());
  expect(usePortalAuthStore().account).toBe('s002');
  expect(usePortalAuthStore().factoryId).toBe(2);
  usePortalAuthStore().clearAuth();
  expect(localStorage.getItem('portal_token')).toBeNull();
});

it('另一标签页切换了工厂，原页面既不能借用新账号，也不能清除其凭据', () => {
  const first = usePortalAuthStore();
  first.setAuth({ access_token: 'previous', factory_id: 1 }, 's001');
  setActivePinia(createPinia());
  const second = usePortalAuthStore();
  second.setAuth({ access_token: 'fresh', factory_id: 2 }, 's002');
  expect(first.currentToken()).toBeNull();
  first.clearAuth();
  expect(second.currentToken()).toBe('fresh');
});
