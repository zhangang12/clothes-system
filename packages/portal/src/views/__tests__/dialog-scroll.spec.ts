/**
 * 【门户弹窗要能在内部滚动】Vant 的 van-dialog 默认内容不滚动：内容一长，弹窗顶出屏幕，
 * 背后页面又被遮罩锁住，拉不动也点不到「确认」。2026-09-29 #158 King：合同 142 物料二十多行，
 * 「确认出货」按物料行填写时就是这样。凡是会按数据条数撑长的弹窗，内容区都要限高 + overflow-y:auto。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const styleOf = (file: string) => {
  const src = readFileSync(join(__dirname, '..', file), 'utf-8');
  return /<style[^>]*>([\s\S]*)<\/style>/.exec(src)?.[1] ?? '';
};
const ruleFor = (css: string, selector: string) => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [...css.matchAll(new RegExp(`${esc}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]).join(';');
};
const scrolls = (rule: string) => /max-height\s*:/.test(rule) && /overflow-y\s*:\s*auto/.test(rule);

describe('门户弹窗内容区限高且可滚动', () => {
  it('合同详情：「确认出货」「我要对账」「上传发票」共用的 .invoice-form', () => {
    expect(scrolls(ruleFor(styleOf('ContractDetailView.vue'), '.van-dialog .invoice-form'))).toBe(true);
  });
  it('合同列表：「合并发货」的 .merge-form', () => {
    expect(scrolls(ruleFor(styleOf('ContractListView.vue'), '.merge-form'))).toBe(true);
  });
});
