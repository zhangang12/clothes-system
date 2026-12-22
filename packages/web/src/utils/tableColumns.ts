import { computed, ref, watch, type ComputedRef } from 'vue';
import { useAuthStore } from '@/stores/auth';

export interface TableColumnDef<K extends string = string> {
  key: K;
  label: string;
  defaultHidden?: boolean;
  /** 动态条件（例如某些列仅编辑态/特定角色出现）；返回 false 时不出现在列设置里 */
  when?: () => boolean;
}

export interface TableColumnsState<K extends string = string> {
  options: ComputedRef<Array<{ key: K; label: string }>>;
  hiddenCount: ComputedRef<number>;
  hasDefaults: ComputedRef<boolean>;
  isVisible: (key: K) => boolean;
  toggle: (key: K) => void;
  showAll: () => void;
  restoreDefault: () => void;
}

function defaultUserId(): number | null {
  try {
    return useAuthStore().userId ?? null;
  } catch {
    return null;
  }
}

export function useTableColumns<K extends string = string>(
  tableKey: string | (() => string),
  defs: TableColumnDef<K>[] | (() => TableColumnDef<K>[]),
  userId: () => number | null = defaultUserId,
  onLayoutChange?: () => void,
): TableColumnsState<K> {
  const resolveKey = () => (typeof tableKey === 'function' ? tableKey() : tableKey);
  const resolveDefs = () => (typeof defs === 'function' ? defs() : defs);

  const activeDefs = computed(() => resolveDefs().filter((d) => !d.when || d.when()));
  const allKeys = computed(() => resolveDefs().map((d) => d.key));
  const defaultHidden = computed<K[]>(() =>
    resolveDefs().filter((d) => d.defaultHidden).map((d) => d.key),
  );
  const storageKey = computed(() => {
    const uid = userId();
    return uid ? `i9.cols.${resolveKey()}.${uid}` : null;
  });

  function loadHidden(key: string | null): K[] {
    try {
      const raw = key ? localStorage.getItem(key) : null;
      if (raw != null) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const valid = new Set<string>(allKeys.value);
          return parsed.filter((k): k is K => typeof k === 'string' && valid.has(k));
        }
      }
    } catch {
      /* 隐私模式或存储损坏时回退默认配置 */
    }
    return [...defaultHidden.value];
  }

  const hidden = ref<K[]>([]) as { value: K[] };
  watch(
    [storageKey, () => resolveKey()],
    ([key]) => {
      hidden.value = loadHidden(key);
    },
    { immediate: true },
  );

  const options = computed(() => activeDefs.value.map((d) => ({ key: d.key, label: d.label })));
  const isVisible = (key: K) => !hidden.value.includes(key);
  const hiddenCount = computed(() => activeDefs.value.filter((d) => !isVisible(d.key)).length);
  const hasDefaults = computed(() => defaultHidden.value.length > 0);

  function persist(next: K[]) {
    hidden.value = next;
    if (storageKey.value) {
      try {
        localStorage.setItem(storageKey.value, JSON.stringify(next));
      } catch {
        /* 本机存储不可用时仍保留当前会话切换 */
      }
    }
    onLayoutChange?.();
  }

  function toggle(key: K) {
    persist(isVisible(key) ? [...hidden.value, key] : hidden.value.filter((k) => k !== key));
  }

  return {
    options,
    hiddenCount,
    hasDefaults,
    isVisible,
    toggle,
    showAll: () => persist([]),
    restoreDefault: () => persist([...defaultHidden.value]),
  };
}
