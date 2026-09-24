import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';
import { useAuthStore } from '../auth';
import { UserRole } from '@i9/types';

// localStorage is available in jsdom; we spy on it per test
const localStorageMock = (() => {
  let store: Record<string, string> = {};
  return {
    getItem: (key: string) => store[key] ?? null,
    setItem: (key: string, value: string) => { store[key] = value; },
    removeItem: (key: string) => { delete store[key]; },
    clear: () => { store = {}; },
    // 登出要按前缀遍历清草稿（B144），真 Storage 的 length/key() 得有
    get length() { return Object.keys(store).length; },
    key: (i: number) => Object.keys(store)[i] ?? null,
  };
})();

describe('auth store', () => {
  beforeEach(() => {
    // Replace localStorage with our mock so the store reads empty state
    vi.stubGlobal('localStorage', localStorageMock);
    localStorageMock.clear();
    sessionStorage.clear();
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // ------------------------------------------------------------------ setAuth
  describe('setAuth()', () => {
    it('stores token, role and realName in state', () => {
      const store = useAuthStore();
      store.setAuth({ access_token: 'tok123', role: UserRole.ADMIN, real_name: '张三' });

      expect(store.token).toBe('tok123');
      expect(store.role).toBe(UserRole.ADMIN);
      expect(store.realName).toBe('张三');
    });

    it('persists values to localStorage', () => {
      const store = useAuthStore();
      store.setAuth({ access_token: 'tok123', role: UserRole.FINANCE, real_name: '李四' });

      expect(localStorageMock.getItem('token')).toBe('tok123');
      expect(localStorageMock.getItem('role')).toBe(UserRole.FINANCE);
      expect(localStorageMock.getItem('realName')).toBe('李四');
    });
  });

  // ----------------------------------------------------------------- clearAuth
  describe('clearAuth()', () => {
    it('resets state to null after being logged in', () => {
      const store = useAuthStore();
      store.setAuth({ access_token: 'tok', role: UserRole.BUSINESS, real_name: '王五' });
      store.clearAuth();

      expect(store.token).toBeNull();
      expect(store.role).toBeNull();
      expect(store.realName).toBeNull();
    });

    // ── B144：同一浏览器标签页换账号登录，列表还原上一个人的关键词/页码、
    //    编辑页还弹出上一个人的「未保存草稿」。登出时一并清掉。
    it('B144 登出清掉列表筛选记忆（i9.list.*，sessionStorage）', () => {
      sessionStorage.setItem('i9.list.orders', JSON.stringify({ query: { keyword: '上一个人的款号', page: 3 } }));
      sessionStorage.setItem('i9.list.payments', JSON.stringify({ prQuery: { factory_id: 7 } }));
      sessionStorage.setItem('i9.tabs', '[]'); // 页签由 tabs store 自己管，不归这里
      const store = useAuthStore();
      store.setAuth({ access_token: 'tok', role: UserRole.BUSINESS, real_name: '王五' });
      store.clearAuth();

      expect(sessionStorage.getItem('i9.list.orders')).toBeNull();
      expect(sessionStorage.getItem('i9.list.payments')).toBeNull();
      expect(sessionStorage.getItem('i9.tabs')).toBe('[]');
    });

    it('B144 登出清掉本地草稿（i9.draft.*），换账号不会弹出上一个人的未保存草稿', () => {
      localStorageMock.setItem('i9.draft./orders/5/edit', '{"t":1,"data":{"a":"上一个人填的"}}');
      localStorageMock.setItem('i9.colw.orders', '{"款号":200}'); // 列宽是个人偏好，不清
      const store = useAuthStore();
      store.setAuth({ access_token: 'tok', role: UserRole.FINANCE, real_name: '李四' });
      store.clearAuth();

      expect(localStorageMock.getItem('i9.draft./orders/5/edit')).toBeNull();
      expect(localStorageMock.getItem('i9.colw.orders')).toBe('{"款号":200}');
    });

    it('removes all keys from localStorage', () => {
      const store = useAuthStore();
      store.setAuth({ access_token: 'tok', role: UserRole.BUSINESS, real_name: '王五' });
      store.clearAuth();

      expect(localStorageMock.getItem('token')).toBeNull();
      expect(localStorageMock.getItem('role')).toBeNull();
      expect(localStorageMock.getItem('realName')).toBeNull();
    });
  });

  // ------------------------------------------------------------------ hasRole
  describe('hasRole()', () => {
    it('returns true when the user has the exact role', () => {
      const store = useAuthStore();
      store.setAuth({ access_token: 'tok', role: UserRole.ADMIN, real_name: 'Admin' });

      expect(store.hasRole(UserRole.ADMIN)).toBe(true);
    });

    it('returns true when role is one of several supplied roles', () => {
      const store = useAuthStore();
      store.setAuth({ access_token: 'tok', role: UserRole.FINANCE, real_name: 'Finance' });

      expect(store.hasRole(UserRole.ADMIN, UserRole.FINANCE)).toBe(true);
    });

    it('returns false when user role is not in the supplied list', () => {
      const store = useAuthStore();
      store.setAuth({ access_token: 'tok', role: UserRole.BUSINESS, real_name: 'Biz' });

      expect(store.hasRole(UserRole.ADMIN, UserRole.FINANCE)).toBe(false);
    });

    it('returns false when not logged in (role is null)', () => {
      const store = useAuthStore();
      // no setAuth call → role is null
      expect(store.hasRole(UserRole.ADMIN)).toBe(false);
    });

    it('returns false for PATTERNMAKER when checking ADMIN', () => {
      const store = useAuthStore();
      store.setAuth({ access_token: 'tok', role: UserRole.PATTERNMAKER, real_name: 'PM' });

      expect(store.hasRole(UserRole.ADMIN)).toBe(false);
    });

    it('SUPERVISOR 视同 ADMIN（2026-07-22 用户拍板）', () => {
      const store = useAuthStore();
      store.setAuth({ access_token: 'tok', role: UserRole.SUPERVISOR, real_name: 'Sup' });

      expect(store.hasRole(UserRole.ADMIN)).toBe(true);
      expect(store.hasRole(UserRole.ADMIN, UserRole.FINANCE)).toBe(true);
      // 但不反向冒充其它业务角色
      expect(store.hasRole(UserRole.FINANCE)).toBe(false);
    });
  });

  // --------------------------------------------------------------- isLoggedIn
  describe('token (login state)', () => {
    it('token is null before login', () => {
      const store = useAuthStore();
      expect(store.token).toBeNull();
    });

    it('token is set after setAuth()', () => {
      const store = useAuthStore();
      store.setAuth({ access_token: 'abc', role: UserRole.ADMIN, real_name: 'A' });
      expect(store.token).toBe('abc');
    });

    it('token is null after clearAuth()', () => {
      const store = useAuthStore();
      store.setAuth({ access_token: 'abc', role: UserRole.ADMIN, real_name: 'A' });
      store.clearAuth();
      expect(store.token).toBeNull();
    });

    it('picks up token that was already in localStorage (simulates page reload)', () => {
      // Seed localStorage before the store is created
      localStorageMock.setItem('token', 'persisted-token');
      localStorageMock.setItem('role', UserRole.FINANCE);
      localStorageMock.setItem('realName', '持久化用户');

      // Create a fresh pinia + store to simulate page reload
      setActivePinia(createPinia());
      const store = useAuthStore();

      expect(store.token).toBe('persisted-token');
      expect(store.role).toBe(UserRole.FINANCE);
      expect(store.realName).toBe('持久化用户');
    });
  });

  // ------------------------------------------------------------------ canMenu
  describe('canMenu()（账号级菜单权限）', () => {
    it('ADMIN 恒全量（含 adminOnly 项，无视 menuKeys 配置）', () => {
      const store = useAuthStore();
      store.setAuth({ access_token: 't', role: UserRole.ADMIN, real_name: 'A', menu_keys: ['orders'] });
      expect(store.canMenu('accounts')).toBe(true);
      expect(store.canMenu('error-logs')).toBe(true);
      expect(store.canMenu('payments')).toBe(true);
    });

    it('menuKeys 为 null 时按角色默认（船务仅 订单/合同/对账/AI工具集/工作台）', () => {
      const store = useAuthStore();
      store.setAuth({ access_token: 't', role: UserRole.SHIPPING, real_name: '船' });
      expect(store.canMenu('orders')).toBe(true);
      expect(store.canMenu('contracts')).toBe(true);
      expect(store.canMenu('reconciliations')).toBe(true);
      expect(store.canMenu('ai-tools')).toBe(true); // 清关三件套本来就是船务的活
      expect(store.canMenu('payments')).toBe(false);
      expect(store.canMenu('samples')).toBe(false);
      expect(store.canMenu('accounts')).toBe(false);
    });

    it('主管恒全量（视同 ADMIN，含 adminOnly 项，无视 menuKeys 配置）', () => {
      const store = useAuthStore();
      store.setAuth({ access_token: 't', role: UserRole.SUPERVISOR, real_name: '主', menu_keys: ['orders'] });
      expect(store.canMenu('accounts')).toBe(true);
      expect(store.canMenu('feedbacks')).toBe(true);
      expect(store.canMenu('error-logs')).toBe(true);
      expect(store.canMenu('dicts')).toBe(true);
    });

    it('财务默认仅财务相关菜单', () => {
      const store = useAuthStore();
      store.setAuth({ access_token: 't', role: UserRole.FINANCE, real_name: '财' });
      expect(store.canMenu('payments')).toBe(true);
      expect(store.canMenu('settlements')).toBe(true);
      expect(store.canMenu('reconciliations')).toBe(true);
      expect(store.canMenu('orders')).toBe(false);
      expect(store.canMenu('quotes')).toBe(false);
    });

    it('配置 menuKeys 后按配置（覆盖角色默认，可增可减）', () => {
      const store = useAuthStore();
      store.setAuth({ access_token: 't', role: UserRole.SHIPPING, real_name: '船', menu_keys: ['orders', 'payments'] });
      expect(store.canMenu('payments')).toBe(true);   // 配置新增
      expect(store.canMenu('contracts')).toBe(false); // 角色默认被覆盖
    });

    it('menuKeys 持久化并在刷新后恢复；clearAuth 一并清除', () => {
      const store = useAuthStore();
      store.setAuth({ access_token: 't', role: UserRole.SHIPPING, real_name: '船', menu_keys: ['orders'] });
      expect(localStorageMock.getItem('menuKeys')).toBe('["orders"]');
      setActivePinia(createPinia());
      const reloaded = useAuthStore();
      expect(reloaded.canMenu('orders')).toBe(true);
      expect(reloaded.canMenu('contracts')).toBe(false);
      reloaded.clearAuth();
      expect(localStorageMock.getItem('menuKeys')).toBeNull();
      expect(reloaded.canMenu('orders')).toBe(false);
    });
  });


  // 2026-08-12 业务拍板：财务默认开通客户管理，其他角色维持"需主管配置"
  describe('财务角色的默认菜单', () => {
    it('财务默认能看到客户管理（开票、核对收汇抬头都要查客户资料）', () => {
      const s = useAuthStore();
      s.setAuth({ access_token: 't', role: UserRole.FINANCE, real_name: '财务' } as any);
      expect(s.canMenu('customers')).toBe(true);
    });

    it('财务原有的几项一个都没丢', () => {
      const s = useAuthStore();
      s.setAuth({ access_token: 't', role: UserRole.FINANCE, real_name: '财务' } as any);
      for (const k of ['dashboard', 'reconciliations', 'payments', 'settlements', 'export-invoices', 'reports']) {
        expect(s.canMenu(k)).toBe(true);
      }
    });

    it('财务仍然看不到样衣/报价这些跟他无关的菜单——这次只放客户管理', () => {
      const s = useAuthStore();
      s.setAuth({ access_token: 't', role: UserRole.FINANCE, real_name: '财务' } as any);
      expect(s.canMenu('samples')).toBe(false);
      expect(s.canMenu('quotes')).toBe(false);
    });

    it('已经被主管单独配过权限的账号，仍以配置为准，不受默认值变化影响', () => {
      const s = useAuthStore();
      // 生产上 qiao 就是这种：菜单是主管一项项配的
      s.setAuth({ access_token: 't', role: UserRole.FINANCE, real_name: 'Jo', menu_keys: ['dashboard', 'payments'] } as any);
      expect(s.canMenu('payments')).toBe(true);
      expect(s.canMenu('customers')).toBe(false);
    });
  });
});

// #152（2026-09-24）：前端按令牌里的 sub 认「本人」，决定删除草稿按钮给不给显示（后端另行把关）
describe('auth store userId（取自令牌 sub）', () => {
  const jwt = (payload: object) => `h.${btoa(JSON.stringify(payload)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')}.s`;
  it('能从令牌里读出 sub；非 JWT 或没有 sub 时为 null', () => {
    setActivePinia(createPinia());
    const auth = useAuthStore();
    auth.setAuth({ access_token: jwt({ sub: 20, username: 'Amanda' }), role: UserRole.BUSINESS, real_name: '王玲' });
    expect(auth.userId).toBe(20);
    auth.setAuth({ access_token: 'tok', role: UserRole.BUSINESS, real_name: 'x' });
    expect(auth.userId).toBeNull();
    auth.setAuth({ access_token: jwt({ username: 'x' }), role: UserRole.BUSINESS, real_name: 'x' });
    expect(auth.userId).toBeNull();
    auth.clearAuth();
    expect(auth.userId).toBeNull();
  });
});
