<template>
  <el-dialog :model-value="modelValue" title="退税申报表配水单" width="min(920px, 96vw)"
    :close-on-click-modal="false" @close="close">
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

      <div class="bank-box mt12">
        <div class="bank-head">
          <span class="section-label">匹配银行退库水单</span>
          <el-tag v-if="selectedBank?.exactMatch" type="success" size="small">金额精确匹配</el-tag>
          <el-tag v-else-if="selectedBank" type="warning" size="small">余额 ¥{{ fmt(selectedBank.remaining) }}（请核对）</el-tag>
          <el-tag v-else type="danger" size="small">暂无未核销退库水单</el-tag>
        </div>
        <el-select v-if="preview.bankCandidates.length" v-model="selectedBankId" placeholder="请选择要核销的银行退库水单" style="width: 100%">
          <el-option v-for="b in preview.bankCandidates" :key="b.id" :value="b.id"
            :label="`${b.txDate} · 流水 ${b.bankSerialNo} · 可核销 ¥${fmt(b.remaining)}（到账 ¥${fmt(b.creditAmount)}）${b.exactMatch ? ' ★ 精确匹配' : ''}`" />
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
        <el-table-column label="退税金额" width="130" align="right">
          <template #default="{ row }"><span class="money">¥{{ fmt(row.matchedAmount) }}</span></template>
        </el-table-column>
        <el-table-column label="结算单回写状态" min-width="170">
          <template #default="{ row }">
            <el-tag v-if="isRowMatchedOnSelectedBank(row)" type="info" size="small">该水单已核销</el-tag>
            <el-tag v-else-if="row.defaultAllocations.length" type="success" size="small">
              自动回写 {{ row.defaultAllocations.length }} 张结算单
            </el-tag>
            <el-tag v-else-if="row.hasSettlement" type="warning" size="small">结算已复核（核销后手工补回写）</el-tag>
            <span v-else class="muted">系统暂无结算单（核销后可补回写）</span>
          </template>
        </el-table-column>
      </el-table>
    </template>

    <template #footer>
      <el-button :disabled="submitting" @click="close">取消</el-button>
      <el-button type="primary" :loading="submitting" :disabled="!canConfirm" @click="confirm">
        确认一键核销{{ pendingContracts.length ? `（${pendingContracts.length} 票 · ¥${fmt(pendingTotal)}）` : '' }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { errToast } from '@/api';
import { exportTaxApi, type RefundFilingPreviewResponse } from '@/api/exportTax';

const props = defineProps<{ modelValue: boolean }>();
const emit = defineEmits<{ (e: 'update:modelValue', v: boolean): void; (e: 'matched'): void }>();

const fileInput = ref<HTMLInputElement>();
const selectedFiles = ref<File[]>([]);
const loading = ref(false);
const submitting = ref(false);
const errorMsg = ref('');
const preview = ref<RefundFilingPreviewResponse | null>(null);
const selectedBankId = ref<number | undefined>(undefined);

const fmt = (n: number) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const selectedBank = computed(() =>
  preview.value?.bankCandidates.find(b => b.id === selectedBankId.value) ?? null,
);
const isRowMatchedOnSelectedBank = (row: { alreadyMatched: boolean }) =>
  row.alreadyMatched && selectedBankId.value != null && selectedBankId.value === preview.value?.recommendedBank?.id;
const pendingContracts = computed(() =>
  (preview.value?.contracts ?? []).filter(c => !isRowMatchedOnSelectedBank(c)),
);
const pendingTotal = computed(() =>
  Math.round(pendingContracts.value.reduce((s, c) => s + Math.round(c.matchedAmount * 100), 0)) / 100,
);
const canConfirm = computed(() =>
  !!preview.value
  && !!selectedBank.value
  && pendingContracts.value.length > 0
  && pendingTotal.value <= selectedBank.value.remaining + 0.005,
);

function reset() {
  selectedFiles.value = [];
  errorMsg.value = '';
  preview.value = null;
  selectedBankId.value = undefined;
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
  selectedBankId.value = undefined;
  loading.value = true;
  try {
    const res = await exportTaxApi.previewRefundFiling(list);
    preview.value = res.data;
    selectedBankId.value = res.data.recommendedBank?.id ?? res.data.bankCandidates[0]?.id;
  } catch (err: any) {
    errorMsg.value = err?.response?.data?.msg ?? err?.message ?? '退税申报表解析失败';
  } finally {
    loading.value = false;
    if (fileInput.value) fileInput.value.value = '';
  }
}

async function confirm() {
  if (!canConfirm.value || !preview.value || !selectedBank.value) return;
  submitting.value = true;
  try {
    const periodTag = [preview.value.meta.period, preview.value.meta.batch ? `批次${preview.value.meta.batch}` : '']
      .filter(Boolean).join(' ');
    await exportTaxApi.confirmMatch({
      bankStatementId: selectedBank.value.id,
      items: pendingContracts.value.map(c => ({
        contractNo: c.contractNo,
        matchedAmount: c.matchedAmount,
        ...(c.defaultAllocations.length ? { settlementAllocations: c.defaultAllocations } : {}),
      })),
      remark: periodTag ? `退税申报表自动核销（${periodTag}）` : '退税申报表自动核销',
    });
    ElMessage.success(`核销成功：已按退税申报表拆分核销 ${pendingContracts.value.length} 票，合计 ¥${fmt(pendingTotal.value)}`);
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
.intro { margin: 0 0 12px; font-size: 13px; color: var(--el-text-color-regular); line-height: 1.6; }
.picker-bar { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.hidden-input { display: none; }
.picked-names { font-size: 12px; color: var(--el-text-color-secondary); }
.mt12 { margin-top: 12px; }
.meta-bar { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; padding: 10px 12px; background: var(--el-fill-color-light); border-radius: 6px; }
.meta-item { display: flex; flex-direction: column; gap: 2px; font-size: 12px; color: var(--el-text-color-secondary); }
.meta-item strong { font-size: 13px; color: var(--el-text-color-primary); }
.bank-box { padding: 10px 12px; border: 1px solid var(--el-border-color-lighter); border-radius: 6px; }
.bank-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.section-label { font-size: 13px; font-weight: 600; }
.empty-bank-tip { margin: 0; font-size: 12px; color: var(--el-color-danger); }
.money { font-variant-numeric: tabular-nums; font-weight: 600; }
.muted { color: var(--el-text-color-secondary); font-size: 12px; }
</style>
