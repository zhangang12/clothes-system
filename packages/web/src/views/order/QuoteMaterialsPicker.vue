<template>
  <div class="material-source">
    <span>{{ ready ? '材料明细为空，可从报价补入或手动添加。' : '填写客户和款号后，可从报价补入材料。' }}</span>
    <el-button type="primary" plain size="small" :disabled="!ready || disabled" @click="open">从报价补入材料</el-button>
  </div>
  <el-dialog v-model="visible" title="从报价补入材料" width="min(780px, 94vw)" append-to-body destroy-on-close>
    <div class="source-header">
      <strong>{{ styleNo }}</strong>
      <span>仅填入材料明细，保留原订单的 PO、单价和币种。保存后生效。</span>
    </div>
    <p v-if="searching">正在查询同客户、同款号的报价…</p>
    <template v-else-if="quotes.length">
      <p v-if="quotes.length === 1">
        {{ quoteId ? '已关联报价' : '已选中唯一匹配的报价' }}　<strong>{{ label(quotes[0]) }}</strong>
      </p>
      <template v-else>
        <p>查到 {{ quotes.length }} 张报价，请选择材料来源。</p>
        <el-radio-group class="source-options" aria-label="材料来源" :model-value="selected" @change="select(Number($event))">
          <el-radio v-for="q in quotes" :key="q.id" :value="Number(q.id)">{{ label(q) }}</el-radio>
        </el-radio-group>
      </template>
    </template>
    <p v-if="error" role="alert" class="source-error">{{ error }}</p>
    <p v-else-if="loading">正在读取材料明细…</p>
    <template v-else-if="preview">
      <p>共 {{ preview.items.length }} 行材料，请核对供应商及单件耗用。</p>
      <el-table :data="preview.items" size="small" border max-height="min(380px, 45vh)">
        <el-table-column prop="item_name" label="品名" min-width="128" />
        <el-table-column prop="part" label="部位" min-width="88" />
        <el-table-column prop="color" label="颜色" min-width="86" />
        <el-table-column prop="supplier" label="供应商" min-width="160" />
        <el-table-column prop="unit" label="单位" width="60" />
        <el-table-column prop="quote_usage" label="单件耗用" align="right" width="92" />
      </el-table>
    </template>
    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" :disabled="!preview || disabled" @click="fill">填入材料明细</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, onDeactivated, ref, shallowRef, watch } from 'vue';
import { QUOTE_STATUS_LABEL, QuoteStatus } from '@i9/types';
import { quoteApi } from '@/api/quote';
import { currentCompany } from '@/utils/companyScope';

interface SourceQuote {
  id: number | string;
  quote_no: string;
  style_no: string;
  customer_id: number | string;
  company_id: number | string | null;
  status: QuoteStatus;
}
interface MaterialPreview { quoteNo: string; items: any[] }

const props = defineProps<{
  styleNo: string;
  customerId?: number | string | null;
  quoteId?: number | string | null;
  disabled?: boolean;
}>();
const emit = defineEmits<{ fill: [value: MaterialPreview] }>();
const visible = ref(false);
const searching = ref(false);
const loading = ref(false);
const quotes = shallowRef<SourceQuote[]>([]);
const selected = ref<number>();
const preview = shallowRef<MaterialPreview>();
const error = ref('');
const style = computed(() => props.styleNo?.trim().toUpperCase());
const ready = computed(() => !!style.value && Number(props.customerId) > 0);
const statuses = [QuoteStatus.QUOTED, QuoteStatus.ADJUSTING, QuoteStatus.ORDERED];
let seq = 0;

function matches(q: SourceQuote) {
  return q && Number(q.id) > 0 && (!props.quoteId || Number(q.id) === Number(props.quoteId))
    && Number(q.customer_id) === Number(props.customerId) && q.style_no?.trim().toUpperCase() === style.value
    && (q.company_id == null || Number(q.company_id) === currentCompany.value?.id)
    && statuses.includes(q.status);
}
function label(q: SourceQuote) {
  return [q.quote_no, q.company_id == null ? '历史共享' : '本公司', QUOTE_STATUS_LABEL[q.status]].join(' · ');
}

// 关窗、切单或重选报价时，迟到的结果不能替换当前预览。
function close() { visible.value = false; }
watch([() => props.styleNo, () => props.customerId, () => props.quoteId, () => props.disabled, currentCompany], close, { flush: 'sync' });
onDeactivated(close);
watch(visible, (opened) => {
  if (opened) return;
  seq++;
  searching.value = loading.value = false;
  quotes.value = [];
  selected.value = preview.value = undefined;
  error.value = '';
}, { flush: 'sync' });

async function open() {
  if (!ready.value || props.disabled || visible.value) return;
  visible.value = searching.value = true;
  const request = ++seq;
  const sources = new Map<number, SourceQuote>();
  try {
    // 不限定 owned，沿用报价接口的本公司及历史共享范围。款号查询为模糊匹配，逐页精确核对。
    const size = 100;
    for (let page = 1; ; page++) {
      const result: { data: SourceQuote[]; total?: number } = await quoteApi.list({
        style_no: props.styleNo.trim(), customer_id: Number(props.customerId), page, size,
      });
      if (seq !== request) return;
      for (const q of result.data) if (matches(q)) sources.set(Number(q.id), q);
      if (!result.data.length || page * size >= (result.total ?? 0) || (props.quoteId && sources.size)) break;
    }
    quotes.value = [...sources.values()];
    if (!sources.size) error.value = props.quoteId
      ? '关联报价不可用，或客户、款号不符。请核对原报价。'
      : '未找到同客户、同款号的有效报价，可手动添加材料。';
  } catch {
    if (seq === request) error.value = '报价查询失败，请检查报价权限或稍后重试。';
  } finally {
    if (seq === request) searching.value = false;
  }
  if (seq === request && quotes.value.length === 1) await select(Number(quotes.value[0].id));
}

async function select(id: number) {
  const source = quotes.value.find(q => Number(q.id) === id);
  if (!visible.value || !source) return;
  const request = ++seq;
  selected.value = id;
  preview.value = undefined;
  error.value = '';
  loading.value = true;
  try {
    const { data } = await quoteApi.get(id, { silent: true });
    if (seq !== request) return;
    if (!matches(data) || Number(data.id) !== id || data.quote_no !== source.quote_no) {
      error.value = '报价已变更，请重新查询并核对客户、款号和报价状态。';
    } else if (!Array.isArray(data.items) || !data.items.length) {
      error.value = '该报价没有材料明细，请核对报价或手动添加材料。';
    } else {
      preview.value = { quoteNo: data.quote_no, items: data.items };
    }
  } catch {
    if (seq === request) error.value = '无法读取该报价的材料明细，请核对报价权限或稍后重试。';
  } finally {
    if (seq === request) loading.value = false;
  }
}

function fill() {
  if (!visible.value || props.disabled || !preview.value) return;
  emit('fill', preview.value);
  close();
}
</script>

<style scoped>
.material-source, .source-header { display: flex; align-items: center; gap: 8px 12px; flex-wrap: wrap; }
.material-source { margin-bottom: 8px; font-size: 13px; color: var(--el-text-color-regular); }
.source-header { color: var(--el-text-color-regular); }
.source-options { display: flex; max-height: 130px; overflow: auto; }
.source-error { color: var(--el-color-warning-dark-2); }
p { margin: 12px 0; }
</style>
