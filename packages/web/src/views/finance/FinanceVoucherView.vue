<template>
  <div class="fin-page">
    <div class="fin-head">
      <div class="fin-head-title">
        <h1>会计凭证</h1>
        <span class="fin-head-sub">往来科目同步列示客户与供应商名称，支持标准纸质凭证打印与红字冲销更正</span>
      </div>
      <div class="fin-head-actions">
        <el-date-picker
          v-model="period"
          type="month"
          value-format="YYYY-MM"
          :clearable="false"
          style="width: 140px;"
          @change="page = 1; loadVouchers()"
        />
        <el-button
          v-if="canFinance"
          type="success"
          plain
          :disabled="selectedDraftIds.length === 0"
          @click="handleBatchPost"
        >
          批量审核记账（{{ selectedDraftIds.length }}）
        </el-button>
        <el-button @click="router.push({ path: '/finance/ledger', query: { period } })">
          查看会计账簿
        </el-button>
        <el-button @click="router.push({ path: '/finance/close', query: { period } })">
          月末结账
        </el-button>
        <el-button v-if="canFinance" type="primary" @click="openCreateDialog">
          新增手工凭证
        </el-button>
      </div>
    </div>

    <FinanceKpiGrid :items="kpiItems" />

    <div class="fin-panel">
      <div class="fin-panel-body">
        <div class="fin-filter-bar">
          <div class="fin-filter-group">
            <button
              v-for="pill in statusPills"
              :key="pill.value"
              type="button"
              class="fin-pill"
              :class="{ active: filterStatus === pill.value }"
              @click="filterStatus = pill.value; page = 1; loadVouchers()"
            >
              {{ pill.label }}
            </button>
          </div>
          <div class="fin-filter-group">
            <el-select v-model="filterSource" placeholder="凭证来源" clearable style="width: 130px;" @change="page = 1; loadVouchers()">
              <el-option v-for="(label, val) in FIN_VOUCHER_SOURCE_LABEL" :key="val" :label="label" :value="val" />
            </el-select>
            <el-input
              v-model="keyword"
              placeholder="凭证号 / 摘要 / 往来单位 / 科目"
              clearable
              style="width: 240px;"
              @keyup.enter="page = 1; loadVouchers()"
              @clear="page = 1; loadVouchers()"
            />
            <el-button @click="page = 1; loadVouchers()">查询</el-button>
          </div>
        </div>

        <el-table
          v-loading="loading"
          :data="result.items"
          border
          default-expand-all
          row-key="id"
          style="width: 100%;"
          empty-text="当前会计期间暂无记账凭证，可新增手工凭证或核销银行流水生成"
          @selection-change="onSelectionChange"
        >
          <el-table-column type="selection" width="44" :selectable="(r: FinVoucherItem) => r.status === 'DRAFT'" />
          <el-table-column type="expand">
            <template #default="{ row }">
              <table class="fin-vch-inline">
                <thead>
                  <tr>
                    <th style="width: 54px;">行号</th>
                    <th style="width: 28%;">摘要</th>
                    <th>会计科目与往来单位</th>
                    <th class="n" style="width: 140px;">借方金额</th>
                    <th class="n" style="width: 140px;">贷方金额</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="ln in row.lines" :key="ln.id">
                    <td style="text-align: center; color: #64748B;">{{ ln.line_no }}</td>
                    <td>{{ ln.summary }}</td>
                    <td>
                      <span class="fin-mono">{{ ln.account_code }}</span>
                      {{ ln.account_name }}
                      <span
                        v-if="ln.counterparty_name"
                        class="fin-cp-badge"
                        :class="{
                          'is-supplier': ln.counterparty_type === 'SUPPLIER',
                          'is-employee': ln.counterparty_type === 'EMPLOYEE',
                        }"
                      >
                        {{ cpPrefix(ln.counterparty_type) }}：{{ ln.counterparty_name }}
                      </span>
                      <span v-if="ln.currency !== 'CNY'" style="margin-left: 8px; font-size: 11.5px; color: #9A550C;">
                        {{ ln.currency }} {{ fmtAmt(ln.orig_amount) }} × {{ Number(ln.exchange_rate ?? 0).toFixed(4) }}
                      </span>
                    </td>
                    <td class="n" :class="{ 'fin-amt-neg': ln.debit < 0 }">{{ ln.debit !== 0 ? fmtAmt(ln.debit) : '' }}</td>
                    <td class="n" :class="{ 'fin-amt-neg': ln.credit < 0 }">{{ ln.credit !== 0 ? fmtAmt(ln.credit) : '' }}</td>
                  </tr>
                </tbody>
              </table>
            </template>
          </el-table-column>
          <el-table-column label="凭证字号" width="110" align="center">
            <template #default="{ row }">
              <el-button link type="primary" class="fin-mono" style="font-weight: 700;" @click="openPaper(row.id)">
                {{ row.voucher_word }}-{{ padNo(row.voucher_no) }}
              </el-button>
            </template>
          </el-table-column>
          <el-table-column prop="voucher_date" label="凭证日期" width="108" align="center" />
          <el-table-column prop="memo" label="凭证摘要" min-width="220" show-overflow-tooltip />
          <el-table-column label="来源" width="96" align="center">
            <template #default="{ row }">
              <el-tag size="small" effect="plain" type="info">
                {{ FIN_VOUCHER_SOURCE_LABEL[row.source_type] || row.source_type }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="借贷合计" width="138" align="right">
            <template #default="{ row }">
              <span class="fin-mono" :class="{ 'fin-amt-neg': row.debit_total < 0 }">
                ¥ {{ fmtAmt(row.debit_total) }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="状态" width="90" align="center">
            <template #default="{ row }">
              <el-tag size="small" :type="statusTagType(row.status)">
                {{ FIN_VOUCHER_STATUS_LABEL[row.status as FinVoucherStatus] }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="230" fixed="right" align="center">
            <template #default="{ row }">
              <el-button link type="primary" size="small" @click="openPaper(row.id)">纸质凭证</el-button>
              <el-button
                v-if="canFinance && row.status === 'DRAFT'"
                link
                type="primary"
                size="small"
                @click="openEditDialog(row)"
              >
                编辑
              </el-button>
              <el-button
                v-if="canFinance && row.status === 'DRAFT'"
                link
                type="success"
                size="small"
                @click="handlePost(row)"
              >
                记账
              </el-button>
              <el-button
                v-if="canFinance && row.status === 'POSTED'"
                link
                type="danger"
                size="small"
                @click="openReverseDialog(row)"
              >
                红冲
              </el-button>
              <el-button
                v-if="canFinance && row.status === 'DRAFT' && ['MANUAL', 'CORRECT'].includes(row.source_type)"
                link
                type="danger"
                size="small"
                @click="handleDelete(row)"
              >
                删除
              </el-button>
            </template>
          </el-table-column>
        </el-table>

        <div style="display: flex; justify-content: flex-end; margin-top: 14px;">
          <el-pagination
            v-model:current-page="page"
            v-model:page-size="size"
            :total="result.total"
            :page-sizes="[20, 30, 50, 100]"
            layout="total, sizes, prev, pager, next"
            @current-change="loadVouchers"
            @size-change="page = 1; loadVouchers()"
          />
        </div>
      </div>
    </div>

    <!-- 底部独立业务规则说明区 -->
    <div class="fin-rules-divider">业务规则与核算口径说明</div>
    <div class="fin-rules-zone">
      <div class="fin-rules-hd" @click="showRules = !showRules">
        <h2>凭证记账、往来列示与红字冲销说明</h2>
        <span style="font-size: 12.5px; color: #64748B;">{{ showRules ? '收起说明' : '展开说明' }}</span>
      </div>
      <div v-show="showRules" class="fin-rules-grid">
        <div class="fin-rule-card">
          <h3>末级科目与往来单位校验</h3>
          <p>所有凭证分录仅允许使用末级会计科目；涉及 1122 应收账款、2202 应付账款、1123 预付账款时，须明确选择客户或供应商名称，并在纸质凭证与行内明细中同步清晰列示。</p>
        </div>
        <div class="fin-rule-card ok">
          <h3>记账锁定期间期初余额</h3>
          <p>凭证经审核记账后，当期及此前会计期间的期初余额同步进入锁定状态，防止期初数据变动破坏总账与明细账一致性。</p>
        </div>
        <div class="fin-rule-card">
          <h3>红字冲销保留审计轨迹</h3>
          <p>已记账凭证不可直接修改或删除。办理红字冲销后，原凭证标记为已红冲，系统同步生成一张负数红字冲销凭证与一张可编辑更正草稿，账簿中两者自动精确抵销。</p>
        </div>
      </div>
    </div>

    <!-- 新增 / 编辑手工凭证弹窗 -->
    <el-dialog
      v-model="editorVisible"
      :title="editingId ? '编辑草稿记账凭证' : '新增手工记账凭证'"
      width="1120px"
      top="4vh"
      destroy-on-close
    >
      <el-form label-width="90px" inline>
        <el-form-item label="凭证日期" required>
          <el-date-picker v-model="editorForm.voucherDate" type="date" value-format="YYYY-MM-DD" :clearable="false" style="width: 155px;" />
        </el-form-item>
        <el-form-item label="附单据数">
          <el-input-number v-model="editorForm.attachmentCount" :min="0" :max="999" style="width: 110px;" />
        </el-form-item>
        <el-form-item label="总摘要" required style="min-width: 390px;">
          <el-input v-model="editorForm.memo" maxlength="160" placeholder="例如：确认内销收入或调整费用" style="width: 340px;" />
        </el-form-item>
      </el-form>

      <div class="fin-balance-bar" :class="editorBalanced ? 'is-ok' : 'is-err'" style="margin-top: 6px;">
        <div class="fin-balance-nums">
          <span>借方合计：<b>¥ {{ fmtAmt(editorDebitTotal) }}</b></span>
          <span>贷方合计：<b>¥ {{ fmtAmt(editorCreditTotal) }}</b></span>
          <span>差额：<b :style="{ color: editorBalanced ? '#196B5B' : '#B91C1C' }">¥ {{ fmtAmt(Math.abs(editorDebitTotal - editorCreditTotal)) }}</b></span>
        </div>
        <el-tag :type="editorBalanced ? 'success' : 'danger'" size="small">
          {{ editorBalanced ? '借贷已平衡' : '借贷未平衡' }}
        </el-tag>
      </div>

      <el-table :data="editorForm.lines" border size="small" style="width: 100%;">
        <el-table-column type="index" label="#" width="40" align="center" />
        <el-table-column label="分录摘要" width="180">
          <template #default="{ row }">
            <el-input v-model="row.summary" size="small" placeholder="分录摘要" maxlength="160" />
          </template>
        </el-table-column>
        <el-table-column label="末级会计科目" min-width="230">
          <template #default="{ row }">
            <el-select
              v-model="row.accountCode"
              filterable
              size="small"
              style="width: 100%;"
              placeholder="搜索编码或名称"
              @change="onLineAccountChange(row)"
            >
              <el-option
                v-for="a in leafAccounts"
                :key="a.code"
                :label="`${a.code} ${a.name}${a.currency_mode !== 'CNY' ? `（${a.currency_mode}）` : ''}`"
                :value="a.code"
              />
            </el-select>
          </template>
        </el-table-column>
        <el-table-column label="往来单位 / 外币折算" min-width="250">
          <template #default="{ row }">
            <div v-if="isPartyCode(row.accountCode)" style="margin-bottom: 4px;">
              <el-select
                v-model="row.counterpartyName"
                filterable
                allow-create
                default-first-option
                size="small"
                style="width: 100%;"
                placeholder="必选客户或供应商名称"
                @change="(v: string) => onLinePartyChange(row, v)"
              >
                <el-option
                  v-for="cp in counterparties"
                  :key="`${cp.type}-${cp.id}`"
                  :label="`${cp.type === 'SUPPLIER' ? '[供应商]' : cp.type === 'EMPLOYEE' ? '[员工]' : '[客户]'} ${cp.name}`"
                  :value="cp.name"
                />
              </el-select>
            </div>
            <div v-if="row.currency !== 'CNY'" style="display: flex; gap: 4px; align-items: center;">
              <span style="font-size: 11px; color: #9A550C;">{{ row.currency }}</span>
              <el-input-number v-model="row.origAmount" size="small" :controls="false" :precision="2" placeholder="原币" style="width: 86px;" @change="recalcFxLine(row)" />
              <span style="font-size: 11px;">×</span>
              <el-input-number v-model="row.exchangeRate" size="small" :controls="false" :precision="4" placeholder="汇率" style="width: 72px;" @change="recalcFxLine(row)" />
            </div>
            <span v-if="!isPartyCode(row.accountCode) && row.currency === 'CNY'" style="font-size: 12px; color: #94A3B8;">—</span>
          </template>
        </el-table-column>
        <el-table-column label="借方金额（元）" width="145">
          <template #default="{ row }">
            <div style="display: flex; gap: 4px;">
              <el-input-number v-model="row.debit" size="small" :controls="false" :precision="2" :min="0" style="width: 96px;" @change="() => { if (row.debit > 0) row.credit = 0; }" />
              <el-button size="small" title="按差额补平借方" @click="balanceRow(row, 'debit')">=</el-button>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="贷方金额（元）" width="145">
          <template #default="{ row }">
            <div style="display: flex; gap: 4px;">
              <el-input-number v-model="row.credit" size="small" :controls="false" :precision="2" :min="0" style="width: 96px;" @change="() => { if (row.credit > 0) row.debit = 0; }" />
              <el-button size="small" title="按差额补平贷方" @click="balanceRow(row, 'credit')">=</el-button>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="" width="48" align="center">
          <template #default="{ $index }">
            <el-button link type="danger" size="small" :disabled="editorForm.lines.length <= 2" @click="editorForm.lines.splice($index, 1)">
              删
            </el-button>
          </template>
        </el-table-column>
      </el-table>

      <div style="margin-top: 10px;">
        <el-button size="small" @click="addEditorLine">新增分录行</el-button>
      </div>

      <template #footer>
        <el-button @click="editorVisible = false">取消</el-button>
        <el-button type="primary" :loading="savingEditor" :disabled="!editorBalanced" @click="saveEditor">
          保存草稿凭证
        </el-button>
      </template>
    </el-dialog>

    <!-- 红字冲销弹窗 -->
    <el-dialog v-model="reverseVisible" title="红字冲销确认" width="480px">
      <div v-if="reversingRow" style="margin-bottom: 12px; font-size: 13px; color: #334155;">
        目标凭证：<b>{{ reversingRow.voucher_word }}-{{ padNo(reversingRow.voucher_no) }}</b>（{{ reversingRow.voucher_date }} · ¥ {{ fmtAmt(reversingRow.debit_total) }}）
        <div style="font-size: 12px; color: #64748B; margin-top: 4px;">
          冲销后将自动生成一张红字冲销凭证与一张可编辑更正草稿。
        </div>
      </div>
      <el-form label-width="82px">
        <el-form-item label="冲销原因" required>
          <el-input v-model="reverseReason" type="textarea" :rows="3" maxlength="200" show-word-limit placeholder="请说明红字冲销原因" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="reverseVisible = false">取消</el-button>
        <el-button type="danger" :loading="reversing" @click="submitReverse">确认红冲</el-button>
      </template>
    </el-dialog>

    <PaperVoucherDialog v-model="paperVisible" :voucher-id="paperVoucherId" @changed="loadVouchers" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  FIN_VOUCHER_SOURCE_LABEL,
  FIN_VOUCHER_STATUS_LABEL,
  UserRole,
  type FinAccountItem,
  type FinCounterpartyOption,
  type FinCounterpartyType,
  type FinVoucherItem,
  type FinVoucherListResult,
  type FinVoucherStatus,
} from '@i9/types';
import { financeSetupApi, financeVoucherApi } from '@/api/finance';
import { useAuthStore } from '@/stores/auth';
import { resolveFinancePeriod } from '@/utils/financePeriod';
import FinanceKpiGrid from './components/FinanceKpiGrid.vue';
import PaperVoucherDialog from './components/PaperVoucherDialog.vue';

function todayStr(periodStr: string): string {
  const d = new Date();
  const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  return periodStr === ym ? d.toISOString().slice(0, 10) : `${periodStr}-01`;
}

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const canFinance = computed(() => auth.hasRole(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE));

const period = ref(resolveFinancePeriod(route.query.period));
const filterStatus = ref('');
const filterSource = ref('');
const keyword = ref('');
const page = ref(1);
const size = ref(30);
const loading = ref(false);
const showRules = ref(false);

const result = ref<FinVoucherListResult>({
  items: [],
  total: 0,
  page: 1,
  size: 30,
  kpi: { totalCount: 0, draftCount: 0, postedCount: 0, reversedCount: 0, postedDebitTotal: 0 },
});

const accounts = ref<FinAccountItem[]>([]);
const counterparties = ref<FinCounterpartyOption[]>([]);
const leafAccounts = computed(() => accounts.value.filter((a) => a.is_leaf === 1 && a.enabled === 1));

const selectedRows = ref<FinVoucherItem[]>([]);
const selectedDraftIds = computed(() => selectedRows.value.filter((r) => r.status === 'DRAFT').map((r) => r.id));

const statusPills = [
  { label: '全部凭证', value: '' },
  { label: '待审核草稿', value: 'DRAFT' },
  { label: '已审核记账', value: 'POSTED' },
  { label: '已红冲', value: 'REVERSED' },
];

const kpiItems = computed(() => [
  { label: '本期凭证总数', value: `${result.value.kpi.totalCount} 张`, sub: `${period.value} 会计期间`, tone: 'default' as const },
  { label: '待审核草稿', value: `${result.value.kpi.draftCount} 张`, sub: '审核记账后同步锁定当期期初', tone: result.value.kpi.draftCount > 0 ? 'warn' as const : 'ok' as const },
  { label: '已审核记账', value: `${result.value.kpi.postedCount} 张`, sub: `累计发生 ¥ ${fmtAmt(result.value.kpi.postedDebitTotal)}`, tone: 'ok' as const },
  { label: '已红冲凭证', value: `${result.value.kpi.reversedCount} 张`, sub: '红字冲销与原凭证保留完整轨迹', tone: result.value.kpi.reversedCount > 0 ? 'rust' as const : 'default' as const },
]);

function padNo(n: number): string { return String(n).padStart(3, '0'); }
function fmtAmt(v: number): string { return Number(v ?? 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function statusTagType(s: string): 'success' | 'warning' | 'danger' {
  if (s === 'POSTED') return 'success';
  if (s === 'REVERSED') return 'danger';
  return 'warning';
}
function cpPrefix(t: FinCounterpartyType): string {
  if (t === 'SUPPLIER') return '供应商';
  if (t === 'EMPLOYEE') return '员工';
  return '客户';
}
function onSelectionChange(rows: FinVoucherItem[]) { selectedRows.value = rows; }

async function loadVouchers() {
  loading.value = true;
  try {
    result.value = await financeVoucherApi.list({
      period: period.value,
      status: filterStatus.value || undefined,
      sourceType: filterSource.value || undefined,
      keyword: keyword.value || undefined,
      page: page.value,
      size: size.value,
    });
  } finally {
    loading.value = false;
  }
}

async function handlePost(row: FinVoucherItem) {
  await financeVoucherApi.post(row.id);
  ElMessage.success(`凭证 ${row.voucher_word}-${padNo(row.voucher_no)} 已审核记账`);
  await loadVouchers();
}
async function handleBatchPost() {
  if (selectedDraftIds.value.length === 0) return;
  const res = await financeVoucherApi.batchPost(selectedDraftIds.value);
  ElMessage.success(`已批量审核记账 ${res.postedCount} 张凭证`);
  await loadVouchers();
}
async function handleDelete(row: FinVoucherItem) {
  try {
    await ElMessageBox.confirm(`确认删除草稿凭证 ${row.voucher_word}-${padNo(row.voucher_no)}。`, '删除确认', {
      confirmButtonText: '确认删除',
      cancelButtonText: '取消',
      type: 'warning',
    });
    await financeVoucherApi.remove(row.id);
    ElMessage.success('草稿凭证已删除');
    await loadVouchers();
  } catch { /* 用户取消 */ }
}

// 编辑器
interface EditorLine {
  summary: string;
  accountCode: string;
  counterpartyType: FinCounterpartyType;
  counterpartyId: number | null;
  counterpartyName: string;
  currency: string;
  origAmount: number;
  exchangeRate: number | null;
  debit: number;
  credit: number;
}

const editorVisible = ref(false);
const editingId = ref<number | null>(null);
const savingEditor = ref(false);
const editorForm = reactive<{
  voucherDate: string;
  memo: string;
  attachmentCount: number;
  lines: EditorLine[];
}>({
  voucherDate: todayStr(period.value),
  memo: '',
  attachmentCount: 0,
  lines: [],
});

function emptyLine(summary = ''): EditorLine {
  return {
    summary,
    accountCode: '',
    counterpartyType: 'NONE',
    counterpartyId: null,
    counterpartyName: '',
    currency: 'CNY',
    origAmount: 0,
    exchangeRate: null,
    debit: 0,
    credit: 0,
  };
}
function isPartyCode(code: string): boolean {
  if (!code) return false;
  const a = leafAccounts.value.find((x) => x.code === code);
  if (a?.aux_type === 'CUSTOMER' || a?.aux_type === 'SUPPLIER') return true;
  return code.startsWith('1122') || code.startsWith('2202') || code.startsWith('1123');
}
function onLineAccountChange(row: EditorLine) {
  const a = leafAccounts.value.find((x) => x.code === row.accountCode);
  row.currency = a?.currency_mode || 'CNY';
  if (row.currency !== 'CNY' && !row.exchangeRate) row.exchangeRate = 7.1;
  if (row.currency === 'CNY') row.exchangeRate = null;
  if (a?.aux_type === 'SUPPLIER' || row.accountCode.startsWith('2202') || row.accountCode.startsWith('1123')) {
    row.counterpartyType = 'SUPPLIER';
  } else if (a?.aux_type === 'CUSTOMER' || row.accountCode.startsWith('1122')) {
    row.counterpartyType = 'CUSTOMER';
  } else {
    row.counterpartyType = 'NONE';
    row.counterpartyId = null;
    row.counterpartyName = '';
  }
}
function onLinePartyChange(row: EditorLine, name: string) {
  const hit = counterparties.value.find((c) => c.name === name);
  if (hit) {
    row.counterpartyId = hit.id;
    row.counterpartyType = hit.type;
  } else {
    row.counterpartyId = null;
  }
}
function recalcFxLine(row: EditorLine) {
  if (row.currency === 'CNY' || !row.exchangeRate) return;
  const cny = Math.round((row.origAmount || 0) * row.exchangeRate * 100) / 100;
  if (row.credit > 0 && row.debit === 0) row.credit = cny;
  else row.debit = cny;
}

const editorDebitTotal = computed(() =>
  Math.round(editorForm.lines.reduce((s, r) => s + Number(r.debit || 0) * 100, 0)) / 100,
);
const editorCreditTotal = computed(() =>
  Math.round(editorForm.lines.reduce((s, r) => s + Number(r.credit || 0) * 100, 0)) / 100,
);
const editorBalanced = computed(() =>
  editorDebitTotal.value > 0 &&
  Math.round(editorDebitTotal.value * 100) === Math.round(editorCreditTotal.value * 100),
);

function balanceRow(row: EditorLine, side: 'debit' | 'credit') {
  const otherD = editorForm.lines.filter((r) => r !== row).reduce((s, r) => s + Math.round(Number(r.debit || 0) * 100), 0);
  const otherC = editorForm.lines.filter((r) => r !== row).reduce((s, r) => s + Math.round(Number(r.credit || 0) * 100), 0);
  if (side === 'debit') {
    const diff = (otherC - otherD) / 100;
    if (diff > 0) {
      row.debit = Math.round(diff * 100) / 100;
      row.credit = 0;
    }
  } else {
    const diff = (otherD - otherC) / 100;
    if (diff > 0) {
      row.credit = Math.round(diff * 100) / 100;
      row.debit = 0;
    }
  }
}
function addEditorLine() {
  editorForm.lines.push(emptyLine(editorForm.memo));
}

async function ensureRefs() {
  if (accounts.value.length === 0) accounts.value = await financeSetupApi.listAccounts();
  if (counterparties.value.length === 0) counterparties.value = await financeVoucherApi.counterparties();
}

async function openCreateDialog() {
  await ensureRefs();
  editingId.value = null;
  editorForm.voucherDate = todayStr(period.value);
  editorForm.memo = '';
  editorForm.attachmentCount = 0;
  editorForm.lines = [emptyLine(), emptyLine()];
  editorVisible.value = true;
}

async function openEditDialog(vch: FinVoucherItem) {
  await ensureRefs();
  editingId.value = vch.id;
  editorForm.voucherDate = vch.voucher_date;
  editorForm.memo = vch.memo;
  editorForm.attachmentCount = vch.attachment_count;
  editorForm.lines = vch.lines.map((ln) => ({
    summary: ln.summary,
    accountCode: ln.account_code,
    counterpartyType: ln.counterparty_type,
    counterpartyId: ln.counterparty_id,
    counterpartyName: ln.counterparty_name || '',
    currency: ln.currency,
    origAmount: ln.orig_amount,
    exchangeRate: ln.exchange_rate,
    debit: ln.debit,
    credit: ln.credit,
  }));
  editorVisible.value = true;
}

async function saveEditor() {
  if (!editorForm.memo.trim()) {
    ElMessage.warning('请填写凭证总摘要');
    return;
  }
  savingEditor.value = true;
  try {
    const payload = {
      voucherDate: editorForm.voucherDate,
      memo: editorForm.memo.trim(),
      attachmentCount: editorForm.attachmentCount,
      lines: editorForm.lines.map((r) => ({
        summary: r.summary.trim() || editorForm.memo.trim(),
        accountCode: r.accountCode,
        counterpartyType: isPartyCode(r.accountCode) ? r.counterpartyType : 'NONE',
        counterpartyId: isPartyCode(r.accountCode) ? r.counterpartyId : null,
        counterpartyName: isPartyCode(r.accountCode) ? r.counterpartyName.trim() : null,
        currency: r.currency,
        origAmount: r.currency !== 'CNY' ? r.origAmount : (r.debit > 0 ? r.debit : r.credit),
        exchangeRate: r.currency !== 'CNY' ? r.exchangeRate : null,
        debit: Number(r.debit || 0),
        credit: Number(r.credit || 0),
      })),
    };
    if (editingId.value) {
      await financeVoucherApi.update(editingId.value, payload);
      ElMessage.success('草稿凭证已更新');
    } else {
      await financeVoucherApi.create(payload);
      ElMessage.success('手工凭证草稿已保存');
    }
    editorVisible.value = false;
    await loadVouchers();
  } finally {
    savingEditor.value = false;
  }
}

// 红冲
const reverseVisible = ref(false);
const reversingRow = ref<FinVoucherItem | null>(null);
const reverseReason = ref('');
const reversing = ref(false);

function openReverseDialog(row: FinVoucherItem) {
  reversingRow.value = row;
  reverseReason.value = '';
  reverseVisible.value = true;
}
async function submitReverse() {
  if (!reversingRow.value || !reverseReason.value.trim()) {
    ElMessage.warning('请填写冲销原因');
    return;
  }
  reversing.value = true;
  try {
    const res = await financeVoucherApi.reverse(reversingRow.value.id, reverseReason.value.trim());
    reverseVisible.value = false;
    await loadVouchers();
    ElMessage.success(
      `已生成红字凭证 ${res.reversal.voucher_word}-${padNo(res.reversal.voucher_no)} 与更正草稿 ${res.correction.voucher_word}-${padNo(res.correction.voucher_no)}`,
    );
    openEditDialog(res.correction);
  } finally {
    reversing.value = false;
  }
}

// 纸质凭证
const paperVisible = ref(false);
const paperVoucherId = ref<number | null>(null);
function openPaper(id: number) {
  paperVoucherId.value = id;
  paperVisible.value = true;
}

onMounted(loadVouchers);
</script>
