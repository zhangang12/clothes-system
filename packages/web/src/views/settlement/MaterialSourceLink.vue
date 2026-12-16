<template>
  <el-button v-if="allowed" link type="primary" :loading="loading" class="link-button" @click="open">
    核对用料来源
  </el-button>
  <el-dialog v-model="visible" append-to-body title="核对用料来源" width="min(760px, 94vw)"
    :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving">
    <section v-if="view" class="link-panel">
      <strong>{{ view.line.contract_no }} · {{ view.line.style_no }} · {{ view.line.item_name }}</strong>
      <div>合同数量 {{ num(view.line.qty) }} {{ view.line.unit }} × 单价 ¥{{ num(view.line.unit_price) }}
        ＝ ¥{{ num(view.line.amount) }} · {{ view.line.supplier || '供应商未填写' }} {{ view.line.color }}</div>
      <div v-if="!view.candidates.length" role="alert">
        本公司没有可关联的同客户、同款号、同品名用料。请核对订单用料及已有合同。
      </div>
      <template v-else>
        <div>请选择原订单用料。确认后立即关联，仅补充来源，合同和订单各自的数量、单价均保留。</div>
        <label v-for="row in view.candidates" :key="row.id" class="choice" :class="{ selected: chosen === row.id }">
          <input type="radio" v-model="chosen" :value="row.id" :disabled="saving" />
          <span>
            <b>{{ row.order_no }} · {{ row.item_name }} #{{ row.id }}</b>
            <el-tag v-if="view.suggestedId === row.id" size="small" type="success">建议核对</el-tag>
            <span v-if="row.part || row.color"> · {{ [row.part, row.color].filter(Boolean).join(' / ') }}</span>
            <span class="values">
              <span :class="{ diff: differs(row.ordered, view.line.qty) }">采购量 {{ num(row.ordered) }} {{ row.unit }}</span>
              <span :class="{ diff: differs(row.unit_price, view.line.unit_price) }">单价 {{ row.unit_price == null ? '—' : '¥' + num(row.unit_price) }}</span>
              <span>{{ row.supplier || '供应商未填写' }}</span>
            </span>
          </span>
        </label>
        <div v-if="conflict" role="alert" class="diff">该用料已有手填成本，请先核实并恢复来源或删除同名手填费用。</div>
        <el-input v-model="basis" placeholder="填写核对依据，例如原订单用料表及盖章合同第 3 行" :disabled="saving" maxlength="180" />
      </template>
    </section>
    <template #footer>
      <el-button :disabled="saving" @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="saving" :disabled="!canSave" @click="save">确认关联</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { UserRole, isManualCostKey, type CostSheetEdits } from '@i9/types';
import { http } from '@/api';
import { useAuthStore } from '@/stores/auth';

type Source = {
  id: number | string; order_no: string; item_name: string; unit_price: string | null;
  unit: string; supplier: string; part: string; ordered: string | null; color: string;
};
type Preview = {
  line: { contract_no: string; style_no: string; item_name: string; qty: string; unit: string;
    unit_price: string; amount: string; supplier: string; color: string };
  candidates: Source[]; suggestedId: Source['id'] | null; revision: string;
};
const props = defineProps<{ lineId: string; edits: CostSheetEdits }>();
const emit = defineEmits<{ (e: 'refresh'): void }>();
const auth = useAuthStore();
const allowed = computed(() => auth.hasRole(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE) && auth.canMenu('settlements'));
const visible = ref(false), loading = ref(false), saving = ref(false);
const view = ref<Preview>(), chosen = ref<Source['id']>(), basis = ref('');
const conflict = computed(() => props.edits.rows?.some(row => row.key === String(chosen.value) ||
  (isManualCostKey(row.key) && row.name?.trim() === view.value?.line.item_name)));
const canSave = computed(() => allowed.value && !!chosen.value && !conflict.value && !!basis.value.trim());
const url = () => '/settlements/material-link/' + props.lineId;
const num = (value: string | null) => value == null ? '—' : Number(value).toLocaleString('zh-CN', { maximumFractionDigits: 4 });
const differs = (a: string | null, b: string) => a == null || Number(a) !== Number(b);

async function open() {
  if (loading.value || !allowed.value) return;
  loading.value = true;
  try {
    const response = await http.get<unknown, { data: Preview }>(url());
    view.value = response.data;
    chosen.value = undefined;
    basis.value = '';
    visible.value = true;
  } catch { /* 接口统一显示原因 */ }
  finally { loading.value = false; }
}
async function save() {
  if (!view.value || !canSave.value || saving.value) return;
  saving.value = true;
  try {
    await http.patch(url(), { materialId: Number(chosen.value), revision: view.value.revision, basis: basis.value.trim() });
    visible.value = false;
    ElMessage.success('已补充用料来源，请核对刷新后的成本明细');
    emit('refresh');
  } catch { /* 保留待核对内容 */ }
  finally { saving.value = false; }
}
</script>

<style scoped>
.link-button { margin-left: 10px; }
.link-panel { display: grid; gap: 12px; line-height: 1.6; }
.choice { display: flex; align-items: center; gap: 12px; border: 1px solid var(--el-border-color); border-radius: 6px; padding: 12px; cursor: pointer; }
.choice:hover, .selected { border-color: var(--el-color-primary); background: var(--el-color-primary-light-9); }
.choice b { margin-right: 8px; }
.values { display: flex; flex-wrap: wrap; gap: 16px; }
.diff { color: #a14f08; font-weight: 600; }
</style>
