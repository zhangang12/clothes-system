<template>
  <section class="history">
    <div class="heading">
      <div><h2>历史单据待归类</h2><p>核对凭证后选择所属公司。待归类期间可查看单据，发起新付款前须先确定主体。</p></div>
      <el-button @click="router.push('/dashboard')">返回工作台</el-button>
    </div>
    <div class="filters">
      <el-select v-model="kind" clearable placeholder="全部单据类型" aria-label="单据类型" @change="changeFilter">
        <el-option v-for="[value, entry] in kinds" :key="value" :label="entry.label" :value="value"/>
      </el-select>
      <el-input v-model="search" clearable aria-label="搜索单号或业务对象" placeholder="单号、款号或往来单位" @keyup.enter="searchDocs" @clear="searchDocs" />
      <el-button @click="searchDocs">查询</el-button>
      <span>共 {{ total }} 张待归类</span>
    </div>
    <el-table v-loading="loading" :data="rows" border stripe empty-text="当前范围没有待归类的单据">
      <el-table-column label="单据类型" width="115"><template #default="{row}">{{ pendingKinds[row.kind as PendingKind]?.label }}</template></el-table-column>
      <el-table-column prop="no" label="单号 / 款号" min-width="165" />
      <el-table-column prop="party" label="往来单位" min-width="150" show-overflow-tooltip />
      <el-table-column label="金额" width="120" align="right"><template #default="{row}">{{ amount(row.amount) }}</template></el-table-column>
      <el-table-column label="业务状态" width="130"><template #default="{row}">{{ statusLabel(row) }}</template></el-table-column>
      <el-table-column label="操作" width="100" fixed="right"><template #default="{row}">
        <el-button link type="primary" @click="inspect(row)">查看并核对</el-button>
      </template></el-table-column>
    </el-table>
    <el-pagination v-if="total" v-model:current-page="page" :page-size="size" :total="total" layout="total, prev, pager, next" @current-change="load" />
    <el-dialog v-model="open" title="核对历史单据归属" width="min(690px, 96vw)" :close-on-click-modal="false" :show-close="!saving">
      <div v-loading="inspecting" class="inspection">
        <template v-if="detail">
          <h3>{{ detail.no }} <small>{{ pendingKinds[detail.kind].label }}</small></h3>
          <p>{{ detail.party || '往来单位未填写' }} · {{ statusLabel(detail) }}<template v-if="detail.amount != null"> · 金额 {{ amount(detail.amount) }}</template></p>
          <p v-if="detail.evidence" class="reason">{{ detail.evidence }}</p>
          <h4>原始凭证</h4>
          <template v-if="detail.files.length">
            <el-button v-for="file in detail.files" :key="file.url" link type="primary" @click="preview?.open(file.url, file.name, true)">{{ file.name || '查看附件' }}</el-button>
          </template>
          <p v-else>未附电子凭证，可核对纸质原件或经办记录。</p>
          <template v-if="detail.sources.length">
            <h4>来源单据</h4>
            <ul><li v-for="source in detail.sources" :key="source.kind + source.id">
              {{ source.label }} {{ source.no }} · {{ source.companyName || '待归类' }}
              <el-button v-if="!source.companyId" link type="primary" @click="inspect(source)">核对来源</el-button>
            </li></ul>
          </template>
          <template v-if="detail.canAssign">
            <h4>选择归属公司</h4>
            <el-radio-group v-model="target" aria-label="归属公司">
              <el-radio v-for="company in companyOptions" :key="company.id" :label="company.id">{{ company.name }}</el-radio>
            </el-radio-group>
            <template v-if="detail.related.length">
              <h4>将同时归类的关联单据（{{ detail.related.length }} 张）</h4>
              <ul><li v-for="item in detail.related" :key="item.kind + item.id">{{ item.label }} {{ item.no }}</li></ul>
            </template>
            <p v-else>本次仅更新当前单据的归属。</p>
            <label for="classification-note">归类依据（{{ detail.needsNote ? '必填' : '选填' }}）</label>
            <el-input id="classification-note" v-model="note" :aria-required="detail.needsNote" type="textarea" :rows="2" maxlength="250" placeholder="例如：签章原件的需方与所选公司一致" />
          </template>
          <p v-if="detail.reason" class="reason">{{ detail.reason }}</p>
        </template>
      </div>
      <template #footer>
        <el-button :disabled="saving" @click="open = false">返回清单</el-button>
        <el-button v-if="detail?.canAssign" type="primary" :disabled="!target || inspecting || (detail.needsNote && !note.trim())" :loading="saving" @click="assign">确认归类</el-button>
      </template>
    </el-dialog>
    <FilePreviewDialog ref="preview" />
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { SAMPLE_STATUS_LABEL, QUOTE_STATUS_LABEL, ORDER_STATUS_LABEL } from '@i9/types';
import { useAuthStore } from '@/stores/auth';
import { companyOptions } from '@/utils/companyScope';
import { companyScopeApi, pendingKinds, type PendingDetail, type PendingDoc, type PendingKind } from '@/api/companyScope';
import FilePreviewDialog from '@/components/FilePreviewDialog.vue';

const auth = useAuthStore();
const router = useRouter();
const kinds = computed(() => Object.entries(pendingKinds).filter(([, entry]) => auth.canMenu(entry.menu)));
const rows = ref<PendingDoc[]>([]);
const detail = ref<PendingDetail | null>(null);
const kind = ref<PendingKind | ''>('');
const search = ref(''), keyword = ref('');
const page = ref(1), size = 30, total = ref(0);
const target = ref<number>(), note = ref('');
const loading = ref(false), inspecting = ref(false), saving = ref(false), open = ref(false);
const preview = ref<InstanceType<typeof FilePreviewDialog>>();
const fallbackLabels: Record<string,string> = {
  DRAFT: '草稿', PENDING: '待审批', APPROVED: '已批准', REJECTED: '已退回', PAID: '已付清', PARTIAL: '部分付款',
  PUSHED: '已推送', STAMPED: '已盖章', SHIPPING: '出货中', RECONCILED: '已对账', REVIEWED: '待主管审批',
  CONFIRMED: '已确认', ISSUED: '已开票', CANCELLED: '已取消', UNUSED: '未冲抵', USED: '已冲抵',
};
function statusLabel(row: PendingDoc) {
  const value = row.status || '';
  const labels: Record<string,string> = row.kind === 'sample_garment' ? SAMPLE_STATUS_LABEL : row.kind === 'quotation' ? QUOTE_STATUS_LABEL :
    row.kind === 'order_main' ? ORDER_STATUS_LABEL : fallbackLabels;
  if (row.kind === 'reconciliation' && value === 'PENDING') return '待业务复核';
  return labels[value] || value || '—';
}
function amount(value?: string | number | null) {
  return value != null && value !== '' ? Number(value).toLocaleString('zh-CN', {maximumFractionDigits: 4}) : '—';
}
let listSeq = 0;
async function load() {
  const seq = ++listSeq;
  loading.value = true;
  try {
    const res = await companyScopeApi.pending({page: page.value, size, kind: kind.value || undefined, keyword: keyword.value || undefined});
    if (seq !== listSeq) return;
    total.value = res.total;
    if (page.value > 1 && !res.data.length && (page.value - 1) * size >= res.total) {
      page.value = Math.max(1, Math.ceil(res.total / size));
      return void load();
    }
    rows.value = res.data;
  } catch {
    if (seq === listSeq) { rows.value = []; total.value = 0; }
  } finally { if (seq === listSeq) loading.value = false; }
}
function searchDocs() { keyword.value = search.value.trim(); changeFilter(); }
function changeFilter() { page.value = 1; void load(); }
let detailSeq = 0;
async function inspect(row: Pick<PendingDoc, 'id' | 'kind'>) {
  if (saving.value) return;
  const seq = ++detailSeq;
  detail.value = null; target.value = undefined; note.value = '';
  open.value = true; inspecting.value = true;
  try {
    const res = await companyScopeApi.detail(row);
    if (seq === detailSeq) detail.value = res.data;
  } catch {
    if (seq === detailSeq) { open.value = false; void load(); }
  } finally { if (seq === detailSeq) inspecting.value = false; }
}
async function assign() {
  const doc = detail.value;
  const company = companyOptions.value.find(c => c.id === target.value);
  if (!doc?.canAssign || !company || saving.value || (doc.needsNote && !note.value.trim())) return;
  saving.value = true;
  try {
    const {data} = await companyScopeApi.assign(doc, company.id, note.value.trim() || undefined);
    open.value = false;
    ElMessage.success(`已将 ${data.assignedCount} 张单据归入${company.name}`);
    await load();
  } catch (err: any) {
    if ([403,404,409].includes(err?.response?.status)) { open.value = false; await load(); }
  } finally { saving.value = false; }
}
onMounted(load);
</script>
<style scoped>
.history { background: white; padding: 20px; border: 1px solid var(--gray-1); border-radius: var(--r); }
.heading, .filters { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.history h2, .inspection h3 { margin: 0; color: var(--indigo); }
.heading p, .inspection p { color: var(--gray-7); margin: 6px 0 12px; }
.filters { justify-content: flex-start; margin: 8px 0 14px; color: var(--gray-7); font-size: 13px; }
.filters { flex-wrap: wrap; }
.filters .el-select { width: 180px; }
.filters .el-input { max-width: 260px; }
.el-pagination { margin-top: 12px; }
.inspection { min-height: 90px; }
.inspection h4, .inspection label[for] { display: block; font-weight: 600; margin: 16px 0 5px; color: var(--indigo); }
.inspection small { margin-left: 8px; color: var(--gray-5); font-weight: 400; }
.inspection ul { padding-left: 20px; margin: 6px 0; }
.reason { background: var(--gray-0); padding: 8px; }
</style>
