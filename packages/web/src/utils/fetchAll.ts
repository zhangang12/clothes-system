// 后端列表接口分页上限 100（sample/order 的 DTO 直接 @Max(100)，其余接口也按 100 收口）。
// 前端早前在出口退税两处下拉数据里发了 200 条一页，生产 error_log 里反复出现 400、并静默少了数据。
// 需要「一次拿全量」的地方统一走这里：size 固定 ≤100、逐页拉取，别再把大 size 直接塞给后端。
export const FETCH_ALL_PAGE_SIZE = 100;
/** 安全上限 50 页 × 100 条 = 5000 条，防误操作拖库（下拉选项场景足够；全量导出见 utils/exportAll.ts） */
export const FETCH_ALL_MAX_PAGES = 50;

/**
 * 逐页拉全量。兼容两种返回：拦截器展开后的 { data: items[], total }，或直接 items[]。
 * 终止条件：已够 total / 本页不足 size / 空页 / 到 maxPages。
 */
export async function fetchAllPages<T>(
  fetchPage: (page: number, size: number) => Promise<{ data?: T[]; total?: number } | T[]>,
  options: { size?: number; maxPages?: number } = {},
): Promise<T[]> {
  // 任何调用方传进来的 size 都不许超过后端上限，从源头杜绝 400
  const size = Math.min(Math.max(Number(options.size) || FETCH_ALL_PAGE_SIZE, 1), FETCH_ALL_PAGE_SIZE);
  const maxPages = Math.max(Number(options.maxPages) || FETCH_ALL_MAX_PAGES, 1);
  const rows: T[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const result: any = await fetchPage(page, size);
    const items: T[] = Array.isArray(result) ? result : (result?.data ?? []);
    rows.push(...items);
    const total = Array.isArray(result) ? rows.length : Number(result?.total ?? rows.length);
    if (!items.length || rows.length >= total || items.length < size) break;
  }
  return rows;
}
