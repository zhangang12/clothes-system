<template>
  <el-popover v-model:visible="open" trigger="click" placement="bottom-end" :width="310" @show="refresh">
    <template #reference>
      <button type="button" class="inbox-trigger" :aria-expanded="open">
        待我审批 <span class="count">{{ items === null ? '—' : items.length }}</span>
      </button>
    </template>
    <strong>待主管审批的对账单</strong>
    <p v-if="failed" role="status">更新失败，请稍后重试。<button type="button" class="retry" @click="refresh">重试</button></p>
    <p v-else-if="items === null" role="status">正在查询…</p>
    <p v-else-if="!items.length">当前没有待您审批的对账单。</p>
    <ul v-if="items?.length" class="inbox-list">
      <li v-for="item in items" :key="item.id">
        <router-link :to="{ name: 'ReconciliationView', params: { id: item.id } }" @click="selectItem(item)">
          <span>{{ item.reconcile_no }}</span><small v-if="item.style_no">{{ item.style_no }}</small>
        </router-link>
      </li>
    </ul>
  </el-popover>
</template>

<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref } from 'vue';
import { useRouter } from 'vue-router';
import { companyStorageSuffix } from '@/utils/companyScope';
import { ElMessage } from 'element-plus';
import { APPROVAL_CHANGED, OPEN_APPROVAL_DETAIL, reconciliationApi, type ApprovalItem } from '../api/reconciliation';

const props = defineProps<{ userId: number }>();
const items = ref<ApprovalItem[] | null>(null);
const open = ref(false);
const router = useRouter();
const failed = ref(false);
let active = false;
let loading = false;
let requested = false;
let timer: number;
let previous: Set<string> | null = null;
const storageKey = () => `i9:approval-inbox:${props.userId}${companyStorageSuffix()}`;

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
    const { data } = await reconciliationApi.approvalInbox();
    if (!active) return;
    const key = (item: ApprovalItem) => `${item.id}/${item.reviewed_at ?? ''}`;
    // 同一账号的浏览器页签共享已提示的审批批次，存储不可用时继续在当前页面去重。
    try {
      const stored = JSON.parse(localStorage.getItem(storageKey()) ?? 'null');
      if (Array.isArray(stored)) previous = new Set(stored);
    } catch { /* 存储不可用 */ }
    const added = previous ? data.filter(item => !previous!.has(key(item))) : [];
    previous = new Set(data.map(key));
    try { localStorage.setItem(storageKey(), JSON.stringify([...previous])); } catch { /* 保留内存记录 */ }
    items.value = data;
    failed.value = false;
    if (added.length) {
      ElMessage.info(added.length === 1 ? `对账单 ${added[0].reconcile_no} 待您审批` : `新增 ${added.length} 张对账单待您审批`);
    }
  } catch {
    if (active) failed.value = true;
  } finally {
    loading = false;
    if (requested) { requested = false; void refresh(); }
  }
}

onMounted(() => {
  active = true;
  void refresh();
  timer = window.setInterval(refresh, 30000);
  window.addEventListener('focus', refresh);
  window.addEventListener(APPROVAL_CHANGED, refresh);
  document.addEventListener('visibilitychange', refresh);
});
onBeforeUnmount(() => {
  active = false;
  window.clearInterval(timer);
  window.removeEventListener('focus', refresh);
  window.removeEventListener(APPROVAL_CHANGED, refresh);
  document.removeEventListener('visibilitychange', refresh);
});
</script>

<style scoped>
.inbox-trigger, .retry { cursor: pointer; color: var(--indigo); background: none; border: none; font: inherit; }
.inbox-trigger { display: inline-flex; align-items: center; gap: 6px; margin: 0 14px; white-space: nowrap; }
.count { padding: 1px 7px; background: var(--gray-0); border-radius: 10px; font-variant-numeric: tabular-nums; }
.inbox-list { list-style: none; margin: 8px 0 0; padding: 0; max-height: 300px; overflow: auto; }
.inbox-list a { display: flex; flex-direction: column; gap: 3px; padding: 8px 0; color: var(--indigo); text-decoration: none; }
.inbox-list a:hover { text-decoration: underline; }
.inbox-list li + li { border-top: 1px solid var(--gray-1); }
.inbox-list small { color: var(--gray-5); }
</style>
