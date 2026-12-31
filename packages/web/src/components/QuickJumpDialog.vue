<template>
  <el-dialog
    v-model="open"
    width="min(520px, 92vw)"
    :show-close="false"
    class="quick-jump-dialog"
    align-center
    append-to-body
    @opened="focusInput"
  >
    <div class="qj-box">
      <div class="qj-search">
        <el-icon class="qj-ico"><Search /></el-icon>
        <input
          ref="inputRef"
          v-model="keyword"
          type="text"
          class="qj-input"
          placeholder="搜索模块或新建入口（如：订单、发票、退税）"
          aria-label="快捷跳转搜索"
          @keydown.down.prevent="move(1)"
          @keydown.up.prevent="move(-1)"
          @keydown.enter.prevent="confirm"
          @keydown.esc.prevent="open = false"
        />
        <kbd class="qj-kbd">ESC</kbd>
      </div>
      <div v-if="filtered.length" class="qj-list" role="listbox">
        <button
          v-for="(item, idx) in filtered"
          :key="item.path"
          type="button"
          role="option"
          :aria-selected="idx === activeIndex"
          class="qj-item"
          :class="{ active: idx === activeIndex }"
          @mouseenter="activeIndex = idx"
          @click="go(item.path)"
        >
          <span class="qj-group">{{ item.group }}</span>
          <span class="qj-label">{{ item.title }}</span>
          <span class="qj-path">{{ item.path }}</span>
        </button>
      </div>
      <div v-else class="qj-empty">未找到匹配的模块</div>
      <div class="qj-foot">
        <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
        <span><kbd>Enter</kbd> 打开</span>
        <span><kbd>ESC</kbd> 关闭</span>
      </div>
    </div>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Search } from '@element-plus/icons-vue';
import { useAuthStore } from '@/stores/auth';
import { UserRole } from '@i9/types';

interface JumpItem {
  title: string;
  path: string;
  group: string;
  menu?: string;
  adminOnly?: boolean;
  financeOnly?: boolean;
  keywords?: string;
}

const open = defineModel<boolean>({ default: false });
const router = useRouter();
const auth = useAuthStore();
const keyword = ref('');
const activeIndex = ref(0);
const inputRef = ref<HTMLInputElement>();

const ALL_ITEMS: JumpItem[] = [
  { title: '工作台', path: '/dashboard', group: '常用', keywords: '首页 dashboard gzt' },
  { title: '样衣管理', path: '/samples', group: '业务流程', menu: 'samples', keywords: 'sample yy' },
  { title: '新建样衣', path: '/samples/new', group: '快捷新建', menu: 'samples', keywords: 'new sample xjyy' },
  { title: '客户报价', path: '/quotes', group: '业务流程', menu: 'quotes', keywords: 'quote bj' },
  { title: '新建报价', path: '/quotes/new', group: '快捷新建', menu: 'quotes', keywords: 'new quote xjbj' },
  { title: '订单管理', path: '/orders', group: '业务流程', menu: 'orders', keywords: 'order dd' },
  { title: '新建订单', path: '/orders/new', group: '快捷新建', menu: 'orders', keywords: 'new order xjdd' },
  { title: '合同管理', path: '/contracts', group: '业务流程', menu: 'contracts', keywords: 'contract ht' },
  { title: '新建合同', path: '/contracts/new', group: '快捷新建', menu: 'contracts', keywords: 'new contract xjht' },
  { title: '对账管理', path: '/reconciliations', group: '业务流程', menu: 'reconciliations', keywords: 'reconcile dz' },
  { title: '付款管理', path: '/payments', group: '资金与结算', menu: 'payments', keywords: 'payment fk yf' },
  { title: '结算清单', path: '/settlements', group: '资金与结算', menu: 'settlements', keywords: 'settlement js' },
  { title: '出口发票', path: '/export-invoices', group: '资金与结算', menu: 'export-invoices', keywords: 'invoice ckfp' },
  { title: '出口退税', path: '/export-tax', group: '资金与结算', menu: 'export-tax', keywords: 'tax ckts' },
  { title: '报表统计', path: '/reports', group: '资金与结算', menu: 'reports', keywords: 'report bbtj' },
  { title: '工厂管理', path: '/factories', group: '基础资料', menu: 'factories', keywords: 'factory gc gys' },
  { title: '客户管理', path: '/customers', group: '基础资料', menu: 'customers', keywords: 'customer kh' },
  { title: '本司主体', path: '/company-profiles', group: '基础资料', menu: 'company-profiles', keywords: 'company zt' },
  { title: '字典维护', path: '/dicts', group: '基础资料', menu: 'dicts', keywords: 'dict zd' },
  { title: '历史单据待归类', path: '/history-classification', group: '基础资料', keywords: 'history gl' },
  { title: '财务工作台', path: '/finance/dashboard', group: '财务核算', menu: 'finance-dashboard', financeOnly: true },
  { title: '银行流水与出纳', path: '/finance/bank', group: '财务核算', menu: 'finance-bank', financeOnly: true },
  { title: '发票与抵扣', path: '/finance/invoice', group: '财务核算', menu: 'finance-invoice', financeOnly: true },
  { title: '工资与个税', path: '/finance/wage', group: '财务核算', menu: 'finance-wage', financeOnly: true },
  { title: '员工报销', path: '/finance/reimburse', group: '财务核算', menu: 'finance-reimburse', financeOnly: true },
  { title: '会计凭证', path: '/finance/voucher', group: '财务核算', menu: 'finance-voucher', financeOnly: true },
  { title: '会计账簿', path: '/finance/ledger', group: '财务核算', menu: 'finance-ledger', financeOnly: true },
  { title: '月末结账', path: '/finance/close', group: '财务核算', menu: 'finance-close', financeOnly: true },
  { title: '财务报表', path: '/finance/report', group: '财务核算', menu: 'finance-report', financeOnly: true },
  { title: '账套与科目', path: '/finance/setup', group: '财务核算', menu: 'finance-setup', financeOnly: true },
  { title: 'AI工具集', path: '/ai-tools', group: '工具与运维', menu: 'ai-tools', keywords: 'ai qg' },
  { title: '清关单据生成', path: '/ai-tools/customs-docs', group: '工具与运维', menu: 'ai-tools', keywords: 'customs qgdj' },
  { title: '反馈管理', path: '/feedbacks', group: '工具与运维', menu: 'feedbacks', keywords: 'feedback fk' },
  { title: '系统报错', path: '/error-logs', group: '工具与运维', adminOnly: true, keywords: 'error log bc' },
  { title: '账号管理', path: '/accounts', group: '工具与运维', menu: 'accounts', keywords: 'account zh' },
];

const accessible = computed(() => ALL_ITEMS.filter((it) => {
  if (it.adminOnly && !auth.hasRole(UserRole.ADMIN)) return false;
  if (it.financeOnly && !auth.hasRole(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE)) return false;
  if (it.menu && !auth.canMenu(it.menu)) return false;
  return true;
}));

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  if (!kw) return accessible.value.slice(0, 14);
  return accessible.value.filter((it) =>
    `${it.title} ${it.group} ${it.path} ${it.keywords ?? ''}`.toLowerCase().includes(kw),
  );
});

watch(keyword, () => { activeIndex.value = 0; });
watch(open, (val) => {
  if (val) {
    keyword.value = '';
    activeIndex.value = 0;
  }
});

function focusInput() {
  nextTick(() => inputRef.value?.focus());
}
function move(delta: number) {
  const len = filtered.value.length;
  if (!len) return;
  activeIndex.value = (activeIndex.value + delta + len) % len;
}
function confirm() {
  const target = filtered.value[activeIndex.value];
  if (target) go(target.path);
}
function go(path: string) {
  open.value = false;
  router.push(path);
}
</script>

<style scoped>
:global(.quick-jump-dialog .el-dialog__header) { display: none; }
:global(.quick-jump-dialog .el-dialog__body) { padding: 0; overflow: hidden; }
.qj-box { display: flex; flex-direction: column; }
.qj-search {
  display: flex; align-items: center; gap: 10px;
  padding: 14px 16px; border-bottom: 1px solid var(--gray-1);
}
.qj-ico { color: var(--indigo); font-size: 18px; flex: none; }
.qj-input {
  flex: 1; min-width: 0; border: 0; outline: none; background: transparent;
  font: inherit; font-size: 15px; color: var(--gray-9);
}
.qj-input::placeholder { color: var(--gray-3); }
.qj-kbd, .qj-foot kbd {
  display: inline-flex; align-items: center; justify-content: center;
  min-width: 22px; height: 20px; padding: 0 5px;
  border: 1px solid var(--gray-1); border-radius: 4px;
  background: var(--gray-0); color: var(--gray-5);
  font-family: var(--font-mono); font-size: 11px;
}
.qj-list { max-height: 360px; overflow-y: auto; padding: 6px; }
.qj-item {
  width: 100%; display: flex; align-items: center; gap: 10px;
  padding: 9px 12px; border: 0; border-radius: var(--r-md);
  background: transparent; color: var(--gray-9); font: inherit;
  cursor: pointer; text-align: left;
  transition: background-color 0.12s var(--ease-out);
}
.qj-item.active { background: var(--el-color-primary-light-9); color: var(--indigo); }
.qj-group {
  flex: none; font-size: 11.5px; color: var(--gray-5);
  background: var(--gray-0); border-radius: 4px; padding: 2px 6px;
}
.qj-item.active .qj-group { background: #fff; color: var(--indigo); }
.qj-label { flex: 1; min-width: 0; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.qj-path { flex: none; font-family: var(--font-mono); font-size: 11.5px; color: var(--gray-3); }
.qj-empty { padding: 36px 16px; text-align: center; font-size: 13.5px; color: var(--gray-5); }
.qj-foot {
  display: flex; align-items: center; gap: 16px;
  padding: 9px 16px; border-top: 1px solid var(--gray-0);
  background: var(--canvas); font-size: 12px; color: var(--gray-5);
}
.qj-foot span { display: inline-flex; align-items: center; gap: 4px; }
</style>
