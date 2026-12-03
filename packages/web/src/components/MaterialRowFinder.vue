<template>
  <div v-if="rows.length > 1" class="line-finder">
    <button type="button" class="finder-trigger" @click="open"><el-icon><Search /></el-icon>查找明细</button>
    <el-dialog v-model="visible" title="查找明细" width="min(460px, 94vw)" append-to-body
      @opened="focusSearch" @closed="locate">
      <input ref="searchInput" v-model="query" class="finder-input" type="search"
        :placeholder="placeholder" :aria-label="placeholder" @keydown.enter="chooseFirst" />
      <ul v-if="matches.length" class="finder-results" aria-label="匹配的明细行">
        <li v-for="match in matches" :key="match.index">
          <button type="button" @click="choose(match.row)">
            <span>第 {{ match.index + 1 }} 行</span><strong>{{ match.name || '未填品名' }}</strong>
            <small v-if="match.detail">{{ match.detail }}</small>
          </button>
        </li>
      </ul>
      <p v-else role="status">没有找到匹配的明细，请更换关键词。</p>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import { Search } from '@element-plus/icons-vue';

type Line = Record<string, any>;
const props = defineProps<{
  rows: Line[];
  table: { $el: HTMLElement } | null;
  nameKey: string;
  detailKey: string;
  placeholder: string;
}>();
const visible = ref(false);
const query = ref('');
const searchInput = ref<HTMLInputElement | null>(null);
let pending: Line | null = null;
let highlighted: HTMLTableRowElement | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;

const matches = computed(() => {
  const term = query.value.trim().toLowerCase();
  return props.rows.map((row, index) => ({
    row, index, name: String(row[props.nameKey] ?? ''), detail: String(row[props.detailKey] ?? ''),
  })).filter(({ name, detail }) => !term || [name, detail].some(value => value.toLowerCase().includes(term)));
});

function open() {
  pending = null;
  query.value = '';
  visible.value = true;
}
function focusSearch() {
  const active = document.activeElement;
  if (active === document.body || active?.matches('.el-dialog, [role="dialog"]')) searchInput.value?.focus();
}
function chooseFirst(event: KeyboardEvent) {
  // 中文输入法用回车确认候选词，此时保留查找窗口。
  if (event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (matches.value.length) choose(matches.value[0].row);
}
function choose(row: Line) {
  pending = row;
  visible.value = false;
}
function clearHighlight() {
  clearTimeout(timer);
  highlighted?.classList.remove('material-row-located');
  highlighted = undefined;
}
function locate() {
  if (!pending) return;
  const index = props.rows.indexOf(pending);
  pending = null;
  const body = props.table?.$el.querySelector('table.el-table__body > tbody');
  const target = body?.querySelectorAll<HTMLTableRowElement>(':scope > tr.el-table__row')[index];
  if (!target) return;
  clearHighlight();
  highlighted = target;
  target.classList.add('material-row-located');
  target.tabIndex = -1;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  timer = setTimeout(clearHighlight, 3000);
}
onBeforeUnmount(clearHighlight);
</script>

<style scoped>
.line-finder { margin: 4px 0 8px; }
.finder-trigger { display: inline-flex; align-items: center; gap: 5px; padding: 4px 10px; border: 1px solid var(--el-border-color); border-radius: 4px; color: var(--el-color-primary); background: var(--el-bg-color); cursor: pointer; font: inherit; font-size: 13px; }
.finder-input { box-sizing: border-box; width: 100%; padding: 8px 10px; font: inherit; border: 1px solid var(--el-border-color); border-radius: 4px; }
.finder-results { list-style: none; margin: 10px 0 0; padding: 0; max-height: min(42vh, 340px); overflow: auto; }
.finder-results button { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 12px; width: 100%; padding: 9px 6px; border: 0; border-bottom: 1px solid var(--el-border-color-lighter); text-align: left; color: inherit; background: transparent; font: inherit; cursor: pointer; overflow-wrap: anywhere; }
.finder-results button:hover, .finder-results button:focus-visible { background: var(--el-fill-color-light); }
.finder-results span, .finder-results small { color: var(--el-text-color-secondary); }
:global(tr.material-row-located > td.el-table__cell) { box-shadow: inset 0 2px var(--el-color-primary), inset 0 -2px var(--el-color-primary); }
</style>
