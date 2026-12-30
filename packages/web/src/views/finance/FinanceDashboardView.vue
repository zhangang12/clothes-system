<template>
  <div v-loading="loading" class="fin-page">
    <div class="fin-head">
      <div class="fin-head-title">
        <h1>财务工作台</h1>
        <span v-if="overview" class="fin-head-sub">
          {{ overview.companyName }} · 会计期间 {{ overview.period }}
        </span>
      </div>
      <div class="fin-head-actions">
        <el-date-picker
          v-model="period"
          type="month"
          value-format="YYYY-MM"
          :clearable="false"
          style="width: 140px;"
          @change="load"
        />
        <el-button @click="load">刷新总览</el-button>
        <el-button v-if="canSetup" type="primary" @click="go('/finance/setup')">账套与科目</el-button>
        <el-button v-if="canSetup" type="warning" @click="go('/finance/setup?tab=banks')">新增银行账户</el-button>
      </div>
    </div>

    <FinanceHeroGuide
      v-if="overview"
      :company-name="overview.companyName"
      :period="overview.period"
      :title="heroTitle"
      :description="heroDesc"
      :steps="overview.steps"
      @navigate="go"
    >
      <template #actions>
        <el-button
          v-if="canSetup"
          type="warning"
          size="large"
          @click="go('/finance/setup')"
        >
          {{ overview.openingBalanced ? '管理账套与银行账户' : '先核对期初余额' }}
        </el-button>
      </template>
    </FinanceHeroGuide>

    <FinanceKpiGrid :items="kpiItems" @navigate="go" />

    <section class="fin-panel">
      <div class="fin-panel-hd">
        <div class="fin-panel-title">
          <span>常用办理入口</span>
          <el-tag size="small" type="info" effect="plain">期间 {{ period }}</el-tag>
        </div>
      </div>
      <div class="fin-panel-body">
        <div class="fin-quick-grid">
          <button
            v-for="q in quickLinks"
            :key="q.path"
            type="button"
            class="fin-quick-item"
            @click="go(q.path)"
          >
            <div class="fin-quick-title">{{ q.title }}</div>
            <div class="fin-quick-desc">{{ q.desc }}</div>
          </button>
        </div>
      </div>
    </section>

    <section v-if="overview" class="fin-panel">
      <div class="fin-panel-hd">
        <div class="fin-panel-title">
          <span>银行资金账户</span>
          <el-tag size="small" type="info" effect="plain">{{ overview.bankAccountCount }} 个账户</el-tag>
        </div>
        <div class="fin-head-actions">
          <el-button v-if="canSetup" link type="primary" @click="go('/finance/setup?tab=banks')">
            维护与扩展账户 →
          </el-button>
        </div>
      </div>
      <div class="fin-panel-body">
        <FinanceBankCardGrid
          :accounts="overview.bankAccounts"
          :editable="canSetup"
          clickable
          @add="goAddBank"
          @edit="go('/finance/setup?tab=banks')"
          @select="go('/finance/bank')"
        />
      </div>
    </section>

    <div class="fin-rules-divider">下方为独立业务规则说明区（与上方操作界面分区展示）</div>
    <section class="fin-rules-zone">
      <div class="fin-rules-hd" @click="rulesOpen = !rulesOpen">
        <h2>本模块已确认财务核算口径（Q-01～Q-19 及最新复核批注）</h2>
        <el-button link type="primary">{{ rulesOpen ? '收起说明' : '展开说明' }}</el-button>
      </div>
      <div v-show="rulesOpen" class="fin-rules-grid">
        <article class="fin-rule-card ok">
          <h3>达泰现行末级科目与零新增 122105</h3>
          <p>以《达2610发生额及余额表》4-2-2-2 纯数字编码为唯一基准。出口退税与待勾选采购进项统一记入 222102 待抵扣进项税，借方余额即为未退税余额，不增设 122105。</p>
        </article>
        <article class="fin-rule-card">
          <h3>进项抵扣三类确认与 22 列勾选表</h3>
          <p>取得发票导入后按报销付款月、一年内银行流水往来名称、系统供应商名称归类拟勾选，导出 sheet1（22 列）至税务局勾选，再回导《用途确认信息》生成认证转出与报销拆税凭证。</p>
        </article>
        <article class="fin-rule-card">
          <h3>薪酬四步倒序与 14 列复币明细账</h3>
          <p>工资按固定工资维护、出纳确认、先按实付记账（记-006）、银行社保医疗与公积金扣款核对后结算（记-005）顺序办理；外币银行与往来账簿统一采用 14 列复币式明细分类账。</p>
        </article>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { UserRole } from '@i9/types';
import type { FinDashboardOverview } from '@i9/types';
import { financeSetupApi } from '@/api/finance';
import { useAuthStore } from '@/stores/auth';
import { resolveFinancePeriod, withFinancePeriod } from '@/utils/financePeriod';
import FinanceHeroGuide from './components/FinanceHeroGuide.vue';
import FinanceKpiGrid from './components/FinanceKpiGrid.vue';
import type { FinKpiCardItem } from './components/FinanceKpiGrid.vue';
import FinanceBankCardGrid from './components/FinanceBankCardGrid.vue';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const loading = ref(false);
const rulesOpen = ref(false);
const period = ref(resolveFinancePeriod(route.query.period));
const overview = ref<FinDashboardOverview | null>(null);

const canSetup = computed(() =>
  auth.canMenu('finance-setup') && auth.hasRole(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE),
);

const quickLinks = computed(() => [
  { path: '/finance/bank', title: '银行流水与出纳', desc: '导入三行对账单并推送核销' },
  { path: '/finance/invoice', title: '发票与三类抵扣', desc: '整票去重与 22 列勾选导出' },
  { path: '/finance/wage', title: '工资与个税', desc: '先发记-006 再核平结算记-005' },
  { path: '/finance/reimburse', title: '员工报销', desc: '个人上传原件四重查重' },
  { path: '/finance/voucher', title: '会计凭证', desc: '审核记账、纸质打印与红冲' },
  { path: '/finance/ledger', title: '会计账簿', desc: '五页签账簿与 14 列复币导出' },
  { path: '/finance/close', title: '月末结账', desc: '六项核查、结转与 Q-10 重开' },
  { path: '/finance/report', title: '财务报表', desc: '四大勾稽校验与税局 6 表导出' },
]);

const fmtMoney = (n: number) => `¥ ${Number(n ?? 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const heroTitle = computed(() => {
  if (!overview.value) return '财务核算工作台';
  if (overview.value.periodStatus === 'CLOSED') return `${overview.value.period} 账期已结账`;
  if (!overview.value.openingBalanced) return '期初余额尚不平衡，请先核对建账数据';
  return '财务底座已就绪，可按六步核算顺序推进';
});

const heroDesc = computed(() => {
  if (!overview.value) return '';
  return `当前已启用 ${overview.value.leafAccountCount} 个达泰末级会计科目与 ${overview.value.bankAccountCount} 个银行账户；所有业务数据按本司主体独立隔离。`;
});

const kpiItems = computed<FinKpiCardItem[]>(() => {
  const o = overview.value;
  if (!o) return [];
  return [
    {
      label: '银行期初/账面资金（本位币）',
      value: fmtMoney(o.bankTotalCny),
      sub: `共 ${o.bankAccountCount} 户（支持随时扩展新账户）`,
      badge: `${o.bankAccountCount} 户`,
      tagType: 'info',
      route: canSetup.value ? '/finance/setup?tab=banks' : undefined,
    },
    {
      label: '启用会计科目',
      value: `${o.leafAccountCount} 末级`,
      sub: `总计 ${o.accountCount} 个科目（不含 122105）`,
      badge: '达泰编码',
      tagType: 'success',
      tone: 'ok',
      route: canSetup.value ? '/finance/setup?tab=accounts' : undefined,
    },
    {
      label: '期初试算平衡状态',
      value: o.openingBalanced ? '借贷平衡' : '待核差额',
      sub: `借 ${fmtMoney(o.openingDebitTotal)} / 贷 ${fmtMoney(o.openingCreditTotal)}`,
      badge: o.openingLocked ? '已锁定' : o.openingBalanced ? '通过' : '不平',
      tagType: o.openingBalanced ? 'success' : 'danger',
      tone: o.openingBalanced ? 'ok' : 'warn',
      route: canSetup.value ? '/finance/setup?tab=opening' : undefined,
    },
    {
      label: '待处理财务事项',
      value: `${o.pendingCounts.bankUnmatched + o.pendingCounts.voucherDrafts + o.pendingCounts.reimbPending} 项`,
      sub: `流水 ${o.pendingCounts.bankUnmatched} · 凭证草稿 ${o.pendingCounts.voucherDrafts} · 报销 ${o.pendingCounts.reimbPending}`,
      badge: o.periodStatus === 'CLOSED' ? '已结账' : '进行中',
      tagType: o.periodStatus === 'CLOSED' ? 'success' : 'warning',
      tone: o.pendingCounts.bankUnmatched > 0 ? 'rust' : 'default',
      route: o.pendingCounts.bankUnmatched > 0
        ? '/finance/bank'
        : o.pendingCounts.voucherDrafts > 0
          ? '/finance/voucher'
          : o.pendingCounts.reimbPending > 0
            ? '/finance/reimburse'
            : '/finance/close',
    },
  ];
});

function go(path: string) {
  router.push(withFinancePeriod(path, period.value));
}

function goAddBank() {
  router.push({ path: '/finance/setup', query: { tab: 'banks', add: '1', period: period.value } });
}

async function load() {
  loading.value = true;
  try {
    overview.value = await financeSetupApi.overview(period.value);
  } finally {
    loading.value = false;
  }
}

onMounted(load);
</script>
