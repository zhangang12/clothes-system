<template>
  <el-drawer :model-value="!!contractNo" :title="'三源明细对照 · ' + (contractNo || '')" size="min(960px, 95vw)"
    :close-on-click-modal="true" @update:model-value="onVisible">
    <div v-loading="loading" class="drawer-body">
      <p v-if="error" class="drawer-error" role="alert">{{ error }}</p>
      <template v-if="detail">
        <div class="summary-bar">
          <div class="summary-main">
            <div class="summary-contract">
              <span class="summary-label">出口合同号</span>
              <strong>{{ detail.contractNo }}</strong>
            </div>
            <div class="summary-check">
              <span class="summary-label">配票校验</span>
              <el-tooltip v-if="detail.diffDetails?.length" placement="top" :content="detail.diffDetails.join('；')">
                <el-tag :type="checkInfo.tag" size="small">{{ checkInfo.label }}</el-tag>
              </el-tooltip>
              <el-tag v-else :type="checkInfo.tag" size="small">{{ checkInfo.label }}</el-tag>
              <span v-if="detail.suggestion" class="summary-suggest">银行推荐 {{ suggestionLabel }}</span>
            </div>
            <div class="summary-money">
              <span class="summary-label">应退合计</span>
              <b class="num">{{ fmtMoney(detail.totals.refundableTotal) }}</b>
              <span class="summary-label">实到合计</span>
              <b class="num matched">{{ fmtMoney(detail.totals.matchedAmount) }}</b>
              <span class="summary-label">差额</span>
              <b class="num" :class="diffClass">{{ fmtMoney(detail.totals.diffAmount) }}</b>
            </div>
          </div>
          <div class="summary-actions">
            <el-button size="small" :loading="loading" @click="load">刷新</el-button>
            <template v-if="canWrite">
              <el-button v-if="suggestionAction === 'EXACT_SINGLE'" size="small" type="primary" @click="emit('open-match', detail)">一键核销</el-button>
              <el-button v-else-if="suggestionAction === 'MERGE'" size="small" type="primary" @click="emit('open-merge', detail)">合并核销</el-button>
              <el-button v-else-if="pendingSyncMatchId" size="small" type="warning" @click="emit('open-sync', detail, pendingSyncMatchId)">补回写结算</el-button>
            </template>
          </div>
        </div>

        <section class="block">
          <h4 class="block-title"><span class="badge a">A</span>电子税务局报关明细<span class="block-count">{{ detail.declarations.length }} 条</span></h4>
          <el-table :data="detail.declarations" border size="small" max-height="240" row-key="declarationNo">
            <el-table-column prop="declarationNo" label="出口货物报关单号" min-width="190" show-overflow-tooltip />
            <el-table-column prop="exportDate" label="出口日期" width="104" />
            <el-table-column prop="goodsName" label="海关商品名称" min-width="120" show-overflow-tooltip />
            <el-table-column label="成交数量" width="100" align="right" class-name="num">
              <template #default="{ row }">{{ fmtQty(row.quantity) }}</template>
            </el-table-column>
            <el-table-column label="USD 总价" width="126" align="right" class-name="num">
              <template #default="{ row }">{{ fmtUsd(row.usdAmount) }}</template>
            </el-table-column>
            <el-table-column label="RMB 离岸价" width="126" align="right" class-name="num">
              <template #default="{ row }">{{ fmtMoney(row.rmbAmount) }}</template>
            </el-table-column>
            <el-table-column prop="taxState" label="数据类型" width="96">
              <template #default="{ row }">
                <el-tag :type="taxStatusTag(row.taxState)" size="small">{{ row.taxState }}</el-tag>
              </template>
            </el-table-column>
          </el-table>
          <p v-if="!detail.declarations.length" class="block-empty">该合同尚无报关明细（可能只导入了发票）。</p>
        </section>

        <section class="block">
          <h4 class="block-title"><span class="badge b">B</span>电子税务局进项专票明细<span class="block-count">{{ detail.invoices.length }} 行</span></h4>
          <el-table :data="detail.invoices" border size="small" max-height="260" row-key="id">
            <el-table-column prop="invoiceNo" label="数电发票号" min-width="196" show-overflow-tooltip />
            <el-table-column prop="sellerName" label="销方名称" min-width="150" show-overflow-tooltip />
            <el-table-column prop="issueDate" label="开票日期" width="104" />
            <el-table-column prop="goodsName" label="货物名称" min-width="128" show-overflow-tooltip />
            <el-table-column prop="goodsNameNorm" label="归一化品名" min-width="104" show-overflow-tooltip />
            <el-table-column label="数量" width="88" align="right" class-name="num">
              <template #default="{ row }">{{ fmtQty(row.quantity) }}</template>
            </el-table-column>
            <el-table-column label="不含税金额" width="118" align="right" class-name="num">
              <template #default="{ row }">{{ fmtMoney(row.amount) }}</template>
            </el-table-column>
            <el-table-column label="税率" width="76" align="right" class-name="num">
              <template #default="{ row }">{{ fmtNumber(row.taxRate, 0) }}%</template>
            </el-table-column>
            <el-table-column label="税额" width="110" align="right" class-name="num">
              <template #default="{ row }">{{ fmtMoney(row.taxAmount) }}</template>
            </el-table-column>
            <el-table-column label="应退税额" width="114" align="right" class-name="num">
              <template #default="{ row }"><b>{{ fmtMoney(row.refundableAmount) }}</b></template>
            </el-table-column>
            <el-table-column prop="invoiceStatus" label="状态" width="88">
              <template #default="{ row }">
                <el-tag :type="row.invoiceStatus === '正常' && row.isPositive ? 'success' : 'danger'" size="small">{{ row.invoiceStatus }}</el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="remark" label="备注" min-width="130" show-overflow-tooltip />
          </el-table>
          <p v-if="!detail.invoices.length" class="block-empty">该合同尚无进项发票，请在「退税进项发票」页签批量挂接合同号。</p>
        </section>

        <section class="block">
          <h4 class="block-title"><span class="badge c">C</span>银行电子退库与结算回写<span class="block-count">{{ detail.matches.length }} 笔</span></h4>
          <div v-if="detail.matches.length > 1" class="multi-bank-note" data-role="multi-bank-note">
            跨水单合同：共 {{ detail.matches.length }} 笔水单分片核销，实到合计 <b class="num">{{ fmtMoney(detail.totals.matchedAmount) }}</b>；撤销任一分片仅按该笔水单原路退回对应余额。
          </div>
          <template v-if="detail.matches.length">
            <div v-for="match in detail.matches" :key="match.matchId" class="match-card">
              <div class="match-head">
                <div class="match-bank">
                  <strong class="num">{{ fmtMoney(match.bank.creditAmount) }}</strong>
                  <span class="match-sub">{{ fmtDate(match.bank.txDate) }} · 流水号 <span :title="match.bank.bankSerialNo">{{ match.bank.bankSerialNo }}</span></span>
                  <el-tag v-if="detail.matches.length > 1" type="info" size="small">水单分片</el-tag>
                  <el-tag :type="match.settlementSynced ? 'success' : 'warning'" size="small">
                    {{ match.settlementSynced ? '结算单已同步' : '待回写结算单' }}
                  </el-tag>
                </div>
                <div class="match-numbers">
                  <span>本票核销 <b class="num">{{ fmtMoney(match.matchedAmount) }}</b></span>
                  <span>应退快照 <b class="num">{{ fmtMoney(match.invoiceTaxTotal) }}</b></span>
                  <span>差额 <b class="num" :class="{ warn: Math.abs(Number(match.diffAmount)) > 0.01 }">{{ fmtMoney(match.diffAmount) }}</b></span>
                </div>
                <div v-if="canWrite" class="match-ops">
                  <el-button v-if="!match.settlementSynced" size="small" type="warning" @click="emit('open-sync', detail, match.matchId)">补回写结算</el-button>
                  <el-button size="small" link type="danger" @click="revoke(match.matchId)">撤销</el-button>
                </div>
              </div>
              <div v-if="match.syncDetail.length" v-fit-table class="sync-table">
                <div class="sync-row sync-head"><span>结算单号</span><span>订单</span><span>回写金额</span><span>请求键</span></div>
                <div v-for="item in match.syncDetail" :key="item.settlementId + '-' + (item.requestKey || '')" class="sync-row">
                  <button type="button" class="settlement-link" @click="openSettlement(item.settlementId)">
                    {{ item.settlementNo || ('结算单 #' + item.settlementId) }}
                  </button>
                  <span>{{ item.orderId ? ('#' + item.orderId) : '—' }}</span>
                  <span class="num">{{ fmtMoney(item.amount) }}</span>
                  <span class="request-key" :title="item.requestKey || ''">{{ item.requestKey || '—' }}</span>
                </div>
              </div>
            </div>
          </template>
          <div v-else-if="detail.suggestion" class="suggest-card">
            <div class="suggest-title">系统推荐退库流水</div>
            <div class="suggest-body">
              <span>{{ fmtDate(detail.suggestion.txDate) }} · 流水号 <span :title="detail.suggestion.bankSerialNo">{{ detail.suggestion.bankSerialNo }}</span></span>
              <strong class="num">{{ fmtMoney(detail.suggestion.remainingAmount) }}</strong>
              <span class="suggest-type">{{ suggestionLabel }}</span>
            </div>
            <el-button v-if="canWrite" size="small" type="primary" @click="suggestionAction === 'MERGE' ? emit('open-merge', detail) : emit('open-match', detail)">
              {{ suggestionAction === 'MERGE' ? '合并核销' : '一键核销' }}
            </el-button>
          </div>
          <p v-else class="block-empty">尚未核销，也未找到匹配的银行电子退库流水。</p>
        </section>
      </template>
    </div>
  </el-drawer>
</template>

<script setup lang="ts">
import { vFitTable } from '@/utils/tableFit';
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import type { ReconcileDetailResponse, ReconcileInvoiceCheckStatus } from '@i9/types';
import { exportTaxApi } from '@/api/exportTax';
import { errToast } from '@/api';
import { fmtDate } from '@/utils/format';
import { fmtMoney, fmtNumber, fmtQty, fmtUsd, INVOICE_CHECK_STATUS, taxStatusTag } from '../display';

const props = defineProps<{ contractNo: string | null; refreshKey?: number; canWrite?: boolean }>();
const emit = defineEmits<{
  close: [];
  'open-match': [detail: ReconcileDetailResponse];
  'open-merge': [detail: ReconcileDetailResponse];
  'open-sync': [detail: ReconcileDetailResponse, matchId?: number];
  changed: [];
}>();
const router = useRouter();
const detail = ref<ReconcileDetailResponse | null>(null);
const loading = ref(false);
const error = ref('');
let active = true;
let requestSeq = 0;

const checkInfo = computed(() => {
  const status = detail.value?.invoiceCheckStatus;
  if (!status) return { label: '—', tag: 'info' as const };
  return INVOICE_CHECK_STATUS[status] ?? { label: status, tag: 'info' as const };
});
const diffClass = computed(() => Math.abs(Number(detail.value?.totals.diffAmount ?? 0)) > 0.01 ? 'warn' : 'ok');
const suggestionAction = computed<'EXACT_SINGLE' | 'MERGE' | null>(() => {
  const type = detail.value?.suggestion?.type;
  if (!type) return null;
  return type === 'EXACT_SINGLE' ? 'EXACT_SINGLE' : 'MERGE';
});
const suggestionLabel = computed(() => {
  const suggestion = detail.value?.suggestion;
  if (!suggestion) return '—';
  if (suggestion.type === 'EXACT_SINGLE') return '1 对 1 精确命中';
  if (suggestion.type === 'MERGE_SUBSET') return '合并核销（共 ' + suggestion.contracts.length + ' 票）';
  if (suggestion.type === 'AMBIGUOUS_SINGLE') return '多张同额合同待选';
  return '需手工配单';
});
const pendingSyncMatchId = computed(() => {
  const match = detail.value?.matches.find((item) => !item.settlementSynced);
  return match?.matchId ?? null;
});

async function load() {
  if (!props.contractNo) return;
  const seq = ++requestSeq;
  loading.value = true; error.value = '';
  try {
    const response = await exportTaxApi.reconcileDetail(props.contractNo);
    if (active && seq === requestSeq) detail.value = response.data;
  } catch (e: any) {
    if (active && seq === requestSeq) { detail.value = null; error.value = e?.response?.data?.msg || '读取三源明细失败'; }
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}
function onVisible(visible: boolean) { if (!visible) emit('close'); }
function openSettlement(settlementId: number) { void router.push('/settlements/' + settlementId + '/view'); }
async function revoke(matchId: number) {
  try {
    await ElMessageBox.confirm('撤销后仅该笔退库流水按分片金额原路恢复余额，已回写的结算单退税记录会一并回退。确认撤销？', '撤销核销',
      { type: 'warning', confirmButtonText: '撤销核销', cancelButtonText: '取消' });
  } catch { return; }
  try {
    await exportTaxApi.revokeMatch(matchId);
    ElMessage.success('已撤销核销');
    emit('changed');
    await load();
  } catch (e: any) {
    errToast(e?.response?.data?.msg || '撤销核销失败');
  }
}

watch(() => props.contractNo, (value) => {
  detail.value = null; error.value = '';
  if (value) void load();
});
watch(() => props.refreshKey, () => { if (props.contractNo) void load(); });
</script>

<style scoped>
.drawer-body { min-height: 240px; display: flex; flex-direction: column; gap: 14px; }
.drawer-error { margin: 0; padding: 10px 12px; border-radius: var(--r); background: #fbeaea; color: var(--vermilion); }
.summary-bar {
  display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px;
  padding: 12px 14px; border-radius: var(--r-lg); background: var(--canvas); border: 1px solid var(--gray-1);
}
.summary-main { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 18px; min-width: 0; }
.summary-contract, .summary-check, .summary-money { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.summary-label { color: var(--gray-5); font-size: 12px; }
.summary-contract strong { font-size: 15px; color: var(--indigo); }
.summary-money b { font-size: 14px; }
.summary-money .matched { color: var(--teal); }
.summary-suggest { color: var(--amber); font-size: 12px; }
.summary-actions { display: flex; gap: 6px; flex-wrap: wrap; }
.num { font-variant-numeric: tabular-nums; }
.warn { color: var(--vermilion); }
.ok { color: var(--teal); }
.block { display: flex; flex-direction: column; gap: 6px; }
.block-title { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 14px; color: var(--gray-9); }
.badge { display: grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; color: #fff; font-size: 12px; font-weight: 700; }
.badge.a { background: var(--indigo); }
.badge.b { background: var(--rust); }
.badge.c { background: var(--teal); }
.block-count { margin-left: auto; color: var(--gray-5); font-size: 12px; font-weight: 400; }
.block-empty { margin: 0; padding: 10px 12px; border-radius: var(--r); background: var(--gray-0); color: var(--gray-5); font-size: 13px; }
.match-card { border: 1px solid var(--gray-1); border-radius: var(--r); padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
.multi-bank-note { padding: 7px 10px; border-radius: var(--r); background: var(--el-color-primary-light-9); border: 1px solid var(--el-color-primary-light-8); color: var(--indigo); font-size: 12px; line-height: 1.5; }
.match-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; }
.match-bank { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.match-bank strong { color: var(--teal); font-size: 15px; }
.match-sub { color: var(--gray-5); font-size: 12px; }
.match-numbers { display: flex; gap: 14px; flex-wrap: wrap; margin-left: auto; color: var(--gray-5); font-size: 12px; }
.match-numbers b { color: var(--gray-9); font-size: 13px; }
.match-ops { display: flex; gap: 4px; }
.sync-table { border: 1px solid var(--gray-1); border-radius: var(--r); overflow: hidden; }
.sync-row { display: grid; grid-template-columns: 1.1fr 0.7fr 0.8fr 1.6fr; gap: 8px; padding: 5px 10px; font-size: 12px; border-top: 1px solid var(--el-border-color-lighter); }
.sync-table[data-screen-fit] .sync-row > * { min-width: 0; white-space: normal; overflow-wrap: anywhere; }
.sync-table:not([data-screen-fit]) { overflow-x: auto; }
.sync-table:not([data-screen-fit]) .sync-row { min-width: 590px; }
.sync-row:first-child { border-top: 0; }
.sync-head { background: var(--gray-0); color: var(--gray-5); }
.request-key { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--gray-5); }
.settlement-link { border: 0; background: none; padding: 0; cursor: pointer; color: var(--indigo); font: inherit; text-align: left; }
.settlement-link:hover { text-decoration: underline; }
.suggest-card { border: 1px dashed var(--el-color-primary-light-7); border-radius: var(--r); padding: 10px 12px; display: flex; align-items: center; flex-wrap: wrap; gap: 8px 16px; background: var(--el-color-primary-light-9); }
.suggest-title { color: var(--indigo); font-weight: 600; font-size: 13px; }
.suggest-body { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; color: var(--gray-7); font-size: 12px; }
.suggest-body strong { color: var(--ink, var(--indigo)); font-size: 14px; }
.suggest-type { color: var(--gray-5); }
@media (max-width: 1280px) {
  .match-numbers { margin-left: 0; }
}
</style>
