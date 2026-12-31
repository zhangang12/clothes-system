<template>
  <el-dialog
    v-model="visible"
    :title="title"
    :width="dialogWidth"
    :fullscreen="isFullscreen"
    :top="isFullscreen ? '0' : '3vh'"
    append-to-body
    destroy-on-close
    class="fp-dialog"
    @closed="resetView"
  >
    <template #header="{ titleId, titleClass }">
      <div class="fp-header">
        <span :id="titleId" :class="titleClass" class="fp-title">{{ title }}</span>
        <!-- 图片清晰查看工具栏：默认按宽度铺满清晰展示，支持 1:1 原图、缩放、旋转、全屏，方便直接截图 -->
        <div v-if="kind === 'image' && url && !failure" class="fp-toolbar">
          <el-button-group size="small">
            <el-button :type="viewMode === 'fit-width' ? 'primary' : 'default'" @click="setMode('fit-width')">适宽清晰</el-button>
            <el-button :type="viewMode === 'fit-page' ? 'primary' : 'default'" @click="setMode('fit-page')">整图适配</el-button>
            <el-button :type="viewMode === 'actual' ? 'primary' : 'default'" @click="setMode('actual')">1:1 原图</el-button>
          </el-button-group>
          <el-button-group size="small">
            <el-button :disabled="zoom <= 25" title="缩小" @click="stepZoom(-20)">−</el-button>
            <el-button class="fp-zoom-readout" title="重置为适宽清晰" @click="setMode('fit-width')">{{ zoomLabel }}</el-button>
            <el-button :disabled="zoom >= 300" title="放大" @click="stepZoom(20)">+</el-button>
          </el-button-group>
          <el-button size="small" :icon="RefreshRight" title="顺时针旋转 90°" @click="rotate">旋转</el-button>
          <el-button size="small" :icon="FullScreen" @click="isFullscreen = !isFullscreen">{{ isFullscreen ? '退出全屏' : '全屏' }}</el-button>
        </div>
        <div v-else-if="kind === 'pdf' && url && !failure" class="fp-toolbar">
          <el-button size="small" :icon="FullScreen" @click="isFullscreen = !isFullscreen">{{ isFullscreen ? '退出全屏' : '全屏' }}</el-button>
        </div>
      </div>
    </template>

    <div
      ref="bodyRef"
      v-loading="loading"
      class="fp-body"
      :class="{
        'fp-body--sheet': kind === 'sheet',
        'fp-body--image': kind === 'image' && !failure,
        'fp-body--full': isFullscreen,
      }"
      @wheel="onWheel"
    >
      <div v-if="failure" class="fp-failure" role="status">
        <span>{{ failure }}</span>
        <el-button @click="reload">重新加载</el-button>
      </div>
      <div
        v-else-if="kind === 'image' && url"
        class="fp-img-stage"
        :class="{
          'fp-img-stage--page': viewMode === 'fit-page',
          'fp-img-stage--free': viewMode === 'actual' || viewMode === 'custom',
        }"
      >
        <img
          :key="url"
          :src="url"
          :alt="fileName || title"
          class="fp-img"
          :class="{
            'fp-img--page': viewMode === 'fit-page',
            'fp-img--actual': viewMode === 'actual',
          }"
          :style="imgStyle"
          title="双击切换适宽清晰与 1:1 原图，Ctrl/⌘ 加滚轮可缩放"
          @load="onImgLoad"
          @dblclick="toggleActual"
          @error="failure = '图片读取失败。请重新加载，或下载文件查看。'"
        />
      </div>
      <!-- PDF 用 iframe 内嵌：浏览器自带阅读器渲染，不触发下载。
           不用 <embed>/<object>：部分国产浏览器对它们的处理仍是「下载」 -->
      <iframe v-else-if="kind === 'pdf' && url" :src="url" class="fp-frame" :class="{ 'fp-frame--full': isFullscreen }" title="预览" />
      <!-- Excel：取回解析成表格（多工作表分页签，超大表截断），与 FileUpload 的附件预览同一套 -->
      <div v-else-if="kind === 'sheet'" class="fp-sheet">
        <el-tabs v-if="sheets.length > 1" v-model="activeSheet">
          <el-tab-pane v-for="(s, i) in sheets" :key="i" :label="s.name" :name="String(i)" />
        </el-tabs>
        <div v-if="curSheet" class="fp-sheet-scroll">
          <table v-fit-table class="fp-table">
            <tbody>
              <tr v-for="(row, ri) in curSheet.rows" :key="ri">
                <td v-for="(cell, ci) in row" :key="ci" :class="{ head: ri === 0 }" :title="String(cell ?? '')">{{ cell }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-if="curSheet?.truncated" class="fp-sheet-tip">表格较大，仅预览前 200 行；完整内容请下载。</p>
      </div>
      <el-empty v-else-if="!loading" :description="emptyText" />
    </div>
    <template #footer>
      <div class="fp-actions">
        <span v-if="kind === 'image' && naturalW > 0" class="fp-meta-tip">
          原图 {{ naturalW }} × {{ naturalH }} · 双击可切换 1:1 原图，方便直接截图
        </span>
        <el-link v-if="(kind === 'pdf' || kind === 'image') && url" :href="url" target="_blank" rel="noopener" type="primary">新窗口打开</el-link>
        <el-button @click="visible = false">关闭</el-button>
        <el-button type="primary" :icon="Download" :loading="downloading" :disabled="!url" @click="download">下载</el-button>
      </div>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { vFitTable } from '@/utils/tableFit';
import { ref, computed, nextTick, watch, onBeforeUnmount } from 'vue';
import { Download, FullScreen, RefreshRight } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { signedUrl } from '@/utils/secureFile';
import { parseXlsx, type SheetData } from '@/utils/sheetPreview';
import { fileNameOf, kindOf, extOf, type PreviewKind } from '@/utils/filePreview';

/**
 * 应用内文件预览（2026-08-10 King：「供应商上传的发票 能不能直接点开，不要下载？」）
 * 2026-12-28 清晰度优化：银行回单/电子发票多为高分辨率 A4 竖图（如 1653×1522），
 * 原先限制 max-height:74vh + 880px 窄窗会把回单压到不足 40% 宽、文字糊成一片。
 * 现放宽预览窗至 1180px，默认「适宽清晰」（按容器宽展示、顶部对齐、不放大糊图），
 * 并提供「1:1 原图 / 整图适配 / 缩放 / 旋转 / 全屏」，免下载即可直接清晰截图发给客户或供应商。
 */
type ImageViewMode = 'fit-width' | 'fit-page' | 'actual' | 'custom';

const visible = ref(false);
const url = ref('');
const name = ref('');      // 弹窗标题（调用方给的业务标题，如「付款水单」）
const fileName = ref('');  // 真实文件名（从 URL 解出，判类型、下载命名用）
const loading = ref(false);
const downloading = ref(false);
const sheets = ref<SheetData[]>([]);
const failure = ref('');
const bodyRef = ref<HTMLElement | null>(null);
let source = '';
let serverSigned = false;
const activeSheet = ref('0');
const curSheet = computed(() => sheets.value[Number(activeSheet.value)] ?? null);
let seq = 0; // 连点两个附件时只认最后一次

// ── 图片清晰查看状态 ─────────────────────────────────────────────────
const viewMode = ref<ImageViewMode>('fit-width');
const zoom = ref(100);
const rotateDeg = ref(0);
const isFullscreen = ref(false);
const naturalW = ref(0);
const naturalH = ref(0);

const title = computed(() => name.value || fileName.value || '文件预览');
const kind = computed<PreviewKind>(() => kindOf(fileName.value));
const extLabel = computed(() => extOf(fileName.value) || '未知格式');
const emptyText = computed(() => `当前文件格式（${extLabel.value}）没法在页面里预览，请下载后查看`);
const dialogWidth = computed(() => {
  if (kind.value === 'sheet') return 'min(96vw, 1400px)';
  if (kind.value === 'image' || kind.value === 'pdf') return 'min(96vw, 1180px)';
  return 'min(96vw, 880px)';
});

const zoomLabel = computed(() => {
  if (viewMode.value === 'fit-width') return '适宽';
  if (viewMode.value === 'fit-page') return '整图';
  if (viewMode.value === 'actual') return '100%';
  return `${zoom.value}%`;
});

const imgStyle = computed(() => {
  const rot = rotateDeg.value % 360;
  const style: Record<string, string> = {};
  if (rot) style.transform = `rotate(${rot}deg)`;

  if (viewMode.value === 'fit-page') {
    style.maxWidth = '100%';
    style.maxHeight = isFullscreen.value ? 'calc(100dvh - 140px)' : '76dvh';
    style.width = 'auto';
    style.height = 'auto';
    return style;
  }

  if (viewMode.value === 'actual' && naturalW.value > 0) {
    style.width = `${naturalW.value}px`;
    style.maxWidth = 'none';
    style.height = 'auto';
    return style;
  }

  if (viewMode.value === 'custom') {
    if (naturalW.value > 0) {
      style.width = `${Math.max(120, Math.round((naturalW.value * zoom.value) / 100))}px`;
      style.maxWidth = 'none';
    } else {
      style.width = `${zoom.value}%`;
      style.maxWidth = 'none';
    }
    style.height = 'auto';
    return style;
  }

  // 默认 fit-width：铺满清晰显示区域，但小图绝不强行拉大变糊（上限取原图宽）
  if (naturalW.value > 0) {
    style.width = `min(100%, ${naturalW.value}px)`;
  } else {
    style.width = '100%';
  }
  style.maxWidth = '100%';
  style.height = 'auto';
  return style;
});

function resetView() {
  viewMode.value = 'fit-width';
  zoom.value = 100;
  rotateDeg.value = 0;
  isFullscreen.value = false;
  naturalW.value = 0;
  naturalH.value = 0;
}

function setMode(mode: 'fit-width' | 'fit-page' | 'actual') {
  viewMode.value = mode;
  if (mode === 'actual') {
    zoom.value = 100;
  } else if (mode === 'fit-width' && naturalW.value > 0 && bodyRef.value) {
    const avail = Math.max(320, bodyRef.value.clientWidth - 32);
    zoom.value = Math.min(100, Math.max(25, Math.round((avail / naturalW.value) * 100)));
  }
  void nextTick(() => {
    if (bodyRef.value) bodyRef.value.scrollTop = 0;
  });
}

function stepZoom(delta: number) {
  if (viewMode.value === 'actual') {
    zoom.value = 100;
  } else if (viewMode.value !== 'custom') {
    // 从适宽/整图开始缩放时，以当前实际显示比例为起点，旋转 90/270 度时按真实高度换算
    if (naturalW.value > 0 && bodyRef.value) {
      const imgEl = bodyRef.value.querySelector('img.fp-img') as HTMLImageElement | null;
      const rect = imgEl?.getBoundingClientRect();
      const swapped = rotateDeg.value % 180 !== 0;
      const curW = swapped ? (rect?.height || 0) : (rect?.width || Math.max(0, bodyRef.value.clientWidth - 32));
      zoom.value = curW > 0 ? Math.max(25, Math.min(300, Math.round((curW / naturalW.value) * 100))) : 100;
    } else {
      zoom.value = 100;
    }
  }
  viewMode.value = 'custom';
  zoom.value = Math.max(25, Math.min(300, zoom.value + delta));
}

function toggleActual() {
  setMode(viewMode.value === 'actual' ? 'fit-width' : 'actual');
}

function rotate() {
  rotateDeg.value = (rotateDeg.value + 90) % 360;
}

function onWheel(e: WheelEvent) {
  if (kind.value !== 'image' || !(e.ctrlKey || e.metaKey)) return;
  e.preventDefault();
  stepZoom(e.deltaY < 0 ? 15 : -15);
}

function onImgLoad(e: Event) {
  const img = e.target as HTMLImageElement | null;
  if (!img) return;
  naturalW.value = img.naturalWidth || 0;
  naturalH.value = img.naturalHeight || 0;
  if (viewMode.value === 'fit-width' && naturalW.value > 0 && bodyRef.value) {
    const avail = Math.max(320, bodyRef.value.clientWidth - 32);
    zoom.value = Math.min(100, Math.max(25, Math.round((avail / naturalW.value) * 100)));
    bodyRef.value.scrollTop = 0;
  }
}

function reload() {
  void open(source, name.value, serverSigned);
}

async function open(raw: string, label?: string, signedByServer = false) {
  if (!raw) { ElMessage.warning('没有可预览的文件'); return; }
  const mine = ++seq;
  source = raw;
  serverSigned = signedByServer;
  name.value = label || '';
  fileName.value = fileNameOf(raw);
  url.value = '';
  sheets.value = [];
  failure.value = '';
  activeSheet.value = '0';
  resetView();
  visible.value = true;
  loading.value = true;
  try {
    // 敏感附件（发票/水单等落 private/）要换短时签名链接，裸 URL 必 403
    const signed = signedByServer ? raw : await signedUrl(raw);
    if (mine !== seq) return;
    url.value = signed;
  } catch {
    if (mine !== seq) return;
    failure.value = '附件链接获取失败，请重新加载。';
    loading.value = false;
    return;
  }
  if (kind.value === 'sheet') {
    try {
      const res = await fetch(url.value);
      if (!res.ok) throw new Error(`读取失败（HTTP ${res.status}）`);
      const parsed = await parseXlsx(await res.arrayBuffer());
      if (mine !== seq) return;
      sheets.value = parsed;
    } catch {
      if (mine !== seq) return;
      failure.value = 'Excel 文件读取失败。请重新加载，或下载后用 Excel 打开。';
    }
  }
  if (mine === seq) loading.value = false;
}

function onKeydown(e: KeyboardEvent) {
  if (!visible.value || kind.value !== 'image' || failure.value) return;
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
  if (e.key === '+' || e.key === '=') { e.preventDefault(); stepZoom(20); }
  else if (e.key === '-' || e.key === '_') { e.preventDefault(); stepZoom(-20); }
  else if (e.key === '0') { e.preventDefault(); setMode('fit-width'); }
  else if (e.key.toLowerCase() === 'r') { e.preventDefault(); rotate(); }
  else if (e.key.toLowerCase() === 'f') { e.preventDefault(); isFullscreen.value = !isFullscreen.value; }
}
watch(visible, (open) => {
  if (open) window.addEventListener('keydown', onKeydown);
  else window.removeEventListener('keydown', onKeydown);
});
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown));

async function download() {
  if (!url.value || downloading.value) return;
  downloading.value = true;
  const mine = seq;
  const a = document.createElement('a');
  try {
    a.href = serverSigned ? source : await signedUrl(source);
  } catch {
    if (mine === seq && visible.value) ElMessage.error('下载链接获取失败，请重新下载');
    return;
  } finally {
    downloading.value = false;
  }
  if (mine !== seq || !visible.value) return;
  a.download = fileName.value || name.value || '';
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

defineExpose({ open });
</script>

<style scoped>
.fp-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding-right: 44px;
}
.fp-title { font-size: 16px; font-weight: 600; color: var(--indigo); }
.fp-toolbar { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.fp-zoom-readout { min-width: 54px; font-variant-numeric: tabular-nums; }

.fp-body {
  min-height: 58dvh;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--gray-0);
  border-radius: var(--r);
}
.fp-body--image {
  display: block;
  max-height: 78dvh;
  overflow: auto;
  padding: 16px;
  background: #EFECE4;
}
.fp-body--full.fp-body--image {
  max-height: calc(100dvh - 122px);
  height: calc(100dvh - 122px);
}
.fp-body--sheet { align-items: stretch; justify-content: stretch; background: transparent; min-height: 200px; }

.fp-img-stage {
  width: 100%;
  display: flex;
  justify-content: center;
  align-items: flex-start;
  overflow: visible;
}
.fp-img-stage--free {
  width: max-content;
  min-width: 100%;
}
.fp-img-stage--page {
  min-height: 100%;
  align-items: center;
}
.fp-img {
  display: block;
  background: #fff;
  border-radius: 4px;
  box-shadow: var(--shadow-md);
  object-fit: contain;
  cursor: zoom-in;
  transition: transform 0.15s var(--ease-out);
}
.fp-img--page { cursor: zoom-in; }
.fp-img--actual { cursor: zoom-out; }

.fp-frame { width: 100%; height: 78dvh; border: 0; background: #fff; }
.fp-frame--full { height: calc(100dvh - 122px); }

.fp-actions { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 10px; }
.fp-actions :deep(.el-button + .el-button) { margin-left: 0; }
.fp-meta-tip { margin-right: auto; font-size: 12px; color: var(--el-text-color-secondary); }
.fp-failure { flex: 1; display: flex; justify-content: center; align-items: center; flex-direction: column; gap: 12px; text-align: center; padding: 16px; }
/* Excel 预览表格：与 FileUpload 的附件预览同一观感，宽表横向滚动不撑破弹窗 */
.fp-sheet { width: 100%; }
.fp-sheet-scroll { max-height: 66vh; overflow: auto; border: 1px solid var(--gray-1, #E5E2DA); border-radius: 4px; }
.fp-table { border-collapse: collapse; font-size: 13px; white-space: nowrap; }
.fp-table td { border: 1px solid var(--gray-1, #E5E2DA); padding: 4px 8px; max-width: 280px; overflow: hidden; text-overflow: ellipsis; }
.fp-table td.head { background: var(--gray-0, #F4F1EA); font-weight: 600; position: sticky; top: 0; }
.fp-sheet-tip { margin: 8px 0 0; font-size: 13px; color: var(--gray-5, #6F7178); }
</style>
