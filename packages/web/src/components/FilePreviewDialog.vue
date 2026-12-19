<template>
  <el-dialog
    v-model="visible" :title="title" :width="kind === 'sheet' ? 'min(96vw, 1400px)' : 'min(96vw, 880px)'" top="4vh" append-to-body destroy-on-close
    class="fp-dialog"
  >
    <div v-loading="loading" class="fp-body" :class="{ 'fp-body--sheet': kind === 'sheet' }">
      <div v-if="failure" class="fp-failure" role="status">
        <span>{{ failure }}</span>
        <el-button @click="reload">重新加载</el-button>
      </div>
      <img v-else-if="kind === 'image' && url" :key="url" :src="url" :alt="fileName || title" class="fp-img" @error="failure = '图片读取失败。请重新加载，或下载文件查看。'" />
      <!-- PDF 用 iframe 内嵌：浏览器自带阅读器渲染，不触发下载。
           不用 <embed>/<object>：部分国产浏览器对它们的处理仍是「下载」 -->
      <iframe v-else-if="kind === 'pdf' && url" :src="url" class="fp-frame" title="预览" />
      <!-- Excel：取回解析成表格（多工作表分页签，超大表截断），与 FileUpload 的附件预览同一套 -->
      <div v-else-if="kind === 'sheet'" class="fp-sheet">
        <el-tabs v-if="sheets.length > 1" v-model="activeSheet">
          <el-tab-pane v-for="(s, i) in sheets" :key="i" :label="s.name" :name="String(i)" />
        </el-tabs>
        <div v-if="curSheet" class="fp-sheet-scroll">
          <table v-fit-table class="fp-table">
            <tbody>
              <tr v-for="(row, ri) in curSheet.rows" :key="ri">
                <td v-for="(cell, ci) in row" :key="ci" :class="{ head: ri === 0 }">{{ cell }}</td>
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
        <!-- PDF 另给「新窗口打开」：普通 <a target=_blank>，点击本身就是用户手势，不会被弹窗拦截 -->
        <el-link v-if="kind === 'pdf' && url" :href="url" target="_blank" rel="noopener" type="primary">新窗口打开</el-link>
        <el-button @click="visible = false">关闭</el-button>
        <el-button type="primary" :icon="Download" :disabled="!url" @click="download">下载</el-button>
      </div>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { vFitTable } from '@/utils/tableFit';
import { ref, computed } from 'vue';
import { Download } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { signedUrl } from '@/utils/secureFile';
import { parseXlsx, type SheetData } from '@/utils/sheetPreview';
import { fileNameOf, kindOf, extOf, type PreviewKind } from '@/utils/filePreview';

/**
 * 应用内文件预览（2026-08-10 King：「供应商上传的发票 能不能直接点开，不要下载？」）
 *
 * 【为什么不能继续用 window.open】后端对 PDF 明明发的是 `Content-Disposition: inline`
 * （已实测响应头无误），但**开新标签页之后是否内联显示完全由浏览器决定**——
 * 国内常见的 360/QQ 浏览器、以及关掉了内置 PDF 阅读器的 Chrome，都会直接落成下载。
 * 而且 `openFile` 是 await 拿签名链接之后才 window.open，**已脱离用户手势，还会被弹窗拦截**。
 * 改成在自己页面里用 iframe/img 渲染，显示与否就不再看浏览器脸色。
 *
 * 【文件类型按 URL 判，不按标题判】（B021）调用方传的 label 是「付款水单」「发票 xxx」这类中文标题，
 * 没有扩展名；此前 kind 用 label 判型，于是所有水单/发票/对账单点「查看」都落到「没法预览」。
 * 判型规则收在 utils/filePreview.ts（可单测）。
 */
const visible = ref(false);
const url = ref('');
const name = ref('');      // 弹窗标题（调用方给的业务标题，如「付款水单」）
const fileName = ref('');  // 真实文件名（从 URL 解出，判类型、下载命名用）
const loading = ref(false);
const sheets = ref<SheetData[]>([]);
const failure = ref('');
let source = '';
let serverSigned = false;
const activeSheet = ref('0');
const curSheet = computed(() => sheets.value[Number(activeSheet.value)] ?? null);
let seq = 0; // 连点两个附件时只认最后一次

const title = computed(() => name.value || fileName.value || '文件预览');
const kind = computed<PreviewKind>(() => kindOf(fileName.value));
const extLabel = computed(() => extOf(fileName.value) || '未知格式');
const emptyText = computed(() => `这种文件（${extLabel.value}）没法在页面里预览，请下载后打开`);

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

async function download() {
  if (!url.value) return;
  const mine = seq;
  const a = document.createElement('a');
  try {
    a.href = serverSigned ? source : await signedUrl(source);
  } catch {
    if (mine === seq && visible.value) ElMessage.error('下载链接获取失败，请重新下载');
    return;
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
.fp-body { min-height: 60vh; display: flex; align-items: center; justify-content: center; background: var(--el-fill-color-light); border-radius: 4px; }
.fp-body--sheet { align-items: stretch; justify-content: stretch; background: transparent; min-height: 200px; }
.fp-img { max-width: 100%; max-height: 74vh; object-fit: contain; }
.fp-frame { width: 100%; height: 74vh; border: 0; background: #fff; }
.fp-actions { display: flex; align-items: center; justify-content: end; flex-wrap: wrap; gap: 8px; }
.fp-actions :deep(.el-button + .el-button) { margin-left: 0; }
.fp-failure { flex: 1; display: flex; justify-content: center; align-items: center; flex-direction: column; gap: 12px; text-align: center; padding: 16px; }
/* Excel 预览表格：与 FileUpload 的附件预览同一观感，宽表横向滚动不撑破弹窗 */
.fp-sheet { width: 100%; }
.fp-sheet-scroll { max-height: 66vh; overflow: auto; border: 1px solid var(--gray-1, #E5E2DA); border-radius: 4px; }
.fp-table { border-collapse: collapse; font-size: 13px; white-space: nowrap; }
.fp-table td { border: 1px solid var(--gray-1, #E5E2DA); padding: 4px 8px; max-width: 280px; overflow: hidden; text-overflow: ellipsis; }
.fp-table td.head { background: var(--gray-0, #F4F1EA); font-weight: 600; position: sticky; top: 0; }
.fp-sheet-tip { margin: 8px 0 0; font-size: 13px; color: var(--gray-5, #6F7178); }
</style>
