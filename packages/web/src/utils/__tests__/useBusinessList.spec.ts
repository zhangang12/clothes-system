import { describe, expect, it, vi } from 'vitest';
import { useBusinessList } from '../useBusinessList';

function pending() {
  let resolve!: (page: { data: { id: number }[]; total: number }) => void;
  let reject!: (error: Error) => void;
  const result = new Promise<{ data: { id: number }[]; total: number }>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { result, resolve, reject };
}

describe('业务列表查询', () => {
  it.each<[Record<string, unknown>, string]>([
    [{ page: 1, size: 20, list_view: 'daily', keyword: '' }, 'empty'],
    [{ page: 1, size: 50, status: 0 }, 'filtered'],
    [{ page: 1, size: 20, list_view: 'hidden' }, 'filtered'],
  ])('成功返回零行时按已提交条件显示状态 %#', async (params, state) => {
    const view = useBusinessList(() => params, async () => ({ data: [], total: 0 }));
    await view.load();
    expect(view.notice.value).toBe(state);
  });

  it('清空过期的记录和勾选，重试采用报错时提交的筛选与页码', async () => {
    const query = { keyword: '春季', page: 3, size: 50 };
    const fetchPage = vi.fn().mockResolvedValueOnce({ data: [{ id: 7 }], total: 138 })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ data: [{ id: 8 }], total: 139 });
    const clearSelection = vi.fn();
    const view = useBusinessList(() => query, fetchPage, clearSelection);
    await view.load();
    await view.load();
    expect(view.notice.value).toBe('failed');
    expect(view.list.value).toEqual([]);
    expect(clearSelection).toHaveBeenCalledOnce();
    query.keyword = '未提交的新条件';
    await view.retry();
    expect(fetchPage).toHaveBeenLastCalledWith({ keyword: '春季', page: 3, size: 50 });
    expect(view.notice.value).toBeUndefined();
    expect(view.list.value).toEqual([{ id: 8 }]);
    expect(view.total.value).toBe(139);
  });

  it('先发起的查询晚到时，不能覆盖最新的失败状态', async () => {
    const slow = pending();
    const fetchPage = vi.fn().mockReturnValueOnce(slow.result).mockRejectedValueOnce(new Error('offline'));
    const view = useBusinessList(() => ({}), fetchPage);
    const first = view.load();
    await view.load();
    slow.resolve({ data: [{ id: 1 }], total: 1 });
    await first;
    expect(view.notice.value).toBe('failed');
    expect(view.list.value).toEqual([]);
  });

  it('旧请求的失败不会清除新请求的结果或结束新请求的加载状态', async () => {
    const older = pending();
    const recent = pending();
    const clearSelection = vi.fn();
    const fetchPage = vi.fn().mockReturnValueOnce(older.result).mockReturnValueOnce(recent.result);
    const view = useBusinessList(() => ({}), fetchPage, clearSelection);
    const first = view.load();
    const second = view.load();
    older.reject(new Error('offline'));
    await first;
    expect(view.loading.value).toBe(true);
    expect(clearSelection).not.toHaveBeenCalled();
    recent.resolve({ data: [{ id: 9 }], total: 1 });
    await second;
    expect(view.list.value).toEqual([{ id: 9 }]);
    expect(view.notice.value).toBeUndefined();
  });

  it('已提交查询返回空页但还有记录时，提示返回第一页', async () => {
    const view = useBusinessList(() => ({ page: 5, size: 20 }), async () => ({ data: [], total: 20 }));
    await view.load();
    expect(view.notice.value).toBe('empty-page');
  });
});
