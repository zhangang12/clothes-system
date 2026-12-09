<template>
  <div ref="wrapper" class="fu-wrap" :class="{'receipt-drop': dropZone}" tabindex="0" @paste="onPaste" @dragover.prevent @drop.prevent="onDrop">
  <strong v-if="dropZone && !disabled" class="drop-label">将银行回单拖到此处，或粘贴截图（Ctrl＋V / ⌘＋V）</strong>
  <div v-if="disabled" class="fu-readonly" :class="{ 'fu-readonly--cards': listType === 'picture-card' }">
    <button v-for="file in fileList" :key="file.raw" type="button" :title="file.name"
      :aria-label="`预览 ${file.name}`" class="fu-preview" @click="onPreview(file)">
      <img v-if="listType !== 'text'" :src="file.url" alt="" />
      <span>{{ file.name }}</span>
    </button>
    <span v-if="!urls().length" class="up-tip">暂无附件</span>
  </div>
  <el-upload v-else
    action="#"
    :file-list="fileList"
    :list-type="listType"
    :accept="accept"
    :limit="effectiveLimit"
    :multiple="multiple"
    :http-request="requestUpload"
    :on-remove="onRemove"
    :on-preview="onPreview"
    :on-exceed="onExceed"
    class="file-upload"
  >
    <template v-if="listType === 'picture-card'">
      <el-icon><Plus /></el-icon>
    </template>
    <el-button v-else size="small" :icon="Upload">上传</el-button>
    <template v-if="tip" #tip><div class="up-tip">{{ tip }}</div></template>
    <!-- 列表型（text/picture）自己画每一行，把「删除」常驻出来（2026-09-14 #136 Helen：「PDF 传错了怎么删除」）。
         element-plus 默认只在鼠标悬停时把右侧 ✓ 换成 ✕，从没悬停过的人根本不知道能删。
         picture-card 仍用默认渲染：缩略图上的悬停遮罩带预览/删除两个图标，形态本身就提示可操作 -->
    <template v-if="listType !== 'picture-card'" #file="{ file }">
      <div class="fu-item">
        <img v-if="dropZone && listType === 'picture' && file.url" :src="file.url" :alt="file.name" style="width:78px;height:58px;object-fit:contain" @click="onPreview(file)" />
        <button v-if="typeof file.raw === 'string'" type="button" class="fu-name" :title="file.name" @click="onPreview(file)">{{ file.name }}</button>
        <span v-else class="fu-name">{{ file.name }}</span>
        <el-button v-if="typeof file.raw === 'string'" link type="danger" size="small" class="fu-del" @click.stop="onRemove(file)">删除</el-button>
      </div>
    </template>
  </el-upload>

  <div v-if="disabled && tip" class="up-tip">{{ tip }}</div>
  <div v-if="!disabled" aria-live="polite" class="fu-status">
    <div v-for="job in pending" :key="job.id" class="fu-progress">
      <el-icon class="is-loading" aria-hidden="true"><Loading /></el-icon>
      <span>正在上传 {{ job.name }}</span>
    </div>
    <div v-for="failure in failures" :key="failure.id" class="fu-failure">
      <span>{{ failure.name }} · {{ failure.message }}</span>
      <button type="button" @click="chooseFile">重新选择文件</button>
      <button type="button" aria-label="关闭上传失败提示" @click="dismissFailure(failure.id)">关闭提示</button>
    </div>
  </div>
  <div v-if="!disabled" class="fu-hint">支持拖入文件 / Ctrl+V 粘贴截图 · 单个文件不超过 {{ UPLOAD_MAX_MB }} MB</div>
  </div>

  <FilePreviewDialog ref="preview" />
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
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue';
import { ElMessage, ElMessageBox, type UploadRequestOptions } from 'element-plus';
import { Loading, Plus, Upload } from '@element-plus/icons-vue';
import { errToast } from '@/api';
import { uploadApi, uploadErrMsg } from '@/api/upload';
import { UPLOAD_MAX_MB } from '@i9/types';
import { signedUrl } from '@/utils/secureFile';
import { fileNameOf } from '@/utils/filePreview';
import FilePreviewDialog from './FilePreviewDialog.vue';
import { compressImage } from '@/utils/imageCompress';

const props = withDefaults(defineProps<{
  modelValue?: string;
  dropZone?: boolean;
  recognizePaymentReceipt?: boolean;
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
const emit = defineEmits<{
  (e: 'update:modelValue', v: string): void;
  (e: 'busy', v: boolean): void;
  (e: 'receiptRead', result: { url: string; amount?: number; message?: string }): void;
  // #214：把上传成功后的原始 File 抛给调用方（用于再调水单 OCR 接口 /payments/ocr-slip）。
  // 通用事件，没监听的上传框不受影响；传的是实际入库的那份（大图已压缩）。
  (e: 'fileUploaded', payload: { file: File; url: string; recognition?: unknown }): void;
}>();
const wrapper = ref<HTMLElement>();
let inFlight = 0, mounted = true;
let uploadId = 0;
const pending = ref<{ id: number; name: string }[]>([]);
const failures = ref<{ id: number; name: string; message: string }[]>([]);
const preview = ref<InstanceType<typeof FilePreviewDialog>>();

function chooseFile() {
  wrapper.value?.querySelector<HTMLInputElement>('input[type="file"]')?.click();
}
function dismissFailure(id: number) {
  failures.value = failures.value.filter(item => item.id !== id);
}

const effectiveLimit = computed(() => (props.multiple ? props.limit : 1));
// 按文件名判类型（URL 带查询串，靠 URL 尾巴认扩展名不准）。放在 rebuildList 之前：immediate watch 会在这里就调用它
const isImageName = (name?: string) => /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name || '');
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
// 有多个上传同时返回时，父表单会在下一次渲染才回传 v-model。
let emittedValue: string | undefined;
const urls = () => (emittedValue ?? props.modelValue ?? '').split(',').filter(Boolean);
function updateUrls(next: string[]) {
  const value = next.join(',');
  emittedValue = value;
  emit('update:modelValue', value);
  void nextTick(() => { if (emittedValue === value) emittedValue = undefined; });
}
const toList = () => urls().map((u, i) => ({ name: fileNameOf(u) || `文件${i + 1}`, url: u }));
const fileList = ref<any[]>([]);
// 敏感附件缩略图/预览用短时签名链接展示;v-model 始终存原始 URL(令牌会过期,不入库)
// 【请求序号】快速连传/连删时会并发几次重建，先发的慢响应后到会把新列表盖回旧的（B140）；只认最后一次。
// 令牌 5 分钟过期：点大图/下载时 onPreview/download 都会重新取签名，缩略图已加载的不受影响。
let rebuildSeq = 0;
async function rebuildList() {
  const mine = ++rebuildSeq;
  const list = toList().map((it) => ({ ...it, raw: it.url }));
  // 图片才需要签名链接做缩略图；PDF / Excel 用类型图（#164），点开时 onPreview 按 raw 现取签名
  for (const it of list) {
    if (isImageName(it.name)) {
      try { it.url = await signedUrl(it.raw); } catch { it.url = fileTile(it.name); }
    } else {
      it.url = fileTile(it.name);
    }
  }
  if (mine === rebuildSeq) fileList.value = list;
}
watch(() => props.modelValue, value => {
  if (value !== emittedValue) failures.value = [];
  void rebuildList();
}, { immediate: true });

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
  let room = effectiveLimit.value - urls().length - inFlight;
  if (room <= 0) return 'full'; // 本框已满：不吃这次粘贴，交给栈里下一个（原来会在这弹警告并中断，多个上传框会连弹好几条）
  (e as any)._fuHandled = true;
  e.preventDefault();
  for (const f of files) {
    if (room <= 0) { ElMessage.warning(`最多上传 ${effectiveLimit.value} 个文件`); break; }
    room -= 1;
    startFile(f);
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
  const max = effectiveLimit.value - urls().length - inFlight;
  if (files.length > max) ElMessage.warning(`最多上传 ${effectiveLimit.value} 个文件`);
  Array.from(files).slice(0, Math.max(max, 0)).forEach(startFile);
}

function receiveReceipt(files: File[]) {
  if(files.length !== 1) { ElMessage.warning('每张水单只接收一份回单'); return; }
  startFile(files[0]);
}
// 文件选择器由 el-upload 处理 Promise 成败；粘贴和拖入使用同一请求及反馈。
function requestUpload({ file }: UploadRequestOptions) {
  return uploadFile(file);
}
function startFile(file: File) {
  void uploadFile(file).catch(() => {});
}
async function uploadFile(original: File) {
  if (!props.dropZone && urls().length + inFlight >= effectiveLimit.value) {
    const message = `最多上传 ${effectiveLimit.value} 个文件`;
    ElMessage.warning(message);
    throw new Error(message);
  }
  if (props.dropZone && inFlight) {
    ElMessage.warning('回单正在上传，请稍候');
    throw new Error('回单正在上传');
  }
  if (props.dropZone && !/^(image\/(png|jpeg|webp)|application\/pdf)$/.test(original.type) && !/\.(png|jpe?g|webp|pdf)$/i.test(original.name)) {
    ElMessage.warning('请选择回单图片或 PDF');
    throw new Error('请选择回单图片或 PDF');
  }
  const id = ++uploadId;
  inFlight++; emit('busy', true);
  // 大图先在浏览器里压小再传（Grace 反馈上传要等 1-2 分钟；实测服务器侧 2MB 只要 2.9s，
  // 瓶颈是整张手机原图走用户上行带宽）。压不动/不该压时 compressImage 原样返回。
  try {
    if (props.dropZone && urls().length) {
      try { await ElMessageBox.confirm('用新原件更换当前水单？保存本张明细后生效。','更换回单',{type:'warning'}); } catch { return; }
    }
    pending.value.push({ id, name: original.name });
    failures.value = failures.value.filter(item => item.name !== original.name);
    const file = props.dropZone ? original : await compressImage(original);
    // uploadApi：长超时（B089）+ 上传前查大小，超上限直接说清多大、不发请求（#164）
    const res: any = await uploadApi.upload(file, props.recognizePaymentReceipt ? { sensitive: true, paymentReceipt: true } : { sensitive: props.sensitive });
    const url = res.data?.url ?? res.url;
    if (!mounted) return;
    const next = props.multiple ? [...urls(), url] : [url];
    updateUrls(next);
    const recognition = (res.data ?? res).recognition;
    if (props.recognizePaymentReceipt) emit('receiptRead', { url, ...recognition });
    emit('fileUploaded', { file, url, recognition });
    ElMessage.success('上传成功');
    return res;
  } catch (e: any) {
    if (!mounted) return;
    // #164：超限 / 413 说清是文件太大；errToast 与全局拦截器同句去重，不再一错弹两条（「网络错误」+「上传失败」）
    const message = uploadErrMsg(e);
    failures.value.push({ id, name: original.name, message });
    errToast(message);
    throw e;
  } finally {
    pending.value = pending.value.filter(job => job.id !== id);
    inFlight--;
    if (mounted) emit('busy', inFlight > 0);
  }
}
// el-upload 内部对新增项也用 raw 存原生 File,故仅认字符串型 raw(我们回填的原始 URL)
const origUrlOf = (file: any) => (typeof file.raw === 'string' ? file.raw : file.url);
function onRemove(file: any) {
  const orig = origUrlOf(file);
  updateUrls(urls().filter((u) => u !== orig));
}
function onPreview(file: any) {
  if (typeof file.raw === 'string') void preview.value?.open(file.raw, file.name);
}
function onExceed(files: File[]) { if(props.dropZone){receiveReceipt(files);return}  ElMessage.warning(`最多上传 ${effectiveLimit.value} 个文件`); }
</script>

<style scoped>
.fu-status { display: grid; gap: 4px; }
.fu-status:empty { display: none; }
.fu-progress, .fu-failure { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; padding: 5px 8px; font-size: 13px; line-height: 1.5; overflow-wrap: anywhere; }
.fu-progress { color: var(--el-color-primary); }
.fu-failure { background: var(--el-color-danger-light-9); color: var(--el-text-color-primary); border-left: 3px solid var(--el-color-danger); }
.fu-failure button { color: var(--el-color-primary); background: none; border: 0; padding: 3px; font: inherit; text-decoration: underline; cursor: pointer; }
.file-upload :deep(.el-upload--picture-card),
.file-upload :deep(.el-upload-list--picture-card .el-upload-list__item) { width: 88px; height: 88px; }
.up-tip { font-size: 13px; color: var(--el-text-color-secondary); }
.fu-wrap { outline: none; }.receipt-drop{width:100%;padding:15px;border:1px dashed #7894a8;background:#f4f7f9;border-radius:5px}.receipt-drop:focus-within{border-color:#234969}.drop-label{display:block;margin-bottom:8px;color:#29445b}
.fu-hint { font-size: 12px; color: var(--el-text-color-placeholder); margin-top: 2px; }
.fu-item { display: flex; align-items: center; gap: 8px; width: 100%; padding: 0 4px; }
.fu-name { flex: 1; min-width: 0; text-align: left; text-overflow: ellipsis; white-space: nowrap; overflow: hidden; }
button.fu-name, .fu-preview { color: var(--el-color-primary); background: transparent; border: 0; font: inherit; cursor: pointer; }
button.fu-name:hover, .fu-preview:hover span { text-decoration: underline; }
.fu-readonly { display: grid; gap: 4px; }
.fu-readonly--cards { display: flex; flex-wrap: wrap; gap: 8px; }
.fu-preview { display: inline-flex; align-items: center; gap: 4px; padding: 4px; max-width: 100%; text-align: left; }
.fu-preview img { width: 56px; height: 40px; object-fit: contain; }
.fu-readonly--cards .fu-preview { flex-direction: column; width: 88px; border: 1px solid var(--el-border-color); border-radius: 4px; }
.fu-readonly--cards img { width: 76px; height: 62px; }
.fu-preview span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
.fu-del { flex-shrink: 0; }
</style>
