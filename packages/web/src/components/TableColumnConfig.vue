<template>
  <el-popover
    v-if="state.options.value.length"
    trigger="click"
    placement="bottom-end"
    :width="316"
    :persistent="false"
    popper-class="table-cols-popper"
  >
    <template #reference>
      <button type="button" class="table-cols-trigger" :class="{ 'has-hidden': state.hiddenCount.value > 0 }" aria-label="配置显示列">
        <el-icon><Setting /></el-icon>
        <span>列设置</span>
        <span v-if="state.hiddenCount.value > 0" class="table-cols-badge">隐藏 {{ state.hiddenCount.value }}</span>
      </button>
    </template>
    <div class="table-cols-panel">
      <div class="table-cols-head">
        <strong>显示列</strong>
        <div class="table-cols-actions">
          <button type="button" :disabled="state.hiddenCount.value === 0" @click="state.showAll()">全部显示</button>
          <button v-if="state.hasDefaults.value || state.hiddenCount.value > 0" type="button" @click="state.restoreDefault()">
            {{ state.hasDefaults.value ? '恢复默认' : '重置' }}
          </button>
        </div>
      </div>
      <div class="table-cols-grid">
        <label v-for="col in state.options.value" :key="col.key" class="table-cols-item" :title="col.label">
          <input type="checkbox" :checked="state.isVisible(col.key)" :disabled="isOnlyVisible(col.key)" @change="onToggle(col.key)" />
          <span>{{ col.label }}</span>
        </label>
      </div>
      <div class="table-cols-note">{{ note }}</div>
    </div>
  </el-popover>
</template>

<script setup lang="ts">
import { Setting } from '@element-plus/icons-vue';
import type { TableColumnsState } from '@/utils/tableColumns';

const props = withDefaults(defineProps<{
  state: TableColumnsState<any>;
  note?: string;
}>(), {
  note: '按账号在本机保存，隐藏列不影响数据保存与导出。',
});

function isOnlyVisible(key: string): boolean {
  const opts = props.state.options.value;
  const visibleCount = opts.filter((c: { key: string }) => props.state.isVisible(c.key)).length;
  return visibleCount <= 1 && props.state.isVisible(key);
}
function onToggle(key: string) {
  if (isOnlyVisible(key)) return;
  props.state.toggle(key);
}
</script>

<style scoped>
.table-cols-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--gray-1);
  border-radius: var(--r);
  background: var(--el-bg-color);
  color: var(--gray-7);
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 0.15s var(--ease), color 0.15s var(--ease), background-color 0.15s var(--ease), transform 0.12s var(--ease);
}
.table-cols-trigger:hover {
  border-color: var(--indigo);
  color: var(--indigo);
  background: var(--el-color-primary-light-9);
}
.table-cols-trigger:active {
  transform: scale(0.97);
}
.table-cols-trigger.has-hidden {
  border-color: #c6d4e4;
  background: #f2f6fb;
  color: var(--indigo);
}
.table-cols-badge {
  display: inline-flex;
  align-items: center;
  padding: 0 6px;
  height: 18px;
  border-radius: 9px;
  background: var(--indigo);
  color: #fff;
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
}
.table-cols-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.table-cols-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}
.table-cols-head strong {
  font-size: 13.5px;
  color: var(--indigo);
}
.table-cols-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}
.table-cols-actions button {
  border: 0;
  background: none;
  padding: 2px 0;
  font: inherit;
  font-size: 12.5px;
  color: var(--indigo);
  cursor: pointer;
}
.table-cols-actions button:disabled {
  color: var(--gray-3);
  cursor: default;
  text-decoration: none;
}
.table-cols-actions button:hover:not(:disabled) {
  text-decoration: underline;
}
.table-cols-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 2px 6px;
  max-height: min(60vh, 380px);
  overflow-y: auto;
}
.table-cols-item {
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 30px;
  padding: 3px 6px;
  border-radius: 5px;
  font-size: 13px;
  color: var(--gray-7);
  cursor: pointer;
  user-select: none;
  transition: background-color 0.12s var(--ease);
}
.table-cols-item:hover {
  background: var(--gray-0);
}
.table-cols-item input {
  margin: 0;
  width: 14px;
  height: 14px;
  accent-color: var(--indigo);
  flex: none;
}
.table-cols-item span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.table-cols-note {
  padding-top: 6px;
  border-top: 1px solid var(--el-border-color-lighter);
  font-size: 12px;
  color: var(--gray-5);
  line-height: 1.45;
}
</style>
