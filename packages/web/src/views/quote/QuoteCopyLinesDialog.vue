<template>
  <el-dialog
    v-model="visible"
    title="从其它报价导入明细"
    width="min(1040px, 95vw)"
    top="4vh"
    append-to-body
    destroy-on-close
    class="qcl-dialog"
    @closed="onClosed"
  >
    <!-- 来源报价检索栏 -->
    <div class="qcl-bar">
      <el-select
        v-model="selectedQuoteId"
        filterable
        remote
        reserve-keyword
        clearable
        :remote-method="searchQuotes"
        :loading="searching"
        placeholder="输入款号、报价单号、客户或业务员搜索来源报价"
        class="qcl-picker"
        @change="onPickQuote"
      >
        <el-option
          v-for="q in quoteOptions"
          :key="q.id"
          :value="Number(q.id)"
          :label="quoteLabel(q)"
        >
          <div class="qcl-opt">
            <span class="qcl-opt-main">
              <b>{{ q.style_no || '无款号' }}</b>
              <span class="qcl-opt-no">{{ q.quote_no }}</span>
              <span v-if="q.middleman_name || q.buyer_name" class="qcl-opt-cust">
                {{ q.middleman_name || q.buyer_name }}
              </span>
            </span>
            <span class="qcl-opt-meta">
              <span v-if="q.company_id == null" class="qcl-shared">历史共享</span>
              <span>{{ q.inquiry_date || '' }}</span>
              <span>{{ statusText(q.status) }}</span>
            </span>
          </div>
        </el-option>
      </el-select>

      <el-checkbox
        v-if="currentMiddlemanId"
        v-model="onlySameCustomer"
        class="qcl-same-cust"
        @change="onToggleSameCustomer"
      >
        仅看当前客户
      </el-checkbox>
    </div>

    <!-- 自动恢复上次勾选提示条 -->
    <div v-if="restoredHint" class="qcl-restored">
      <span>{{ restoredHint }}</span>
      <el-button link type="primary" size="small" @click="clearAllSelections">清空勾选</el-button>
    </div>

    <div v-if="loadError" class="qcl-empty qcl-error" role="alert">{{ loadError }}</div>

    <div v-else-if="!selectedQuoteId" class="qcl-empty">
      请先选择一张来源报价，勾选需要复用的报价明细或费用明细后导入。
    </div>

    <div v-else v-loading="detailLoading" class="qcl-content">
      <div v-if="sourceQuote" class="qcl-source-info">
        <span>来源报价：<b>{{ sourceQuote.quote_no }}</b></span>
        <span>款号：<b>{{ sourceQuote.style_no || '—' }}</b></span>
        <span v-if="sourceQuote.middleman_name || sourceQuote.buyer_name">
          客户：{{ sourceQuote.middleman_name || sourceQuote.buyer_name }}
        </span>
        <span class="qcl-source-tip">只复制勾选行，不覆盖当前报价已填内容；导入后点「保存」生效。</span>
      </div>

      <el-tabs v-model="activeTab" class="qcl-tabs">
        <!-- Tab 1: 报价明细 -->
        <el-tab-pane name="items">
          <template #label>
            <span>报价明细（已选 {{ selectedItemRows.length }} / {{ sourceItems.length }}）</span>
          </template>
          <div class="qcl-subbar">
            <el-input
              v-model="itemKeyword"
              size="small"
              clearable
              placeholder="按品名、部位、供应商筛选行"
              style="width: 240px"
            />
            <el-button size="small" :disabled="!filteredItems.length" @click="selectAllFilteredItems">
              {{ itemKeyword.trim() ? '全选筛选结果' : '全选全部' }}
            </el-button>
            <el-button size="small" :disabled="!selectedItemRows.length" @click="clearItemSelection">
              清空明细勾选
            </el-button>
            <span class="qcl-subtip">导入时按来源行顺序追加到当前报价明细末尾（不带原样衣关联）。</span>
          </div>

          <el-table
            ref="itemTableRef"
            :data="filteredItems"
            :row-key="rowKey"
            size="small"
            border
            max-height="min(420px, 48vh)"
            empty-text="该报价暂无可导入的明细行"
            @row-click="onItemRowClick"
            @selection-change="onItemSelectionChange"
          >
            <el-table-column type="selection" width="42" :reserve-selection="true" />
            <el-table-column prop="item_name" label="品名" min-width="160" show-overflow-tooltip />
            <el-table-column prop="part" label="部位" width="110" show-overflow-tooltip>
              <template #default="{ row }">{{ row.part || '—' }}</template>
            </el-table-column>
            <el-table-column prop="color" label="颜色" width="96" show-overflow-tooltip>
              <template #default="{ row }">{{ row.color || '—' }}</template>
            </el-table-column>
            <el-table-column prop="supplier" label="供应商" min-width="120" show-overflow-tooltip>
              <template #default="{ row }">{{ row.supplier || '—' }}</template>
            </el-table-column>
            <el-table-column prop="unit" label="单位" width="62" align="center">
              <template #default="{ row }">{{ row.unit || '—' }}</template>
            </el-table-column>
            <el-table-column prop="quote_usage" label="报价耗用" width="88" align="right">
              <template #default="{ row }">{{ fmtNum(row.quote_usage) }}</template>
            </el-table-column>
            <el-table-column prop="rmb_price" label="人民币单价" width="98" align="right">
              <template #default="{ row }">{{ fmtNum(row.rmb_price) }}</template>
            </el-table-column>
            <el-table-column prop="loss_rate" label="损耗%" width="72" align="right">
              <template #default="{ row }">{{ row.loss_rate != null ? `${Number(row.loss_rate)}%` : '—' }}</template>
            </el-table-column>
            <el-table-column prop="remark" label="备注" min-width="96" show-overflow-tooltip>
              <template #default="{ row }">{{ row.remark || '—' }}</template>
            </el-table-column>
          </el-table>
        </el-tab-pane>

        <!-- Tab 2: 费用明细 -->
        <el-tab-pane name="fees">
          <template #label>
            <span>费用明细（已选 {{ selectedFeeRows.length }} / {{ sourceFees.length }}）</span>
          </template>
          <div class="qcl-subbar">
            <el-button size="small" :disabled="!sourceFees.length" @click="selectAllFees">全选费用</el-button>
            <el-button size="small" :disabled="!selectedFeeRows.length" @click="clearFeeSelection">清空费用勾选</el-button>
            <span class="qcl-subtip">
              导入后若当前费用表存在同名空白行，将自动填入该行；已填单价的费用行保留不覆盖。
            </span>
          </div>

          <el-table
            ref="feeTableRef"
            :data="sourceFees"
            :row-key="rowKey"
            size="small"
            border
            max-height="min(420px, 48vh)"
            empty-text="该报价暂无可导入的费用明细"
            @row-click="onFeeRowClick"
            @selection-change="onFeeSelectionChange"
          >
            <el-table-column type="selection" width="42" :reserve-selection="true" />
            <el-table-column prop="fee_name" label="费用名称" min-width="180" />
            <el-table-column prop="rmb_price" label="人民币单价" width="130" align="right">
              <template #default="{ row }">{{ fmtNum(row.rmb_price) }}</template>
            </el-table-column>
            <el-table-column prop="quote_usage" label="报价耗用" width="110" align="right">
              <template #default="{ row }">{{ fmtNum(row.quote_usage ?? 1) }}</template>
            </el-table-column>
            <el-table-column label="小计（元）" width="120" align="right">
              <template #default="{ row }">{{ feeSubTotal(row) }}</template>
            </el-table-column>
          </el-table>
        </el-tab-pane>
      </el-tabs>
    </div>

    <template #footer>
      <div class="qcl-footer">
        <span class="qcl-summary">
          <template v-if="totalSelected > 0">
            已勾选 <b>{{ selectedItemRows.length }}</b> 行报价明细、<b>{{ selectedFeeRows.length }}</b> 行费用明细
          </template>
          <template v-else>请勾选需要导入的报价明细或费用行</template>
        </span>
        <div class="qcl-footer-btns">
          <el-button @click="visible = false">取消</el-button>
          <el-button type="primary" :disabled="totalSelected === 0" @click="confirmImport">
            确认导入{{ totalSelected > 0 ? `（${totalSelected} 行）` : '' }}
          </el-button>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, shallowRef } from 'vue';
import { QUOTE_STATUS_LABEL } from '@i9/types';
import { quoteApi } from '@/api/quote';
import { currentCompany } from '@/utils/companyScope';
import { useAuthStore } from '@/stores/auth';

export interface QuoteImportPayload {
  sourceQuoteNo: string;
  items: any[];
  fees: any[];
}

interface RememberedImport {
  quoteId: number;
  itemKeys: string[];
  feeKeys: string[];
}

const props = defineProps<{
  currentQuoteId?: number | null;
  currentMiddlemanId?: number | string | null;
}>();

const emit = defineEmits<{
  import: [payload: QuoteImportPayload];
}>();

const authStore = useAuthStore();
const visible = ref(false);
const activeTab = ref<'items' | 'fees'>('items');
const searching = ref(false);
const detailLoading = ref(false);
const onlySameCustomer = ref(false);
const loadError = ref('');
const restoredHint = ref('');

const quoteOptions = shallowRef<any[]>([]);
const selectedQuoteId = ref<number | undefined>();
const sourceQuote = shallowRef<any>(null);
const sourceItems = shallowRef<any[]>([]);
const sourceFees = shallowRef<any[]>([]);

const itemKeyword = ref('');
const itemTableRef = ref<any>(null);
const feeTableRef = ref<any>(null);
const selectedItemRows = shallowRef<any[]>([]);
const selectedFeeRows = shallowRef<any[]>([]);

let searchSeq = 0;
let detailSeq = 0;
let openTabMode: 'items' | 'fees' = 'items';

const rowKey = (row: any) => row._uid;
const totalSelected = computed(() => selectedItemRows.value.length + selectedFeeRows.value.length);

const filteredItems = computed(() => {
  const kw = itemKeyword.value.trim().toLowerCase();
  if (!kw) return sourceItems.value;
  return sourceItems.value.filter((r) => {
    const text = [r.item_name, r.part, r.color, r.supplier, r.remark].filter(Boolean).join(' ').toLowerCase();
    return text.includes(kw);
  });
});

function memoryKey(): string {
  const cid = currentCompany.value?.id ?? 'all';
  const uid = authStore.userId ?? 'anon';
  return `i9:quote-copy-lines:${cid}:${uid}`;
}

function readMemory(): RememberedImport | null {
  try {
    const raw = sessionStorage.getItem(memoryKey());
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Number.isFinite(Number(parsed.quoteId))) return null;
    return {
      quoteId: Number(parsed.quoteId),
      itemKeys: Array.isArray(parsed.itemKeys) ? parsed.itemKeys.map(String) : [],
      feeKeys: Array.isArray(parsed.feeKeys) ? parsed.feeKeys.map(String) : [],
    };
  } catch {
    return null;
  }
}

function saveMemory(quoteId: number, itemKeys: string[], feeKeys: string[]) {
  try {
    const prev = readMemory();
    // 仅从费用入口导入时保留上次同来源报价记住的明细勾选，避免丢掉明细记忆
    const mergedItems = openTabMode === 'fees' && prev?.quoteId === quoteId && !itemKeys.length
      ? prev.itemKeys
      : itemKeys;
    const mergedFees = openTabMode === 'items' && prev?.quoteId === quoteId && !feeKeys.length
      ? prev.feeKeys
      : feeKeys;
    const payload: RememberedImport = { quoteId, itemKeys: mergedItems, feeKeys: mergedFees };
    sessionStorage.setItem(memoryKey(), JSON.stringify(payload));
  } catch { /* 存储不可用时忽略 */ }
}

function statusText(st?: string): string {
  return (QUOTE_STATUS_LABEL as Record<string, string>)[st ?? ''] ?? (st || '');
}

function quoteLabel(q: any): string {
  return [q.style_no || '无款号', q.quote_no, q.middleman_name || q.buyer_name].filter(Boolean).join(' · ');
}

function fmtNum(v: unknown): string {
  if (v === '' || v == null) return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  return String(+n.toFixed(4));
}

function feeSubTotal(row: any): string {
  const p = Number(row.rmb_price);
  if (!Number.isFinite(p) || row.rmb_price === '' || row.rmb_price == null) return '—';
  const u = row.quote_usage === '' || row.quote_usage == null ? 1 : Number(row.quote_usage);
  if (!Number.isFinite(u)) return '—';
  return (p * u).toFixed(2);
}

/** 为来源明细行生成稳定的业务键，用于在下次导入同一报价时自动还原相同勾选 */
function buildItemMatchKeys(rows: any[]): any[] {
  const counts = new Map<string, number>();
  return rows.map((row, index) => {
    const base = `${String(row.item_name ?? '').trim()}||${String(row.part ?? '').trim()}`;
    const seq = counts.get(base) ?? 0;
    counts.set(base, seq + 1);
    return {
      ...row,
      _uid: `item-${row.id ?? index}-${index}`,
      _order: index,
      _matchKey: `${base}#${seq}`,
    };
  });
}

function buildFeeMatchKeys(rows: any[]): any[] {
  const counts = new Map<string, number>();
  return rows.map((row, index) => {
    const base = String(row.fee_name ?? '').trim();
    const seq = counts.get(base) ?? 0;
    counts.set(base, seq + 1);
    return {
      ...row,
      _uid: `fee-${row.id ?? index}-${index}`,
      _order: index,
      _matchKey: `${base}#${seq}`,
    };
  });
}

function extractList(res: any): any[] {
  if (Array.isArray(res?.data)) return res.data;
  if (Array.isArray(res?.data?.items)) return res.data.items;
  if (Array.isArray(res?.items)) return res.items;
  return [];
}

async function searchQuotes(keyword = '') {
  const mine = ++searchSeq;
  searching.value = true;
  try {
    const params: Record<string, unknown> = { page: 1, size: 30 };
    const kw = keyword.trim();
    if (kw) params.keyword = kw;
    else params.list_view = 'daily';
    if (onlySameCustomer.value && props.currentMiddlemanId) {
      params.customer_id = Number(props.currentMiddlemanId);
    }
    const res = await quoteApi.list(params);
    if (mine !== searchSeq) return;
    const rows = extractList(res).filter(
      (q) => q && Number(q.id) !== Number(props.currentQuoteId) && q.status !== 'VOID',
    );
    // 已选来源报价如不在当前搜索页里，保留进下拉避免回显裸 ID
    if (sourceQuote.value && !rows.some((q) => Number(q.id) === Number(sourceQuote.value.id))) {
      rows.unshift(sourceQuote.value);
    }
    quoteOptions.value = rows;
  } catch {
    if (mine === searchSeq) quoteOptions.value = [];
  } finally {
    if (mine === searchSeq) searching.value = false;
  }
}

function onToggleSameCustomer() {
  void searchQuotes('');
}

async function loadQuoteDetail(id: number, restore?: RememberedImport | null) {
  const mine = ++detailSeq;
  detailLoading.value = true;
  loadError.value = '';
  restoredHint.value = '';
  itemKeyword.value = '';
  selectedItemRows.value = [];
  selectedFeeRows.value = [];
  sourceItems.value = [];
  sourceFees.value = [];
  let d: any = null;
  try {
    const res: any = await quoteApi.get(id, { silent: true });
    if (mine !== detailSeq || !visible.value) return;
    d = res?.data ?? res;
  } catch {
    if (mine !== detailSeq) return;
    detailLoading.value = false;
    if (restore) {
      // 上次记住的报价可能已被删除或无权访问，静默清空让用户正常重选
      selectedQuoteId.value = undefined;
      sourceQuote.value = null;
    } else {
      loadError.value = '读取来源报价明细失败，请确认权限或重新选择。';
    }
    return;
  }

  detailLoading.value = false;
  if (!d || d.status === 'VOID') {
    if (restore) {
      selectedQuoteId.value = undefined;
      sourceQuote.value = null;
      return;
    }
    loadError.value = '该报价单不可用，请重新选择来源报价。';
    return;
  }
  sourceQuote.value = d;
  if (!quoteOptions.value.some((q) => Number(q.id) === Number(d.id))) {
    quoteOptions.value = [d, ...quoteOptions.value];
  }
  const items = buildItemMatchKeys((d.items ?? []).filter((x: any) => String(x?.item_name ?? '').trim()));
  const fees = buildFeeMatchKeys((d.fees ?? []).filter((x: any) => String(x?.fee_name ?? '').trim()));
  sourceItems.value = items;
  sourceFees.value = fees;

  await nextTick();
  await nextTick();
  if (mine !== detailSeq || !visible.value) return;
  itemTableRef.value?.clearSelection?.();
  feeTableRef.value?.clearSelection?.();

  if (restore && restore.quoteId === id) {
    const itemSet = new Set(restore.itemKeys);
    const feeSet = new Set(restore.feeKeys);
    let restoredItems = 0;
    let restoredFees = 0;
    // 从费用明细入口打开时只自动还原费用勾选，避免误把报价明细也一起导入
    if (openTabMode !== 'fees' && itemSet.size) {
      for (const r of items) {
        if (itemSet.has(r._matchKey)) {
          itemTableRef.value?.toggleRowSelection?.(r, true);
          restoredItems++;
        }
      }
    }
    if (feeSet.size) {
      for (const f of fees) {
        if (feeSet.has(f._matchKey)) {
          feeTableRef.value?.toggleRowSelection?.(f, true);
          restoredFees++;
        }
      }
    }
    if (restoredItems || restoredFees) {
      const parts: string[] = [];
      if (restoredItems) parts.push(`${restoredItems} 行报价明细`);
      if (restoredFees) parts.push(`${restoredFees} 行费用明细`);
      restoredHint.value = `已自动载入上次从 ${d.quote_no} 勾选的 ${parts.join('、')}，可直接导入或增减勾选。`;
    }
  }
}

function onPickQuote(id?: number) {
  if (!id) {
    detailSeq++;
    sourceQuote.value = null;
    sourceItems.value = [];
    sourceFees.value = [];
    selectedItemRows.value = [];
    selectedFeeRows.value = [];
    loadError.value = '';
    restoredHint.value = '';
    return;
  }
  void loadQuoteDetail(Number(id), null);
}

function onItemSelectionChange(rows: any[]) {
  selectedItemRows.value = rows;
}

function onFeeSelectionChange(rows: any[]) {
  selectedFeeRows.value = rows;
}

function isCheckboxClick(event?: Event): boolean {
  const target = event?.target as HTMLElement | null | undefined;
  return !!target?.closest?.('.el-checkbox, .el-table-column--selection');
}

function onItemRowClick(row: any, _column: any, event?: Event) {
  if (isCheckboxClick(event)) return;
  itemTableRef.value?.toggleRowSelection?.(row);
}

function onFeeRowClick(row: any, _column: any, event?: Event) {
  if (isCheckboxClick(event)) return;
  feeTableRef.value?.toggleRowSelection?.(row);
}

function selectAllFilteredItems() {
  for (const row of filteredItems.value) {
    itemTableRef.value?.toggleRowSelection?.(row, true);
  }
}

function clearItemSelection() {
  itemTableRef.value?.clearSelection?.();
  selectedItemRows.value = [];
}

function selectAllFees() {
  for (const row of sourceFees.value) {
    feeTableRef.value?.toggleRowSelection?.(row, true);
  }
}

function clearFeeSelection() {
  feeTableRef.value?.clearSelection?.();
  selectedFeeRows.value = [];
}

function clearAllSelections() {
  clearItemSelection();
  clearFeeSelection();
  restoredHint.value = '';
}

function confirmImport() {
  if (!totalSelected.value || !sourceQuote.value) return;
  // 按来源表格原行序输出，不受勾选先后顺序影响
  const orderedItems = [...selectedItemRows.value].sort((a, b) => a._order - b._order);
  const orderedFees = [...selectedFeeRows.value].sort((a, b) => a._order - b._order);
  saveMemory(
    Number(sourceQuote.value.id),
    orderedItems.map((r) => r._matchKey),
    orderedFees.map((r) => r._matchKey),
  );
  emit('import', {
    sourceQuoteNo: sourceQuote.value.quote_no || '',
    items: orderedItems,
    fees: orderedFees,
  });
  visible.value = false;
}

function onClosed() {
  searchSeq++;
  detailSeq++;
  searching.value = false;
  detailLoading.value = false;
  loadError.value = '';
  restoredHint.value = '';
  itemKeyword.value = '';
  selectedItemRows.value = [];
  selectedFeeRows.value = [];
}

async function open(tab: 'items' | 'fees' = 'items') {
  openTabMode = tab;
  activeTab.value = tab;
  onlySameCustomer.value = false;
  loadError.value = '';
  restoredHint.value = '';
  itemKeyword.value = '';
  visible.value = true;

  const mem = readMemory();
  const canRestore = !!mem && mem.quoteId > 0 && Number(mem.quoteId) !== Number(props.currentQuoteId);
  if (canRestore && mem) {
    selectedQuoteId.value = mem.quoteId;
    await Promise.all([searchQuotes(''), loadQuoteDetail(mem.quoteId, mem)]);
  } else {
    selectedQuoteId.value = undefined;
    sourceQuote.value = null;
    sourceItems.value = [];
    sourceFees.value = [];
    await searchQuotes('');
  }
}

defineExpose({ open });
</script>

<style scoped>
.qcl-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.qcl-picker {
  flex: 1;
  min-width: 300px;
}
.qcl-same-cust {
  flex-shrink: 0;
}
.qcl-opt {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.qcl-opt-main {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.qcl-opt-no {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.qcl-opt-cust {
  font-size: 12px;
  color: var(--el-text-color-regular);
}
.qcl-opt-meta {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.qcl-shared {
  padding: 0 5px;
  border-radius: 3px;
  background: var(--el-fill-color);
  color: var(--el-text-color-regular);
}
.qcl-restored {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 12px;
  margin-bottom: 10px;
  border-radius: 6px;
  background: #f0f6ff;
  border: 1px solid #cce0ff;
  font-size: 12.5px;
  color: #1e3a5f;
}
.qcl-empty {
  padding: 36px 16px;
  text-align: center;
  color: var(--el-text-color-secondary);
  font-size: 13px;
  background: var(--el-fill-color-lighter);
  border-radius: 6px;
}
.qcl-error {
  color: var(--el-color-danger);
}
.qcl-source-info {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 16px;
  padding: 8px 12px;
  margin-bottom: 8px;
  background: var(--el-fill-color-lighter);
  border-radius: 6px;
  font-size: 13px;
  color: var(--el-text-color-regular);
}
.qcl-source-tip {
  margin-left: auto;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.qcl-tabs :deep(.el-tabs__header) {
  margin-bottom: 10px;
}
.qcl-subbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 8px;
}
.qcl-subtip {
  margin-left: auto;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.qcl-footer {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.qcl-summary {
  font-size: 13px;
  color: var(--el-text-color-regular);
}
.qcl-footer-btns {
  display: flex;
  align-items: center;
  gap: 8px;
}
.qcl-footer-btns :deep(.el-button + .el-button) {
  margin-left: 0;
}
</style>
