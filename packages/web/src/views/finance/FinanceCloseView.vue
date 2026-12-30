<template>
  <div class="fin-page" v-loading="loading">
    <div class="fin-head">
      <div class="fin-head-title">
        <h1>月末结账</h1>
        <span class="fin-head-sub">执行结账前六项核查，自动生成损益结转凭证并维护期间状态</span>
      </div>
      <div class="fin-head-actions">
        <el-date-picker
          v-model="period"
          type="month"
          value-format="YYYY-MM"
          :clearable="false"
          style="width: 140px;"
          @change="reload"
        />
        <el-button @click="reload">刷新核查</el-button>
        <el-button
          v-if="state && state.status === 'CLOSED' && canReopenRole"
          type="warning"
          plain
          :disabled="!state.canReopen"
          :loading="reopening"
          @click="handleReopen"
        >
          重开本月（Q-10）
        </el-button>
        <el-button
          type="primary"
          :disabled="!state?.canClose"
          :loading="closing"
          @click="handleClose"
        >
          执行月末结账
        </el-button>
      </div>
    </div>

    <!-- 期间状态横幅 -->
    <div class="fin-hero">
      <div class="fin-hero-top">
        <div>
          <div class="fin-hero-kicker">
            <span class="fin-hero-dot" />
            {{ period }} 会计期间状态
          </div>
          <h2 class="fin-hero-title">{{ statusHeadline }}</h2>
          <p class="fin-hero-desc">{{ statusDesc }}</p>
        </div>
        <div class="fin-hero-cta">
          <el-tag :type="statusTagType" effect="dark" size="large">
            {{ statusLabel }}
          </el-tag>
          <el-button size="small" @click="goReport">前往财务报表</el-button>
        </div>
      </div>

      <div v-if="state" class="fin-close-meta">
        <span>阻断项通过：<b>{{ blockingPassedCount }} / {{ blockingTotalCount }}</b></span>
        <span>全部核查通过：<b>{{ passedCount }} / {{ state.checks.length }}</b></span>
        <span>次月已记账凭证：<b>{{ state.nextMonthPostedCount }}</b> 张</span>
        <span v-if="state.closedAt">结账时间：<b>{{ state.closedAt }}</b></span>
      </div>
    </div>

    <!-- 六项结账前核查 -->
    <div class="fin-panel">
      <div class="fin-panel-hd">
        <div class="fin-panel-title">结账前六项核查清单</div>
        <span style="font-size: 12.5px; color: #64748B;">阻断项须全部通过后方可结账，提示项供财务复核</span>
      </div>
      <div class="fin-panel-body">
        <div v-if="state" class="fin-check-grid">
          <div
            v-for="item in state.checks"
            :key="item.key"
            class="fin-check-card"
            :class="checkCardClass(item)"
          >
            <div class="fin-check-hd">
              <div class="fin-check-title">{{ item.label }}</div>
              <el-tag size="small" :type="item.ok ? 'success' : item.blocking ? 'danger' : 'warning'">
                {{ item.ok ? '已通过' : item.blocking ? '阻断未过' : '提示复核' }}
              </el-tag>
            </div>
            <div class="fin-check-detail">{{ item.detail }}</div>
            <div class="fin-check-ft">
              <span class="fin-check-kind">{{ item.blocking ? '阻断核查' : '提示复核' }}</span>
              <el-button link type="primary" size="small" @click="router.push(withFinancePeriod(item.route, period))">
                前往对应模块
              </el-button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 结转凭证与重开记录 -->
    <div class="fin-close-bottom-grid">
      <div class="fin-panel">
        <div class="fin-panel-hd">
          <div class="fin-panel-title">损益结转凭证</div>
          <span style="font-size: 12px; color: #64748B;">
            {{ isDecember ? '12 月同步结转未分配利润' : '结账时自动生成转字凭证' }}
          </span>
        </div>
        <div class="fin-panel-body">
          <div v-if="state && state.transferVouchers.length > 0" class="fin-transfer-list">
            <button
              v-for="v in state.transferVouchers"
              :key="v.id"
              type="button"
              class="fin-transfer-item"
              @click="openVoucher(v.id)"
            >
              <div class="fin-transfer-no fin-mono">{{ v.voucherWord }}-{{ padNo(v.voucherNo) }}</div>
              <div class="fin-transfer-memo">{{ v.memo }}</div>
              <span class="fin-transfer-link">查看凭证</span>
            </button>
          </div>
          <el-empty v-else description="本期尚未生成损益结转凭证" :image-size="60" />
        </div>
      </div>

      <div class="fin-panel">
        <div class="fin-panel-hd">
          <div class="fin-panel-title">期间重开记录（Q-10）</div>
          <el-tag size="small" :type="state?.canReopen ? 'warning' : 'info'">
            {{ state?.status === 'CLOSED' ? (state.canReopen ? '满足重开条件' : '次月已记账不可重开') : '未结账' }}
          </el-tag>
        </div>
        <div class="fin-panel-body">
          <div v-if="state?.reopenReason" class="fin-reopen-box">
            <div class="fin-reopen-label">最近一次重开原因</div>
            <div class="fin-reopen-text">{{ state.reopenReason }}</div>
          </div>
          <div v-else class="fin-reopen-empty">
            当前会计期间无重开记录。当次月尚未存在已记账凭证时，管理员、主管或财务可填写原因重开已结账期间。
          </div>
          <div v-if="state?.status === 'CLOSED' && !state.canReopen" class="fin-reopen-warn">
            次月已存在 {{ state.nextMonthPostedCount }} 张已记账凭证，禁止重开 {{ period }}，如需调整请于次月办理红字冲销。
          </div>
        </div>
      </div>
    </div>

    <!-- 底部独立业务规则说明区 -->
    <div class="fin-rules-divider">业务规则与核算口径说明</div>
    <div class="fin-rules-zone">
      <div class="fin-rules-hd" @click="showRules = !showRules">
        <h2>月末结账、损益结转与重开规则</h2>
        <span style="font-size: 12.5px; color: #64748B;">{{ showRules ? '收起说明' : '展开说明' }}</span>
      </div>
      <div v-show="showRules" class="fin-rules-grid">
        <div class="fin-rule-card">
          <h3>结账阻断与损益结转顺序</h3>
          <p>本期草稿凭证清零与总账明细账试算平衡为阻断项；银行未核销流水、退税待到账批次及跨月已批准未付报销为提示复核项。结账自动按损益末级科目余额生成 转-001 结转至 410301 本年利润，12 月同步生成 转-002 结转至 410406 未分配利润。</p>
        </div>
        <div class="fin-rule-card ok">
          <h3>Q-10 受限重开规则</h3>
          <p>仅管理员、主管与财务可在次月不存在已记账凭证的前提下，填写重开原因后执行重开操作。系统将移除当期自动生成的结转凭证并将期间状态置为已重开；若次月已有已记账凭证，差错须在次月红字冲销调整。</p>
        </div>
        <div class="fin-rule-card">
          <h3>外币调汇与跨月报销口径</h3>
          <p>按已确认口径（Q-08），月末不自动计提汇兑损益调汇凭证，有结汇按结汇汇率、无结汇按人工确认汇率核算。已批准未付报销（Q-01）留待次月付款时记账，不阻断当月结账。</p>
        </div>
      </div>
    </div>

    <PaperVoucherDialog v-model="paperVisible" :voucher-id="paperVoucherId" @changed="reload" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { UserRole, type FinPeriodCheckItem, type FinPeriodChecksResult } from '@i9/types';
import { financePeriodApi } from '@/api/finance';
import { useAuthStore } from '@/stores/auth';
import { resolveFinancePeriod, withFinancePeriod } from '@/utils/financePeriod';
import PaperVoucherDialog from './components/PaperVoucherDialog.vue';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const canReopenRole = computed(() => auth.hasRole(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.FINANCE));

const period = ref(resolveFinancePeriod(route.query.period));
const loading = ref(false);
const closing = ref(false);
const reopening = ref(false);
const showRules = ref(false);
const state = ref<FinPeriodChecksResult | null>(null);

const isDecember = computed(() => period.value.slice(5, 7) === '12');

const statusLabel = computed(() => {
  const s = state.value?.status;
  if (s === 'CLOSED') return '已结账';
  if (s === 'REOPENED') return '已重开';
  return '记账中';
});

const statusTagType = computed<'success' | 'warning' | 'info'>(() => {
  const s = state.value?.status;
  if (s === 'CLOSED') return 'success';
  if (s === 'REOPENED') return 'warning';
  return 'info';
});

const statusHeadline = computed(() => {
  if (!state.value) return '正在读取期间结账核查状态';
  if (state.value.status === 'CLOSED') return `${period.value} 已完成月末结账与损益结转`;
  if (state.value.status === 'REOPENED') return `${period.value} 当前处于重开调整状态`;
  return state.value.canClose
    ? `${period.value} 阻断核查已全部通过，可执行结账`
    : `${period.value} 存在阻断项未通过，请先处理后结账`;
});

const statusDesc = computed(() => {
  if (!state.value) return '正在汇总凭证、银行流水、退税批次及试算平衡数据。';
  if (state.value.status === 'CLOSED') {
    return state.value.canReopen
      ? '期间已结账并生成损益结转凭证；次月尚未记账，管理员、主管或财务可按需填写原因重开。'
      : `期间已结账；次月已有 ${state.value.nextMonthPostedCount} 张已记账凭证，本期已禁止重开。`;
  }
  if (state.value.status === 'REOPENED') {
    return state.value.reopenReason
      ? `重开原因：${state.value.reopenReason}。完成更正后请重新核查并执行结账。`
      : '请完成当期凭证补录或更正后重新执行月末结账。';
  }
  return '结账前须确保草稿凭证全部审核记账且总账明细账借贷平衡。';
});

const blockingTotalCount = computed(() => state.value?.checks.filter((c) => c.blocking).length ?? 0);
const blockingPassedCount = computed(() => state.value?.checks.filter((c) => c.blocking && c.ok).length ?? 0);
const passedCount = computed(() => state.value?.checks.filter((c) => c.ok).length ?? 0);

function padNo(n: number): string {
  return String(n).padStart(3, '0');
}

function checkCardClass(item: FinPeriodCheckItem): string {
  if (item.ok) return 'is-ok';
  return item.blocking ? 'is-block' : 'is-warn';
}

async function reload() {
  loading.value = true;
  try {
    state.value = await financePeriodApi.checks(period.value);
  } catch (e: any) {
    ElMessage.error(e?.message || '读取月末结账核查失败');
  } finally {
    loading.value = false;
  }
}

async function handleClose() {
  if (!state.value?.canClose) return;
  try {
    await ElMessageBox.confirm(
      `确认执行 ${period.value} 月末结账并自动生成损益结转凭证。${isDecember.value ? ' 12 月将同步结转本年利润至未分配利润。' : ''}`,
      '确认月末结账',
      { confirmButtonText: '确认结账', cancelButtonText: '取消', type: 'warning' },
    );
  } catch {
    return;
  }

  closing.value = true;
  try {
    state.value = await financePeriodApi.close(period.value);
    ElMessage.success(`${period.value} 已完成月末结账`);
  } catch (e: any) {
    ElMessage.error(e?.message || '执行月末结账失败');
  } finally {
    closing.value = false;
  }
}

async function handleReopen() {
  if (!state.value?.canReopen) return;
  let reason = '';
  try {
    const res = await ElMessageBox.prompt(
      `重开 ${period.value} 将移除本期自动生成的损益结转凭证，并将期间置为已重开状态。请填写重开原因。`,
      '重开会计期间确认（Q-10）',
      {
        inputPlaceholder: '例如：补录当月银行手续费凭证',
        confirmButtonText: '确认重开',
        cancelButtonText: '取消',
        inputValidator: (v) => (v && v.trim().length > 0 ? true : '请填写重开原因'),
      },
    );
    reason = res.value.trim();
  } catch {
    return;
  }

  reopening.value = true;
  try {
    state.value = await financePeriodApi.reopen(period.value, reason);
    ElMessage.success(`已重开会计期间 ${period.value}`);
  } catch (e: any) {
    ElMessage.error(e?.message || '重开会计期间失败');
  } finally {
    reopening.value = false;
  }
}

function goReport() {
  router.push({ path: '/finance/report', query: { period: period.value } });
}

const paperVisible = ref(false);
const paperVoucherId = ref<number | null>(null);
function openVoucher(id: number) {
  paperVoucherId.value = id;
  paperVisible.value = true;
}

onMounted(reload);
</script>

<style scoped>
.fin-close-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 20px;
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid rgba(255, 255, 255, 0.16);
  font-size: 13px;
  color: rgba(255, 255, 255, 0.85);
  position: relative;
  z-index: 1;
}
.fin-close-meta b {
  color: #FFFFFF;
  font-variant-numeric: tabular-nums;
}

.fin-check-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.fin-check-card {
  border: 1px solid #E5E0D5;
  border-top: 3px solid #94A3B8;
  border-radius: 10px;
  background: #FFFFFF;
  padding: 14px 15px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  transition: transform 180ms cubic-bezier(0.23, 1, 0.32, 1), box-shadow 180ms cubic-bezier(0.23, 1, 0.32, 1);
}
@media (hover: hover) and (pointer: fine) {
  .fin-check-card:hover {
    transform: translateY(-1px);
    box-shadow: 0 6px 16px rgba(21, 42, 69, 0.08);
  }
}
.fin-check-card.is-ok { border-top-color: #3E8E7E; }
.fin-check-card.is-warn { border-top-color: #D97706; background: #FFFDF8; }
.fin-check-card.is-block { border-top-color: #B45309; background: #FFF8F5; }
.fin-check-hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.fin-check-title {
  font-size: 13.5px;
  font-weight: 600;
  color: #152A45;
}
.fin-check-detail {
  font-size: 12.5px;
  color: #475569;
  line-height: 1.5;
  min-height: 36px;
}
.fin-check-ft {
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-top: 1px dashed #E5E0D5;
  padding-top: 8px;
}
.fin-check-kind {
  font-size: 11.5px;
  color: #64748B;
}

.fin-close-bottom-grid {
  display: grid;
  grid-template-columns: 1.2fr 1fr;
  gap: 14px;
}
.fin-transfer-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.fin-transfer-item {
  width: 100%;
  display: grid;
  grid-template-columns: 92px 1fr auto;
  align-items: center;
  gap: 10px;
  padding: 11px 13px;
  border-radius: 9px;
  border: 1px solid #E5E0D5;
  background: #FAF7F0;
  text-align: left;
  cursor: pointer;
  transition: background-color 180ms cubic-bezier(0.23, 1, 0.32, 1), border-color 180ms cubic-bezier(0.23, 1, 0.32, 1), transform 140ms cubic-bezier(0.23, 1, 0.32, 1);
}
.fin-transfer-item:hover {
  background: #F5EDDC;
  border-color: #C9D3DF;
}
.fin-transfer-item:active {
  transform: scale(0.99);
}
.fin-transfer-no {
  font-size: 13px;
  font-weight: 700;
  color: #1E3A5F;
}
.fin-transfer-memo {
  font-size: 13px;
  color: #334155;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.fin-transfer-link {
  font-size: 12px;
  color: #1E3A5F;
  font-weight: 600;
}

.fin-reopen-box {
  border: 1px solid #F3D9BA;
  background: #FFFDF8;
  border-radius: 9px;
  padding: 12px 14px;
}
.fin-reopen-label {
  font-size: 12px;
  color: #9A5B25;
  margin-bottom: 4px;
}
.fin-reopen-text {
  font-size: 13px;
  color: #334155;
  line-height: 1.55;
}
.fin-reopen-empty {
  font-size: 13px;
  color: #64748B;
  line-height: 1.6;
}
.fin-reopen-warn {
  margin-top: 10px;
  padding: 9px 12px;
  border-radius: 8px;
  background: #FEF2F2;
  color: #991B1B;
  font-size: 12.5px;
  line-height: 1.5;
}

@media (prefers-reduced-motion: reduce) {
  .fin-check-card,
  .fin-transfer-item {
    transition: none;
  }
  .fin-check-card:hover,
  .fin-transfer-item:active {
    transform: none;
  }
}
@media (max-width: 1120px) {
  .fin-check-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .fin-close-bottom-grid { grid-template-columns: 1fr; }
}
</style>
