import { computed, ref, watch } from 'vue';

// 品名、系统采购量、最终采购量和操作入口始终保留。只记列名，不在本机保存材料内容。
const labels = {
  part: '部位', width: '门幅/尺寸', color: '颜色',
  composition: '成份', puller: '拉头', zipperTeeth: '拉齿', codeBand: '码带',
  supplier: '供应商', unit: '单位', unitPrice: '单价(元)', roundUp: '取整',
  netUsage: '单件耗用', lossRate: '损耗%', splitMode: '拆分', shippedQty: '实际发货数量', remark: '备注',
};
type Column = keyof typeof labels;
const columns = Object.keys(labels) as Column[];
const defaults: Column[] = ['composition', 'puller', 'zipperTeeth', 'codeBand'];

function loadHidden(key: string | null): Column[] {
  try {
    const saved = key && JSON.parse(localStorage.getItem(key) || 'null');
    if (Array.isArray(saved)) return columns.filter(c => saved.includes(c));
  } catch { /* 隐私模式或旧配置损坏时使用默认显示。 */ }
  return defaults;
}

export function useMaterialColumns(userId: () => number | null, existingOrder: () => boolean) {
  const storageKey = computed(() => userId() ? 'i9.order.materialColumns.' + userId() : null);
  const hidden = ref<Column[]>([]);
  watch(storageKey, key => { hidden.value = loadHidden(key); }, { immediate: true });
  const optionalMatColumns = computed(() => columns
    .filter(c => c !== 'shippedQty' || existingOrder())
    .map(key => ({ key, label: labels[key] })));
  const matVisible = (key: Column) => !hidden.value.includes(key);
  const hiddenMatCount = computed(() => optionalMatColumns.value.filter(c => !matVisible(c.key)).length);

  function apply(next: Column[]) {
    hidden.value = next;
    if (!storageKey.value) return;
    try { localStorage.setItem(storageKey.value, JSON.stringify(next)); }
    catch { /* 本机不允许保存时，本页仍可切换。 */ }
  }
  function toggleMatColumn(key: Column) {
    apply(matVisible(key) ? [...hidden.value, key] : hidden.value.filter(c => c !== key));
  }
  return {
    optionalMatColumns, hiddenMatCount, matVisible, toggleMatColumn,
    showAllMatColumns: () => apply([]), restoreMatColumns: () => apply(defaults),
  };
}
