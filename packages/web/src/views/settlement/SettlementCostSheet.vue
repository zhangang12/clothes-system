<template>
  <section class="sheet">
    <div class="sheet-head">
      <div><h4>结算成本明细（人民币）</h4><small>本公司同一客户、同一款号{{ data.order_count ? ' · ' + data.order_count + ' 张订单' : '' }}</small></div>
      <el-button v-if="editable" type="primary" plain size="small" @click="addExpense">＋ 添加其他费用</el-button>
    </div>
    <div class="metrics">
      <div>
        成衣出货件数 <strong>{{ format(sheet.shipped) }}</strong>
        <el-button v-if="editable" link type="primary" @click="editQty">修改</el-button>
      </div>
      <div>
        本款成本合计 <strong>{{ format(sheet.total, 2) }}</strong>
      </div>
      <div>
        单件成本 <strong>{{ format(sheet.unit) }}</strong>
      </div>
    </div>
    <p>订单用量按单耗 × 订单件数计算。对账金额优先取已确认对账单，缺少对账金额时按实发数 × 合同单价计算。</p>
    <p v-if="sheet.missing">有 {{ sheet.missing }} 行金额待补，合计与单件成本仅含已填金额。</p>
    <el-table :data="sheet.rows" row-key="key" border stripe size="small" max-height="410">
      <el-table-column label="材料／费用" min-width="170" fixed>
        <template #default="{ row }">
          <b>{{ row.name }}</b>
          <small v-if="row.category === '手填费用'">手填费用</small>
          <small v-if="row.color || (data.order_count || 0) > 1">{{ [row.color, row.order_no].filter(Boolean).join(' · ') }}</small>
          <small v-for="doc in row.documents" :key="doc"><CostDocumentLink :number="doc" :link="data.documents?.[doc]" /></small>
          <small v-if="row.category === '加工' && row.contract_amount != null">合同参考额 {{ format(row.contract_amount, 2) }}</small>
        </template>
      </el-table-column>
      <el-table-column
        v-for="f in fields"
        :key="f.key"
        :label="f.label"
        :min-width="f.key === 'supplier' ? 126 : 91"
        :align="f.key === 'supplier' ? 'left' : 'right'"
      >
        <template #default="{ row }">{{
          f.key === 'supplier' ? row.supplier || '—' : format(row[f.key])
        }}</template>
      </el-table-column>
      <el-table-column v-if="editable" label="操作" fixed="right" class-name="doc-action-cell" width="135">
        <template #default="{ row }">
          <RowActions :items="costActions(row)" :context="row.name" :record-id="row.key" />
        </template>
      </el-table-column>
    </el-table>
    <template v-if="data.pending?.length">
      <h4>待核对凭证</h4>
      <p v-for="(item, index) in data.pending" :key="index">
        <b>{{ item.kind === '待分配' ? '待分摊' : item.kind }}</b> ·
        <CostDocumentLink :number="item.doc" :link="data.documents?.[item.doc]" /> · {{ item.description }}
        <span v-if="item.amount != null"> · {{ format(item.amount, 2) }} {{ item.currency }}</span>
        <MaterialSourceLink v-if="editable && item.missing_material_line_id"
          :key="item.missing_material_line_id" :line-id="item.missing_material_line_id" :edits="edits"
          @refresh="emit('refresh')" />
      </p>
    </template>
    <el-dialog
      v-model="visible"
      append-to-body
      :title="!key ? '成衣出货件数' : manual ? (selected ? '修改其他费用' : '添加其他费用') : '修改成本行 · ' + selected?.name"
      width="460px"
    >
      <el-form label-width="105px" v-if="key" @submit.prevent>
        <el-form-item v-if="manual" label="费用名称" required>
          <el-input v-model="draft.name" maxlength="100" placeholder="例如：验货费" />
        </el-form-item>
        <el-form-item v-for="f in fields" :key="f.key" :label="f.label">
          <el-input
            v-if="f.key === 'supplier'"
            :model-value="line?.supplier || ''"
            maxlength="150"
            @update:model-value="(v: string) => setField('supplier', v)"
          />
          <el-input-number
            v-else
            :model-value="line?.[f.key] ?? undefined"
            :controls="false"
            :precision="4"
            :min="f.key === 'amount' ? -99999999999 : 0"
            @update:model-value="(v: number | undefined) => setField(f.key, v ?? null)"
          />
        </el-form-item>
      </el-form>
      <el-input-number
        v-else
        v-model="quantity"
        :precision="0"
        :min="0"
        :max="999999999"
        :controls="false"
        placeholder="成衣实发件数"
      />
      <template #footer>
        <el-button v-if="!manual" :disabled="busy" @click="commit(true)">恢复来源数据</el-button>
        <el-button @click="visible = false">取消</el-button>
        <el-button type="primary" :loading="busy" @click="commit(false)">保存</el-button>
      </template>
    </el-dialog>
  </section>
</template>
<script setup lang="ts">
import RowActions, { type RowAction } from '@/components/RowActions.vue';
import { computed, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import CostDocumentLink from './CostDocumentLink.vue';
import MaterialSourceLink from './MaterialSourceLink.vue';
import {
  calculateCostSheet, isManualCostKey, type CostSheetDocument,
  type CostSheetEdits,
  type CostSheetRowEdit,
  type CostSheetSource,
} from '@i9/types';
import { settlementApi } from '@/api/settlement';
const props = defineProps<{
  data: { sources: CostSheetSource[]; order_qty: number | null; shipped: number; edits: CostSheetEdits;
    order_count?: number; documents?: Record<string, CostSheetDocument>;
    pending?: {kind: string; doc: string; description: string; amount?: number | null; currency?: string; missing_material_line_id?: string}[] };
  editable: boolean;
  settlement?: number | string;
  modelValue?: CostSheetEdits;
}>();
const emit = defineEmits<{ (e: 'update:modelValue', v: CostSheetEdits): void; (e: 'refresh'): void }>();
const fields = [
  { key: 'usage', label: '单耗' },
  { key: 'ordered', label: '订单用量' },
  { key: 'shipped', label: '实发数' },
  { key: 'price', label: '商品单价' },
  { key: 'amount', label: '对账金额' },
  { key: 'supplier', label: '供应商' },
] as const;
const edits = computed(() => props.modelValue || props.data.edits || {});
const calc = (v: CostSheetEdits) =>
  calculateCostSheet(props.data.sources, props.data.order_qty, props.data.shipped, v);
const sheet = computed(() => calc(edits.value));
const key = ref(''),
  visible = ref(false),
  busy = ref(false),
  quantity = ref<number>();
const draft = ref<CostSheetRowEdit>({ key: '' });
const manual = computed(() => isManualCostKey(key.value));
const selected = computed(() => sheet.value.rows.find((r) => r.key === key.value));
const line = computed(() => calc({ rows: [draft.value] }).rows.find((r) => r.key === key.value));
const version = ref(0);
const format = (n: number | null, digits = 0) =>
  n == null
    ? '—'
    : Number(n).toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: 4 });
function openRow(row: { key: string }) {
  key.value = row.key;
  draft.value = { ...(edits.value.rows?.find((r) => r.key === row.key) || { key: row.key }) };
  version.value = edits.value.revision || 0;
  visible.value = true;
}
function addExpense() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  openRow({ key: 'manual-' + Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('') });
}
async function removeExpense(row: { key: string; name: string }) {
  if (busy.value || !isManualCostKey(row.key)) return;
  const current = edits.value.revision || 0;
  try { await ElMessageBox.confirm('删除手填费用「' + row.name + '」？', '删除其他费用', { type: 'warning' }); }
  catch { return; }
  if ((edits.value.revision || 0) !== current) { ElMessage.warning('成本表已更新，请重新选择费用'); return; }
  await persist({ ...edits.value, revision: current, rows: edits.value.rows?.filter(r => r.key !== row.key) || [] });
}
function editQty() {
  key.value = '';
  quantity.value = sheet.value.shipped ?? undefined;
  version.value = edits.value.revision || 0;
  visible.value = true;
}
function setField(field: string, v: unknown) {
  draft.value = { ...draft.value, [field]: v };
}
async function commit(reset: boolean) {
  if (busy.value) return;
  if (manual.value && !reset && (!draft.value.name?.trim() || line.value?.amount == null)) {
    ElMessage.warning('请填写费用名称及金额，或填写实发数和单价');
    return;
  }
  const next: CostSheetEdits = {
    revision: version.value,
    rows: (edits.value.rows || []).filter((r) => r.key !== key.value),
  };
  if (edits.value.shipped_qty !== undefined) next.shipped_qty = edits.value.shipped_qty;
  if (key.value && !reset && Object.keys(draft.value).length > 1) next.rows!.push(draft.value);
  if (!key.value) {
    if (reset) delete next.shipped_qty;
    else next.shipped_qty = quantity.value ?? null;
  }
  await persist(next);
}
async function persist(next: CostSheetEdits) {
  busy.value = true;
  try {
    if (props.settlement) {
      await settlementApi.saveSheet(Number(props.settlement), next);
      emit('refresh');
    } else emit('update:modelValue', next);
    visible.value = false;
    ElMessage.success(props.settlement ? '成本表已保存' : '成本表将随结算单保存');
  } catch {
    /* API displays the cause and keeps the edit available. */
  } finally {
    busy.value = false;
  }
}

function costActions(row: any): RowAction[] {
  return [
    { label: row.edited && row.category !== '手填费用' ? '已修订' : '修改', run: () => openRow(row) },
    { label: '删除', danger: true, hidden: row.category !== '手填费用', run: () => removeExpense(row) },
  ];
}
</script>
<style scoped>
.sheet {
  margin: 10px 0 18px;
}
.sheet-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; gap: 12px; }
.metrics {
  display: flex;
  gap: 26px;
  flex-wrap: wrap;
  padding: 12px;
  background: #edf5f4;
}
.metrics strong {
  margin-left: 6px;
  color: #14595b;
}
h4 {
  margin: 8px 0;
}
p,
small {
  display: block;
  color: #526674;
  font-size: 12px;
}
p {
  margin: 8px 0;
}
:deep(.el-input-number) {
  width: 100%;
}
</style>
