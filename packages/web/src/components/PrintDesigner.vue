<template>
  <el-dialog
    v-model="visible" title="打印排版" width="1140px" top="3vh"
    append-to-body destroy-on-close class="pd-dialog" @open="reload" @closed="cleanupDrag"
  >
    <div class="pd">
      <!-- 左：精简排版面板（免逐列输数值，选元素/改方向/调页边距即可） -->
      <div class="pd-panel">
        <div class="pd-sec">
          <label>纸张</label>
          <el-radio-group v-model="layout.paper" size="small">
            <el-radio-button value="A4">竖版 A4</el-radio-button>
            <el-radio-button value="A4L">横版 A4</el-radio-button>
          </el-radio-group>
        </div>

        <div class="pd-sec pd-sec-stack">
          <div class="pd-sec-row">
            <label>页边距</label>
            <el-radio-group :model-value="marginPreset" size="small" @update:model-value="applyMarginPreset">
              <el-radio-button :value="6">紧凑</el-radio-button>
              <el-radio-button :value="10">标准</el-radio-button>
              <el-radio-button :value="14">宽松</el-radio-button>
            </el-radio-group>
            <span class="pd-num">{{ marginMm }}mm</span>
          </div>
          <div class="pd-slider-row">
            <el-slider v-model="marginMm" :min="4" :max="20" :step="1" style="flex:1" />
          </div>
        </div>

        <div class="pd-sec">
          <label>字号</label>
          <el-slider v-model="layout.fontSize" :min="9" :max="16" :step="1" show-stops style="flex:1" />
          <span class="pd-num">{{ layout.fontSize }}px</span>
        </div>

        <div class="pd-sec">
          <label>行高</label>
          <el-slider v-model="rowPad" :min="0" :max="10" :step="1" show-stops style="flex:1" />
          <span class="pd-num">{{ rowPad }}px</span>
        </div>

        <div class="pd-sec pd-sec-stack">
          <div class="pd-sec-row">
            <label>图片</label>
            <el-radio-group :model-value="photoPreset" size="small" @update:model-value="applyPhotoPreset">
              <el-radio-button :value="120">小</el-radio-button>
              <el-radio-button :value="190">中</el-radio-button>
              <el-radio-button :value="260">大</el-radio-button>
            </el-radio-group>
            <span class="pd-num">{{ photoHeight }}px</span>
          </div>
          <div class="pd-slider-row">
            <el-slider v-model="photoHeight" :min="80" :max="360" :step="10" style="flex:1" />
          </div>
        </div>

        <!-- 列宽模式：默认按内容自动分配，拖动预览竖线自动切到手动微调，随时可一键恢复自适应 -->
        <div class="pd-fit-box">
          <div class="pd-fit-row">
            <span class="pd-fit-label">列宽模式</span>
            <el-tag :type="isAutoFit ? 'success' : 'warning'" size="small" effect="light">
              {{ isAutoFit ? '按内容自适应' : '已手动拉线' }}
            </el-tag>
          </div>
          <div class="pd-fit-desc">
            {{ isAutoFit ? '已按当前内容自动分配各列宽（空列收窄、长文加宽），也可在右侧直接拖竖线微调。' : '已按右侧拖动后的竖线宽度保存，点下方按钮可重新按内容自适应。' }}
          </div>
          <el-button
            size="small" :type="isAutoFit ? 'default' : 'primary'" :plain="!isAutoFit"
            style="width:100%;margin-top:6px" @click="applyAutoFit"
          >
            按内容自适应列宽
          </el-button>
        </div>

        <el-alert v-if="tooManyCols" type="warning" :closable="false" show-icon style="margin:6px 0">
          <template #title>
            当前勾选了 <b>{{ activeCols.length }}</b> 列，竖版会偏挤；建议改<b>横版</b>、收窄页边距或取消不需要的列。
          </template>
        </el-alert>

        <p class="pd-tip">拖动 ⠿ 调顺序，取消勾选即不打印。<b>所有宽度都不必手输数字</b>，右侧直接拉线即可。</p>

        <!-- 区块 -->
        <div class="pd-group">
          <div class="pd-group-hd">页面区块</div>
          <ul class="pd-list">
            <li
              v-for="(b, i) in layout.blocks" :key="b.key"
              draggable="true" :class="{ off: !b.on, drag: dragKey === b.key }"
              @dragstart="onDragStart('blocks', b.key)" @dragover.prevent="onDragOver('blocks', i)"
              @drop.prevent="onDrop" @dragend="dragKey = ''"
            >
              <span class="grip">⠿</span>
              <el-checkbox v-model="b.on">{{ blockLabel(b.key) }}</el-checkbox>
            </li>
          </ul>
        </div>

        <!-- 基本信息字段 -->
        <div class="pd-group">
          <div class="pd-group-hd">
            基本信息 · 字段
            <span class="pd-count">{{ metaOn.length }}/{{ ALL_META.length }}</span>
          </div>
          <ul class="pd-list">
            <li
              v-for="(k, i) in metaOrder" :key="k"
              draggable="true" :class="{ off: !metaSet.has(k), drag: dragKey === k }"
              @dragstart="onDragStart('meta', k)" @dragover.prevent="onDragOver('meta', i)"
              @drop.prevent="onDrop" @dragend="dragKey = ''"
            >
              <span class="grip">⠿</span>
              <el-checkbox :model-value="metaSet.has(k)" @change="(v: any) => toggle('meta', k, v)">
                {{ metaLabel(k) }}
              </el-checkbox>
            </li>
          </ul>
        </div>

        <!-- 材料明细列（不再堆砌每列数字输入框） -->
        <div class="pd-group">
          <div class="pd-group-hd">
            材料明细 · 列
            <span class="pd-count">{{ layout.matCols.length }}/{{ ALL_COLS.length }}</span>
          </div>
          <ul class="pd-list">
            <li
              v-for="(k, i) in colOrder" :key="k"
              draggable="true" :class="{ off: !colSet.has(k), drag: dragKey === k }"
              @dragstart="onDragStart('cols', k)" @dragover.prevent="onDragOver('cols', i)"
              @drop.prevent="onDrop" @dragend="dragKey = ''"
            >
              <span class="grip">⠿</span>
              <el-checkbox :model-value="colSet.has(k)" @change="(v: any) => toggle('cols', k, v)">
                {{ colLabel(k) }}
              </el-checkbox>
            </li>
          </ul>
        </div>
      </div>

      <!-- 右：实时纸张预览（1:1 A4 宽度与真实页边距，支持直接拉竖线调列宽、拉虚线调页边距） -->
      <div class="pd-preview">
        <div class="pd-preview-hd">
          <div class="pd-preview-title">
            <span>实时预览</span>
            <span class="pd-meta-pill">{{ layout.paper === 'A4L' ? 'A4 横版' : 'A4 竖版' }} · 页边距 {{ marginMm }}mm</span>
          </div>
          <div class="pd-preview-actions">
            <span class="pd-hint">拖表格竖线调列宽 · 拖左右虚线调边距 · 拖图片右下角调大小</span>
            <el-button size="small" plain @click="applyAutoFit">按内容自适应</el-button>
          </div>
        </div>
        <div class="pd-paper-wrap" tabindex="0" role="region" aria-label="打印预览，可横向滚动">
          <iframe
            ref="frame"
            title="样衣打印预览"
            class="pd-paper"
            :class="{ land: layout.paper === 'A4L' }"
            :srcdoc="html"
            @load="onFrameLoad"
          />
        </div>
      </div>
    </div>

    <template #footer>
      <div class="pd-footer">
        <el-button link @click="restoreDefault">恢复默认</el-button>
        <span class="pd-foot-tip">排版偏好仅保存在当前浏览器</span>
        <el-button @click="visible = false">取消</el-button>
        <el-button type="primary" :icon="Printer" @click="confirm">保存并打印</el-button>
      </div>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref, computed, reactive, watch, onBeforeUnmount } from 'vue';
import { ElMessageBox } from 'element-plus';
import { Printer } from '@element-plus/icons-vue';
import {
  SAMPLE_BLOCKS, SAMPLE_META_FIELDS, SAMPLE_MAT_COLS,
  DEFAULT_SAMPLE_LAYOUT, buildSampleHtml, resolveMatCols, expandColorCols,
  printableWidthPx, resolveMarginMm, resolvePhotoHeight,
} from '@/utils/samplePrint';
import { loadLayout, saveLayout, resetLayout, hasSavedLayout, type PrintLayout } from '@/utils/printLayout';
import { printToolbarStorageKey } from '@/utils/printToolbar';

const props = withDefaults(defineProps<{ docKey?: string }>(), { docKey: 'sample' });
const emit = defineEmits<{ (e: 'print', layout: PrintLayout): void }>();

const ALL_META = SAMPLE_META_FIELDS;
const ALL_COLS = SAMPLE_MAT_COLS;
const blockLabel = (k: string) => SAMPLE_BLOCKS.find((b) => b.key === k)?.label ?? k;
const metaLabel = (k: string) => ALL_META.find((f) => f.key === k)?.label ?? k;
const colLabel = (k: string) => ALL_COLS.find((c) => c.key === k)?.label ?? k;

const visible = ref(false);
const detail = ref<any>({});
const frame = ref<HTMLIFrameElement | null>(null);
const layout = reactive<PrintLayout>({
  ...DEFAULT_SAMPLE_LAYOUT,
  marginMm: 10,
  autoFitCols: true,
  blocks: [],
  metaFields: [],
  matCols: [],
  colWidths: {},
});

// 勾选与顺序分开存：取消勾选再勾回来，位置不会跳走。
const metaOrder = ref<string[]>([]);
const colOrder = ref<string[]>([]);
const metaSet = computed(() => new Set(layout.metaFields));
const colSet = computed(() => new Set(layout.matCols));
const metaOn = computed(() => layout.metaFields);

const rowPad = computed({
  get: () => (Number.isFinite(Number(layout.rowPad)) ? Number(layout.rowPad) : 4),
  set: (v: number) => { layout.rowPad = v; },
});

const marginMm = computed({
  get: () => resolveMarginMm(layout.marginMm),
  set: (v: number) => { layout.marginMm = Math.max(4, Math.min(20, Math.round(Number(v) || 10))); },
});
const marginPreset = computed(() => ([6, 10, 14].includes(marginMm.value) ? marginMm.value : -1));
function applyMarginPreset(mm: string | number | boolean | undefined) {
  const n = Number(mm);
  if (Number.isFinite(n) && n >= 4 && n <= 20) marginMm.value = n;
}

const photoHeight = computed({
  get: () => resolvePhotoHeight(layout.photoHeight),
  set: (v: number) => { layout.photoHeight = Math.max(80, Math.min(360, Math.round(Number(v) || 190))); },
});
const photoPreset = computed(() => ([120, 190, 260].includes(photoHeight.value) ? photoHeight.value : -1));
function applyPhotoPreset(px: string | number | boolean | undefined) {
  const n = Number(px);
  if (Number.isFinite(n) && n >= 80 && n <= 360) photoHeight.value = n;
}

const isAutoFit = computed(() => layout.autoFitCols === true);
const activeCols = computed(() => expandColorCols(resolveMatCols(layout.matCols), detail.value?.materials ?? []));
const paperInnerPx = computed(() => printableWidthPx(layout.paper, marginMm.value));
const tooManyCols = computed(() => activeCols.value.length * 42 > paperInnerPx.value);

function applyAutoFit() {
  layout.autoFitCols = true;
  layout.colWidths = {};
}

function reload() {
  const saved = hasSavedLayout(props.docKey);
  const l = loadLayout(props.docKey, DEFAULT_SAMPLE_LAYOUT);
  // 首次打开或旧存档未手调列宽时，默认开启按内容自适应 + 标准 10mm 页边距，开箱即整齐
  if (!saved) {
    l.autoFitCols = true;
    l.marginMm = 10;
  } else {
    const hasCustomWidths = !!(l.colWidths && Object.keys(l.colWidths).length);
    if (l.autoFitCols === undefined) l.autoFitCols = !hasCustomWidths;
    if (l.marginMm === undefined) l.marginMm = 14;
  }
  Object.assign(layout, l);
  const rest = <T extends { key: string }>(all: T[], on: string[]) =>
    [...on.filter((k) => all.some((x) => x.key === k)), ...all.map((x) => x.key).filter((k) => !on.includes(k))];
  metaOrder.value = rest(ALL_META, l.metaFields);
  colOrder.value = rest(ALL_COLS, l.matCols);
}

function toggle(kind: 'meta' | 'cols', key: string, v: boolean) {
  const order = kind === 'meta' ? metaOrder.value : colOrder.value;
  const cur = new Set(kind === 'meta' ? layout.metaFields : layout.matCols);
  if (v) cur.add(key); else cur.delete(key);
  const next = order.filter((k) => cur.has(k));
  if (kind === 'meta') layout.metaFields = next; else layout.matCols = next;
}

// ── 左侧元素拖拽排序 ─────────────────────────────────────────────────
const dragKey = ref('');
const dragKind = ref<'blocks' | 'meta' | 'cols' | ''>('');
function onDragStart(kind: 'blocks' | 'meta' | 'cols', key: string) {
  dragKind.value = kind; dragKey.value = key;
}
function onDragOver(kind: 'blocks' | 'meta' | 'cols', overIdx: number) {
  if (dragKind.value !== kind || !dragKey.value) return;
  if (kind === 'blocks') {
    const arr = layout.blocks;
    const from = arr.findIndex((b) => b.key === dragKey.value);
    if (from < 0 || from === overIdx) return;
    const [it] = arr.splice(from, 1);
    arr.splice(overIdx, 0, it);
    return;
  }
  const orderRef = kind === 'meta' ? metaOrder : colOrder;
  const arr = [...orderRef.value];
  const from = arr.indexOf(dragKey.value);
  if (from < 0 || from === overIdx) return;
  arr.splice(overIdx, 0, ...arr.splice(from, 1));
  orderRef.value = arr;
  const cur = new Set(kind === 'meta' ? layout.metaFields : layout.matCols);
  const next = arr.filter((k) => cur.has(k));
  if (kind === 'meta') layout.metaFields = next; else layout.matCols = next;
}
function onDrop() { dragKey.value = ''; dragKind.value = ''; }

// ── 预览：和真打印用同一个生成器，交互拉线仅在预览 iframe 内注入 ──────
const html = ref('');
let timer: any = null;
let skipNextRebuild = false;

watch(() => [JSON.stringify(layout), detail.value], () => {
  if (skipNextRebuild) {
    skipNextRebuild = false;
    return;
  }
  clearTimeout(timer);
  timer = setTimeout(() => { html.value = buildSampleHtml(detail.value, layout, false); }, 60);
}, { deep: true, immediate: true });

// ── 预览纸张交互：直接拖表格竖线调列宽 + 拖左右虚线调页边距 ──────────────
let activeCleanup: (() => void) | null = null;
function cleanupDrag() {
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }
}
onBeforeUnmount(() => {
  clearTimeout(timer);
  cleanupDrag();
});

function findMaterialTable(doc: Document): HTMLTableElement | null {
  const headings = Array.from(doc.querySelectorAll('h3'));
  for (const h of headings) {
    if (h.textContent?.trim() === '材料明细') {
      let el = h.nextElementSibling;
      while (el) {
        if (el.tagName === 'TABLE') return el as HTMLTableElement;
        if (el.classList.contains('pd-tbl-wrap')) {
          const inner = el.querySelector('table');
          if (inner) return inner as HTMLTableElement;
        }
        el = el.nextElementSibling;
      }
    }
  }
  return null;
}

function onFrameLoad() {
  cleanupDrag();
  const iframe = frame.value;
  const doc = iframe?.contentDocument;
  const win = iframe?.contentWindow;
  if (!doc || !win || !doc.body) return;

  const mm = marginMm.value;
  const land = layout.paper === 'A4L';
  const pxPerMm = 96 / 25.4;

  // 注入预览专用样式：按真实 A4 纸张边距排布（1:1 所见即所得），并在表线/边距线提供悬停反馈
  doc.querySelector('style[data-pd-preview]')?.remove();
  const style = doc.createElement('style');
  style.setAttribute('data-pd-preview', '1');
  style.textContent = `
    html { background: #fff; }
    body {
      max-width: none !important;
      margin: 0 !important;
      padding: ${mm}mm !important;
      min-height: ${land ? 794 : 1123}px;
      position: relative;
      user-select: auto;
    }
    body.pd-dragging, body.pd-dragging * { user-select: none !important; }
    .pd-margin-guide {
      position: absolute; top: 0; bottom: 0; width: 11px; margin-left: -5px;
      cursor: ew-resize; z-index: 20;
    }
    .pd-margin-guide::after {
      content: ""; position: absolute; top: 0; bottom: 0; left: 5px; width: 0;
      border-left: 1px dashed rgba(148, 163, 184, 0.72);
      transition: border-color 0.12s, border-width 0.12s;
    }
    .pd-margin-guide:hover::after, .pd-margin-guide.active::after {
      border-left: 2px solid #1E3A5F;
    }
    .pd-tbl-wrap { position: relative; width: 100%; }
    .pd-col-handle {
      position: absolute; top: 0; bottom: 0; width: 11px; margin-left: -5px;
      cursor: col-resize; z-index: 15;
    }
    .pd-col-handle::after {
      content: ""; position: absolute; top: 0; bottom: 0; left: 5px; width: 2px;
      background: transparent; transition: background 0.12s;
    }
    .pd-col-handle:hover::after, .pd-col-handle.active::after {
      background: #1E3A5F;
    }
    .pd-photo-wrap {
      position: relative; display: inline-flex; line-height: 0; border-radius: 4px;
    }
    .pd-photo-wrap:hover, .pd-photo-wrap.active {
      outline: 2px dashed rgba(30, 58, 95, 0.72); outline-offset: 2px;
    }
    .pd-photo-grip {
      position: absolute; right: -5px; bottom: -5px; width: 16px; height: 16px;
      border-radius: 50%; background: #D17A40; color: #fff; border: 2px solid #fff;
      box-shadow: 0 1px 4px rgba(15, 23, 42, 0.3); cursor: nwse-resize; z-index: 18;
      display: flex; align-items: center; justify-content: center;
      font-size: 9px; line-height: 1; opacity: 0.72; transition: opacity 0.12s, transform 0.12s;
    }
    .pd-photo-wrap:hover .pd-photo-grip, .pd-photo-wrap.active .pd-photo-grip {
      opacity: 1; transform: scale(1.1);
    }
    .pd-page-line {
      position: absolute; left: 0; right: 0; height: 0;
      border-top: 1px dashed rgba(217, 119, 6, 0.55); pointer-events: none; z-index: 10;
    }
    .pd-page-line span {
      position: absolute; right: 6px; top: -16px; font-size: 10px;
      color: #b45309; background: rgba(255, 251, 235, 0.92); padding: 0 5px; border-radius: 3px;
    }
    .pd-drag-badge {
      position: fixed; z-index: 99; pointer-events: none; display: none;
      padding: 3px 8px; border-radius: 4px; background: #1e3a5f; color: #fff;
      font-size: 11px; font-weight: 600; white-space: nowrap;
      box-shadow: 0 2px 8px rgba(15, 23, 42, 0.22);
    }
  `;
  doc.head.appendChild(style);

  const badge = doc.createElement('div');
  badge.className = 'pd-drag-badge';
  doc.body.appendChild(badge);
  const showBadge = (text: string, x: number, y: number) => {
    badge.textContent = text;
    badge.style.display = 'block';
    const maxX = Math.max(8, doc.documentElement.clientWidth - 180);
    badge.style.left = `${Math.max(8, Math.min(maxX, x + 12))}px`;
    badge.style.top = `${Math.max(8, y - 28)}px`;
  };
  const hideBadge = () => { badge.style.display = 'none'; };

  // ── 1) 左右页边距虚线拖拽 ──────────────────────────────────────────
  const leftGuide = doc.createElement('div');
  leftGuide.className = 'pd-margin-guide';
  leftGuide.title = '左右拖动可调整页边距';
  const rightGuide = doc.createElement('div');
  rightGuide.className = 'pd-margin-guide';
  rightGuide.title = '左右拖动可调整页边距';
  doc.body.appendChild(leftGuide);
  doc.body.appendChild(rightGuide);

  const syncFrameHeight = () => {
    const minH = land ? 794 : 1123;
    const contentH = doc.body?.scrollHeight ?? minH;
    iframe.style.height = `${Math.max(minH, contentH + 8)}px`;
  };
  syncFrameHeight();
  // 第 1 页底边参考线（扣除底边距的真实可打印底边，仅预览提示，不进入真实打印）
  const pageLine = doc.createElement('div');
  pageLine.className = 'pd-page-line';
  pageLine.innerHTML = '<span>第 1 页可打印底边（超出将换到第 2 页）</span>';
  doc.body.appendChild(pageLine);
  const placePageLine = (curMm: number) => {
    pageLine.style.top = `${(land ? 210 : 297) - curMm}mm`;
  };
  placePageLine(mm);
  // 图片异步加载完后同步纸张高度，避免出现双滚动条
  for (const img of Array.from(doc.querySelectorAll('img'))) {
    img.addEventListener('load', syncFrameHeight, { once: true });
  }
  const placeMarginGuides = (curMm: number) => {
    leftGuide.style.left = `${curMm}mm`;
    rightGuide.style.left = `calc(100% - ${curMm}mm)`;
    placePageLine(curMm);
  };
  placeMarginGuides(mm);

  const startMarginDrag = (side: 'left' | 'right', downEvt: MouseEvent) => {
    downEvt.preventDefault();
    cleanupDrag();
    const startScreenX = downEvt.screenX;
    const startClientX = downEvt.clientX;
    const startMm = marginMm.value;
    let curMm = startMm;
    const guideEl = side === 'left' ? leftGuide : rightGuide;
    guideEl.classList.add('active');
    doc.body.classList.add('pd-dragging');

    const onMove = (ev: MouseEvent) => {
      const dxPx = (ev.screenX || startScreenX) ? (ev.screenX - startScreenX) : (ev.clientX - startClientX);
      const deltaMm = (side === 'left' ? dxPx : -dxPx) / pxPerMm;
      curMm = Math.max(4, Math.min(20, Math.round(startMm + deltaMm)));
      doc.body.style.setProperty('padding', `${curMm}mm`, 'important');
      placeMarginGuides(curMm);
      showBadge(`页边距 ${curMm}mm`, side === 'left' ? curMm * pxPerMm : doc.body.clientWidth - curMm * pxPerMm - 80, Math.max(36, downEvt.clientY));
    };
    const onUp = () => {
      guideEl.classList.remove('active');
      doc.body.classList.remove('pd-dragging');
      hideBadge();
      cleanupDrag();
      if (curMm !== marginMm.value) {
        marginMm.value = curMm; // 触发正常重算（自适应模式同步铺满新纸宽）
      }
    };
    win.addEventListener('mousemove', onMove);
    win.addEventListener('mouseup', onUp);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    activeCleanup = () => {
      win.removeEventListener('mousemove', onMove);
      win.removeEventListener('mouseup', onUp);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  };
  leftGuide.addEventListener('mousedown', (e) => startMarginDrag('left', e));
  rightGuide.addEventListener('mousedown', (e) => startMarginDrag('right', e));

  // ── 2) 样衣照片直接拖右下角缩放（所有照片同步缩放，零闪烁） ──────────
  const photoImgs = Array.from(doc.querySelectorAll('.photos img')) as HTMLImageElement[];
  if (photoImgs.length) {
    const applyLivePhotoHeight = (h: number) => {
      for (const im of photoImgs) {
        im.style.height = `${h}px`;
        im.style.width = 'auto';
        im.style.maxWidth = '100%';
        im.style.maxHeight = `${h}px`;
        im.style.objectFit = 'contain';
      }
      syncFrameHeight();
    };
    for (const img of photoImgs) {
      const pWrap = doc.createElement('span');
      pWrap.className = 'pd-photo-wrap';
      img.parentNode?.insertBefore(pWrap, img);
      pWrap.appendChild(img);

      const grip = doc.createElement('span');
      grip.className = 'pd-photo-grip';
      grip.title = '拖动右下角调整样衣图片大小';
      grip.innerHTML = '<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2.5 2.5L7.5 7.5M7.5 4.2V7.5H4.2"/></svg>';
      pWrap.appendChild(grip);

      grip.addEventListener('mousedown', (downEvt: MouseEvent) => {
        downEvt.preventDefault();
        downEvt.stopPropagation();
        cleanupDrag();
        const startScreenX = downEvt.screenX;
        const startScreenY = downEvt.screenY;
        const startClientX = downEvt.clientX;
        const startClientY = downEvt.clientY;
        const startH = Math.max(80, Math.min(360, Math.round(img.getBoundingClientRect().height || photoHeight.value)));
        let curH = startH;
        pWrap.classList.add('active');
        doc.body.classList.add('pd-dragging');

        const onMove = (ev: MouseEvent) => {
          const dx = (ev.screenX || startScreenX) ? (ev.screenX - startScreenX) : (ev.clientX - startClientX);
          const dy = (ev.screenY || startScreenY) ? (ev.screenY - startScreenY) : (ev.clientY - startClientY);
          // 无论横向还是纵向拖角，都按较明显的拖拽方向平滑放大/缩小
          const delta = Math.abs(dy) >= Math.abs(dx) ? dy : dx * 0.8;
          curH = Math.max(80, Math.min(360, Math.round(startH + delta)));
          applyLivePhotoHeight(curH);
          const rect = pWrap.getBoundingClientRect();
          showBadge(`图片高度 ${curH}px`, rect.right - 90, Math.max(36, rect.bottom));
        };
        const onUp = () => {
          pWrap.classList.remove('active');
          doc.body.classList.remove('pd-dragging');
          hideBadge();
          cleanupDrag();
          const beforeSnap = JSON.stringify(layout);
          layout.photoHeight = curH;
          if (JSON.stringify(layout) !== beforeSnap) {
            skipNextRebuild = true;
          }
          syncFrameHeight();
        };
        win.addEventListener('mousemove', onMove);
        win.addEventListener('mouseup', onUp);
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
        activeCleanup = () => {
          win.removeEventListener('mousemove', onMove);
          win.removeEventListener('mouseup', onUp);
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
        };
      });
    }
  }

  // ── 3) 材料明细表列竖线直接拖拽调宽 ────────────────────────────────
  const table = findMaterialTable(doc);
  if (!table) return;
  const ths = Array.from(table.querySelectorAll('thead th')) as HTMLTableCellElement[];
  const cols = activeCols.value;
  if (ths.length < 2 || ths.length !== cols.length) return;

  const wrap = doc.createElement('div');
  wrap.className = 'pd-tbl-wrap';
  table.parentNode?.insertBefore(wrap, table);
  wrap.appendChild(table);

  const handles: HTMLDivElement[] = [];
  const syncHandlePositions = () => {
    for (let i = 0; i < handles.length; i++) {
      const th = ths[i];
      handles[i].style.left = `${th.offsetLeft + th.offsetWidth}px`;
    }
  };

  for (let i = 0; i < ths.length - 1; i++) {
    const h = doc.createElement('div');
    h.className = 'pd-col-handle';
    h.title = `拖动调整「${cols[i].label}」与「${cols[i + 1].label}」列宽`;
    h.addEventListener('mousedown', (downEvt: MouseEvent) => {
      downEvt.preventDefault();
      cleanupDrag();
      const origWidths = ths.map((th) => th.getBoundingClientRect().width);
      // 拖动前先锁住所有列当前实测宽，避免拖一根线时其他列跟着乱跳
      ths.forEach((th, idx) => { th.style.width = `${Math.round(origWidths[idx])}px`; });

      const startScreenX = downEvt.screenX;
      const startClientX = downEvt.clientX;
      const minW = 24;
      h.classList.add('active');
      doc.body.classList.add('pd-dragging');

      const onMove = (ev: MouseEvent) => {
        const rawDx = (ev.screenX || startScreenX) ? (ev.screenX - startScreenX) : (ev.clientX - startClientX);
        // 支持跨窄列平滑借宽：先与紧邻列交换，若紧邻列已到最小宽，则继续向同侧后续列顺延借宽，总宽始终锁死不超纸
        const next = origWidths.map((w) => Math.round(w));
        if (rawDx > 0) {
          let need = Math.round(rawDx);
          let taken = 0;
          for (let k = i + 1; k < next.length && need > 0; k++) {
            const avail = Math.max(0, next[k] - minW);
            const cut = Math.min(avail, need);
            next[k] -= cut;
            need -= cut;
            taken += cut;
          }
          next[i] += taken;
        } else if (rawDx < 0) {
          let need = Math.round(-rawDx);
          let taken = 0;
          for (let k = i; k >= 0 && need > 0; k--) {
            const avail = Math.max(0, next[k] - minW);
            const cut = Math.min(avail, need);
            next[k] -= cut;
            need -= cut;
            taken += cut;
          }
          next[i + 1] += taken;
        }
        for (let k = 0; k < ths.length; k++) {
          ths[k].style.width = `${next[k]}px`;
        }
        syncHandlePositions();
        showBadge(
          `${cols[i].label} ${next[i]}px  |  ${cols[i + 1].label} ${next[i + 1]}px`,
          table.getBoundingClientRect().left + ths[i].offsetLeft + ths[i].offsetWidth,
          Math.max(36, downEvt.clientY),
        );
      };

      const onUp = () => {
        h.classList.remove('active');
        doc.body.classList.remove('pd-dragging');
        hideBadge();
        cleanupDrag();
        // 将全部列的当前实测宽度写回 layout.colWidths（不重刷 iframe，零闪烁）
        const nextWidths: Record<string, number> = { ...(layout.colWidths ?? {}) };
        const rendered = ths.map((th) => Math.max(minW, Math.round(th.getBoundingClientRect().width)));
        const maxPx = paperInnerPx.value;
        const sumRendered = rendered.reduce((a, b) => a + b, 0);
        if (sumRendered > maxPx) {
          const scale = maxPx / sumRendered;
          for (let k = 0; k < rendered.length; k++) rendered[k] = Math.max(minW, Math.floor(rendered[k] * scale));
        }
        cols.forEach((c, idx) => { nextWidths[c.key] = rendered[idx]; });
        const beforeSnap = JSON.stringify(layout);
        layout.autoFitCols = false;
        layout.colWidths = nextWidths;
        if (JSON.stringify(layout) !== beforeSnap) {
          skipNextRebuild = true;
        }
        syncFrameHeight();
      };

      win.addEventListener('mousemove', onMove);
      win.addEventListener('mouseup', onUp);
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      activeCleanup = () => {
        win.removeEventListener('mousemove', onMove);
        win.removeEventListener('mouseup', onUp);
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
    });
    wrap.appendChild(h);
    handles.push(h);
  }
  syncHandlePositions();
}

async function restoreDefault() {
  try {
    await ElMessageBox.confirm('确定恢复默认排版设置吗。当前自定义列宽与顺序将被清除。', '恢复默认', {
      type: 'warning', confirmButtonText: '恢复默认', cancelButtonText: '取消',
    });
  } catch { return; }
  resetLayout(props.docKey);
  reload();
}

function confirm() {
  const plain: PrintLayout = JSON.parse(JSON.stringify(layout));
  saveLayout(props.docKey, plain);
  // 清除打印窗口工具栏里过期的方向/页边距记忆（保留缩放与图片高度），确保本次在排版台设好的纸张与页边距立即生效
  try {
    const tbKey = printToolbarStorageKey(props.docKey);
    const raw = localStorage.getItem(tbKey);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        delete parsed.orientation;
        delete parsed.margin;
        delete parsed.image;
        localStorage.setItem(tbKey, JSON.stringify(parsed));
      }
    }
  } catch { /* 隐私模式忽略 */ }
  visible.value = false;
  emit('print', plain);
}

defineExpose({
  open: (d: any) => { detail.value = d ?? {}; visible.value = true; },
});
</script>

<style scoped>
.pd { display: flex; gap: 14px; height: min(68dvh, 640px); }
.pd-panel { width: 276px; flex: none; overflow: auto; padding-right: 6px; }
.pd-sec { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; font-size: 13px; }
.pd-sec > label, .pd-sec-row > label { width: 42px; flex: none; color: var(--el-text-color-regular); }
.pd-sec-stack { flex-direction: column; align-items: stretch; gap: 4px; }
.pd-sec-row { display: flex; align-items: center; gap: 6px; }
.pd-slider-row { display: flex; align-items: center; padding-left: 48px; padding-right: 4px; }
.pd-num { font-size: 12px; color: var(--el-text-color-secondary); min-width: 34px; text-align: right; font-variant-numeric: tabular-nums; }
.pd-fit-box {
  margin: 8px 0 10px;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--el-fill-color-lighter);
  border: 1px solid var(--el-border-color-lighter);
}
.pd-fit-row { display: flex; align-items: center; justify-content: space-between; font-size: 12px; font-weight: 600; color: var(--el-text-color-primary); }
.pd-fit-desc { font-size: 11.5px; color: var(--el-text-color-secondary); line-height: 1.5; margin-top: 4px; }
.pd-tip { font-size: 12px; color: var(--el-text-color-secondary); line-height: 1.6; margin: 6px 0 10px; }
.pd-group { margin-bottom: 12px; }
.pd-group-hd { font-size: 12px; font-weight: 600; color: var(--el-text-color-regular); margin-bottom: 4px; display: flex; justify-content: space-between; }
.pd-count { font-weight: 400; color: var(--gray-5); }
.pd-list { list-style: none; margin: 0; padding: 0; border: 1px solid var(--el-border-color-lighter); border-radius: 4px; }
.pd-list li { display: flex; align-items: center; gap: 6px; padding: 2px 8px; border-bottom: 1px solid var(--el-border-color-lighter); cursor: grab; }
.pd-list li:last-child { border-bottom: 0; }
.pd-list li.off { opacity: .45; }
.pd-list li.drag { background: var(--el-color-primary-light-9); }
.grip { color: var(--el-text-color-placeholder); font-size: 12px; user-select: none; }

.pd-preview { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.pd-preview-hd {
  display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
  font-size: 12px; font-weight: 600; margin-bottom: 6px;
}
.pd-preview-title { display: flex; align-items: center; gap: 8px; }
.pd-meta-pill {
  font-weight: 500; font-size: 11.5px; color: var(--el-color-primary);
  background: var(--el-color-primary-light-9); border-radius: 999px; padding: 1px 8px;
}
.pd-preview-actions { display: flex; align-items: center; gap: 8px; }
.pd-hint { font-weight: 400; color: var(--el-text-color-secondary); }
.pd-paper-wrap { flex: 1; overflow: auto; background: var(--el-fill-color-light); padding: 12px; border-radius: 6px; }
/* A4 在 96dpi 下 794px 宽；横版 1123px。配合 iframe 内真实 padding(mm)，所见即所得 */
.pd-paper { width: 794px; min-height: 1123px; border: 0; background: #fff; box-shadow: 0 2px 10px rgba(0,0,0,.12); display: block; margin: 0 auto; }
.pd-paper.land { width: 1123px; min-height: 794px; }
.pd-foot-tip { font-size: 12px; color: var(--gray-5); margin-right: auto; margin-left: 10px; }
.pd-footer { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.pd-footer > .el-button { margin-inline-start: 0; }
@media (max-width: 700px) {
  .pd {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr) minmax(0, 1fr);
    height: clamp(300px, 60dvh, 580px);
    gap: 12px;
  }
  .pd-panel { width: auto; min-height: 0; padding-right: 0; }
  .pd-preview { min-height: 0; }
  .pd-foot-tip { order: 1; flex-basis: 100%; margin: 0; text-align: start; }
  .pd-footer > .el-button:first-child { margin-right: auto; }
}
</style>
