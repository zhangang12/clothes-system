<template>
  <el-dialog v-model="visible" title="预付款水单明细" width="min(820px, 96vw)" destroy-on-close>
    <template #header="{ titleId, titleClass }">
      <DialogHeading :title-id="titleId" :title-class="titleClass" title="预付款水单明细">
        <CompanyTransferButton v-if="target" kind="prepayment" :source="target" size="small" plain @transferred="visible = false; emit('transferred')" />
      </DialogHeading>
    </template>
    <div v-loading="loading" class="slips">
      <p>
        <template v-if="payerName">我方抬头 {{ payerName }}　</template>预付款 #{{ target?.id }}　登记金额 ¥{{ money(target?.amount) }}　已分摊 ¥{{
          money(data.allocated)
        }}　待补 ¥{{ money(data.pending) }}
        <!-- #214：付款水单 OCR 识别的流水号（存在预付款单头，随列表带出） -->
        <template v-if="target?.bank_serial_no">　水单流水号 {{ target.bank_serial_no }}</template>
      </p>
      <CompanyAssignmentHistory v-if="target" kind="prepayment" :doc-id="target.id" />
      <div class="dialog-section-bar">
        <h3>银行回单</h3>
        <el-button v-if="editable && !form" type="primary" size="small" :disabled="loading || saving || failed" @click="edit()">新增水单</el-button>
      </div>
      <el-table :data="data.items" size="small" border empty-text="尚未登记水单">
        <el-table-column label="水单原件" width="90">
          <template #default="{ row }">
            <el-link type="primary" @click="preview?.open(row.slip_url, '预付款水单')">预览</el-link>
          </template>
        </el-table-column>
        <el-table-column label="回单总额" min-width="96">
          <template #default="{ row }">
            {{ row.receipt_total == null ? '待核实' : money(row.receipt_total) }}
          </template>
        </el-table-column>
        <el-table-column label="本单分摊" min-width="96">
          <template #default="{ row }">
            {{ row.allocated_amount == null ? '待核实' : money(row.allocated_amount) }}
          </template>
        </el-table-column>
        <el-table-column prop="remark" label="备注" min-width="150" />
        <el-table-column v-if="editable" label="操作" class-name="doc-action-cell" width="64">
          <template #default="{ row }">
            <el-button link type="primary" :disabled="saving || loading" @click="edit(row)">
              更正
            </el-button>
          </template>
        </el-table-column>
      </el-table>
      <el-form v-if="editable && form" label-position="top" @submit.prevent>
        <strong>{{ form.isNew ? '补录水单' : '更正本张水单' }}</strong>
        <el-form-item label="银行回单原件">
          <FileUpload
            :model-value="form.slip_url" @update:model-value="setSlip" recognize-payment-receipt @receipt-read="applyRecognition"
            :key="editorKey" drop-zone @busy="uploading=$event"
            sensitive
            accept="image/*,.pdf"
            :limit="1"
            list-type="picture"
          />
        </el-form-item>
        <el-button v-if="!form.isNew && form.slip_url && form.slip_url === savedUrl" size="small" :disabled="uploading || saving" @click="readSaved">识别已有原件</el-button>
        <p role="status">{{ uploading ? '正在上传并识别银行回单…' : recognitionNote }}</p>
        <div class="amounts">
          <el-form-item label="回单总额">
            <el-input-number v-model="form.receipt_total" :disabled="uploading" @change="editTotal" :min="0" :precision="4" :controls="false" />
          </el-form-item>
          <el-form-item label="本申请分摊金额">
            <el-input-number v-model="form.allocated_amount" :disabled="uploading" @change="automaticAllocation = false" :min="0" :precision="4" :controls="false" />
          </el-form-item>
        </div>
        <el-form-item label="备注">
          <el-input v-model="form.remark" :maxlength="255" placeholder="说明本笔回单在该申请中的用途" />
        </el-form-item>
        <p>同一回单涉及多笔申请时，各申请的分摊金额由财务另行核对。</p>
        <div class="section-action-group form-actions">
          <el-button :disabled="saving" @click="form = null">取消编辑</el-button>
          <el-button type="primary" :loading="saving" :disabled="uploading" @click="save">保存本张明细</el-button>
        </div>
      </el-form>
      <details v-if="data.history.length">
        <summary>更正与登记记录（{{ data.history.length }}）</summary>
        <el-table :data="data.history" size="small">
          <el-table-column label="时间 / 人员" min-width="145">
            <template #default="{ row }">
              {{ new Date(row.created_at).toLocaleString() }}
              <br />
              {{ row.changed_by_name || (row.changed_by ? '#' + row.changed_by : '历史记录') }}
            </template>
          </el-table-column>
          <el-table-column label="版本 / 原件" width="100">
            <template #default="{ row }">
              v{{ row.revision }}　
              <el-link @click="preview?.open(row.slip_url, '当时的水单')">预览</el-link>
            </template>
          </el-table-column>
          <el-table-column label="回单 / 分摊" min-width="100">
            <template #default="{ row }">
              {{ row.receipt_total == null ? '待核实' : money(row.receipt_total) }} /
              {{ row.allocated_amount == null ? '待核实' : money(row.allocated_amount) }}
            </template>
          </el-table-column>
          <el-table-column prop="remark" label="当时的备注" />
        </el-table>
      </details>
      <el-button v-if="failed" @click="load()">重新读取</el-button>
    </div>
    <FilePreviewDialog ref="preview" />
  </el-dialog>
</template>

<script setup lang="ts">
import DialogHeading from '@/components/DialogHeading.vue';
import CompanyTransferButton from '@/components/CompanyTransferButton.vue';
import CompanyAssignmentHistory from '@/components/CompanyAssignmentHistory.vue';
import { computed, ref } from 'vue';
import { ElMessage } from 'element-plus';
import FileUpload from '@/components/FileUpload.vue';
import FilePreviewDialog from '@/components/FilePreviewDialog.vue';
import { prepaymentApi } from '@/api/payment';
import { companyOptions } from '@/utils/companyScope';

defineProps<{ editable: boolean }>();
const emit = defineEmits<{ changed: []; transferred: [] }>();
const preview = ref<InstanceType<typeof FilePreviewDialog>>();
const visible = ref(false),
  loading = ref(false),
  saving = ref(false),
  failed = ref(false);
const uploading = ref(false);
const target = ref<any>(null),
  form = ref<any>(null);
const payerName = computed(() => companyOptions.value.find((c) => c.id === Number(target.value?.company_id))?.name || '');
const blank = () => ({ items: [] as any[], history: [] as any[], allocated: 0, pending: 0 });
const data = ref(blank());
const money = (n: unknown) =>
  Number(n ?? 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
let generation = 0;
function open(row: any) {
  ++generation;
  target.value = row;
  form.value = null;
  data.value = blank();
  data.value.pending = +row.amount;
  visible.value = true;
  load();
}
async function load() {
  const ticket = generation;
  loading.value = true;
  failed.value = false;
  try {
    const res = await prepaymentApi.slips(target.value.id);
    if (ticket === generation) data.value = res.data;
  } catch (e: any) {
    if (ticket === generation) {
      failed.value = true;
      ElMessage.error(e?.response?.data?.msg ?? '读取水单失败');
    }
  } finally {
    if (ticket === generation) loading.value = false;
  }
}
const editorKey = ref(0), savedUrl = ref('');
async function readSaved() {
  const f = form.value, key = editorKey.value;
  if (!f || uploading.value) return;
  uploading.value = true;
  try {
    const {data:result} = await prepaymentApi.recognizeSlip(target.value.id,f.slip_key);
    if (key === editorKey.value && form.value === f && f.slip_url === result.url) applyRecognition(result);
  } catch(e:any) { if (key === editorKey.value) recognitionNote.value = e?.response?.data?.msg || '未能识别，请按原件填写金额。'; }
  finally {if (key === editorKey.value) uploading.value=false;}
}
const recognitionNote = ref('');
const automaticAllocation = ref(false);
let priorAllocation = 0;
function setSlip(url: string) {
  if (!form.value || url === form.value.slip_url) return;
  Object.assign(form.value, { slip_url: url, receipt_total: undefined, allocated_amount: undefined });
  automaticAllocation.value = false;
  recognitionNote.value = '';
}
function totalChanged() {
  const f = form.value;
  if (!f) return;
  const units = (v: number) => Math.round(Number(v) * 10000);
  const total = units(f.receipt_total);
  const otherUnverified = data.value.items.some(row => row.slip_key !== f.slip_key && row.allocated_amount == null);
  if (!otherUnverified && total > 0 && total === units(target.value.amount) && total <= units(data.value.pending) + units(priorAllocation)
      && (f.allocated_amount == null || automaticAllocation.value)) {
    f.allocated_amount = f.receipt_total;
    automaticAllocation.value = true;
  } else if (automaticAllocation.value) {
    f.allocated_amount = undefined;
    automaticAllocation.value = false;
  }
}
function editTotal() {
  totalChanged();
  recognitionNote.value = automaticAllocation.value ? '当前总额与申请等额，已填写本单分摊。' : '请按原件核对回单总额和本申请分摊金额。';
}
function applyRecognition(result: {url: string; amount?: number; message?: string}) {
  if (!visible.value || form.value?.slip_url !== result.url) return;
  if (result.amount == null) { recognitionNote.value = result.message || '请按原件填写金额。'; return; }
  form.value.receipt_total = result.amount;
  totalChanged();
  recognitionNote.value = automaticAllocation.value ? '回单金额与申请金额一致，已填写本单分摊。请核对后保存。' : '已识别回单总额，请核对并填写本申请分摊金额。';
}
function edit(row?: any) {
  editorKey.value++;
  savedUrl.value = row?.slip_url || '';
  priorAllocation = Number(row?.allocated_amount ?? 0);
  recognitionNote.value = '上传回单后识别总额，与申请等额时自动填写分摊。';
  automaticAllocation.value = false;
  uploading.value=false;
  // Keep the key stable across retries. Another editor of the same receipt must present its current revision.
  const key = data.value.items.some((r) => r.slip_key === 'primary')
    ? 'slip-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12)
    : 'primary';
  form.value = {
    isNew: !row,
    slip_key: row?.slip_key ?? key,
    revision: row?.revision ?? 0,
    slip_url: row?.slip_url ?? '',
    receipt_total: row?.receipt_total == null ? undefined : Number(row.receipt_total),
    allocated_amount: row?.allocated_amount == null ? undefined : Number(row.allocated_amount),
    remark: row?.remark ?? '',
  };
}
async function save() {
  const f = form.value;
  if (saving.value || uploading.value || !f) return;
  if (
    !f.slip_url ||
    !(f.receipt_total > 0) ||
    f.allocated_amount == null ||
    f.allocated_amount < 0 ||
    f.allocated_amount > f.receipt_total
  ) {
    ElMessage.warning('请上传回单，核对回单总额和本次分摊金额');
    return;
  }
  const ticket = generation;
  saving.value = true;
  try {
    const { isNew, ...payload } = f;
    await prepaymentApi.saveSlip(target.value.id, payload);
    emit('changed');
    if (ticket === generation) {
      form.value = null;
      await load();
      ElMessage.success('水单明细已保存');
    }
  } catch (e: any) {
    ElMessage.error(e?.response?.data?.msg ?? '保存水单失败');
  } finally {
    saving.value = false;
  }
}
defineExpose({ open });
</script>

<style scoped>
.slips {
  display: grid;
  gap: 12px;
}
.slips p {
  margin: 0;
}
.slips > button {
  justify-self: start;
}
.amounts {
  display: flex;
  gap: 18px;
  flex-wrap: wrap;
}
.slips summary {
  cursor: pointer;
}
.slips form {
  padding: 12px;
  background: var(--el-fill-color-lighter);
}
.slips form p {
  margin-bottom: 10px;
}
</style>
