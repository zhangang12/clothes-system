<template>
  <div class="fin-page">
    <div class="fin-head">
      <div class="fin-head-title">
        <h1>员工报销</h1>
        <span class="fin-head-sub">差旅与费用双区提报、个人上传原件四重查重、按付款月入账并联动拆税</span>
      </div>
      <div class="fin-head-actions">
        <el-button type="primary" @click="openCreate">新建报销单</el-button>
      </div>
    </div>

    <FinanceKpiGrid :items="kpiItems" />

    <div class="fin-panel">
      <div class="fin-panel-body">
        <div class="fin-filter-bar">
          <div class="fin-filter-group">
            <button
              v-if="canManageAll"
              type="button"
              class="fin-pill"
              :class="{ active: scope === 'all' }"
              @click="scope = 'all'; page = 1; loadList()"
            >
              全部报销与审批
            </button>
            <button
              type="button"
              class="fin-pill"
              :class="{ active: scope === 'mine' }"
              @click="scope = 'mine'; page = 1; loadList()"
            >
              我的报销
            </button>
            <el-select v-model="filterStatus" placeholder="单据状态" clearable style="width: 135px;" @change="page = 1; loadList()">
              <el-option v-for="(label, val) in FIN_REIMB_STATUS_LABEL" :key="val" :label="label" :value="val" />
            </el-select>
          </div>
          <div class="fin-filter-group">
            <el-input v-model="keyword" placeholder="报销单号 / 申请人 / 部门" clearable style="width: 220px;" @keyup.enter="page = 1; loadList()" @clear="page = 1; loadList()" />
            <el-button @click="page = 1; loadList()">查询</el-button>
          </div>
        </div>

        <el-table v-loading="loading" :data="result.items" border stripe empty-text="暂无报销记录，点击右上角新建报销单">
          <el-table-column prop="reimb_no" label="报销单号" width="145" />
          <el-table-column prop="applicant_name" label="申请人" width="100" />
          <el-table-column prop="department" label="部门" width="100">
            <template #default="{ row }">{{ row.department || '—' }}</template>
          </el-table-column>
          <el-table-column prop="submit_date" label="填报日期" width="108" align="center" />
          <el-table-column label="报销总额" width="128" align="right">
            <template #default="{ row }"><b class="fin-num">¥ {{ fmtAmt(row.claim_total) }}</b></template>
          </el-table-column>
          <el-table-column label="已拆进项税" width="116" align="right">
            <template #default="{ row }">¥ {{ fmtAmt(row.vat_tax_total) }}</template>
          </el-table-column>
          <el-table-column label="付款月" width="94" align="center">
            <template #default="{ row }">{{ row.pay_month || '—' }}</template>
          </el-table-column>
          <el-table-column label="状态" width="112" align="center">
            <template #default="{ row }">
              <el-tag size="small" :type="statusTag(row.status)">
                {{ FIN_REIMB_STATUS_LABEL[row.status as FinReimbStatus] }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="关联凭证" width="105" align="center">
            <template #default="{ row }">
              <el-button v-if="row.voucher_id" link type="primary" class="fin-mono" @click="openVoucher(row.voucher_id)">
                {{ row.voucherWord }}-{{ String(row.voucherNo).padStart(3, '0') }}
              </el-button>
              <span v-else style="color: #94A3B8;">—</span>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="245" fixed="right" align="center">
            <template #default="{ row }">
              <el-button link type="primary" size="small" @click="openEdit(row)">
                {{ ['DRAFT', 'REJECTED'].includes(row.status) ? '编辑 / 上传原件' : '查看详情' }}
              </el-button>
              <el-button v-if="['DRAFT', 'REJECTED'].includes(row.status)" link type="success" size="small" @click="handleSubmit(row)">提交</el-button>
              <el-button v-if="canApprove && row.status === 'SUBMITTED'" link type="success" size="small" @click="handleApprove(row)">批准</el-button>
              <el-button v-if="canApprove && row.status === 'SUBMITTED'" link type="danger" size="small" @click="handleReject(row)">驳回</el-button>
              <el-button v-if="canManageAll && row.status === 'APPROVED'" link type="warning" size="small" @click="handleDefer(row)">转次月</el-button>
              <el-button v-if="canManageAll && ['APPROVED', 'DEFERRED_NEXT'].includes(row.status)" link type="primary" size="small" @click="openPayMatch(row)">核销付款</el-button>
            </template>
          </el-table-column>
        </el-table>

        <div style="display: flex; justify-content: flex-end; margin-top: 14px;">
          <el-pagination
            v-model:current-page="page"
            v-model:page-size="size"
            :total="result.total"
            :page-sizes="[20, 50]"
            layout="total, sizes, prev, pager, next"
            @current-change="loadList"
            @size-change="page = 1; loadList()"
          />
        </div>
      </div>
    </div>

    <!-- 底部独立业务规则说明区 -->
    <div class="fin-rules-divider">业务规则与核算口径说明</div>
    <div class="fin-rules-zone">
      <div class="fin-rules-hd" @click="showRules = !showRules">
        <h2>员工报销个人上传原件、四重查重及付款月入账规则</h2>
        <span style="font-size: 12.5px; color: #64748B;">{{ showRules ? '收起说明' : '展开说明' }}</span>
      </div>
      <div v-show="showRules" class="fin-rules-grid">
        <div class="fin-rule-card">
          <h3>个人上传原件与四重查重</h3>
          <p>员工本人逐行上传 PDF/OFD/XML/图片发票原件并自动归集至财务原件台账；系统执行本单内、历史报销、采购对账登记表及购买方税号四重核查，重复或错抬头拦截退回。</p>
        </div>
        <div class="fin-rule-card ok">
          <h3>Q-03 缺票校验与免票补贴</h3>
          <p>凡勾选为「免票出差补贴」的明细豁免上传发票原件；其余差旅及费用明细未上传原件时禁止提交审批。</p>
        </div>
        <div class="fin-rule-card">
          <h3>Q-01 付款月入账与 Q-02 自动拆税</h3>
          <p>已批准未付款单据可置为「转次月处理」，不挂应付且不阻断当月结账；实际付款核销月份即作为进项抵扣第一类确认月，并按《用途确认信息》自动分离进项税额。</p>
        </div>
      </div>
    </div>

    <!-- 新建 / 编辑 / 个人上传发票原件弹窗 -->
    <el-dialog v-model="editorVisible" :title="editorTitle" width="980px" top="4vh" destroy-on-close>
      <el-form label-width="82px" inline>
        <el-form-item label="所属部门"><el-input v-model="form.department" :disabled="!editable" style="width: 150px;" /></el-form-item>
        <el-form-item label="填报日期"><el-date-picker v-model="form.submitDate" type="date" value-format="YYYY-MM-DD" :disabled="!editable" :clearable="false" style="width: 145px;" /></el-form-item>
        <el-form-item label="出差天数"><el-input-number v-model="form.travelDays" :min="0" :disabled="!editable" style="width: 100px;" /></el-form-item>
      </el-form>

      <el-table :data="form.items" border size="small" style="width: 100%; margin-top: 6px;">
        <el-table-column label="分区" width="102">
          <template #default="{ row }">
            <el-select v-model="row.zone" size="small" :disabled="!editable">
              <el-option label="差旅区" value="TRAVEL" />
              <el-option label="费用区" value="EXPENSE" />
            </el-select>
          </template>
        </el-table-column>
        <el-table-column label="费用类别" width="150">
          <template #default="{ row }">
            <el-select v-model="row.category" size="small" :disabled="!editable" @change="(v: string) => onCategoryChange(row, v)">
              <el-option v-for="c in FIN_REIMB_EXPENSE_CATEGORIES" :key="c.label" :label="c.label" :value="c.label" />
            </el-select>
          </template>
        </el-table-column>
        <el-table-column label="行程 / 事项说明" min-width="170">
          <template #default="{ row }">
            <el-input v-model="row.routeOrDesc" size="small" :disabled="!editable" placeholder="如：往返高铁或寄样快递" />
          </template>
        </el-table-column>
        <el-table-column label="免票补贴" width="84" align="center">
          <template #default="{ row }">
            <el-switch v-model="row.isTaxExemptSubsidy" :active-value="1" :inactive-value="0" :disabled="!editable" size="small" />
          </template>
        </el-table-column>
        <el-table-column label="报销金额" width="118">
          <template #default="{ row }">
            <el-input-number v-model="row.claimAmount" :controls="false" :precision="2" :min="0.01" :disabled="!editable" size="small" style="width: 96px;" />
          </template>
        </el-table-column>
        <el-table-column label="发票原件与查重" width="215">
          <template #default="{ row }">
            <div v-if="row.isTaxExemptSubsidy === 1" style="font-size: 12px; color: #196B5B;">免票补贴豁免</div>
            <div v-else-if="row.id && editable" style="display: flex; align-items: center; gap: 6px;">
              <el-tag v-if="row.origFileId" size="small" type="success">已传 · {{ row.invoiceNo ? row.invoiceNo.slice(-6) : '已归档' }}</el-tag>
              <el-tag v-else size="small" type="danger">缺原件</el-tag>
              <el-upload
                :auto-upload="false"
                :show-file-list="false"
                accept=".pdf,.ofd,.xml,.png,.jpg,.jpeg"
                :on-change="(f: UploadFile) => uploadItemOrig(row, f)"
              >
                <el-button link type="primary" size="small">上传</el-button>
              </el-upload>
            </div>
            <div v-else-if="row.origFileId" style="font-size: 12px; color: #196B5B;">{{ row.invoiceNo || '已上传原件' }}</div>
            <div v-else style="font-size: 12px; color: #64748B;">保存草稿后可逐行上传</div>
          </template>
        </el-table-column>
        <el-table-column v-if="editable" width="46" align="center">
          <template #default="{ $index }">
            <el-button link type="danger" size="small" :disabled="form.items.length <= 1" @click="form.items.splice($index, 1)">删</el-button>
          </template>
        </el-table-column>
      </el-table>

      <div v-if="editable" style="display: flex; justify-content: space-between; align-items: center; margin-top: 10px;">
        <el-button size="small" @click="addLine">新增明细行</el-button>
        <div style="font-size: 14px;">报销合计：<b class="fin-num">¥ {{ fmtAmt(editorTotal) }}</b></div>
      </div>

      <template #footer>
        <el-button @click="editorVisible = false">关闭</el-button>
        <el-button v-if="editable" type="primary" :loading="saving" @click="saveDraft">保存草稿</el-button>
      </template>
    </el-dialog>

    <!-- 核销付款流水弹窗 -->
    <el-dialog v-model="payVisible" title="核销报销付款银行流水（按 Q-02 自动拆税）" width="580px" destroy-on-close>
      <div v-if="payingRow" style="font-size: 13px; color: #334155; margin-bottom: 12px;">
        报销单：<b>{{ payingRow.reimb_no }}</b>（{{ payingRow.applicant_name }}） · 金额 <b class="fin-num">¥ {{ fmtAmt(payingRow.claim_total) }}</b>
      </div>
      <el-select v-model="selectedPayStmtId" filterable style="width: 100%;" placeholder="请选择金额匹配的未核销流出流水">
        <el-option
          v-for="s in outStmts"
          :key="s.id"
          :label="`${s.tx_date} · ${s.bank_name} · -¥ ${fmtAmt(s.amount)}（${s.summary || '付款'}）`"
          :value="s.id"
        />
      </el-select>
      <template #footer>
        <el-button @click="payVisible = false">取消</el-button>
        <el-button type="primary" :loading="paying" :disabled="!selectedPayStmtId" @click="submitPayMatch">确认核销并生成草稿凭证</el-button>
      </template>
    </el-dialog>

    <PaperVoucherDialog v-model="paperVisible" :voucher-id="paperVoucherId" @changed="loadList" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox, type UploadFile } from 'element-plus';
import {
  FIN_REIMB_EXPENSE_CATEGORIES,
  FIN_REIMB_STATUS_LABEL,
  UserRole,
  type FinBankStatementItem,
  type FinReimbDetail,
  type FinReimbListResult,
  type FinReimbStatus,
  type FinReimbZone,
} from '@i9/types';
import { financeBankApi, financeReimburseApi } from '@/api/finance';
import { useAuthStore } from '@/stores/auth';
import FinanceKpiGrid from './components/FinanceKpiGrid.vue';
import PaperVoucherDialog from './components/PaperVoucherDialog.vue';

const auth = useAuthStore();
const canManageAll = computed(() => auth.hasRole(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE));
const canApprove = computed(() => auth.hasRole(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE));

const scope = ref<'all' | 'mine'>(canManageAll.value ? 'all' : 'mine');
const filterStatus = ref('');
const keyword = ref('');
const page = ref(1);
const size = ref(20);
const loading = ref(false);
const showRules = ref(false);

const result = ref<FinReimbListResult>({
  items: [],
  total: 0,
  page: 1,
  size: 20,
  kpi: { totalCount: 0, draftCount: 0, pendingApproveCount: 0, pendingPayCount: 0, paidTotal: 0, deferredCount: 0 },
});

const kpiItems = computed(() => [
  { label: '报销单总数', value: `${result.value.kpi.totalCount} 单`, sub: scope.value === 'mine' ? '本人提报统计' : '当前主体全部', tone: 'default' as const },
  { label: '待审批', value: `${result.value.kpi.pendingApproveCount} 单`, sub: `草稿 ${result.value.kpi.draftCount} 单`, tone: result.value.kpi.pendingApproveCount > 0 ? 'warn' as const : 'ok' as const },
  { label: '待付款清账', value: `${result.value.kpi.pendingPayCount} 单`, sub: `含转次月 ${result.value.kpi.deferredCount} 单`, tone: result.value.kpi.pendingPayCount > 0 ? 'rust' as const : 'ok' as const },
  { label: '累计已付金额', value: `¥ ${fmtAmt(result.value.kpi.paidTotal)}`, sub: '按银行实付月份入账', tone: 'ok' as const },
]);

function fmtAmt(v: number | null | undefined): string {
  return Number(v ?? 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function statusTag(s: string): 'success' | 'warning' | 'info' | 'danger' | 'primary' {
  if (s === 'PAID') return 'success';
  if (s === 'SUBMITTED') return 'warning';
  if (s === 'APPROVED') return 'primary';
  if (s === 'REJECTED' || s === 'VOIDED') return 'danger';
  return 'info';
}

async function loadList() {
  loading.value = true;
  try {
    result.value = await financeReimburseApi.list({
      scope: scope.value,
      status: filterStatus.value || undefined,
      keyword: keyword.value || undefined,
      page: page.value,
      size: size.value,
    });
  } finally {
    loading.value = false;
  }
}

interface EditorRow {
  id?: number;
  zone: FinReimbZone;
  category: string;
  accountCode: string;
  routeOrDesc: string;
  isTaxExemptSubsidy: number;
  invoiceNo: string | null;
  origFileId: number | null;
  claimAmount: number;
}

const editorVisible = ref(false);
const editingId = ref<number | null>(null);
const editingStatus = ref<FinReimbStatus>('DRAFT');
const saving = ref(false);
const form = reactive<{ department: string; submitDate: string; travelDays: number; items: EditorRow[] }>({
  department: '',
  submitDate: new Date().toISOString().slice(0, 10),
  travelDays: 0,
  items: [],
});

const editable = computed(() => !editingId.value || ['DRAFT', 'REJECTED'].includes(editingStatus.value));
const editorTitle = computed(() => (editingId.value ? `报销单详情（${editingStatus.value === 'DRAFT' ? '可编辑' : FIN_REIMB_STATUS_LABEL[editingStatus.value]}）` : '新建双区员工报销单'));
const editorTotal = computed(() => Math.round(form.items.reduce((s, r) => s + Number(r.claimAmount || 0) * 100, 0)) / 100);

function addLine() {
  form.items.push({
    zone: 'EXPENSE',
    category: '快递费',
    accountCode: '660118',
    routeOrDesc: '',
    isTaxExemptSubsidy: 0,
    invoiceNo: null,
    origFileId: null,
    claimAmount: 0,
  });
}
function onCategoryChange(row: EditorRow, catLabel: string) {
  const hit = FIN_REIMB_EXPENSE_CATEGORIES.find((c) => c.label === catLabel);
  if (hit) {
    row.accountCode = hit.accountCode;
    row.zone = hit.zone;
    row.isTaxExemptSubsidy = catLabel.includes('免票') ? 1 : 0;
  }
}

function openCreate() {
  editingId.value = null;
  editingStatus.value = 'DRAFT';
  form.department = '';
  form.submitDate = new Date().toISOString().slice(0, 10);
  form.travelDays = 0;
  form.items = [];
  addLine();
  editorVisible.value = true;
}

function openEdit(row: FinReimbDetail) {
  editingId.value = row.id;
  editingStatus.value = row.status;
  form.department = row.department || '';
  form.submitDate = row.submit_date;
  form.travelDays = row.travel_days;
  form.items = row.items.map((it) => ({
    id: it.id,
    zone: it.zone,
    category: it.category,
    accountCode: it.account_code,
    routeOrDesc: it.route_or_desc || '',
    isTaxExemptSubsidy: it.is_tax_exempt_subsidy,
    invoiceNo: it.invoice_no,
    origFileId: it.orig_file_id,
    claimAmount: it.claim_amount,
  }));
  editorVisible.value = true;
}

async function saveDraft() {
  if (form.items.some((i) => Number(i.claimAmount) <= 0)) {
    ElMessage.warning('每条报销明细金额须大于零');
    return;
  }
  saving.value = true;
  try {
    const payload = {
      department: form.department || null,
      submitDate: form.submitDate,
      travelDays: form.travelDays,
      items: form.items.map((i) => ({
        id: i.id,
        zone: i.zone,
        category: i.category,
        accountCode: i.accountCode,
        routeOrDesc: i.routeOrDesc || null,
        isTaxExemptSubsidy: i.isTaxExemptSubsidy,
        claimAmount: Number(i.claimAmount),
      })),
    };
    const saved = editingId.value
      ? await financeReimburseApi.update(editingId.value, payload)
      : await financeReimburseApi.create(payload);
    openEdit(saved);
    ElMessage.success('草稿已保存，请为非免票明细上传发票原件');
    await loadList();
  } finally {
    saving.value = false;
  }
}

async function uploadItemOrig(row: EditorRow, file: UploadFile) {
  if (!editingId.value || !row.id || !file.raw) return;
  try {
    const res = await financeReimburseApi.uploadInvoice(editingId.value, row.id, file.raw);
    row.origFileId = res.origFileId;
    row.invoiceNo = res.invoiceNo;
    ElMessage.success(res.dupMessage);
    await loadList();
  } catch { /* 全局拦截器已提示查重或抬头错误 */ }
}

async function handleSubmit(row: FinReimbDetail) {
  await financeReimburseApi.submit(row.id);
  ElMessage.success(`报销单 ${row.reimb_no} 已提交审批`);
  await loadList();
}
async function handleApprove(row: FinReimbDetail) {
  await financeReimburseApi.approve(row.id);
  ElMessage.success(`已批准 ${row.reimb_no}`);
  await loadList();
}
async function handleReject(row: FinReimbDetail) {
  try {
    const { value } = await ElMessageBox.prompt('请填写驳回原因', '驳回报销单', {
      confirmButtonText: '确认驳回',
      cancelButtonText: '取消',
      inputValidator: (v) => (v && v.trim().length > 0 ? true : '请填写驳回原因'),
    });
    await financeReimburseApi.reject(row.id, value.trim());
    ElMessage.success('已驳回报销单');
    await loadList();
  } catch { /* 用户取消 */ }
}
async function handleDefer(row: FinReimbDetail) {
  await financeReimburseApi.deferNext(row.id);
  ElMessage.success('已转入次月处理，不阻断当月结账');
  await loadList();
}

const payVisible = ref(false);
const payingRow = ref<FinReimbDetail | null>(null);
const outStmts = ref<FinBankStatementItem[]>([]);
const selectedPayStmtId = ref<number | null>(null);
const paying = ref(false);

async function openPayMatch(row: FinReimbDetail) {
  payingRow.value = row;
  selectedPayStmtId.value = null;
  payVisible.value = true;
  const res = await financeBankApi.listStatements({ matchStatus: 'UNMATCHED', size: 100 });
  outStmts.value = res.items.filter((s) => s.direction === 'OUT');
}
async function submitPayMatch() {
  if (!payingRow.value || !selectedPayStmtId.value) return;
  paying.value = true;
  try {
    const detail = await financeReimburseApi.payMatch(payingRow.value.id, selectedPayStmtId.value);
    ElMessage.success(`已核销付款（入账月份 ${detail.pay_month}）`);
    payVisible.value = false;
    await loadList();
    if (detail.voucher_id) openVoucher(detail.voucher_id);
  } finally {
    paying.value = false;
  }
}

const paperVisible = ref(false);
const paperVoucherId = ref<number | null>(null);
function openVoucher(id: number) {
  paperVoucherId.value = id;
  paperVisible.value = true;
}

onMounted(loadList);
</script>
