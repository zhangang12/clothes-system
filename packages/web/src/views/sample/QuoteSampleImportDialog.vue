<template>
  <el-dialog :model-value="true" title="从报价导入样衣" width="min(920px, 96vw)"
    :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving" @close="emit('close')">
    <template v-if="!results">
      <div class="tools">
        <el-input v-model="keyword" clearable placeholder="客户名称、客户款号或报价单号" @clear="search" @keyup.enter="search" />
        <el-button @click="search">查询</el-button>
      </div>
      <p>勾选客户确定打样的报价。首次导入时带入客户、款号和材料，已有样衣可直接打开。</p>
      <el-table v-loading="loading" :data="rows" border max-height="380" :empty-text="loadFailed ? '报价加载失败，请重新查询' : '没有符合条件的报价'">
        <el-table-column width="44">
          <template #header><el-checkbox aria-label="勾选本页报价" :model-value="allOnPage" :indeterminate="someOnPage && !allOnPage" :disabled="saving || !rows.length" @change="togglePage" /></template>
          <template #default="{ row }"><el-checkbox :aria-label="'选择 ' + row.quote_no" :model-value="selected.has(row.id)" :disabled="saving" @change="toggle(row)" /></template>
        </el-table-column>
        <el-table-column prop="quote_no" label="报价单号" min-width="145" />
        <el-table-column prop="style_no" label="客户款号" min-width="124" />
        <el-table-column label="客户" min-width="135"><template #default="{ row }">{{ row.middleman_name || row.buyer_name || '—' }}<small v-if="row.buyer_name && row.buyer_name !== row.middleman_name && row.middleman_name">买家 {{ row.buyer_name }}</small></template></el-table-column>
        <el-table-column label="归属" width="86"><template #default="{ row }">{{ row.shared ? '历史共享' : '本公司' }}</template></el-table-column>
        <el-table-column label="样衣" min-width="145"><template #default="{ row }"><el-button v-if="row.sample_id" link type="primary" @click="open(row.sample_id)">{{ row.sample_no }}</el-button><span v-else>尚未建立</span></template></el-table-column>
      </el-table>
      <div class="tools foot"><span>已选 {{ selected.size }} 份报价</span><el-button v-if="selected.size" link :disabled="saving" @click="selected.clear()">清空选择</el-button>
        <el-pagination v-model:current-page="page" :page-size="20" :total="total" layout="prev, pager, next" @current-change="load" /></div>
    </template>
    <template v-else>
      <p aria-live="polite">新建 {{ count('created') }} 张待派单样衣，已有 {{ count('existing') }} 张<span v-if="count('failed')">，未导入 {{ count('failed') }} 份报价</span>。</p>
      <el-table :data="results" border max-height="380">
        <el-table-column label="报价单号" min-width="142"><template #default="{ row }">{{ row.quote_no || selected.get(Number(row.quote_id))?.quote_no }}</template></el-table-column>
        <el-table-column label="客户款号" min-width="120"><template #default="{ row }">{{ row.style_no || selected.get(Number(row.quote_id))?.style_no || '—' }}</template></el-table-column>
        <el-table-column label="导入结果" min-width="130"><template #default="{ row }">{{ row.outcome === 'created' ? '新建 · 待派单' : row.outcome === 'existing' ? '已建立' : row.reason }}</template></el-table-column>
        <el-table-column label="样衣" min-width="152"><template #default="{ row }"><el-button v-if="row.sample_id" link type="primary" @click="open(row.sample_id)">{{ row.sample_no }} · 打开</el-button></template></el-table-column>
      </el-table>
    </template>
    <template #footer>
      <el-button :disabled="saving" @click="emit('close')">{{ results ? '完成' : '取消' }}</el-button>
      <el-button v-if="!results" type="primary" :disabled="!selected.size || loading" :loading="saving" @click="submit">生成或查看样衣</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref, reactive, computed, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { sampleApi, type QuoteSampleOption, type QuoteSampleResult } from '@/api/sample';

const emit = defineEmits<{ close: []; done: [] }>();
const router = useRouter();
const keyword = ref(''), appliedKeyword = ref('');
const page = ref(1), total = ref(0);
const loading = ref(false), loadFailed = ref(false), saving = ref(false);
const rows = ref<QuoteSampleOption[]>([]);
const selected = reactive(new Map<number, QuoteSampleOption>());
const results = ref<QuoteSampleResult[] | null>(null);
let request = 0;

async function load() {
  const sequence = ++request;
  loading.value = true;
  try {
    const reply = await sampleApi.quoteOptions({ page: page.value, size: 20, keyword: appliedKeyword.value });
    if (sequence !== request) return;
    rows.value = reply.data;
    total.value = reply.total;
    loadFailed.value = false;
  } catch {
    if (sequence === request) { rows.value = []; total.value = 0; loadFailed.value = true; }
  } finally { if (sequence === request) loading.value = false; }
}
function search() {
  appliedKeyword.value = keyword.value.trim();
  if (page.value === 1) void load();
  else page.value = 1;
}
const someOnPage = computed(() => rows.value.some(row => selected.has(row.id)));
const allOnPage = computed(() => rows.value.length > 0 && rows.value.every(row => selected.has(row.id)));
function toggle(row: QuoteSampleOption) {
  if (selected.has(row.id)) selected.delete(row.id);
  else selected.set(row.id, row);
}
function togglePage() {
  const remove = allOnPage.value;
  for (const row of rows.value) {
    if (remove) selected.delete(row.id);
    else selected.set(row.id, row);
  }
}
async function submit() {
  if (saving.value || !selected.size) return;
  if (selected.size > 100) { ElMessage.warning('每次最多选择 100 份报价'); return; }
  saving.value = true;
  try {
    const response = await sampleApi.importQuotes([...selected.keys()]);
    results.value = response.data;
    if (count('created')) emit('done');
  } catch { /* 请求错误由统一提示显示，保留勾选项以便重试。 */ }
  finally { saving.value = false; }
}
function count(outcome: QuoteSampleResult['outcome']) {
  return results.value?.filter(row => row.outcome === outcome).length ?? 0;
}
function open(id: number) {
  if (saving.value) return;
  emit('close');
  void router.push({ name: 'SampleEdit', params: { id } });
}
onMounted(load);
</script>

<style scoped>
.tools { display:flex; align-items:center; flex-wrap:wrap; gap:8px; }
.tools .el-input { max-width:340px; }
.foot { margin-top:12px; }
.foot .el-pagination { margin-left:auto; }
small { display:block; color:var(--el-text-color-secondary); }
</style>
