import { describe, it, expect, vi } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { FETCH_ALL_MAX_PAGES, FETCH_ALL_PAGE_SIZE, fetchAllPages } from '../fetchAll';

describe('fetchAllPages：按后端上限 100 逐页拉全（error_log size>100 清理）', () => {
  it('第 1 页满 100 继续拉第 2 页，够 total 即停', async () => {
    const calls: Array<[number, number]> = [];
    const fetchPage = vi.fn(async (page: number, size: number) => {
      calls.push([page, size]);
      const data = page === 1 ? Array.from({ length: 100 }, (_, i) => i) : [100, 101, 102];
      return { data, total: 103 };
    });
    const rows = await fetchAllPages(fetchPage);
    expect(rows).toHaveLength(103);
    expect(calls).toEqual([[1, 100], [2, 100]]);
    expect(FETCH_ALL_PAGE_SIZE).toBe(100);
  });

  it('调用方传了 200 也夹到 100：前端任何路径都不会再发越界 size', async () => {
    const calls: number[] = [];
    const fetchPage = vi.fn(async (_page: number, size: number) => { calls.push(size); return { data: [], total: 0 }; });
    await fetchAllPages(fetchPage, { size: 200 });
    expect(calls).toEqual([100]);
  });

  it('本页不足 size（最后一页）/ 空页 / 到 maxPages 都停，不无限翻页', async () => {
    const shortPage = vi.fn(async (page: number) => page === 1 ? { data: [1, 2], total: 2 } : { data: [3], total: 3 });
    expect(await fetchAllPages(shortPage)).toEqual([1, 2]);
    expect(shortPage).toHaveBeenCalledTimes(1);

    const empty = vi.fn(async () => ({ data: [] as number[], total: 999 }));
    expect(await fetchAllPages(empty)).toEqual([]);

    const endless = vi.fn(async () => ({ data: Array.from({ length: 100 }, (_, i) => i), total: 999999 }));
    await fetchAllPages(endless, { maxPages: 3 });
    expect(endless).toHaveBeenCalledTimes(3);
    expect(FETCH_ALL_MAX_PAGES).toBe(50);
  });
});

/**
 * 回归守卫：前端所有列表请求的 size 必须 ≤ 后端上限 100。
 * 背景（2026-12-09 error_log 降噪）：/orders、/samples 的 DTO 直接 @Max(100)，
 * 前端曾发 size:200 导致成片 400 被记进 error_log；出口退税两处 size:200 也在本次清理。
 */
describe('全库守卫：src 下前端请求不再出现 size/page_size > 100', () => {
  it('扫描所有 .vue/.ts（排除测试与测试工具）', () => {
    const root = join(process.cwd(), 'src');
    const offenders: string[] = [];
    const pattern = /(?<![-\w])(?:page_size|size)\s*[:=]\s*['"]?(\d{2,})/g;
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) {
          if (name === '__tests__' || name === '__e2e__' || name === 'test-utils') continue;
          walk(full);
          continue;
        }
        if (!/\.(vue|ts)$/.test(name) || /\.spec\.ts$/.test(name)) continue;
        const source = readFileSync(full, 'utf8');
        for (const match of source.matchAll(pattern)) {
          if (Number(match[1]) <= 100) continue;
          // 抽屉/弹窗的 size="640px" 这类 CSS 尺寸不是分页参数：数字后带单位就跳过
          const tail = source.slice((match.index ?? 0) + match[0].length);
          if (/^(px|%|rem|em|vh|vw)\b/.test(tail)) continue;
          offenders.push(full.slice(root.length + 1) + ' → size: ' + match[1]);
        }
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});
