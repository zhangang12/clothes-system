<template>
  <div class="portal-contracts">
    <van-tabs v-model:active="activeTab" sticky :offset-top="46" :swipe-threshold="7" @change="onTabChange">
      <van-tab title="全部" name="" />
      <van-tab title="待盖章" name="PUSHED" />
      <van-tab title="待发货" name="STAMPED" />
      <van-tab title="待对账" name="SHIPPING" />
      <van-tab title="待开票" name="RECONCILED" />
      <van-tab title="已完成" name="COMPLETED" />
    </van-tabs>

    <div class="merge-bar">
      <van-button size="small" type="primary" plain round icon="logistics" :loading="mergeOpening" @click="openMergeShip">
        合并发货（跨合同）
      </van-button>
      <van-button size="small" type="primary" plain round icon="balance-list-o" :loading="invoiceOpening" @click="openMergeInvoice">
        合并开票（一张发票）
      </van-button>
    </div>

    <van-dialog
      v-model:show="showInvoiceDialog"
      title="合并开票"
      show-cancel-button
      confirm-button-text="提交发票"
      :confirm-button-disabled="invoiceSubmitting || !!invoiceHint"
      :before-close="handleMergeInvoiceClose"
    >
      <div class="merge-form">
        <div class="rec-hint">勾选这张发票包含的对账单（支持同一合同多张或跨合同多张合并）。发票金额须等于所选对账金额合计。</div>
        <div v-for="c in invoiceCandidates" :key="invoiceCandidateKey(c)" class="merge-row">
          <van-checkbox
            :model-value="invoiceSelected.includes(invoiceCandidateKey(c))"
            :disabled="!c.selectable || differentInvoiceCompany(c)"
            shape="square" icon-size="16px"
            @click="c.selectable && !differentInvoiceCompany(c) && toggleInvoice(invoiceCandidateKey(c))"
          >
            <span class="merge-label">{{ c.contract_no }}<span v-if="c.reconcile_no" class="merge-sub"> · {{ c.reconcile_no }}</span><span v-if="c.style_nos" class="merge-sub"> {{ c.style_nos }}</span></span>
            <span class="merge-sub">{{ c.company_name }}</span>
            <span v-if="differentInvoiceCompany(c)" class="merge-sub">（须按公司分别开票）</span>
            <span v-if="!c.selectable" class="merge-sub">（{{ c.reason }}）</span>
          </van-checkbox>
          <span v-if="c.amount != null" class="merge-amt">¥{{ Number(c.amount).toFixed(2) }}</span>
        </div>
        <van-empty v-if="!invoiceCandidates.length" description="暂无待开票的对账单" image="search" />
        <div class="merge-total">已选 {{ invoiceSelected.length }} 张，对账金额合计 <b>¥{{ invoiceTotal.toFixed(2) }}</b></div>
        <van-field v-model="invoiceForm.invoice_no" label="发票号" placeholder="必填" required />
        <van-field v-model="invoiceForm.invoice_amount" label="发票金额" type="number" placeholder="须等于合计" required />
        <div class="invoice-upload">
          <span class="upload-label">发票附件（可多选，也可分次添加）</span>
          <van-uploader v-model="invoiceFiles" :after-read="onMergeInvoiceRead" multiple accept="image/*,.pdf" result-type="file" upload-text="发票照片/PDF" :disabled="invoiceSubmitting || !invoiceCompany" />
        </div>
        <div v-if="invoiceHint || !invoiceCompany" class="rec-hint" role="status">{{ invoiceHint || '请先选择开票合同，再添加原件。' }}</div>
        <van-field v-model="invoiceForm.remark" label="备注" placeholder="可选" />
      </div>
    </van-dialog>

    <van-dialog
      v-model:show="showMergeDialog"
      title="合并发货"
      show-cancel-button
      confirm-button-text="确认发货"
      :confirm-button-disabled="mergeSubmitting"
      :before-close="handleMergeClose"
    >
      <div class="merge-form">
        <div class="rec-hint">勾选要一起发货的合同（须已盖章/发货中，同一物流单）</div>
        <div v-for="c in mergeCandidates" :key="c.id" class="merge-row">
          <van-checkbox
            :model-value="mergeSelected.includes(c.id)"
            shape="square" icon-size="16px"
            @click="toggleMerge(c.id)"
          >
            <span class="merge-label">{{ c.contract_no }}<span v-if="c.style_nos" class="merge-sub"> {{ c.style_nos }}</span></span>
          </van-checkbox>
          <van-field
            v-if="mergeSelected.includes(c.id)"
            v-model="mergeQty[c.id]" type="number" placeholder="数量" class="merge-input"
          />
        </div>
        <van-empty v-if="!mergeCandidates.length" description="暂无可发货合同" image="search" />
        <van-field v-model="mergeForm.ship_address" label="收货地址" placeholder="可填统一收货地址(选填)" />
        <van-field v-model="mergeForm.express_company" label="快递公司" placeholder="必填" required />
        <van-field v-model="mergeForm.express_no" label="快递单号" placeholder="必填" required />
        <van-field v-model="mergeForm.remark" label="备注" placeholder="可选" />
      </div>
    </van-dialog>

    <van-pull-refresh v-model="refreshing" class="contracts-pull" @refresh="onRefresh">
      <div v-if="refreshFailed" class="refresh-failed" role="status">
        <span>刷新失败，当前显示上次的合同。</span>
        <van-button size="small" plain type="primary" @click="loadMore">重新加载</van-button>
      </div>
      <div v-if="loading && !list.length" class="skeleton-list" aria-busy="true">
        <div v-for="n in 3" :key="n" class="sk-card">
          <div class="sk-line sk-title"></div>
          <div class="sk-line sk-body"></div>
          <div class="sk-line sk-short"></div>
        </div>
      </div>
      <van-list
        v-model:loading="loading"
        v-model:error="loadError"
        :error-text="refreshFailed ? '' : (list.length ? '更多合同加载失败，点击重试' : '合同列表加载失败，点击重试')"
        :finished="finished"
        :finished-text="list.length ? '已显示全部合同' : ''"
        @load="loadMore"
      >
        <router-link v-for="c in list" :key="c.id" class="contract-card" :class="'edge-' + c.portal_status" :to="`/portal/contracts/${c.id}`">
          <div class="card-header">
            <span class="contract-no">{{ c.contract_no }}</span>
            <span class="card-badges">
              <span v-if="Number(c.revision_count) > 0" class="revised-pill">明细已变更</span>
              <span class="status-pill" :class="'st-' + c.portal_status">{{ statusLabel(c.portal_status) }}</span>
            </span>
          </div>
          <div class="card-body">
            <span class="type-label">{{ typeLabel(c.type) }}</span>
            <span v-if="c.style_nos" class="style-nos">款号 {{ c.style_nos }}</span>
            <span class="amount">{{ fmtCurrency(c.total_amount, c.currency) }}</span>
          </div>
          <div class="card-footer">
            <span>账期 {{ c.account_period_days }} 天</span>
            <span class="card-link">{{ actionable(c.portal_status) ? '进入处理' : '查看合同' }}<van-icon name="arrow" /></span>
          </div>
        </router-link>
        <van-empty v-if="finished && !list.length" :description="activeTab ? '暂无' + statusLabel(activeTab) + '合同' : '暂无合同记录'" image="search" />
      </van-list>
    </van-pull-refresh>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, getCurrentInstance } from 'vue';
import { showConfirmDialog, showSuccessToast } from 'vant';
import { portalContractApi } from '../api/contract';
import { fmtCurrency } from '../utils/format';
import { useInvoiceOriginal } from '../utils/invoiceOriginal';
import { pickedTotal, mergeInvoiceError, invoiceCandidateKey, type InvoiceableContract } from '../utils/mergeInvoice';

const vmGlobals = getCurrentInstance()?.appContext.config.globalProperties as { $route?: any; $router?: any } | undefined;
const route = vmGlobals?.$route ?? null;
const router = vmGlobals?.$router ?? null;
const list = ref<any[]>([]);
const loading = ref(false);
const finished = ref(false);
const refreshing = ref(false);
const mergeOpening = ref(false);
const invoiceOpening = ref(false);
const activeTab = ref(typeof route?.query?.status === 'string' ? route.query.status : '');
// 待我处理(P2#27):待盖章/待发货/待对账/待开票=可操作,已完成=仅查看
const actionable = (st: string) => ['PUSHED', 'STAMPED', 'SHIPPING', 'RECONCILED'].includes(st);

// ── 跨合同合并发货(P3#29) ──
const showMergeDialog = ref(false);
const mergeSubmitting = ref(false);
const mergeCandidates = ref<any[]>([]);
const mergeSelected = ref<number[]>([]);
const mergeQty = ref<Record<number, string>>({});
const mergeForm = ref({ express_company: '', express_no: '', ship_address: '', remark: '' });
async function openMergeShip() {
  if (mergeOpening.value) return;
  mergeOpening.value = true;
  try {
    const res: any = await portalContractApi.list({ page: 1, size: 100 });
    const all = res?.data ?? [];
    mergeCandidates.value = all.filter((c: any) => ['STAMPED', 'SHIPPING'].includes(c.portal_status));
    mergeSelected.value = [];
    mergeQty.value = {};
    mergeForm.value = { express_company: '', express_no: '', ship_address: '', remark: '' };
    showMergeDialog.value = true;
  } catch { /* 拦截器已提示 */ }
  finally { mergeOpening.value = false; }
}
function toggleMerge(id: number) {
  const i = mergeSelected.value.indexOf(id);
  if (i >= 0) mergeSelected.value.splice(i, 1);
  else mergeSelected.value.push(id);
}
async function handleMergeClose(action: string) {
  if (action === 'cancel') return true;
  if (mergeSubmitting.value) return false; // 防连点(M12):提交中忽略重复确认
  const entries = mergeSelected.value
    .filter((id) => Number(mergeQty.value[id]) > 0)
    // bigint 主键经 mysql2 出来是字符串,提交时与 qty 一样 Number() 归一(H7)
    .map((id) => ({ contract_id: Number(id), qty: Number(mergeQty.value[id]) }));
  if (entries.length < 2) {
    showConfirmDialog({ title: '提示', message: '请至少勾选 2 张合同并填写数量', showCancelButton: false });
    return false;
  }
  if (!mergeForm.value.express_company.trim() || !mergeForm.value.express_no.trim()) {
    showConfirmDialog({ title: '提示', message: '请填写物流信息（快递公司与单号）', showCancelButton: false });
    return false;
  }
  mergeSubmitting.value = true;
  try {
    const res: any = await portalContractApi.mergeShip({
      express_company: mergeForm.value.express_company,
      express_no: mergeForm.value.express_no,
      ship_address: mergeForm.value.ship_address || undefined,
      remark: mergeForm.value.remark || undefined,
      entries,
    });
    const d = res?.data ?? res;
    showSuccessToast(`合并发货成功（组号 ${d.merge_no ?? ''}，${d.count} 张合同）`);
    onRefresh();
    return true;
  } catch (e: any) {
    showConfirmDialog({ title: '发货失败', message: e?.response?.data?.msg ?? '请稍后重试', showCancelButton: false });
    return false;
  } finally {
    mergeSubmitting.value = false;
  }
}
// ── #135 + #232/#233 合并开票：一张发票开多张对账单（同合同或跨合同均可） ──
const showInvoiceDialog = ref(false);
const invoiceSubmitting = ref(false);
const invoiceCandidates = ref<InvoiceableContract[]>([]);
const invoiceSelected = ref<number[]>([]);
const invoiceCompany = computed(() => invoiceCandidates.value.find(c => invoiceSelected.value.includes(invoiceCandidateKey(c)))?.company_id);
const { files: invoiceFiles, url: invoiceUrl, hint: invoiceHint, upload: onMergeInvoiceRead } = useInvoiceOriginal(() => Number(invoiceCompany.value));
const invoiceForm = ref({ invoice_no: '', invoice_amount: '', remark: '' });
const invoiceTotal = computed(() => pickedTotal(invoiceCandidates.value, invoiceSelected.value));
async function openMergeInvoice() {
  if (invoiceOpening.value) return;
  invoiceOpening.value = true;
  try {
    const res: any = await portalContractApi.invoiceable();
    invoiceCandidates.value = ((res?.data ?? res) ?? []).map((c: any) => ({
      ...c,
      contract_id: Number(c.contract_id),
      reconcile_id: c.reconcile_id != null ? Number(c.reconcile_id) : null,
    }));
    invoiceSelected.value = [];
    invoiceFiles.value = [];
  } catch {
    invoiceOpening.value = false;
    return;
  } finally {
    invoiceOpening.value = false;
  }
  invoiceForm.value = { invoice_no: '', invoice_amount: '', remark: '' };
  showInvoiceDialog.value = true;
}
function differentInvoiceCompany(contract: InvoiceableContract) {
  const first = invoiceCandidates.value.find(c => invoiceCandidateKey(c) === invoiceSelected.value[0]);
  return !!first && first.company_id !== contract.company_id;
}
function toggleInvoice(id: number) {
  const i = invoiceSelected.value.indexOf(id);
  if (i >= 0) invoiceSelected.value.splice(i, 1);
  else invoiceSelected.value.push(id);
  // 金额默认跟着合计走，供应商核对发票上的数字即可
  invoiceForm.value.invoice_amount = invoiceTotal.value ? invoiceTotal.value.toFixed(2) : '';
}
async function handleMergeInvoiceClose(action: string) {
  if (action === 'cancel') return true;
  if (invoiceSubmitting.value || invoiceHint.value) return false;
  const err = mergeInvoiceError({
    picked: invoiceSelected.value, invoiceNo: invoiceForm.value.invoice_no,
    invoiceAmount: invoiceForm.value.invoice_amount, total: invoiceTotal.value,
  });
  if (err) { showConfirmDialog({ title: '提示', message: err, showCancelButton: false }); return false; }
  const pickedItems = invoiceCandidates.value.filter(c => invoiceSelected.value.includes(invoiceCandidateKey(c)));
  const useRecIds = pickedItems.every(c => c.reconcile_id != null);
  invoiceSubmitting.value = true;
  try {
    const res: any = await portalContractApi.mergeInvoice({
      ...(useRecIds
        ? { reconcile_ids: pickedItems.map(c => Number(c.reconcile_id)) }
        : { contract_ids: invoiceSelected.value.map(Number) }),
      invoice_no: invoiceForm.value.invoice_no.trim(),
      invoice_amount: Number(invoiceForm.value.invoice_amount),
      invoice_url: invoiceUrl.value || undefined,
      remark: invoiceForm.value.remark || undefined,
    });
    const d = res?.data ?? res;
    showSuccessToast(`已提交发票（${d.count} 张对账单）`);
    onRefresh();
    return true;
  } catch (e: any) {
    showConfirmDialog({ title: '提交失败', message: e?.response?.data?.msg ?? '请稍后重试', showCancelButton: false });
    return false;
  } finally {
    invoiceSubmitting.value = false;
  }
}

const page = ref(1);
const PAGE_SIZE = 20;
const loadError = ref(false);
const refreshFailed = computed(() => loadError.value && page.value === 1 && list.value.length > 0);
let activeRequest: symbol | null = null;

function statusLabel(s: string) {
  return ({ PUSHED: '待盖章', STAMPED: '待发货', SHIPPING: '待对账', RECONCILED: '待开票', COMPLETED: '已完成' } as Record<string, string>)[s] ?? s;
}
function typeLabel(t: string) {
  return ({ MATERIAL: '材料合同', PROCESS: '加工合同', SUPPLEMENT: '补料合同' } as Record<string, string>)[t] ?? t;
}

async function loadMore() {
  if (activeRequest || finished.value) return;
  const request = Symbol();
  activeRequest = request;
  loading.value = true;
  loadError.value = false;
  const requestedPage = page.value;
  const params: Record<string, unknown> = { page: requestedPage, size: PAGE_SIZE };
  if (activeTab.value) params.portal_status = activeTab.value;
  try {
    const result: { data: any[]; total?: number } = await portalContractApi.list(params);
    if (activeRequest !== request) return;
    const items = result.data ?? [];
    if (requestedPage === 1) list.value = items;
    else list.value.push(...items);
    finished.value = !items.length || list.value.length >= (result.total ?? 0);
    page.value = requestedPage + 1;
  } catch {
    if (activeRequest === request) loadError.value = true;
  } finally {
    if (activeRequest === request) {
      activeRequest = null;
      loading.value = false;
      refreshing.value = false;
    }
  }
}

function onRefresh() {
  // 保留当前合同至第一页刷新成功。切换状态或再次刷新时，前一次响应即失效。
  activeRequest = null;
  page.value = 1;
  finished.value = false;
  return loadMore();
}

function onTabChange() {
  if (router?.replace && route?.query) {
    const query: Record<string, any> = { ...route.query };
    if (activeTab.value) query.status = activeTab.value;
    else delete query.status;
    void router.replace({ query });
  }
  list.value = [];
  refreshing.value = false;
  return onRefresh();
}

</script>

<style scoped>
.portal-contracts { background: var(--dx-canvas, #FBF8F2); min-height: calc(100dvh - 46px); padding-bottom: calc(64px + env(safe-area-inset-bottom, 0px)); }
.portal-contracts :deep(.van-tab) { padding: 0 4px; font-size: 13px; }
.contracts-pull { min-height: calc(100dvh - 150px); }
.skeleton-list { padding: 12px; display: grid; gap: 12px; }
.sk-card { background: #fff; border-radius: 12px; padding: 16px; box-shadow: 0 1px 4px rgba(35, 52, 58, 0.05); display: grid; gap: 10px; }
.sk-line { height: 12px; border-radius: 6px; background: linear-gradient(90deg, #f2ede3 25%, #ebe4d6 50%, #f2ede3 75%); background-size: 200% 100%; animation: sk-pulse 1.4s ease-in-out infinite; }
.sk-title { width: 52%; height: 15px; }
.sk-body { width: 88%; }
.sk-short { width: 64%; }
@keyframes sk-pulse { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }
@media (prefers-reduced-motion: reduce) { .sk-line { animation: none; } }
.contract-card {
  display: block;
  color: inherit;
  text-decoration: none;
  background: #fff;
  margin: 12px;
  border-radius: 12px;
  padding: 14px 16px;
  border-left: 4px solid transparent;
  box-shadow: 0 1px 4px rgba(35, 52, 58, 0.06);
  transition: transform 0.12s cubic-bezier(0.23, 1, 0.32, 1), box-shadow 0.12s ease, background-color 0.12s ease;
}
.contract-card:active { background: #f5f9f7; transform: scale(0.985); }
/* 左侧色条 = 当前阶段颜色，翻列表时一眼分层 */
.edge-PUSHED { border-left-color: var(--dx-amber, #C8901E); }
.edge-STAMPED { border-left-color: var(--dx-rust, #D17A40); }
.edge-SHIPPING { border-left-color: var(--dx-green, #2E8B78); }
.edge-RECONCILED { border-left-color: #4A6572; }
.edge-COMPLETED { border-left-color: #C4C8CC; }
.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}
.contract-no { min-width: 0; overflow-wrap: anywhere; font-size: 15px; font-weight: 600; color: #23343A; }
.status-pill {
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 500;
  flex: none;
}
.card-badges { display: inline-flex; align-items: center; gap: 6px; flex: none; }
.revised-pill {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: #fff7ed;
  color: #9a3412;
  border: 1px solid #fed7aa;
  flex: none;
}
.st-PUSHED { background: #FBF1DA; color: #8A5804; }
.st-STAMPED { background: #FBE8DD; color: #8F4A1E; }
.st-SHIPPING { background: #E6F3EE; color: #1B5E4F; }
.st-RECONCILED { background: #E9EEF1; color: #364F5A; }
.st-COMPLETED { background: #F1F2F3; color: #5A5E63; }
.card-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 4px 8px;
  align-items: center;
  margin-bottom: 6px;
}
.type-label { font-size: 13px; color: #575b60; }
.style-nos { grid-column: 1 / -1; grid-row: 2; font-size: 13px; color: #575b60; overflow-wrap: anywhere; }
.amount { grid-column: 2; grid-row: 1; font-size: 16px; font-weight: 600; color: #9A4E1F; font-variant-numeric: tabular-nums; }
.card-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 12px;
  color: #6F7178;
}
.card-link { display: inline-flex; align-items: center; gap: 4px; min-height: 28px; font-weight: 600; color: var(--dx-green-d); }
.refresh-failed { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin: 12px; padding: 10px 12px; background: #fff; border-radius: 8px; font-size: 13px; }
.merge-bar { padding: 10px 12px 2px; display: flex; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
.merge-amt { font-size: 13px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.merge-total { padding: 8px 16px; font-size: 13px; }
.invoice-upload { display: flex; align-items: flex-start; gap: 12px; padding: 10px 16px; }
.upload-label { font-size: 14px; color: #646566; width: 6.2em; flex-shrink: 0; }
.merge-form { max-height: 60dvh; overflow-y: auto; padding-bottom: 8px; }
.merge-row { display: flex; align-items: center; justify-content: space-between; padding: 8px 16px; gap: 8px; }
.merge-label { display: block; font-size: 13px; line-height: 1.4; }
.merge-sub { color: #6F7178; font-size: 11.5px; }
.merge-input { width: 108px; flex: none; padding: 4px 8px; border: 1px solid #d5dbd8; border-radius: 6px; background: #f8faf9; }
.rec-hint { font-size: 12px; color: #6F7178; padding: 8px 16px 4px; line-height: 1.5; }
</style>
