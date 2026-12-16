<template>
  <section class="bank-tab" aria-label="银行退库流水">
    <div class="filter-bar">
      <el-input v-model="keyword" class="filter-keyword" placeholder="流水号 / 对方户名 / 备注" clearable
        @clear="search" @keyup.enter="search" />
      <el-select v-model="matchStatus" class="filter-select" placeholder="核销状态" clearable @change="search">
        <el-option label="未认领" value="UNMATCHED" />
        <el-option label="部分核销" value="PARTIAL" />
        <el-option label="已核销" value="MATCHED" />
      </el-select>
      <el-date-picker v-model="dateFrom" type="date" value-format="YYYY-MM-DD" placeholder="交易日期起" class="filter-date" />
      <el-date-picker v-model="dateTo" type="date" value-format="YYYY-MM-DD" placeholder="交易日期止" class="filter-date" />
      <el-button type="primary" @click="search">查询</el-button>
      <el-button @click="resetFilters">重置</el-button>
    </div>

    <div v-if="!loading && !rows.length" class="empty-state">
      <div class="empty-icon" aria-hidden="true">⇩</div>
      <p class="empty-title">暂无银行电子退库流水</p>
      <p class="empty-sub">从网银导出「银行对账流水」后，用右上角「一键导入原始文件」拖入，系统会自动精准筛出电子退库流水并忽略普通货款与支出。</p>
      <el-button v-if="canWrite" type="primary" @click="emit('import')">一键导入原始文件</el-button>
    </div>

    <template v-else>
      <TableColumnScroll :table="table" />
      <el-table ref="table" v-loading="loading" :data="rows" border stripe row-key="id" empty-text="没有符合条件的银行流水">
        <el-table-column prop="txDate" label="交易日期" width="112" />
        <el-table-column prop="summary" label="摘要" width="104" show-overflow-tooltip />
        <el-table-column label="贷方发生额" width="132" align="right" class-name="num">
          <template #default="{ row }"><b>{{ fmtMoney(row.creditAmount) }}</b></template>
        </el-table-column>
        <el-table-column label="已核销分配" width="122" align="right" class-name="num">
          <template #default="{ row }">{{ fmtMoney(row.allocatedAmount) }}</template>
        </el-table-column>
        <el-table-column label="未分配余额" width="122" align="right" class-name="num">
          <template #default="{ row }">
            <span :class="{ 'positive': remaining(row) > 0.005 }">{{ fmtMoney(remaining(row)) }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="counterpartyName" label="对方户名" min-width="130" show-overflow-tooltip />
        <el-table-column prop="bankSerialNo" label="流水号" min-width="178" show-overflow-tooltip />
        <el-table-column label="关联合同" min-width="152">
          <template #default="{ row }">
            <template v-if="row.contractNos?.length">
              <el-tag v-for="no in row.contractNos" :key="no" size="small" type="success" class="contract-tag"
                title="该合同可能由多笔水单分片核销；撤销请在「三源对账」明细中按分片操作，仅退回本水单对应余额">{{ no }}</el-tag>
            </template>
            <span v-else class="dash">—</span>
          </template>
        </el-table-column>
        <el-table-column prop="remark" label="备注摘要" min-width="230" show-overflow-tooltip />
        <el-table-column label="核销状态" width="104">
          <template #default="{ row }">
            <el-tag :type="matchStatusTag(row.matchStatus).tag" size="small">{{ matchStatusTag(row.matchStatus).label }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="136" fixed="right">
          <template #default="{ row }">
            <div class="row-ops">
              <el-button v-if="canWrite && remaining(row) > 0.005" size="small" type="primary" @click="matchBank(row)">去配单核销</el-button>
              <el-button v-else size="small" @click="emit('go-reconcile')">查看对账</el-button>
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
import { onMounted, ref, watch } from 'vue';
import type { BankRefundStatementItem } from '@i9/types';
import { exportTaxApi } from '@/api/exportTax';
import { currentCompany } from '@/utils/companyScope';
import TableColumnScroll from '@/components/TableColumnScroll.vue';
import type { MatchBank } from '../display';
import { fmtMoney, matchStatusTag } from '../display';

const props = defineProps<{
  initialKeyword?: string;
  focusStatus?: string;
  canWrite: boolean;
  refreshKey?: number;
}>();
const emit = defineEmits<{
  import: [];
  'go-reconcile': [];
  match: [bank: MatchBank];
  'keyword-change': [keyword: string];
}>();

const table = ref();
const keyword = ref(props.initialKeyword ?? '');
const matchStatus = ref(props.focusStatus ?? '');
const dateFrom = ref('');
const dateTo = ref('');
const page = ref(1);
const size = ref(20);
const total = ref(0);
const rows = ref<BankRefundStatementItem[]>([]);
const loading = ref(false);
let requestSeq = 0;

function remaining(row: BankRefundStatementItem): number {
  return Math.round((Number(row.creditAmount || 0) - Number(row.allocatedAmount || 0) + Number.EPSILON) * 100) / 100;
}
function matchBank(row: BankRefundStatementItem) {
  emit('match', {
    bankStatementId: Number(row.id),
    bankSerialNo: row.bankSerialNo,
    txDate: row.txDate,
    creditAmount: Number(row.creditAmount || 0),
    remainingAmount: remaining(row),
  });
}

async function load() {
  if (!currentCompany.value) return;
  const seq = ++requestSeq;
  loading.value = true;
  try {
    const response = await exportTaxApi.listBankStatements({
      page: page.value,
      size: size.value,
      keyword: keyword.value.trim() || undefined,
      matchStatus: matchStatus.value || undefined,
      dateFrom: dateFrom.value || undefined,
      dateTo: dateTo.value || undefined,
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
function search() { page.value = 1; emit('keyword-change', keyword.value.trim()); void load(); }
function reload() { void load(); }
function resetFilters() {
  keyword.value = ''; matchStatus.value = ''; dateFrom.value = ''; dateTo.value = '';
  page.value = 1;
  void load();
}

watch(() => props.refreshKey, () => { void load(); });
watch(() => props.initialKeyword, (value) => { keyword.value = value ?? ''; });
watch(() => props.focusStatus, (value) => {
  if (value !== undefined) { matchStatus.value = value; search(); }
});
watch(() => currentCompany.value?.id, (id) => { if (id) search(); else { rows.value = []; total.value = 0; } });
onMounted(() => { if (currentCompany.value) void load(); });

defineExpose({ reload, search, resetFilters });
</script>

<style scoped>
.bank-tab { display: flex; flex-direction: column; gap: 10px; }
.filter-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.filter-keyword { width: 250px; }
.filter-select { width: 128px; }
.filter-date { width: 148px; }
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
.num { font-variant-numeric: tabular-nums; }
.positive { color: var(--amber); font-weight: 600; }
.contract-tag { margin: 1px 4px 1px 0; }
.dash { color: var(--gray-3); }
.row-ops { display: flex; gap: 4px; }
.el-pagination { justify-content: flex-end; margin-top: 4px; }
@media (max-width: 1280px) {
  .filter-keyword { width: 210px; }
  .filter-date { width: 132px; }
}
</style>
