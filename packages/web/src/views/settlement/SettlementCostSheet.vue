<template>
  <section class="sheet">
    <h4>结算成本明细（人民币）</h4>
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
      <el-table-column label="材料／费用" min-width="150" fixed
        ><template #default="{ row }"
          ><b>{{ row.name }}</b
          ><small>{{ [row.color, ...row.documents].filter(Boolean).join(' · ') }}</small></template
        ></el-table-column
      >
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
      <el-table-column v-if="editable" label="操作" width="74" fixed="right"
        ><template #default="{ row }">
          <el-button link type="primary" @click="openRow(row)">{{
            row.edited ? '已修订' : '修改'
          }}</el-button>
        </template></el-table-column
      >
    </el-table>
    <el-dialog
      v-model="visible"
      append-to-body
      :title="key ? '修改成本行 · ' + selected?.name : '成衣出货件数'"
      width="460px"
    >
      <el-form label-width="105px" v-if="key">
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
        <el-button :disabled="busy" @click="commit(true)">恢复来源数据</el-button>
        <el-button @click="visible = false">取消</el-button>
        <el-button type="primary" :loading="busy" @click="commit(false)">保存</el-button>
      </template>
    </el-dialog>
  </section>
</template>
<script setup lang="ts">
import { computed, ref } from 'vue';
import { ElMessage } from 'element-plus';
import {
  calculateCostSheet,
  type CostSheetEdits,
  type CostSheetRowEdit,
  type CostSheetSource,
} from '@i9/types';
import { settlementApi } from '@/api/settlement';
const props = defineProps<{
  data: { sources: CostSheetSource[]; order_qty: number | null; shipped: number; edits: CostSheetEdits };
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
</script>
<style scoped>
.sheet {
  margin: 10px 0 18px;
}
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
