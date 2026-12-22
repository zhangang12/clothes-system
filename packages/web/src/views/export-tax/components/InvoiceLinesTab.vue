<template>
  <section class="invoice-lines-tab" aria-label="退税进项发票">
    <div class="quick-bar">
      <button type="button" class="quick-chip" :class="{ active: quickFilter === 'all' }" @click="setQuick('all')">全部</button>
      <button type="button" class="quick-chip" :class="{ active: quickFilter === 'pending' }" @click="setQuick('pending')">
        待挂接合同号<span v-if="pendingCount" class="chip-count">{{ pendingCount }}</span>
      </button>
      <button type="button" class="quick-chip" :class="{ active: quickFilter === 'abnormal' }" @click="setQuick('abnormal')">
        红冲作废异常<span v-if="abnormalCount" class="chip-count">{{ abnormalCount }}</span>
      </button>
      <el-input v-model="keyword" class="search" placeholder="发票号 / 销方 / 合同号 / 品名" clearable
        @clear="search" @keyup.enter="search" />
      <el-button type="primary" @click="search">查询</el-button>
    </div>

    <div v-if="selected.length" class="bulk-bar">
      <span>已选 <b>{{ selected.length }}</b> 行</span>
      <el-button v-if="canWrite" type="primary" size="small" @click="openBind">批量指定出口合同号</el-button>
      <el-button size="small" @click="clearSelection">取消选择</el-button>
    </div>

    <div v-if="!loading && !rows.length" class="empty-state">
      <div class="empty-icon" aria-hidden="true">⇩</div>
      <p class="empty-title">{{ quickFilter === 'abnormal' ? '暂无红冲/作废发票' : quickFilter === 'pending' ? '没有待挂接合同号的发票' : '暂无退税进项发票' }}</p>
      <p class="empty-sub">在电子税务局导出「全量发票查询导出结果」后，用右上角「一键导入原始文件」拖入即可自动解析并匹配合同号。</p>
      <el-button v-if="canWrite && quickFilter !== 'abnormal'" type="primary" @click="emit('import')">一键导入原始文件</el-button>
    </div>

    <template v-else>
      <div class="table-bar">
        <TableColumnScroll :table="table" />
        <TableColumnConfig :state="cols" />
      </div>
      <el-table ref="table" v-loading="loading" :data="rows" border stripe row-key="id" :row-class-name="rowClassName"
        empty-text="没有符合条件的进项发票" @selection-change="onSelectionChange">
        <el-table-column type="selection" width="42" />
        <el-table-column label="数电发票号" min-width="196" show-overflow-tooltip>
          <template #default="{ row }"><span class="num-nowrap">{{ row.invoiceNo }}</span></template>
        </el-table-column>
        <el-table-column v-if="cols.isVisible('sellerName')" prop="sellerName" label="销方名称" min-width="170" show-overflow-tooltip />
        <el-table-column v-if="cols.isVisible('issueDate')" prop="issueDate" label="开票日期" width="112">
          <template #default="{ row }"><span class="num-nowrap">{{ row.issueDate }}</span></template>
        </el-table-column>
        <el-table-column v-if="cols.isVisible('goodsName')" label="货物名称" min-width="160" show-overflow-tooltip>
          <template #default="{ row }">{{ row.goodsName }}<small v-if="row.goodsNameNorm !== row.goodsName" class="norm">{{ row.goodsNameNorm }}</small></template>
        </el-table-column>
        <el-table-column v-if="cols.isVisible('quantity')" label="数量" width="90" align="right" class-name="num">
          <template #default="{ row }"><span class="num-nowrap">{{ fmtQty(row.quantity) }}</span></template>
        </el-table-column>
        <el-table-column v-if="cols.isVisible('amount')" label="不含税金额" width="128" align="right" class-name="num">
          <template #default="{ row }"><span class="num-nowrap">{{ fmtMoney(row.amount) }}</span></template>
        </el-table-column>
        <el-table-column v-if="cols.isVisible('taxRate')" label="税率" width="76" align="right" class-name="num">
          <template #default="{ row }"><span class="num-nowrap">{{ fmtNumber(row.taxRate, 0) }}%</span></template>
        </el-table-column>
        <el-table-column v-if="cols.isVisible('taxAmount')" label="税额" width="118" align="right" class-name="num">
          <template #default="{ row }"><span class="num-nowrap">{{ fmtMoney(row.taxAmount) }}</span></template>
        </el-table-column>
        <el-table-column v-if="cols.isVisible('refundableAmount')" label="应退税额" width="122" align="right" class-name="num">
          <template #default="{ row }"><b class="num-nowrap">{{ fmtMoney(row.refundableAmount) }}</b></template>
        </el-table-column>
        <el-table-column v-if="cols.isVisible('status')" label="状态" width="100">
          <template #default="{ row }">
            <el-tag :type="row.invoiceStatus === '正常' && isPositive(row) ? 'success' : 'danger'" size="small">
              {{ row.invoiceStatus }}{{ isPositive(row) ? '' : '·负数' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column v-if="cols.isVisible('contractNo')" label="出口合同号" width="144" show-overflow-tooltip>
          <template #default="{ row }">
            <span v-if="row.contractNo" class="contract-no num-nowrap">{{ row.contractNo }}</span>
            <el-tag v-else type="warning" size="small">{{ row.matchSource === 'MULTI' ? '多候选' : '待挂接' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column v-if="cols.isVisible('matchSource')" label="挂接方式" width="112">
          <template #default="{ row }">{{ matchSourceLabel(row.matchSource) }}</template>
        </el-table-column>
      </el-table>
      <el-pagination v-if="total" v-model:current-page="page" v-model:page-size="size"
        :total="total" layout="total, sizes, prev, pager, next" :page-sizes="[20, 50, 100]"
        @current-change="load" @size-change="search" />
    </template>

    <el-dialog v-model="bindVisible" title="批量指定出口合同号" width="min(520px, 94vw)" :close-on-click-modal="false">
      <p class="bind-tip">已选 {{ selected.length }} 行发票。选择本司已有出口合同号，或直接输入新的合同号。</p>
      <el-select v-model="bindContractNo" class="bind-select" filterable allow-create default-first-option
        placeholder="搜索 / 输入出口合同号" :loading="bindOptionsLoading">
        <el-option v-for="option in bindOptions" :key="option.contractNo" :label="option.contractNo" :value="option.contractNo">
          <span class="option-contract">{{ option.contractNo }}</span>
          <span class="option-meta">{{ option.exportDate || '无出口日期' }} · 报关 ¥{{ fmtNumber(option.declaredRmb, 2) }}</span>
        </el-option>
      </el-select>
      <el-alert v-if="bindError" :title="bindError" type="error" :closable="false" show-icon class="bind-error" />
      <template #footer>
        <el-button :disabled="bindSaving" @click="bindVisible = false">取消</el-button>
        <el-button type="primary" :disabled="!bindContractNo.trim() || bindSaving" :loading="bindSaving" @click="saveBind">保存挂接</el-button>
      </template>
    </el-dialog>
  </section>
</template>

<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import type { TaxInvoiceLineItem, TaxInvoiceMatchSource } from '@i9/types';
import { exportTaxApi } from '@/api/exportTax';
import { errToast } from '@/api';
import { fetchAllPages } from '@/utils/fetchAll';
import { currentCompany } from '@/utils/companyScope';
import TableColumnScroll from '@/components/TableColumnScroll.vue';
import TableColumnConfig from '@/components/TableColumnConfig.vue';
import { useTableColumns } from '@/utils/tableColumns';
import { fmtMoney, fmtNumber, fmtQty } from '../display';

const props = defineProps<{
  initialKeyword?: string;
  focusFilter?: 'pending' | 'abnormal' | '';
  pendingCount?: number;
  canWrite: boolean;
  refreshKey?: number;
}>();
const emit = defineEmits<{ import: []; changed: []; 'keyword-change': [keyword: string] }>();

interface ContractOption { contractNo: string; exportDate: string | null; declaredRmb: number; }

type QuickFilter = 'all' | 'pending' | 'abnormal';

const table = ref();
const cols = useTableColumns(
  'export-tax.invoices',
  [
    { key: 'sellerName', label: '销方名称' },
    { key: 'issueDate', label: '开票日期' },
    { key: 'goodsName', label: '货物名称' },
    { key: 'quantity', label: '数量' },
    { key: 'amount', label: '不含税金额' },
    { key: 'taxRate', label: '税率' },
    { key: 'taxAmount', label: '税额' },
    { key: 'refundableAmount', label: '应退税额' },
    { key: 'status', label: '状态' },
    { key: 'contractNo', label: '出口合同号' },
    { key: 'matchSource', label: '挂接方式' },
  ],
  undefined,
  () => { void nextTick(() => table.value?.doLayout?.()); },
);
const quickFilter = ref<QuickFilter>(props.focusFilter === 'pending' ? 'pending' : props.focusFilter === 'abnormal' ? 'abnormal' : 'all');
const keyword = ref(props.initialKeyword ?? '');
const page = ref(1);
const size = ref(20);
const total = ref(0);
const rows = ref<TaxInvoiceLineItem[]>([]);
const loading = ref(false);
const abnormalCount = ref(0);
const selected = ref<TaxInvoiceLineItem[]>([]);
const bindVisible = ref(false);
const bindContractNo = ref('');
const bindOptions = ref<ContractOption[]>([]);
const bindOptionsLoading = ref(false);
const bindSaving = ref(false);
const bindError = ref('');
let requestSeq = 0;

function isPositive(row: TaxInvoiceLineItem): boolean { return row.isPositive === true || Number(row.isPositive) === 1; }
function isAbnormal(row: TaxInvoiceLineItem): boolean { return row.invoiceStatus !== '正常' || !isPositive(row); }
function matchSourceLabel(source: TaxInvoiceMatchSource): string {
  if (source === 'AUTO_REMARK') return '备注自动识别';
  if (source === 'MANUAL') return '手工挂接';
  if (source === 'MULTI') return '多候选待选';
  return '未挂接';
}
function rowClassName(data: { row: TaxInvoiceLineItem }): string { return isAbnormal(data.row) ? 'abnormal-row' : ''; }

async function load() {
  if (!currentCompany.value) return;
  const seq = ++requestSeq;
  loading.value = true;
  try {
    const response = await exportTaxApi.listInvoices({
      page: page.value,
      size: size.value,
      keyword: keyword.value.trim() || undefined,
      matchSource: quickFilter.value === 'pending' ? 'UNMATCHED,MULTI' : undefined,
      status: quickFilter.value === 'abnormal' ? 'ABNORMAL' : undefined,
    });
    if (seq !== requestSeq) return;
    rows.value = response.data ?? [];
    total.value = Number(response.total ?? rows.value.length);
  } catch {
    if (seq !== requestSeq) return;
    rows.value = []; total.value = 0;
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}
function search() {
  page.value = 1; selected.value = [];
  emit('keyword-change', keyword.value.trim());
  void load();
  void loadAbnormalCount();
}
async function loadAbnormalCount() {
  if (!currentCompany.value) { abnormalCount.value = 0; return; }
  try {
    const response = await exportTaxApi.listInvoices({ page: 1, size: 1, status: 'ABNORMAL' });
    abnormalCount.value = Number(response.total ?? 0);
  } catch {
    abnormalCount.value = 0;
  }
}
function reload() { void load(); }
function setQuick(value: QuickFilter) {
  if (quickFilter.value === value) return;
  quickFilter.value = value; page.value = 1; selected.value = [];
  void load();
}
function onSelectionChange(list: TaxInvoiceLineItem[]) { selected.value = list ?? []; }
function clearSelection() { selected.value = []; table.value?.clearSelection?.(); }

async function loadBindOptions() {
  if (bindOptions.value.length || bindOptionsLoading.value) return;
  bindOptionsLoading.value = true;
  try {
    // 后端分页上限 100：逐页拉全（原一页 200 条会 400、error_log 刷屏；单页截断会少合同号）
    const rows: any[] = await fetchAllPages((page, size) => exportTaxApi.reconcile({ page, size }) as any);
    const map = new Map<string, ContractOption>();
    for (const row of rows) {
      if (!row.contractNo || map.has(row.contractNo)) continue;
      map.set(row.contractNo, { contractNo: row.contractNo, exportDate: row.exportDate, declaredRmb: Number(row.declaredRmb ?? 0) });
    }
    bindOptions.value = [...map.values()];
  } catch {
    bindOptions.value = [];
  } finally {
    bindOptionsLoading.value = false;
  }
}
function openBind() {
  if (!props.canWrite || !selected.value.length) return;
  bindContractNo.value = '';
  bindError.value = '';
  bindVisible.value = true;
  void loadBindOptions();
}
async function saveBind() {
  const contractNo = bindContractNo.value.trim();
  if (!contractNo || !selected.value.length || bindSaving.value) return;
  bindSaving.value = true; bindError.value = '';
  try {
    const response = await exportTaxApi.bindInvoiceContract({ ids: selected.value.map((row) => row.id), contractNo });
    const updated = Number(response.data?.updated ?? selected.value.length);
    ElMessage.success('已挂接 ' + updated + ' 行发票到出口合同号 ' + contractNo);
    bindVisible.value = false;
    selected.value = [];
    emit('changed');
    await load();
  } catch (e: any) {
    bindError.value = e?.response?.data?.msg || '保存挂接失败';
    errToast(bindError.value);
  } finally {
    bindSaving.value = false;
  }
}

watch(() => props.refreshKey, () => { void load(); void loadAbnormalCount(); });
watch(() => props.initialKeyword, (value) => { keyword.value = value ?? ''; });
watch(() => props.focusFilter, (value) => {
  if (value === 'pending' || value === 'abnormal') { quickFilter.value = value; search(); }
});
watch(() => currentCompany.value?.id, (id) => { if (id) search(); else { rows.value = []; total.value = 0; } });
onMounted(() => {
  if (currentCompany.value) { void load(); void loadAbnormalCount(); }
});

defineExpose({ reload, search });
</script>

<style scoped>
.invoice-lines-tab { display: flex; flex-direction: column; gap: 10px; }
.quick-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.quick-chip {
  display: inline-flex; align-items: center; gap: 6px; padding: 5px 13px; cursor: pointer;
  border: 1px solid var(--gray-1); border-radius: 999px; background: #fff;
  color: var(--gray-7); font: inherit; font-size: 13px;
}
.quick-chip:hover { border-color: var(--indigo); color: var(--indigo); }
.quick-chip.active { background: var(--indigo); border-color: var(--indigo); color: #fff; }
.chip-count {
  min-width: 18px; padding: 0 5px; border-radius: 9px; background: var(--rust); color: #fff;
  font-size: 11px; line-height: 18px; text-align: center;
}
.quick-chip.active .chip-count { background: #fff; color: var(--indigo); }
.search { width: 258px; margin-left: auto; }
.bulk-bar {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  padding: 7px 12px; border-radius: var(--r); background: var(--el-color-primary-light-9); color: var(--indigo); font-size: 13px;
}
.mode-note { margin: 0; color: var(--gray-5); font-size: 12px; }
.empty-state {
  display: flex; flex-direction: column; align-items: center; gap: 8px;
  padding: 46px 16px; border: 1px dashed var(--gray-1); border-radius: var(--r-lg); background: var(--canvas);
}
.empty-icon {
  display: grid; place-items: center; width: 42px; height: 42px; border-radius: 50%;
  background: var(--el-color-primary-light-9); color: var(--indigo); font-size: 20px;
}
.empty-title { margin: 0; font-size: 15px; font-weight: 600; color: var(--gray-9); }
.empty-sub { margin: 0 0 6px; max-width: 620px; text-align: center; font-size: 13px; line-height: 1.7; color: var(--gray-5); }
.norm { display: block; color: var(--gray-5); font-size: 12px; }
.num { font-variant-numeric: tabular-nums; }
.contract-no { color: var(--indigo); font-weight: 600; }
.el-pagination { justify-content: flex-end; margin-top: 4px; }
.bind-tip { margin: 0 0 12px; color: var(--gray-7); font-size: 13px; line-height: 1.7; }
.bind-select { width: 100%; }
.option-contract { color: var(--gray-9); font-weight: 600; margin-right: 8px; }
.option-meta { color: var(--gray-5); font-size: 12px; }
.bind-error { margin-top: 10px; }
:deep(.abnormal-row) { background: #fdf1ee; }
@media (max-width: 1280px) {
  .search { width: 208px; }
}
</style>
