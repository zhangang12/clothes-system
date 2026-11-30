<template>
  <el-container class="layout">
    <el-aside :width="collapsed ? '64px' : '220px'" class="side">
      <div class="logo" :class="{ mini: collapsed }">
        <img src="/datex-mark.png" alt="" class="logo-mark-img" />
        <span v-show="!collapsed" class="logo-text">DATEX<small>服装智造</small></span>
      </div>
      <el-menu :router="true" :default-active="$route.path" class="side-menu"
        :collapse="collapsed" :collapse-transition="false">
        <el-menu-item index="/dashboard"><el-icon><Odometer /></el-icon><template #title>工作台</template></el-menu-item>
        <el-sub-menu v-if="canMenu('factories') || canMenu('customers') || canMenu('company-profiles') || canMenu('dicts')" index="base">
          <template #title><el-icon><Setting /></el-icon><span>基础资料</span></template>
          <el-menu-item v-if="canMenu('factories')" index="/factories">工厂管理</el-menu-item>
          <el-menu-item v-if="canMenu('customers')" index="/customers">客户管理</el-menu-item>
          <el-menu-item v-if="canMenu('company-profiles')" index="/company-profiles">本司主体</el-menu-item>
          <el-menu-item v-if="canMenu('dicts')" index="/dicts">字典维护</el-menu-item>
        </el-sub-menu>
        <el-menu-item v-if="canMenu('samples')" index="/samples"><el-icon><Shirt /></el-icon><template #title>样衣管理</template></el-menu-item>
        <el-menu-item v-if="canMenu('quotes')" index="/quotes"><el-icon><Document /></el-icon><template #title>客户报价</template></el-menu-item>
        <el-menu-item v-if="canMenu('orders')" index="/orders"><el-icon><List /></el-icon><template #title>订单管理</template></el-menu-item>
        <el-menu-item v-if="canMenu('contracts')" index="/contracts"><el-icon><Tickets /></el-icon><template #title>合同管理</template></el-menu-item>
        <el-menu-item v-if="canMenu('reconciliations')" index="/reconciliations"><el-icon><DataAnalysis /></el-icon><template #title>对账管理</template></el-menu-item>
        <el-menu-item v-if="canMenu('payments')" index="/payments"><el-icon><CreditCard /></el-icon><template #title>付款管理</template></el-menu-item>
        <el-menu-item v-if="canMenu('settlements')" index="/settlements"><el-icon><TrendCharts /></el-icon><template #title>结算清单</template></el-menu-item>
        <el-menu-item v-if="canMenu('export-invoices')" index="/export-invoices"><el-icon><Postcard /></el-icon><template #title>出口发票</template></el-menu-item>
        <el-menu-item v-if="canMenu('reports')" index="/reports"><el-icon><PieChart /></el-icon><template #title>报表统计</template></el-menu-item>
        <el-menu-item v-if="canMenu('ai-tools')" index="/ai-tools"><el-icon><MagicStick /></el-icon><template #title>AI工具集</template></el-menu-item>
        <el-menu-item v-if="canMenu('feedbacks')" index="/feedbacks"><el-icon><ChatDotRound /></el-icon><template #title>反馈管理</template></el-menu-item>
        <el-menu-item v-if="canMenu('error-logs')" index="/error-logs"><el-icon><Warning /></el-icon><template #title>系统报错</template></el-menu-item>
        <el-menu-item v-if="canMenu('accounts')" index="/accounts"><el-icon><UserFilled /></el-icon><template #title>账号管理</template></el-menu-item>
      </el-menu>
    </el-aside>
    <el-container>
      <el-header class="topbar">
        <div class="top-left">
          <!-- 【别用原生 title】(2026-08-12) 原生提示由浏览器画在元素**正下方**，
               而这个按钮下面紧挨着就是标签栏——提示框会盖住第一个页签，看着像界面坏了。
               改用 el-tooltip 放到右侧：位置可控、样式跟全站一致，也不挡任何可点的东西。 -->
          <el-tooltip :content="collapsed ? '展开菜单' : '收起菜单'" placement="right" :show-after="400" :offset="6">
            <button class="side-toggle" :aria-label="collapsed ? '展开菜单' : '收起菜单'" @click="toggleSide">
              <el-icon><Expand v-if="collapsed" /><Fold v-else /></el-icon>
            </button>
          </el-tooltip>
          <div class="crumb"><span class="crumb-home">工作台</span><span v-if="pageTitle" class="crumb-sep">/</span>{{ pageTitle }}</div>
        </div>
        <label v-if="!inPending" class="company-picker">
          <span>当前主体</span>
          <select aria-label="切换当前主体" :value="currentCompany?.id || ''" :disabled="!optionsLoaded || !companyOptions.length" @change="switchCompany">
            <option v-if="!currentCompany" value="">{{ scopeLoading ? '加载中…' : '未选择公司' }}</option>
            <option v-for="company in companyOptions" :key="company.id" :value="company.id">{{ company.name }}</option>
          </select>
        </label>
        <span v-else class="shared-label">两家公司共用</span>
        <ApprovalInbox v-if="currentCompany && !inPending && auth.role === UserRole.SUPERVISOR && auth.userId && canMenu('reconciliations')"
          :key="auth.userId" :user-id="auth.userId" />
        <el-dropdown>
          <span class="user-chip">
            <span class="avatar">{{ (auth.realName || 'U').charAt(0) }}</span>
            {{ auth.realName || '用户' }}
            <el-icon class="caret"><CaretBottom /></el-icon>
          </span>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item @click="pwdDialog = true">修改密码</el-dropdown-item>
              <el-dropdown-item divided @click="logout">退出登录</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </el-header>
      <TabsBar />
      <el-main class="main" @input.capture="markEdited" @change.capture="markEdited">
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
  <!-- 右下角问题反馈悬浮入口(所有登录用户可用) -->
  <FeedbackWidget />
  <ChangePasswordDialog v-model="pwdDialog" />
</template>

<script setup lang="ts">
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue';
import { ElMessageBox } from 'element-plus';
import { companyScopeApi } from '@/api/companyScope';
import { currentCompany, companyOptions, COMPANY_OPTIONS_CHANGED, initializeCompany, rememberCompany } from '@/utils/companyScope';
import { hasUnsavedForm, discardUnsavedForms } from '@/utils/formDraft';
import { useRouter, useRoute } from 'vue-router';
import { useAuthStore } from '../../stores/auth';
import { useTabsStore } from '../../stores/tabs';
import { UserRole } from '@i9/types';
import ApprovalInbox from '../../components/ApprovalInbox.vue';
import FeedbackWidget from '../../components/FeedbackWidget.vue';
import TabsBar from '../../components/TabsBar.vue';
import ChangePasswordDialog from '../../components/ChangePasswordDialog.vue';

const auth = useAuthStore();
const router = useRouter();
const route = useRoute();
const pwdDialog = ref(false);
const scopeLoading = ref(true);
const optionsLoaded = ref(false);
const ready = computed(() => optionsLoaded.value && !!currentCompany.value);
const inPending = computed(() => route.name === 'PendingCompanyDocs');
let active = true;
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
  void loadCompanies();
  window.addEventListener(COMPANY_OPTIONS_CHANGED, loadCompanies);
});
onBeforeUnmount(() => {
  active = false;
  window.removeEventListener(COMPANY_OPTIONS_CHANGED, loadCompanies);
});
const otherEdits = ref(false);
watch(() => route.fullPath, () => { otherEdits.value = false; });
function markEdited() {
  if (['FactoryCreate', 'FactoryEdit', 'CustomerCreate', 'CustomerEdit', 'AiCustomsDocs'].includes(String(route.name))) {
    otherEdits.value = true;
  }
}
async function switchCompany(event: Event) {
  const select = event.target as HTMLSelectElement;
  const next = companyOptions.value.find(company => company.id === Number(select.value));
  select.value = String(currentCompany.value?.id ?? '');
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
  // 旧页面未完成的请求仍属于旧主体。重新进入模块列表时才启用新主体，并移除旧单号与筛选参数。
  const modulePath = '/' + route.path.split('/')[1];
  window.location.replace(router.resolve(modulePath).href);
}
// 侧栏可见性统一走账号级菜单权限（未配置按角色默认，ADMIN 恒全量）——auth store 单一口径
const canMenu = auth.canMenu;

// 侧栏折叠：小屏/大表格时把横向空间还给内容，状态跨会话记忆
const SIDE_KEY = 'i9.side.collapsed';
const collapsed = ref(localStorage.getItem(SIDE_KEY) === '1');
function toggleSide() {
  collapsed.value = !collapsed.value;
  localStorage.setItem(SIDE_KEY, collapsed.value ? '1' : '0');
}

// 标题统一取路由 meta.title（页签栏同源），工作台本身不再重复显示在面包屑右侧
const pageTitle = computed(() => {
  const t = (route.meta?.title as string) || '';
  return t === '工作台' ? '' : t;
});

function logout() {
  useTabsStore().reset(); // 换账号后不该看到上一个人开的页签
  auth.clearAuth();
  router.push('/login');
}
</script>

<style scoped>
.layout { height: 100vh; }

/* 侧边栏：靛蓝 */
.side {
  background: var(--indigo); display: flex; flex-direction: column;
  transition: width 0.2s var(--ease);
}
.logo {
  height: 60px; flex: none; display: flex; align-items: center; gap: 10px;
  padding: 0 20px; background: var(--indigo-d); color: #fff;
  overflow: hidden; white-space: nowrap;
}
.logo.mini { padding: 0; justify-content: center; }
.logo-mark-img {
  width: 34px; height: 34px; border-radius: 8px; background: #fff; padding: 3px;
  box-sizing: border-box; object-fit: contain; flex: none;
}
.logo-text {
  display: flex; flex-direction: column; line-height: 1.15;
  font-size: 18px; font-weight: 800; letter-spacing: 2px; font-style: italic;
}
.logo-text small { font-size: 10px; font-weight: 400; letter-spacing: 3px; font-style: normal; color: #8FB8AE; }
.side-menu { flex: 1; border-right: none; overflow-y: auto; overflow-x: hidden; }
/* 侧栏内滚动条弱化成半透明白 */
.side-menu::-webkit-scrollbar { width: 4px; }
.side-menu::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.18); }

/* 顶栏：白底米边 */
.topbar {
  height: 60px; background: #fff; border-bottom: 1px solid var(--gray-1);
  display: flex; align-items: center; justify-content: space-between; padding: 0 20px;
}
.company-picker, .shared-label { display: inline-flex; align-items: center; gap: 8px; margin: 0 12px; font-size: 13px; color: var(--gray-7); white-space: nowrap; }
.company-picker select { color: var(--indigo); border: 1px solid var(--gray-1); border-radius: var(--r); padding: 5px; max-width: min(260px, 37vw); background: #fff; font: inherit; }
.scope-status { padding: 30px; text-align: center; color: var(--gray-7); }
@media (max-width: 720px) { .company-picker span { display: none; } .company-picker { margin: 0 4px; } }
.top-left { margin-right: auto; display: flex; align-items: center; gap: 10px; min-width: 0; }
.side-toggle {
  display: flex; align-items: center; justify-content: center;
  width: 32px; height: 32px; border: none; border-radius: var(--r);
  background: transparent; color: var(--gray-5); font-size: 18px; cursor: pointer;
  transition: background-color 0.15s var(--ease), color 0.15s var(--ease);
}
.side-toggle:hover { background: var(--gray-0); color: var(--indigo); }
.crumb { font-size: 14px; color: var(--gray-9); font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.crumb-home { color: var(--gray-5); font-weight: 400; }
.crumb-sep { margin: 0 8px; color: var(--gray-3); }
.user-chip { display: flex; align-items: center; gap: 8px; cursor: pointer; font-size: 14px; color: var(--gray-7); outline: none; padding: 4px 8px; border-radius: 8px; transition: background-color 0.15s var(--ease); }
.user-chip:hover { background: var(--gray-0); }
.avatar {
  width: 30px; height: 30px; border-radius: 50%;
  background: var(--indigo); color: #fff;
  display: flex; align-items: center; justify-content: center; font-size: 14px; font-weight: 600;
}
.caret { color: var(--gray-3); font-size: 13px; }

/* 内容区：米白 */
.main { background: var(--canvas); padding: 20px 24px; }

@media (prefers-reduced-motion: reduce) {
  .side { transition: none; }
}
</style>
