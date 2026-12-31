<template>
  <!-- 顶栏反馈入口（不遮挡表格分页与操作按钮） -->
  <el-tooltip content="问题反馈与回复" placement="bottom" :show-after="400">
    <el-badge :value="unread" :hidden="!unread" :max="99" class="fb-badge">
      <button type="button" class="fb-trigger" aria-label="问题反馈与回复" @click="openPanel">
        <el-icon :size="17"><ChatDotRound /></el-icon>
        <span class="fb-trigger-txt">反馈</span>
      </button>
    </el-badge>
  </el-tooltip>

  <!-- 我的反馈 + 管理员回复 面板 -->
  <el-drawer v-model="panelOpen" title="我的反馈与回复" size="min(440px, 94vw)" append-to-body>
    <div v-if="loadingList" class="fb-loading" v-loading="true" />
    <div v-else-if="!mineList.length" class="fb-empty">暂无反馈记录</div>
    <div v-for="fb in mineList" v-else :key="fb.id" class="fb-card" :class="{ unread: fb.reply && !fb.reply_read }">
      <div class="fb-card-head">
        <span class="fb-time mono">{{ fmtDateTime(fb.created_at) }}</span>
        <el-tag size="small" :type="fb.status === 'HANDLED' ? 'success' : 'warning'">
          {{ fb.status === 'HANDLED' ? '已处理' : '待处理' }}
        </el-tag>
      </div>
      <div class="fb-content">{{ fb.content }}</div>
      <div v-if="fb.reply" class="fb-reply">
        <div class="fb-reply-label">
          <el-icon><ChatLineRound /></el-icon> 管理员回复
          <span v-if="!fb.reply_read" class="fb-dot">未读</span>
        </div>
        <div class="fb-reply-txt">{{ fb.reply }}</div>
        <div class="fb-reply-time mono">{{ fmtDateTime(fb.reply_at) }}</div>
      </div>
    </div>
    <template #footer>
      <el-button type="primary" @click="startNew">提交新反馈</el-button>
    </template>
  </el-drawer>

  <el-dialog v-model="open" title="问题反馈" width="480px" append-to-body destroy-on-close @closed="reset">
    <el-form label-position="top">
      <el-form-item label="问题描述" required>
        <el-input
          v-model="content"
          type="textarea"
          :rows="4"
          maxlength="2000"
          show-word-limit
          placeholder="请描述遇到的问题、期望效果或改进建议"
        />
      </el-form-item>
      <el-form-item label="截图或图片（可选，最多 6 张）">
        <FileUpload v-model="images" multiple :limit="6" accept="image/*" global-paste />
      </el-form-item>
      <p class="fb-ctx">提交页面：<span class="mono">{{ pageUrl }}</span></p>
    </el-form>
    <template #footer>
      <el-button @click="open = false">取消</el-button>
      <el-button type="primary" :loading="saving" :disabled="!content.trim()" @click="submit">提交</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref, computed, defineAsyncComponent, onMounted, onBeforeUnmount } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage } from 'element-plus';
import { ChatDotRound, ChatLineRound } from '@element-plus/icons-vue';
import { feedbackApi } from '../api/feedback';
import { fmtDateTime } from '../utils/format';

// 仅在打开提交弹窗时按需加载上传组件，减轻首屏布局包体积
const FileUpload = defineAsyncComponent(() => import('./FileUpload.vue'));

const route = useRoute();
const open = ref(false);
const content = ref('');
const images = ref(''); // FileUpload：逗号分隔 URL
const saving = ref(false);
const loadingList = ref(false);
const pageUrl = computed(() => route.fullPath);

// 未读回复红点 + 我的反馈面板
const unread = ref(0);
const panelOpen = ref(false);
const mineList = ref<any[]>([]);
let timer: any = null;

async function refreshUnread() {
  if (document.hidden) return;
  try { const r: any = await feedbackApi.unread(); unread.value = (r.data ?? r)?.count ?? 0; }
  catch { /* 未登录/无权限静默 */ }
}

function onVisible() { if (!document.hidden) refreshUnread(); }

async function openPanel() {
  panelOpen.value = true;
  loadingList.value = true;
  try {
    const r: any = await feedbackApi.mine({ page: 1, size: 50 });
    mineList.value = r.data ?? [];
    const unreadIds = mineList.value.filter((f) => f.reply && !f.reply_read).map((f) => f.id);
    if (unreadIds.length) {
      const results = await Promise.allSettled(unreadIds.map((id) => feedbackApi.markRead(id)));
      let remaining = unread.value;
      results.forEach((res, idx) => {
        if (res.status === 'fulfilled') {
          const item = mineList.value.find((f) => f.id === unreadIds[idx]);
          if (item) item.reply_read = 1;
          remaining = Math.max(0, remaining - 1);
        }
      });
      unread.value = remaining;
    }
  } catch { /* 拦截器已提示 */ }
  finally { loadingList.value = false; }
}

function startNew() { panelOpen.value = false; open.value = true; }

onMounted(() => {
  refreshUnread();
  timer = setInterval(refreshUnread, 60000);
  document.addEventListener('visibilitychange', onVisible);
});
onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
  document.removeEventListener('visibilitychange', onVisible); // 不摘会随组件反复挂载越积越多
});

function reset() {
  content.value = '';
  images.value = '';
}

async function submit() {
  if (!content.value.trim()) return;
  saving.value = true;
  try {
    await feedbackApi.create({
      content: content.value.trim(),
      images: images.value ? images.value.split(',').filter(Boolean) : undefined,
      page_url: route.fullPath,
    });
    ElMessage.success('反馈已提交');
    open.value = false;
    refreshUnread();
  } catch {
    /* 全局拦截器已提示 */
  } finally {
    saving.value = false;
  }
}
</script>

<style scoped>
.fb-badge { display: inline-flex; flex: none; }
.fb-trigger {
  display: inline-flex; align-items: center; gap: 5px;
  height: 32px; padding: 0 8px; border: 0; border-radius: var(--r-md);
  background: transparent; color: var(--gray-7); font: inherit; font-size: 13px;
  cursor: pointer; white-space: nowrap;
  transition: background-color 0.15s var(--ease-out), color 0.15s var(--ease-out);
}
.fb-trigger:hover { background: var(--gray-0); color: var(--indigo); }
.fb-ctx { margin: 4px 0 0; font-size: 13px; color: var(--gray-5); }
.mono { font-family: var(--font-mono); }
.fb-loading { min-height: 160px; }
.fb-empty { text-align: center; color: var(--gray-5); padding: 48px 0; }
.fb-card { border: 1px solid var(--gray-2); border-radius: var(--r-md); padding: 12px 14px; margin-bottom: 12px; background: #fff; }
.fb-card.unread { border-color: var(--rust); box-shadow: 0 0 0 2px rgba(209, 122, 64, 0.12); }
.fb-card-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; }
.fb-time { font-size: 12.5px; color: var(--gray-5); }
.fb-content { font-size: 14px; color: var(--gray-9); white-space: pre-wrap; line-height: 1.55; }
.fb-reply { margin-top: 10px; padding: 8px 10px; background: #E6F3EE; border-radius: var(--r); }
.fb-reply-label { display: flex; align-items: center; gap: 4px; font-size: 12.5px; font-weight: 600; color: #1F6B5B; margin-bottom: 4px; }
.fb-dot { margin-left: 6px; font-size: 11.5px; color: #fff; background: var(--rust-d); border-radius: 8px; padding: 0 6px; font-weight: 500; }
.fb-reply-txt { font-size: 13.5px; color: var(--gray-9); white-space: pre-wrap; line-height: 1.55; }
.fb-reply-time { font-size: 12px; color: var(--gray-5); margin-top: 4px; }
@media (max-width: 1120px) { .fb-trigger-txt { display: none; } }
@media print { .fb-badge { display: none; } }
</style>
