<template>
  <el-dialog :model-value="true" :title="canReview ? '核实扣费' : '登记扣费'" width="min(540px, 96vw)"
    append-to-body :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving" @close="emit('close')">
    <p class="source">出口合同号 {{ invoice.invoice_no }} · {{ receipt.receipt_date }} · 银行实收 {{ currency }} {{ money(receipt.amount) }}</p>
    <p v-if="receipt.remark" class="source">收汇备注　{{ receipt.remark }}</p>
    <p v-if="receipt.slip_url" class="source">扣费凭证　<el-link type="primary" @click="emit('proof', receipt.slip_url)">查看本笔收汇水单</el-link></p>
    <el-form label-width="100px" :disabled="saving">
      <el-form-item label="扣费类别">
        <el-radio-group v-model="kind" @change="fill">
          <el-radio-button v-for="k in INVOICE_FEE_KINDS" :key="k" :value="k">{{ INVOICE_FEE_LABEL[k] }}</el-radio-button>
        </el-radio-group>
      </el-form-item>
      <el-form-item label="扣费金额" required>
        <el-input-number v-model="amount" :min="0.0001" :precision="4" :controls="false" :disabled="locked" aria-label="扣费金额" />
        <span class="currency">{{ currency }}</span>
      </el-form-item>
      <el-form-item label="承担方" required>
        <el-radio-group v-model="payer" :disabled="locked">
          <el-radio value="UNKNOWN">待核实</el-radio><el-radio value="COMPANY">本公司</el-radio><el-radio value="CUSTOMER">客户</el-radio>
        </el-radio-group>
      </el-form-item>
      <el-form-item label="凭证编号" :required="!receipt.slip_url">
        <el-input v-model="proofRef" maxlength="100" :disabled="locked" :placeholder="receipt.slip_url ? '已引用本笔水单，可补充编号' : '填写已核对的银行回单或扣费凭证编号'" />
      </el-form-item>
    </el-form>
    <p class="balance">当前待收 {{ currency }} {{ money(invoice.receipt_balance) }}<template v-if="amount && payer !== 'UNKNOWN'"> · 核实后待收 <strong>{{ currency }} {{ money(projected) }}</strong></template></p>
    <p v-if="locked" class="source">这笔扣费已核实，如需更正请联系财务或管理员。</p>
    <el-alert v-if="error" :title="error" type="error" :closable="false" />
    <template #footer>
      <el-button v-if="active && !locked" class="dialog-footer-aside" type="danger" link :disabled="saving" @click="revoke">撤销扣费</el-button>
      <el-button :disabled="saving" @click="emit('close')">关闭</el-button>
      <el-button v-if="!locked && current?.status !== 'CONFIRMED'" :loading="saving" @click="submit('PENDING')">保存待核</el-button>
      <el-button v-if="canReview" type="primary" :loading="saving" @click="submit('CONFIRMED')">确认核实</el-button>
    </template>
  </el-dialog>
</template>
<script setup lang="ts">
import { computed, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { confirmedCompanyFee, INVOICE_FEE_KINDS, INVOICE_FEE_LABEL, UserRole, type InvoiceFeeKind, type InvoiceFeePayer, type InvoiceFeeStatus, type ReceiptFeeRecord } from '@i9/types';
import { exportInvoiceApi } from '@/api/exportInvoice';
import { useAuthStore } from '@/stores/auth';

const props = defineProps<{
  initialKind?: InvoiceFeeKind;
  invoice: { id: number | string; invoice_no: string; currency: string; receipt_balance: number | string };
  receipt: { id: number | string; amount: number | string; receipt_date: string; remark?: string; slip_url?: string; fees?: ReceiptFeeRecord[] };
}>();
const emit = defineEmits<{ close: []; saved: [id: number]; proof: [url: string] }>();
const auth = useAuthStore();
// 财务与管理员（ADMIN；SUPERVISOR 由 hasRole(ADMIN) 覆盖）同权确认/更正扣费，与后端 receipt-fees.ts 同口径
const canReview = computed(() => auth.hasRole(UserRole.ADMIN) || auth.role === UserRole.FINANCE);
const currency = computed(() => props.invoice.currency || 'USD');
const kind = ref<InvoiceFeeKind>(props.initialKind ?? props.receipt.fees?.find(f => f.status !== 'VOID')?.fee_type ?? 'BANK_FEE');
const current = computed(() => props.receipt.fees?.find(f => f.fee_type === kind.value));
const active = computed(() => !!current.value && current.value.status !== 'VOID');
const locked = computed(() => current.value?.status === 'CONFIRMED' && !canReview.value);
const payer = ref<InvoiceFeePayer>('UNKNOWN'), amount = ref<number>(), proofRef = ref('');
const error = ref(''), saving = ref(false);
const projected = computed(() => Number((Number(props.invoice.receipt_balance) + (current.value ? confirmedCompanyFee(current.value) : 0)
  - (payer.value === 'COMPANY' ? Number(amount.value || 0) : 0)).toFixed(4)));
const money = (n: number | string) => Number(n).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:4});
function fill() {
  const old = active.value ? current.value : undefined;
  amount.value = old ? Number(old.amount) : undefined;
  payer.value = old?.payer ?? 'UNKNOWN';
  proofRef.value = old?.proof_ref ?? '';
  error.value = '';
}
fill();
async function submit(status: InvoiceFeeStatus) {
  if (saving.value || locked.value) return;
  error.value = '';
  if (status !== 'VOID' && !(Number(amount.value) > 0)) { error.value = '请填写扣费金额'; return; }
  if (status === 'CONFIRMED') {
    if (payer.value === 'UNKNOWN') { error.value = '请选择本公司或客户承担'; return; }
    if (!props.receipt.slip_url && !proofRef.value.trim()) { error.value = '请填写扣费凭证编号'; return; }
    if (payer.value === 'COMPANY' && projected.value < 0) { error.value = '扣费金额超过本张发票待收余额'; return; }
  }
  saving.value = true;
  try {
    const old = current.value;
    await exportInvoiceApi.saveFee(Number(props.invoice.id), Number(props.receipt.id), kind.value, {
      revision: old?.revision ?? 0, status, amount: status === 'VOID' ? Number(old!.amount) : Number(amount.value),
      payer: payer.value, proof_ref: proofRef.value.trim(),
    });
    ElMessage.success(status === 'VOID' ? '扣费已撤销' : status === 'CONFIRMED' ? '扣费已核实' : '已保存，待财务核实');
    emit('saved', Number(props.invoice.id));
  } catch (e: any) {
    error.value = e?.response?.data?.msg || '保存失败，请重试';
    if (e?.response?.status === 409) { ElMessage.warning(error.value); emit('saved', Number(props.invoice.id)); }
  } finally { saving.value = false; }
}
async function revoke() {
  try { await ElMessageBox.confirm('撤销这笔扣费后，系统将按原收汇记录重新计算客户待收余额。', '撤销扣费', { confirmButtonText:'确认撤销', cancelButtonText:'取消' }); }
  catch { return; }
  await submit('VOID');
}
</script>
<style scoped>
.source { overflow-wrap:anywhere; margin:0 0 12px; color:var(--el-text-color-regular); }
.currency { margin-left:8px; }
.balance { background:var(--el-fill-color-light); padding:10px 12px; font-variant-numeric:tabular-nums; }
</style>
