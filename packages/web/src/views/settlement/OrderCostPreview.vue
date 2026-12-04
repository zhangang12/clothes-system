<template>
  <section v-loading="loading" class="order-costs" aria-label="结算成本核对">
    <header>
      <div>
        <h3>{{ report?.worksheet ? '按款核对成本' : '按订单核对成本' }}</h3>
        <small v-if="report">{{ report.style_no }} · {{ report.snapshot }}</small>
      </div>
      <el-button size="small" @click="load">刷新来源</el-button>
    </header>
    <p v-if="error" role="alert">{{ error }}</p>
    <template v-if="report">
      <SettlementCostSheet v-if="report.worksheet" :data="report.worksheet" :editable="!!sheetEditable" :settlement="settlement" :model-value="sheetEdits" @update:model-value="emit('update:sheetEdits',$event)" @refresh="load" />
      <div v-if="finance" class="totals">
        <div>
          <small>已知含税成本</small><strong>{{ money(total('gross')) }}</strong>
        </div>
        <div>
          <small>已知不含税成本</small><strong>{{ money(total('net')) }}</strong>
        </div>
        <div>
          <small>试算毛利</small><strong>{{ money(profit) }}</strong>
        </div>
        <div>
          <small>试算净利（不含退税）</small><strong>{{ money(netProfit) }}</strong>
        </div>
      </div>
      <p v-if="finance" class="note">
        {{ waiting ? '仍有 ' + waiting + ' 项金额或归属待核。' : rows.length ? '已列项目的成本依据已齐。' : '尚无可归属的成本行。'
        }}{{
          split
            ? '当前按批次结算，整单利润需按整单收入核算。'
            : !revenue
              ? '填写实际收汇和汇率后显示试算利润。'
              : '试算按已知不含税成本计算。'
        }}
        正式利润按结算单入账金额计算。
      </p>
      <el-table v-if="finance || !report.worksheet" :data="rows" border stripe size="small" max-height="390" row-key="key">
        <el-table-column label="材料／加工／费用" min-width="175" fixed
          ><template #default="{ row }"
            ><b>{{ row.name }}</b
            ><small>{{ [row.category, row.color, row.supplier].filter(Boolean).join(' · ') }}</small></template
          ></el-table-column
        >
        <el-table-column label="定数 / 实发" width="108" align="right"
          ><template #default="{ row }"
            >{{ number(row.ordered) }} / {{ number(row.shipped) }}</template
          ></el-table-column
        >
        <el-table-column label="进度及来源" min-width="145"
          ><template #default="{ row }"
            >{{ row.status }}<small v-for="doc in [...row.contracts, ...row.statements]" :key="doc"><CostDocumentLink :number="doc" :link="report.worksheet?.documents?.[doc]" /></small></template
          ></el-table-column
        >
        <template v-if="finance">
          <el-table-column
            v-for="c in columns"
            :key="c[0]"
            :label="c[1]"
            :width="c[0] === 'price' ? 75 : 105"
            align="right"
            ><template #default="{ row }">{{
              c[0] === 'price' ? number(row[c[0]]) : row[c[0]] == null && c[0] === 'paid' ? '待核实' : money(row[c[0]])
            }}</template></el-table-column
          >
          <el-table-column v-if="editable" label="财务预计" width="110" fixed="right"
            ><template #default="{ row }">
              <el-button v-if="row.manual || row.superseded" size="small" link type="primary" @click="begin(row)">{{
                row.superseded ? '核对正式来源' : row.estimate ? '修改预计' : '填写预计'
              }}</el-button>
            </template></el-table-column
          >
        </template>
      </el-table>
      <p v-if="finance" class="note">
        已确认部分取对账金额，剩余数量取已签合同价。缺少票款或税率依据的项目标为待核。同一笔拖车港杂费只扣一次。
      </p>
      <p v-for="p in (report.worksheet ? [] : report.pending)" :key="p.doc + p.description" class="note">{{ p.doc }} · {{ p.description }}</p>
    </template>
    <el-dialog v-model="editing" title="财务预计金额" width="440px" append-to-body>
      <template v-if="current"
        ><b>{{ current.name }} · {{ current.color || current.category }}</b>
        <p v-if="current.superseded">
          已取得合同或对账依据，试算已采用正式金额。原手填依据为「{{ current.estimate?.basis }}」。
        </p>
        <el-form v-else label-position="top">
          <el-form-item label="预计含税金额（元）"
            ><el-input-number v-model="draft.amount" :precision="4" :min="0" :controls="false"
          /></el-form-item>
          <el-form-item label="预计税率（可留空）"
            ><el-input-number v-model="draft.tax_rate" :precision="2" :min="0" :max="100" :controls="false" />
            %</el-form-item
          >
          <el-form-item label="金额依据"
            ><el-input v-model="draft.basis" maxlength="200" placeholder="填写报价、凭证或核对记录"
          /></el-form-item> </el-form
      ></template>
      <template #footer
        ><el-button @click="editing = false">取消</el-button>
        <el-button v-if="current?.estimate" :loading="saving" @click="save(true)">{{
          current.superseded ? '确认采用正式来源' : '清除手填'
        }}</el-button>
        <el-button v-if="!current?.superseded" type="primary" :loading="saving" @click="save(false)"
          >保存预计</el-button
        >
      </template>
    </el-dialog>
  </section>
</template>
<script setup lang="ts">
import { ref, computed, reactive, watch } from 'vue';
import { ElMessage } from 'element-plus';
import CostDocumentLink from './CostDocumentLink.vue';
import SettlementCostSheet from './SettlementCostSheet.vue';
import type { CostSheetEdits } from '@i9/types';
import { settlementApi } from '@/api/settlement';
const props = defineProps<{
  orderId: number | string;
  settlement?: number | string;
  finance: boolean;
  editable: boolean;
  sheetEditable?: boolean;
  sheetEdits?: CostSheetEdits;
  form: any;
  modelValue?: any[];
  autoPeriod?: any;
}>();
const emit = defineEmits<{ (e: 'update:modelValue', value: any[]): void; (e:'update:sheetEdits', value:CostSheetEdits):void }>();
const report = ref<any>(),
  loading = ref(false),
  error = ref(''),
  editing = ref(false),
  saving = ref(false),
  current = ref<any>();
const draft = reactive<any>({ amount: undefined, tax_rate: undefined, basis: '' });
const columns = [
  ['price', '原单价'],
  ['contract', '已签合同额'],
  ['confirmed', '确认对账额'],
  ['paid', '可归属实付'],
  ['gross', '预计含税额'],
  ['net', '预计不含税'],
];
const number = (v: any) => (v == null ? '—' : Number(v).toLocaleString('zh-CN', { maximumFractionDigits: 4 }));
const money = (v: any) =>
  v == null ? '—' : Number(v).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
let serial = 0;
async function load() {
  const seq = ++serial;
  loading.value = true;
  error.value = '';
  try {
    const res = await settlementApi.orderCosts(
      Number(props.orderId),
      props.settlement ? Number(props.settlement) : undefined
    );
    if (seq === serial) report.value = res?.data ?? res;
  } catch {
    if (seq === serial) {
      report.value = null;
      error.value = '成本来源读取失败，请刷新重试。';
    }
  } finally {
    if (seq === serial) loading.value = false;
  }
}
watch(
  () => [props.orderId, props.settlement],
  () => {
    report.value = null;
    void load();
  },
  { immediate: true }
);
const rows = computed<any[]>(() =>
  (report.value?.rows || []).map((r: any) => {
    const x = props.modelValue?.find((v: any) => String(v.material_id) === r.key);
    if (!x) return r;
    if (!r.manual) return { ...r, estimate: x, superseded: true };
    return {
      ...r,
      status: '财务预计',
      estimate: x,
      gross: x.amount,
      net: x.tax_rate == null ? null : x.amount / (1 + x.tax_rate / 100),
    };
  })
);
const total = (key: string) => rows.value.reduce((s, r) => s + Number(r[key] || 0), 0);
const waiting = computed(
  () =>
    rows.value.filter((r) => r.gross == null || r.net == null).length +
    (report.value?.pending || []).filter((p: any) => p.kind === '待分配').length
);
const split = computed(() => !!props.form.shipment_ids?.length);
const revenue = computed(() =>
  Number(props.form.settle_amount || Number(props.form.receipt_usd || 0) * Number(props.form.exchange_rate || 0))
);
const profit = computed(() =>
  revenue.value && !split.value && rows.value.some((r) => r.net != null) ? revenue.value - total('net') : null
);
const netProfit = computed(() => {
  if (profit.value == null) return null;
  const f = props.form,
    auto = report.value?.auto_period || props.autoPeriod || {};
  const freight = Number(f.freight_fee ?? auto.freight ?? 0);
  const applied = Number(report.value?.period_freight || 0);
  // 明确手填的费用已由经办人分类；自动归集里的同一笔港杂费才要剔除。
  const duplicate =
    report.value?.manual_freight || (!props.settlement && f.freight_fee != null) ? 0 : Math.min(freight, applied);
  const period =
    freight -
    duplicate +
    Number(f.express_fee ?? auto.express ?? 0) +
    Number(f.sample_fee ?? auto.sample ?? 0) +
    Number(f.other_fee ?? auto.other ?? 0);
  return profit.value - period - (revenue.value * Number(report.value?.fee_rate ?? 0)) / 100;
});
function begin(r: any) {
  current.value = r;
  Object.assign(draft, {
    amount: r.estimate?.amount,
    tax_rate: r.estimate?.tax_rate ?? undefined,
    basis: r.estimate?.basis || '',
  });
  editing.value = true;
}
async function save(clear: boolean) {
  if (!clear && (draft.amount == null || !draft.basis.trim())) {
    ElMessage.warning('请填写预计金额及依据');
    return;
  }
  const key = current.value.key,
    item = {
      material_id: Number(key),
      amount: clear ? null : draft.amount,
      tax_rate: draft.tax_rate ?? null,
      basis: draft.basis.trim(),
    };
  saving.value = true;
  try {
    if (props.settlement) {
      const res = await settlementApi.saveEstimate(Number(props.settlement), item);
      report.value = res?.data ?? res;
    } else {
      const saved = (props.modelValue || []).filter((x) => String(x.material_id) !== key);
      if (!clear) saved.push(item);
      emit('update:modelValue', saved);
    }
    editing.value = false;
    ElMessage.success(props.settlement ? '已保存' : '已暂存，随结算单保存');
  } finally {
    saving.value = false;
  }
}
</script>
<style scoped>
.order-costs {
  border: 1px solid #d7e1e6;
  border-radius: 7px;
  padding: 16px;
  margin: 12px 0 20px;
  color: #213447;
  background: #fff;
}
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
h3 {
  font-size: 16px;
  margin: 0 0 4px;
}
small {
  display: block;
  color: #607384;
  font-size: 12px;
  line-height: 1.55;
  font-weight: 400;
}
.totals {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  background: #f0f6f5;
  padding: 12px;
  gap: 10px;
}
.totals strong {
  font-size: 19px;
  color: #14595b;
  font-variant-numeric: tabular-nums;
}
.note {
  font-size: 12px;
  color: #576674;
  line-height: 1.6;
  margin: 8px 0;
}
</style>
