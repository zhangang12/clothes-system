<template>
  <el-dialog :model-value="modelValue" title="一键导入原始文件" width="min(880px, 96vw)" destroy-on-close
    :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving"
    @update:model-value="onVisible">
    <div class="import-head">
      <strong>导入公司　{{ companyName }}</strong>
      <span>支持电子税务局报关单、全量发票查询导出结果、银行对账流水原文件，拖入后自动识别类型。</span>
    </div>

    <el-upload class="drop" drag :auto-upload="false" :show-file-list="false" accept=".xls,.xlsx"
      :disabled="saving || reading" :on-change="onFileChange">
      <div class="drop-inner">
        <div class="drop-icon" aria-hidden="true">↑</div>
        <div class="drop-title">将原始文件拖到此处，或<em>点击选择文件</em></div>
        <div class="drop-hint">支持 .xls / .xlsx，单文件不超过 20MB</div>
      </div>
    </el-upload>
    <div class="source-tags" aria-label="支持的三类原始文件">
      <span>电子税务局报关单</span>
      <span>全量发票查询导出结果</span>
      <span>银行对账流水（自动筛电子退库）</span>
    </div>

    <p v-if="reading" class="state" role="status">正在读取并自动识别文件类型…</p>
    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon class="import-error" />

    <template v-if="kind">
      <div class="kind-badge">
        已自动识别为：<strong>{{ kindLabel }}</strong>
        <span v-if="fileName" class="file-name">（{{ fileName }}）</span>
        <el-button v-if="file && !saving" link type="primary" @click="rePreview">重新预览</el-button>
      </div>

      <!-- 报关单 -->
      <template v-if="declarationPreview">
        <p class="summary">
          共 {{ declarationPreview.lines.length }} 条报关明细，新增 {{ declarationPreview.counts.add }} 条，
          更新 {{ declarationPreview.counts.update }} 条，内容相同 {{ declarationPreview.counts.unchanged }} 条。
          <span v-if="declarationPreview.counts.older">较早文件的 {{ declarationPreview.counts.older }} 条差异保留现有记录。</span>
          <span v-if="declarationPreview.duplicateRows">表内有 {{ declarationPreview.duplicateRows }} 行完全重复，已合并。</span>
        </p>
        <div v-if="statusChanges.length" class="sync-strip">
          <el-tag type="success" size="small">状态已同步 {{ statusChanges.length }} 条</el-tag>
          <span>以下行「数据类型」由 可使用 → 已使用，已用浅绿底高亮。</span>
        </div>
        <el-table :data="pagedDeclarationRows" border size="small" max-height="320" row-key="declarationNo"
          :row-class-name="declarationRowClass">
          <el-table-column prop="row" label="原表行" width="68" align="right" />
          <el-table-column prop="declarationNo" label="出口货物报关单号" min-width="184" show-overflow-tooltip />
          <el-table-column prop="contractNo" label="出口合同号" min-width="125" show-overflow-tooltip />
          <el-table-column label="导入处理" min-width="220">
            <template #default="{ row }">
              {{ actionLabel(row.action) }}
              <span v-if="changedSet.has(row.declarationNo)" class="sync-tag">状态已同步</span>
              <div v-for="change in row.changes" :key="change.field" class="change">
                {{ change.field }}：{{ change.before || '空白' }} → {{ change.after || '空白' }}
              </div>
            </template>
          </el-table-column>
        </el-table>
      </template>

      <!-- 进项发票 -->
      <template v-if="invoicePreview">
        <p class="summary">
          共 {{ invoicePreview.rows.length }} 行，本司新增 {{ invoicePreview.counts.add }} 行 / 更新 {{ invoicePreview.counts.update }} 行 /
          跳过非本司 {{ invoicePreview.counts.skippedOtherCompany }} 行；自动命中合同号 {{ invoicePreview.autoMatched }} 行，
          待手工挂接 {{ invoicePreview.pendingMatch + invoicePreview.multiMatch }} 行
          <span v-if="invoicePreview.multiMatch">（其中 {{ invoicePreview.multiMatch }} 行备注含多个合同号候选）</span>。
        </p>
        <el-alert v-if="invoicePreview.voidWarnings.length" type="error" :closable="false" show-icon class="void-alert"
          :title="'红冲/作废预警（' + invoicePreview.voidWarnings.length + ' 条），请勿把这些发票计入应退税额'">
          <div v-for="(warn, i) in invoicePreview.voidWarnings.slice(0, 5)" :key="i" class="void-item">
            <strong v-if="warn.severity === 'HIGH'">[高]</strong>
            {{ warn.invoiceNo }}<span v-if="warn.goodsName"> · {{ warn.goodsName }}</span> — {{ warn.reason }}
          </div>
        </el-alert>
        <el-table :data="pagedInvoiceRows" border size="small" max-height="320" row-key="invoiceNo">
          <el-table-column prop="invoiceNo" label="数电发票号" min-width="200" show-overflow-tooltip />
          <el-table-column prop="sellerName" label="销方名称" min-width="160" show-overflow-tooltip />
          <el-table-column prop="issueDate" label="开票日期" width="104" />
          <el-table-column label="货物名称" min-width="170" show-overflow-tooltip>
            <template #default="{ row }">{{ row.goodsName }}<small v-if="row.goodsNameNorm !== row.goodsName" class="norm">{{ row.goodsNameNorm }}</small></template>
          </el-table-column>
          <el-table-column prop="quantity" label="数量" width="90" align="right" class-name="num">
            <template #default="{ row }">{{ fmtQty(row.quantity) }}</template>
          </el-table-column>
          <el-table-column label="价税合计" width="116" align="right" class-name="num">
            <template #default="{ row }">{{ fmtMoney(row.totalAmount) }}</template>
          </el-table-column>
          <el-table-column label="税额" width="110" align="right" class-name="num">
            <template #default="{ row }">{{ fmtMoney(row.taxAmount) }}</template>
          </el-table-column>
          <el-table-column label="应退税额" width="116" align="right" class-name="num">
            <template #default="{ row }"><b>{{ fmtMoney(row.refundableAmount) }}</b></template>
          </el-table-column>
          <el-table-column label="状态" width="92">
            <template #default="{ row }">
              <el-tag :type="row.invoiceStatus === '正常' && row.isPositive ? 'success' : 'danger'" size="small">
                {{ row.invoiceStatus }}{{ row.isPositive ? '' : '·负数' }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="出口合同号" width="128" show-overflow-tooltip>
            <template #default="{ row }">
              <span v-if="row.contractNo">{{ row.contractNo }}</span>
              <el-tag v-else type="warning" size="small">{{ row.matchSource === 'MULTI' ? '多候选' : '待挂接' }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="入库处理" width="82">
            <template #default="{ row }">{{ invoiceActionLabel(row.action) }}</template>
          </el-table-column>
        </el-table>
      </template>

      <!-- 银行退库流水 -->
      <template v-if="bankPreview">
        <p class="summary">
          共扫描 {{ bankPreview.counts.scanned }} 行，精准筛出电子退库 {{ bankPreview.counts.refund }} 笔
          （新增 {{ bankPreview.counts.add }} 笔 / 重复已跳过 {{ bankPreview.counts.duplicate }} 笔），
          非退库流水已自动忽略 {{ bankPreview.counts.skippedNonRefund }} 行。
        </p>
        <el-table :data="pagedBankRows" border size="small" max-height="320" row-key="bankSerialNo">
          <el-table-column prop="txDate" label="交易日期" width="112" />
          <el-table-column label="贷方发生额" width="130" align="right" class-name="num">
            <template #default="{ row }"><b>{{ fmtMoney(row.creditAmount) }}</b></template>
          </el-table-column>
          <el-table-column prop="summary" label="摘要" width="96" show-overflow-tooltip />
          <el-table-column prop="counterpartyName" label="对方户名" min-width="130" show-overflow-tooltip />
          <el-table-column prop="bankSerialNo" label="流水号" min-width="170" show-overflow-tooltip />
          <el-table-column prop="remark" label="备注摘要" min-width="220" show-overflow-tooltip />
        </el-table>
      </template>

      <el-pagination v-if="previewRowCount > previewPageSize" v-model:current-page="previewPage"
        :page-size="previewPageSize" :total="previewRowCount" layout="total, prev, pager, next" class="preview-pager" />
    </template>

    <template #footer>
      <el-button :disabled="saving" @click="close">取消</el-button>
      <el-button type="primary" :disabled="!canConfirm" :loading="saving" @click="confirm">确认导入</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import type { UploadFile } from 'element-plus';
import type {
  BankRefundPreview, TaxImportKind, TaxImportPreview, TaxImportLine, TaxInvoiceLinePreview,
  TaxInvoicePreview, TaxUploadPreviewResponse,
} from '@i9/types';
import { exportTaxApi } from '@/api/exportTax';
import { currentCompany } from '@/utils/companyScope';
import {
  DECLARATION_ACTION_LABEL, fmtMoney, fmtQty,
} from '../display';

const props = defineProps<{ modelValue: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [value: boolean]; imported: [kind: TaxImportKind] }>();

const companyName = computed(() => currentCompany.value?.name ?? '未选择公司');
const file = ref<File | null>(null);
const fileName = ref('');
const kind = ref<TaxImportKind | null>(null);
const token = ref('');
const rawPreview = ref<TaxUploadPreviewResponse | null>(null);
const error = ref('');
const reading = ref(false);
const saving = ref(false);
const previewPage = ref(1);
const previewPageSize = 20;
let previewRequest = 0;

const kindLabel = computed(() => {
  if (kind.value === 'declaration') return '电子税务局报关单';
  if (kind.value === 'invoice') return '电子税务局全量进项发票';
  if (kind.value === 'bank') return '银行对账流水（已筛出电子退库）';
  return '';
});
const declarationPreview = computed<TaxImportPreview | null>(() =>
  rawPreview.value?.kind === 'declaration' ? rawPreview.value.preview as TaxImportPreview : null);
const invoicePreview = computed<TaxInvoicePreview | null>(() =>
  rawPreview.value?.kind === 'invoice' ? rawPreview.value.preview as TaxInvoicePreview : null);
const bankPreview = computed<BankRefundPreview | null>(() =>
  rawPreview.value?.kind === 'bank' ? rawPreview.value.preview as BankRefundPreview : null);

const statusChanges = computed(() => declarationPreview.value?.statusChanges ?? []);
const changedSet = computed(() => new Set(statusChanges.value.map((row) => row.declarationNo)));
const previewRowCount = computed(() =>
  declarationPreview.value?.lines.length ?? invoicePreview.value?.rows.length ?? bankPreview.value?.rows.length ?? 0);
const pageStart = computed(() => (previewPage.value - 1) * previewPageSize);
function pagedRows<T>(rows: T[]): T[] { return rows.slice(pageStart.value, pageStart.value + previewPageSize); }
const pagedDeclarationRows = computed(() => pagedRows(declarationPreview.value?.lines ?? []));
const pagedInvoiceRows = computed(() => pagedRows(invoicePreview.value?.rows ?? []));
const pagedBankRows = computed(() => pagedRows(bankPreview.value?.rows ?? []));

const canConfirm = computed(() => !saving.value && !reading.value && !!file.value && !!kind.value && !!token.value);

function actionLabel(action: string): string { return DECLARATION_ACTION_LABEL[action] ?? action; }
function invoiceActionLabel(action: string): string {
  if (action === 'add') return '新增';
  if (action === 'update') return '更新';
  if (action === 'unchanged') return '无变化';
  return action;
}
function declarationRowClass(data: { row: TaxImportLine }): string {
  return changedSet.value.has(data.row.declarationNo) ? 'status-synced-row' : '';
}

function reset() {
  ++previewRequest;
  file.value = null; fileName.value = ''; kind.value = null; token.value = '';
  rawPreview.value = null; error.value = ''; reading.value = false; saving.value = false; previewPage.value = 1;
}
watch(() => props.modelValue, (visible) => { if (visible) reset(); });

function onVisible(visible: boolean) { if (!visible) close(); }
function close() {
  if (saving.value) return;
  emit('update:modelValue', false);
}
function onFileChange(uploadFile: UploadFile) {
  const raw = uploadFile.raw;
  if (raw) void readPreview(raw);
}
async function readPreview(selected: File) {
  file.value = selected; fileName.value = selected.name; previewPage.value = 1;
  const request = ++previewRequest;
  rawPreview.value = null; kind.value = null; token.value = ''; error.value = ''; reading.value = true;
  try {
    const response = await exportTaxApi.uploadPreview(selected);
    if (request !== previewRequest) return;
    const data = response.data;
    rawPreview.value = data;
    kind.value = data.kind;
    token.value = data.token;
    fileName.value = data.filename || selected.name;
  } catch (e: any) {
    if (request === previewRequest) error.value = e?.response?.data?.msg || '读取失败，请确认文件来自电子税务局或银行对账单原表。';
  } finally {
    if (request === previewRequest) reading.value = false;
  }
}
function rePreview() {
  if (file.value) void readPreview(file.value);
}
async function confirm() {
  const selected = file.value, importKind = kind.value, previewToken = token.value;
  if (!selected || !importKind || !previewToken || saving.value) return;
  saving.value = true; error.value = '';
  try {
    const response = await exportTaxApi.uploadConfirm(selected, importKind, previewToken);
    // 统一确认接口返回 { kind, result }；兼容直接返回计数的旧形状
    const payload: any = response.data ?? {};
    const data: Record<string, number> = (payload.result ?? payload) as Record<string, number>;
    const add = Number(data.add ?? data.added ?? 0);
    const update = Number(data.update ?? data.updated ?? 0);
    const duplicate = Number(data.duplicate ?? 0);
    const skipped = Number(data.skipped ?? data.skippedOtherCompany ?? 0);
    if (importKind === 'declaration') ElMessage.success('报关单导入完成。新增 ' + add + ' 条，更新 ' + update + ' 条。');
    else if (importKind === 'invoice') ElMessage.success('进项发票导入完成。新增 ' + add + ' 行，更新 ' + update + ' 行，跳过 ' + skipped + ' 行。');
    else ElMessage.success('银行退库流水导入完成。新增 ' + add + ' 笔，重复跳过 ' + duplicate + ' 笔。');
    emit('imported', importKind);
    emit('update:modelValue', false);
  } catch (e: any) {
    error.value = e?.response?.data?.msg || '导入失败，请重新预览后再确认。';
  } finally {
    saving.value = false;
  }
}
</script>

<style scoped>
.import-head { display: flex; flex-direction: column; gap: 6px; margin-bottom: 14px; color: var(--gray-5); font-size: 13px; }
.import-head strong { color: var(--gray-9); font-size: 14px; }
.drop :deep(.el-upload-dragger) { padding: 22px 16px; border-style: dashed; background: var(--canvas); }
.drop-inner { display: flex; flex-direction: column; align-items: center; gap: 6px; }
.drop-icon {
  display: grid; place-items: center; width: 38px; height: 38px; border-radius: 50%;
  background: var(--indigo); color: #fff; font-size: 20px; font-weight: 700;
}
.drop-title { color: var(--gray-7); font-size: 14px; }
.drop-title em { color: var(--indigo); font-style: normal; font-weight: 600; }
.drop-hint { color: var(--gray-3); font-size: 12px; }
.source-tags { display: flex; flex-wrap: wrap; gap: 8px; margin: 12px 0 16px; }
.source-tags span {
  padding: 2px 10px; border-radius: 999px; border: 1px solid var(--gray-1);
  background: var(--gray-0); color: var(--gray-7); font-size: 12px;
}
.state { margin: 10px 0 0; color: var(--gray-5); font-size: 13px; }
.import-error, .void-alert { margin-top: 12px; }
.kind-badge {
  display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 10px;
  padding: 8px 12px; border-radius: var(--r); background: var(--el-color-primary-light-9);
  color: var(--indigo); font-size: 13px;
}
.kind-badge .file-name { color: var(--gray-5); }
.kind-badge .el-button { margin-left: auto; }
.summary { margin: 0 0 10px; line-height: 1.7; color: var(--gray-7); font-size: 13px; }
.sync-strip { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; color: var(--teal); font-size: 13px; }
.change { margin-top: 3px; color: var(--gray-5); overflow-wrap: anywhere; }
.sync-tag { margin-left: 8px; padding: 0 6px; border-radius: 4px; background: #e8f4f0; color: var(--teal); font-size: 12px; }
.void-item { line-height: 1.7; font-size: 12px; }
.norm { display: block; color: var(--gray-5); font-size: 12px; }
.preview-pager { margin-top: 10px; justify-content: flex-end; }
:deep(.status-synced-row) { background: #eef6f0; }
:deep(.num) { font-variant-numeric: tabular-nums; }
@media (max-width: 1280px) {
  .import-head span { font-size: 12px; }
  .source-tags span { font-size: 11px; }
}
</style>
