<template>
  <el-button text class="filter-toggle" :aria-expanded="modelValue" :aria-controls="controls"
    @click="emit('update:modelValue', !modelValue)">
    {{ modelValue ? '收起筛选' : '高级筛选' }}
    <span v-if="count" class="count" :aria-label="`已填写 ${count} 项筛选条件`">{{ count }}</span>
    <el-icon><ArrowUp v-if="modelValue" /><ArrowDown v-else /></el-icon>
  </el-button>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { ArrowUp, ArrowDown } from '@element-plus/icons-vue';
const props = defineProps<{ modelValue: boolean; controls: string; values: unknown[] }>();
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>();
const count = computed(() => props.values.filter((value) => {
  if (value == null || value === false) return false;
  if (Array.isArray(value)) return value.some((item) => item != null && String(item).trim() !== '');
  return String(value).trim() !== '';
}).length);
</script>

<style scoped>
.filter-toggle .el-icon { margin-inline-start: 4px; }
.count { margin-inline-start: 5px; padding: 0 5px; border-radius: 4px; background: var(--indigo); color: #fff; font-size: 12px; line-height: 18px; }
</style>
