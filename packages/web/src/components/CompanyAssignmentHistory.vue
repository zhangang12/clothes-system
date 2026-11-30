<template>
  <div v-if="items.length" class="company-history">
    <strong>归类记录</strong>
    <p v-for="(entry, i) in items" :key="i">{{ fmtDateTime(entry.time) }}　{{ entry.operator }}　{{ entry.description }}</p>
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import { companyScopeApi, type AssignmentEntry, type PendingKind } from '@/api/companyScope';
import { currentCompany } from '@/utils/companyScope';
import { fmtDateTime } from '@/utils/format';

const props = defineProps<{kind: PendingKind; docId: number | string}>();
const items = ref<AssignmentEntry[]>([]);
watch(() => [props.kind, props.docId] as const, async ([kind, id], _old, onCleanup) => {
  let active = true;
  onCleanup(() => { active = false; });
  items.value = [];
  if (!currentCompany.value || !id) return;
  try {
    const { data } = await companyScopeApi.history(kind, id);
    if (active) items.value = data;
  } catch { /* 错误由请求拦截器提示；业务详情仍可查看。 */ }
}, { immediate: true });
</script>

<style scoped>
.company-history { margin: 10px 0; padding-left: 10px; border-left: 3px solid var(--indigo); font-size: 13px; color: var(--gray-7); }
.company-history p { margin: 3px 0; }
</style>
