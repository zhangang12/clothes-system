import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type ExcelJS from 'exceljs';
import { exportQuoteExcel } from '../quoteExcel';
import { printQuote } from '../quotePrint';
import { maxColorGroups } from '../colorGroups';
import { exportToXlsx } from './xlsxTestKit';

// #168 YSM「样衣明细中有颜色分组，现在报价从样衣带入后颜色不分组」（老板 10-19 拍板 A）：
// 报价的打印/导出跟样衣工艺单一样，多色组时颜色摊成「颜色一/颜色二…」；只有一个色组时仍是一列「颜色」原样输出

const rowsOf = (ws: ExcelJS.Worksheet): string[][] => {
  const out: string[][] = [];
  ws.eachRow((row) => { const r: string[] = []; row.eachCell({ includeEmpty: true }, (c) => r.push(String(c.text ?? ''))); out.push(r); });
  return out;
};
const itemTable = (ws: ExcelJS.Worksheet) => {
  const rows = rowsOf(ws);
  const h = rows.findIndex((r) => r[0] === '#' && r.includes('部位'));
  return { head: rows[h], body: rows.slice(h + 1) };
};

function captureHtml(fn: () => void): string {
  let html = '';
  const doc = { open: vi.fn(), write: vi.fn((s: string) => { html += s; }), close: vi.fn() };
  const spy = vi.spyOn(window, 'open').mockReturnValue({ document: doc, focus: vi.fn(), print: vi.fn() } as any);
  fn();
  spy.mockRestore();
  return html;
}

const multi = {
  quote_no: 'Q-168',
  items: [
    { part: '前后大身', item_name: '300春亚纺', width: '1.45', color: '深咖色，咖色,黑色', unit: '米', quote_usage: 1, rmb_price: 10, loss_amount: 10.3 },
    { part: '拉链', item_name: 'PU', width: '1.45', color: '咖色', unit: '条', quote_usage: 1, rmb_price: 2, loss_amount: 2.06 },
    { part: '里', item_name: '里布', width: '', color: '', unit: '米', quote_usage: 1, rmb_price: 1, loss_amount: 1.03 },
  ],
};
const single = { quote_no: 'Q-1', items: [{ part: '面', item_name: '面料A', width: '150', color: '藏青', unit: '米', quote_usage: 1, rmb_price: 30, loss_amount: 36 }] };

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('#168 报价颜色按色组拆列', () => {
  it('maxColorGroups 认报价的 color 字段（样衣默认仍读 colors）', () => {
    expect(maxColorGroups(multi.items, 'color')).toBe(3);
    expect(maxColorGroups(multi.items)).toBe(0);
    expect(maxColorGroups([{ colors: '红，蓝' }])).toBe(2);
  });

  it('导出：多色组摊成 颜色一/二/三，各行按位置填、缺的留空；合计行跟着补齐', async () => {
    const { ws } = await exportToXlsx(() => exportQuoteExcel(multi));
    const { head, body } = itemTable(ws);
    expect(head.slice(0, 9)).toEqual(['#', '部位', '品名', '门幅', '颜色一', '颜色二', '颜色三', '单位', '报价耗用']);
    expect(head).not.toContain('颜色');
    expect(body[0].slice(4, 8)).toEqual(['深咖色', '咖色', '黑色', '米']);
    expect(body[1].slice(4, 8)).toEqual(['咖色', '', '', '条']);
    expect(body[2].slice(4, 8)).toEqual(['', '', '', '米']);
    const foot = body.find((r) => r[0] === '合计')!;
    expect(foot).toHaveLength(head.length);
    expect(foot[foot.length - 1]).toBe('13.39');
  });

  it('导出：只有一个色组时仍是一列「颜色」，原样输出', async () => {
    const { ws } = await exportToXlsx(() => exportQuoteExcel(single));
    const { head, body } = itemTable(ws);
    expect(head.slice(0, 6)).toEqual(['#', '部位', '品名', '门幅', '颜色', '单位']);
    expect(body[0][4]).toBe('藏青');
  });

  it('打印：多色组表头与每行都按色组拆格；单色组仍是一列「颜色」', () => {
    const html = captureHtml(() => printQuote(multi));
    expect(html).toMatch(/<th[^>]*>颜色一<\/th><th[^>]*>颜色二<\/th><th[^>]*>颜色三<\/th><th[^>]*>单位<\/th>/);
    expect(html).not.toMatch(/<th[^>]*>颜色<\/th>/);
    expect(html).toMatch(/<td class="c">深咖色<\/td>\s*<td class="c">咖色<\/td>\s*<td class="c">黑色<\/td>\s*<td class="c">米<\/td>/);
    expect(html).toMatch(/<td class="c">咖色<\/td>\s*<td class="c"><\/td>\s*<td class="c"><\/td>\s*<td class="c">条<\/td>/);
    const one = captureHtml(() => printQuote(single));
    expect(one).toMatch(/<th[^>]*>颜色<\/th><th[^>]*>单位<\/th>/);
    expect(one).toContain('<td class="c">藏青</td>');
  });

  it('打印：没有明细时那一行横跨全部列', () => {
    expect(captureHtml(() => printQuote({ quote_no: 'Q-0', items: [] }))).toContain('<td class="c" colspan="9">（无报价明细）</td>');
  });
});
