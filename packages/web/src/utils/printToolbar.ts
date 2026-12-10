// 打印窗口顶部工具栏：打印 / 保存为 PDF + 一键缩放到 1 页 + 缩放 + 纸张方向 + 页边距 + 图片高度 + 恢复默认。
//
// 背景：#143（2026-09-16 YSM「PDF 导出来不能保存文件么」）先加了「打印 / 保存为 PDF」操作条；
// 2026-12-10 需求 4：5 类打印入口（样衣 / 报价 / 订单 / 合同 / 付款）内容稍长就被拆成 2 页
// （典型：样衣制作单的照片被顶到第 2 页），业务要求能自己调缩放 / 方向 / 页边距 / 图片高度，
// 并能「一键缩放到 1 页」。
//
// 【实现要点，改之前先读】
// 1. 工具栏只加在「写进打印窗口」这一步：各单据自己的 HTML 生成函数（尤其 buildSampleHtml）
//    保持纯净，操作台预览与真打印逐字相同（samplePrint.spec 有等值断言）。
// 2. 控件全部走内联 <script>，在 about:blank 窗口里直接操作该窗口的 document / localStorage，
//    不依赖任何外部模块；localStorage 读写一律 try/catch——隐私模式/被禁用时只是不记忆，绝不阻断打印。
// 3. 打印时只隐藏 .pdf-bar，正文与各单据既有样式一律不动；方向 / 页边距 / 图片高度的覆盖
//    只写进动态 <style id="i9-print-override">（注入在 </head> 前，天然晚于单据自己的 <style>）。
// 4. 每类单据按 docKey 各记一套（localStorage key：i9.printToolbar.<docKey>），「恢复默认」清掉。

/** 打印工具栏的屏幕态样式。打印时只隐藏这条操作条，正文一个字都不动。 */
export const PRINT_TOOLBAR_CSS = `
  .pdf-bar { position:sticky; top:0; z-index:9; display:flex; align-items:center; gap:12px; flex-wrap:wrap;
    margin:0 0 12px; padding:8px 12px; background:#FFF8EC; border:1px solid #F0D9B5; border-radius:6px;
    font-size:13px; color:#5C4A2E; }
  .pdf-bar button { padding:6px 14px; border:0; border-radius:4px; background:#1E3A5F; color:#fff; font-size:13px; cursor:pointer; }
  .pdf-bar button:hover { background:#2C4F7A; }
  .pdf-bar button.pdf-ghost { background:#fff; color:#1E3A5F; border:1px solid #1E3A5F; }
  .pdf-bar button.pdf-ghost:hover { background:#EEF2F7; }
  .pdf-bar .pdf-sep { width:1px; height:20px; background:#E6D4B4; }
  .pdf-bar label.pdf-field { display:inline-flex; align-items:center; gap:6px; white-space:nowrap; }
  .pdf-bar select { padding:5px 8px; border:1px solid #D9C6A0; border-radius:4px; background:#fff;
    color:#5C4A2E; font-size:13px; cursor:pointer; }
  .pdf-bar select:focus { outline:2px solid #D17A40; outline-offset:1px; }
  .pdf-bar .pdf-note { font-size:12px; color:#1E3A5F; }
  .pdf-bar .pdf-hint { font-size:11px; color:#8A6D3B; }
  @media print { .pdf-bar { display:none !important; } }
  @media (max-width:760px) { .pdf-bar { gap:8px; padding:8px 10px; } .pdf-bar .pdf-hint { flex-basis:100%; } }`;

/** withPrintToolbar 的第二个参数（可选，向后兼容旧调用）。 */
export interface PrintToolbarOptions {
  /** 单据类型标识（sample / quote / order / contract / payment …），决定记忆用的 localStorage 命名空间。 */
  docKey?: string;
}

/** 记忆用的 localStorage 前缀：完整 key = 前缀 + docKey。 */
export const PRINT_TOOLBAR_STORAGE_PREFIX = 'i9.printToolbar.';

/**
 * 旧签名 `withPrintToolbar(html)` 不传 docKey 时的归一命名空间。
 *
 * 为什么默认是 sample：历史上这套工具栏只有样衣制作单的打印链路会做「预览与打印等值」断言
 * （samplePrint.spec 用 `withPrintToolbar(buildSampleHtml(...))` 对照真打印窗口内容），
 * 默认值必须与 samplePrint 显式传入的 docKey 一致，否则那条等值断言会因工具栏里多一个
 * 单据标识而失败。5 个真实入口现在一律显式传 docKey，所以这里只服务旧调用/测试。
 */
export const DEFAULT_PRINT_DOC_KEY = 'sample';

/** 缩放档位：手动 60–100%（步长 5）；55 是一键缩放的下限，自动算到 55 时也要能显示出来。 */
export const PRINT_ZOOM_LEVELS: ReadonlyArray<number> = [55, 60, 65, 70, 75, 80, 85, 90, 95, 100];

/** 页边距：紧凑 6mm / 标准 10mm / 宽松 14mm（覆写 @page margin）。 */
export const PRINT_MARGIN_OPTIONS = [
  { key: 'tight', label: '紧凑 6mm', mm: 6 },
  { key: 'normal', label: '标准 10mm', mm: 10 },
  { key: 'loose', label: '宽松 14mm', mm: 14 },
] as const;

/** 图片高度：限制打印页内图片/照片容器的 max-height（避免样衣照片把单据顶到第 2 页）。 */
export const PRINT_IMAGE_OPTIONS = [
  { key: 'compact', label: '紧凑', maxHeightPx: 120 },
  { key: 'normal', label: '标准', maxHeightPx: 190 },
  { key: 'large', label: '大', maxHeightPx: 260 },
] as const;

const MARGIN_MM: Record<string, number> = Object.fromEntries(
  PRINT_MARGIN_OPTIONS.map((m) => [m.key, m.mm] as [string, number]),
);
const IMAGE_MAX_HEIGHT_PX: Record<string, number> = Object.fromEntries(
  PRINT_IMAGE_OPTIONS.map((i) => [i.key, i.maxHeightPx] as [string, number]),
);

/** 单据类型 → 安全命名空间：只留小写字母 / 数字 / 短横线 / 下划线（同时防注入）。 */
export function normalizePrintDocKey(docKey?: string): string {
  const raw = String(docKey ?? '').trim().toLowerCase();
  const safe = raw.replace(/[^a-z0-9_-]+/g, '');
  return safe || DEFAULT_PRINT_DOC_KEY;
}

/** 某类单据的打印工具栏记忆 key（localStorage）：i9.printToolbar.<docKey>。 */
export function printToolbarStorageKey(docKey?: string): string {
  return PRINT_TOOLBAR_STORAGE_PREFIX + normalizePrintDocKey(docKey);
}

/** 目标纸张可打印高度（px，按 CSS 96dpi 换算）：纸张高（mm）扣上下页边距。 */
export function printablePageHeightPx(pageHeightMm: number, marginMm: number): number {
  const pxPerMm = 96 / 25.4;
  const height = (pageHeightMm - marginMm * 2) * pxPerMm;
  return height > 0 ? height : 0;
}

/**
 * 一键缩放到 1 页的缩放比（%）：正文高度 vs 目标 A4 可打印高度，向下取整到 5%，钳在 55%–100%。
 * 预留安全余量：打印时 body 本身还有 UA 默认的上下 margin（约 8px×2），页高换算也有零头，
 * 只按理论值卡边界会出现「差几像素换行到第 2 页」，所以统一留 24px（16px body margin + 8px 取整）再向下取整。
 */
export function printFitZoomPercent(contentHeightPx: number, printableHeightPx: number): number {
  if (!(contentHeightPx > 0) || !(printableHeightPx > 0)) return 100;
  const raw = ((printableHeightPx - 24) / contentHeightPx) * 100;
  const stepped = Math.floor(raw / 5) * 5;
  return Math.max(55, Math.min(100, stepped));
}

function optionTags(values: ReadonlyArray<{ value: string; label: string }>, selected?: string): string {
  return values
    .map((v) => `<option value="${v.value}"${v.value === selected ? ' selected' : ''}>${v.label}</option>`)
    .join('');
}

/** 屏幕态工具栏的 HTML（含单据标识 data 属性，方便排查与测试）。 */
export function buildPrintToolbarHtml(docKey?: string): string {
  const key = normalizePrintDocKey(docKey);
  const zoomOptions = PRINT_ZOOM_LEVELS
    .map((z) => `<option value="${z}"${z === 100 ? ' selected' : ''}>${z}%${z === 55 ? '（最小）' : ''}</option>`)
    .join('');
  const orientOptions = optionTags([
    { value: 'portrait', label: '竖版 A4' },
    { value: 'landscape', label: '横版 A4' },
  ]);
  const marginOptions = optionTags(PRINT_MARGIN_OPTIONS.map((m) => ({ value: m.key, label: m.label })));
  const imageOptions = optionTags(PRINT_IMAGE_OPTIONS.map((i) => ({ value: i.key, label: i.label })));
  return [
    `<div class="pdf-bar" data-doc-key="${key}" data-storage-key="${printToolbarStorageKey(key)}">`,
    '<button type="button" onclick="window.print()">打印 / 保存为 PDF</button>',
    '<span class="pdf-sep" aria-hidden="true"></span>',
    '<button type="button" id="i9-print-fit" title="按正文实际高度自动计算缩放，把整张单据收进 1 页 A4">一键缩放到 1 页</button>',
    `<label class="pdf-field">缩放<select id="i9-print-zoom" aria-label="缩放比例">${zoomOptions}</select></label>`,
    `<label class="pdf-field">方向<select id="i9-print-orient" aria-label="纸张方向">${orientOptions}</select></label>`,
    `<label class="pdf-field">页边距<select id="i9-print-margin" aria-label="页边距">${marginOptions}</select></label>`,
    `<label class="pdf-field">图片高度<select id="i9-print-img" aria-label="图片高度">${imageOptions}</select></label>`,
    '<button type="button" id="i9-print-reset" class="pdf-ghost" title="清除本单据记住的打印设置">恢复默认</button>',
    '<span class="pdf-note" id="i9-print-fit-note"></span>',
    '<span class="pdf-hint" id="i9-print-hint">要存成文件：在打印窗口里把「打印机」选成「另存为 PDF」，再点「保存」。</span>',
    '</div>',
  ].join('');
}

/**
 * 工具栏的内联脚本：所有交互都在打印窗口（about:blank）里执行，不 import 任何模块。
 *
 * 两个纯计算函数（可打印高度 / 一键缩放比例）通过 Function.toString() 内联进脚本，
 * 保证「页面里真正跑的公式」和单测里验的公式是同一份源码，不会各写一遍慢慢跑偏。
 */
export function buildPrintToolbarScript(docKey?: string): string {
  const key = normalizePrintDocKey(docKey);
  const margins = JSON.stringify(MARGIN_MM);
  const imageHeights = JSON.stringify(IMAGE_MAX_HEIGHT_PX);
  const fitZoomSource = printFitZoomPercent.toString();
  const printableHeightSource = printablePageHeightPx.toString();
  const storageKey = JSON.stringify(printToolbarStorageKey(key));
  return `<script>
(function () {
  'use strict';
  var DOC_KEY = ${JSON.stringify(key)};
  var STORAGE_KEY = ${storageKey};
  var MARGINS = ${margins};
  var IMAGE_HEIGHTS = ${imageHeights};
  var fitZoomOf = (${fitZoomSource});
  var printableHeightOf = (${printableHeightSource});

  // 当前设置：空串 = 跟随单据自己的 @page / 图片样式（不写覆盖），避免一打开就把横版样衣单改成竖版。
  var state = { zoom: 100, orientation: '', margin: '', image: '' };
  var detected = { orientation: '', margin: '' };

  function byId(id) {
    return document.getElementById(id);
  }

  function warn(err) {
    try {
      if (window.console && window.console.warn) window.console.warn('打印工具栏初始化失败（不影响打印）', err);
    } catch (e) { /* 忽略 */ }
  }

  function safeRun(fn) {
    return function () {
      try { fn(); } catch (err) { warn(err); }
    };
  }

  // ── 记忆（localStorage 一律 try/catch：隐私模式/被禁用时只是不记忆）────────────
  function readStored() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      var value = JSON.parse(raw);
      if (!value || typeof value !== 'object') return null;
      var out = {};
      var zoom = parseInt(value.zoom, 10);
      if (zoom >= 55 && zoom <= 100) out.zoom = Math.round(zoom / 5) * 5;
      if (value.orientation === 'portrait' || value.orientation === 'landscape') out.orientation = value.orientation;
      if (MARGINS[value.margin]) out.margin = value.margin;
      if (IMAGE_HEIGHTS[value.image]) out.image = value.image;
      return out;
    } catch (err) {
      return null;
    }
  }

  function writeStored() {
    try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (err) { /* 不记忆也不影响打印 */ }
  }

  function clearStored() {
    try { window.localStorage.removeItem(STORAGE_KEY); } catch (err) { /* 同上 */ }
  }

  // ── 动态覆盖样式（方向 / 页边距 / 图片高度 / 缩放）──────────────────────────
  function overrideStyle() {
    var el = document.getElementById('i9-print-override');
    if (!el) {
      el = document.createElement('style');
      el.id = 'i9-print-override';
      (document.head || document.documentElement).appendChild(el);
    }
    return el;
  }

  // 读单据自己 <style> 里的 @page：界面初始值跟单据一致（横版样衣单别显示成竖版）
  function detectPageSetup() {
    var out = { orientation: '', margin: '' };
    try {
      var sheets = document.styleSheets || [];
      for (var i = 0; i < sheets.length; i++) {
        var rules = sheets[i].cssRules || [];
        for (var j = 0; j < rules.length; j++) {
          var rule = rules[j];
          var text = rule && rule.cssText ? String(rule.cssText) : '';
          if (text.indexOf('@page') !== 0) continue;
          if (!out.orientation) {
            if (text.indexOf('landscape') >= 0) out.orientation = 'landscape';
            else if (text.indexOf('portrait') >= 0) out.orientation = 'portrait';
          }
          if (!out.margin) {
            var at = text.toLowerCase().indexOf('margin');
            if (at >= 0) {
              var digits = '';
              var rest = text.slice(at + 6);
              for (var k = 0; k < rest.length; k++) {
                var ch = rest.charAt(k);
                if ((ch >= '0' && ch <= '9') || ch === '.') digits += ch;
                else if (digits) break;
              }
              if (digits) {
                var mm = parseFloat(digits);
                if (mm > 0) out.margin = mm <= 8 ? 'tight' : (mm <= 12 ? 'normal' : 'loose');
              }
            }
          }
        }
      }
    } catch (err) { /* 读不到就用单据默认，不影响打印 */ }
    return out;
  }

  function landscapeNow() {
    return (state.orientation || detected.orientation || 'portrait') === 'landscape';
  }

  function marginMmNow() {
    var key = state.margin || detected.margin || 'normal';
    return MARGINS[key] || 10;
  }

  function applyOverride() {
    var css = '';
    if (state.orientation) css += '@page { size: A4 ' + state.orientation + '; }';
    if (state.margin) css += '@page { margin: ' + MARGINS[state.margin] + 'mm; }';
    // 缩放只作用于打印（屏幕态保持原大小，否则工具栏自己也会被缩小、点都点不准）
    if (state.zoom !== 100 && state.zoom >= 55 && state.zoom <= 100) {
      css += '@media print { body { zoom: ' + state.zoom + '%; } }';
    }
    var imagePx = IMAGE_HEIGHTS[state.image];
    if (imagePx) {
      // 只压图片本身，不裁容器：多行照片（样衣/订单）第 2 行不能被 overflow:hidden 切掉。
      // 不包 @media print：预览窗口即时可见，measureContent() 量到的是图片缩小后的真实高度，
      // 「一键缩放到 1 页」才能按正确高度算 zoom（打印时这条样式同样生效）。
      css += '.photos img, .imgs img, .att img { max-height: ' + imagePx + 'px !important; }';
    }
    var el = overrideStyle();
    if (el.textContent !== css) el.textContent = css;
  }

  function syncControls() {
    var zoom = byId('i9-print-zoom');
    if (zoom) zoom.value = String(state.zoom);
    var orient = byId('i9-print-orient');
    if (orient) orient.value = state.orientation || detected.orientation || 'portrait';
    var margin = byId('i9-print-margin');
    if (margin) margin.value = state.margin || detected.margin || 'normal';
    var image = byId('i9-print-img');
    if (image) image.value = state.image || 'normal';
  }

  function setNote(text) {
    var el = byId('i9-print-fit-note');
    if (el) el.textContent = text || '';
  }

  function clampZoom(value) {
    var zoom = parseInt(value, 10);
    if (!(zoom >= 55 && zoom <= 100)) return 100;
    return Math.round(zoom / 5) * 5;
  }

  // ── 控件事件 ──────────────────────────────────────────────────────
  function onControlChange() {
    var zoom = byId('i9-print-zoom');
    if (zoom) state.zoom = clampZoom(zoom.value);
    var orient = byId('i9-print-orient');
    if (orient) state.orientation = orient.value === 'landscape' ? 'landscape' : 'portrait';
    var margin = byId('i9-print-margin');
    if (margin) state.margin = MARGINS[margin.value] ? margin.value : 'normal';
    var image = byId('i9-print-img');
    if (image) state.image = IMAGE_HEIGHTS[image.value] ? image.value : 'normal';
    applyOverride();
    writeStored();
    setNote('');
  }

  // 正文（排除 .pdf-bar）在「目标纸张可打印宽度」下、100% 缩放时的高度
  function measureContent() {
    var body = document.body;
    var prevWidth = body.style.width;
    var prevMaxWidth = body.style.maxWidth;
    var landscape = landscapeNow();
    var pageWidthMm = landscape ? 297 : 210;
    var pageHeightMm = landscape ? 210 : 297;
    var marginMm = marginMmNow();
    var printableWidthPx = Math.max(240, (pageWidthMm - marginMm * 2) * (96 / 25.4));
    var printableHeightPx = printableHeightOf(pageHeightMm, marginMm);
    var height = 0;
    try {
      body.style.maxWidth = 'none';
      body.style.width = printableWidthPx + 'px';
      var bar = document.querySelector('.pdf-bar');
      var barHeight = bar ? (bar.offsetHeight || 0) : 0;
      height = Math.max(0, (body.scrollHeight || 0) - barHeight);
    } catch (err) {
      height = 0;
    } finally {
      body.style.width = prevWidth;
      body.style.maxWidth = prevMaxWidth;
    }
    return { height: height, printable: printableHeightPx };
  }

  function fitToOnePage() {
    var measured = measureContent();
    var zoom = fitZoomOf(measured.height, measured.printable);
    state.zoom = zoom;
    syncControls();
    applyOverride();
    writeStored();
    setNote('已按 ' + zoom + '% 缩放收进 1 页' + (zoom <= 55 ? '（已到最小 55%）' : ''));
  }

  function resetToDefault() {
    clearStored();
    state = { zoom: 100, orientation: '', margin: '', image: '' };
    syncControls();
    applyOverride();
    setNote('已恢复默认（清除本单据记住的打印设置）');
  }

  function boot() {
    detected = detectPageSetup();
    var stored = readStored();
    if (stored) {
      if (stored.zoom) state.zoom = stored.zoom;
      if (stored.orientation) state.orientation = stored.orientation;
      if (stored.margin) state.margin = stored.margin;
      if (stored.image) state.image = stored.image;
    }
    syncControls();
    applyOverride();

    var zoom = byId('i9-print-zoom');
    if (zoom) zoom.addEventListener('change', safeRun(onControlChange));
    var orient = byId('i9-print-orient');
    if (orient) orient.addEventListener('change', safeRun(onControlChange));
    var margin = byId('i9-print-margin');
    if (margin) margin.addEventListener('change', safeRun(onControlChange));
    var image = byId('i9-print-img');
    if (image) image.addEventListener('change', safeRun(onControlChange));
    var fit = byId('i9-print-fit');
    if (fit) fit.addEventListener('click', safeRun(fitToOnePage));
    var reset = byId('i9-print-reset');
    if (reset) reset.addEventListener('click', safeRun(resetToDefault));
  }

  try { boot(); } catch (err) { warn(err); }
})();
</script>`;
}

/**
 * 给「写进打印窗口」的整页 HTML 加上打印工具栏。
 *
 * - `options.docKey` 可选（向后兼容旧调用）：决定记忆命名空间 i9.printToolbar.<docKey>；
 *   旧签名不传时归一为 {@link DEFAULT_PRINT_DOC_KEY}，保证历史输出与断言不变。
 * - 工具栏只加在这一步，不进各单据 HTML 生成函数（buildSampleHtml 保持纯净）。
 */
export function withPrintToolbar(html: string, options?: PrintToolbarOptions): string {
  const key = normalizePrintDocKey(options?.docKey);
  const injected = buildPrintToolbarHtml(key) + buildPrintToolbarScript(key);
  let out = html.replace('</style>', `${PRINT_TOOLBAR_CSS}\n</style>`);
  if (!out.includes('</style>')) {
    // 单据没写 <style>（异常情况）：单独补一条，保证工具栏在屏幕上能看
    out = out.replace('</head>', `<style>${PRINT_TOOLBAR_CSS}</style></head>`);
  }
  // 覆盖样式放在 </head> 前，晚于单据自己的 <style>，@page 才能盖得住
  out = out.replace('</head>', '<style id="i9-print-override"></style></head>');
  out = out.replace(/<body([^>]*)>/, (_m, attrs) => `<body${attrs}>${injected}`);
  return out;
}

/** @deprecated 旧常量（未传 docKey 的默认工具栏）；新代码用 withPrintToolbar(html, { docKey })。 */
export const PRINT_TOOLBAR_HTML = buildPrintToolbarHtml(DEFAULT_PRINT_DOC_KEY);
