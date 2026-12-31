<template>
  <div class="list-notice" :class="`is-${state}`">
    <el-icon class="notice-ico" :size="28">
      <WarningFilled v-if="state === 'failed'" />
      <Search v-else-if="state === 'filtered'" />
      <Document v-else />
    </el-icon>
    <div role="status" aria-live="polite">
      <strong v-if="state === 'failed'">{{ noun }}列表加载失败</strong>
      <strong v-else-if="state === 'filtered'">未找到符合条件的{{ noun }}</strong>
      <strong v-else-if="state === 'empty-page'">本页没有{{ noun }}记录</strong>
      <strong v-else>暂无{{ noun }}记录</strong>
      <p v-if="state === 'failed'">查询条件与页码已保留，可重新加载。</p>
      <p v-else-if="state === 'filtered'">可调整关键词或清除筛选条件后查看全部。</p>
    </div>
    <el-button v-if="state === 'failed'" type="primary" plain :loading="loading" @click="$emit('retry')">重新加载</el-button>
    <el-button v-else-if="state === 'filtered'" @click="$emit('reset')">清除筛选</el-button>
    <el-button v-else-if="state === 'empty-page'" @click="$emit('first')">返回第一页</el-button>
  </div>
</template>

<script setup lang="ts">
import { WarningFilled, Search, Document } from '@element-plus/icons-vue';
import type { ListNotice } from '@/utils/useBusinessList';

defineProps<{ state: ListNotice; noun: string; loading: boolean }>();
defineEmits<{ retry: []; reset: []; first: [] }>();
</script>

<style scoped>
.list-notice { display: grid; justify-items: center; align-content: center; gap: 10px; min-height: 156px; padding: 24px; text-align: center; }
.notice-ico { color: var(--gray-3); }
.list-notice.is-failed .notice-ico { color: var(--vermilion); }
.list-notice.is-failed strong { color: var(--vermilion); }
.list-notice strong { color: var(--gray-9); font-size: 14.5px; font-weight: 600; }
.list-notice p { margin: 4px 0 0; color: var(--gray-5); font-size: 13px; }
</style>
