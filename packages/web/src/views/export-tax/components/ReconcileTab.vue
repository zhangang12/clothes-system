<template>
  <section class="reconcile-tab" aria-label="三源对账">
    <div class="filter-bar">
      <el-input v-model="keyword" class="filter-keyword" placeholder="出口合同号 / 报关单号 / 发票号" clearable
        @clear="search" @keyup.enter="search" />
      <el-select v-model="status" class="filter-select" placeholder="对账状态" clearable @change="search">
        <el-option v-for="(label, value) in RECONCILE_STATUS_LABEL" :key="value" :label="label" :value="value" />
      </el-select>
      <el-select v-model="checkStatus" class="filter-select" placeholder="配票校验" clearable @change="search">
        <el-option v-for="(item, value) in INVOICE_CHECK_STATUS" :key="value" :label="item.label" :value="value" />
      </el-select>
      <el-checkbox v-model="onlyRecommended" class="filter-check" @change="search">仅看有推荐</el-checkbox>
      <el-button type="primary" @click="search">查询</el-button>
      <el-button @click="resetFilters">重置</el-button>
    </div>

    <div v-if="!loading && !rows.length && !keyword.trim() && !status && !checkStatus && !onlyRecommended" class="empty-state">
      <div class="empty-icon" aria-hidden="true">⇩</div>
      <p class="empty-title">暂无三源对账数据</p>
      <p class="empty-sub">先导入电子税务局报关单、全量进项发票与银行退库流水，系统会自动比对配票并推荐核销方案。</p>
      <el-button v-if="canWrite" type="primary" @click="emit('import')">导入原始文件</el-button>
    </div>

    <template v-else>
      <div class="table-bar">
        <TableColumnScroll :table="table" />
        <TableColumnConfig :state="cols" />
      </div>
      <el-table ref="table" v-loading="loading" :data="rows" border stripe row-key="contractNo" empty-text="没有符合条件的对账合同">
        <el-table-column label="出口合同号" width="128" fixed="left">
          <template #default="{ row }">
            <button type="button" class="contract-link" :title="row.contractNo" @click="emit('open-detail', row.contractNo)">{{ row.contractNo }}</button>
          </template>
        </el-table-column>
        <el-table-column v-if="cols.isVisible('declared')" label="报关出口" min-width="114" align="right">
          <template #default="{ row }">
            <div class="line num num-nowrap">{{ fmtQty(row.declaredQty) }} 件</div>
            <div class="line sub num num-nowrap">USD {{ fmtNumber(row.declaredUsd) }}</div>
          </template>
        </el-table-column>
        <el-table-column v-if="cols.isVisible('taxStatus')" label="税务状态" width="82">
          <template #default="{ row }">
            <el-tag :type="taxStatusTag(row.taxStatus)" size="small">{{ row.taxStatus }}</el-tag>
            <div v-if="row.taxSyncReminder" class="sync-note">待重导同步</div>
          </template>
        </el-table-column>
        <el-table-column v-if="cols.isVisible('invoiced')" label="进项应退" min-width="130" align="right">
          <template #default="{ row }">
            <div class="line num num-nowrap">
              {{ row.invoiceLineCount }} 行 · {{ fmtQty(row.invoicedQty) }} 件
              <span v-if="row.abnormalInvoiceCount" class="abnormal" :title="'含红冲/作废 ' + row.abnormalInvoiceCount + ' 行'">!</span>
            </div>
            <div class="line amount num num-nowrap">{{ fmtMoney(row.refundableTotal) }}</div>
          </template>
        </el-table-column>
        <el-table-column v-if="cols.isVisible('checkStatus')" label="配票校验" width="96">
          <template #default="{ row }">
            <el-tooltip v-if="row.diffDetails && row.diffDetails.length" placement="top" :content="row.diffDetails.join('；')">
              <el-tag :type="invoiceCheckStatus(row.invoiceCheckStatus).tag" size="small">
                {{ invoiceCheckStatus(row.invoiceCheckStatus).label }}
              </el-tag>
            </el-tooltip>
            <el-tag v-else :type="invoiceCheckStatus(row.invoiceCheckStatus).tag" size="small">
              {{ invoiceCheckStatus(row.invoiceCheckStatus).label }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column v-if="cols.isVisible('bank')" label="银行退库" min-width="196">
          <template #default="{ row }">
            <template v-if="row.matchedAmount">
              <div class="line amount matched num num-nowrap">{{ fmtMoney(row.matchedAmount) }}</div>
              <div class="line sub num-nowrap">
                {{ fmtMonthDay(row.matchedAt) }}
                <span v-if="row.bankSerialNo" class="serial" :title="row.bankSerialNo">{{ shortSerial(row.bankSerialNo) }}</span>
              </div>
            </template>
            <div v-else-if="row.suggestion && row.suggestion.type === 'EXACT_SINGLE'" class="suggest exact">
              推荐命中 {{ fmtMoney(row.suggestion.remainingAmount) }} · {{ fmtMonthDay(row.suggestion.txDate) }}
            </div>
            <div v-else-if="row.suggestion && row.suggestion.type === 'AMBIGUOUS_SINGLE'" class="suggest ambiguous">
              多张同额合同待选（{{ row.suggestion.contracts.length }} 票）
            </div>
            <div v-else-if="row.suggestion && row.suggestion.type === 'MERGE_SUBSET'" class="suggest merge">
              合并推荐（共 {{ row.suggestion.contracts.length }} 票）
            </div>
            <div v-else-if="row.suggestion && row.suggestion.type === 'MANUAL'" class="suggest manual">需手工配单核销</div>
            <span v-else class="dash">—</span>
          </template>
        </el-table-column>
        <el-table-column v-if="cols.isVisible('settlement')" label="结算同步" width="82">
          <template #default="{ row }">
            <el-tag v-if="row.settlementSynced" type="success" size="small">已同步</el-tag>
            <el-tag v-else-if="row.matchId" type="warning" size="small">待回写</el-tag>
            <el-tag v-else type="info" size="small">未核销</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="172" fixed="right" class-name="ops-cell">
          <template #default="{ row }">
            <div class="row-ops">
              <template v-if="canWrite">
                <el-button v-if="canSingle(row)" size="small" type="primary" @click="emit('open-match', row)">核销匹配</el-button>
                <el-button v-else-if="canMerge(row)" size="small" type="primary" @click="emit('open-merge', row)">合并核销</el-button>
                <el-button v-else-if="canSync(row)" size="small" type="warning" @click="emit('open-sync', row)">补回写结算</el-button>
              </template>
              <el-button size="small" @click="emit('open-detail', row.contractNo)">明细</el-button>
              <el-button v-if="canWrite && canRevoke(row)" size="small" link type="danger" @click="revoke(row)">撤销</el-button>
            </div>
          </template>
        </el-table-column>
      </el-table>
      <el-pagination v-if="total" v-model:current-page="page" v-model:page-size="size" :total="total"
        layout="total, sizes, prev, pager, next" :page-sizes="[20, 50, 100]"
        @current-change="load" @size-change="search" />
    </template>
  </section>
</template>

<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import type { ReconcileInvoiceCheckStatus, ReconcileMatchStatus, ReconcileRow, ReconcileSummary } from '@i9/types';
import { exportTaxApi } from '@/api/exportTax';
import { errToast } from '@/api';
import { currentCompany } from '@/utils/companyScope';
import TableColumnScroll from '@/components/TableColumnScroll.vue';
import TableColumnConfig from '@/components/TableColumnConfig.vue';
import { useTableColumns } from '@/utils/tableColumns';
import {
  fmtMoney, fmtMonthDay, fmtNumber, fmtQty, INVOICE_CHECK_STATUS, RECONCILE_STATUS_LABEL, taxStatusTag,
} from '../display';

const props = defineProps<{
  initialKeyword?: string;
  onlyRecommended?: boolean;
  canWrite: boolean;
  refreshKey?: number;
}>();
const emit = defineEmits<{
  summary: [summary: ReconcileSummary | undefined];
  'open-detail': [contractNo: string];
  'open-match': [row: ReconcileRow];
  'open-merge': [row: ReconcileRow];
  'open-sync': [row: ReconcileRow];
  changed: [];
  import: [];
  'keyword-change': [keyword: string];
}>();

const table = ref();
const cols = useTableColumns(
  'export-tax.reconcile',
  [
    { key: 'declared', label: '报关出口' },
    { key: 'taxStatus', label: '税务状态' },
    { key: 'invoiced', label: '进项应退' },
    { key: 'checkStatus', label: '配票校验' },
    { key: 'bank', label: '银行退库' },
    { key: 'settlement', label: '结算同步' },
  ],
  undefined,
  () => { void nextTick(() => table.value?.doLayout?.()); },
);
const keyword = ref(props.initialKeyword ?? '');
const status = ref('');
const checkStatus = ref('');
const onlyRecommended = ref(!!props.onlyRecommended);
const page = ref(1);
const size = ref(20);
const total = ref(0);
const rows = ref<ReconcileRow[]>([]);
const loading = ref(false);
let requestSeq = 0;

function invoiceCheckStatus(value: ReconcileInvoiceCheckStatus) {
  return INVOICE_CHECK_STATUS[value] ?? { label: value, tag: 'info' as const };
}
function shortSerial(serial: string): string {
  return serial.length > 12 ? serial.slice(0, 6) + '…' + serial.slice(-4) : serial;
}

async function load() {
  if (!currentCompany.value) return;
  const seq = ++requestSeq;
  loading.value = true;
  try {
    const response = await exportTaxApi.reconcile({
      page: page.value,
      size: size.value,
      keyword: keyword.value.trim() || undefined,
      status: status.value || undefined,
      checkStatus: checkStatus.value || undefined,
      // 后端 hasSuggestion=1：仅看有银行退库推荐的行（与「仅看有推荐」勾选一致）
      hasSuggestion: onlyRecommended.value ? '1' : undefined,
    });
    if (seq !== requestSeq) return;
    rows.value = response.data ?? [];
    total.value = Number(response.total ?? rows.value.length);
    emit('summary', response.summary);
  } catch {
    if (seq !== requestSeq) return;
    rows.value = [];
    total.value = 0;
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}
function search() { page.value = 1; emit('keyword-change', keyword.value.trim()); void load(); }
function reload() { void load(); }
function resetFilters() {
  keyword.value = ''; status.value = ''; checkStatus.value = ''; onlyRecommended.value = false;
  page.value = 1;
  void load();
}

function canSingle(row: ReconcileRow): boolean { return props.canWrite && row.suggestion?.type === 'EXACT_SINGLE'; }
function canMerge(row: ReconcileRow): boolean {
  const type = row.suggestion?.type;
  return props.canWrite && (type === 'MERGE_SUBSET' || type === 'AMBIGUOUS_SINGLE' || type === 'MANUAL');
}
function canSync(row: ReconcileRow): boolean {
  return props.canWrite && row.reconcileStatus === 'MATCHED_PENDING_SYNC' && !!row.matchId;
}
function canRevoke(row: ReconcileRow): boolean {
  return props.canWrite && row.reconcileStatus === 'CLOSED' && !!row.matchId;
}

async function revoke(row: ReconcileRow) {
  if (!row.matchId) return;
  try {
    await ElMessageBox.confirm(
      '撤销后该退库流水恢复为未核销，已回写的结算单退税记录会一并回退（已核定净利的结算单会被拦截）。确认撤销合同 ' + row.contractNo + ' 的核销？',
      '撤销核销', { type: 'warning', confirmButtonText: '撤销核销', cancelButtonText: '取消' });
  } catch { return; }
  try {
    await exportTaxApi.revokeMatch(row.matchId);
    ElMessage.success('已撤销核销');
    emit('changed');
  } catch (e: any) {
    errToast(e?.response?.data?.msg || '撤销核销失败');
  }
}

watch(() => props.refreshKey, () => { void load(); });
watch(() => props.onlyRecommended, (value) => {
  onlyRecommended.value = !!value;
  if (value !== undefined) search();
});
watch(() => props.initialKeyword, (value) => { keyword.value = value ?? ''; });
watch(() => currentCompany.value?.id, (id) => {
  if (id) search();
  else { rows.value = []; total.value = 0; emit('summary', undefined); }
});
onMounted(() => { if (currentCompany.value) void load(); });

defineExpose({ reload, search, resetFilters });
</script>

<style scoped>
.reconcile-tab { display: flex; flex-direction: column; gap: 10px; }
.filter-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.filter-keyword { width: 268px; }
.filter-select { width: 132px; }
.filter-check { margin-right: 4px; }
.empty-state {
  display: flex; flex-direction: column; align-items: center; gap: 8px;
  padding: 46px 16px; border: 1px dashed var(--gray-1); border-radius: var(--r-lg); background: var(--canvas);
}
.empty-icon {
  display: grid; place-items: center; width: 42px; height: 42px; border-radius: 50%;
  background: var(--el-color-primary-light-9); color: var(--indigo); font-size: 20px;
}
.empty-title { margin: 0; font-size: 15px; font-weight: 600; color: var(--gray-9); }
.empty-sub { margin: 0 0 6px; max-width: 640px; text-align: center; font-size: 13px; line-height: 1.7; color: var(--gray-5); }
.contract-link {
  border: 0; background: none; padding: 0; cursor: pointer;
  color: var(--indigo); font: inherit; font-weight: 600;
}
.contract-link:hover { text-decoration: underline; }
.line { line-height: 1.5; white-space: nowrap; }
.line.sub { color: var(--gray-5); font-size: 12px; }
.amount { font-weight: 600; color: var(--gray-9); }
.amount.matched { color: var(--teal); }
.num { font-variant-numeric: tabular-nums; }
.abnormal { color: var(--vermilion); font-weight: 700; }
.sync-note { margin-top: 2px; color: var(--amber); font-size: 12px; white-space: nowrap; }
.serial { display: inline-block; max-width: 88px; overflow: hidden; text-overflow: ellipsis; vertical-align: bottom; }
.suggest { padding: 4px 7px; border-radius: var(--r); font-size: 12px; line-height: 1.5; white-space: nowrap; }
.suggest.exact { background: #fbf1da; border: 1px solid #efdcae; color: #845018; }
.suggest.merge, .suggest.ambiguous { background: var(--el-color-primary-light-9); border: 1px solid var(--el-color-primary-light-8); color: var(--indigo); }
.suggest.manual { background: var(--gray-0); border: 1px solid var(--gray-1); color: var(--gray-5); }
.dash { color: var(--gray-3); }
.row-ops { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
.row-ops .el-button + .el-button { margin-left: 0; }
.el-pagination { justify-content: flex-end; margin-top: 4px; }
@media (max-width: 1280px) {
  .filter-keyword { width: 220px; }
  .filter-select { width: 118px; }
}
</style>
