import { inject, onScopeDispose, provide, shallowRef, unref, watch, type InjectionKey, type Ref } from 'vue';
import type { Router } from 'vue-router';

type Rows = readonly { id?: number | string }[];
export type ReturnTable = {
  $el?: HTMLElement;
  store?: { states: { data: Rows | Ref<Rows> } };
};

type TableEntry = { path: string; table: () => ReturnTable | null | undefined; query: () => string };
type Anchor = { list: string; detail: string; scope: string; query: string; id: string; top: number; left: number };
export const listQuerySignature: InjectionKey<() => string> = Symbol('列表条件');
const trackerKey: InjectionKey<{
  router: Router; tables: Set<TableEntry>; returned: Ref<Anchor | null>; scope: () => string;
}> = Symbol('列表返回位置');

function rowPosition(table: ReturnTable | null | undefined, id: string) {
  // 按表格实际排序后的数据定位，表格内排序后仍能对应同一单据。
  const rows = unref(table?.store?.states.data);
  const index = rows?.findIndex(row => String(row.id) === id) ?? -1;
  if (index < 0) return;
  const wrap = table?.$el?.querySelector<HTMLElement>('.el-table__body-wrapper .el-scrollbar__wrap');
  const row = wrap?.querySelectorAll<HTMLTableRowElement>('.el-table__body > tbody > tr.el-table__row')[index];
  const main = wrap?.closest<HTMLElement>('.el-main');
  if (row && wrap && main && row.getBoundingClientRect().height) return { row, wrap, main };
}

/** 只保留本次“列表 → 该单详情 → 原列表”的位置，布局卸载即清除。 */
export function provideListReturnPosition(router: Router, scope: () => string) {
  const tables = new Set<TableEntry>();
  const returned = shallowRef<Anchor | null>(null);
  let opened: Anchor | null = null;
  provide(trackerKey, { router, tables, returned, scope });

  function clear() { opened = null; returned.value = null; }
  watch(scope, clear, { flush: 'sync' });
  const stop = router.afterEach?.((to, from, failure) => {
    if (failure) return;
    const previous = opened;
    clear();
    if (previous && previous.scope === scope() && previous.detail === from.fullPath && previous.list === to.fullPath) {
      returned.value = previous;
      return;
    }
    if (!scope() || from.params.id || !to.params.id || !to.path.startsWith(from.path + '/')) return;
    const id = String(to.params.id);
    for (const entry of tables) {
      if (entry.path !== from.fullPath) continue;
      const hit = rowPosition(entry.table(), id);
      if (!hit) continue;
      const row = hit.row.getBoundingClientRect(), main = hit.main.getBoundingClientRect();
      if (row.bottom <= main.top || row.top >= main.bottom) continue;
      opened = { list: from.fullPath, detail: to.fullPath, scope: scope(), query: entry.query(), id,
        top: row.top - main.top, left: hit.wrap.scrollLeft };
      break;
    }
  });
  onScopeDispose(() => stop?.());

  watch(returned, (anchor, _, cleanup) => {
    if (!anchor) return;
    const events = ['pointerdown', 'wheel', 'touchstart', 'keydown', 'input'] as const;
    const cancel = () => { returned.value = null; };
    for (const event of events) window.addEventListener(event, cancel, { capture: true, passive: true });
    cleanup(() => { for (const event of events) window.removeEventListener(event, cancel, true); });
  }, { flush: 'sync' });
}

export function useListReturnTable(table: TableEntry['table']) {
  const tracker = inject(trackerKey, null);
  const query = inject(listQuerySignature, null);
  if (!tracker || !query) return;
  const { router, tables, returned, scope } = tracker;
  const entry = { path: router.currentRoute.value.fullPath, table, query };
  tables.add(entry);
  onScopeDispose(() => tables.delete(entry));

  let clearMark = () => {};
  onScopeDispose(() => clearMark());
  watch([returned, query, () => unref(table()?.store?.states.data)], ([anchor, signature, rows], previous) => {
    if (signature !== previous?.[1] || rows !== previous?.[2]) clearMark();
    if (!anchor || anchor.list !== entry.path) return;
    if (signature !== anchor.query || scope() !== anchor.scope) { returned.value = null; return; }
    if (rows?.length && !rows.some(row => String(row.id) === anchor.id)) { returned.value = null; return; }
    const hit = rowPosition(table(), anchor.id);
    if (!hit) return;
    returned.value = null;
    hit.main.scrollTop += hit.row.getBoundingClientRect().top - hit.main.getBoundingClientRect().top - anchor.top;
    hit.wrap.scrollLeft = anchor.left;
    hit.row.classList.add('list-return-row');
    const timer = window.setTimeout(() => hit.row.classList.remove('list-return-row'), 2500);
    clearMark = () => { clearTimeout(timer); hit.row.classList.remove('list-return-row'); };
  }, { immediate: true, flush: 'post' });
}
