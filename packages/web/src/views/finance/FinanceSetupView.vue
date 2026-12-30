<template>
  <div v-loading="loading" class="fin-page">
    <div class="fin-head">
      <div class="fin-head-title">
        <h1>账套与科目</h1>
        <span class="fin-head-sub">标准 4-2-2-2 级会计科目 · 银行账户管理 · 期初余额建账</span>
      </div>
      <div class="fin-head-actions">
        <el-button @click="loadAll">刷新</el-button>
        <el-button v-if="canWrite" type="warning" @click="openBankDialog()">新增银行账户</el-button>
        <el-button v-if="canWrite && activeTab === 'accounts'" type="primary" @click="openAccountDialog">
          新增下级科目
        </el-button>
      </div>
    </div>

    <section class="fin-panel">
      <div class="fin-panel-body" style="padding-top:10px">
        <el-tabs v-model="activeTab" @tab-change="onTabChange">
          <el-tab-pane label="银行账户管理" name="banks">
            <FinanceBankCardGrid
              :accounts="banks"
              :editable="canWrite"
              @add="openBankDialog()"
              @edit="openBankDialog"
            />
          </el-tab-pane>

          <el-tab-pane label="会计科目清册" name="accounts">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px">
              <el-radio-group v-model="catFilter" size="small">
                <el-radio-button value="ALL">全部</el-radio-button>
                <el-radio-button value="ASSET">资产</el-radio-button>
                <el-radio-button value="LIABILITY">负债</el-radio-button>
                <el-radio-button value="EQUITY">所有者权益</el-radio-button>
                <el-radio-button value="PL">损益</el-radio-button>
              </el-radio-group>
              <el-input
                v-model="acctKeyword"
                clearable
                placeholder="搜索科目编码或名称"
                style="width:240px"
              />
            </div>

            <el-table :data="filteredAccounts" border stripe size="small">
              <el-table-column prop="code" label="科目编码" width="140">
                <template #default="{ row }">
                  <span class="fin-mono" :style="{ fontWeight: row.is_leaf ? 400 : 700, paddingLeft: indentPx(row.code) }">
                    {{ row.code }}
                  </span>
                </template>
              </el-table-column>
              <el-table-column prop="name" label="科目名称" min-width="200">
                <template #default="{ row }">
                  <span :style="{ fontWeight: row.is_leaf ? 500 : 700 }">{{ row.name }}</span>
                </template>
              </el-table-column>
              <el-table-column label="类别" width="100" align="center">
                <template #default="{ row }">{{ catLabel(row.category) }}</template>
              </el-table-column>
              <el-table-column label="余额方向" width="90" align="center">
                <template #default="{ row }">
                  <el-tag size="small" :type="row.normal_dir === 'DEBIT' ? 'primary' : 'warning'" effect="plain">
                    {{ row.normal_dir === 'DEBIT' ? '借方' : '贷方' }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column label="级别" width="95" align="center">
                <template #default="{ row }">
                  <el-tag size="small" :type="row.is_leaf ? 'success' : 'info'" effect="plain">
                    {{ row.is_leaf ? '末级可记账' : '上级科目' }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column prop="currency_mode" label="币种" width="75" align="center" />
              <el-table-column prop="remark" label="业务用途说明" min-width="220" show-overflow-tooltip />
            </el-table>
          </el-tab-pane>

          <el-tab-pane label="期初余额录入" name="opening">
            <div class="fin-balance-bar" :class="openingBalanced ? 'is-ok' : 'is-err'">
              <div class="fin-balance-nums">
                <el-date-picker
                  v-model="openPeriod"
                  type="month"
                  value-format="YYYY-MM"
                  :clearable="false"
                  style="width:136px"
                  @change="loadOpening"
                />
                <span>期初借方合计：<b class="fin-num">¥ {{ fmt(openingDebitSum) }}</b></span>
                <span>期初贷方合计：<b class="fin-num">¥ {{ fmt(openingCreditSum) }}</b></span>
                <span>差额：<b class="fin-num">¥ {{ fmt(Math.abs(openingDebitSum - openingCreditSum)) }}</b></span>
                <el-tag :type="openingBalanced ? 'success' : 'danger'" effect="light">
                  {{ openingLocked ? '已记账锁定' : openingBalanced ? '借贷平衡' : '借贷不平' }}
                </el-tag>
              </div>
              <el-button
                v-if="canWrite && !openingLocked"
                type="primary"
                :disabled="!openingBalanced"
                :loading="savingOpen"
                @click="saveOpening"
              >
                保存期初余额
              </el-button>
            </div>

            <el-table :data="openingDraft" border stripe size="small">
              <el-table-column prop="account_code" label="末级编码" width="125">
                <template #default="{ row }"><span class="fin-mono">{{ row.account_code }}</span></template>
              </el-table-column>
              <el-table-column prop="account_name" label="科目名称" min-width="175" />
              <el-table-column prop="currency" label="币种" width="68" align="center" />
              <el-table-column label="期初汇率" width="115" align="right">
                <template #default="{ row }">
                  <el-input-number
                    v-if="row.currency !== 'CNY' && canWrite && !openingLocked"
                    v-model="row.open_rate"
                    :precision="4"
                    :step="0.01"
                    :min="0.0001"
                    :controls="false"
                    size="small"
                    style="width:94px"
                    @change="recalcFxRow(row)"
                  />
                  <span v-else class="fin-num">{{ row.open_rate ? Number(row.open_rate).toFixed(4) : '—' }}</span>
                </template>
              </el-table-column>
              <el-table-column label="原币借方" width="130" align="right">
                <template #default="{ row }">
                  <el-input-number
                    v-if="row.currency !== 'CNY' && canWrite && !openingLocked"
                    v-model="row.orig_debit"
                    :precision="2"
                    :min="0"
                    :controls="false"
                    size="small"
                    style="width:108px"
                    @change="onFxSideChange(row, 'D')"
                  />
                  <span v-else class="fin-num">{{ row.currency !== 'CNY' ? fmt(row.orig_debit) : '—' }}</span>
                </template>
              </el-table-column>
              <el-table-column label="期初借方（本位币）" width="155" align="right">
                <template #default="{ row }">
                  <el-input-number
                    v-if="canWrite && !openingLocked"
                    v-model="row.debit"
                    :precision="2"
                    :min="0"
                    :controls="false"
                    size="small"
                    style="width:130px"
                    @change="row.debit > 0 && (row.credit = 0)"
                  />
                  <span v-else class="fin-num">{{ fmt(row.debit) }}</span>
                </template>
              </el-table-column>
              <el-table-column label="期初贷方（本位币）" width="155" align="right">
                <template #default="{ row }">
                  <el-input-number
                    v-if="canWrite && !openingLocked"
                    v-model="row.credit"
                    :precision="2"
                    :min="0"
                    :controls="false"
                    size="small"
                    style="width:130px"
                    @change="row.credit > 0 && (row.debit = 0)"
                  />
                  <span v-else class="fin-num">{{ fmt(row.credit) }}</span>
                </template>
              </el-table-column>
            </el-table>
          </el-tab-pane>
        </el-tabs>
      </div>
    </section>

    <!-- 新增 / 编辑银行账户弹窗 -->
    <el-dialog v-model="bankDlgVisible" :title="editingBankId ? '维护银行账户' : '新增银行账户'" width="540px" destroy-on-close>
      <el-form label-width="126px" :model="bankForm">
        <el-form-item label="开户行及名称" required>
          <el-input v-model="bankForm.bankName" maxlength="100" placeholder="例如：招商银行研发专户" />
        </el-form-item>
        <el-form-item label="币种" required>
          <el-select v-model="bankForm.currency" :disabled="!!editingBankId" style="width:100%" @change="suggestBankCode">
            <el-option value="CNY" label="CNY 人民币" />
            <el-option value="USD" label="USD 美元" />
            <el-option value="EUR" label="EUR 欧元" />
            <el-option value="HKD" label="HKD 港元" />
          </el-select>
        </el-form-item>
        <el-form-item label="末级科目编码" required>
          <el-input v-model="bankForm.accountCode" :disabled="!!editingBankId" placeholder="1002 开头的 8 位纯数字" class="fin-mono" />
        </el-form-item>
        <el-form-item label="完整银行账号">
          <el-input v-model="bankForm.accountNo" maxlength="64" placeholder="账号仅显示首尾几位用于安全保护，并用于自动匹配银行对账单" />
        </el-form-item>
        <el-form-item label="银行流水格式" required>
          <el-select v-model="bankForm.parserFormat" style="width:100%">
            <el-option value="NJCB" label="南京银行格式" />
            <el-option value="CMBC" label="民生银行格式" />
            <el-option value="NBCB" label="宁波银行格式" />
            <el-option value="GENERIC" label="通用标准格式" />
          </el-select>
        </el-form-item>
        <el-form-item label="账户用途说明">
          <el-input v-model="bankForm.purpose" maxlength="120" placeholder="例如：专款结算、退税到账或代发工资" />
        </el-form-item>
        <el-form-item v-if="!editingBankId" label="期初原币余额">
          <el-input-number v-model="bankForm.openingBalance" :precision="2" :min="0" :controls="false" style="width:100%" />
        </el-form-item>
        <el-form-item v-if="!editingBankId && bankForm.currency !== 'CNY'" label="期初折算汇率">
          <el-input-number v-model="bankForm.openingRate" :precision="4" :min="0.0001" :step="0.01" :controls="false" style="width:100%" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="bankDlgVisible = false">取消</el-button>
        <el-button type="primary" :loading="savingBank" @click="submitBank">确认保存</el-button>
      </template>
    </el-dialog>

    <!-- 扩展下级明细科目弹窗 -->
    <el-dialog v-model="acctDlgVisible" title="新增下级明细科目" width="520px" destroy-on-close>
      <el-alert
        type="info"
        :closable="false"
        style="margin-bottom:14px"
        title="出口退税认证进项统一计入「222102 待抵扣进项税」核算；如后续开展进口业务，可在「22210101 进项税额」下新增「2221010102 进项税额-进口」。"
      />
      <el-form label-width="110px" :model="acctForm">
        <el-form-item label="上级科目编码" required>
          <el-input v-model="acctForm.parentCode" class="fin-mono" placeholder="如 22210101" />
        </el-form-item>
        <el-form-item label="新增科目编码" required>
          <el-input v-model="acctForm.code" class="fin-mono" placeholder="如 2221010102" />
        </el-form-item>
        <el-form-item label="科目名称" required>
          <el-input v-model="acctForm.name" maxlength="80" placeholder="如 进项税额-进口" />
        </el-form-item>
        <el-form-item label="科目类别" required>
          <el-select v-model="acctForm.category" style="width:100%">
            <el-option value="ASSET" label="资产" />
            <el-option value="LIABILITY" label="负债" />
            <el-option value="EQUITY" label="所有者权益" />
            <el-option value="PL" label="损益" />
          </el-select>
        </el-form-item>
        <el-form-item label="余额方向" required>
          <el-radio-group v-model="acctForm.normalDir">
            <el-radio value="DEBIT">借方</el-radio>
            <el-radio value="CREDIT">贷方</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="备注说明">
          <el-input v-model="acctForm.remark" maxlength="200" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="acctDlgVisible = false">取消</el-button>
        <el-button type="primary" :loading="savingAcct" @click="submitAccount">确认新增</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage } from 'element-plus';
import { FIN_ACCOUNT_CATEGORY_LABEL, UserRole } from '@i9/types';
import type {
  FinAccountCategory,
  FinAccountItem,
  FinBankAccountItem,
  FinBankParserFormat,
  FinNormalDir,
  FinOpeningBalanceItem,
} from '@i9/types';
import { financeSetupApi } from '@/api/finance';
import { useAuthStore } from '@/stores/auth';
import FinanceBankCardGrid from './components/FinanceBankCardGrid.vue';

const route = useRoute();
const auth = useAuthStore();
const canWrite = computed(() => auth.hasRole(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE));

const activeTab = ref<string>(String(route.query.tab || 'banks'));
const loading = ref(false);
const banks = ref<FinBankAccountItem[]>([]);
const accounts = ref<FinAccountItem[]>([]);
const catFilter = ref<'ALL' | FinAccountCategory>('ALL');
const acctKeyword = ref('');

const nowYm = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`;
const openPeriod = ref(nowYm);
const openingLocked = ref(false);
const openingDraft = ref<FinOpeningBalanceItem[]>([]);
const savingOpen = ref(false);

const fmt = (n: number) => Number(n ?? 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const catLabel = (c: FinAccountCategory) => FIN_ACCOUNT_CATEGORY_LABEL[c] ?? c;
const indentPx = (code: string) => `${Math.max(0, (code.length - 4) * 5)}px`;

const filteredAccounts = computed(() => {
  const kw = acctKeyword.value.trim().toLowerCase();
  return accounts.value.filter((a) => {
    if (catFilter.value !== 'ALL' && a.category !== catFilter.value) return false;
    if (!kw) return true;
    return a.code.toLowerCase().includes(kw) || a.name.toLowerCase().includes(kw);
  });
});

const openingDebitSum = computed(() => openingDraft.value.reduce((s, r) => s + Math.round(Number(r.debit ?? 0) * 100), 0) / 100);
const openingCreditSum = computed(() => openingDraft.value.reduce((s, r) => s + Math.round(Number(r.credit ?? 0) * 100), 0) / 100);
const openingBalanced = computed(() => Math.round(openingDebitSum.value * 100) === Math.round(openingCreditSum.value * 100));

function onTabChange(name: string | number) {
  const url = new URL(window.location.href);
  url.searchParams.set('tab', String(name));
  url.searchParams.delete('add');
  window.history.replaceState({}, '', url.toString());
}

function recalcFxRow(row: FinOpeningBalanceItem) {
  const rate = Number(row.open_rate || 7);
  if (Number(row.orig_debit) > 0) row.debit = Math.round(Number(row.orig_debit) * rate * 100) / 100;
}
function onFxSideChange(row: FinOpeningBalanceItem, side: 'D' | 'C') {
  const rate = Number(row.open_rate || 7);
  if (side === 'D') {
    row.orig_credit = 0;
    row.credit = 0;
    row.debit = Math.round(Number(row.orig_debit || 0) * rate * 100) / 100;
  }
}

async function loadOpening() {
  const res = await financeSetupApi.listOpeningBalances(openPeriod.value);
  openingLocked.value = res.locked;
  openingDraft.value = res.items;
}

async function loadAll() {
  loading.value = true;
  try {
    const [b, a] = await Promise.all([
      financeSetupApi.listBankAccounts(openPeriod.value),
      financeSetupApi.listAccounts(),
    ]);
    banks.value = b;
    accounts.value = a;
    await loadOpening();
  } finally {
    loading.value = false;
  }
}

async function saveOpening() {
  savingOpen.value = true;
  try {
    await financeSetupApi.saveOpeningBalances(
      openPeriod.value,
      openingDraft.value.map((r) => ({
        accountCode: r.account_code,
        bankAccountId: r.bank_account_id,
        counterpartyType: r.counterparty_type,
        counterpartyId: r.counterparty_id,
        counterpartyName: r.counterparty_name,
        currency: r.currency,
        origDebit: Number(r.orig_debit ?? 0),
        origCredit: Number(r.orig_credit ?? 0),
        openRate: r.open_rate != null ? Number(r.open_rate) : null,
        debit: Number(r.debit ?? 0),
        credit: Number(r.credit ?? 0),
      })),
    );
    ElMessage.success('期初余额已保存并校验借贷平衡');
    await loadAll();
  } finally {
    savingOpen.value = false;
  }
}

// 银行账户弹窗
const bankDlgVisible = ref(false);
const editingBankId = ref<number | null>(null);
const savingBank = ref(false);
const bankForm = reactive({
  accountCode: '',
  bankName: '',
  accountNo: '',
  currency: 'CNY',
  parserFormat: 'GENERIC' as FinBankParserFormat,
  purpose: '',
  openingBalance: 0,
  openingRate: 7,
});

function suggestBankCode(cur = bankForm.currency) {
  const existing = new Set(banks.value.map((x) => x.account_code));
  let n = cur === 'CNY' ? 10020109 : 10020206;
  while (existing.has(String(n))) n++;
  bankForm.accountCode = String(n);
}

function openBankDialog(row?: FinBankAccountItem) {
  if (row) {
    editingBankId.value = row.id;
    bankForm.accountCode = row.account_code;
    bankForm.bankName = row.bank_name;
    bankForm.accountNo = '';
    bankForm.currency = row.currency;
    bankForm.parserFormat = row.parser_format;
    bankForm.purpose = row.purpose ?? '';
  } else {
    editingBankId.value = null;
    bankForm.bankName = '';
    bankForm.accountNo = '';
    bankForm.currency = 'CNY';
    bankForm.parserFormat = 'GENERIC';
    bankForm.purpose = '';
    bankForm.openingBalance = 0;
    bankForm.openingRate = 7;
    suggestBankCode('CNY');
  }
  bankDlgVisible.value = true;
}

async function submitBank() {
  if (!bankForm.bankName.trim()) return ElMessage.warning('请填写开户行及账户名称');
  savingBank.value = true;
  try {
    if (editingBankId.value) {
      await financeSetupApi.updateBankAccount(editingBankId.value, {
        bankName: bankForm.bankName,
        ...(bankForm.accountNo ? { accountNo: bankForm.accountNo } : {}),
        parserFormat: bankForm.parserFormat,
        purpose: bankForm.purpose,
      });
      ElMessage.success('银行账户已更新');
    } else {
      await financeSetupApi.createBankAccount({ ...bankForm });
      ElMessage.success('已新增银行账户并同步创建末级科目');
    }
    bankDlgVisible.value = false;
    await loadAll();
  } finally {
    savingBank.value = false;
  }
}

// 扩展科目弹窗
const acctDlgVisible = ref(false);
const savingAcct = ref(false);
const acctForm = reactive({
  parentCode: '22210101',
  code: '2221010102',
  name: '进项税额-进口',
  category: 'LIABILITY' as FinAccountCategory,
  normalDir: 'DEBIT' as FinNormalDir,
  remark: '',
});

function openAccountDialog() {
  acctDlgVisible.value = true;
}

async function submitAccount() {
  if (!acctForm.code.trim() || !acctForm.name.trim()) return ElMessage.warning('请补齐科目编码与名称');
  savingAcct.value = true;
  try {
    await financeSetupApi.createAccount({ ...acctForm });
    ElMessage.success('下级科目已添加');
    acctDlgVisible.value = false;
    await loadAll();
  } finally {
    savingAcct.value = false;
  }
}

onMounted(async () => {
  await loadAll();
  if (route.query.add === '1' && canWrite.value) openBankDialog();
});
</script>
