<template>
  <div class="tax-page">
    <header class="page-head">
      <div class="head-left">
        <h2 class="page-title">出口退税管理</h2>
        <span class="company-chip">当前主体：{{ companyName }}</span>
      </div>
      <div class="head-actions" v-if="canWrite">
        <el-button type="primary" :icon="Upload" @click="importVisible = true">导入原始文件</el-button>
        <el-button type="primary" plain @click="filingVisible = true">退税申报表配水单</el-button>
      </div>
    </header>

    <section class="kpi-grid" aria-label="待处理概览">
      <button v-for="card in kpiCards" :key="card.key" type="button" class="kpi-card" :data-kpi="card.key" @click="onKpi(card.key)">
        <span class="kpi-label">{{ card.label }}</span>
        <strong class="kpi-value num">{{ card.value }}</strong>
        <span class="kpi-sub">{{ card.sub }}</span>
      </button>
    </section>

    <section class="workbench">
      <nav class="tab-bar" role="tablist" aria-label="出口退税工作台">
        <button v-for="tab in tabDefs" :key="tab.key" type="button" role="tab" :aria-selected="activeTab === tab.key"
          class="tab-btn" :class="{ active: activeTab === tab.key }" :data-tab="tab.key" @click="switchTab(tab.key)">
          <span class="tab-dot" aria-hidden="true"></span>
          <span>{{ tab.label }}</span>
          <span v-if="tab.badge" class="tab-badge">{{ tab.badge }}</span>
        </button>
      </nav>

      <div class="tab-panel" :data-tab-panel="activeTab">
        <ReconcileTab v-if="activeTab === 'reconcile'" ref="reconcileTab" :initial-keyword="tabKeyword"
          :only-recommended="onlyRecommended" :can-write="canWrite" :refresh-key="refreshKey"
          @summary="onSummary" @open-detail="openDetail" @open-match="openMatch" @open-merge="openMerge"
          @open-sync="openSync" @changed="refreshAll" @import="importVisible = true" @keyword-change="onTabKeyword" />

        <template v-else-if="activeTab === 'declarations'">
          <div class="filter-bar">
            <el-input v-model="declKeyword" class="filter-keyword" placeholder="出口合同号 / 出口货物报关单号" clearable
              @clear="searchDeclarations" @keyup.enter="searchDeclarations" />
            <el-select v-model="declState" class="filter-select" placeholder="数据类型" clearable @change="searchDeclarations">
              <el-option label="可使用" value="可使用" />
              <el-option label="已使用" value="已使用" />
            </el-select>
            <el-button type="primary" @click="searchDeclarations">查询</el-button>
            <el-button @click="resetDeclarationFilters">重置</el-button>
          </div>
          <div v-if="!declLoading && !declRows.length && !declKeyword.trim() && !declState" class="empty-state">
            <div class="empty-icon" aria-hidden="true">⇩</div>
            <p class="empty-title">暂无报关明细</p>
            <p class="empty-sub">导入税务系统下载的「免退税申报 · 出口报关单管理」Excel 原表后，这里会列示逐条报关明细。</p>
            <el-button v-if="canWrite" type="primary" @click="importVisible = true">导入原始文件</el-button>
          </div>
          <template v-else>
            <div class="table-bar">
              <TableColumnScroll :table="declTable" />
              <TableColumnConfig :state="declCols" />
            </div>
            <el-table ref="declTable" v-loading="declLoading" :data="declRows" border stripe row-key="declaration_no"
              empty-text="没有符合条件的报关明细">
              <el-table-column v-for="col in visibleDeclarationColumns" :key="col.label" :label="col.label" :min-width="col.width"
                :width="col.fixedWidth" :align="col.numeric ? 'right' : 'left'" show-overflow-tooltip>
                <template #default="{ row }"><span :class="{ 'num-nowrap': col.numeric || col.label.includes('日期') || col.label.includes('号') }">{{ row.source_values[col.label] || '—' }}</span></template>
              </el-table-column>
              <el-table-column label="操作" class-name="doc-action-cell" width="78" fixed="right">
                <template #default="{ row }">
                  <el-button link type="primary" @click="declDetail = row">详情</el-button>
                </template>
              </el-table-column>
            </el-table>
            <el-pagination v-if="declTotal" v-model:current-page="declPage" v-model:page-size="declSize" :total="declTotal"
              layout="total, sizes, prev, pager, next" :page-sizes="[20, 50, 100]"
              @current-change="loadDeclarations" @size-change="searchDeclarations" />
          </template>
        </template>

        <InvoiceLinesTab v-else-if="activeTab === 'invoices'" :initial-keyword="tabKeyword" :focus-filter="invoiceFocus"
          :pending-count="summary?.unmatchedInvoiceLines" :can-write="canWrite" :refresh-key="refreshKey"
          @import="importVisible = true" @changed="refreshAll" @keyword-change="onTabKeyword" />

        <BankStatementsTab v-else-if="activeTab === 'bank'" :initial-keyword="tabKeyword" :focus-status="bankFocus"
          :can-write="canWrite" :refresh-key="refreshKey"
          @import="importVisible = true" @go-reconcile="switchTab('reconcile')" @match="openMergeFromBank" @keyword-change="onTabKeyword" />
      </div>
    </section>

    <UnifiedImportDialog v-model="importVisible" @imported="onImported" />
    <RefundFilingMatchDialog v-model="filingVisible" @matched="onMatchConfirmed" />

    <ReconcileDetailDrawer :contract-no="detailContractNo" :refresh-key="refreshKey" :can-write="canWrite" @close="detailContractNo = null"
      @open-match="openMatchFromDetail" @open-merge="openMergeFromDetail" @open-sync="openSyncFromDetail" @changed="refreshAll" />

    <ConfirmMatchDialog v-model="confirmVisible" :mode="confirmMode" :row="confirmRow" :bank="confirmBank"
      :detail="confirmDetail" @confirmed="onMatchConfirmed" />

    <el-dialog :model-value="!!declDetail" title="报关明细" width="min(760px, 96vw)" @close="declDetail = null">
      <el-descriptions v-if="declDetail" :column="2" border>
        <el-descriptions-item v-for="col in TAX_DECLARATION_COLUMNS" :key="col" :label="col">
          {{ declDetail.source_values[col] || '—' }}
        </el-descriptions-item>
        <el-descriptions-item label="来源文件">{{ declDetail.source_file }}</el-descriptions-item>
      </el-descriptions>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { Upload } from '@element-plus/icons-vue';
import type {
  ReconcileDetailResponse, ReconcileRow, ReconcileSummary, TaxColumn, TaxDeclarationItem, TaxImportKind,
} from '@i9/types';
import { TAX_DECLARATION_COLUMNS } from '@i9/types';
import { UserRole } from '@i9/types';
import { exportTaxApi } from '@/api/exportTax';
import { currentCompany } from '@/utils/companyScope';
import { useAuthStore } from '@/stores/auth';
import TableColumnScroll from '@/components/TableColumnScroll.vue';
import TableColumnConfig from '@/components/TableColumnConfig.vue';
import { useTableColumns } from '@/utils/tableColumns';
import UnifiedImportDialog from './components/UnifiedImportDialog.vue';
import RefundFilingMatchDialog from './components/RefundFilingMatchDialog.vue';
import ReconcileTab from './components/ReconcileTab.vue';
import ReconcileDetailDrawer from './components/ReconcileDetailDrawer.vue';
import ConfirmMatchDialog from './components/ConfirmMatchDialog.vue';
import InvoiceLinesTab from './components/InvoiceLinesTab.vue';
import BankStatementsTab from './components/BankStatementsTab.vue';
import type { MatchBank, MatchRow } from './display';
import { fmtMoney, fmtNumber } from './display';

type TabKey = 'reconcile' | 'declarations' | 'invoices' | 'bank';
const TAB_KEYS: TabKey[] = ['reconcile', 'declarations', 'invoices', 'bank'];

const route = useRoute();
const auth = useAuthStore();
const canWrite = computed(() => auth.hasRole(UserRole.ADMIN) || auth.hasRole(UserRole.FINANCE));
const companyName = computed(() => currentCompany.value?.name ?? '未选择公司');

const activeTab = ref<TabKey>(initializeTab());
const tabKeyword = ref(String(route.query.keyword ?? ''));
const onlyRecommended = ref(false);
const invoiceFocus = ref<'pending' | 'abnormal' | ''>('');
const bankFocus = ref('');
const summary = ref<ReconcileSummary | null>(null);
const refreshKey = ref(0);
const importVisible = ref(false);
const filingVisible = ref(false);

const reconcileTab = ref<InstanceType<typeof ReconcileTab> | null>(null);

function initializeTab(): TabKey {
  const value = String(route.query.tab ?? '');
  return (TAB_KEYS as string[]).includes(value) ? value as TabKey : 'reconcile';
}

const tabDefs = computed(() => {
  const pendingInvoices = Number(summary.value?.unmatchedInvoiceLines ?? 0);
  const openBanks = Number(summary.value?.openBankCount ?? 0);
  return [
    { key: 'reconcile' as TabKey, label: '三源对账', badge: '' },
    { key: 'declarations' as TabKey, label: '报关明细', badge: '' },
    { key: 'invoices' as TabKey, label: '退税进项发票', badge: pendingInvoices ? '待挂接 ' + pendingInvoices : '' },
    { key: 'bank' as TabKey, label: '银行退库流水', badge: openBanks ? '未认领 ' + openBanks : '' },
  ];
});

const kpiCards = computed(() => {
  const data = summary.value;
  return [
    { key: 'pending', label: '待核销退税额', value: data ? fmtMoney(data.pendingRefundTotal) : '—', sub: '已配票待退库' },
    { key: 'ready', label: '可核销匹配', value: data ? Number(data.readyCount) + ' 票' : '—', sub: '金额精确匹配' },
    { key: 'invoices', label: '待挂接发票行', value: data ? Number(data.unmatchedInvoiceLines) + ' 行' : '—', sub: '点击筛选' },
    { key: 'bank', label: '未认领退库流水', value: data ? Number(data.openBankCount) + ' 笔' : '—', sub: data ? fmtMoney(data.openBankTotal) : '—' },
  ];
});

// ── 汇总 KPI（GET /export-tax/reconcile 顶层 summary；缺失时按不可用兜底） ──
let summarySeq = 0;
async function loadSummary() {
  if (!currentCompany.value) { summary.value = null; return; }
  const seq = ++summarySeq;
  try {
    const response = await exportTaxApi.reconcile({ page: 1, size: 1 });
    if (seq === summarySeq) summary.value = response.summary ?? null;
  } catch {
    if (seq === summarySeq) summary.value = null;
  }
}
function onSummary(value: ReconcileSummary | undefined) {
  if (value === undefined) { if (!currentCompany.value) summary.value = null; return; }
  summary.value = value;
}
function refreshAll() {
  refreshKey.value += 1;
  void loadSummary();
}

// ── URL Query 同步（tab / keyword；从单票核对跳入时自动筛选） ──
// 【不能用 router.replace】MainLayout 的布局页签以 route.fullPath 为唯一键（stores/tabs.ts），
// 每换一次 query 就会被当成新页面 push 一个「出口退税」页签。这里只改地址栏（replaceState），
// 不触发路由导航，因而不会新增布局页签；刷新/分享仍能按 ?tab=&keyword= 还原。
function syncUrl(query: Record<string, string>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value) params.set(key, value);
  const search = params.toString();
  if ((window.location.search || '').replace(/^\?/, '') === search) return;
  const url = window.location.pathname + (search ? '?' + search : '') + (window.location.hash || '');
  window.history.replaceState(window.history.state, '', url);
}
function switchTab(tab: TabKey) {
  if (activeTab.value === tab) return;
  activeTab.value = tab;
  tabKeyword.value = '';
  onlyRecommended.value = false;
  invoiceFocus.value = '';
  bankFocus.value = '';
  declKeyword.value = '';
  declState.value = '';
  syncUrl({ tab });
  if (tab === 'declarations') void loadDeclarations();
}
function onTabKeyword(keyword: string) {
  tabKeyword.value = keyword;
  syncUrl(keyword ? { tab: activeTab.value, keyword } : { tab: activeTab.value });
}

// ── KPI 卡片快捷筛选 ──
function onKpi(key: string) {
  if (key === 'pending') {
    if (activeTab.value !== 'reconcile') { switchTab('reconcile'); } else { reconcileTab.value?.resetFilters?.(); }
    return;
  }
  if (key === 'ready') {
    if (activeTab.value !== 'reconcile') { switchTab('reconcile'); }
    onlyRecommended.value = true;
    return;
  }
  if (key === 'invoices') {
    if (activeTab.value !== 'invoices') { switchTab('invoices'); }
    invoiceFocus.value = 'pending';
    return;
  }
  if (activeTab.value !== 'bank') { switchTab('bank'); }
  bankFocus.value = 'UNMATCHED';
}

// ── 报关明细（Tab 2，现有接口） ──
interface DeclarationColumn { label: TaxColumn; width: number; fixedWidth?: number; numeric?: boolean; }
const declarationColumns: DeclarationColumn[] = [
  { label: '出口货物报关单号', width: 190 },
  { label: '出口合同号', width: 145 },
  { label: '出口日期', width: 110 },
  { label: '海关商品名称', width: 130 },
  { label: '成交数量', width: 100, numeric: true },
  { label: '成交单位', width: 84 },
  { label: '成交货币', width: 84 },
  { label: '成交总价', width: 120, numeric: true },
  { label: '数据类型', width: 92 },
  { label: '申报业务', width: 100 },
];
const declTable = ref();
const declCols = useTableColumns(
  'export-tax.declarations',
  declarationColumns.slice(1).map((c) => ({ key: c.label, label: c.label })),
  () => auth.userId,
  () => { void nextTick(() => declTable.value?.doLayout?.()); },
);
const visibleDeclarationColumns = computed(() =>
  declarationColumns.filter((c, i) => i === 0 || declCols.isVisible(c.label)),
);
const declKeyword = ref(activeTab.value === 'declarations' ? tabKeyword.value : '');
const declState = ref('');
const declPage = ref(1);
const declSize = ref(20);
const declTotal = ref(0);
const declRows = ref<TaxDeclarationItem[]>([]);
const declLoading = ref(false);
const declDetail = ref<TaxDeclarationItem | null>(null);
let declarationSeq = 0;
async function loadDeclarations() {
  if (!currentCompany.value) return;
  const seq = ++declarationSeq;
  declLoading.value = true;
  try {
    const response = await exportTaxApi.list({
      page: declPage.value, size: declSize.value,
      keyword: declKeyword.value.trim() || undefined, state: declState.value || undefined,
    });
    if (seq !== declarationSeq) return;
    declRows.value = response.data ?? [];
    declTotal.value = Number(response.total ?? declRows.value.length);
  } catch {
    if (seq !== declarationSeq) return;
    declRows.value = []; declTotal.value = 0;
  } finally {
    if (seq === declarationSeq) declLoading.value = false;
  }
}
function searchDeclarations() { declPage.value = 1; void loadDeclarations(); onTabKeyword(declKeyword.value.trim()); }
function resetDeclarationFilters() { declKeyword.value = ''; declState.value = ''; declPage.value = 1; void loadDeclarations(); }

// ── 三源明细抽屉 / 核销弹窗 ──
const detailContractNo = ref<string | null>(null);
const confirmVisible = ref(false);
const confirmMode = ref<'single' | 'merge' | 'sync'>('single');
const confirmRow = ref<MatchRow | null>(null);
const confirmBank = ref<MatchBank | null>(null);
const confirmDetail = ref<ReconcileDetailResponse | null>(null);

function bankFromSuggestion(suggestion: ReconcileRow['suggestion']): MatchBank | null {
  if (!suggestion) return null;
  return {
    bankStatementId: Number(suggestion.bankStatementId),
    bankSerialNo: suggestion.bankSerialNo,
    txDate: suggestion.txDate,
    creditAmount: Number(suggestion.creditAmount ?? 0),
    remainingAmount: Number(suggestion.remainingAmount ?? 0),
  };
}
function openDetail(contractNo: string) { detailContractNo.value = contractNo; }
function openMatch(row: ReconcileRow) {
  confirmMode.value = 'single'; confirmRow.value = row; confirmDetail.value = null;
  confirmBank.value = bankFromSuggestion(row.suggestion); confirmVisible.value = true;
}
function openMerge(row: ReconcileRow) {
  confirmMode.value = 'merge'; confirmRow.value = row; confirmDetail.value = null;
  confirmBank.value = bankFromSuggestion(row.suggestion); confirmVisible.value = true;
}
async function openSync(row: ReconcileRow) {
  try {
    const response = await exportTaxApi.reconcileDetail(row.contractNo);
    const detail = response.data;
    const targetMatch = detail.matches.find((item) => !item.settlementSynced) ?? detail.matches[0] ?? null;
    if (targetMatch) {
      openSyncFromDetail(detail, targetMatch.matchId);
      return;
    }
  } catch {
    // 兜底沿用行数据
  }
  confirmMode.value = 'sync'; confirmRow.value = row; confirmDetail.value = null;
  confirmBank.value = bankFromSuggestion(row.suggestion); confirmVisible.value = true;
}
function openMergeFromBank(bank: MatchBank) {
  confirmMode.value = 'merge'; confirmRow.value = null; confirmDetail.value = null;
  confirmBank.value = bank; confirmVisible.value = true;
}
function matchRowFromDetail(detail: ReconcileDetailResponse, targetMatchId?: number): MatchRow {
  const match = (targetMatchId != null
    ? detail.matches.find((item) => Number(item.matchId) === Number(targetMatchId))
    : null) ?? detail.matches.find((item) => !item.settlementSynced) ?? detail.matches[0] ?? null;
  return {
    contractNo: detail.contractNo,
    refundableTotal: Number(detail.totals.refundableTotal || 0),
    matchId: match ? Number(match.matchId) : null,
    matchedAmount: match ? Number(match.matchedAmount || 0) : Number(detail.totals.matchedAmount || 0),
    settlementSynced: !!match?.settlementSynced,
    reconcileStatus: match
      ? (match.settlementSynced ? 'CLOSED' : 'MATCHED_PENDING_SYNC')
      : (detail.suggestion ? 'READY_TO_MATCH' : 'INVOICED_WAIT_BANK'),
    suggestion: detail.suggestion,
  };
}
function openMatchFromDetail(detail: ReconcileDetailResponse) {
  confirmMode.value = 'single'; confirmDetail.value = detail; confirmRow.value = matchRowFromDetail(detail);
  confirmBank.value = bankFromSuggestion(detail.suggestion); confirmVisible.value = true;
}
function openMergeFromDetail(detail: ReconcileDetailResponse) {
  confirmMode.value = 'merge'; confirmDetail.value = detail; confirmRow.value = matchRowFromDetail(detail);
  confirmBank.value = bankFromSuggestion(detail.suggestion); confirmVisible.value = true;
}
function openSyncFromDetail(detail: ReconcileDetailResponse, matchId?: number) {
  const row = matchRowFromDetail(detail, matchId);
  const match = (matchId != null
    ? detail.matches.find((item) => Number(item.matchId) === Number(matchId))
    : null) ?? detail.matches.find((item) => !item.settlementSynced) ?? detail.matches[0] ?? null;
  confirmMode.value = 'sync'; confirmDetail.value = detail; confirmRow.value = row;
  confirmBank.value = match ? {
    bankStatementId: Number(match.bank.id), bankSerialNo: match.bank.bankSerialNo, txDate: match.bank.txDate,
    creditAmount: Number(match.bank.creditAmount ?? 0), remainingAmount: Number(row.matchedAmount || 0),
  } : null;
  confirmVisible.value = true;
}
function onMatchConfirmed() {
  // refreshKey 同时驱动当前页签列表、三源明细抽屉与顶部 KPI
  refreshAll();
}

// ── 统一导入完成：切到对应页签并刷新 ──
function onImported(kind: TaxImportKind) {
  importVisible.value = false;
  refreshAll();
  if (kind === 'declaration') { if (activeTab.value !== 'declarations') switchTab('declarations'); else void loadDeclarations(); }
  else if (kind === 'invoice') { if (activeTab.value !== 'invoices') switchTab('invoices'); }
  else if (kind === 'bank') { if (activeTab.value !== 'bank') switchTab('bank'); }
}

watch(refreshKey, () => {
  if (activeTab.value === 'declarations') void loadDeclarations();
});
watch(() => currentCompany.value?.id, (id) => {
  summary.value = null;
  declRows.value = []; declTotal.value = 0; declDetail.value = null; detailContractNo.value = null;
  if (id) { void loadSummary(); if (activeTab.value === 'declarations') void loadDeclarations(); }
});
onMounted(() => {
  void loadSummary();
  if (activeTab.value === 'declarations') void loadDeclarations();
});
</script>

<style scoped>
.tax-page { display: flex; flex-direction: column; gap: 14px; padding: 16px; }
.page-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.head-left { display: flex; align-items: baseline; gap: 14px; flex-wrap: wrap; }
.head-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.page-title { margin: 0; font-size: 20px; color: var(--gray-9); }
.company-chip {
  padding: 3px 10px; border-radius: 999px; background: var(--el-color-primary-light-9);
  color: var(--indigo); font-size: 13px;
}
.kpi-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; }
.kpi-card {
  display: flex; flex-direction: column; align-items: flex-start; gap: 4px; padding: 14px 16px;
  border: 1px solid var(--gray-1); border-radius: var(--r-lg); background: #fff; cursor: pointer;
  text-align: left; font: inherit; box-shadow: var(--shadow-xs);
  transition: box-shadow 0.16s var(--ease), border-color 0.16s var(--ease);
}
.kpi-card:hover { border-color: var(--el-color-primary-light-7); box-shadow: var(--shadow-sm); }
.kpi-card:focus-visible { outline: 2px solid var(--indigo-l); outline-offset: 2px; }
.kpi-label { color: var(--gray-5); font-size: 13px; }
.kpi-value { color: var(--gray-9); font-size: 21px; line-height: 1.25; }
.kpi-sub { color: var(--gray-5); font-size: 12px; }
.num { font-variant-numeric: tabular-nums; }

.workbench { border: 1px solid var(--gray-1); border-radius: var(--r-lg); background: #fff; overflow: hidden; }
.tab-bar {
  display: flex; align-items: center; gap: 4px; padding: 6px 12px 0;
  border-bottom: 1px solid var(--gray-1); background: var(--canvas); overflow-x: auto;
}
.tab-btn {
  display: inline-flex; align-items: center; gap: 7px; padding: 9px 14px; cursor: pointer;
  border: 0; border-bottom: 2px solid transparent; background: transparent;
  color: var(--gray-5); font: inherit; font-size: 14px; white-space: nowrap;
}
.tab-btn:hover { color: var(--indigo); }
.tab-btn.active { color: var(--indigo); font-weight: 600; border-bottom-color: var(--indigo); }
.tab-dot { width: 7px; height: 7px; border-radius: 50%; background: transparent; }
.tab-btn.active .tab-dot { background: var(--rust); }
.tab-badge {
  padding: 0 7px; border-radius: 9px; background: var(--el-color-warning-light-9);
  color: #845018; font-size: 11px; line-height: 18px;
}
.tab-panel { padding: 14px 16px 16px; display: flex; flex-direction: column; gap: 10px; }

.filter-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.filter-keyword { width: 268px; }
.filter-select { width: 132px; }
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
.el-pagination { justify-content: flex-end; margin-top: 4px; }

@media (max-width: 1280px) {
  .tax-page { padding: 12px; gap: 12px; }
  .kpi-grid { gap: 10px; }
  .kpi-value { font-size: 18px; }
  .filter-keyword { width: 230px; }
}
</style>
