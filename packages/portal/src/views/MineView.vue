<template>
  <div class="mine-page">
    <!-- 账号卡 -->
    <div class="mine-card">
      <div class="mine-avatar">{{ (auth.account || 'S').charAt(0).toUpperCase() }}</div>
      <div class="mine-info">
        <div class="mine-account">{{ auth.account || '供应商账号' }}</div>
        <div class="mine-role">{{ factoryName || 'DATEX 合作供应商' }}</div>
      </div>
    </div>

    <van-cell-group inset class="mine-menu">
      <van-cell
        title="本厂电子章"
        icon="certificate"
        is-link
        :value="profileLoaded ? (sealUrl ? '已上传' : '未上传') : '加载中'"
        :value-class="!profileLoaded ? '' : sealUrl ? 'seal-ok' : 'seal-miss'"
        @click="sealShow = true"
      />
      <van-cell title="问题反馈与回复" icon="chat-o" is-link @click="openFeedback" />
      <van-cell title="修改密码" icon="lock" is-link @click="pwdShow = true" />
    </van-cell-group>

    <div class="logout-wrap">
      <van-button block round plain type="danger" @click="doLogout">退出登录</van-button>
    </div>

    <!-- #236 本厂电子章管理：上传一次，后续合同点「确认盖章」自动贴入合同 PDF 落款 -->
    <van-dialog
      v-model:show="sealShow"
      title="本厂电子章"
      confirm-button-text="关闭"
      :show-cancel-button="false"
    >
      <div class="seal-dialog-body">
        <div class="seal-tip">
          上传本厂公章/合同专用章图片（推荐透明底 PNG；白底红章图系统会自动去白底），保存后所有合同点「确认盖章」都会自动贴入合同 PDF 落款。
        </div>
        <div v-if="sealUrl" class="seal-preview-box">
          <img :src="sealUrl" alt="本厂电子章" class="seal-preview-img" />
          <div class="seal-preview-status">当前生效电子章</div>
        </div>
        <div v-else class="seal-empty">暂未上传电子章</div>
        <div class="seal-actions">
          <van-uploader :after-read="onSealRead" accept="image/*" :max-count="1" :disabled="sealSaving">
            <van-button type="primary" size="small" :loading="sealSaving">
              {{ sealUrl ? '更换电子章' : '上传电子章' }}
            </van-button>
          </van-uploader>
          <van-button v-if="sealUrl" size="small" plain type="danger" :disabled="sealSaving" @click="clearSeal">
            删除电子章
          </van-button>
        </div>
      </div>
    </van-dialog>

    <!-- 修改密码：走通用 /auth/change-password(后端按 token 分流到供应商账号) -->
    <van-dialog
      v-model:show="pwdShow"
      title="修改密码"
      show-cancel-button
      confirm-button-text="确定修改"
      :confirm-button-disabled="pwdSubmitting"
      :before-close="handlePwdClose"
      @closed="pwd = { old_password: '', new_password: '', confirm: '' }"
    >
      <div class="pwd-form">
        <van-field
          v-model="pwd.old_password" label="原密码" type="password"
          placeholder="请输入原密码" autocomplete="current-password"
        />
        <van-field
          v-model="pwd.new_password" label="新密码" type="password"
          placeholder="≥8 位，含字母和数字" autocomplete="new-password"
        />
        <van-field
          v-model="pwd.confirm" label="确认新密码" type="password"
          placeholder="再次输入新密码" autocomplete="new-password"
        />
        <div class="pwd-hint">密码至少 8 位，且须同时包含字母和数字；修改后需重新登录。</div>
      </div>
    </van-dialog>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { showConfirmDialog, showSuccessToast, showToast } from 'vant';
import { usePortalAuthStore } from '../stores/auth';
import { http } from '../api/index';
import { portalProfileApi } from '../api/contract';
import { uploadApi } from '../api/upload';
import { PORTAL_FEEDBACK_OPEN_EVENT } from '../utils/format';

const auth = usePortalAuthStore();
const router = useRouter();
const pwdShow = ref(false);
const pwdSubmitting = ref(false);
const pwd = ref({ old_password: '', new_password: '', confirm: '' });
const STRONG = /^(?=.*[A-Za-z])(?=.*\d).{8,64}$/;

const factoryName = ref('');
const sealUrl = ref<string | null>(null);
const profileLoaded = ref(false);
const sealShow = ref(false);
const sealSaving = ref(false);

function openFeedback() {
  window.dispatchEvent(new Event(PORTAL_FEEDBACK_OPEN_EVENT));
}

async function loadProfile() {
  try {
    const res = await portalProfileApi.get();
    const p = (res as any).data ?? res;
    factoryName.value = p?.factory_name ?? '';
    sealUrl.value = p?.seal_url ?? null;
  } catch { /* 不阻断我的页面 */ }
  finally { profileLoaded.value = true; }
}

async function onSealRead(item: any) {
  const f = Array.isArray(item) ? item[0] : item;
  if (!f?.file) return;
  sealSaving.value = true;
  try {
    const up = await uploadApi.uploadSeal(f.file);
    const url = ((up as any).data ?? up).url;
    const saved = await portalProfileApi.updateSeal(url);
    sealUrl.value = ((saved as any).data ?? saved).seal_url ?? url;
    showSuccessToast('本厂电子章已保存');
  } catch {
    showToast('电子章上传失败，请重试');
  } finally {
    sealSaving.value = false;
  }
}

async function clearSeal() {
  try {
    await showConfirmDialog({ title: '删除电子章', message: '删除后新打印的合同 PDF 将不再自动贴章，确认删除？' });
  } catch { return; }
  sealSaving.value = true;
  try {
    await portalProfileApi.updateSeal(null);
    sealUrl.value = null;
    showSuccessToast('已删除电子章');
  } finally {
    sealSaving.value = false;
  }
}

async function handlePwdClose(action: string) {
  if (pwdSubmitting.value) return false;
  if (action === 'cancel') return true;
  if (!pwd.value.old_password) { showToast('请输入原密码'); return false; }
  if (!STRONG.test(pwd.value.new_password)) { showToast('新密码须 ≥8 位且含字母和数字'); return false; }
  if (pwd.value.new_password !== pwd.value.confirm) { showToast('两次输入的新密码不一致'); return false; }
  pwdSubmitting.value = true;
  try {
    await http.patch('/auth/change-password', {
      old_password: pwd.value.old_password,
      new_password: pwd.value.new_password,
    });
    showSuccessToast('密码已修改，请重新登录');
    setTimeout(() => { auth.clearAuth(); router.replace('/portal/login'); }, 800);
    return true;
  } catch {
    return false;
  } finally {
    pwdSubmitting.value = false;
  }
}

async function doLogout() {
  try {
    await showConfirmDialog({ title: '退出登录', message: '确认退出当前账号？' });
  } catch { return; }
  auth.clearAuth();
  router.replace('/portal/login');
}

onMounted(loadProfile);
</script>

<style scoped>
.mine-page {
  min-height: calc(100dvh - 46px);
  background: var(--dx-canvas, #FBF8F2);
  padding-bottom: calc(70px + env(safe-area-inset-bottom, 0px));
}
.mine-card {
  display: flex;
  align-items: center;
  gap: 14px;
  margin: 12px;
  padding: 20px 18px;
  border-radius: 14px;
  color: #fff;
  background:
    repeating-linear-gradient(45deg, rgba(255, 255, 255, 0.03) 0 2px, transparent 2px 6px),
    linear-gradient(135deg, #2E8B78, #23343A);
  box-shadow: 0 4px 14px rgba(35, 52, 58, 0.18);
}
.mine-avatar {
  width: 52px; height: 52px; border-radius: 50%;
  background: rgba(255, 255, 255, 0.92); color: #2E8B78;
  display: flex; align-items: center; justify-content: center;
  font-size: 22px; font-weight: 700; flex: none;
}
.mine-account { font-size: 18px; font-weight: 600; letter-spacing: 0.5px; }
.mine-role { margin-top: 4px; font-size: 12px; color: rgba(255, 255, 255, 0.78); letter-spacing: 0.5px; }
.mine-menu { margin-top: 4px; }
:deep(.seal-ok) { color: #2E8B78; font-weight: 600; }
:deep(.seal-miss) { color: #D97706; }
.seal-dialog-body { padding: 14px 18px 18px; text-align: center; }
.seal-tip { font-size: 12px; color: #646566; line-height: 1.6; text-align: left; margin-bottom: 14px; }
.seal-preview-box {
  display: inline-flex; flex-direction: column; align-items: center; gap: 6px;
  padding: 12px 20px; border: 1px dashed #cbd5e1; border-radius: 8px; background: #fff;
}
.seal-preview-img { width: 108px; height: 108px; object-fit: contain; mix-blend-mode: multiply; }
.seal-preview-status { font-size: 11px; color: #2E8B78; font-weight: 600; }
.seal-empty { padding: 20px 12px; border: 1px dashed #dcdee0; border-radius: 8px; color: #969799; font-size: 13px; }
.seal-actions { margin-top: 14px; display: flex; justify-content: center; align-items: center; gap: 10px; }
.logout-wrap { margin: 24px 16px; }
.pwd-form { padding: 12px 0 4px; }
.pwd-hint { padding: 8px 16px 10px; font-size: 12px; color: #969799; line-height: 1.6; }
</style>
