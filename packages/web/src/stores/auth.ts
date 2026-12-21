import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import { UserRole, resolveMenuKeys, isAdminRole } from '@i9/types';
import { resetCompany } from '@/utils/companyScope';
import { clearListState } from '@/utils/listState';
import { clearAllDrafts } from '@/utils/formDraft';

export const INBOX_SHOWN = 'i9:reconciliation-inbox:shown';

export const useAuthStore = defineStore('auth', () => {
  const token = ref<string | null>(localStorage.getItem('token'));
  const role = ref<UserRole | null>(localStorage.getItem('role') as UserRole | null);
  const realName = ref<string | null>(localStorage.getItem('realName'));
  // 账号级菜单权限（登录响应带入；null=按角色默认）。JSON 串存 localStorage。
  const menuKeys = ref<string[] | null>(parseMenuKeys(localStorage.getItem('menuKeys')));

  function parseMenuKeys(raw: string | null): string[] | null {
    if (!raw) return null;
    try { const v = JSON.parse(raw); return Array.isArray(v) ? v : null; } catch { return null; }
  }

  function setAuth(data: { access_token: string; role: UserRole; real_name: string; menu_keys?: string[] | null }) {
    resetCompany();
    // 每次重新登录都展示未处理的对账单，刷新页面则保留关闭状态。
    try { sessionStorage.removeItem(INBOX_SHOWN); } catch { /* 存储不可用不影响登录 */ }
    token.value = data.access_token;
    role.value = data.role;
    realName.value = data.real_name;
    menuKeys.value = data.menu_keys ?? null;
    localStorage.setItem('token', data.access_token);
    localStorage.setItem('role', data.role);
    localStorage.setItem('realName', data.real_name);
    if (menuKeys.value) localStorage.setItem('menuKeys', JSON.stringify(menuKeys.value));
    else localStorage.removeItem('menuKeys');
  }

  function clearAuth() {
    resetCompany();
    token.value = null;
    role.value = null;
    realName.value = null;
    menuKeys.value = null;
    localStorage.removeItem('token');
    localStorage.removeItem('role');
    localStorage.removeItem('realName');
    localStorage.removeItem('menuKeys');
    // 登出连带清掉列表筛选记忆与本地草稿：同一浏览器换账号，不能还原上一个人的筛选条件、
    // 也不能弹出上一个人的「未保存草稿」（B144）
    clearListState();
    clearAllDrafts();
  }

  // SUPERVISOR 权限视同 ADMIN（2026-07-22 用户拍板）：hasRole(ADMIN) 对主管同样为真
  function hasRole(...roles: UserRole[]) {
    if (role.value === null) return false;
    return roles.includes(role.value) || (roles.includes(UserRole.ADMIN) && isAdminRole(role.value));
  }

  /** 侧栏/路由统一口径：管理级角色（ADMIN/SUPERVISOR）恒全量；未配置按角色默认；配置后按配置 */
  function canMenu(key: string) {
    if (!role.value) return false;
    return resolveMenuKeys(role.value, menuKeys.value).includes(key);
  }

  // 当前登录账号 id：取自令牌 payload 的 sub（后端 JwtStrategy 也按它认人）。
  // 只用于前端决定「本人才能做」的按钮显示与否（如删自己的草稿，#152），真正的把关仍在后端
  const userId = computed<number | null>(() => {
    const t = token.value;
    if (!t) return null;
    try {
      const b64 = t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      const sub = Number(JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))).sub);
      return Number.isFinite(sub) && sub > 0 ? sub : null;
    } catch { return null; }
  });

  return { token, role, realName, menuKeys, userId, setAuth, clearAuth, hasRole, canMenu };
});
