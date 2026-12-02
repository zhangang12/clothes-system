<template>
  <div ref="wrapper" class="fu-wrap" :class="{'receipt-drop': dropZone}" tabindex="0" @paste="onPaste" @dragover.prevent @drop.prevent="onDrop">
  <strong v-if="dropZone" class="drop-label">将银行回单拖到此处，或粘贴截图（Ctrl＋V / ⌘＋V）</strong>
  <el-upload
    action="#"
    :file-list="fileList"
    :list-type="listType"
    :accept="accept"
    :limit="effectiveLimit"
    :multiple="multiple"
    :http-request="doUpload"
    :on-remove="onRemove"
    :on-preview="onPreview"
    :on-exceed="onExceed"
    :disabled="disabled"
    class="file-upload"
  >
    <template v-if="!disabled && listType === 'picture-card'">
      <el-icon><Plus /></el-icon>
    </template>
    <el-button v-else-if="!disabled" size="small" :icon="Upload">上传</el-button>
    <template v-if="tip" #tip><div class="up-tip">{{ tip }}</div></template>
    <!-- 列表型（text/picture）自己画每一行，把「删除」常驻出来（2026-09-14 #136 Helen：「PDF 传错了怎么删除」）。
         element-plus 默认只在鼠标悬停时把右侧 ✓ 换成 ✕，从没悬停过的人根本不知道能删。
         picture-card 仍用默认渲染：缩略图上的悬停遮罩带预览/删除两个图标，形态本身就提示可操作 -->
    <template v-if="listType !== 'picture-card'" #file="{ file }">
      <div class="fu-item">
        <img v-if="dropZone && listType === 'picture' && file.url" :src="file.url" :alt="file.name" style="width:78px;height:58px;object-fit:contain" @click="onPreview(file)" />
        <el-link class="fu-name" underline="never" :title="file.name" @click="onPreview(file)">📄 {{ file.name }}</el-link>
        <el-button v-if="!disabled" link type="danger" size="small" class="fu-del" @click.stop="onRemove(file)">删除</el-button>
      </div>
    </template>
  </el-upload>

  <div v-if="!disabled" class="fu-hint">支持拖入文件 / Ctrl+V 粘贴截图 · 单个文件不超过 {{ UPLOAD_MAX_MB }} MB</div>
  </div>

  <el-dialog v-model="previewVisible" :width="previewKind === 'sheet' ? '90%' : '640px'" append-to-body :title="previewKind === 'sheet' ? previewFile?.name : ''">
    <img v-if="previewKind === 'image'" :src="previewUrl" style="width:100%" alt="预览" />

    <!-- Excel 预览：多工作表分页签，超大表截断 -->
    <div v-else-if="previewKind === 'sheet'" v-loading="sheetLoading" class="sheet-wrap">
      <el-tabs v-if="sheets.length > 1" v-model="activeSheet">
        <el-tab-pane v-for="(s, i) in sheets" :key="i" :label="s.name" :name="String(i)" />
      </el-tabs>
      <div v-if="curSheet" class="sheet-scroll">
        <table class="sheet">
          <tbody>
            <tr v-for="(row, ri) in curSheet.rows" :key="ri">
              <td v-for="(cell, ci) in row" :key="ci" :class="{ head: ri === 0 }">{{ cell }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="curSheet?.truncated" class="sheet-tip">表格较大，仅预览前 200 行；完整内容请下载。</p>
    </div>

    <template #footer>
      <el-button v-if="previewFile" @click="download(previewFile)">下载</el-button>
      <el-button type="primary" @click="previewVisible = false">关闭</el-button>
    </template>
  </el-dialog>
</template>

<script lang="ts">
import { ElMessage as pasteMessage } from 'element-plus';
// 全局粘贴登记表：页面上可能同时有多个上传框（样衣图片1/2/3），document 上只挂一个监听，
// 由这里决定交给谁。**从后往前找**——后挂载的在视觉上更靠前（弹窗 > 页面表单），
// 谁"没满"谁接；都满了才提示。这样反馈弹窗一开就自然接管粘贴，关掉又还给页面表单，
// 不会出现"粘贴到反馈弹窗、图却传进了样衣表单"这种串台（原来的 globalPaste 注释担心的正是它）。
type PasteResult = 'handled' | 'full' | 'skip';
const pasteStack: Array<(e: ClipboardEvent) => PasteResult> = [];
let pasteBound = false;
function dispatchPaste(e: ClipboardEvent) {
  let anyFull = false;
  for (let i = pasteStack.length - 1; i >= 0; i--) {
    const r = pasteStack[i](e);
    if (r === 'handled' || (e as any)._fuHandled) return;
    if (r === 'full') anyFull = true;
  }
  // 粘贴的是文件、页面上的上传框却都满了：以前静默吞掉，用户以为粘贴坏了（B141）。说一声，并告诉他怎么办
  if (anyFull) pasteMessage.warning('上传框已满：请先删除已有文件，或换一个还有空位的上传框再粘贴');
}

</script>
<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Plus, Upload } from '@element-plus/icons-vue';
import { errToast } from '@/api';
import { uploadApi, uploadErrMsg } from '@/api/upload';
import { UPLOAD_MAX_MB } from '@i9/types';
import { signedUrl, openFile } from '@/utils/secureFile';
import { parseXlsx, isXlsxName, isLegacyXlsName, type SheetData } from '@/utils/sheetPreview';
import { compressImage } from '@/utils/imageCompress';

const props = withDefaults(defineProps<{
  modelValue?: string;
  dropZone?: boolean;
  multiple?: boolean;
  accept?: string;
  limit?: number;
  listType?: 'picture-card' | 'text' | 'picture';
  disabled?: boolean;
  tip?: string;
  sensitive?: boolean; // 敏感附件(身份证/水单/发票):存 private/ 子目录,读取须签名令牌
  globalPaste?: boolean; // 【已无实际作用，保留只为不改调用方】2026-08-07 起所有实例都参与全局粘贴，
                         // 由 pasteStack「后挂载优先 + 满了让给下一个」派发，不再需要逐处开关。
}>(), {
  modelValue: '', multiple: false, accept: 'image/*', limit: 6, listType: 'picture-card', disabled: false, tip: '', sensitive: false, globalPaste: false,
});
const emit = defineEmits<{ (e: 'update:modelValue', v: string): void; (e:'busy', v:boolean):void }>();
const wrapper = ref<HTMLElement>();
let inFlight = 0, mounted = true;

const effectiveLimit = computed(() => (props.multiple ? props.limit : 1));
// 按文件名判类型（URL 带查询串，靠 URL 尾巴认扩展名不准）。放在 rebuildList 之前：immediate watch 会在这里就调用它
const isImageName = (name?: string) => /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name || '');
const isPdfName = (name?: string) => /\.(pdf)$/i.test(name || '');
/**
 * 非图片附件的缩略图（2026-09-30 #164 Helen 截图：订单「大货尺寸表」里传的 Excel 显示成一张破图）。
 * picture-card 拿 file.url 当 <img src> 画缩略图，PDF / Excel 画不出来就是破图标；这里给一张写着类型的文件图。
 * 只换显示用的 url：预览、下载、删除都认 raw（原始地址），不受影响。
 */
function fileTile(name?: string): string {
  const ext = (name?.split('.').pop() || '').toLowerCase();
  const isSheet = /^(xlsx|xls|csv)$/.test(ext);
  const label = ext === 'pdf' ? 'PDF' : isSheet ? 'Excel' : (ext ? ext.toUpperCase().slice(0, 5) : '文件');
  const color = ext === 'pdf' ? '#B03A2E' : isSheet ? '#1E7B45' : '#6F7178';
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="88" height="88" viewBox="0 0 88 88">'
    + '<rect width="88" height="88" fill="#F4F1EA"/>'
    + `<path d="M30 16h20l10 10v44a2 2 0 0 1-2 2H30a2 2 0 0 1-2-2V18a2 2 0 0 1 2-2z" fill="#fff" stroke="${color}" stroke-width="2"/>`
    + `<path d="M50 16v10h10" fill="none" stroke="${color}" stroke-width="2"/>`
    + `<text x="44" y="56" font-family="Arial,Helvetica,sans-serif" font-size="11" font-weight="700" fill="${color}" text-anchor="middle">${label}</text>`
    + '</svg>';
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
const urls = () => (props.modelValue ? props.modelValue.split(',').filter(Boolean) : []);
const toList = () => urls().map((u, i) => ({ name: decodeURIComponent(u.split('=').pop() || `文件${i + 1}`).split('/').pop() || `文件${i + 1}`, url: u }));
const fileList = ref<any[]>([]);
// 敏感附件缩略图/预览用短时签名链接展示;v-model 始终存原始 URL(令牌会过期,不入库)
// 【请求序号】快速连传/连删时会并发几次重建，先发的慢响应后到会把新列表盖回旧的（B140）；只认最后一次。
// 令牌 5 分钟过期：点大图/下载时 onPreview/download 都会重新取签名，缩略图已加载的不受影响。
let rebuildSeq = 0;
async function rebuildList() {
  const mine = ++rebuildSeq;
  const list = toList().map((it) => ({ ...it, raw: it.url }));
  // 图片才需要签名链接做缩略图；PDF / Excel 用类型图（#164），点开时 onPreview 按 raw 现取签名
  for (const it of list) it.url = isImageName(it.name) ? await signedUrl(it.raw) : fileTile(it.name);
  if (mine === rebuildSeq) fileList.value = list;
}
watch(() => props.modelValue, rebuildList, { immediate: true });

const previewVisible = ref(false);
const previewUrl = ref('');
const previewFile = ref<any>(null);
// Excel 预览
const previewKind = ref<'image' | 'sheet'>('image');
const sheets = ref<SheetData[]>([]);
const activeSheet = ref('0');
const sheetLoading = ref(false);
const curSheet = computed(() => sheets.value[Number(activeSheet.value)] ?? null);

// 粘贴截图 / 拖拽文件 → 复用同一上传通道(设计稿:①点选 ②Ctrl+V 粘贴 ③拖文件)
// 返回值给 dispatchPaste 用：'full' = 粘的是文件但本框满了（都满时由派发方统一提示一次）
function onPaste(e: ClipboardEvent): PasteResult {
  if (props.disabled) return 'skip';
  // wrap 的 @paste 与 document 监听会对同一事件各触发一次(冒泡),用标记去重防重复上传
  if ((e as any)._fuHandled) return 'handled';
  const items = e.clipboardData?.items;

  // 只接"文件型"剪贴板内容：粘贴纯文本一律不拦，输入框里的 Ctrl+V 行为不受影响
  const itemFiles = Array.from(items || [])
    .filter((it) => it.kind === 'file')
    .map((it) => it.getAsFile())
    .filter(Boolean) as File[];
  const files = itemFiles.length ? itemFiles : Array.from(e.clipboardData?.files || []);
  if (!files.length) return 'skip';
  const host = wrapper.value;
  const panes = Array.from(document.querySelectorAll<HTMLElement>('.el-overlay')).filter(el=>getComputedStyle(el).display !== 'none' && el.querySelector('[role="dialog"]'));
  const top = panes.sort((a,b)=>Number(getComputedStyle(b).zIndex)-Number(getComputedStyle(a).zIndex))[0];
  if (!host || (top && !top.contains(host)) || host?.closest('[hidden], [aria-hidden="true"]')) return 'skip';
  if (props.dropZone) {
    (e as any)._fuHandled = true; e.preventDefault();
    receiveReceipt(files); return 'handled';
  }
  let room = effectiveLimit.value - urls().length;
  if (room <= 0) return 'full'; // 本框已满：不吃这次粘贴，交给栈里下一个（原来会在这弹警告并中断，多个上传框会连弹好几条）
  (e as any)._fuHandled = true;
  e.preventDefault();
  for (const f of files) {
    if (room <= 0) { ElMessage.warning(`最多上传 ${effectiveLimit.value} 个文件`); break; }
    room -= 1;
    doUpload({ file: f });
  }
  return 'handled';
}
// 粘贴不再要求先点一下上传框（Grace 反馈：反馈弹窗里能直接 Ctrl+V，样衣表单却要先聚焦）。
// 所有实例都进 pasteStack，由 document 上的单个监听按"后挂载优先"派发，见文件顶部说明。
onMounted(() => {
  pasteStack.push(onPaste);
  if (!pasteBound) { document.addEventListener('paste', dispatchPaste); pasteBound = true; }
});
onBeforeUnmount(() => {
  const i = pasteStack.indexOf(onPaste);
  mounted = false;
  if (i >= 0) pasteStack.splice(i, 1);
  if (!pasteStack.length) { document.removeEventListener('paste', dispatchPaste); pasteBound = false; }
});
function onDrop(e: DragEvent) {
  if (props.disabled) return;
  const files = e.dataTransfer?.files;
  if (!files?.length) return;
  if (props.dropZone) { receiveReceipt(Array.from(files)); return; }
  const max = effectiveLimit.value - urls().length;
  Array.from(files).slice(0, Math.max(max, 0)).forEach((f) => doUpload({ file: f }));
}

function receiveReceipt(files: File[]) {
  if(files.length !== 1) { ElMessage.warning('每张水单只接收一份回单'); return; }
  void doUpload({ file: files[0] });
}
async function doUpload(opt: any) {
  if (props.dropZone && inFlight) return;
  inFlight++; emit('busy', true);
  // 大图先在浏览器里压小再传（Grace 反馈上传要等 1-2 分钟；实测服务器侧 2MB 只要 2.9s，
  // 瓶颈是整张手机原图走用户上行带宽）。压不动/不该压时 compressImage 原样返回。
  try {
    if (props.dropZone) {
      if (!/^(image\/(png|jpeg|webp)|application\/pdf)$/.test(opt.file.type) && !/\.(png|jpe?g|webp|pdf)$/i.test(opt.file.name)) { ElMessage.warning('请选择回单图片或 PDF'); return; }
      if (urls().length) {
        try { await ElMessageBox.confirm('用新原件更换当前水单？保存本张明细后生效。','更换回单',{type:'warning'}); } catch { return; }
      }
    }
    const file = props.dropZone ? opt.file : await compressImage(opt.file);
    // uploadApi：长超时（B089）+ 上传前查大小，超上限直接说清多大、不发请求（#164）
    const res: any = await uploadApi.upload(file, { sensitive: props.sensitive });
    const url = res.data?.url ?? res.url;
    if (!mounted) return;
    const next = props.multiple ? [...urls(), url] : [url];
    emit('update:modelValue', next.join(','));
    opt.onSuccess?.(res);
    ElMessage.success('上传成功');
  } catch (e: any) {
    opt.onError?.(e);
    // #164：超限 / 413 说清是文件太大；errToast 与全局拦截器同句去重，不再一错弹两条（「网络错误」+「上传失败」）
    errToast(uploadErrMsg(e));
  } finally { inFlight--; if (mounted) emit('busy', inFlight > 0); }
}
// el-upload 内部对新增项也用 raw 存原生 File,故仅认字符串型 raw(我们回填的原始 URL)
const origUrlOf = (file: any) => (typeof file.raw === 'string' ? file.raw : file.url);
function onRemove(file: any) {
  const orig = origUrlOf(file);
  emit('update:modelValue', urls().filter((u) => u !== orig).join(','));
}
// 下载文件:同源 /uploads,<a download> 可强制下载;敏感附件走签名链接
async function download(file: any) {
  const a = document.createElement('a');
  a.href = await signedUrl(origUrlOf(file));
  a.download = file?.name || '';
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
async function onPreview(file: any) {
  // 用户反馈「上传的资料不能线上看，必须存到桌面才能打开」：原先只有图片能预览，
  // PDF、Excel 都被当附件强制下载。按文件名判类型（URL 带查询串，靠 URL 尾巴认扩展名不准）：
  //   图片  → 弹窗；PDF → 浏览器直接开（后端本就发 inline）；
  //   .xlsx → 取回解析成表格弹窗；.xls(BIFF 老格式) / Word 等 → 只能下载。
  previewFile.value = file;
  if (isPdfName(file.name)) {
    // PDF 必须在 await 之前开窗（B090）：签名回来再 window.open 已脱离点击手势，会被弹窗拦截；
    // openFile 先同步开空窗占住手势、签名回来再换地址
    try { await openFile(origUrlOf(file)); } catch { ElMessage.error('取文件链接失败'); }
    return;
  }
  const url = await signedUrl(origUrlOf(file)); // 敏感附件换新令牌，防列表停留过久令牌过期

  if (isImageName(file.name)) {
    previewKind.value = 'image';
    previewUrl.value = url;
    previewVisible.value = true;
    return;
  }
  if (isXlsxName(file.name)) {
    previewKind.value = 'sheet';
    sheets.value = [];
    activeSheet.value = '0';
    previewVisible.value = true;
    sheetLoading.value = true;
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`读取失败（HTTP ${res.status}）`);
      sheets.value = await parseXlsx(await res.arrayBuffer());
    } catch (e: any) {
      previewVisible.value = false;
      ElMessage.warning(`${e?.message || '预览失败'}，已改为下载`);
      await download(file);
    } finally {
      sheetLoading.value = false;
    }
    return;
  }
  if (isLegacyXlsName(file.name)) ElMessage.info('.xls 老格式不支持在线预览，已下载');
  await download(file);
}
function onExceed(files: File[]) { if(props.dropZone){receiveReceipt(files);return}  ElMessage.warning(`最多上传 ${effectiveLimit.value} 个文件`); }
</script>

<style scoped>
/* Excel 预览表格：贴近 Excel 观感，宽表横向滚动不撑破弹窗 */
.sheet-wrap { min-height: 120px; }
.sheet-scroll { max-height: 62vh; overflow: auto; border: 1px solid var(--gray-1, #E5E2DA); border-radius: 4px; }
.sheet { border-collapse: collapse; font-size: 13px; white-space: nowrap; }
.sheet td {
  border: 1px solid var(--gray-1, #E5E2DA); padding: 4px 8px;
  max-width: 280px; overflow: hidden; text-overflow: ellipsis;
}
.sheet td.head { background: var(--gray-0, #F4F1EA); font-weight: 600; position: sticky; top: 0; }
.sheet-tip { margin: 8px 0 0; font-size: 13px; color: var(--gray-5, #6F7178); }

.file-upload :deep(.el-upload--picture-card),
.file-upload :deep(.el-upload-list--picture-card .el-upload-list__item) { width: 88px; height: 88px; }
.up-tip { font-size: 13px; color: var(--el-text-color-secondary); }
.fu-wrap { outline: none; }.receipt-drop{width:100%;padding:15px;border:1px dashed #7894a8;background:#f4f7f9;border-radius:5px}.receipt-drop:focus-within{border-color:#234969}.drop-label{display:block;margin-bottom:8px;color:#29445b}
.fu-hint { font-size: 12px; color: var(--el-text-color-placeholder); margin-top: 2px; }
.fu-item { display: flex; align-items: center; gap: 8px; width: 100%; padding: 0 4px; }
.fu-name { flex: 1; min-width: 0; overflow: hidden; }
.fu-name :deep(.el-link__inner) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: block; }
.fu-del { flex-shrink: 0; }
</style>
