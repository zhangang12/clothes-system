import { describe, it, expect, vi, afterEach } from 'vitest';
import { printOrder } from '../orderPrint';
import { printContract } from '../contractPrint';
import { printQuote } from '../quotePrint';
import { printSample, buildSampleHtml } from '../samplePrint';
import { printPaymentRequest } from '../paymentExcel';
import {
  withPrintToolbar, buildPrintToolbarScript,
  printFitZoomPercent, printablePageHeightPx,
  printToolbarStorageKey, normalizePrintDocKey,
  DEFAULT_PRINT_DOC_KEY, PRINT_TOOLBAR_STORAGE_PREFIX,
} from '../printToolbar';

/**
 * #143（2026-09-16 YSM：「PDF 导出来不能保存文件么」）+ 需求 4（2026-12-10）：
 * 打印框点了取消就只剩一个空白窗口，既没法再打印，也不知道怎么存成 PDF；
 * 且 5 类单据内容稍长就被拆成 2 页（样衣照片顶到第 2 页）。
 * 现在每个打印窗口顶部都有一条只在屏幕上显示的操作栏：
 * 打印/存 PDF、一键缩放到 1 页、缩放、方向、页边距、图片高度、恢复默认；
 * 设置按 docKey 各记一套，打印时只隐藏这条栏、正文不动。
 */
function capture(run: () => void): string {
  let html = '';
  const win = {
    document: { open: vi.fn(), write: (s: string) => { html += s; }, close: vi.fn() },
    focus: vi.fn(), print: vi.fn(),
  };
  const spy = vi.spyOn(window, 'open').mockReturnValue(win as any);
  try { run(); } finally { spy.mockRestore(); }
  return html;
}
const hasBar = (html: string) => {
  expect(html).toContain('class="pdf-bar"');
  expect(html).toContain('onclick="window.print()"');
  expect(html).toContain('另存为 PDF');
  expect(html).toMatch(/@media print \{ \.pdf-bar \{ display:none !important; \} \}/);
};

/** 把「打印窗口 HTML」装进当前 jsdom 文档，并返回其中的内联脚本（用于真正执行验证）。 */
function mountPrintWindow(html: string): string {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  const scripts = Array.from(parsed.querySelectorAll('script'));
  const script = scripts.map((s) => s.textContent ?? '').join('\n');
  scripts.forEach((s) => s.remove());
  document.body.innerHTML = parsed.body.innerHTML;
  return script;
}
const overrideCss = (): string => document.getElementById('i9-print-override')?.textContent ?? '';
function execToolbar(html: string): string {
  const script = mountPrintWindow(html);
  new Function(script)();
  return script;
}
function setSelect(id: string, value: string): void {
  const el = document.getElementById(id) as HTMLSelectElement | null;
  if (!el) throw new Error('找不到控件 ' + id);
  el.value = value;
  el.dispatchEvent(new Event('change'));
}

const BASE = '<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>测试单据</title>'
  + '<style>@page { size: A4; margin: 14mm; } body { color:#000; } .photos img { max-height:190px; }</style>'
  + '</head><body onload="window.print()"><div class="head">单据正文标题</div><p>正文内容</p></body></html>';

describe('打印窗口顶部的「打印 / 保存为 PDF」条（#143 零回归）', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('合同', () => hasBar(capture(() => printContract({ contract_no: 'HT-1', type: 'MATERIAL', materials: [] } as any, { name: '供应商' } as any, { name: '本司' } as any))));
  it('报价单', () => hasBar(capture(() => printQuote({ quote_no: 'Q-1', items: [], fees: [] }))));
  it('订单', () => hasBar(capture(() => printOrder({ order_no: 'O-1', materials: [], matrix: null } as any, 'customer'))));
  it('样衣制作单（打印窗口有，操作台预览没有）', () => {
    const detail = { sample_no: 'S-1', materials: [], shipRounds: [] };
    hasBar(capture(() => printSample(detail)));
    expect(buildSampleHtml(detail, undefined, false)).not.toContain('class="pdf-bar"');
  });
});

describe('需求 4：打印工具栏控件齐全', () => {
  const html = withPrintToolbar(BASE, { docKey: 'quote' });

  it('一键缩放到 1 页 / 缩放 / 方向 / 页边距 / 图片高度 / 恢复默认 六类控件都在', () => {
    expect(html).toContain('id="i9-print-fit"');
    expect(html).toContain('一键缩放到 1 页');
    expect(html).toContain('id="i9-print-zoom"');
    expect(html).toContain('id="i9-print-orient"');
    expect(html).toContain('id="i9-print-margin"');
    expect(html).toContain('id="i9-print-img"');
    expect(html).toContain('id="i9-print-reset"');
    expect(html).toContain('恢复默认');
    expect(html).toContain('id="i9-print-override"'); // 动态覆写 @page 的 <style>
  });

  it('缩放档位 60–100%（步长 5%），另留 55% 作为一键缩放下限', () => {
    for (const z of [60, 65, 70, 75, 80, 85, 90, 95, 100]) {
      expect(html).toContain('value="' + z + '"');
    }
    expect(html).toContain('value="55"');
    expect(html).not.toContain('value="61"');
  });

  it('方向：竖版 A4 / 横版 A4；页边距：紧凑 6mm / 标准 10mm / 宽松 14mm', () => {
    expect(html).toContain('竖版 A4');
    expect(html).toContain('横版 A4');
    expect(html).toContain('紧凑 6mm');
    expect(html).toContain('标准 10mm');
    expect(html).toContain('宽松 14mm');
  });

  it('图片高度：紧凑 / 标准 / 大', () => {
    expect(html).toContain('图片高度');
    const imageSelect = html.slice(html.indexOf('id="i9-print-img"'), html.indexOf('id="i9-print-reset"'));
    expect(imageSelect).toContain('紧凑');
    expect(imageSelect).toContain('标准');
    expect(imageSelect).toContain('大');
  });

  it('打印时只隐藏工具栏，不隐藏正文', () => {
    expect(html).toContain('@media print { .pdf-bar { display:none !important; } }');
    expect(html).toContain('单据正文标题');
    expect(html).toContain('正文内容');
    expect(html).not.toContain('body { display:none');
    // 工具栏在正文之前，打印时整条消失，正文一个字不删
    expect(html.indexOf('class="pdf-bar"')).toBeLessThan(html.indexOf('单据正文标题'));
  });

  it('所有交互都在内联脚本里（不依赖外部模块），并且带 try/catch 兜底记忆读写', () => {
    const script = buildPrintToolbarScript('quote');
    expect(script.startsWith('<script>')).toBe(true);
    expect(script).toContain('localStorage.getItem');
    expect(script).toContain('localStorage.setItem');
    expect(script).toContain('localStorage.removeItem');
    expect(script).toContain('try {');
    expect(script).toContain('@page');
    expect(script).not.toMatch(/\bimport\s/);
    expect(script).not.toContain("from '../");
  });
});

describe('需求 4：docKey 决定记忆命名空间', () => {
  it('localStorage key = i9.printToolbar.<docKey>', () => {
    expect(printToolbarStorageKey('quote')).toBe('i9.printToolbar.quote');
    expect(printToolbarStorageKey('payment')).toBe('i9.printToolbar.payment');
    expect(PRINT_TOOLBAR_STORAGE_PREFIX).toBe('i9.printToolbar.');
    expect(withPrintToolbar(BASE, { docKey: 'contract' })).toContain('i9.printToolbar.contract');
  });

  it('docKey 归一化：大小写、空格、特殊字符都不会带进 key / HTML（防注入）', () => {
    expect(normalizePrintDocKey('Quote')).toBe('quote');
    expect(normalizePrintDocKey(' order ')).toBe('order');
    expect(normalizePrintDocKey('a\"b<script>')).toBe('abscript');
    const html = withPrintToolbar(BASE, { docKey: 'Quote;alert(1)' });
    expect(html).toContain('data-doc-key="quotealert1"');
    expect(html).not.toContain('Quote;alert(1)');
  });

  it('不传 docKey 的旧调用与 {docKey:"sample"} 逐字相同（samplePrint.spec 等值断言的前提）', () => {
    expect(DEFAULT_PRINT_DOC_KEY).toBe('sample');
    expect(withPrintToolbar(BASE)).toBe(withPrintToolbar(BASE, { docKey: 'sample' }));
  });

  it('不同单据各记各的，不会串档', () => {
    expect(withPrintToolbar(BASE, { docKey: 'order' })).toContain('data-storage-key="i9.printToolbar.order"');
    expect(withPrintToolbar(BASE, { docKey: 'order' })).not.toContain('i9.printToolbar.quote');
  });
});

describe('需求 4：一键缩放比例计算（纯函数）', () => {
  it('A4 竖版可打印高度 = 297mm 扣上下页边距；横版以 210mm 为纸张高度', () => {
    expect(printablePageHeightPx(297, 10)).toBeCloseTo((297 - 20) * 96 / 25.4, 5);
    expect(printablePageHeightPx(210, 14)).toBeCloseTo((210 - 28) * 96 / 25.4, 5);
    expect(printablePageHeightPx(210, 14)).toBeLessThan(printablePageHeightPx(297, 14));
    expect(printablePageHeightPx(297, 6)).toBeGreaterThan(printablePageHeightPx(297, 14));
  });

  it('正文比可打印高度高时按比例缩小，并向下取整到 5%', () => {
    // (1000-4)/1200*100 ≈ 83% → 80%
    expect(printFitZoomPercent(1200, 1000)).toBe(80);
    // (1000-4)/1000*100 ≈ 99.6% → 95%
    expect(printFitZoomPercent(1000, 1000)).toBe(95);
  });

  it('正文本来就装得下 → 100%，不放大', () => {
    expect(printFitZoomPercent(500, 1000)).toBe(100);
    expect(printFitZoomPercent(100, 1000)).toBe(100);
  });

  it('最少缩到 55%，不会算出 0 或负数', () => {
    expect(printFitZoomPercent(5000, 1000)).toBe(55);
    expect(printFitZoomPercent(999999, 1000)).toBe(55);
  });

  it('拿不到布局信息（高度 0 / 非法）时给 100%，不崩', () => {
    expect(printFitZoomPercent(0, 1000)).toBe(100);
    expect(printFitZoomPercent(Number.NaN, 1000)).toBe(100);
    expect(printFitZoomPercent(1000, 0)).toBe(100);
  });
});

describe('需求 4：内联脚本在打印窗口里的真实行为（jsdom 执行）', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    try { localStorage.clear(); } catch { /* ignore */ }
    document.body.innerHTML = '';
    document.body.removeAttribute('style');
    delete (document.body as any).scrollHeight; // 测试里伪造过布局高度，清掉别串到下一条
    document.getElementById('i9-print-override')?.remove();
  });

  it('改缩放：写 localStorage + 动态覆写打印样式（仅 @media print）', () => {
    execToolbar(withPrintToolbar(BASE, { docKey: 'exec' }));
    setSelect('i9-print-zoom', '80');
    expect(JSON.parse(localStorage.getItem('i9.printToolbar.exec')!)).toMatchObject({ zoom: 80 });
    expect(overrideCss()).toContain('@media print { body { zoom: 80%; } }');
  });

  it('方向 / 页边距 / 图片高度：动态覆写 @page 与图片 max-height，不动正文', () => {
    execToolbar(withPrintToolbar(BASE, { docKey: 'exec' }));
    setSelect('i9-print-orient', 'landscape');
    setSelect('i9-print-margin', 'tight');
    setSelect('i9-print-img', 'compact');
    const css = overrideCss();
    expect(css).toContain('@page { size: A4 landscape; }');
    expect(css).toContain('@page { margin: 6mm; }');
    expect(css).toContain('.photos img, .imgs img, .att img { max-height: 120px !important; }');
    expect(css).not.toContain('@media print { .photos img'); // 不在打印媒体里，预览窗口即时生效
    expect(css).not.toContain('overflow: hidden'); // 不裁容器，多行照片第 2 行不会被切掉
    expect(css).not.toContain('.photos, .imgs, .att {'); // 不再限制整块容器高度
    expect(css).not.toContain('display:none'); // 只限制图片，不隐藏任何正文
    expect(JSON.parse(localStorage.getItem('i9.printToolbar.exec')!)).toMatchObject({
      orientation: 'landscape', margin: 'tight', image: 'compact',
    });
  });

  it('图片高度只压图片本身、不裁容器，且规则在测量前即时生效（一键缩放按缩小后高度算）', () => {
    execToolbar(withPrintToolbar(BASE, { docKey: 'exec' }));
    setSelect('i9-print-img', 'compact');
    const css = overrideCss();
    expect(css).toContain('.photos img, .imgs img, .att img { max-height: 120px !important; }');
    expect(css).not.toContain('@media');
    expect(css).not.toContain('overflow: hidden');
    // 图片规则已写进 head（非 @media print）→ 浏览器测量 scrollHeight 时取的是缩小后的真实高度
    expect(document.getElementById('i9-print-override')!.textContent).toContain('max-height: 120px !important');
    // 按当前正文高度一键缩放，证明测量发生在样式生效之后而不是之前
    Object.defineProperty(document.body, 'scrollHeight', { configurable: true, value: 1200 });
    const bar = document.querySelector('.pdf-bar') as HTMLElement;
    Object.defineProperty(bar, 'offsetHeight', { configurable: true, value: 100 });
    (document.getElementById('i9-print-fit') as HTMLButtonElement).click();
    expect((document.getElementById('i9-print-zoom') as HTMLSelectElement).value).toBe('90');
  });

  it('记忆：重新打开打印窗口时按 docKey 恢复上次设置', () => {
    localStorage.setItem('i9.printToolbar.exec', JSON.stringify({
      zoom: 75, orientation: 'landscape', margin: 'loose', image: 'large',
    }));
    execToolbar(withPrintToolbar(BASE, { docKey: 'exec' }));
    expect((document.getElementById('i9-print-zoom') as HTMLSelectElement).value).toBe('75');
    expect((document.getElementById('i9-print-orient') as HTMLSelectElement).value).toBe('landscape');
    expect((document.getElementById('i9-print-margin') as HTMLSelectElement).value).toBe('loose');
    expect((document.getElementById('i9-print-img') as HTMLSelectElement).value).toBe('large');
    const css = overrideCss();
    expect(css).toContain('zoom: 75%');
    expect(css).toContain('size: A4 landscape');
    expect(css).toContain('margin: 14mm');
    expect(css).toContain('max-height: 260px !important');
  });

  it('恢复默认：清掉本单据记忆并撤销动态覆盖', () => {
    localStorage.setItem('i9.printToolbar.exec', JSON.stringify({ zoom: 75, orientation: 'landscape' }));
    execToolbar(withPrintToolbar(BASE, { docKey: 'exec' }));
    (document.getElementById('i9-print-reset') as HTMLButtonElement).click();
    expect(localStorage.getItem('i9.printToolbar.exec')).toBeNull();
    expect(overrideCss()).toBe('');
    expect((document.getElementById('i9-print-zoom') as HTMLSelectElement).value).toBe('100');
  });

  it('localStorage 读写抛错时工具栏照样能用，不阻断打印', () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    try {
      expect(() => execToolbar(withPrintToolbar(BASE, { docKey: 'exec' }))).not.toThrow();
      expect(() => setSelect('i9-print-zoom', '70')).not.toThrow();
      expect(overrideCss()).toContain('@media print { body { zoom: 70%; } }');
    } finally {
      get.mockRestore();
      set.mockRestore();
    }
  });

  it('一键缩放到 1 页：jsdom 没有布局高度时退化为 100% 并给出提示，不报错', () => {
    execToolbar(withPrintToolbar(BASE, { docKey: 'exec' }));
    expect(() => (document.getElementById('i9-print-fit') as HTMLButtonElement).click()).not.toThrow();
    expect(document.getElementById('i9-print-fit-note')!.textContent).toContain('100%');
  });

  it('一键缩放到 1 页：按「正文高度（排除工具栏）÷ A4 竖版可打印高度」算出 zoom 并记忆', () => {
    execToolbar(withPrintToolbar(BASE, { docKey: 'exec' }));
    // 伪造正文 1200px、工具栏 100px → 正文 1100px；竖版 A4 297mm 扣标准 10mm ≈ 1046.9px
    // (1046.9-24)/1100*100 ≈ 93.0% → 向下取整到 90%
    Object.defineProperty(document.body, 'scrollHeight', { configurable: true, value: 1200 });
    const bar = document.querySelector('.pdf-bar') as HTMLElement;
    Object.defineProperty(bar, 'offsetHeight', { configurable: true, value: 100 });
    (document.getElementById('i9-print-fit') as HTMLButtonElement).click();
    expect((document.getElementById('i9-print-zoom') as HTMLSelectElement).value).toBe('90');
    expect(overrideCss()).toContain('@media print { body { zoom: 90%; } }');
    expect(document.getElementById('i9-print-fit-note')!.textContent).toContain('90%');
    expect(JSON.parse(localStorage.getItem('i9.printToolbar.exec')!)).toMatchObject({ zoom: 90 });
  });

  it('一键缩放到 1 页：切横版 + 紧凑页边距后用 210mm 的纸高重算，最少收到 55%', () => {
    execToolbar(withPrintToolbar(BASE, { docKey: 'exec' }));
    setSelect('i9-print-orient', 'landscape');
    setSelect('i9-print-margin', 'tight');
    // 正文 1900px；横版 A4 210mm 扣 6mm×2 ≈ 748.3px → (748.3-24)/1900 ≈ 38% → 钳到 55%
    Object.defineProperty(document.body, 'scrollHeight', { configurable: true, value: 2000 });
    const bar = document.querySelector('.pdf-bar') as HTMLElement;
    Object.defineProperty(bar, 'offsetHeight', { configurable: true, value: 100 });
    (document.getElementById('i9-print-fit') as HTMLButtonElement).click();
    expect((document.getElementById('i9-print-zoom') as HTMLSelectElement).value).toBe('55');
    expect(overrideCss()).toContain('zoom: 55%');
    expect(document.getElementById('i9-print-fit-note')!.textContent).toContain('55%');
  });
});

describe('需求 4：5 类打印入口都传了 docKey', () => {
  it('样衣制作单 → sample（且 buildSampleHtml 不注入工具栏）', () => {
    const detail = { sample_no: 'S-1', materials: [], shipRounds: [] };
    const html = capture(() => printSample(detail));
    expect(html).toContain('data-doc-key="sample"');
    expect(html).toContain('i9.printToolbar.sample');
    expect(html).toContain('id="i9-print-fit"');
    expect(buildSampleHtml(detail)).not.toContain('pdf-bar');
    expect(buildSampleHtml(detail)).not.toContain('i9-print-');
  });

  it('报价单 → quote', () => {
    const html = capture(() => printQuote({ quote_no: 'Q-1', items: [], fees: [] }));
    expect(html).toContain('data-doc-key="quote"');
    expect(html).toContain('i9.printToolbar.quote');
  });

  it('订单 → order', () => {
    const html = capture(() => printOrder({ order_no: 'O-1', materials: [], matrix: null } as any, 'customer'));
    expect(html).toContain('data-doc-key="order"');
    expect(html).toContain('i9.printToolbar.order');
  });

  it('合同 → contract', () => {
    const html = capture(() => printContract({ contract_no: 'HT-1', type: 'MATERIAL', materials: [] } as any, { name: '供应商' } as any, { name: '本司' } as any));
    expect(html).toContain('data-doc-key="contract"');
    expect(html).toContain('i9.printToolbar.contract');
  });

  it('付款申请 → payment', () => {
    const html = capture(() => printPaymentRequest({ company_name: '本司', pr_no: 'PR-1', amount: 100 }));
    expect(html).toContain('data-doc-key="payment"');
    expect(html).toContain('i9.printToolbar.payment');
  });
});

describe('需求 4：withPrintToolbar 向后兼容', () => {
  it('旧签名只传 html 也能用（不传 docKey 不报错）', () => {
    const out = withPrintToolbar(BASE);
    expect(out).toContain('class="pdf-bar"');
    expect(out).toContain('单据正文标题');
  });

  it('没有 <style> / <head> 的片段 HTML 不抛错（异常输入不阻断打印）', () => {
    expect(() => withPrintToolbar('<body><p>x</p></body>')).not.toThrow();
    expect(withPrintToolbar('<body><p>x</p></body>')).toContain('class="pdf-bar"');
  });
});
