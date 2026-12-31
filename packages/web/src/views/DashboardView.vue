<template>
  <div class="dashboard">
    <div class="hero">
      <div>
        <h1 class="hello">{{ greeting }}，{{ auth.realName || '用户' }}</h1>
        <div class="sub">{{ today }}</div>
      </div>
      <div class="quick">
        <el-button v-if="canEdit && auth.canMenu('samples')" type="primary" :icon="Plus" @click="go('SampleCreate')">新建样衣</el-button>
        <el-button v-if="canEdit && auth.canMenu('quotes')" :icon="Plus" @click="go('QuoteCreate')">新建报价</el-button>
        <el-button v-if="canEdit && auth.canMenu('orders')" :icon="Plus" @click="go('OrderCreate')">新建订单</el-button>
        <el-button :icon="Refresh" :loading="loading" @click="loadAll">刷新</el-button>
      </div>
    </div>

    <!-- 待处理 -->
    <h2 v-if="visibleTodos.length || canClassify" class="section-title">待处理事项</h2>
    <div v-if="visibleTodos.length || canClassify" class="todo-grid" :aria-busy="loading">
      <button type="button" v-for="t in visibleTodos" :key="t.label" class="todo-card" :class="{ clear: t.count === 0, 'is-loading': loading }" @click="goPath(t.route)">
        <span v-if="loading" class="sk-num" aria-hidden="true" />
        <el-icon v-else-if="t.count === 0" class="todo-ok"><CircleCheck /></el-icon>
        <span v-else-if="t.count != null" class="todo-num">{{ t.count }}</span>
        <span class="todo-label">
          {{ t.label }}
          <small v-if="!loading && t.count === 0" class="todo-clear-txt">已清</small>
          <small v-else-if="!loading && t.count == null" class="count-unavailable">暂不可用</small>
        </span>
        <el-icon class="todo-arrow"><ArrowRight /></el-icon>
      </button>
      <button v-if="canClassify" type="button" class="todo-card history-card" @click="go('PendingCompanyDocs')">
        <span><strong>历史单据待归类</strong><small>两家公司共用</small></span>
        <el-icon class="todo-arrow"><ArrowRight /></el-icon>
      </button>
    </div>

    <!-- 单据统计 -->
    <h2 v-if="visibleStats.length" class="section-title">单据统计</h2>
    <div v-if="visibleStats.length" class="stat-grid" :aria-busy="loading">
      <button type="button" v-for="s in visibleStats" :key="s.route" class="stat-card" :style="{ '--accent': s.color }" @click="goPath(s.route)">
        <span class="stat-icon"><el-icon :size="22"><component :is="s.icon" /></el-icon></span>
        <span class="stat-body">
          <span class="stat-label">{{ s.label }}</span>
          <span v-if="loading" class="sk-stat" aria-hidden="true" />
          <span v-else-if="s.count != null" class="stat-num">{{ s.count }}</span>
          <span v-else class="count-unavailable">暂不可用</span>
        </span>
        <el-icon class="stat-arrow"><ArrowRight /></el-icon>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, computed, onMounted, markRaw } from 'vue';
import { useRouter } from 'vue-router';
import {
  Plus, Refresh, ArrowRight, CircleCheck, Setting, Avatar, Goods, Document, List, Tickets, DataAnalysis, CreditCard, TrendCharts,
} from '@element-plus/icons-vue';
import { useAuthStore } from '@/stores/auth';
import { UserRole } from '@i9/types';
import { classificationOptions } from '@/api/companyScope';
import { factoryApi } from '@/api/factory';
import { customerApi } from '@/api/customer';
import { sampleApi } from '@/api/sample';
import { quoteApi } from '@/api/quote';
import { orderApi } from '@/api/order';
import { contractApi } from '@/api/contract';
import { reconciliationApi } from '@/api/reconciliation';
import { paymentRequestApi } from '@/api/payment';
import { settlementApi } from '@/api/settlement';

const router = useRouter();
const auth = useAuthStore();
const canEdit = computed(() => auth.hasRole(UserRole.ADMIN) || auth.hasRole(UserRole.BUSINESS));
const loading = ref(true);
const canClassify = computed(() => classificationOptions.some(([, entry]) => auth.canMenu(entry.menu)));

// 按时段问候 + 今天的日期，让工作台像「今天的台面」而不是静态门牌
const hour = new Date().getHours();
const greeting = hour < 6 ? '凌晨好' : hour < 9 ? '早上好' : hour < 12 ? '上午好' : hour < 14 ? '中午好' : hour < 18 ? '下午好' : '晚上好';
const today = new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' });

// menu：该卡片对应的菜单键。后端只读接口已挂 @MenuAccess（payments/settlements/factories/
// contracts/reconciliations/reports），**没有这个菜单的账号调了必 403**——而 axios 拦截器对非 401
// 一律 errToast，工作台一进来就冒一片红字（船务默认只有 orders/contracts/reconciliations；
// 被自定义 menu_keys 的账号同理）。所以卡片按菜单权限过滤：没权限的既不显示、也不发请求，
// 免得留一张永远是「—」的空卡。
type Card = { label: string; route: string; menu: string; count: number | null; api: () => Promise<unknown>; color?: string; icon?: unknown };

const stats = reactive<Card[]>([
  { label: '工厂', route: '/factories', menu: 'factories', color: '#1E3A5F', icon: markRaw(Setting), count: null, api: () => factoryApi.list({ page: 1, size: 1 }) },
  { label: '客户', route: '/customers', menu: 'customers', color: '#3E8E7E', icon: markRaw(Avatar), count: null, api: () => customerApi.list({ page: 1, size: 1 }) },
  { label: '样衣', route: '/samples', menu: 'samples', color: '#C8901E', icon: markRaw(Goods), count: null, api: () => sampleApi.list({ page: 1, size: 1 }) },
  { label: '报价', route: '/quotes', menu: 'quotes', color: '#D17A40', icon: markRaw(Document), count: null, api: () => quoteApi.list({ page: 1, size: 1 }) },
  { label: '订单', route: '/orders', menu: 'orders', color: '#1E3A5F', icon: markRaw(List), count: null, api: () => orderApi.list({ page: 1, size: 1 }) },
  { label: '合同', route: '/contracts', menu: 'contracts', color: '#3E8E7E', icon: markRaw(Tickets), count: null, api: () => contractApi.list({ page: 1, size: 1 }) },
  { label: '对账单', route: '/reconciliations', menu: 'reconciliations', color: '#C8901E', icon: markRaw(DataAnalysis), count: null, api: () => reconciliationApi.list({ page: 1, size: 1 }) },
  { label: '付款单', route: '/payments', menu: 'payments', color: '#C04042', icon: markRaw(CreditCard), count: null, api: () => paymentRequestApi.list({ page: 1, size: 1 }) },
  { label: '结算单', route: '/settlements', menu: 'settlements', color: '#1E3A5F', icon: markRaw(TrendCharts), count: null, api: () => settlementApi.list({ page: 1, size: 1 }) },
]);

const todos = reactive<Card[]>([
  { label: '草稿报价待发出', route: '/quotes', menu: 'quotes', count: null, api: () => quoteApi.list({ page: 1, size: 1, status: 'DRAFT', scope: 'owned' }) },
  { label: '待盖章合同', route: '/contracts', menu: 'contracts', count: null, api: () => contractApi.list({ page: 1, size: 1, portal_status: 'PUSHED' }) },
  { label: '生产中订单', route: '/orders', menu: 'orders', count: null, api: () => orderApi.list({ page: 1, size: 1, status: 'PRODUCING' }) },
  { label: '待审批付款', route: '/payments?tab=request', menu: 'payments', count: null, api: () => paymentRequestApi.list({ page: 1, size: 1, approval_status: 'PENDING' }) },
]);

// 与侧栏/路由同一份口径（auth.canMenu → resolveMenuKeys），不另写一套判断
const visibleStats = computed(() => stats.filter((c) => auth.canMenu(c.menu)));
const visibleTodos = computed(() => todos.filter((c) => auth.canMenu(c.menu)));

function go(name: string) { router.push({ name }); }
function goPath(p: string) { router.push(p); }
const totalOf = (r: any) => r?.total ?? r?.data?.total ?? 0;

async function loadAll() {
  loading.value = true;
  const all = [...visibleStats.value, ...visibleTodos.value];
  const results = await Promise.allSettled(all.map((s) => s.api()));
  results.forEach((res, i) => { all[i].count = res.status === 'fulfilled' ? totalOf(res.value) : null; });
  loading.value = false;
}

onMounted(loadAll);
</script>

<style scoped>
.dashboard { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.hero {
  display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 14px;
  color: var(--indigo); padding: 8px 0 18px; border-bottom: 1px solid var(--gray-1);
}
.hello { margin: 0; font-size: clamp(21px, 2.2vw, 27px); line-height: 1.25; font-weight: 700; letter-spacing: -0.01em; }
.sub { margin-top: 5px; font-size: 13.5px; color: var(--gray-5); }
.quick { display: flex; flex-wrap: wrap; gap: 8px; }
.quick .el-button + .el-button { margin-left: 0; }
.section-title { margin: 10px 0 0; color: var(--indigo); font-size: 15.5px; font-weight: 600; line-height: 1.4; }
.todo-grid, .stat-grid { display: grid; gap: 10px; }
.todo-grid { grid-template-columns: repeat(auto-fill, minmax(min(220px, 100%), 1fr)); }
.stat-grid { grid-template-columns: repeat(auto-fill, minmax(min(184px, 100%), 1fr)); }
.stat-card, .todo-card {
  appearance: none; font: inherit; text-align: left; color: var(--gray-9);
  display: flex; align-items: center; gap: 12px; min-width: 0; padding: 14px 16px;
  background: var(--el-bg-color); border: 1px solid var(--el-border-color-light);
  border-radius: var(--r-lg); cursor: pointer; box-shadow: var(--shadow-xs);
  transition: border-color 0.16s var(--ease-out), box-shadow 0.16s var(--ease-out), transform 0.12s var(--ease-out);
}
@media (hover: hover) and (pointer: fine) {
  .stat-card:hover, .todo-card:hover {
    border-color: var(--indigo-l); box-shadow: var(--shadow-sm); transform: translateY(-1px);
  }
}
.stat-card:active, .todo-card:active { transform: scale(0.985); }
.stat-card:focus-visible, .todo-card:focus-visible { border-color: var(--indigo-l); box-shadow: var(--shadow-sm); }
.todo-card { min-height: 74px; }
.todo-num { min-width: 34px; color: var(--rust-d); font-size: 25px; line-height: 1.15; font-weight: 700; font-variant-numeric: tabular-nums; }
.todo-label, .stat-label { font-size: 13.5px; }
.todo-ok { color: var(--teal); font-size: 24px; flex: none; }
.todo-clear-txt, .history-card small, .count-unavailable { display: block; margin-top: 3px; font-size: 12px; font-weight: 400; color: var(--gray-5); }
.history-card strong { color: var(--indigo); font-size: 14px; }
.todo-arrow, .stat-arrow { margin-left: auto; flex: none; color: var(--gray-3); transition: transform 0.15s var(--ease-out), color 0.15s var(--ease-out); }
.stat-card:hover .stat-arrow, .todo-card:hover .todo-arrow { color: var(--indigo); transform: translateX(2px); }
.stat-icon {
  width: 38px; height: 38px; border-radius: var(--r-md); flex: none; display: grid; place-items: center;
  color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, white);
}
.stat-body { min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.stat-label { color: var(--gray-5); }
.stat-num { color: var(--indigo); font-size: 23px; line-height: 1.2; font-weight: 700; font-variant-numeric: tabular-nums; }
.sk-num, .sk-stat {
  display: inline-block; border-radius: 6px;
  background: linear-gradient(90deg, var(--gray-0) 25%, #EAE5DA 50%, var(--gray-0) 75%);
  background-size: 200% 100%;
  animation: sk-shimmer 1.2s ease-in-out infinite;
}
.sk-num { width: 34px; height: 26px; flex: none; }
.sk-stat { width: 42px; height: 22px; margin-top: 2px; }
@keyframes sk-shimmer { from { background-position: 200% 0; } to { background-position: -200% 0; } }
@media (max-width: 580px) {
  .hero { padding: 4px 0 12px; }
  .stat-grid, .todo-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .stat-card, .todo-card { padding: 12px; gap: 8px; }
  .todo-arrow, .stat-arrow { display: none; }
  .stat-icon { width: 30px; height: 30px; }
}
@media (prefers-reduced-motion: reduce) {
  .sk-num, .sk-stat { animation: none; }
  .stat-card, .todo-card, .todo-arrow, .stat-arrow { transition: none; }
}
</style>
