<template>
  <el-dialog :model-value="modelValue" width="min(920px, 96vw)"
    :close-on-click-modal="false" @close="close">
    <template #header>
      <div class="dialog-head">
        <span class="dialog-title">退税申报表配水单</span>
        <el-tag v-if="bankState" :type="bankState.tag" size="small" :class="['state-tag', bankState.cls]" :data-state="bankState.key">
          {{ bankState.label }}
        </el-tag>
      </div>
    </template>
    <p class="intro">
      同时上传电子税务局导出的<strong>《外贸企业出口退税进货明细申报表》</strong>和<strong>《外贸企业出口退税出口明细申报表》</strong>（不限顺序），系统按「关联号」自动汇总各出口合同号退税额，并与已导入的银行退库水单自动匹配核销。
    </p>

    <div class="picker-bar">
      <input ref="fileInput" type="file" accept=".xls,.xlsx" multiple class="hidden-input" @change="onFilesPicked" />
      <el-button type="primary" plain :loading="loading" @click="fileInput?.click()">
        {{ selectedFiles.length ? '重新选择两张申报表' : '选择两张申报表（.xls / .xlsx）' }}
      </el-button>
      <span v-if="selectedFiles.length" class="picked-names">
        已选：{{ selectedFiles.map(f => f.name).join(' ＋ ') }}
      </span>
    </div>

    <el-alert v-if="errorMsg" type="error" :title="errorMsg" :closable="false" show-icon class="mt12" />

    <template v-if="preview">
      <div class="meta-bar mt12">
        <div class="meta-item"><span>纳税人</span><strong>{{ preview.meta.taxpayerName || '—' }}</strong></div>
        <div class="meta-item"><span>申报年月 / 批次</span><strong>{{ preview.meta.period || '—' }} · {{ preview.meta.batch || '—' }}</strong></div>
        <div class="meta-item"><span>明细 / 合同数</span><strong>{{ preview.lineCount }} 行 / {{ preview.contractCount }} 票</strong></div>
        <div class="meta-item"><span>申报退税总额</span><strong class="money">¥{{ fmt(preview.totalAmount) }}</strong></div>
      </div>

      <el-alert v-if="preview.pendingAmount != null && preview.pendingAmount < preview.totalAmount" class="mt8"
        :title="preview.pendingAmount ? '本批尚待核销 ¥' + fmt(preview.pendingAmount) + '，已核销金额已扣除。' : '本批申报已全部核销，无需再次办理。'"
        :closable="false" type="info" />
      <div v-if="preview.pendingAmount !== 0" class="bank-box mt12">
        <div class="bank-head">
          <span class="section-label">匹配银行退库水单（可多选合并核销，最多 10 笔）</span>
          <el-tag v-if="selectedBankIds.length" type="info" size="small">
            已选 {{ selectedBankIds.length }} 笔 · 可核销 ¥{{ fmt(selectedRemaining) }}
          </el-tag>
        </div>
        <div v-if="hasRecommendation" class="match-hint mt8" data-role="match-hint">
          <span class="hint-badge">推荐</span>
          <span>{{ preview.matchHint }}</span>
        </div>
        <el-select v-if="preview.bankCandidates.length" v-model="selectedBankIds" multiple filterable collapse-tags-tooltip
          :multiple-limit="10" placeholder="请选择要核销的银行退库水单（可多选）" style="width: 100%" class="mt8 bank-select">
          <el-option v-for="b in preview.bankCandidates" :key="b.id" :value="Number(b.id)" :label="optionLabel(b)" />
        </el-select>
        <p v-else class="empty-bank-tip">
          当前公司暂无未核销的银行电子退库流水，请先通过「一键导入原始文件」导入银行对账流水。
        </p>
      </div>

      <el-table :data="preview.contracts" size="small" border max-height="320" class="mt12">
        <el-table-column prop="contractNo" label="出口合同号" min-width="140" />
        <el-table-column label="关联明细" width="90" align="center">
          <template #default="{ row }">{{ row.lineCount }} 行</template>
        </el-table-column>
        <el-table-column label="报关单号" min-width="180" show-overflow-tooltip>
          <template #default="{ row }">{{ row.declarationNos.join('、') || '—' }}</template>
        </el-table-column>
        <el-table-column label="待核销金额" width="130" align="right">
          <template #default="{ row }"><span class="money">¥{{ fmt(row.matchedAmount) }}</span></template>
        </el-table-column>
        <el-table-column label="结算单回写状态" min-width="170">
          <template #default="{ row }">
            <el-tag v-if="isRowMatchedOnSelectedBanks(row)" type="info" size="small">本批已核销</el-tag>
            <el-tag v-else-if="row.defaultAllocations.length" type="success" size="small">
              自动回写 {{ row.defaultAllocations.length }} 张结算单
            </el-tag>
            <el-tag v-else-if="row.hasSettlement" type="warning" size="small">分摊或办结状态待核对，核销后补回写</el-tag>
            <span v-else class="muted">系统暂无结算单（核销后可补回写）</span>
          </template>
        </el-table-column>
      </el-table>
    </template>

    <template #footer>
      <el-button :disabled="submitting" @click="close">取消</el-button>
      <el-button type="primary" :loading="submitting" :disabled="!canConfirm" @click="confirm">
        {{ confirmLabel }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { errToast } from '@/api';
import { exportTaxApi, type RefundFilingBankCandidate, type RefundFilingPreviewResponse } from '@/api/exportTax';

const props = defineProps<{ modelValue: boolean }>();
const emit = defineEmits<{ (e: 'update:modelValue', v: boolean): void; (e: 'matched'): void }>();

const fileInput = ref<HTMLInputElement>();
const selectedFiles = ref<File[]>([]);
const loading = ref(false);
const submitting = ref(false);
const errorMsg = ref('');
const preview = ref<RefundFilingPreviewResponse | null>(null);
const selectedBankIds = ref<number[]>([]);

const fmt = (n: number) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const selectedBanks = computed<RefundFilingBankCandidate[]>(() => {
  const ids = new Set(selectedBankIds.value.map(Number));
  return (preview.value?.bankCandidates ?? []).filter(b => ids.has(Number(b.id)));
});
const selectedSet = computed(() => new Set(selectedBanks.value.map(b => Number(b.id))));
const selectedRemainingCents = computed(() =>
  selectedBanks.value.reduce((sum, bank) => sum + Math.round(Number(bank.remaining || 0) * 100), 0));
const selectedRemaining = computed(() => selectedRemainingCents.value / 100);
const hasRecommendation = computed(() =>
  !!preview.value
  && preview.value.matchMode !== 'NONE'
  && (preview.value.recommendedBankStatementIds?.length ?? 0) > 0);

function matchedBankIdsOf(row: { alreadyMatched: boolean; matchedBankIds?: number[] }): number[] {
  if (row.matchedBankIds?.length) return row.matchedBankIds.map(Number);
  if (!row.alreadyMatched) return [];
  return (preview.value?.recommendedBankStatementIds ?? []).map(Number);
}
const isRowMatchedOnSelectedBanks = (row: { declaredAmount?: number; alreadyMatched: boolean; matchedBankIds?: number[] }) =>
  row.declaredAmount != null ? row.alreadyMatched : matchedBankIdsOf(row).some(id => selectedSet.value.has(Number(id)));
const pendingContracts = computed(() =>
  (preview.value?.contracts ?? []).filter(c => !isRowMatchedOnSelectedBanks(c)),
);
const pendingTotalCents = computed(() =>
  pendingContracts.value.reduce((s, c) => s + Math.round(Number(c.matchedAmount || 0) * 100), 0));
const pendingTotal = computed(() => pendingTotalCents.value / 100);

type BankStateKey = 'UNSELECTED' | 'MATCHED' | 'SHORT' | 'EXACT' | 'EXTRA' | 'OVER';
interface BankState { key: BankStateKey; label: string; tag: 'info' | 'warning' | 'success' | 'primary'; cls: string }
const bankState = computed<BankState | null>(() => {
  if (!preview.value) return null;
  if (!selectedBankIds.value.length || !selectedBanks.value.length) {
    return { key: 'UNSELECTED', label: '未选水单', tag: 'info', cls: '' };
  }
  if (!pendingContracts.value.length) {
    return { key: 'MATCHED', label: '所选水单均已核销', tag: 'info', cls: '' };
  }
  const selectedCents = selectedRemainingCents.value;
  const targetCents = pendingTotalCents.value;
  if (selectedCents < targetCents) {
    return { key: 'SHORT', label: '余额不足', tag: 'warning', cls: 'state-yellow' };
  }
  if (selectedCents === targetCents) {
    return { key: 'EXACT', label: '精确一致', tag: 'success', cls: 'state-green' };
  }
  // 逐笔余额之和大于待核销总额：按瀑布流（交易日期升序、同日 id 升序）判断是否有水单实际消耗为 0
  let need = targetCents;
  let hasUnused = false;
  const waterfall = [...selectedBanks.value].sort((a, b) =>
    a.txDate === b.txDate ? Number(a.id) - Number(b.id) : String(a.txDate).localeCompare(String(b.txDate)));
  for (const bank of waterfall) {
    if (need <= 0) { hasUnused = true; break; }
    const available = Math.round(Number(bank.remaining || 0) * 100);
    const take = Math.min(need, available);
    if (take <= 0) hasUnused = true;
    need -= take;
  }
  if (hasUnused) {
    return { key: 'EXTRA', label: '含多余未消耗水单', tag: 'warning', cls: 'state-orange' };
  }
  return { key: 'OVER', label: '合理超额留余额', tag: 'primary', cls: 'state-blue' };
});
const canConfirm = computed(() =>
  !!preview.value
  && pendingContracts.value.length > 0
  && selectedBankIds.value.length > 0
  && (bankState.value?.key === 'EXACT' || bankState.value?.key === 'OVER'),
);
const confirmLabel = computed(() => {
  if (!preview.value) return '确认一键核销';
  return `确认一键核销（${pendingContracts.value.length} 票 · ${selectedBankIds.value.length} 笔水单 · ¥${fmt(pendingTotal.value)}）`;
});

function optionLabel(bank: RefundFilingBankCandidate): string {
  const recommended = preview.value?.recommendedBankStatementIds?.includes(Number(bank.id)) ? ' · ★ 推荐' : '';
  return `${bank.txDate} · 流水 ${bank.bankSerialNo} · 可核销 ¥${fmt(bank.remaining)}（到账 ¥${fmt(bank.creditAmount)}）${bank.exactMatch ? ' ★ 精确匹配' : ''}${recommended}`;
}

function reset() {
  selectedFiles.value = [];
  errorMsg.value = '';
  preview.value = null;
  selectedBankIds.value = [];
  if (fileInput.value) fileInput.value.value = '';
}

watch(() => props.modelValue, (open) => {
  if (!open) reset();
});

function close() {
  if (submitting.value) return;
  emit('update:modelValue', false);
}

async function onFilesPicked(e: Event) {
  const input = e.target as HTMLInputElement;
  const list = Array.from(input.files ?? []);
  if (!list.length) return;
  if (list.length !== 2) {
    errorMsg.value = '请一次同时选择两张申报表：《进货明细申报表》和《出口明细申报表》。';
    return;
  }
  selectedFiles.value = list;
  errorMsg.value = '';
  preview.value = null;
  selectedBankIds.value = [];
  loading.value = true;
  try {
    const res = await exportTaxApi.previewRefundFiling(list);
    const data = res.data;
    preview.value = data;
    const candidateIds = new Set((data.bankCandidates ?? []).map(b => Number(b.id)));
    const recommended = Array.isArray(data.recommendedBankStatementIds)
      ? data.recommendedBankStatementIds.map(Number).filter(id => candidateIds.has(id))
      : [];
    // 命中推荐时自动预选；未命中保持未选（灰态），由财务手工多选
    selectedBankIds.value = [...new Set(recommended)];
  } catch (err: any) {
    errorMsg.value = err?.response?.data?.msg ?? err?.message ?? '退税申报表解析失败';
  } finally {
    loading.value = false;
    if (fileInput.value) fileInput.value.value = '';
  }
}

async function confirm() {
  if (!canConfirm.value || !preview.value) return;
  if (!pendingContracts.value.length || !selectedBankIds.value.length) return;
  submitting.value = true;
  try {
    const periodTag = [preview.value.meta.period, preview.value.meta.batch ? `批次${preview.value.meta.batch}` : '']
      .filter(Boolean).join(' ');
    await exportTaxApi.confirmMatch({
      filingSignature: preview.value.filingSignature,
      bankStatementIds: selectedBankIds.value.map(Number),
      items: pendingContracts.value.map(c => ({
        contractNo: c.contractNo,
        matchedAmount: c.matchedAmount,
        declaredAmount: c.declaredAmount,
        ...(c.defaultAllocations.length ? { settlementAllocations: c.defaultAllocations } : {}),
      })),
      remark: periodTag ? `退税申报表自动核销（${periodTag}）` : '退税申报表自动核销',
    });
    ElMessage.success(
      `核销成功：已用 ${selectedBankIds.value.length} 笔水单拆分核销 ${pendingContracts.value.length} 票，合计 ¥${fmt(pendingTotal.value)}`,
    );
    emit('matched');
    emit('update:modelValue', false);
  } catch (err: any) {
    errToast(err?.response?.data?.msg ?? '核销失败');
  } finally {
    submitting.value = false;
  }
}
</script>

<style scoped>
.dialog-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding-right: 28px; }
.dialog-title { font-size: 16px; font-weight: 600; color: var(--el-text-color-primary); }
.state-tag { font-weight: 600; }
.state-orange { --el-tag-bg-color: #fff2e3; --el-tag-border-color: #f3c58f; --el-tag-text-color: #b65c14; }
.state-blue { --el-tag-bg-color: #eaf3ff; --el-tag-border-color: #a9c9f5; --el-tag-text-color: #1d5fbf; }
.intro { margin: 0 0 12px; font-size: 13px; color: var(--el-text-color-regular); line-height: 1.6; }
.picker-bar { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.hidden-input { display: none; }
.picked-names { font-size: 12px; color: var(--el-text-color-secondary); }
.mt8 { margin-top: 8px; }
.mt12 { margin-top: 12px; }
.meta-bar { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; padding: 10px 12px; background: var(--el-fill-color-light); border-radius: 6px; }
.meta-item { display: flex; flex-direction: column; gap: 2px; font-size: 12px; color: var(--el-text-color-secondary); }
.meta-item strong { font-size: 13px; color: var(--el-text-color-primary); }
.bank-box { padding: 10px 12px; border: 1px solid var(--el-border-color-lighter); border-radius: 6px; }
.bank-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; flex-wrap: wrap; }
.section-label { font-size: 13px; font-weight: 600; }
.match-hint { display: flex; align-items: center; gap: 8px; padding: 7px 10px; border-radius: 5px; background: #eef8f1; border: 1px solid #bfe5cb; color: #226748; font-size: 12px; line-height: 1.5; }
.hint-badge { flex: none; padding: 1px 6px; border-radius: 3px; background: #d5f0de; color: #1b5e3c; font-weight: 600; }
.empty-bank-tip { margin: 0; font-size: 12px; color: var(--el-color-danger); }
.money { font-variant-numeric: tabular-nums; font-weight: 600; }
.muted { color: var(--el-text-color-secondary); font-size: 12px; }
</style>