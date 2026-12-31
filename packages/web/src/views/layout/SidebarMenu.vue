<template>
  <el-menu :router="true" aria-label="业务导航" :default-active="activeModule" @select="emit('select')" class="side-menu"
    :collapse="collapsed" :collapse-transition="false">
    <el-menu-item index="/dashboard"><el-icon><Odometer /></el-icon><template #title>工作台</template></el-menu-item>
    <el-sub-menu v-if="canMenu('factories') || canMenu('customers') || canMenu('company-profiles') || canMenu('dicts')" index="base">
      <template #title><el-icon><Setting /></el-icon><span>基础资料</span></template>
      <el-menu-item v-if="canMenu('factories')" index="/factories">工厂管理</el-menu-item>
      <el-menu-item v-if="canMenu('customers')" index="/customers">客户管理</el-menu-item>
      <el-menu-item v-if="canMenu('company-profiles')" index="/company-profiles">本司主体</el-menu-item>
      <el-menu-item v-if="canMenu('dicts')" index="/dicts">字典维护</el-menu-item>
    </el-sub-menu>
    <div v-if="!collapsed && hasBizMenu" class="menu-group-label">业务流程</div>
    <el-menu-item v-if="canMenu('samples')" index="/samples"><el-icon><Goods /></el-icon><template #title>样衣管理</template></el-menu-item>
    <el-menu-item v-if="canMenu('quotes')" index="/quotes"><el-icon><Document /></el-icon><template #title>客户报价</template></el-menu-item>
    <el-menu-item v-if="canMenu('orders')" index="/orders"><el-icon><List /></el-icon><template #title>订单管理</template></el-menu-item>
    <el-menu-item v-if="canMenu('contracts')" index="/contracts"><el-icon><Tickets /></el-icon><template #title>合同管理</template></el-menu-item>
    <el-menu-item v-if="canMenu('reconciliations')" index="/reconciliations"><el-icon><DataAnalysis /></el-icon><template #title>对账管理</template></el-menu-item>
    <div v-if="!collapsed && hasFinanceSection" class="menu-group-label">资金与核算</div>
    <el-menu-item v-if="canMenu('payments')" index="/payments"><el-icon><CreditCard /></el-icon><template #title>付款管理</template></el-menu-item>
    <el-menu-item v-if="canMenu('settlements')" index="/settlements"><el-icon><TrendCharts /></el-icon><template #title>结算清单</template></el-menu-item>
    <el-menu-item v-if="canMenu('export-invoices')" index="/export-invoices"><el-icon><Postcard /></el-icon><template #title>出口发票</template></el-menu-item>
    <el-menu-item v-if="canMenu('export-tax')" index="/export-tax"><el-icon><Coin /></el-icon><template #title>出口退税</template></el-menu-item>
    <el-sub-menu v-if="hasFinanceMenu" index="finance">
      <template #title><el-icon><Wallet /></el-icon><span>财务核算</span></template>
      <el-menu-item v-if="canMenu('finance-dashboard')" index="/finance/dashboard">财务工作台</el-menu-item>
      <el-menu-item v-if="canMenu('finance-bank')" index="/finance/bank">银行流水与出纳</el-menu-item>
      <el-menu-item v-if="canMenu('finance-invoice')" index="/finance/invoice">发票与抵扣</el-menu-item>
      <el-menu-item v-if="canMenu('finance-wage')" index="/finance/wage">工资与个税</el-menu-item>
      <el-menu-item v-if="canMenu('finance-reimburse')" index="/finance/reimburse">员工报销</el-menu-item>
      <el-menu-item v-if="canMenu('finance-voucher')" index="/finance/voucher">会计凭证</el-menu-item>
      <el-menu-item v-if="canMenu('finance-ledger')" index="/finance/ledger">会计账簿</el-menu-item>
      <el-menu-item v-if="canMenu('finance-close')" index="/finance/close">月末结账</el-menu-item>
      <el-menu-item v-if="canMenu('finance-report')" index="/finance/report">财务报表</el-menu-item>
      <el-menu-item v-if="canMenu('finance-setup')" index="/finance/setup">账套与科目</el-menu-item>
    </el-sub-menu>
    <div v-if="!collapsed && hasOpsSection" class="menu-group-label">分析与运维</div>
    <el-menu-item v-if="canMenu('reports')" index="/reports"><el-icon><PieChart /></el-icon><template #title>报表统计</template></el-menu-item>
    <el-menu-item v-if="canMenu('ai-tools')" index="/ai-tools"><el-icon><MagicStick /></el-icon><template #title>AI工具集</template></el-menu-item>
    <el-menu-item v-if="canMenu('feedbacks')" index="/feedbacks"><el-icon><ChatDotRound /></el-icon><template #title>反馈管理</template></el-menu-item>
    <el-menu-item v-if="canMenu('error-logs')" index="/error-logs"><el-icon><Warning /></el-icon><template #title>系统报错</template></el-menu-item>
    <el-menu-item v-if="canMenu('accounts')" index="/accounts"><el-icon><UserFilled /></el-icon><template #title>账号管理</template></el-menu-item>
  </el-menu>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { useAuthStore } from '@/stores/auth';

defineProps<{ collapsed?: boolean }>();
const emit = defineEmits<{ select: [] }>();
const route = useRoute();
const canMenu = useAuthStore().canMenu;
const hasBizMenu = computed(() => ['samples', 'quotes', 'orders', 'contracts', 'reconciliations'].some((k) => canMenu(k)));
const hasFinanceMenu = computed(() => [
  'finance-dashboard', 'finance-bank', 'finance-invoice', 'finance-wage', 'finance-reimburse',
  'finance-voucher', 'finance-ledger', 'finance-close', 'finance-report', 'finance-setup',
].some((k) => canMenu(k)));
const hasFinanceSection = computed(() => ['payments', 'settlements', 'export-invoices', 'export-tax'].some((k) => canMenu(k)) || hasFinanceMenu.value);
const hasOpsSection = computed(() => ['reports', 'ai-tools', 'feedbacks', 'error-logs', 'accounts'].some((k) => canMenu(k)));
const activeModule = computed(() => {
  if (route.name === 'PendingCompanyDocs') return '/dashboard';
  if (route.path.startsWith('/finance/')) return route.path;
  return '/' + route.path.split('/')[1];
});
</script>

<style scoped>
.side-menu { flex: 1; min-height: 0; border-right: none; overflow-y: auto; overflow-x: hidden; }
.side-menu::-webkit-scrollbar { width: 5px; }
.side-menu::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, .3); border-radius: 4px; }
.menu-group-label {
  padding: 10px 14px 4px;
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.08em;
  color: rgba(201, 211, 223, 0.62);
  user-select: none;
}
</style>
