<template>
  <el-dialog v-model="visible" title="预付款合同分摊" width="min(600px, 96vw)" destroy-on-close :show-close="!saving" :close-on-press-escape="!saving" :close-on-click-modal="!saving">
    <template v-if="record">
      <p>预付款 #{{ record.id }}　登记金额 <strong>¥{{ contractMoney(record.amount) }}</strong></p>
      <el-table :data="rows" border size="small">
        <el-table-column label="合同号" prop="contract_no" min-width="140" />
        <el-table-column label="预付款分摊金额" min-width="155">
          <template #default="{ row }">
            <el-input-number v-if="canConfirm" v-model="row.amount" :min="0" :max="Number(record.amount)"
              :precision="4" :controls="false" :disabled="saving" :aria-label="row.contract_no + ' 分摊金额'" />
            <span v-else>{{ row.amount == null ? '待核实' : contractMoney(row.amount) }}</span>
          </template>
        </el-table-column>
      </el-table>
      <template v-if="canConfirm">
        <p>已填合计 <b>¥{{ contractMoney(allocatedUnits / 10000) }}</b>　与登记金额相差 ¥{{ contractMoney((moneyUnits(record.amount) - allocatedUnits) / 10000) }}</p>
        <label>核实依据
          <el-input v-model="note" type="textarea" :rows="2" maxlength="255" placeholder="填写银行回单号、合同结算单号等核实依据" />
        </label>
        <p>请按原付款凭据逐份填写金额，未分摊的合同填 0。确认后，系统将据此更新各合同的未付金额。</p>
      </template>
      <p v-else-if="record.needs_contract_allocation">等待财务核实原付款凭据。</p>
      <template v-else>
        <p v-if="record.allocated_by_name">登记人 {{ record.allocated_by_name }}　{{ fmtDateTime(record.allocated_at) }}</p>
        <p v-if="record.allocation_note">核实依据　{{ record.allocation_note }}</p>
      </template>
    </template>
    <template #footer>
      <el-button :disabled="saving" @click="visible = false">关闭</el-button>
      <el-button v-if="canConfirm" type="primary" :disabled="!valid" :loading="saving" @click="confirm">确认分摊</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { prepaymentApi, type PrepaymentWithAllocations } from '@/api/payment';
import { contractMoney, moneyUnits } from './contractMoney';
import { fmtDateTime } from '@/utils/format';

const props = defineProps<{ editable: boolean }>();
const emit = defineEmits<{ changed: [] }>();
const visible = ref(false);
const saving = ref(false);
const record = ref<PrepaymentWithAllocations>();
const rows = ref<{ contract_id: number; contract_no: string; amount?: number }[]>([]);
const note = ref('');
const canConfirm = computed(() => props.editable && record.value?.needs_contract_allocation);
const allocatedUnits = computed(() => rows.value.reduce((sum, row) => sum + moneyUnits(row.amount ?? 0), 0));
const valid = computed(() => canConfirm.value && record.value && rows.value.length > 0 && !!note.value.trim() &&
  rows.value.every(row => row.amount != null && Number.isFinite(row.amount) && row.amount >= 0) &&
  allocatedUnits.value === moneyUnits(record.value.amount));

function open(row: PrepaymentWithAllocations) {
  record.value = row;
  rows.value = row.contract_allocations.map(a => ({ ...a, amount: a.amount == null ? undefined : Number(a.amount) }));
  note.value = '';
  visible.value = true;
}
async function confirm() {
  if (!valid.value || saving.value || !record.value) return;
  saving.value = true;
  try {
    await prepaymentApi.confirmAllocations(record.value.id, rows.value.map(r => ({ contract_id: r.contract_id, amount: r.amount! })), note.value.trim());
    ElMessage.success('合同分摊已确认');
    visible.value = false;
    emit('changed');
  } catch { /* 请求拦截器显示服务端错误，保留录入内容 */ }
  finally { saving.value = false; }
}
defineExpose({ open });
</script>
