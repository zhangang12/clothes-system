<template>
  <div class="fin-page">
    <div class="fin-head">
      <div class="fin-head-title">
        <h1>会计账簿</h1>
        <span class="fin-head-sub">五页签独立核算账簿，外币银行户与 112202 外销应收均按 14 列复币格式展示并支持导出 Excel</span>
      </div>
      <div class="fin-head-actions">
        <el-date-picker
          v-model="period"
          type="month"
          value-format="YYYY-MM"
          :clearable="false"
          style="width: 140px;"
          @change="loadActiveTab"
        />
        <el-radio-group v-model="fxRangeMode" size="small" @change="loadActiveTab">
          <el-radio-button value="YTD">本年连续（01月起）</el-radio-button>
          <el-radio-button value="MONTH">仅看当月</el-radio-button>
        </el-radio-group>
        <el-switch
          v-model="includeDraft"
          inline-prompt
          active-text="含草稿"
          inactive-text="仅记账"
          style="margin-right: 4px;"
          @change="loadActiveTab"
        />
        <el-button @click="loadActiveTab">刷新</el-button>
      </div>
    </div>

    <!-- 试算平衡状态栏 -->
    <div v-if="trialData" class="fin-balance-bar" :class="allBalanced ? 'is-ok' : 'is-err'">
      <div class="fin-balance-nums">
        <span>期初借贷：<b>{{ trialData.openingBalanced ? '平衡' : '不平衡' }}</b></span>
        <span>本期发生：<b>¥ {{ fmtAmt(trialData.totals.periodDebit) }} / ¥ {{ fmtAmt(trialData.totals.periodCredit) }}</b></span>
        <span>期末借贷：<b>{{ trialData.endingBalanced ? '平衡' : '不平衡' }}</b></span>
      </div>
      <el-tag size="small" :type="allBalanced ? 'success' : 'danger'">
        {{ includeDraft ? '试算预览（含未记账草稿）' : '正式账簿口径（含红冲抵销）' }}
      </el-tag>
    </div>

    <!-- 五页签导航（使用 history.replaceState 同步 URL，防止多页签栏重复打开） -->
    <div class="fin-ledger-tabs">
      <button
        v-for="t in tabs"
        :key="t.key"
        type="button"
        class="fin-ledger-tab"
        :class="{ active: activeTab === t.key }"
        @click="switchTab(t.key)"
      >
        {{ t.label }}
      </button>
    </div>

    <!-- 页签 1：科目余额表（含末级） -->
    <div v-if="activeTab === 'trial'" class="fin-panel" v-loading="loading">
      <div class="fin-panel-body">
        <div class="fin-filter-bar">
          <div class="fin-filter-group">
            <button
              v-for="cat in categoryPills"
              :key="cat.value"
              type="button"
              class="fin-pill"
              :class="{ active: tbCategory === cat.value }"
              @click="tbCategory = cat.value"
            >
              {{ cat.label }}
            </button>
          </div>
          <el-checkbox v-model="tbHideZero">隐藏零余额及零发生科目</el-checkbox>
        </div>

        <el-table :data="filteredTrialRows" border size="small" style="width: 100%;" max-height="620">
          <el-table-column label="科目编码" width="128">
            <template #default="{ row }">
              <span class="fin-mono" :style="{ fontWeight: row.is_leaf ? 400 : 700 }">{{ row.code }}</span>
            </template>
          </el-table-column>
          <el-table-column label="科目名称" min-width="210">
            <template #default="{ row }">
              <span :style="{ paddingLeft: row.level * 16 + 'px', fontWeight: row.is_leaf ? 400 : 700, color: row.is_leaf ? '#1F2937' : '#152A45' }">
                <el-button v-if="row.is_leaf" link type="primary" @click="jumpToLeaf(row.code)">{{ row.name }}</el-button>
                <span v-else>{{ row.name }}</span>
              </span>
              <el-tag v-if="row.currency_mode !== 'CNY' && row.is_leaf" size="small" type="warning" style="margin-left: 6px;">
                {{ row.currency_mode }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="期初借方" width="118" align="right"><template #default="{ row }">{{ fmtAmtOrBlank(row.openingDebit) }}</template></el-table-column>
          <el-table-column label="期初贷方" width="118" align="right"><template #default="{ row }">{{ fmtAmtOrBlank(row.openingCredit) }}</template></el-table-column>
          <el-table-column label="本期借方" width="118" align="right"><template #default="{ row }">{{ fmtAmtOrBlank(row.periodDebit) }}</template></el-table-column>
          <el-table-column label="本期贷方" width="118" align="right"><template #default="{ row }">{{ fmtAmtOrBlank(row.periodCredit) }}</template></el-table-column>
          <el-table-column label="本年累计借方" width="122" align="right"><template #default="{ row }">{{ fmtAmtOrBlank(row.ytdDebit) }}</template></el-table-column>
          <el-table-column label="本年累计贷方" width="122" align="right"><template #default="{ row }">{{ fmtAmtOrBlank(row.ytdCredit) }}</template></el-table-column>
          <el-table-column label="期末借方" width="118" align="right"><template #default="{ row }">{{ fmtAmtOrBlank(row.endingDebit) }}</template></el-table-column>
          <el-table-column label="期末贷方" width="118" align="right"><template #default="{ row }">{{ fmtAmtOrBlank(row.endingCredit) }}</template></el-table-column>
        </el-table>
      </div>
    </div>

    <!-- 页签 2：总账（一级 4 位汇总科目） -->
    <div v-else-if="activeTab === 'general'" class="fin-panel" v-loading="loading">
      <div class="fin-panel-body">
        <el-table :data="generalRows" border stripe size="small" style="width: 100%;">
          <el-table-column prop="code" label="一级编码" width="100" align="center" />
          <el-table-column prop="name" label="一级科目名称" min-width="180" />
          <el-table-column label="类别" width="100" align="center">
            <template #default="{ row }">{{ FIN_ACCOUNT_CATEGORY_LABEL[row.category as FinAccountCategory] }}</template>
          </el-table-column>
          <el-table-column prop="openingDir" label="期初方向" width="76" align="center" />
          <el-table-column label="期初余额" width="130" align="right"><template #default="{ row }">{{ fmtAmt(row.openingBalance) }}</template></el-table-column>
          <el-table-column label="本期借方" width="130" align="right"><template #default="{ row }">{{ fmtAmtOrBlank(row.periodDebit) }}</template></el-table-column>
          <el-table-column label="本期贷方" width="130" align="right"><template #default="{ row }">{{ fmtAmtOrBlank(row.periodCredit) }}</template></el-table-column>
          <el-table-column label="本年累计借方" width="132" align="right"><template #default="{ row }">{{ fmtAmtOrBlank(row.ytdDebit) }}</template></el-table-column>
          <el-table-column label="本年累计贷方" width="132" align="right"><template #default="{ row }">{{ fmtAmtOrBlank(row.ytdCredit) }}</template></el-table-column>
          <el-table-column prop="endingDir" label="期末方向" width="76" align="center" />
          <el-table-column label="期末余额" width="130" align="right"><template #default="{ row }"><b>{{ fmtAmt(row.endingBalance) }}</b></template></el-table-column>
        </el-table>
      </div>
    </div>

    <!-- 页签 3：银行分户明细账（各账户独立成册，外币户 14 列复币格式） -->
    <div v-else-if="activeTab === 'banks'" v-loading="loading">
      <div class="fin-filter-bar">
        <div class="fin-filter-group">
          <el-select v-model="selectedBankFilter" placeholder="全部银行账户" clearable style="width: 260px;" @change="loadBanks">
            <el-option
              v-for="bk in allBanksList"
              :key="bk.id"
              :label="`${bk.account_code} · ${bk.bank_name}（${bk.currency}）`"
              :value="bk.id"
            />
          </el-select>
        </div>
      </div>

      <el-empty v-if="bankBooks.length === 0" description="暂无银行分户账簿数据" />
      <div v-for="book in bankBooks" :key="book.bankAccountId" class="fin-book-card">
        <div class="fin-book-hd" :class="{ 'is-fx': book.isFx }">
          <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
            <b style="font-size: 15px; color: #152A45;">{{ book.bankName }}</b>
            <span class="fin-mono" style="font-size: 12px; color: #64748B;">{{ book.accountCode }}</span>
            <el-tag size="small" :type="book.isFx ? 'warning' : 'info'">{{ book.currency }}</el-tag>
          </div>
          <div class="fin-book-metrics">
            <span>期初：<b>{{ book.openingDir }} ¥ {{ fmtAmt(book.openingBalance) }}</b></span>
            <span>期末：<b>{{ book.endingDir }} ¥ {{ fmtAmt(book.endingBalance) }}</b></span>
            <el-button
              v-if="book.isFx"
              size="small"
              type="primary"
              plain
              :loading="exportingKey === `bank-${book.bankAccountId}`"
              @click="downloadFx('bank', { bankAccountId: book.bankAccountId, accountCode: book.accountCode })"
            >
              导出复币明细账 (.xlsx)
            </el-button>
          </div>
        </div>
        <div class="fin-book-body">
          <FxLedgerTable v-if="book.isFx && book.fxLedger" :data="book.fxLedger" @open-voucher="openVoucher" />
          <el-table v-else :data="book.cnyRows || []" border size="small" empty-text="本期无已记账银行分录">
            <el-table-column prop="date" label="日期" width="104" align="center" />
            <el-table-column label="凭证号" width="96" align="center">
              <template #default="{ row }">
                <el-button link type="primary" class="fin-mono" @click="openVoucher(row.voucherId)">{{ row.voucherNo }}</el-button>
              </template>
            </el-table-column>
            <el-table-column prop="summary" label="摘要" min-width="220" />
            <el-table-column prop="counterpartyName" label="往来单位" min-width="150">
              <template #default="{ row }">{{ row.counterpartyName || '—' }}</template>
            </el-table-column>
            <el-table-column label="借方" width="128" align="right"><template #default="{ row }">{{ fmtAmtOrBlank(row.debit) }}</template></el-table-column>
            <el-table-column label="贷方" width="128" align="right"><template #default="{ row }">{{ fmtAmtOrBlank(row.credit) }}</template></el-table-column>
            <el-table-column prop="balanceDir" label="方向" width="58" align="center" />
            <el-table-column label="余额" width="130" align="right"><template #default="{ row }">{{ fmtAmt(row.balance) }}</template></el-table-column>
          </el-table>
        </div>
      </div>
    </div>

    <!-- 页签 4：往来单位明细账（独立账卡，112202 走 14 列复币格式） -->
    <div v-else-if="activeTab === 'parties'" v-loading="loading">
      <div class="fin-filter-bar">
        <div class="fin-filter-group">
          <el-select v-model="partyAccountFilter" placeholder="全部往来科目" clearable style="width: 190px;" @change="loadParties">
            <el-option label="112201 内销应收" value="112201" />
            <el-option label="112202 外销应收（USD）" value="112202" />
            <el-option label="220201 材料应付" value="220201" />
            <el-option label="220202 包装应付" value="220202" />
            <el-option label="112301 供应商预付" value="112301" />
          </el-select>
          <el-input v-model="partyKeyword" placeholder="搜索客户或供应商名称" clearable style="width: 220px;" @keyup.enter="loadParties" @clear="loadParties" />
          <el-button @click="loadParties">查询</el-button>
        </div>
      </div>

      <el-empty v-if="partyBooks.length === 0" description="暂无往来单位明细账记录，录入含往来单位的凭证后自动分户成册" />
      <div
        v-for="book in partyBooks"
        :key="`${book.accountCode}-${book.counterpartyType}-${book.counterpartyName}`"
        class="fin-book-card"
      >
        <div class="fin-book-hd" :class="{ 'is-fx': book.isFx }">
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
            <b style="font-size: 15px; color: #152A45;">{{ book.counterpartyName }}</b>
            <el-tag size="small" effect="plain">{{ book.accountCode }} {{ book.accountName }}</el-tag>
            <el-tag v-if="book.isFx" size="small" type="warning">{{ book.currency }}</el-tag>
          </div>
          <div class="fin-book-metrics">
            <span>期初：<b>{{ book.openingDir }} ¥ {{ fmtAmt(book.openingBalance) }}</b></span>
            <span>期末：<b>{{ book.endingDir }} ¥ {{ fmtAmt(book.endingBalance) }}</b></span>
            <el-button
              v-if="book.isFx"
              size="small"
              type="primary"
              plain
              :loading="exportingKey === `party-${book.accountCode}-${book.counterpartyName}`"
              @click="downloadFx('party', { accountCode: book.accountCode, counterpartyType: book.counterpartyType, counterpartyId: book.counterpartyId, counterpartyName: book.counterpartyName })"
            >
              导出复币明细账 (.xlsx)
            </el-button>
          </div>
        </div>
        <div class="fin-book-body">
          <FxLedgerTable v-if="book.isFx && book.fxLedger" :data="book.fxLedger" @open-voucher="openVoucher" />
          <el-table v-else :data="book.cnyRows || []" border size="small" empty-text="本期无往来发生额">
            <el-table-column prop="date" label="日期" width="104" align="center" />
            <el-table-column label="凭证号" width="96" align="center">
              <template #default="{ row }">
                <el-button link type="primary" class="fin-mono" @click="openVoucher(row.voucherId)">{{ row.voucherNo }}</el-button>
              </template>
            </el-table-column>
            <el-table-column prop="summary" label="摘要" min-width="240" />
            <el-table-column label="借方" width="130" align="right"><template #default="{ row }">{{ fmtAmtOrBlank(row.debit) }}</template></el-table-column>
            <el-table-column label="贷方" width="130" align="right"><template #default="{ row }">{{ fmtAmtOrBlank(row.credit) }}</template></el-table-column>
            <el-table-column prop="balanceDir" label="方向" width="58" align="center" />
            <el-table-column label="余额" width="132" align="right"><template #default="{ row }">{{ fmtAmt(row.balance) }}</template></el-table-column>
          </el-table>
        </div>
      </div>
    </div>

    <!-- 页签 5：末级明细账 -->
    <div v-else-if="activeTab === 'leaf'" v-loading="loading">
      <div class="fin-filter-bar">
        <div class="fin-filter-group">
          <el-select v-model="selectedLeafCode" filterable style="width: 300px;" placeholder="选择任意末级会计科目" @change="loadLeaf">
            <el-option
              v-for="a in leafAccounts"
              :key="a.code"
              :label="`${a.code} ${a.name}${a.currency_mode !== 'CNY' ? `（${a.currency_mode}）` : ''}`"
              :value="a.code"
            />
          </el-select>
        </div>
        <el-button
          v-if="leafBook?.isFx"
          type="primary"
          plain
          :loading="exportingKey === `leaf-${leafBook.accountCode}`"
          @click="downloadFx('leaf', { accountCode: leafBook.accountCode })"
        >
          导出复币明细账 (.xlsx)
        </el-button>
      </div>

      <div v-if="leafBook" class="fin-book-card">
        <div class="fin-book-hd" :class="{ 'is-fx': leafBook.isFx }">
          <div style="display: flex; align-items: center; gap: 10px;">
            <b style="font-size: 15px; color: #152A45;">{{ leafBook.accountCode }} {{ leafBook.accountName }}</b>
            <el-tag size="small" :type="leafBook.isFx ? 'warning' : 'info'">{{ leafBook.currency }}</el-tag>
          </div>
          <div class="fin-book-metrics">
            <span>期初：<b>{{ leafBook.openingDir }} ¥ {{ fmtAmt(leafBook.openingBalance) }}</b></span>
            <span>本期借：<b>¥ {{ fmtAmt(leafBook.periodDebit) }}</b></span>
            <span>本期贷：<b>¥ {{ fmtAmt(leafBook.periodCredit) }}</b></span>
            <span>期末：<b>{{ leafBook.endingDir }} ¥ {{ fmtAmt(leafBook.endingBalance) }}</b></span>
          </div>
        </div>
        <div class="fin-book-body">
          <FxLedgerTable v-if="leafBook.isFx && leafBook.fxLedger" :data="leafBook.fxLedger" @open-voucher="openVoucher" />
          <el-table v-else :data="leafBook.cnyRows || []" border size="small" empty-text="本期无已记账明细分录">
            <el-table-column prop="date" label="日期" width="104" align="center" />
            <el-table-column label="凭证号" width="96" align="center">
              <template #default="{ row }">
                <el-button link type="primary" class="fin-mono" @click="openVoucher(row.voucherId)">{{ row.voucherNo }}</el-button>
              </template>
            </el-table-column>
            <el-table-column prop="summary" label="摘要" min-width="240" />
            <el-table-column prop="counterpartyName" label="往来单位" min-width="150">
              <template #default="{ row }">{{ row.counterpartyName || '—' }}</template>
            </el-table-column>
            <el-table-column label="借方" width="130" align="right"><template #default="{ row }">{{ fmtAmtOrBlank(row.debit) }}</template></el-table-column>
            <el-table-column label="贷方" width="130" align="right"><template #default="{ row }">{{ fmtAmtOrBlank(row.credit) }}</template></el-table-column>
            <el-table-column prop="balanceDir" label="方向" width="58" align="center" />
            <el-table-column label="余额" width="132" align="right"><template #default="{ row }">{{ fmtAmt(row.balance) }}</template></el-table-column>
          </el-table>
        </div>
      </div>
    </div>

    <!-- 底部独立业务规则说明区 -->
    <div class="fin-rules-divider">业务规则与核算口径说明</div>
    <div class="fin-rules-zone">
      <div class="fin-rules-hd" @click="showRules = !showRules">
        <h2>五页签账簿口径与 14 列复币外币明细账说明</h2>
        <span style="font-size: 12.5px; color: #64748B;">{{ showRules ? '收起说明' : '展开说明' }}</span>
      </div>
      <div v-show="showRules" class="fin-rules-grid">
        <div class="fin-rule-card">
          <h3>红字冲销口径一致性</h3>
          <p>正式账簿同时汇总已记账凭证与已红冲原凭证，并连同对应的负数红字冲销凭证一并列入明细账，完整保留审计轨迹且期末余额准确抵销。</p>
        </div>
        <div class="fin-rule-card ok">
          <h3>14 列复币式外币明细账汇率</h3>
          <p>美元等外币账户及 112202 外销应收按标准 A～N 十四列合并表头展示，逐行结余汇率、本期合计汇率及本年累计汇率均按加权平均法计算并保留四位小数。</p>
        </div>
        <div class="fin-rule-card">
          <h3>分户独立成册与 Excel 导出</h3>
          <p>银行分户与往来单位均按独立账卡展示，所有外币账卡均可直接导出标准 14 列合并表头 .xlsx 工作簿，用于线下复核、审计备查与归档。</p>
        </div>
      </div>
    </div>

    <PaperVoucherDialog v-model="paperVisible" :voucher-id="paperVoucherId" @changed="loadActiveTab" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage } from 'element-plus';
import {
  FIN_ACCOUNT_CATEGORY_LABEL,
  type FinAccountCategory,
  type FinAccountItem,
  type FinBankAccountItem,
  type FinBankLedgerBook,
  type FinGeneralLedgerRow,
  type FinLeafLedgerBook,
  type FinPartyLedgerBook,
  type FinTrialBalanceResult,
  type FxLedgerRangeMode,
} from '@i9/types';
import { financeLedgerApi, financeSetupApi } from '@/api/finance';
import { resolveFinancePeriod } from '@/utils/financePeriod';
import FxLedgerTable from './components/FxLedgerTable.vue';
import PaperVoucherDialog from './components/PaperVoucherDialog.vue';

type TabKey = 'trial' | 'general' | 'banks' | 'parties' | 'leaf';

const route = useRoute();
const tabs: Array<{ key: TabKey; label: string }> = [
  { key: 'trial', label: '科目余额表（含末级）' },
  { key: 'general', label: '总账' },
  { key: 'banks', label: '银行分户明细账' },
  { key: 'parties', label: '往来单位明细账' },
  { key: 'leaf', label: '末级明细账' },
];

const initialTab = (['trial', 'general', 'banks', 'parties', 'leaf'].includes(String(route.query.tab))
  ? String(route.query.tab)
  : 'trial') as TabKey;

const activeTab = ref<TabKey>(initialTab);
const period = ref(resolveFinancePeriod(route.query.period));
const fxRangeMode = ref<FxLedgerRangeMode>('YTD');
const includeDraft = ref(false);
const loading = ref(false);
const showRules = ref(false);
const exportingKey = ref('');

const trialData = ref<FinTrialBalanceResult | null>(null);
const generalRows = ref<FinGeneralLedgerRow[]>([]);
const bankBooks = ref<FinBankLedgerBook[]>([]);
const partyBooks = ref<FinPartyLedgerBook[]>([]);
const leafBook = ref<FinLeafLedgerBook | null>(null);

const allAccounts = ref<FinAccountItem[]>([]);
const allBanksList = ref<FinBankAccountItem[]>([]);
const leafAccounts = computed(() => allAccounts.value.filter((a) => a.is_leaf === 1));

const tbCategory = ref('');
const tbHideZero = ref(false);
const selectedBankFilter = ref<number | undefined>(undefined);
const partyAccountFilter = ref('');
const partyKeyword = ref('');
const selectedLeafCode = ref('222102');

const categoryPills = [
  { label: '全部类别', value: '' },
  { label: '资产', value: 'ASSET' },
  { label: '负债', value: 'LIABILITY' },
  { label: '所有者权益', value: 'EQUITY' },
  { label: '损益', value: 'PL' },
];

const allBalanced = computed(() =>
  Boolean(trialData.value?.openingBalanced && trialData.value?.periodBalanced && trialData.value?.endingBalanced),
);

const filteredTrialRows = computed(() => {
  const rows = trialData.value?.rows ?? [];
  return rows.filter((r) => {
    if (tbCategory.value && r.category !== tbCategory.value) return false;
    if (tbHideZero.value) {
      const sum = Math.abs(r.openingDebit) + Math.abs(r.openingCredit) + Math.abs(r.periodDebit) + Math.abs(r.periodCredit) + Math.abs(r.endingDebit) + Math.abs(r.endingCredit);
      if (sum === 0) return false;
    }
    return true;
  });
});

function fmtAmt(v: number | null | undefined): string {
  return Number(v ?? 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtAmtOrBlank(v: number | null | undefined): string {
  const n = Number(v ?? 0);
  if (n === 0) return '';
  return fmtAmt(n);
}

function syncUrlTab(tab: TabKey) {
  const url = new URL(window.location.href);
  url.searchParams.set('tab', tab);
  window.history.replaceState(window.history.state, '', url.pathname + url.search);
}

function switchTab(tab: TabKey) {
  activeTab.value = tab;
  syncUrlTab(tab);
  loadActiveTab();
}

function jumpToLeaf(code: string) {
  selectedLeafCode.value = code;
  switchTab('leaf');
}

async function loadTrial() {
  trialData.value = await financeLedgerApi.trialBalance(period.value, includeDraft.value);
}
async function loadGeneral() {
  generalRows.value = await financeLedgerApi.general(period.value, includeDraft.value);
}
async function loadBanks() {
  bankBooks.value = await financeLedgerApi.banks(period.value, selectedBankFilter.value, includeDraft.value, fxRangeMode.value);
}
async function loadParties() {
  partyBooks.value = await financeLedgerApi.parties({
    period: period.value,
    accountCode: partyAccountFilter.value || undefined,
    keyword: partyKeyword.value || undefined,
    includeDraft: includeDraft.value,
    rangeMode: fxRangeMode.value,
  });
}
async function loadLeaf() {
  if (!selectedLeafCode.value) return;
  leafBook.value = await financeLedgerApi.leaf(period.value, selectedLeafCode.value, includeDraft.value, fxRangeMode.value);
}

async function loadActiveTab() {
  loading.value = true;
  try {
    await loadTrial();
    if (activeTab.value === 'general') await loadGeneral();
    else if (activeTab.value === 'banks') await loadBanks();
    else if (activeTab.value === 'parties') await loadParties();
    else if (activeTab.value === 'leaf') await loadLeaf();
  } finally {
    loading.value = false;
  }
}

async function downloadFx(
  kind: 'bank' | 'party' | 'leaf',
  opts: {
    bankAccountId?: number;
    accountCode?: string;
    counterpartyType?: string;
    counterpartyId?: number | null;
    counterpartyName?: string;
  },
) {
  const key = kind === 'bank'
    ? `bank-${opts.bankAccountId}`
    : kind === 'party'
      ? `party-${opts.accountCode}-${opts.counterpartyName}`
      : `leaf-${opts.accountCode}`;
  exportingKey.value = key;
  try {
    const { blob, filename } = await financeLedgerApi.exportFxXlsx({
      period: period.value,
      kind,
      ...opts,
      includeDraft: includeDraft.value,
      rangeMode: fxRangeMode.value,
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    ElMessage.success(`已导出 ${filename}`);
  } catch (e: any) {
    ElMessage.error(e?.message || '导出复币明细账失败');
  } finally {
    exportingKey.value = '';
  }
}

// 纸质凭证弹窗
const paperVisible = ref(false);
const paperVoucherId = ref<number | null>(null);
function openVoucher(id: number) {
  paperVoucherId.value = id;
  paperVisible.value = true;
}

onMounted(async () => {
  await Promise.all([
    financeSetupApi.listAccounts().then((r) => {
      allAccounts.value = r;
      if (!r.some((a) => a.code === selectedLeafCode.value && a.is_leaf === 1)) {
        const first = r.find((a) => a.is_leaf === 1);
        if (first) selectedLeafCode.value = first.code;
      }
    }).catch(() => undefined),
    financeSetupApi.listBankAccounts(period.value).then((r) => { allBanksList.value = r; }).catch(() => undefined),
  ]);
  await loadActiveTab();
});
</script>
