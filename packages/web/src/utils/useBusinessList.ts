import { computed, ref } from 'vue';

type Params = Record<string, unknown>;
type Page = { data: any[] | { items: any[]; total: number }; total?: number };
export type ListNotice = 'failed' | 'filtered' | 'empty-page' | 'empty';

export function useBusinessList(
  getParams: () => Params,
  fetchPage: (params: Params) => Promise<Page>,
  clearSelection?: () => void,
) {
  const list = ref<any[]>([]);
  const total = ref(0);
  const loading = ref(true);
  const failed = ref(false);
  const filtered = ref(false);
  let lastParams: Params = {};
  let revision = 0;

  const notice = computed<ListNotice | undefined>(() => {
    if (failed.value) return 'failed';
    if (loading.value || list.value.length) return;
    if (total.value > 0) return 'empty-page';
    return filtered.value ? 'filtered' : 'empty';
  });

  async function request(params: Params) {
    const current = ++revision;
    lastParams = params;
    loading.value = true;
    try {
      const response = await fetchPage(params);
      if (current !== revision) return;
      const page = response.data;
      list.value = Array.isArray(page) ? page : page.items;
      total.value = Array.isArray(page) ? response.total ?? 0 : page.total;
      failed.value = false;
      filtered.value = Object.entries(params).some(([key, value]) =>
        key !== 'page' && key !== 'size' && !(key === 'list_view' && value === 'daily') &&
        value != null && value !== '',
      );
    } catch {
      if (current !== revision) return;
      failed.value = true;
      list.value = [];
      clearSelection?.();
      // 保留总数，避免分页器在查询报错时把已选页码重置为第一页。
    } finally {
      if (current === revision) loading.value = false;
    }
  }

  const load = () => request({ ...getParams() });
  const retry = () => request(lastParams);
  return { list, total, loading, notice, load, retry };
}
