<template>
  <!-- 一次搜多个号、勾多张合同（2026-10 #135 daisy「申请预付款需要同时能搜不同订单号」）。
       订单号 / 客户 PO 号 / 款号 / 合同号都能搜；勾过的跨多次搜索保留；只能挑同一家工厂的合同。 -->
  <div class="cmp">
    <el-input v-model="q" :placeholder="placeholder" clearable @keyup.enter="search">
      <template #append><el-button :loading="loading" @click="search">搜合同</el-button></template>
    </el-input>
    <el-table v-if="results.length" :data="results" size="small" border max-height="260" class="cmp-table">
      <el-table-column width="44" align="center">
        <template #default="{ row }">
          <el-checkbox :model-value="isPicked(row.id)" :disabled="!canPick(row)" @change="toggle(row)" />
        </template>
      </el-table-column>
      <el-table-column prop="contract_no" label="合同号" min-width="130" />
      <el-table-column prop="order_no" label="订单号" min-width="120" show-overflow-tooltip />
      <el-table-column prop="customer_po" label="客户 PO" min-width="110" show-overflow-tooltip />
      <el-table-column prop="style_nos" label="款号" min-width="120" show-overflow-tooltip />
      <el-table-column label="工厂" min-width="110" show-overflow-tooltip>
        <template #default="{ row }">{{ row.factory_name || ('工厂#' + row.factory_id) }}</template>
      </el-table-column>
      <el-table-column label="合同原额" width="104" align="right">
        <template #default="{ row }">{{ row.total_amount != null ? Number(row.total_amount).toFixed(2) : '—' }}</template>
      </el-table-column>
    </el-table>
    <div v-if="picked.length" class="cmp-picked">
      <span>已选 {{ picked.length }} 张合同</span>
      <el-tag v-for="c in picked" :key="c.id" closable size="small" @close="toggle(c)">{{ c.contract_no }}</el-tag>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { errToast } from '@/api';
import { contractApi } from '@/api/contract';

const props = withDefaults(defineProps<{
  modelValue?: number[];
  factoryId?: number;
  placeholder?: string;
  initialPicked?: Array<{ id: number; contract_no: string; factory_id?: number }>;
}>(), {
  modelValue: () => [], factoryId: undefined, initialPicked: () => [],
  placeholder: '订单号 / 客户 PO 号 / 款号 / 合同号，可以一次输多个（空格或逗号隔开）',
});
const emit = defineEmits<{
  (e: 'update:modelValue', v: number[]): void;
  (e: 'pick', rows: any[]): void;
}>();

const q = ref('');
const loading = ref(false);
const results = ref<any[]>([]);
// 勾过的合同按 id 存整行：换个关键字再搜，之前勾的还在
const pickedMap = ref(new Map<number, any>(
  (props.initialPicked ?? []).map((c) => [Number(c.id), { ...c, id: Number(c.id) }]),
));
const picked = computed(() => [...pickedMap.value.values()]);
// 只能挑同一家：页面上选了工厂按工厂，没选就按第一张勾的合同的工厂
const lockFactory = computed(() => props.factoryId ?? picked.value[0]?.factory_id);
const isPicked = (id: number) => pickedMap.value.has(Number(id));
const canPick = (row: any) => isPicked(row.id) || lockFactory.value == null || Number(row.factory_id) === Number(lockFactory.value);

function sync() {
  emit('update:modelValue', picked.value.map((c) => Number(c.id)));
  emit('pick', picked.value);
}
function toggle(row: any) {
  const id = Number(row.id);
  const m = new Map(pickedMap.value);
  if (m.has(id)) m.delete(id);
  else {
    if (!canPick(row)) { ElMessage.warning('一笔预付只能挂同一家工厂的合同'); return; }
    m.set(id, row);
  }
  pickedMap.value = m;
  sync();
}
async function search() {
  const s = q.value.trim();
  if (!s) { ElMessage.warning('请输入订单号、PO 号或款号'); return; }
  loading.value = true;
  try {
    const res: any = await contractApi.search(s, props.factoryId);
    // id / factory_id 规范成数字（bigint 经 mysql2 出来是字符串，与 ContractPicker 同一坑）
    results.value = ((res.data ?? res) ?? []).map((c: any) => ({
      ...c, id: Number(c.id), factory_id: c.factory_id == null ? c.factory_id : Number(c.factory_id),
    }));
    if (!results.value.length) ElMessage.info('没找到合同，换个号再试');
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '查询合同失败');
  } finally { loading.value = false; }
}
// 父组件清空（弹窗关掉重开）或切换编辑对象时同步
watch(() => props.initialPicked, (list) => {
  if (list?.length) {
    pickedMap.value = new Map(list.map((c) => [Number(c.id), { ...c, id: Number(c.id) }]));
  }
});
watch(() => props.modelValue, (v) => {
  if (!v?.length && pickedMap.value.size) { pickedMap.value = new Map(); }
});
defineExpose({ reset: () => { q.value = ''; results.value = []; pickedMap.value = new Map(); } });
</script>

<style scoped>
.cmp { width: 100%; display: flex; flex-direction: column; gap: 6px; }
.cmp-picked { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; font-size: 13px; }
</style>
