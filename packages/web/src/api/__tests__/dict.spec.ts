import { describe, expect, it, vi, beforeEach } from 'vitest';

const getMock = vi.fn();
const postMock = vi.fn();
const delMock = vi.fn();

vi.mock('../index', () => ({
  http: {
    get: (...args: any[]) => getMock(...args),
    post: (...args: any[]) => postMock(...args),
    delete: (...args: any[]) => delMock(...args),
  },
}));

import { dictApi, clearDictCache } from '../dict';

describe('dictApi 请求缓存与失效', () => {
  beforeEach(() => {
    clearDictCache();
    vi.clearAllMocks();
  });

  it('同类型并发调用合并为一次网络请求，不同类型分别缓存', async () => {
    getMock.mockResolvedValue({ data: [{ id: 1, type: 'color', label: '黑色', sort: 1 }] });
    const [a, b, c] = await Promise.all([
      dictApi.list('color'),
      dictApi.list('color'),
      dictApi.list('size'),
    ]);
    expect(getMock).toHaveBeenCalledTimes(2);
    expect(a.data[0].label).toBe('黑色');
    expect(b.data[0].label).toBe('黑色');
    expect(c.data[0].label).toBe('黑色');
  });

  it('新增或删除字典条目后清理缓存，下次拉取最新数据', async () => {
    getMock.mockResolvedValue({ data: [] });
    postMock.mockResolvedValue({ data: { id: 2, type: 'color', label: '藏蓝', sort: 2 } });
    delMock.mockResolvedValue({});

    await dictApi.list('color');
    expect(getMock).toHaveBeenCalledTimes(1);

    await dictApi.create('color', '藏蓝');
    await dictApi.list('color');
    expect(getMock).toHaveBeenCalledTimes(2);

    await dictApi.remove(2);
    await dictApi.list('color');
    expect(getMock).toHaveBeenCalledTimes(3);
  });

  it('请求失败时不缓存失败 Promise，允许后续重试', async () => {
    getMock.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({ data: [{ id: 3, type: 'unit', label: '米', sort: 1 }] });
    await expect(dictApi.list('unit')).rejects.toThrow('network');
    const res = await dictApi.list('unit');
    expect(res.data[0].label).toBe('米');
    expect(getMock).toHaveBeenCalledTimes(2);
  });
});
