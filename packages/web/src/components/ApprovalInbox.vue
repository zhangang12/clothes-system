<template>
  <el-popover :visible="open" trigger="click" role="dialog" placement="bottom-end"
    width="min(354px, 94vw)" @update:visible="toggle">
    <template #reference>
      <button type="button" class="inbox-trigger" :aria-expanded="open" aria-live="polite">
        待我{{ action }} <span class="count" :class="{ pending: items?.length }">{{ items === null ? '—' : items.length }}</span>
      </button>
    </template>
    <div class="inbox-heading">
      <strong>{{ isReview ? '待业务复核' : '待主管审批' }}的对账单</strong>
      <button type="button" class="close-inbox" aria-label="关闭对账提醒" @click="open = false">×</button>
    </div>
    <p v-if="failed" role="status">更新失败，请稍后重试。<button type="button" class="retry" @click="refresh">重试</button></p>
    <p v-else-if="items === null" role="status">正在查询…</p>
    <p v-else-if="!items.length">当前没有待您{{ action }}的对账单。</p>
    <ul v-if="items?.length" class="inbox-list">
      <li v-for="item in items" :key="item.id">
        <router-link :to="{ name: 'ReconciliationView', params: { id: item.id } }" @click="selectItem(item)">
          <span>{{ item.reconcile_no }}<small v-if="item.style_no">款号 {{ item.style_no }}</small></span>
          <span class="inbox-action">去{{ action }} ›</span>
        </router-link>
      </li>
    </ul>
  </el-popover>
</template>

<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref } from 'vue';
import { useRouter } from 'vue-router';
import { companyStorageSuffix } from '@/utils/companyScope';
import { INBOX_SHOWN } from '@/stores/auth';
import { APPROVAL_CHANGED, OPEN_APPROVAL_DETAIL, reconciliationApi, type ApprovalItem } from '../api/reconciliation';

// 布局按账号、公司和角色重建提醒组件。
const props = defineProps<{ userId: number; mode?: 'review' | 'approval' }>();
const isReview = props.mode === 'review';
const action = isReview ? '复核' : '审批';
const items = ref<ApprovalItem[] | null>(null);
const open = ref(false);
const router = useRouter();
const failed = ref(false);
let active = false;
let loading = false;
let requested = false;
let timer: number;
let lastSoftRefreshAt = 0;
let previous: Set<string> | null = null;
const storageKey = `i9:${isReview ? 'review' : 'approval'}-inbox:${props.userId}${companyStorageSuffix()}`;

function toggle(visible: boolean) {
  open.value = visible;
  if (visible) void refresh();
}

function selectItem(item: ApprovalItem) {
  open.value = false;
  const route = router.currentRoute.value;
  if (route.name === 'ReconciliationView' && String(route.params.id) === String(item.id)) {
    window.dispatchEvent(new CustomEvent(OPEN_APPROVAL_DETAIL, { detail: item.id }));
  }
}

async function refresh() {
  if (!active || document.hidden) return;
  if (loading) { requested = true; return; }
  loading = true;
  try {
    const { data } = await (isReview ? reconciliationApi.reviewInbox() : reconciliationApi.approvalInbox());
    if (!active || document.hidden) return;
    // 退回再复核仍是同一个单号，按本次状态时间区分。
    const keys = data.map(item => `${item.id}/${(isReview ? item.updated_at : item.reviewed_at) ?? ''}`);
    let firstVisit = items.value === null;
    if (firstVisit) {
      try {
        firstVisit = sessionStorage.getItem(INBOX_SHOWN) !== storageKey;
        sessionStorage.setItem(INBOX_SHOWN, storageKey);
      } catch { /* 存储不可用时，仅在当前页面去重 */ }
    }
    // 同一账号的页签共享已提示批次，只缓存单据 ID 和状态时间。
    try {
      const stored = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
      if (Array.isArray(stored)) previous = new Set(stored);
    } catch { /* 保留内存记录 */ }
    const added = keys.some(key => !previous?.has(key));
    previous = new Set(keys);
    try { localStorage.setItem(storageKey, JSON.stringify(keys)); } catch { /* 保留内存记录 */ }
    if (data.length && (firstVisit || added)) open.value = true;
    else if (!data.length && items.value?.length) open.value = false;
    items.value = data;
    failed.value = false;
  } catch {
    if (active) failed.value = true;
  } finally {
    loading = false;
    if (requested) { requested = false; void refresh(); }
  }
}

function softRefresh() {
  const now = Date.now();
  if (now - lastSoftRefreshAt < 500) return;
  lastSoftRefreshAt = now;
  void refresh();
}

onMounted(() => {
  active = true;
  void refresh();
  timer = window.setInterval(refresh, 30000);
  window.addEventListener('focus', softRefresh);
  window.addEventListener(APPROVAL_CHANGED, refresh);
  document.addEventListener('visibilitychange', softRefresh);
});
onBeforeUnmount(() => {
  active = false;
  window.clearInterval(timer);
  window.removeEventListener('focus', softRefresh);
  window.removeEventListener(APPROVAL_CHANGED, refresh);
  document.removeEventListener('visibilitychange', softRefresh);
});
</script>

<style scoped>
.inbox-trigger, .retry, .close-inbox { cursor: pointer; color: var(--indigo); background: none; border: none; font: inherit; }
.inbox-trigger {
  display: inline-flex; align-items: center; gap: 6px; padding: 0 8px;
  white-space: nowrap; min-height: 32px; border-radius: var(--r-md); font-size: 13px;
  transition: background-color 0.15s var(--ease-out);
}
.inbox-trigger:hover { background: var(--gray-0); }
.retry { margin-left: 8px; font-weight: 500; text-decoration: underline; }
.count { padding: 1px 7px; background: var(--gray-0); border-radius: 12px; font-variant-numeric: tabular-nums; font-size: 12px; }
.count.pending { background: var(--vermilion); color: white; font-weight: 600; }
.inbox-heading { display: flex; align-items: center; justify-content: space-between; color: var(--indigo); padding-bottom: 6px; border-bottom: 1px solid var(--gray-0); }
.close-inbox { font-size: 20px; line-height: 24px; width: 28px; height: 28px; border-radius: 5px; }
.inbox-list { list-style: none; margin: 4px 0 0; padding: 0; max-height: min(360px, 60dvh); overflow: auto; }
.inbox-list a { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 9px 6px; border-radius: var(--r); color: var(--indigo); text-decoration: none; overflow-wrap: anywhere; transition: background-color 0.12s var(--ease-out); }
.inbox-list small { display: block; color: var(--gray-5); margin-top: 2px; font-size: 12px; }
.inbox-action { flex: none; font-size: 13px; color: var(--rust-d); font-weight: 500; }
.inbox-list a:hover, .close-inbox:hover { background: var(--gray-0); }
.inbox-list li + li { border-top: 1px solid var(--gray-1); }
@media (max-width: 860px) { .inbox-trigger { padding: 0 4px; } }
</style>
