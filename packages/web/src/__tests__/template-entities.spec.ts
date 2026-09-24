/**
 * 【模板里的 & 防线】Vue 编译模板时会按 HTML 规则解码实体：`&copy`、`&reg`、`&para`… 即使没写分号，
 * 后面跟的不是字母数字也会被解成字符。2026-09-24 #154：合同列表 @click 里的
 * `...&copy_from=` 变成「©_from」，补料合同拿不到原合同、列表「复制」带不上源合同，7-09 起一直是坏的。
 *
 * 规则：后台与门户所有 .vue 的 <template> 里，`&字母` 只能是带分号的正规实体（如 `&lt;`）；
 * 拼 URL 请放到脚本里、用 router.push({ path, query })。
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const roots = [resolve(__dirname, '..'), resolve(__dirname, '../../../portal/src')];
const vueFiles = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  if (statSync(p).isDirectory()) return n === 'node_modules' ? [] : vueFiles(p);
  return n.endsWith('.vue') ? [p] : [];
});

describe('模板里不出现会被当成 HTML 实体的 &字母', () => {
  it('后台与门户全部 .vue 模板', () => {
    const bad: string[] = [];
    for (const f of roots.flatMap(vueFiles)) {
      const src = readFileSync(f, 'utf-8');
      const m = /<template>([\s\S]*)<\/template>/.exec(src);
      if (!m) continue;
      const before = src.slice(0, m.index).split('\n').length;
      m[1].split('\n').forEach((line, i) => {
        // 允许 `&&`（逻辑与）和带分号的正规实体（&lt; &amp; …）
        for (const hit of line.matchAll(/&(?!&)[A-Za-z][A-Za-z0-9]*(?!;|[A-Za-z0-9])/g)) {
          bad.push(`${f.replace(/.*packages\//, '')}:${before + i}: ${hit[0]}`);
        }
      });
    }
    expect(bad).toEqual([]);
  });
});
