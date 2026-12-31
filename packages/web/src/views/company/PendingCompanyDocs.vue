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
      <el-input v-model="search" clearable aria-label="搜索单号或业务对象" placeholder="单号、款号、客户 PO 或往来单位" @keyup.enter="searchDocs" @clear="searchDocs" />
      <el-button type="primary" @click="searchDocs">查询</el-button>
      <el-button @click="resetFilters">重置</el-button>
      <span>共 {{ total }} 张待归类</span>
    </div>
    <el-table v-loading="loading" :data="rows" border stripe>
      <template #empty>
        <div v-if="loadFailed" class="empty-error">
          <span>待归类单据加载失败</span>
          <el-button size="small" @click="load">重新加载</el-button>
        </div>
        <span v-else>当前范围没有待归类的单据</span>
      </template>
      <el-table-column label="单号 / 类型" min-width="154"><template #default="{row}">
        <span class="cell-main document-no">{{ row.no }}</span>
        <span class="cell-sub">{{ pendingKinds[row.kind as PendingKind]?.label }}</span>
      </template></el-table-column>
      <el-table-column label="款号 / 客户 PO" min-width="158"><template #default="{row}">
        <span v-if="row.styleNo" class="cell-main">款号 {{ row.styleNo }}</span>
        <span v-if="row.customerPo" :class="row.styleNo ? 'cell-sub' : 'cell-main'">PO {{ row.customerPo }}</span>
        <span v-if="!row.styleNo && !row.customerPo">—</span>
      </template></el-table-column>
      <el-table-column label="往来单位" min-width="154"><template #default="{row}">
        <span class="cell-main">{{ row.party || '—' }}</span>
        <span v-if="row.party" class="cell-sub">{{ row.partyLabel }}</span>
      </template></el-table-column>
      <el-table-column label="日期 / 制单人" min-width="152"><template #default="{row}">
        <span v-if="row.businessDate" class="cell-main">{{ row.dateLabel || '业务日期' }} {{ row.businessDate }}</span>
        <span v-if="row.creatorName" class="cell-sub">制单人 {{ row.creatorName }}</span>
        <span v-if="!row.businessDate && !row.creatorName">—</span>
      </template></el-table-column>
      <el-table-column label="金额" min-width="116" align="right"><template #default="{row}">{{ amount(row) }}</template></el-table-column>
      <el-table-column label="业务状态" width="100"><template #default="{row}">{{ statusLabel(row) }}</template></el-table-column>
      <el-table-column label="操作" class-name="doc-action-cell" width="116" fixed="right"><template #default="{row}">
        <el-button link type="primary" @click="inspect(row)">查看并核对</el-button>
      </template></el-table-column>
    </el-table>
    <el-pagination v-if="total" v-model:current-page="page" :page-size="size" :total="total" layout="total, prev, pager, next" @current-change="load" />
    <el-dialog v-model="open" title="核对历史单据归属" width="min(1040px, 96vw)" top="4vh" :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving">
      <div v-loading="inspecting" class="inspection">
        <template v-if="detail">
          <header class="doc-heading">
            <div><span class="doc-kind">{{ pendingKinds[detail.kind].label }}</span><h3>{{ detail.no }}</h3></div>
            <span class="doc-status">{{ statusLabel(detail) }}</span>
          </header>
          <div class="inspection-grid">
            <div class="materials">
              <section class="contract-section" aria-label="关联合同">
                <h4>{{ detail.kind === 'order_main' ? '订单归属依据 · 工厂合同' : '关联合同与所属公司' }}</h4>
                <p class="evidence-summary" :class="{ caution: detail.contractEvidence?.state === 'mixed' || detail.contractEvidence?.state === 'partial' }">
                  {{ detail.contractEvidence?.summary || '暂未取得关联合同资料，请结合原始凭证核对。' }}
                </p>
                <ul v-if="detail.contractEvidence?.contracts.length" class="contracts">
                  <li v-for="contract in detail.contractEvidence.contracts" :key="contract.id">
                    <div class="contract-line"><strong>{{ contract.no }}</strong><span>{{ contract.companyName || '所属公司待归类' }}</span></div>
                    <span v-for="path in contract.paths" :key="path" class="cell-sub">{{ path }}</span>
                    <div v-if="contract.files?.length" class="files">
                      <el-button v-for="file in contract.files" :key="file.url" link type="primary" @click="preview?.open(file.url, file.name, true)">{{ file.name || '查看签章原件' }}</el-button>
                    </div>
                  </li>
                </ul>
                <p v-if="detail.evidence" class="warning">{{ detail.evidence }}</p>
              </section>
              <section>
                <h4>原单信息</h4>
                <p v-if="!documentFacts.length">原单未记载可供核对的其他信息。</p>
                <dl v-else class="facts">
                  <div v-for="fact in documentFacts" :key="fact.label"><dt>{{ fact.label }}</dt><dd>{{ fact.value }}</dd></div>
                </dl>
              </section>
              <section>
                <h4>原始凭证</h4>
                <div v-if="detail.files.length" class="files">
                  <el-button v-for="file in detail.files" :key="file.url" link type="primary" @click="preview?.open(file.url, file.name, true)">{{ file.name || '查看附件' }}</el-button>
                </div>
                <p v-else>当前可见资料中无电子凭证，可向经办人核对原件。</p>
              </section>
              <section v-if="detail.sources.length">
                <h4>直接来源单据</h4>
                <ul class="links"><li v-for="source in detail.sources" :key="source.kind + source.id">
                  {{ source.label }} {{ source.no }} · {{ source.shared ? '历史共享' : source.companyName || '所属公司待归类' }}
                  <el-button v-if="!source.shared && !source.companyId" link type="primary" @click="inspect(source)">核对来源</el-button>
                </li></ul>
              </section>
            </div>
            <aside class="decision">
              <h4>选择归属公司</h4>
              <template v-if="detail.canAssign">
                <el-radio-group v-model="target" aria-label="归属公司">
                  <el-radio v-for="company in companyOptions" :key="company.id" :value="company.id">{{ company.name }}</el-radio>
                </el-radio-group>
                <label for="classification-note">归类依据（{{ detail.needsNote ? '必填' : '选填' }}）</label>
                <el-input id="classification-note" v-model="note" :aria-required="detail.needsNote" type="textarea" :rows="2" maxlength="250" placeholder="填写所核对的凭证或经办记录" />
                <template v-if="detail.related.length">
                  <h5>同时归类的关联单据（{{ detail.related.length }} 张）</h5>
                  <ul class="links"><li v-for="item in detail.related" :key="item.kind + item.id">{{ item.label }} {{ item.no }}</li></ul>
                </template>
                <p v-else-if="detail.kind === 'order_main'" class="impact">确认后，可在所选公司的「订单管理」找到这张订单。</p>
                <p v-else class="impact">确认后仅更新本单归属。</p>
              </template>
              <p v-if="detail.reason" class="warning">{{ detail.reason }}</p>
            </aside>
          </div>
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
import { classificationOptions, companyScopeApi, pendingKinds, type PendingDetail, type PendingDoc, type PendingKind } from '@/api/companyScope';
import FilePreviewDialog from '@/components/FilePreviewDialog.vue';

const auth = useAuthStore();
const router = useRouter();
const kinds = computed(() => classificationOptions.filter(([, entry]) => auth.canMenu(entry.menu)));
const rows = ref<PendingDoc[]>([]);
const detail = ref<PendingDetail | null>(null);
const kind = ref<PendingKind | ''>('');
const search = ref(''), keyword = ref('');
const page = ref(1), size = 30, total = ref(0);
const target = ref<number>(), note = ref('');
const loading = ref(false), loadFailed = ref(false), inspecting = ref(false), saving = ref(false), open = ref(false);
const preview = ref<InstanceType<typeof FilePreviewDialog>>();
const fallbackLabels: Record<string,string> = {
  DRAFT: '草稿', PENDING: '待审批', APPROVED: '已批准', REJECTED: '已退回', PAID: '已付清', VOIDED: '已作废', PARTIAL: '部分付款',
  PUSHED: '已推送', STAMPED: '已盖章', SHIPPING: '出货中', RECONCILED: '已对账', REVIEWED: '待主管审批',
  CONFIRMED: '已确认', COMPLETED: '已完成', ISSUED: '已开票', CANCELLED: '已取消', UNUSED: '未冲抵', USED: '已冲抵',
};
function statusLabel(row: PendingDoc) {
  const value = row.status || '';
  const labels: Record<string,string> = row.kind === 'sample_garment' ? SAMPLE_STATUS_LABEL : row.kind === 'quotation' ? QUOTE_STATUS_LABEL :
    row.kind === 'order_main' ? ORDER_STATUS_LABEL : fallbackLabels;
  if (row.kind === 'reconciliation' && value === 'PENDING') return '待业务复核';
  return labels[value] || value || '—';
}
function amount(row: PendingDoc) {
  if (row.amount == null || row.amount === '') return '—';
  const value = Number(row.amount).toLocaleString('en-US', { maximumFractionDigits: 2 });
  return row.currency ? `${value} ${row.currency}` : `${value}（币种待核对）`;
}
const amountLabels: Partial<Record<PendingKind,string>> = {
  quotation:'报价合计（人民币）', order_main:'订单金额', contract:'合同金额', reconciliation:'对账金额',
  prepayment:'预付金额', payment_request:'申请金额', settlement:'结算金额', export_invoice:'发票金额',
};
const documentFacts = computed(() => {
  const doc = detail.value;
  if (!doc) return [];
  const facts = [
    { label: doc.partyLabel || '往来单位', value: doc.party },
    { label: '款号', value: doc.styleNo },
    { label: '客户 PO', value: doc.customerPo },
    { label: doc.dateLabel || '业务日期', value: doc.businessDate },
    { label: '制单人', value: doc.creatorName },
    { label: amountLabels[doc.kind] || '金额', value: doc.amount != null && doc.amount !== '' ? amount(doc) : null },
    ...(doc.facts || []),
  ];
  return facts.filter(item => item.value != null && item.value !== '');
});
let listSeq = 0;
async function load() {
  const seq = ++listSeq;
  loading.value = true;
  loadFailed.value = false;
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
    if (seq === listSeq) { rows.value = []; total.value = 0; loadFailed.value = true; }
  } finally { if (seq === listSeq) loading.value = false; }
}
function searchDocs() { keyword.value = search.value.trim(); changeFilter(); }
function resetFilters() { kind.value = ''; search.value = ''; keyword.value = ''; changeFilter(); }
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
.heading p { color: var(--gray-7); margin: 6px 0 12px; }
.filters { justify-content: flex-start; flex-wrap: wrap; margin: 8px 0 14px; color: var(--gray-7); font-size: 13px; }
.filters .el-select { width: 180px; }
.filters .el-input { max-width: 295px; }
.el-pagination { margin-top: 12px; }
.cell-main, .cell-sub { display: block; overflow-wrap: anywhere; line-height: 1.55; }
.cell-sub { color: var(--gray-5); font-size: 12px; }
.document-no { font-weight: 600; color: var(--indigo); }
.inspection { min-height: 90px; max-height: 70vh; overflow-y: auto; color: var(--gray-7); overflow-wrap: anywhere; }
.doc-heading, .doc-heading > div, .contract-line { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.doc-heading { justify-content: space-between; padding: 2px 0 12px; }
.doc-kind, .doc-status { color: var(--gray-5); font-size: 13px; }
.doc-heading h3 { font-size: 18px; }
.inspection-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(235px, .54fr); align-items: start; gap: 20px; }
.inspection h4, .decision h5 { margin: 0 0 7px; color: var(--indigo); }
.inspection h4 { font-size: 15px; }
.inspection p { margin: 0; line-height: 1.6; }
.materials > section { padding: 12px 0; border-top: 1px solid var(--gray-1); }
.materials .contract-section { padding-top: 10px; }
.evidence-summary { color: var(--gray-7); }
.evidence-summary.caution, .inspection .warning { color: #834c13; background: #fcf3e4; border-radius: 4px; padding: 6px 9px; }
.inspection .warning { margin-top: 8px; }
.contracts, .links { list-style: none; padding: 0; margin: 6px 0 0; }
.contracts li { padding: 6px 9px; background: #f3f6f8; border-left: 2px solid #b1c3d6; }
.contracts li + li, .links li + li { margin-top: 4px; }
.contract-line strong { color: var(--indigo); }
.facts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 16px; margin: 0; }
.facts dt { color: var(--gray-5); font-size: 12px; }
.facts dd { margin: 2px 0 0; white-space: pre-line; }
.files { display: flex; flex-wrap: wrap; gap: 4px 12px; }
.files .el-button { margin: 0; max-width: 100%; height: auto; white-space: normal; }
.decision { background: var(--gray-0); padding: 12px 14px; border: 1px solid var(--gray-1); border-radius: var(--r); }
.decision .el-radio-group { display: grid; justify-items: start; gap: 6px; }
.decision .el-radio { white-space: normal; height: auto; min-height: 26px; margin: 0; }
.decision label[for], .decision h5 { display: block; font-weight: 600; margin: 12px 0 6px; }
.decision .impact { margin-top: 10px; font-size: 12px; color: var(--gray-5); }
@media (max-width: 720px) {
  .inspection-grid { grid-template-columns: minmax(0, 1fr); gap: 8px; }
  .heading { align-items: flex-start; }
}
</style>
