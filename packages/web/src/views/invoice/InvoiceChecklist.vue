<template>
  <section class="ticket-check" aria-label="单票核对" :aria-busy="loading">
    <div v-if="error" class="read-error" role="alert">{{ error }} <el-button link @click="reload">重新读取</el-button></div>
    <div v-else-if="!sheet" class="reading" role="status">正在读取单票核对…</div>
    <template v-if="sheet">
      <div class="check-bar">
        <div class="check-conclusion" :class="sheet.summary.closed ? 'complete' : sheet.summary.has_restricted ? 'restricted' : 'pending'">
          <strong>单票核对</strong><span :title="sheet.summary.headline" aria-live="polite">{{ sheet.summary.headline }}</span>
        </div>
        <div v-if="!expanded" class="stage-strip"><span v-for="(s,i) in sheet.stages" :key="s.key" :class="'state-'+s.status" :title="s.summary"><i />{{ shortNames[i] }}</span></div>
        <span class="archive-count">原件 {{ sheet.summary.archive_count }}/{{ sheet.summary.archive_required }}</span>
        <button type="button" class="toggle" :aria-expanded="expanded" @click="expanded = !expanded">{{ expanded ? '收起' : '展开核对与原件' }} <span aria-hidden="true">{{ expanded ? '▴' : '▾' }}</span></button>
        <el-dropdown trigger="click" @command="(cmd: string) => cmd==='refresh' ? reload() : download()">
          <button type="button" class="more" aria-label="核对清单更多操作">更多 ▾</button>
          <template #dropdown><el-dropdown-menu><el-dropdown-item command="refresh">刷新</el-dropdown-item><el-dropdown-item command="download">导出核对清单</el-dropdown-item></el-dropdown-menu></template>
        </el-dropdown>
      </div>
      <div v-if="expanded" class="check-body">
        <div class="stage-choices" aria-label="按环节查看">
          <button v-for="s in sheet.stages" :key="s.key" type="button" :class="['stage-choice','state-'+s.status,{active:filter===s.key}]" :aria-pressed="filter===s.key" @click="filter=filter===s.key ? null : s.key">
            <strong><i />{{ s.title }}</strong><small>{{ s.summary }}</small>
          </button>
        </div>
        <div class="section-head"><h4>{{ filter ? selectedStages[0]?.title : '本票核对事项' }}</h4>
          <button v-if="filter" type="button" class="text-btn" @click="filter=null">查看全部环节</button>
          <label><input v-model="showDone" type="checkbox"> 显示已完成的 {{ doneCount }} 项</label>
        </div>
        <ul v-fit-table class="items">
          <li v-for="item in visibleItems" :key="item.key">
            <div class="item-main"><strong>{{ item.title }}</strong><span :class="['flag','state-'+item.status]">{{ item.state_label }}</span><small>{{ item.scope }}</small></div>
            <div class="item-detail">{{ item.detail }} <small>{{ item.owner }}</small></div>
            <div class="item-action">
              <button v-if="item.action" type="button" class="act" :disabled="busy.has(item.key)" @click="act(item.action,item.key)">{{ busy.has(item.key) ? '上传中…' : item.action.label }}</button>
              <!-- 次操作入口（如「货款收汇」行同时挂「核实扣费/登记扣费」）：与主按钮并排，主操作不被挤掉 -->
              <button v-if="item.secondary_action" type="button" class="act" :disabled="busy.has(item.key)" @click="act(item.secondary_action,item.key)">{{ item.secondary_action.label }}</button>
              <button v-for="(url,i) in item.files" :key="url" type="button" class="text-btn" @click="preview?.open(url,item.title)">查看凭证{{ item.files!.length>1 ? i+1 : '' }}</button>
            </div>
          </li>
        </ul>
        <p v-if="!visibleItems.length" class="empty">{{ selectedStages.some(s=>s.status==='restricted') ? '此环节需相应岗位核对。' : '当前没有待办事项。' }}</p>
        <div class="section-head archive-title"><h4>本票原件</h4><span>已齐 {{ sheet.summary.archive_count }} / {{ sheet.summary.archive_required }} 类</span></div>
        <ul v-fit-table class="archives"><li v-for="bucket in sheet.archives" :key="bucket.kind">
          <strong>{{ bucket.kind }}</strong>
          <div class="file-list">
            <span v-for="f in bucket.source_files" :key="f.url"><button type="button" class="text-btn" @click="preview?.open(f.url,f.name)">{{ f.name }}</button><small>{{ f.source }}</small></span>
            <span v-for="f in bucket.uploaded_docs" :key="f.id"><button type="button" class="text-btn" @click="preview?.open(f.url,f.name)">{{ f.name }}</button>
              <el-popconfirm v-if="f.can_delete" :title="'删除本票归档的「'+f.name+'」？'" confirm-button-text="删除" cancel-button-text="取消" @confirm="removeDoc(f.id,bucket.kind)">
                <template #reference><button type="button" class="remove" :disabled="busy.has(bucket.kind)">删除</button></template>
              </el-popconfirm></span>
            <!-- 系统核验记录：报关单 / 采购发票在税务系统已导入的对账单，视为原件齐备（2026-12-09 三源联动） -->
            <div v-for="record in bucket.linked_records || []" :key="record.label + '|' + record.route" class="linked-record">
              <span class="linked-check" aria-hidden="true">✓</span>
              <span class="linked-text">
                <strong>{{ record.label }}</strong>
                <small>{{ record.detail }}</small>
              </span>
              <button type="button" class="text-btn linked-view" @click="act({ type: 'route', label: '查看', route: record.route }, bucket.kind)">查看</button>
            </div>
            <small v-if="!bucket.source_files.length && !bucket.uploaded_docs.length && !(bucket.linked_records?.length)">{{ bucket.required ? '待补原件' : '选填' }}</small>
          </div>
          <button v-if="canArchive" type="button" class="act" :aria-label="'上传'+bucket.kind" :disabled="busy.has(bucket.kind)" @click="pick(bucket.kind,bucket.kind)">{{ busy.has(bucket.kind) ? '处理中…' : '上传' }}</button>
        </li></ul>
      </div>
    </template>
    <input ref="fileInput" hidden type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.xlsx,.xls" @change="upload">
    <FilePreviewDialog ref="preview" />
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import type { CheckAction, CheckStage, InvoiceCheckResponse } from '@i9/types';
import { exportInvoiceApi } from '@/api/exportInvoice';
import { errToast } from '@/api';
import { currentCompany } from '@/utils/companyScope';
import { vFitTable } from '@/utils/tableFit';
import { checkUploadSize } from '@/api/upload';
import { exportDocExcel } from '@/utils/docExcel';
import FilePreviewDialog from '@/components/FilePreviewDialog.vue';

const props = defineProps<{invoiceId: number; canArchive: boolean; defaultExpanded?: boolean; refreshKey?: number}>();
const emit = defineEmits<{ action: [action: CheckAction]; archived: [id: number] }>();
const router = useRouter();
const sheet = ref<InvoiceCheckResponse | null>(null), error = ref(''), loading = ref(false);
const expanded = ref(!!props.defaultExpanded), showDone = ref(false), filter = ref<CheckStage['key'] | null>(null);
const shortNames = ['货款','结汇','结算','退税'];
const selectedStages = computed(() => (sheet.value?.stages || []).filter(s => !filter.value || filter.value === s.key));
const items = computed(() => selectedStages.value.flatMap(s => s.items));
const doneCount = computed(() => items.value.filter(i => i.status === 'done').length);
const visibleItems = computed(() => items.value.filter(i => showDone.value || i.status !== 'done'));
const fileInput = ref<HTMLInputElement>(), preview = ref<InstanceType<typeof FilePreviewDialog>>();
const busy = reactive(new Set<string>());
let sequence = 0, active = true;
let selection: { invoice: number; kind: string; key: string; receipt?: number } | undefined;
async function reload() {
  const seq = ++sequence; loading.value = true; error.value = '';
  try {
    const response = await exportInvoiceApi.check(props.invoiceId);
    if (active && seq === sequence) sheet.value = response.data;
  } catch (e: any) {
    if (active && seq === sequence) { error.value = e?.response?.data?.msg || '单票核对读取失败'; sheet.value = null; }
  } finally { if (seq === sequence) loading.value = false; }
}
watch(() => props.invoiceId, () => {
  sheet.value = null; filter.value = null; expanded.value = !!props.defaultExpanded;
  busy.clear(); showDone.value = false; selection = undefined; void reload();
}, { immediate: true });
watch(() => props.defaultExpanded, value => { expanded.value = !!value; });
watch(() => props.refreshKey, reload);
onBeforeUnmount(() => { active = false; sequence++; });
defineExpose({ reload });
function act(action: CheckAction, key: string) {
  if (action.type === 'upload_receipt_slip') return pick('收汇水单',key,action.receipt_id);
  if (action.type === 'route') {
    const url = new URL(router.resolve(action.route).href, window.location.origin);
    if (currentCompany.value) url.searchParams.set('invoice_company', String(currentCompany.value.id));
    window.open(url.pathname + url.search + url.hash, '_blank', 'noopener');
    return;
  }
  emit('action',action);
}
function pick(kind: string, key: string, receipt?: number) {
  if (!props.canArchive || busy.has(key) || !fileInput.value) return;
  selection = { invoice: props.invoiceId, kind, key, receipt };
  fileInput.value.multiple = !receipt; fileInput.value.value = ''; fileInput.value.click();
}
async function upload(event: Event) {
  const target = selection, field = event.target as HTMLInputElement, files = Array.from(field.files || []);
  field.value = ''; selection = undefined;
  if (!target || target.invoice !== props.invoiceId || busy.has(target.key) || !files.length) return;
  for (const file of files) { const issue = checkUploadSize(file); if (issue) { errToast(issue.message); return; } }
  busy.add(target.key); let saved = 0;
  try {
    for (const file of files) { await exportInvoiceApi.archive(target.invoice,target.kind,file,target.receipt?.toString()); saved++; }
    ElMessage.success(target.kind + '已上传');
  } catch (e: any) { errToast((saved ? '已上传 '+saved+' 份。' : '') + (e?.response?.data?.msg || '上传失败')); }
  finally {
    if (active && props.invoiceId === target.invoice) {
      busy.delete(target.key);
      if (saved) { await reload(); emit('archived',target.invoice); }
    }
  }
}
async function removeDoc(docId: number, kind: string) {
  const id = props.invoiceId;
  if (busy.has(kind) || !sheet.value?.archives.some(b => b.uploaded_docs.some(d => d.id === docId && d.can_delete))) return;
  busy.add(kind);
  try {
    await exportInvoiceApi.removeCheckDoc(id,docId);
    if (active && props.invoiceId === id) { await reload(); ElMessage.success('归档原件已删除'); }
  } catch (e: any) { errToast(e?.response?.data?.msg || '删除失败'); }
  finally { if (active && props.invoiceId === id) busy.delete(kind); }
}
function download() {
  const data = sheet.value; if (!data) return;
  exportDocExcel({ sheetName: '单票核对', title: '单票核对 · '+data.invoice_no, filename: data.invoice_no+'-单票核对.xls',
    blocks: [
      { kind:'table', title:'本票进度', head:['出口合同号','办理进度','必需原件','业务待办','缺少原件'],
        rows:[[data.invoice_no,data.summary.headline,data.summary.archive_count+'/'+data.summary.archive_required,data.summary.blockers.join('、'),data.summary.missing_archives.join('、')]] },
      { kind:'table', title:'业务核对', head:['环节','事项','对应单据','进度','说明','经办岗位'],
        rows:data.stages.flatMap(s => s.items.length ? s.items.map(i => [s.title,i.title,i.scope,i.state_label,i.detail,i.owner]) : [[s.title,'','',s.summary,'','']]) },
      { kind:'table', title:'本票原件', head:['类别','核对结果','文件及来源'], rows:data.archives.map(b => {
        const linked = b.linked_records ?? [];
        const files = [...b.source_files.map(f=>f.name+'（'+f.source+'）'), ...b.uploaded_docs.map(f=>f.name)];
        // 系统核验记录（三源联动）与手工原件同口径计入核对结果与来源列，保证页面与导出一致
        const result = linked.length ? '系统核验：'+linked.map(r=>r.label).join('；')
          : b.status==='todo' ? '待补原件' : files.length ? '已有原件' : '选填';
        const sources = [...files, ...linked.map(r=>r.label+'：'+r.detail+'（'+r.route+'）')];
        return [b.kind, result, sources.join('、')];
      }) },
    ] });
}
</script>
<style scoped>
.ticket-check { container: ticket / inline-size; --line:var(--el-border-color-lighter); --ink:var(--indigo,#1e3a5f); margin-bottom:14px; border:1px solid var(--line); border-radius:8px; overflow:hidden; }
.check-bar { display:flex; align-items:center; gap:12px; padding:8px 12px; background:#faf8f3; min-height:40px; box-sizing:border-box; }
.check-conclusion { display:flex; align-items:baseline; gap:9px; min-width:0; flex:1; }
.check-conclusion strong,.section-head h4 { color:var(--ink); white-space:nowrap; margin:0; font-size:14px; }
.check-conclusion.pending span { color:#845018; }
.check-conclusion.restricted span { color:#546477; }
.check-conclusion span { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; font-size:13px; }
.complete span { color:#226748; }
.stage-strip,.stage-choice strong { display:flex; align-items:center; gap:7px; }
.stage-strip span,.archive-count,.section-head span,.section-head label { font-size:12px; white-space:nowrap; }
.state-done { --signal:#397b5d; --surface:#eef6f0; }
.state-todo { --signal:#a14d24; --surface:#fbefe6; }
.state-warn { --signal:#896719; --surface:#faf3da; }
.state-restricted { --signal:#657080; --surface:#eef1f3; }
.stage-strip i,.stage-choice i { display:inline-block; width:7px; height:7px; border-radius:50%; background:var(--signal); }
.stage-strip i { margin-right:4px; }
.ticket-check button { cursor:pointer; font:inherit; }
.ticket-check button:disabled { opacity:.55; cursor:default; }
.toggle,.more,.act,.text-btn,.remove { color:var(--ink); border:0; background:none; border-radius:4px; }
.toggle,.act { background:white; border:1px solid var(--el-border-color); padding:4px 9px; white-space:nowrap; }
.more,.text-btn,.remove { padding:3px 4px; }
.ticket-check button:focus-visible { outline:2px solid var(--ink); outline-offset:1px; }
.ticket-check button:hover:enabled { background:#edf1f6; }
.check-body { border-top:1px solid var(--line); padding:14px; }
.stage-choices { display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px; }
.stage-choice { padding:9px 12px; border:1px solid var(--line);border-radius:6px;text-align:left;background:white; }
.stage-choice.active { border-color:var(--ink);background:#f3f6fa; }
.stage-choice small { display:block; margin:3px 0 0 14px; }
.items,.archives { list-style:none; padding:0; margin:0; overflow-wrap:anywhere; }
:is(.items,.archives):not([data-screen-fit]) { overflow-x:auto; }
:is(.items,.archives):not([data-screen-fit]) li { min-width:554px; }
:is(.items,.archives)[data-screen-fit] li > * { min-width:0; }
:is(.items,.archives)[data-screen-fit] .act { max-width:100%; white-space:normal; overflow-wrap:anywhere; }
.items li { display:grid;grid-template-columns:minmax(170px,1.15fr) minmax(180px,1fr) 176px;align-items:center;gap:12px;border-top:1px solid var(--line);padding:8px 2px; }
.item-main { display:flex;align-items:center;gap:5px 7px;flex-wrap:wrap; }
.item-main small { width:100%; }
.ticket-check small,.section-head span,.archive-count,.empty { color:var(--el-text-color-secondary); }
.flag { font-size:12px;color:var(--signal);background:var(--surface);border-radius:4px;padding:1px 5px; }
.item-detail { font-size:13px; }.item-detail small { display:block; }
/* 操作列定宽 176px（预留双按钮）；右对齐，无按钮行也不会让说明列向右漂移 */
.item-action,.file-list>span { display:flex;align-items:center;gap:6px;flex-wrap:wrap; }
.item-action { justify-content:flex-end; }
.section-head { display:flex;align-items:center;gap:8px;margin:15px 0 6px; }.section-head label,.archive-title span { margin-left:auto; }
.archives li { display:grid;grid-template-columns:120px 1fr auto;align-items:center;gap:12px;padding:6px 2px;border-top:1px solid var(--line); }
.file-list { min-width:0; }.file-list button { overflow-wrap:anywhere;text-align:left; }.remove { color:var(--el-color-danger); }
/* 系统核验条（三源联动）：浅绿底 + 绿色对勾，与「待补原件」空态互斥 */
.linked-record { display:flex;align-items:center;gap:8px;width:100%;padding:5px 9px;border-radius:5px;background:#eef6f0;border:1px solid #cfe6da;box-sizing:border-box; }
.linked-check { display:grid;place-items:center;width:16px;height:16px;border-radius:50%;background:#397b5d;color:#fff;font-size:11px;flex:none; }
.linked-text { display:flex;flex-direction:column;min-width:0;flex:1; }
.linked-text strong { color:#226748;font-size:13px; }
.linked-text small { color:var(--el-text-color-secondary);overflow-wrap:anywhere; }
.linked-view { color:var(--indigo);white-space:nowrap; }
.reading,.read-error,.empty { padding:8px 12px;margin:0;font-size:13px; }.read-error {color:#9e4c27;}
@container ticket (max-width:920px) { .stage-strip { display:none; } }
@container ticket (max-width:650px) {
  .check-bar { gap:5px 8px; flex-wrap:wrap; }
  .check-conclusion { flex:1 1 100%; }
  .check-conclusion span { white-space:normal; }
  .check-body { padding:9px; }
  .stage-choices { grid-template-columns:repeat(2,minmax(0,1fr)); }
  .section-head { flex-wrap:wrap; }
  .items[data-screen-fit] li { grid-template-columns:minmax(0,1fr) 176px; gap:4px; }
  .items[data-screen-fit] .item-detail { grid-row:2; grid-column:1/-1; }
  .items[data-screen-fit] .item-action { grid-column:2; grid-row:1; }
  .archives[data-screen-fit] li { grid-template-columns:90px minmax(0,1fr) auto; gap:4px; }
}
@container ticket (max-width:440px) {
  .items[data-screen-fit] li { grid-template-columns:minmax(0,1fr); }
  .items[data-screen-fit] .item-action { grid-area:auto; }
  .archives[data-screen-fit] li { grid-template-columns:minmax(0,1fr) auto; }
  .archives[data-screen-fit] .file-list { grid-column:1/-1; grid-row:2; }
}
</style>
