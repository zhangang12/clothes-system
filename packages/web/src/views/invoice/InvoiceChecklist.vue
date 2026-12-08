<template>
  <el-dialog v-model="visible" title="单票核对" width="min(1120px, 96vw)" append-to-body destroy-on-close>
    <div v-loading="loading" class="sheet">
      <el-alert v-if="error" type="error" :title="error" :closable="false"><el-button @click="open">重新读取</el-button></el-alert>
      <template v-if="sheet">
        <div class="toolbar"><strong>出口合同号　{{ sheet.invoice_no }}</strong><el-button size="small" @click="download">导出核对清单</el-button></div>
        <el-table :data="sheet.rows" border size="small" class="checks">
          <el-table-column prop="item" label="核对事项" width="120" />
          <el-table-column prop="scope" label="对应单据" min-width="160" />
          <el-table-column label="进度" width="118"><template #default="{row}"><el-tag size="small" :type="/待|部分|草稿|尚无/.test(row.state) ? 'warning' : 'success'">{{ row.state }}</el-tag></template></el-table-column>
          <el-table-column prop="detail" label="核对内容" min-width="205" />
          <el-table-column prop="owner" label="经办岗位" width="98" />
          <el-table-column label="办理及原件" class-name="doc-action-cell" width="189">
            <template #default="{ row }">
              <RowActions :items="checkActions(row)" :context="row.item" />
            </template>
          </el-table-column>
        </el-table>
        <div v-if="canArchive" ref="archiveBox" class="toolbar">
          <strong>补充本票原件</strong>
          <el-select v-model="kind" aria-label="原件类别" style="width:150px"><el-option v-for="k in sheet.kinds" :key="k" :value="k" /></el-select>
          <el-button :loading="posting" @click="pickFile()">选择附件归档</el-button>
          <input ref="input" hidden type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.xlsx,.xls" @change="archive" />
        </div>
      </template>
    </div>
    <FilePreviewDialog ref="preview" />
  </el-dialog>
</template>
<script setup lang="ts">
import RowActions, { type RowAction } from '@/components/RowActions.vue';
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { exportInvoiceApi } from '@/api/exportInvoice';
import { errToast } from '@/api';
import { checkUploadSize } from '@/api/upload';
import { exportDocExcel } from '@/utils/docExcel';
import FilePreviewDialog from '@/components/FilePreviewDialog.vue';

const props = defineProps<{invoiceId: number; canArchive: boolean}>();
const emit = defineEmits<{section:[key:string]}>();
const router = useRouter();
const visible = ref(false), loading = ref(false), posting = ref(false), error=ref('');
const sheet = ref<any>(null), kind = ref('报关单'), input=ref<HTMLInputElement>(), archiveBox=ref<HTMLElement>();
const preview=ref<InstanceType<typeof FilePreviewDialog>>();
async function open() {
  visible.value=true; loading.value=true; error.value=''; sheet.value=null;
  try { sheet.value=(await exportInvoiceApi.check(props.invoiceId)).data; }
  catch(e:any) { error.value=e?.response?.data?.msg || '读取核对清单失败'; }
  finally { loading.value=false; }
}
defineExpose({ open });
let receiptId: string|undefined;
function pickFile(id?: string) { receiptId=id; input.value?.click(); }
function act(path:string) {
  if (path.startsWith('receipt-file/')) {pickFile(path.split('/')[1]); return;}
  if (path === 'archive') { archiveBox.value?.scrollIntoView({block:'center'}); return; }
  visible.value=false;
  if (path.startsWith('/')) { void router.push(path); return; }
  emit('section',path);
}
async function archive(e:Event) {
  const field=e.target as HTMLInputElement, file=field.files?.[0]; field.value='';
  if (!file || posting.value) return;
  const err=checkUploadSize(file); if (err) {errToast(err.message); return;}
  posting.value=true;
  try { await exportInvoiceApi.archive(props.invoiceId,receiptId ? '收汇水单' : kind.value,file,receiptId); await open(); ElMessage.success('已归档到本票'); }
  catch(e:any) {errToast(e?.response?.data?.msg || '原件归档失败');}
  finally {posting.value=false;}
}
function download() {
  const s=sheet.value;
  exportDocExcel({sheetName:'单票核对',title:'单票核对 · '+s.invoice_no,filename:s.invoice_no+'-单票核对.xls',
    blocks:[{kind:'table',head:['核对事项','对应单据','进度','核对内容','经办岗位','办理方法','原件份数'],
      rows:s.rows.map((r:any)=>[r.item,r.scope,r.state,r.detail,r.owner,r.action,r.files?.length || 0])},
      {kind:'table',title:'本票补充原件',head:['资料类别','文件名称'],rows:s.documents.map((d:any)=>[d.kind,d.original_name])}]});
}

function checkActions(row: any): RowAction[] {
  const canFile = row.path === 'archive' || row.path?.startsWith('receipt-file/');
  const items: RowAction[] = (row.files || []).map((url: string, i: number) => ({
    label: row.files.length > 1 ? '原件' + (i + 1) : '原件', run: () => preview.value?.open(url, row.item),
  }));
  if (row.path && (!canFile || props.canArchive)) items.unshift({ label: row.action, run: () => act(row.path) });
  return items;
}
</script>
<style scoped>
.sheet{min-height:90px}.toolbar{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin:12px 0}.toolbar strong{margin-right:auto}.checks{margin:12px 0}
</style>
