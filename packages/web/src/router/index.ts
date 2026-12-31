import { createRouter, createWebHistory, RouteRecordRaw } from 'vue-router';
import { ElMessage } from 'element-plus';
import { UserRole } from '@i9/types';
import { rememberCompanyForTab } from '../utils/companyScope';
import { useAuthStore } from '../stores/auth';

const routes: RouteRecordRaw[] = [
  {
    path: '/login',
    name: 'Login',
    component: () => import('../views/LoginView.vue'),
    meta: { public: true },
  },
  {
    path: '/',
    component: () => import('../views/layout/MainLayout.vue'),
    redirect: '/dashboard',
    meta: { requiresAuth: true },
    children: [
      // meta.title 是页签栏与面包屑的唯一标题来源（原先布局里另有一份 titleMap，已收口到这里）
      // meta.menu 是账号级菜单权限的拦截依据（与侧栏 canMenu 同一口径，手输 URL 也拦）
      { path: 'dashboard', name: 'Dashboard', component: () => import('../views/DashboardView.vue'), meta: { title: '工作台' } },
      { path: 'history-classification', name: 'PendingCompanyDocs', component: () => import('../views/company/PendingCompanyDocs.vue'), meta: { title: '历史单据待归类' } },
      { path: 'factories', name: 'Factories', component: () => import('../views/factory/FactoryListView.vue'), meta: { title: '工厂管理', menu: 'factories' } },
      { path: 'factories/new', name: 'FactoryCreate', component: () => import('../views/factory/FactoryEditView.vue'), meta: { title: '新建工厂', menu: 'factories' } },
      { path: 'factories/:id/edit', name: 'FactoryEdit', component: () => import('../views/factory/FactoryEditView.vue'), meta: { title: '编辑工厂', menu: 'factories' } },
      { path: 'factories/:id/view', name: 'FactoryView', component: () => import('../views/factory/FactoryEditView.vue'), meta: { readonly: true, title: '工厂详情', menu: 'factories' } },
      { path: 'customers', name: 'Customers', component: () => import('../views/customer/CustomerListView.vue'), meta: { title: '客户管理', menu: 'customers' } },
      { path: 'customers/new', name: 'CustomerCreate', component: () => import('../views/customer/CustomerEditView.vue'), meta: { title: '新建客户', menu: 'customers' } },
      { path: 'customers/:id/edit', name: 'CustomerEdit', component: () => import('../views/customer/CustomerEditView.vue'), meta: { title: '编辑客户', menu: 'customers' } },
      { path: 'customers/:id/view', name: 'CustomerView', component: () => import('../views/customer/CustomerEditView.vue'), meta: { readonly: true, title: '客户详情', menu: 'customers' } },
      { path: 'samples', name: 'Samples', component: () => import('../views/sample/SampleListView.vue'), meta: { title: '样衣管理', menu: 'samples' } },
      { path: 'samples/new', name: 'SampleCreate', component: () => import('../views/sample/SampleEditView.vue'), meta: { title: '新建样衣', menu: 'samples' } },
      { path: 'samples/:id/edit', name: 'SampleEdit', component: () => import('../views/sample/SampleEditView.vue'), meta: { title: '编辑样衣', menu: 'samples' } },
      { path: 'samples/:id/view', name: 'SampleView', component: () => import('../views/sample/SampleEditView.vue'), meta: { readonly: true, title: '样衣详情', menu: 'samples' } },
      { path: 'samples/:id/patternmaker', name: 'SamplePatternmaker', component: () => import('../views/sample/SampleEditView.vue'), meta: { patternmaker: true, title: '版师填写', menu: 'samples' } },
      { path: 'quotes', name: 'Quotes', component: () => import('../views/quote/QuoteListView.vue'), meta: { title: '客户报价', menu: 'quotes' } },
      { path: 'quotes/new', name: 'QuoteCreate', component: () => import('../views/quote/QuoteEditView.vue'), meta: { title: '新建报价', menu: 'quotes' } },
      { path: 'quotes/:id/edit', name: 'QuoteEdit', component: () => import('../views/quote/QuoteEditView.vue'), meta: { title: '编辑报价', menu: 'quotes' } },
      { path: 'quotes/:id/view', name: 'QuoteView', component: () => import('../views/quote/QuoteEditView.vue'), meta: { readonly: true, title: '报价详情', menu: 'quotes' } },
      { path: 'orders', name: 'Orders', component: () => import('../views/order/OrderListView.vue'), meta: { title: '订单管理', menu: 'orders' } },
      { path: 'orders/new', name: 'OrderCreate', component: () => import('../views/order/OrderEditView.vue'), meta: { title: '新建订单', menu: 'orders' } },
      { path: 'orders/:id/edit', name: 'OrderEdit', component: () => import('../views/order/OrderEditView.vue'), meta: { title: '编辑订单', menu: 'orders' } },
      { path: 'orders/:id/view', name: 'OrderView', component: () => import('../views/order/OrderEditView.vue'), meta: { readonly: true, title: '订单详情', menu: 'orders' } },
      { path: 'contracts', name: 'Contracts', component: () => import('../views/contract/ContractListView.vue'), meta: { title: '合同管理', menu: 'contracts' } },
      { path: 'contracts/new', name: 'ContractCreate', component: () => import('../views/contract/ContractEditView.vue'), meta: { title: '新建合同', menu: 'contracts' } },
      { path: 'contracts/:id/edit', name: 'ContractEdit', component: () => import('../views/contract/ContractEditView.vue'), meta: { title: '编辑合同', menu: 'contracts' } },
      { path: 'reconciliations', name: 'Reconciliations', component: () => import('../views/reconciliation/ReconciliationListView.vue'), meta: { title: '对账管理', menu: 'reconciliations' } },
      // 对账/结算/发票的「详情」是列表页里的弹框、没有独立组件，故 :id/view 复用列表页
      // 并由它按 route.params.id 自动开弹框。给它真路由是为了单据间跳转有稳定地址，
      // 且多页签能按 :id 区分（原先 ?open=<id> 的跳法会开出两个都叫「合同管理」的页签）。
      { path: 'reconciliations/:id/view', name: 'ReconciliationView', component: () => import('../views/reconciliation/ReconciliationListView.vue'), meta: { title: '对账详情', menu: 'reconciliations' } },
      { path: 'payments', name: 'Payments', component: () => import('../views/payment/PaymentListView.vue'), meta: { title: '付款管理', menu: 'payments' } },
      {
        path: 'settlements', name: 'Settlements', component: () => import('../views/settlement/SettlementListView.vue'),
        meta: { title: '结算清单', menu: 'settlements' },
        beforeEnter: to => {
          if (to.query.create !== '1') return;
          const { create, order_id, cost_company_id, ...query } = to.query;
          const id = Number(order_id);
          const costId = Number(cost_company_id);
          // 先清理地址再打开表单。布局按完整地址重建页面，表单打开后再跳转会丢失预选。
          return { path: to.path, query, hash: to.hash, replace: true,
            state: { invoiceSettlementOrder: Number.isSafeInteger(id) && id > 0 ? id : null,
              invoiceSettlementCost: Number.isSafeInteger(costId) && costId > 0 ? costId : null } };
        },
      },
      { path: 'settlements/:id/view', name: 'SettlementView', component: () => import('../views/settlement/SettlementListView.vue'), meta: { title: '结算详情', menu: 'settlements' } },
      { path: 'export-invoices', name: 'ExportInvoices', component: () => import('../views/invoice/ExportInvoiceView.vue'), meta: { title: '出口发票', menu: 'export-invoices' } },
      { path: 'export-invoices/:id/view', name: 'ExportInvoiceView', component: () => import('../views/invoice/ExportInvoiceView.vue'), meta: { title: '发票详情', menu: 'export-invoices' } },
      { path: 'export-tax', name: 'ExportTax', component: () => import('../views/export-tax/ExportTaxView.vue'), meta: { title: '出口退税', menu: 'export-tax' } },
      // 财务总账与业务核算模块（仅对管理员、主管与财务开放）
      { path: 'finance', redirect: '/finance/dashboard', meta: { financeOnly: true } },
      { path: 'finance/dashboard', name: 'FinanceDashboard', component: () => import('../views/finance/FinanceDashboardView.vue'), meta: { title: '财务工作台', menu: 'finance-dashboard', financeOnly: true } },
      { path: 'finance/setup', name: 'FinanceSetup', component: () => import('../views/finance/FinanceSetupView.vue'), meta: { title: '账套与科目', menu: 'finance-setup', financeOnly: true } },
      { path: 'finance/bank', name: 'FinanceBank', component: () => import('../views/finance/FinanceBankView.vue'), meta: { title: '银行流水与出纳', menu: 'finance-bank', financeOnly: true } },
      { path: 'finance/invoice', name: 'FinanceInvoice', component: () => import('../views/finance/FinanceInvoiceView.vue'), meta: { title: '发票与抵扣', menu: 'finance-invoice', financeOnly: true } },
      { path: 'finance/wage', name: 'FinanceWage', component: () => import('../views/finance/FinanceWageView.vue'), meta: { title: '工资与个税', menu: 'finance-wage', financeOnly: true } },
      { path: 'finance/reimburse', name: 'FinanceReimburse', component: () => import('../views/finance/FinanceReimburseView.vue'), meta: { title: '员工报销', menu: 'finance-reimburse', financeOnly: true } },
      { path: 'finance/voucher', name: 'FinanceVoucher', component: () => import('../views/finance/FinanceVoucherView.vue'), meta: { title: '会计凭证', menu: 'finance-voucher', financeOnly: true } },
      { path: 'finance/ledger', name: 'FinanceLedger', component: () => import('../views/finance/FinanceLedgerView.vue'), meta: { title: '会计账簿', menu: 'finance-ledger', financeOnly: true } },
      { path: 'finance/close', name: 'FinanceClose', component: () => import('../views/finance/FinanceCloseView.vue'), meta: { title: '月末结账', menu: 'finance-close', financeOnly: true } },
      { path: 'finance/report', name: 'FinanceReport', component: () => import('../views/finance/FinanceReportView.vue'), meta: { title: '财务报表', menu: 'finance-report', financeOnly: true } },
      { path: 'reports', name: 'Reports', component: () => import('../views/report/ReportView.vue'), meta: { title: '报表统计', menu: 'reports' } },
      // AI 工具集：纯前端场景工具（不落库、不进单据链路），首页是卡片栅格，每个场景一条子路由
      { path: 'ai-tools', name: 'AiTools', component: () => import('../views/aitools/AiToolsView.vue'), meta: { title: 'AI工具集', menu: 'ai-tools' } },
      { path: 'ai-tools/customs-docs', name: 'AiCustomsDocs', component: () => import('../views/aitools/CustomsDocsView.vue'), meta: { title: '清关单据生成', menu: 'ai-tools' } },
      { path: 'company-profiles', name: 'CompanyProfiles', component: () => import('../views/company/CompanyProfileView.vue'), meta: { title: '本司主体', menu: 'company-profiles' } },
      { path: 'dicts', name: 'DictManage', component: () => import('../views/dict/DictManageView.vue'), meta: { title: '字典维护', menu: 'dicts' } },
      // 反馈管理不再写死 admin：改由账号级菜单权限管（2026-08-15，业务要给指定账号开通查全量反馈），
      // 口径与侧栏 canMenu('feedbacks') 一致；页面内的「回复/标记已处理」仍只对管理级角色显示
      { path: 'feedbacks', name: 'Feedbacks', component: () => import('../views/feedback/FeedbackListView.vue'), meta: { menu: 'feedbacks', title: '反馈管理' } },
      { path: 'error-logs', name: 'ErrorLogs', component: () => import('../views/system/ErrorLogListView.vue'), meta: { admin: true, title: '系统报错' } },
      // 账号管理对 ADMIN+SUPERVISOR 放行（SUPERVISOR 权限视同 ADMIN）；走菜单权限口径
      { path: 'accounts', name: 'Accounts', component: () => import('../views/system/AccountManageView.vue'), meta: { title: '账号管理', menu: 'accounts' } },
    ],
  },
  { path: '/:pathMatch(.*)*', redirect: '/' },
];

const router = createRouter({
  history: createWebHistory('/'),
  routes,
});

router.beforeEach((to, from) => {
  const auth = useAuthStore();
  if (!to.meta.public && !auth.token) {
    return { name: 'Login', query: { redirect: to.fullPath } };
  }
  // meta.admin 页只挡 token 不够：非管理员手输 URL 只会看到空壳页 + 后端 403，
  // 前端直接拦回工作台并提示（与侧栏 canMenu 的口径一致）
  if (to.meta.admin && !auth.hasRole(UserRole.ADMIN)) {
    ElMessage.warning('该页面仅管理员可访问');
    return { name: 'Dashboard' };
  }
  if (to.meta.financeOnly && !auth.hasRole(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)) {
    ElMessage.warning('财务核算模块仅对管理员、主管与财务开放');
    return { name: 'Dashboard' };
  }
  // 账号级菜单权限：手输 URL 同样拦截（侧栏隐藏只是 UX，这里是第二道）
  const menuKey = to.meta.menu as string | undefined;
  if (menuKey && !auth.canMenu(menuKey)) {
    ElMessage.warning('没有该菜单的访问权限，如需开通请联系管理员');
    return { name: 'Dashboard' };
  }
  if (to.query.invoice_company !== undefined && ['OrderView','ContractEdit','Settlements','SettlementView'].includes(String(to.name))) {
    const { invoice_company, ...query } = to.query;
    const id = Number(invoice_company);
    if ((!from.name || from.name === 'Login') && auth.userId && Number.isSafeInteger(id) && id > 0) {
      // 新页签沿用原票所属公司。菜单和主体仍由服务端校验，其他页签的公司偏好不改。
      rememberCompanyForTab(auth.userId, id);
    }
    return { path: to.path, query, hash: to.hash, replace: true };
  }
});

/**
 * 懒加载 chunk 取不到时自动恢复（2026-08-11 白屏事故）。
 *
 * 【为什么会发生】路由是按需加载的，chunk 文件名带内容哈希，每次发版换一批新名字。
 * 用户**已经开着的页面**手里是旧的 index.html，点进某个页面时仍按旧名字请求；
 * 只要那个文件不在了就是 404，动态 import 抛错、Vue 渲染不出东西 → **整页白屏**，
 * 而且后端一无所知（请求根本没到后端）。当天两位用户同时报「系统太不稳定」「一片白」，
 * nginx 日志里是一串 assets/*.js 404。
 *
 * 【两道防线】① 发版不再删旧 chunk（见 infra/scripts/deploy-local.sh），旧标签页照常能取到；
 * ② 万一还是取不到（比如超过保留期），这里兜底：整页重载一次去拿新的 index.html。
 * 用 sessionStorage 打标记确保**只重载一次**——否则新版本真有问题时会变成无限刷新。
 */
const RELOAD_FLAG = 'i9.chunkReloaded';
router.onError((err, to) => {
  const msg = String((err as any)?.message ?? err);
  const isChunkMiss = /dynamically imported module|Importing a module script failed|Failed to fetch/i.test(msg);
  if (!isChunkMiss) return;
  if (sessionStorage.getItem(RELOAD_FLAG)) {
    // 已经重载过一次还是失败：别再刷了，明确告诉用户，免得陷入刷新循环
    ElMessage.error('页面资源加载失败，请检查网络或联系管理员');
    return;
  }
  sessionStorage.setItem(RELOAD_FLAG, '1');
  window.location.assign(to.fullPath); // 用目标地址重载，用户停在他本来要去的页面
});
// 成功进入任意页面就清掉标记，让下次发版仍有一次自动恢复的机会，并同步浏览器页签标题
router.afterEach((to) => {
  sessionStorage.removeItem(RELOAD_FLAG);
  const title = to.meta?.title as string | undefined;
  document.title = title ? `${title} · DATEX 服装智造` : 'DATEX 服装智造管理系统';
});

export default router;
