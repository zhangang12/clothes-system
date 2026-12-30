<template>
  <div class="fin-kpi-grid">
    <div
      v-for="item in items"
      :key="item.label"
      class="fin-kpi"
      :class="[
        item.tone ? `tone-${item.tone}` : '',
        item.route ? 'clickable' : '',
      ]"
      @click="item.route && $emit('navigate', item.route)"
    >
      <div class="fin-kpi-hd">
        <span>{{ item.label }}</span>
        <el-tag v-if="item.badge" size="small" :type="item.tagType || 'info'" effect="plain">
          {{ item.badge }}
        </el-tag>
      </div>
      <div class="fin-kpi-val fin-num">{{ item.value }}</div>
      <div v-if="item.sub" class="fin-kpi-sub">{{ item.sub }}</div>
    </div>
  </div>
</template>

<script setup lang="ts">
export interface FinKpiCardItem {
  label: string;
  value: string;
  sub?: string;
  badge?: string;
  tone?: 'default' | 'ok' | 'warn' | 'rust';
  tagType?: '' | 'primary' | 'success' | 'warning' | 'danger' | 'info';
  route?: string;
}

defineProps<{ items: FinKpiCardItem[] }>();
defineEmits<{ navigate: [route: string] }>();
</script>
