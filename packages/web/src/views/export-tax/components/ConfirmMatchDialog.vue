<template>
  <el-dialog :model-value="modelValue" :title="dialogTitle" width="min(920px, 95vw)" destroy-on-close
    :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving"
    @update:model-value="onVisible">
    <div v-loading="initializing" class="confirm-body">
      <p v-if="error" class="err-line" role="alert">{{ error }}</p>

      <div v-if="bank" class="bank-card">
        <div class="bank-item"><span class="label">到账日期</span><b>{{ fmtDate(bank.txDate) }}</b></div>
        <div class="bank-item"><span class="label">银行流水号</span><b class="serial" :title="bank.bankSerialNo">{{ bank.bankSerialNo }}</b></div>
        <div class="bank-item"><span class="label">{{ mode === 'sync' ? '本次核销金额' : '本次可用余额' }}</span>
          <b class="num amount">{{ fmtMoney(bankRemaining) }}</b></div>
        <div v-if="mode === 'single' && suggestion" class="bank-item">
          <span class="label">系统推荐</span><b>{{ suggestionLabel }}</b>
        </div>
      </div>

      <!-- 单票 / 补回写 -->
      <template v-if="mode !== 'merge'">
        <div class="contract-line">
          <div class="contract-name">出口合同号 <strong>{{ singleContractNo }}</strong></div>
          <div><span class="label">本票应退税额</span> <b class="num">{{ fmtMoney(singleRefundable) }}</b></div>
          <div class="amount-input">
            <span class="label">本次核销金额</span>
            <el-input-number :model-value="singleAmount" :min="0" :precision="2" :controls="false" size="small"
              :disabled="mode === 'sync' || initializing" @update:model-value="onSingleAmount" />
          </div>
        </div>

        <div v-if="hasSingle" class="sync-block">
          <div class="sync-head">
            <span class="sync-title">{{ mode === 'sync' ? '结算单回写分摊' : '同步回写结算单' }}</span>
            <el-switch v-if="mode !== 'sync'" :model-value="singleItem.syncSettlement" :disabled="initializing || !syncAllowed(singleItem)" @update:model-value="setSyncSettlement(singleItem, $event)" />
            <span v-if="singleItem.loading" class="hint">正在读取关联结算单…</span>
            <span v-else-if="singleItem.loaded && !singleItem.candidates.length" class="hint warn">
              暂未找到关联结算单，将先完成三源核销并标记为「待回写」，建单后可补同步。
            </span>
            <span v-else-if="singleItem.syncSettlement && !writableCandidates(singleItem).length" class="hint warn">
              关联结算单退税均已到账，不能重复回写；可关闭同步，仅核销三源记录。
            </span>
          </div>
          <p v-if="pendingFragments" class="hint warn">本批尚有其他水单待处理，本次仅登记到账，暂不办结。</p>
          <template v-if="singleItem.candidates.length && singleItem.syncSettlement">
            <el-table :data="singleItem.candidates" border size="small" row-key="settlementId" class="alloc-table">
              <el-table-column label="结算单号" min-width="136" show-overflow-tooltip>
                <template #default="{ row }">
                  <span :class="{ readonly: row.writable === false }">{{ row.settlementNo }}</span>
                </template>
              </el-table-column>
              <el-table-column label="订单号" min-width="104" show-overflow-tooltip>
                <template #default="{ row }">{{ row.orderNo || (row.orderId ? '#' + row.orderId : '—') }}</template>
              </el-table-column>
              <el-table-column prop="styleNo" label="款号" min-width="84" show-overflow-tooltip />
              <el-table-column label="当前退税状态" min-width="116">
                <template #default="{ row }">
                  <el-tag :type="row.writable === false ? 'info' : 'success'" size="small">{{ refundStatusLabel(row.refundStatus) }}</el-tag>
                  <div class="sub-line num">{{ refundSubLabel(row) }} {{ fmtMoney(row.taxRefund) }}</div>
                </template>
              </el-table-column>
              <el-table-column label="发票货值占比" width="112" align="right" class-name="num">
                <template #default="{ row }">{{ fmtPercent(Number(row.orderAmount), singleOrderTotal) }}</template>
              </el-table-column>
              <el-table-column label="分摊金额" width="140" align="right">
                <template #default="{ row }">
                  <el-input-number :model-value="singleItem.allocations[row.settlementId] ?? 0" :min="0" :precision="2"
                    :controls="false" size="small" :disabled="row.writable === false"
                    @update:model-value="onAllocationInput(singleItem, row, $event)" />
                </template>
              </el-table-column>
              <el-table-column label="标记办结" width="82" align="center">
                <template #default="{ row }">
                  <el-checkbox :model-value="!pendingFragments && singleItem.complete[row.settlementId] !== false"
                    :disabled="pendingFragments || row.writable === false" @update:model-value="onCompleteInput(singleItem, row, $event)" />
                </template>
              </el-table-column>
            </el-table>
            <div class="alloc-bar" :class="{ bad: !itemAllocationOk(singleItem) }">
              <span>分摊合计 <b class="num">{{ fmtMoney(allocationSum(singleItem)) }}</b>
                / 本票核销额 <b class="num">{{ fmtMoney(Number(singleItem.amount)) }}</b></span>
              <span v-if="!itemAllocationOk(singleItem)" class="diff">差额 {{ fmtMoney(allocationDiff(singleItem)) }}，请调整分摊金额</span>
              <span v-else class="ok">✓ 分摊一致</span>
            </div>
          </template>
        </div>
      </template>

      <!-- 1 对多合并核销 -->
      <template v-else>
        <div class="progress-strip">
          <span>已选合计 <b class="num">{{ fmtMoney(selectedTotal) }}</b></span>
          <span>流水余额 <b class="num">{{ fmtMoney(bankRemaining) }}</b></span>
          <span :class="{ bad: !totalDiffOk }">剩余差额 <b class="num">{{ fmtMoney(totalDiff) }}</b></span>
          <el-button v-if="suggestion" size="small" link type="primary" @click="applySuggestion">采用推荐组合</el-button>
        </div>
        <el-table :data="contracts" border size="small" row-key="contractNo" max-height="300" class="merge-table">
          <el-table-column label="选择" width="56" align="center">
            <template #default="{ row }">
              <el-checkbox :model-value="row.selected" @update:model-value="onSelectContract(row, $event)" />
            </template>
          </el-table-column>
          <el-table-column label="出口合同号" min-width="132" show-overflow-tooltip>
            <template #default="{ row }"><strong>{{ row.contractNo }}</strong></template>
          </el-table-column>
          <el-table-column label="应退税额" width="118" align="right" class-name="num">
            <template #default="{ row }">{{ fmtMoney(row.refundableTotal) }}</template>
          </el-table-column>
          <el-table-column label="本次核销金额" width="148" align="right">
            <template #default="{ row }">
              <el-input-number :model-value="row.amount" :min="0" :precision="2" :controls="false" size="small"
                :disabled="!row.selected" @update:model-value="onContractAmount(row, $event)" />
            </template>
          </el-table-column>
          <el-table-column label="结算同步" width="94" align="center">
            <template #default="{ row }">
              <el-switch v-model="row.syncSettlement" :disabled="!row.selected || !syncAllowed(row)" />
            </template>
          </el-table-column>
          <el-table-column label="分摊" width="92" align="center">
            <template #default="{ row }">
              <el-button size="small" link type="primary" :disabled="!row.selected"
                @click="toggleExpand(row)">{{ row.expanded ? '收起' : '分摊' }}</el-button>
            </template>
          </el-table-column>
        </el-table>
        <div v-for="row in expandedContracts" :key="'expand-' + row.contractNo" class="merge-expand">
          <div class="merge-expand-head">
            <strong>{{ row.contractNo }}</strong>
            <span>核销金额 <b class="num">{{ fmtMoney(Number(row.amount)) }}</b></span>
            <span v-if="row.loading" class="hint">正在读取关联结算单…</span>
            <span v-else-if="row.loaded && !row.candidates.length" class="hint warn">暂无关联结算单，将标记「待回写」。</span>
          </div>
          <el-table v-if="row.candidates.length" :data="row.candidates" border size="small" row-key="settlementId">
            <el-table-column prop="settlementNo" label="结算单号" min-width="140" show-overflow-tooltip />
            <el-table-column label="订单号" min-width="112" show-overflow-tooltip>
              <template #default="{ row: candidate }">{{ candidate.orderNo || (candidate.orderId ? '#' + candidate.orderId : '—') }}</template>
            </el-table-column>
            <el-table-column label="当前退税状态" min-width="116">
              <template #default="{ row: candidate }">
                <el-tag :type="candidate.writable === false ? 'info' : 'success'" size="small">{{ refundStatusLabel(candidate.refundStatus) }}</el-tag>
              </template>
            </el-table-column>
            <el-table-column label="发票货值占比" width="104" align="right" class-name="num">
              <template #default="{ row: candidate }">{{ fmtPercent(Number(candidate.orderAmount), row.orderTotal) }}</template>
            </el-table-column>
            <el-table-column label="分摊金额" width="146" align="right">
              <template #default="{ row: candidate }">
                <el-input-number :model-value="row.allocations[candidate.settlementId] ?? 0" :min="0" :precision="2"
                  :controls="false" size="small" :disabled="candidate.writable === false"
                  @update:model-value="onAllocationInput(row, candidate, $event)" />
              </template>
            </el-table-column>
          </el-table>
          <div v-if="row.candidates.length && row.syncSettlement" class="alloc-bar" :class="{ bad: !itemAllocationOk(row) }">
            <span>分摊合计 <b class="num">{{ fmtMoney(allocationSum(row)) }}</b> / 本票核销额 <b class="num">{{ fmtMoney(Number(row.amount)) }}</b></span>
            <span v-if="!itemAllocationOk(row)" class="diff">差额 {{ fmtMoney(allocationDiff(row)) }}</span>
            <span v-else class="ok">✓ 分摊一致</span>
          </div>
        </div>
      </template>

      <el-input v-model="remark" class="remark" maxlength="300" show-word-limit placeholder="核销备注（可选，最多 300 字）" />
    </div>

    <template #footer>
      <div class="footer-row">
        <span class="footer-hint" :class="{ bad: !canConfirm && !initializing }">{{ footerHint }}</span>
        <div class="footer-actions">
          <el-button :disabled="saving" @click="close">取消</el-button>
          <el-button type="primary" :disabled="!canConfirm" :loading="saving" @click="submit">{{ submitLabel }}</el-button>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import type {
  ReconcileDetailResponse, ReconcileSuggestion, SettlementAllocationCandidate, SettlementAllocationInput,
} from '@i9/types';
import { exportTaxApi } from '@/api/exportTax';
import { fetchAllPages } from '@/utils/fetchAll';
import { fmtDate } from '@/utils/format';
import type { MatchBank, MatchRow } from '../display';
import { fmtMoney, fmtPercent, refundStatusLabel } from '../display';

interface ContractItem {
  contractNo: string;
  refundableTotal: number;
  selected: boolean;
  amount: number;
  syncSettlement: boolean;
  candidates: SettlementAllocationCandidate[];
  allocations: Record<number, number>;
  complete: Record<number, boolean>;
  expanded: boolean;
  loading: boolean;
  loaded: boolean;
  orderTotal: number;
}

const props = defineProps<{
  modelValue: boolean;
  mode: 'single' | 'merge' | 'sync';
  row?: MatchRow | null;
  bank?: MatchBank | null;
  detail?: ReconcileDetailResponse | null;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: boolean]; confirmed: [] }>();

const contracts = ref<ContractItem[]>([]);
const bank = ref<MatchBank | null>(null);
const remark = ref('');
const error = ref('');
const initializing = ref(false);
const saving = ref(false);
let initSeq = 0;

const suggestion = computed<ReconcileSuggestion | null>(() => props.row?.suggestion ?? props.detail?.suggestion ?? null);
const dialogTitle = computed(() => {
  if (props.mode === 'sync') return '补回写结算单 · ' + singleContractNo.value;
  if (props.mode === 'merge') return '合并退库核销 · ' + (bank.value?.bankSerialNo ?? '');
  return '核销确认 · ' + singleContractNo.value;
});
const pendingFragments = computed(() => props.mode === 'sync' &&
  !!props.detail?.matches.find(m => Number(m.matchId) === Number(props.row?.matchId))?.pendingFragments);
const submitLabel = computed(() => props.mode === 'sync' ? '确认回写' : '确认核销');
const EMPTY_ITEM: ContractItem = {
  contractNo: '', refundableTotal: 0, selected: false, amount: 0, syncSettlement: false,
  candidates: [], allocations: {}, complete: {}, expanded: false, loading: false, loaded: true, orderTotal: 0,
};
const singleItem = computed<ContractItem>(() => contracts.value[0] ?? EMPTY_ITEM);
const hasSingle = computed(() => contracts.value.length > 0);
const singleContractNo = computed(() => singleItem.value?.contractNo ?? props.row?.contractNo ?? props.detail?.contractNo ?? '—');
const singleRefundable = computed(() => Number(singleItem.value?.refundableTotal ?? props.row?.refundableTotal ?? props.detail?.totals.refundableTotal ?? 0));
const singleAmount = computed(() => Number(singleItem.value?.amount ?? 0));
const singleOrderTotal = computed(() => Number(singleItem.value?.orderTotal ?? 0));
const matchedAmount = computed(() => Number(props.row?.matchedAmount ?? props.detail?.totals.matchedAmount ?? 0));
const bankRemaining = computed(() => {
  if (props.mode === 'sync') return matchedAmount.value;
  return Number(bank.value?.remainingAmount ?? 0);
});
const selectedContracts = computed(() => contracts.value.filter((item) => item.selected));
const selectedTotal = computed(() => round2(selectedContracts.value.reduce((sum, item) => sum + Number(item.amount || 0), 0)));
const totalDiff = computed(() => round2(selectedTotal.value - bankRemaining.value));
const totalDiffOk = computed(() => Math.abs(totalDiff.value) <= 0.01);
const expandedContracts = computed(() => contracts.value.filter((item) => item.selected && item.expanded));
const suggestionLabel = computed(() => {
  const type = suggestion.value?.type;
  if (type === 'EXACT_SINGLE') return '1 对 1 精确命中';
  if (type === 'MERGE_SUBSET') return '合并推荐（共 ' + (suggestion.value?.contracts.length ?? 0) + ' 票）';
  if (type === 'AMBIGUOUS_SINGLE') return '多张同额合同待选';
  return '需手工配单';
});

function round2(value: number): number { return Math.round((Number(value) + Number.EPSILON) * 100) / 100; }
function allocationSum(item: ContractItem): number {
  return round2(item.candidates.reduce((sum, candidate) => sum + Number(item.allocations[candidate.settlementId] ?? 0), 0));
}
function allocationDiff(item: ContractItem): number { return round2(allocationSum(item) - Number(item.amount || 0)); }
function writableCandidates(item: ContractItem): SettlementAllocationCandidate[] {
  return item.candidates.filter((candidate) => candidate.writable !== false);
}
function syncAllowed(item: ContractItem): boolean {
  return !item.loaded || !item.candidates.length || writableCandidates(item).length > 0;
}
function itemAllocationOk(item: ContractItem): boolean {
  if (!item.syncSettlement || !item.candidates.length) return item.loaded || !item.syncSettlement;
  if (!writableCandidates(item).length) return false;
  return allocationDiff(item) === 0;
}

function distribute(item: ContractItem) {
  const amount = round2(Number(item.amount) || 0);
  item.orderTotal = item.candidates.reduce((sum, candidate) => sum + Number(candidate.orderAmount || 0), 0);
  const writable = writableCandidates(item);
  // D-03：权重分母只汇总可写候选行，避免不可写行（已到账/不适用）稀释可写行的分摊比例
  const writableTotal = writable.reduce((sum, candidate) => sum + Number(candidate.orderAmount || 0), 0);
  let used = 0;
  for (const candidate of item.candidates) {
    item.allocations[candidate.settlementId] = 0;
    item.complete[candidate.settlementId] = true;
  }
  writable.forEach((candidate, index) => {
    const isLast = index === writable.length - 1;
    const weight = writableTotal > 0 ? Number(candidate.orderAmount || 0) / writableTotal : (writable.length ? 1 / writable.length : 0);
    const value = isLast ? round2(amount - used) : round2(amount * weight);
    item.allocations[candidate.settlementId] = value;
    used = round2(used + value);
  });
}
function refundSubLabel(row: SettlementAllocationCandidate): string {
  const status = String(row.refundStatus ?? '');
  if (status === 'ESTIMATED') return '暂估';
  if (status === 'PARTIAL') return '部分到账';
  if (status === 'NOT_APPLICABLE') return '无需退税';
  return '已到账';
}
function reallocate(item: ContractItem) {
  if (!item.candidates.length) return;
  distribute(item);
}
function setSyncSettlement(item: ContractItem, value: boolean | string | number) { item.syncSettlement = !!value; }
function onSingleAmount(value: number | null | undefined) {
  const item = singleItem.value;
  if (!item) return;
  item.amount = round2(Number(value ?? 0));
  reallocate(item);
}
function onContractAmount(item: ContractItem, value: number | null | undefined) {
  item.amount = round2(Number(value ?? 0));
  reallocate(item);
}
function onAllocationInput(item: ContractItem, candidate: SettlementAllocationCandidate, value: number | null | undefined) {
  item.allocations[candidate.settlementId] = round2(Number(value ?? 0));
}
function onCompleteInput(item: ContractItem, candidate: SettlementAllocationCandidate, value: boolean | string | number) {
  item.complete[candidate.settlementId] = !!value;
}
function onSelectContract(item: ContractItem, value: boolean | string | number) {
  const selected = !!value;
  if (item.selected === selected) return;
  item.selected = selected;
  if (selected && !item.loaded) void loadCandidates(item);
}
function toggleExpand(item: ContractItem) {
  item.expanded = !item.expanded;
  if (item.expanded && !item.loaded) void loadCandidates(item);
}

async function loadCandidates(item: ContractItem) {
  if (!item.contractNo) return;
  item.loading = true;
  try {
    const response = await exportTaxApi.settlementCandidates(item.contractNo, Number(item.amount) || item.refundableTotal);
    item.candidates = response.data?.items ?? [];
    item.orderTotal = Number(response.data?.totalOrderAmount ?? 0);
    item.loaded = true;
    const writable = writableCandidates(item);
    if (!writable.length && item.candidates.length) item.syncSettlement = false;
    if (item.syncSettlement && writable.length) {
      // 优先采用后端按「货值占比 + 尾差归最后一项」算好的默认分摊；仅当本次核销金额被手工改过才按比例重算
      const defaultTotal = round2(writable.reduce((sum, candidate) => sum + Number(candidate.defaultAmount ?? 0), 0));
      if (Math.abs(defaultTotal - Number(item.amount)) <= 0.01) {
        for (const candidate of item.candidates) {
          item.allocations[candidate.settlementId] = candidate.writable === false
            ? 0 : round2(Number(candidate.defaultAmount ?? 0));
          item.complete[candidate.settlementId] = true;
        }
      } else {
        distribute(item);
      }
    } else {
      distribute(item);
    }
  } catch (e: any) {
    item.loaded = true;
    item.candidates = [];
    error.value = e?.response?.data?.msg || '读取关联结算单失败，可先核销并标记待回写。';
  } finally {
    item.loading = false;
  }
}

function createItem(contractNo: string, refundableTotal: number, preselected: boolean): ContractItem {
  return {
    contractNo, refundableTotal, selected: preselected, amount: round2(refundableTotal),
    syncSettlement: true, candidates: [], allocations: {}, complete: {}, expanded: props.mode !== 'merge' && preselected,
    loading: false, loaded: false, orderTotal: 0,
  };
}


function suggestionBank(value: ReconcileSuggestion | null): MatchBank | null {
  if (!value) return null;
  return {
    bankStatementId: value.bankStatementId, bankSerialNo: value.bankSerialNo, txDate: value.txDate,
    creditAmount: Number(value.creditAmount ?? 0), remainingAmount: Number(value.remainingAmount ?? 0),
  };
}

async function loadOpenContracts() {
  // 后端分页上限 100：逐页拉全（原一页 200 条会 400、error_log 刷屏；单页截断又会漏合同）
  const all: any[] = await fetchAllPages((page, size) => exportTaxApi.reconcile({ page, size }) as any);
  const rows = all.filter((row) => Number(row.refundableTotal) > 0 && !row.matchId);
  contracts.value = rows.map((row) => createItem(row.contractNo, Number(row.refundableTotal), false));
}

function applySuggestion() {
  const value = suggestion.value;
  if (!value) return;
  // 多张同额合同（AMBIGUOUS_SINGLE）：由财务在表中勾选其中 1 张，不预选（否则合计必超流水余额）
  if (value.type === 'AMBIGUOUS_SINGLE') return;
  for (const item of contracts.value) { item.selected = false; }
  for (const contract of value.contracts) {
    let item = contracts.value.find((candidate) => candidate.contractNo === contract.contractNo);
    if (!item) {
      item = createItem(contract.contractNo, Number(contract.refundableTotal), false);
      contracts.value.push(item);
    }
    item.selected = true;
    item.amount = round2(Number(contract.refundableTotal));
    if (!item.loaded) void loadCandidates(item);
  }
}

async function initialize() {
  const seq = ++initSeq;
  contracts.value = []; bank.value = null; remark.value = ''; error.value = '';
  initializing.value = true;
  try {
    if (props.mode === 'merge') {
      bank.value = props.bank ?? suggestionBank(suggestion.value);
      await loadOpenContracts();
      if (seq !== initSeq) return;
      applySuggestion();
      return;
    }
    const contractNo = props.row?.contractNo ?? props.detail?.contractNo ?? '';
    if (!contractNo) return;
    const refundableTotal = Number(props.row?.refundableTotal ?? props.detail?.totals.refundableTotal ?? 0);
    bank.value = props.bank ?? suggestionBank(suggestion.value);
    const amount = props.mode === 'sync'
      ? matchedAmount.value
      : Math.min(round2(refundableTotal), bank.value ? Math.max(0, Number(bank.value.remainingAmount)) : round2(refundableTotal));
    const item = createItem(contractNo, refundableTotal, true);
    item.amount = round2(amount);
    contracts.value = [item];
    // D-03：loadCandidates 已优先采用后端 defaultAmount 并做尾差处理，不能再 reallocate 覆盖
    await loadCandidates(item);
  } catch (e: any) {
    error.value = e?.response?.data?.msg || '准备核销数据失败，请关闭弹窗后重试。';
  } finally {
    if (seq === initSeq) initializing.value = false;
  }
}

const canConfirm = computed(() => {
  if (saving.value || initializing.value) return false;
  if (props.mode === 'sync') {
    const item = contracts.value[0];
    if (!item) return false;
    if (!item.syncSettlement || !writableCandidates(item).length) return false;
    return itemAllocationOk(item);
  }
  if (props.mode === 'merge') {
    if (!bank.value || !selectedContracts.value.length) return false;
    if (!totalDiffOk.value) return false;
    return selectedContracts.value.every((item) => itemAllocationOk(item));
  }
  const item = contracts.value[0];
  if (!item || Number(item.amount) <= 0) return false;
  if (bank.value && Number(item.amount) > Number(bank.value.remainingAmount) + 0.005) return false;
  return itemAllocationOk(item);
});

const footerHint = computed(() => {
  if (initializing.value) return '正在准备核销数据…';
  if (props.mode === 'merge') {
    if (!selectedContracts.value.length) return '请勾选要核销的出口合同';
    if (!totalDiffOk.value) return '已选合计与流水余额不一致（差额 ' + fmtMoney(totalDiff.value) + '）';
  }
  const item = contracts.value[0];
  if (props.mode === 'sync' && item && !writableCandidates(item).length) return '没有可回写的结算单';
  if (item && item.syncSettlement && item.candidates.length && !itemAllocationOk(item)) {
    return '结算单分摊合计与本次核销金额不一致';
  }
  if (canConfirm.value) return props.mode === 'sync' ? '确认后重新写入结算单退税' : '确认后写入核销记录并回写结算单';
  return '请输入有效的核销金额';
});

function buildAllocations(item: ContractItem): SettlementAllocationInput[] | undefined {
  if (!item.syncSettlement || !item.candidates.length) return undefined;
  const writable = writableCandidates(item);
  if (!writable.length) return undefined;
  return writable
    .map((candidate) => ({
      settlementId: candidate.settlementId,
      amount: round2(Number(item.allocations[candidate.settlementId] ?? 0)),
      complete: !pendingFragments.value && item.complete[candidate.settlementId] !== false,
    }))
    // 后端要求每张结算单回写金额 > 0；分摊为 0 的候选行不提交
    .filter((allocation) => allocation.amount > 0);
}

async function submit() {
  if (!canConfirm.value || saving.value) return;
  saving.value = true; error.value = '';
  try {
    if (props.mode === 'sync') {
      const item = contracts.value[0];
      const matchId = props.row?.matchId ?? props.detail?.matches[0]?.matchId;
      if (!matchId) throw new Error('缺少核销记录 ID');
      await exportTaxApi.syncMatchSettlement(matchId, { settlementAllocations: buildAllocations(item) ?? [] });
      ElMessage.success('结算单已补回写');
    } else {
      if (!bank.value) throw new Error('缺少银行退库流水');
      const items = selectedContracts.value.map((item) => ({
        contractNo: item.contractNo,
        matchedAmount: round2(Number(item.amount)),
        settlementAllocations: buildAllocations(item),
      }));
      await exportTaxApi.confirmMatch({
        bankStatementId: bank.value.bankStatementId,
        items,
        remark: remark.value.trim() || undefined,
      });
      ElMessage.success(props.mode === 'merge' ? '合并核销完成' : '核销完成');
    }
    emit('confirmed');
    emit('update:modelValue', false);
  } catch (e: any) {
    error.value = e?.response?.data?.msg || (e instanceof Error && e.message ? e.message : '操作失败，请重试');
  } finally {
    saving.value = false;
  }
}

function onVisible(visible: boolean) { if (!visible && !saving.value) emit('update:modelValue', false); }
function close() { if (!saving.value) emit('update:modelValue', false); }

watch(() => props.modelValue, (visible) => { if (visible) void initialize(); }, { immediate: true });
</script>

<style scoped>
.confirm-body { display: flex; flex-direction: column; gap: 12px; min-height: 220px; }
.err-line { margin: 0; padding: 8px 10px; border-radius: var(--r); background: #fbeaea; color: var(--vermilion); font-size: 13px; }
.bank-card {
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px 22px;
  padding: 10px 14px; border-radius: var(--r-lg); background: var(--canvas); border: 1px solid var(--gray-1);
}
.bank-item { display: flex; align-items: center; gap: 6px; min-width: 0; }
.label { color: var(--gray-5); font-size: 12px; white-space: nowrap; }
.bank-item .amount { color: var(--teal); font-size: 15px; }
.serial { max-width: 210px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; }
.contract-line {
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px 22px;
  padding: 10px 14px; border: 1px solid var(--gray-1); border-radius: var(--r);
}
.contract-name strong { color: var(--indigo); font-size: 14px; }
.amount-input { display: flex; align-items: center; gap: 8px; margin-left: auto; }
.amount-input :deep(.el-input-number) { width: 148px; }
.sync-block { display: flex; flex-direction: column; gap: 8px; }
.sync-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.sync-title { font-weight: 600; font-size: 13px; color: var(--gray-9); }
.hint { font-size: 12px; color: var(--gray-5); }
.hint.warn { color: var(--amber); }
.readonly { color: var(--gray-5); }
.sub-line { color: var(--gray-5); font-size: 12px; margin-top: 2px; }
.alloc-table :deep(.el-input-number) { width: 124px; }
.alloc-bar {
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px;
  padding: 8px 12px; border-radius: var(--r); background: #eef6f0; color: #226748; font-size: 13px;
}
.alloc-bar.bad { background: #fbeaea; color: var(--vermilion); }
.alloc-bar .ok { color: #226748; font-weight: 600; }
.alloc-bar .diff { font-weight: 600; }
.progress-strip {
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px 18px;
  padding: 8px 12px; border-radius: var(--r); background: var(--el-color-primary-light-9); color: var(--indigo); font-size: 13px;
}
.progress-strip .bad { color: var(--vermilion); font-weight: 600; }
.merge-table :deep(.el-input-number) { width: 124px; }
.merge-expand {
  border: 1px solid var(--gray-1); border-radius: var(--r); padding: 10px 12px;
  display: flex; flex-direction: column; gap: 8px;
}
.merge-expand-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 18px; font-size: 13px; }
.merge-expand-head strong { color: var(--indigo); }
.remark { margin-top: 2px; }
.footer-row { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.footer-hint { color: var(--gray-5); font-size: 12px; }
.footer-hint.bad { color: var(--amber); }
.footer-actions { display: flex; gap: 8px; margin-left: auto; }
.num { font-variant-numeric: tabular-nums; }
.warn { color: var(--vermilion); }
@media (max-width: 1280px) {
  .bank-card, .contract-line, .progress-strip { gap: 6px 14px; }
  .amount-input :deep(.el-input-number) { width: 128px; }
}
</style>
