<template>
  <div class="portal-login">
    <!-- 品牌区：墨绿→炭黑渐变 + 织物斜纹，与 DATEX 官方视觉一致 -->
    <div class="portal-brand">
      <img src="/datex-mark.png" alt="DATEX" class="portal-mark" />
      <div class="portal-name">DATEX</div>
      <div class="portal-desc">供应商协同门户</div>
    </div>

    <div class="login-card">
      <div class="card-title">账号登录</div>
      <van-form @submit="handleLogin">
        <van-cell-group inset class="login-fields">
          <van-field
            v-model="form.username" name="username" label="账号" placeholder="门户账号，如 s001"
            autocomplete="username" autocapitalize="none" autocorrect="off" :spellcheck="false" clearable required
          />
          <van-field
            v-model="form.password" name="password" label="密码" :type="showPassword ? 'text' : 'password'"
            placeholder="请输入密码" autocomplete="current-password" autocapitalize="none" autocorrect="off" :spellcheck="false" required
          >
            <template #button>
              <button class="show-password" type="button" :aria-pressed="showPassword" @click="showPassword = !showPassword">
                {{ showPassword ? '隐藏' : '显示' }}
              </button>
            </template>
          </van-field>
        </van-cell-group>
        <div v-if="problem" role="alert" class="login-problem">{{ problem }}</div>
        <div class="login-btn-wrap">
          <van-button type="primary" native-type="submit" block round :loading="loading">登 录</van-button>
        </div>
      </van-form>
      <div class="login-hint">门户账号通常为工厂编号。首次登录或忘记密码，请联系业务员核对账号。</div>
    </div>

    <div class="login-footer">DATEX 服装智造 · 从一片布，到一张单，全程可控</div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { showNotify } from 'vant';
import { usePortalAuthStore } from '../stores/auth';
import { http } from '../api/index';
const router = useRouter();
const problem = ref(useRoute().query.expired === '1' ? '登录已失效，请重新登录。' : '');
const auth = usePortalAuthStore();
const loading = ref(false);
const showPassword = ref(false);
const form = ref({ username: '', password: '' });
async function handleLogin() {
  if (loading.value) return;
  const username = form.value.username.replace(/^[\s\u200B]+|[\s\u200B]+$/g, '');
  if (!username || !form.value.password) { problem.value = '请填写门户账号和密码。'; return; }
  if (form.value.password.length < 6) { problem.value = '密码至少 6 位，请核对后再登录。'; return; }
  problem.value = '';
  showPassword.value = false;
  loading.value = true;
  try {
    const res: any = await http.post('/auth/portal/login', { username, password: form.value.password });
    if (!res?.data?.access_token) {
      problem.value = '登录服务未返回有效信息，请重新打开门户后再试。';
      return;
    }
    auth.setAuth(res.data, username);
    if (auth.temporary) {
      showNotify({ type: 'warning', duration: 5500, message: '当前浏览器无法保存登录，刷新后需重新登录。可在手机浏览器中打开门户。' });
    }
    try {
      await router.replace('/portal/contracts');
    } catch {
      problem.value = '登录成功，合同页面加载失败。请检查网络或在手机浏览器中打开门户。';
    }
  } catch (e: any) {
    const status = e?.response?.status;
    const headers = e?.response?.headers;
    const wait = Number(headers?.['retry-after-global'] || headers?.['retry-after']);
    problem.value = status === 401 ? '请核对门户账号和密码，注意大小写与空格。仍无法登录时，请联系业务员确认账号已启用。'
      : status === 429 ? `登录服务繁忙，请${wait > 0 && Number.isFinite(wait) ? ` ${Math.ceil(wait)} 秒后` : '稍后'}重试。`
      : status === 400 ? '请核对门户账号和密码格式，密码至少 6 位。'
      : status ? '登录服务暂时不可用，请稍后重试。' : '未能连接服务器，请检查网络或在手机浏览器中打开门户。';
  } finally {
    loading.value = false;
  }
}
</script>

<style scoped>
.portal-login {
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  background:
    repeating-linear-gradient(45deg, rgba(255, 255, 255, 0.025) 0 2px, transparent 2px 6px),
    linear-gradient(160deg, #2E8B78 0%, #23343A 62%, #1A272C 100%);
  padding-top: env(safe-area-inset-top, 0px);
  padding-bottom: env(safe-area-inset-bottom, 0px);
}
.portal-brand { text-align: center; padding: 56px 0 28px; color: #fff; }
.portal-mark {
  width: 74px; height: 74px; border-radius: 18px; background: #fff; padding: 6px;
  box-sizing: border-box; object-fit: contain;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.22);
}
.portal-name { font-size: 30px; font-weight: 800; font-style: italic; letter-spacing: 4px; margin-top: 12px; }
.portal-desc { font-size: 13px; letter-spacing: 4px; margin-top: 4px; color: rgba(255, 255, 255, 0.85); }

.login-card {
  margin: 0 20px;
  background: #fff;
  border-radius: 16px;
  padding: 20px 4px 16px;
  box-shadow: 0 12px 36px rgba(0, 0, 0, 0.18);
}
.card-title { font-size: 16px; font-weight: 600; color: var(--dx-ink, #23343A); padding: 0 20px 12px; }
.login-fields { margin: 0 12px; border: 1px solid #EDEAE2; border-radius: 10px; }
.login-btn-wrap { margin: 18px 16px 4px; }
.login-hint { text-align: center; font-size: 12.5px; color: #5F636C; padding: 10px 16px 6px; line-height: 1.5; }

.login-footer {
  margin-top: auto;
  text-align: center;
  font-size: 12px;
  letter-spacing: 1px;
  color: rgba(255, 255, 255, 0.72);
  padding: 24px 0 20px;
}
.login-problem { margin: 10px 14px; color: #a53721; font-size: 14px; line-height: 1.5; }
.show-password {
  border: 0; background: none; color: #18695a; min-width: 44px; min-height: 36px;
  padding: 0 6px; display: inline-flex; align-items: center; justify-content: center;
}
</style>
