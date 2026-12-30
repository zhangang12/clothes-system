<template>
  <el-dialog
    :model-value="modelValue"
    width="860px"
    top="5vh"
    :title="dialogTitle"
    destroy-on-close
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <div v-loading="loading" class="fin-paper-print-area">
      <div v-if="voucher" class="fin-paper-vch">
        <div
          class="fin-paper-stamp"
          :class="{
            'is-draft': voucher.status === 'DRAFT',
            'is-reversed': voucher.status === 'REVERSED',
          }"
        >
          {{ statusLabel }}
        </div>

        <div class="fin-paper-head">
          <div class="fin-paper-meta-l">
            <div>核算单位：<b>{{ voucher.company_name }}</b></div>
            <div>凭证来源：{{ sourceLabel }}</div>
          </div>
          <div class="fin-paper-title-wrap">
            <div class="fin-paper-title">记账凭证</div>
            <div class="fin-paper-date">{{ voucher.voucher_date }}</div>
          </div>
          <div class="fin-paper-meta-r">
            <div>{{ voucher.voucher_word }}字第 <b>{{ padNo(voucher.voucher_no) }}</b> 号</div>
            <div>附单据 <b>{{ voucher.attachment_count }}</b> 张</div>
          </div>
        </div>

        <table class="fin-paper-table">
          <thead>
            <tr>
              <th style="width: 30%;">摘　要</th>
              <th style="width: 38%;">会计科目 / 往来单位</th>
              <th style="width: 16%;">借方金额</th>
              <th style="width: 16%;">贷方金额</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="ln in voucher.lines" :key="ln.id">
              <td>{{ ln.summary }}</td>
              <td>
                <div>
                  <span class="fin-mono">{{ ln.account_code }}</span>
                  {{ ln.account_name }}
                  <span
                    v-if="ln.counterparty_name"
                    class="fin-cp-badge"
                    :class="{
                      'is-supplier': ln.counterparty_type === 'SUPPLIER',
                      'is-employee': ln.counterparty_type === 'EMPLOYEE',
                    }"
                  >
                    {{ cpPrefix(ln.counterparty_type) }}：{{ ln.counterparty_name }}
                  </span>
                </div>
                <div v-if="ln.currency !== 'CNY'" class="fin-paper-fx">
                  {{ ln.currency }} {{ fmtNum(ln.orig_amount) }} × 汇率 {{ fmtRate(ln.exchange_rate) }}
                </div>
              </td>
              <td class="n" :class="{ 'fin-amt-neg': ln.debit < 0 }">
                {{ ln.debit !== 0 ? fmtNum(ln.debit) : '' }}
              </td>
              <td class="n" :class="{ 'fin-amt-neg': ln.credit < 0 }">
                {{ ln.credit !== 0 ? fmtNum(ln.credit) : '' }}
              </td>
            </tr>
            <tr class="is-total">
              <td colspan="2">
                合计（大写）：<b>{{ rmbUpper }}</b>
              </td>
              <td class="n" :class="{ 'fin-amt-neg': voucher.debit_total < 0 }">
                {{ fmtNum(voucher.debit_total) }}
              </td>
              <td class="n" :class="{ 'fin-amt-neg': voucher.credit_total < 0 }">
                {{ fmtNum(voucher.credit_total) }}
              </td>
            </tr>
          </tbody>
        </table>

        <div class="fin-paper-foot">
          <span>会计主管：—</span>
          <span>审核/记账：{{ voucher.posted_by_name || '待审核' }}</span>
          <span>制单：{{ voucher.created_by_name || '系统' }}</span>
          <span v-if="voucher.reverse_reason" style="color: #B84232;">
            冲销原因：{{ voucher.reverse_reason }}
          </span>
        </div>
      </div>
    </div>

    <template #footer>
      <div style="display: flex; justify-content: space-between; width: 100%;">
        <div>
          <el-button @click="handlePrint">打印凭证</el-button>
        </div>
        <div style="display: flex; gap: 8px;">
          <el-button
            v-if="canEdit && voucher?.status === 'DRAFT'"
            type="success"
            :loading="acting"
            @click="handlePost"
          >
            审核记账
          </el-button>
          <el-button
            v-if="canEdit && voucher?.status === 'POSTED'"
            type="danger"
            plain
            :loading="acting"
            @click="openReversePrompt"
          >
            红字冲销
          </el-button>
          <el-button @click="$emit('update:modelValue', false)">关闭</el-button>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  FIN_VOUCHER_SOURCE_LABEL,
  FIN_VOUCHER_STATUS_LABEL,
  UserRole,
  type FinCounterpartyType,
  type FinVoucherItem,
} from '@i9/types';
import { financeVoucherApi } from '@/api/finance';
import { useAuthStore } from '@/stores/auth';
import { toRmbUpper } from '@/utils/rmbUpper';

const props = defineProps<{
  modelValue: boolean;
  voucherId: number | null;
}>();
const emit = defineEmits<{
  'update:modelValue': [val: boolean];
  changed: [];
}>();

const auth = useAuthStore();
const loading = ref(false);
const acting = ref(false);
const voucher = ref<FinVoucherItem | null>(null);

const canEdit = computed(() => auth.hasRole(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE));
const dialogTitle = computed(() =>
  voucher.value
    ? `记账凭证 · ${voucher.value.voucher_word}-${padNo(voucher.value.voucher_no)}`
    : '记账凭证',
);
const statusLabel = computed(() =>
  voucher.value ? FIN_VOUCHER_STATUS_LABEL[voucher.value.status] : '',
);
const sourceLabel = computed(() =>
  voucher.value ? (FIN_VOUCHER_SOURCE_LABEL[voucher.value.source_type] ?? voucher.value.source_type) : '',
);
const rmbUpper = computed(() => toRmbUpper(voucher.value?.debit_total ?? 0));

function padNo(n: number): string {
  return String(n).padStart(3, '0');
}
function fmtNum(v: number): string {
  return Number(v ?? 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtRate(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return Number(v).toFixed(4);
}
function cpPrefix(t: FinCounterpartyType): string {
  if (t === 'SUPPLIER') return '供应商';
  if (t === 'EMPLOYEE') return '员工';
  return '客户';
}

async function load() {
  if (!props.modelValue || !props.voucherId) {
    voucher.value = null;
    return;
  }
  loading.value = true;
  try {
    voucher.value = await financeVoucherApi.get(props.voucherId);
  } catch (e: any) {
    ElMessage.error(e?.message || '读取记账凭证失败');
  } finally {
    loading.value = false;
  }
}

watch(() => [props.modelValue, props.voucherId], load, { immediate: true });

function handlePrint() {
  window.print();
}

async function handlePost() {
  if (!voucher.value) return;
  acting.value = true;
  try {
    voucher.value = await financeVoucherApi.post(voucher.value.id);
    ElMessage.success('凭证已审核记账，当期期初余额已锁定');
    emit('changed');
  } finally {
    acting.value = false;
  }
}

async function openReversePrompt() {
  if (!voucher.value) return;
  try {
    const { value } = await ElMessageBox.prompt(
      '红字冲销将自动生成一张红字冲销凭证与一张可编辑更正草稿，请填写冲销原因。',
      '红字冲销确认',
      {
        inputPlaceholder: '例如：往来单位选择有误或金额需更正',
        confirmButtonText: '确认冲销',
        cancelButtonText: '取消',
        inputValidator: (v) => (v && v.trim().length > 0 ? true : '请填写冲销原因'),
      },
    );
    acting.value = true;
    const res = await financeVoucherApi.reverse(voucher.value.id, value.trim());
    voucher.value = res.original;
    ElMessage.success(
      `已完成红字冲销，生成红字凭证 ${res.reversal.voucher_word}-${padNo(res.reversal.voucher_no)} 与更正草稿 ${res.correction.voucher_word}-${padNo(res.correction.voucher_no)}`,
    );
    emit('changed');
  } catch {
    // 用户取消
  } finally {
    acting.value = false;
  }
}
</script>
