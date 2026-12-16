import { defineStore } from 'pinia';
import { ref } from 'vue';

function readStored(key: string) {
  try { return localStorage.getItem(key); }
  catch { return null; } // 部分内置浏览器在读取时直接抛出 SecurityError
}

function clearStored() {
  try {
    localStorage.removeItem('portal_token');
    localStorage.removeItem('portal_factory_id');
    localStorage.removeItem('portal_account');
  } catch { /* 存储不可用时仍可退出当前页面的登录 */ }
}

export const usePortalAuthStore = defineStore('portalAuth', () => {
  const token = ref(readStored('portal_token'));
  const factoryId = ref<number | null>(token.value ? Number(readStored('portal_factory_id')) || null : null);
  const account = ref(token.value ? readStored('portal_account') : null);
  const temporary = ref(false);

  // 其他标签页切换账号后，旧页面不能拿新工厂的身份提交数据。
  // 存储受限时，路由和请求共用本页已验证的会话。
  function currentToken() {
    if (temporary.value) return token.value;
    return readStored('portal_token') === token.value ? token.value : null;
  }

  function setAuth(data: { access_token: string; factory_id: number }, loginAccount?: string) {
    token.value = data.access_token;
    factoryId.value = data.factory_id;
    account.value = loginAccount ?? null;
    temporary.value = true;
    try {
      localStorage.setItem('portal_factory_id', String(data.factory_id));
      localStorage.setItem('portal_account', loginAccount ?? '');
      localStorage.setItem('portal_token', data.access_token);
      temporary.value = readStored('portal_token') !== data.access_token;
    } catch { /* 写入超限时保留本页会话 */ }
    if (temporary.value) clearStored();
  }

  function clearAuth() {
    if (!temporary.value && currentToken()) clearStored();
    token.value = null;
    factoryId.value = null;
    account.value = null;
    temporary.value = false;
  }

  return { token, factoryId, account, temporary, currentToken, setAuth, clearAuth };
});
