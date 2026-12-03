<template>
  <div class="list-notice">
    <div role="status" aria-live="polite">
      <strong v-if="state === 'failed'">{{ noun }}列表加载失败</strong>
      <strong v-else-if="state === 'filtered'">未找到符合条件的{{ noun }}</strong>
      <strong v-else-if="state === 'empty-page'">本页没有{{ noun }}记录</strong>
      <strong v-else>暂无{{ noun }}记录</strong>
      <p v-if="state === 'failed'">查询条件与页码已保留。</p>
    </div>
    <el-button v-if="state === 'failed'" :loading="loading" @click="$emit('retry')">重新加载</el-button>
    <el-button v-else-if="state === 'filtered'" @click="$emit('reset')">清除筛选</el-button>
    <el-button v-else-if="state === 'empty-page'" @click="$emit('first')">返回第一页</el-button>
  </div>
</template>

<script setup lang="ts">
import type { ListNotice } from '@/utils/useBusinessList';

defineProps<{ state: ListNotice; noun: string; loading: boolean }>();
defineEmits<{ retry: []; reset: []; first: [] }>();
</script>

<style scoped>
.list-notice { display: grid; justify-items: center; align-content: center; gap: 12px; min-height: 148px; padding: 20px; text-align: center; }
.list-notice strong { color: var(--gray-9); font-size: 15px; }
.list-notice p { margin: 5px 0 0; color: var(--gray-5); font-size: 13px; }
</style>
