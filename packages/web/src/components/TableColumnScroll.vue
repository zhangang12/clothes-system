<template>
  <div v-if="limit > 1" class="column-scroll" role="group" aria-label="横向查看表格列">
    <span aria-hidden="true">查看其他列</span>
    <button type="button" aria-label="向左查看列" :disabled="position <= 1" @click="turn(-1)">
      <el-icon><ArrowLeft /></el-icon>
    </button>
    <input type="range" min="0" :max="limit" :value="position" aria-label="表格横向位置"
      :aria-valuetext="`${Math.round(position / limit * 100)}%`" @input="slide" />
    <button type="button" aria-label="向右查看列" :disabled="position >= limit - 1" @click="turn(1)">
      <el-icon><ArrowRight /></el-icon>
    </button>
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import { ArrowLeft, ArrowRight } from '@element-plus/icons-vue';
import { useListReturnTable, type ReturnTable } from '@/utils/listReturnPosition';

const props = defineProps<{ table?: ReturnTable | null }>();
useListReturnTable(() => props.table);
const limit = ref(0);
const position = ref(0);
let viewport: HTMLElement | null = null;

watch(() => props.table, (table, _, onCleanup) => {
  viewport = table?.$el?.querySelector?.<HTMLElement>('.el-table__body-wrapper .el-scrollbar__wrap') ?? null;
  const el = viewport;
  limit.value = 0;
  if (!el) return;
  const sync = () => {
    limit.value = el.clientWidth ? Math.max(0, el.scrollWidth - el.clientWidth) : 0;
    position.value = Math.round(el.scrollLeft);
  };
  sync();
  el.addEventListener('scroll', sync, { passive: true });
  const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sync) : null;
  observer?.observe(el);
  const body = el.querySelector('.el-table__body');
  if (body) observer?.observe(body);
  onCleanup(() => {
    el.removeEventListener('scroll', sync);
    observer?.disconnect();
  });
}, { immediate: true, flush: 'post' });

function turn(direction: number) {
  if (!viewport) return;
  const delta = direction * Math.max(100, Math.round(viewport.clientWidth / 2));
  if (typeof viewport.scrollBy === 'function') {
    viewport.scrollBy({ left: delta, behavior: 'smooth' });
  } else {
    viewport.scrollLeft += delta;
  }
}
function slide(event: Event) {
  if (viewport) viewport.scrollLeft = Number((event.target as HTMLInputElement).value);
}
</script>

<style scoped>
:global(.business-list-table .list-return-row > .el-table__cell) { background-color: var(--el-color-primary-light-9) !important; }
:global(.business-list-table .list-return-row > .el-table__cell:first-child) { box-shadow: inset 3px 0 0 var(--indigo); }
.column-scroll { display: flex; justify-content: flex-end; align-items: center; gap: 6px; margin-bottom: 6px; color: var(--gray-5); font-size: 12px; }
.column-scroll input { width: clamp(64px, 8vw, 124px); accent-color: var(--indigo); cursor: pointer; margin: 0; }
.column-scroll button { display: grid; place-items: center; width: 28px; height: 28px; padding: 0; background: var(--el-bg-color); border: 1px solid var(--gray-1); border-radius: 6px; color: var(--indigo); cursor: pointer; transition: border-color .15s var(--ease), background-color .15s var(--ease); }
.column-scroll button:disabled { color: var(--gray-3); cursor: default; }
.column-scroll button:hover:not(:disabled) { background: var(--el-color-primary-light-9); border-color: var(--indigo); }
</style>
