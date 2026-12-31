<template>
  <el-container class="layout">
    <el-aside v-if="!narrow" :width="collapsed ? '64px' : '220px'" class="side">
      <button type="button" class="logo" :class="{ mini: collapsed }" aria-label="返回工作台" @click="router.push('/dashboard')">
        <img src="/datex-mark.png" alt="" class="logo-mark-img" />
        <span v-show="!collapsed" class="logo-text">DATEX<small>服装智造</small></span>
      </button>
      <SidebarMenu :collapsed="collapsed" />
    </el-aside>
    <el-drawer v-else v-model="menuOpen" :show-close="true" direction="ltr" size="min(280px, 84vw)"
      class="workspace-nav-drawer" append-to-body>
      <template #header>
        <div class="drawer-brand">
          <img src="/datex-mark.png" alt="" class="logo-mark-img" />
          <span class="logo-text">DATEX<small>服装智造</small></span>
        </div>
      </template>
      <SidebarMenu @select="menuOpen = false" />
    </el-drawer>
    <el-container class="workspace">
      <el-header class="topbar">
        <div class="top-left">
          <el-tooltip :content="menuLabel" placement="right" :show-after="400" :offset="6">
            <span class="toggle-wrap">
              <button class="side-toggle" :aria-label="menuLabel" :aria-expanded="narrow ? menuOpen : !collapsed"
                :aria-haspopup="narrow ? 'dialog' : undefined" type="button" @click="toggleSide">
                <el-icon><Expand v-if="narrow || collapsed" /><Fold v-else /></el-icon>
              </button>
            </span>
          </el-tooltip>
          <el-tooltip :content="crumbTooltip" placement="bottom-start" :show-after="500" :disabled="!crumbTooltip">
            <nav class="crumb" aria-label="当前位置">
              <button type="button" class="crumb-link" :class="{ 'crumb-only': !pageTitle }" @click="router.push('/dashboard')">工作台</button>
              <template v-if="parentCrumb">
                <span class="crumb-sep">/</span>
                <button type="button" class="crumb-link" @click="router.push(parentCrumb.path)">{{ parentCrumb.title }}</button>
              </template>
              <template v-if="pageTitle">
                <span class="crumb-sep">/</span>
                <span class="crumb-current">{{ pageTitle }}</span>
              </template>
            </nav>
          </el-tooltip>
        </div>
        <button type="button" class="quick-jump-btn" aria-label="打开快捷跳转" @click="quickJumpOpen = true">
          <el-icon><Search /></el-icon>
          <span class="qj-btn-text">快捷跳转</span>
          <kbd class="qj-btn-kbd">{{ isMac ? '⌘K' : 'Ctrl K' }}</kbd>
        </button>
        <div v-if="!inPending" class="company-picker">
          <span class="company-label">当前主体</span>
          <el-dropdown trigger="click" :disabled="!optionsLoaded || !companyOptions.length" @command="switchCompanyById">
            <button type="button" class="company-chip" :disabled="!optionsLoaded || !companyOptions.length" aria-label="切换当前主体">
              <span class="company-dot" :class="{ active: !!currentCompany }"></span>
              <span class="company-name">{{ currentCompany?.name || (scopeLoading ? '加载中…' : '未选择公司') }}</span>
              <el-icon class="caret"><CaretBottom /></el-icon>
            </button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item
                  v-for="company in companyOptions"
                  :key="company.id"
                  :command="company.id"
                  :class="{ 'is-current-company': company.id === currentCompany?.id }"
                >
                  <span>{{ company.name }}</span>
                  <el-icon v-if="company.id === currentCompany?.id" style="margin-left:10px;color:var(--indigo)"><Check /></el-icon>
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
        <span v-else class="shared-label">跨主体共用视图</span>
        <ApprovalInbox v-if="currentCompany && !inPending && inboxMode && auth.userId && canMenu('reconciliations')"
          :key="`${auth.userId}:${currentCompany.id}:${inboxMode}`" :user-id="auth.userId" :mode="inboxMode" />
        <FeedbackWidget />
        <el-dropdown trigger="click">
          <button type="button" class="user-chip" :aria-label="(auth.realName || '用户') + '的账号菜单'">
            <span class="avatar">{{ (auth.realName || 'U').charAt(0) }}</span>
            <span class="user-name">{{ auth.realName || '用户' }}</span>
            <el-icon class="caret"><CaretBottom /></el-icon>
          </button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item @click="pwdDialog = true">修改密码</el-dropdown-item>
              <el-dropdown-item divided @click="logout">退出登录</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </el-header>
      <TabsBar />
      <el-main ref="mainRef" class="main" @input.capture="markEdited" @change.capture="markEdited">
        <div v-if="!ready && route.name !== 'CompanyProfiles'" class="scope-status" role="status">
          <span v-if="scopeLoading">正在加载本司主体…</span>
          <template v-else>
            <p>{{ optionsLoaded ? '尚未设置本司主体。请先在基础资料中维护公司。' : '本司主体加载失败。' }}</p>
            <el-button @click="loadCompanies">重新加载</el-button>
            <el-button v-if="optionsLoaded && canMenu('company-profiles')" type="primary" @click="router.push('/company-profiles')">本司主体</el-button>
          </template>
        </div>
        <router-view v-else v-slot="{ Component }">
          <!-- 【别再包 <transition mode="out-in">】(2026-08-12 白屏)
               原来这里是 `<transition name="page" mode="out-in">`：旧页先淡出 180ms、再淡入新页。
               问题是**在这 180ms 内再点一次菜单**，Vue 会把待入场的那个组件丢掉——
               结果是侧栏、面包屑、标签页全都正常切过去了，**内容区却一直空着**，
               而且没有任何网络错误、控制台也不一定有报错，看起来就是"白屏"。
               用户报的「经常打开菜单、或者切换菜单就白屏」正是连续点菜单触发的。
               这个过渡纯粹是装饰，去掉零功能损失，却消掉了一整类问题。
               key 必须留：同一路由换 :id（如「编辑样衣 #5」切「#7」）时强制重建组件，
               否则 Vue 复用实例、onMounted 不重跑，表单残留上一张单据，保存即覆盖错单。 -->
          <component :is="Component" :key="$route.fullPath" />
        </router-view>
      </el-main>
    </el-container>
  </el-container>
  <ChangePasswordDialog v-model="pwdDialog" />
  <QuickJumpDialog v-model="quickJumpOpen" />
</template>

<script setup lang="ts">
import { computed, ref, watch, onMounted, onBeforeUnmount, nextTick } from 'vue';
import { ElMessageBox } from 'element-plus';
import { companyScopeApi } from '@/api/companyScope';
import { currentCompany, companyOptions, COMPANY_OPTIONS_CHANGED, initializeCompany, rememberCompany } from '@/utils/companyScope';
import { provideListReturnPosition } from '@/utils/listReturnPosition';
import { hasUnsavedForm, discardUnsavedForms } from '@/utils/formDraft';
import { useRouter, useRoute } from 'vue-router';
import { useAuthStore } from '../../stores/auth';
import { useTabsStore } from '../../stores/tabs';
import { UserRole } from '@i9/types';
import ApprovalInbox from '../../components/ApprovalInbox.vue';
import FeedbackWidget from '../../components/FeedbackWidget.vue';
import TabsBar from '../../components/TabsBar.vue';
import SidebarMenu from './SidebarMenu.vue';
import ChangePasswordDialog from '../../components/ChangePasswordDialog.vue';
import QuickJumpDialog from '../../components/QuickJumpDialog.vue';

const auth = useAuthStore();
const inboxMode = computed(() => auth.role === UserRole.BUSINESS ? 'review'
  : auth.role === UserRole.SUPERVISOR ? 'approval' : null);
const router = useRouter();
const route = useRoute();
provideListReturnPosition(router, () => auth.userId && currentCompany.value?.id ? `${auth.userId}:${currentCompany.value.id}` : '');
const pwdDialog = ref(false);
const quickJumpOpen = ref(false);
const mainRef = ref<any>();
const isMac = /mac/i.test(navigator.platform || navigator.userAgent || '');
const scopeLoading = ref(true);
const optionsLoaded = ref(false);
const ready = computed(() => optionsLoaded.value && !!currentCompany.value);
const inPending = computed(() => route.name === 'PendingCompanyDocs');
let active = true;

function onGlobalKeydown(e: KeyboardEvent) {
  const mod = isMac ? e.metaKey : e.ctrlKey;
  if (!mod) return;
  const k = e.key.toLowerCase();
  if (k === 'k') {
    e.preventDefault();
    quickJumpOpen.value = !quickJumpOpen.value;
  } else if (k === 'b' && !narrow.value) {
    e.preventDefault();
    toggleSide();
  }
}

async function loadCompanies() {
  scopeLoading.value = true;
  const token = auth.token;
  try {
    const {data} = await companyScopeApi.options();
    if (!active || token !== auth.token) return;
    initializeCompany(data, auth.userId);
    optionsLoaded.value = true;
  } catch {
    if (active) optionsLoaded.value = false;
  } finally {
    if (active) scopeLoading.value = false;
  }
}
onMounted(() => {
  viewport?.addEventListener('change', syncViewport);
  window.addEventListener('keydown', onGlobalKeydown);
  void loadCompanies();
  window.addEventListener(COMPANY_OPTIONS_CHANGED, loadCompanies);
});
onBeforeUnmount(() => {
  active = false;
  viewport?.removeEventListener('change', syncViewport);
  window.removeEventListener('keydown', onGlobalKeydown);
  window.removeEventListener(COMPANY_OPTIONS_CHANGED, loadCompanies);
});
const otherEdits = ref(false);
watch(() => route.fullPath, async (next, prev) => {
  otherEdits.value = false;
  if (next !== prev) {
    await nextTick();
    const el = mainRef.value?.$el ?? mainRef.value;
    if (el && typeof el.scrollTop === 'number') el.scrollTop = 0;
  }
});
function markEdited() {
  if (['FactoryCreate', 'FactoryEdit', 'CustomerCreate', 'CustomerEdit', 'AiCustomsDocs'].includes(String(route.name))) {
    otherEdits.value = true;
  }
}
async function switchCompanyById(id: number | string) {
  const next = companyOptions.value.find(company => company.id === Number(id));
  if (!next || !auth.userId || next.id === currentCompany.value?.id) return;
  if (hasUnsavedForm() || otherEdits.value) {
    try {
      await ElMessageBox.confirm('当前单据有未保存的修改。可返回保存，或放弃修改后切换主体。', '切换至' + next.name,
        {type: 'warning', confirmButtonText: '放弃修改并切换', cancelButtonText: '返回保存'});
    } catch { return; }
    discardUnsavedForms();
  }
  rememberCompany(auth.userId, next.id);
  useTabsStore().reset();
  const modulePath = '/' + route.path.split('/')[1];
  window.location.replace(router.resolve(modulePath).href);
}
// 侧栏可见性统一走账号级菜单权限（未配置按角色默认，ADMIN 恒全量）——auth store 单一口径
const canMenu = auth.canMenu;

// 侧栏折叠：小屏/大表格时把横向空间还给内容，状态跨会话记忆
const viewport = window.matchMedia?.('(max-width: 860px)');
const narrow = ref(!!viewport?.matches);
const menuOpen = ref(false);
function syncViewport(event: MediaQueryListEvent) {
  narrow.value = event.matches;
  menuOpen.value = false;
}
const SIDE_KEY = 'i9.side.collapsed';
const collapsed = ref(localStorage.getItem(SIDE_KEY) === '1');
const menuLabel = computed(() => narrow.value ? '打开主菜单' : collapsed.value ? '展开菜单' : '收起菜单');
function toggleSide() {
  if (narrow.value) { menuOpen.value = true; return; }
  collapsed.value = !collapsed.value;
  localStorage.setItem(SIDE_KEY, collapsed.value ? '1' : '0');
}

const PARENT_CRUMBS: Array<{ prefix: string; title: string; path: string }> = [
  { prefix: '/factories/', title: '工厂管理', path: '/factories' },
  { prefix: '/customers/', title: '客户管理', path: '/customers' },
  { prefix: '/samples/', title: '样衣管理', path: '/samples' },
  { prefix: '/quotes/', title: '客户报价', path: '/quotes' },
  { prefix: '/orders/', title: '订单管理', path: '/orders' },
  { prefix: '/contracts/', title: '合同管理', path: '/contracts' },
  { prefix: '/reconciliations/', title: '对账管理', path: '/reconciliations' },
  { prefix: '/settlements/', title: '结算清单', path: '/settlements' },
  { prefix: '/export-invoices/', title: '出口发票', path: '/export-invoices' },
  { prefix: '/ai-tools/', title: 'AI工具集', path: '/ai-tools' },
  { prefix: '/finance/', title: '财务核算', path: '/finance/dashboard' },
];

// 标题统一取路由 meta.title（页签栏同源），工作台本身不再重复显示在面包屑右侧
const pageTitle = computed(() => {
  const t = (route.meta?.title as string) || '';
  return t === '工作台' ? '' : t;
});
const parentCrumb = computed(() => PARENT_CRUMBS.find((p) => route.path.startsWith(p.prefix) && p.path !== route.path) ?? null);
const crumbTooltip = computed(() => {
  const parts = ['工作台'];
  if (parentCrumb.value) parts.push(parentCrumb.value.title);
  if (pageTitle.value) parts.push(pageTitle.value);
  return parts.length >= 3 ? parts.join(' / ') : '';
});

async function logout() {
  if (hasUnsavedForm() || otherEdits.value) {
    try {
      await ElMessageBox.confirm('当前单据有未保存的修改。退出登录将清空未保存内容，是否继续。', '退出登录', {
        type: 'warning', confirmButtonText: '退出登录', cancelButtonText: '返回保存',
      });
    } catch { return; }
  }
  useTabsStore().reset(); // 换账号后不该看到上一个人开的页签
  auth.clearAuth();
  router.push('/login');
}
</script>

<style scoped>
.layout { height: 100vh; height: 100dvh; }
.workspace { min-width: 0; min-height: 0; }

/* 侧边栏：靛蓝 */
.side {
  background: var(--indigo); display: flex; flex-direction: column;
  transition: width 0.2s var(--ease);
}
.logo {
  width: 100%; height: 60px; flex: none; display: flex; align-items: center; gap: 10px;
  padding: 0 20px; border: 0; background: var(--indigo-d); color: #fff;
  overflow: hidden; white-space: nowrap; cursor: pointer; text-align: left;
  transition: background-color 0.15s var(--ease-out);
}
.logo:hover { background: #102136; }
.logo.mini { padding: 0; justify-content: center; }
.logo-mark-img {
  width: 34px; height: 34px; border-radius: 8px; background: #fff; padding: 3px;
  box-sizing: border-box; object-fit: contain; flex: none;
}
.logo-text {
  display: flex; flex-direction: column; line-height: 1.15;
  font-size: 18px; font-weight: 800; letter-spacing: 2px; font-style: italic;
}
.logo-text small { font-size: 10px; font-weight: 400; letter-spacing: 3px; font-style: normal; color: #C9D3DF; }
.drawer-brand { display: flex; align-items: center; gap: 10px; color: #fff; }
:global(.workspace-nav-drawer .el-drawer__header) {
  margin: 0; padding: 14px 18px; background: var(--indigo-d); color: #fff; font-weight: 600;
}
:global(.workspace-nav-drawer .el-drawer__close-btn) { color: #C9D3DF; }
:global(.workspace-nav-drawer .el-drawer__close-btn:hover) { color: #fff; }
:global(.workspace-nav-drawer .el-drawer__body) { padding: 0; display: flex; background: var(--indigo); }

/* 顶栏：白底米边 */
.topbar {
  height: 56px; background: #fff; border-bottom: 1px solid var(--gray-1);
  display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 0 20px;
}
.quick-jump-btn {
  display: inline-flex; align-items: center; gap: 6px;
  height: 32px; padding: 0 10px; border: 1px solid var(--gray-1); border-radius: var(--r-md);
  background: var(--canvas); color: var(--gray-5); font: inherit; font-size: 13px;
  cursor: pointer; white-space: nowrap;
  transition: border-color 0.15s var(--ease-out), color 0.15s var(--ease-out), background-color 0.15s var(--ease-out);
}
.quick-jump-btn:hover { border-color: var(--indigo-l); color: var(--indigo); background: #fff; }
.qj-btn-kbd {
  font-family: var(--font-mono); font-size: 11px; color: var(--gray-5);
  background: #fff; border: 1px solid var(--gray-1); border-radius: 4px; padding: 0 4px; line-height: 17px;
}
.company-picker, .shared-label { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; color: var(--gray-5); white-space: nowrap; }
.company-chip {
  display: inline-flex; align-items: center; gap: 7px;
  height: 32px; padding: 0 10px; border: 1px solid var(--gray-1); border-radius: var(--r-md);
  background: #fff; color: var(--indigo); font: inherit; font-size: 13px; font-weight: 500;
  cursor: pointer; max-width: min(240px, 36vw);
  transition: border-color 0.15s var(--ease-out), background-color 0.15s var(--ease-out);
}
.company-chip:hover:enabled { border-color: var(--indigo-l); background: var(--el-color-primary-light-9); }
.company-chip:disabled { opacity: 0.6; cursor: default; }
.company-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--gray-3); flex: none; }
.company-dot.active { background: var(--teal); }
.company-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
:global(.is-current-company) { color: var(--indigo); font-weight: 600; background: var(--el-color-primary-light-9); }
.shared-label {
  height: 28px; padding: 0 10px; border-radius: 999px;
  background: var(--gray-0); color: var(--gray-7); font-size: 12.5px;
}
.scope-status { padding: 30px; text-align: center; color: var(--gray-7); }
.top-left { margin-right: auto; display: flex; align-items: center; gap: 10px; min-width: 0; }
.toggle-wrap { display: inline-flex; }
.side-toggle {
  display: flex; align-items: center; justify-content: center;
  width: 32px; height: 32px; border: none; border-radius: var(--r);
  background: transparent; color: var(--gray-5); font-size: 18px; cursor: pointer;
  transition: background-color 0.15s var(--ease-out), color 0.15s var(--ease-out);
}
.side-toggle:hover { background: var(--gray-0); color: var(--indigo); }
.crumb {
  display: flex; align-items: center; min-width: 0;
  font-size: 14px; color: var(--gray-9); font-weight: 500;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.crumb-link {
  padding: 2px 4px; border: 0; border-radius: 4px; background: transparent;
  font: inherit; color: var(--gray-5); font-weight: 400; cursor: pointer;
  white-space: nowrap;
  transition: color 0.15s var(--ease-out), background-color 0.15s var(--ease-out);
}
.crumb-link:hover { color: var(--indigo); background: var(--gray-0); }
.crumb-link.crumb-only { color: var(--gray-9); font-weight: 600; }
.crumb-current { color: var(--gray-9); font-weight: 600; overflow: hidden; text-overflow: ellipsis; }
.crumb-sep { margin: 0 3px; color: var(--gray-3); }
.user-chip { font: inherit; background: transparent; border: 0; white-space: nowrap; display: flex; align-items: center; gap: 7px; cursor: pointer; font-size: 14px; color: var(--gray-7); padding: 4px 8px; border-radius: 8px; transition: background-color 0.15s var(--ease-out); }
.user-chip:hover { background: var(--gray-0); }
.user-name { max-width: 9em; overflow: hidden; text-overflow: ellipsis; }
.avatar {
  flex: none;
  width: 30px; height: 30px; border-radius: 50%;
  background: var(--indigo); color: #fff;
  display: flex; align-items: center; justify-content: center; font-size: 13.5px; font-weight: 600;
}
.caret { color: var(--gray-3); font-size: 13px; flex: none; }

/* 内容区：米白（收紧内边距以提升 1366px 表格可用宽度） */
.main { min-width: 0; background: var(--canvas); padding: 16px 20px; }
@media (max-width: 1120px) {
  .qj-btn-text, .qj-btn-kbd { display: none; }
  .company-label { display: none; }
}
@media (max-width: 860px) {
  .topbar { height: 52px; gap: 6px; padding: 0 12px; }
  .side-toggle { flex: none; width: 36px; height: 36px; background: var(--gray-0); }
  .main { padding: 12px; }
  .user-chip { gap: 4px; padding: 3px; }
  .company-chip { max-width: 42vw; }
}
@media (max-width: 580px) {
  .crumb-link, .crumb-sep, .user-name, .caret { display: none; }
  .crumb-current { display: inline; max-width: 34vw; font-size: 13.5px; }
  .company-picker { min-width: 0; }
  .company-chip { max-width: 32vw; }
}

@media (prefers-reduced-motion: reduce) {
  .side { transition: none; }
}
</style>
