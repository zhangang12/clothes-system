<template>
  <div class="list-page">
    <RuleHint>未结清的订单（含已生成合同、生产中、已完成）点击「编辑」均可修改 PO 号、单价、交期、尺码数量及全部材料参数。改动已订材料时可预览并勾选同步未签采购合同，已盖章、已发货或已付款的合同保留原记录；勾选未订材料可分批生成合同。</RuleHint>
    <div class="toolbar-card">
      <div class="toolbar">
        <div class="tools-left">
          <el-button v-if="canEdit" type="primary" :icon="Plus" @click="goCreate">新建</el-button>
          <el-button v-if="canEdit" plain :icon="Upload" @click="router.push({name:'OrderCreate',query:{po:'upload'}})">上传客户 PO</el-button>
          <el-button plain :icon="Download" :loading="exporting" @click="exportOrders">导出Excel</el-button>
          <el-button v-if="isAdmin" plain :icon="Upload" @click="importDialog = true">历史导入</el-button>
          <el-button v-if="isAdmin" type="danger" plain :icon="Delete" :disabled="!selected.length" @click="batchRemove">
            删除{{ selected.length ? `(${selected.length})` : '' }}
          </el-button>
        </div>
        <div class="tools-right">
          <el-input v-model="query.keyword" placeholder="订单编号/款号/PO号/BDS订单号/中间商/买家" clearable style="width:340px;max-width:100%"
            @keyup.enter="search" @clear="search">
            <template #prefix><el-icon><Search /></el-icon></template>
          </el-input>
          <el-button type="primary" @click="search">搜索</el-button>
          <el-button @click="reset">清空</el-button>
          <ListFilterToggle v-model="showAdvanced" controls="order-advanced-filters"
            :values="[query.status]" />
        </div>
      </div>
      <el-collapse-transition>
        <div id="order-advanced-filters" v-show="showAdvanced" class="advanced">
          <el-form inline>
            <el-form-item label="状态">
              <el-select v-model="query.status" clearable placeholder="全部" style="width:140px" @change="search">
                <el-option v-for="s in statuses" :key="s.value" :label="s.label" :value="s.value" />
              </el-select>
            </el-form-item>
          </el-form>
        </div>
      </el-collapse-transition>
    </div>

    <div class="table-card">
      <!-- 双击进编辑要先看权限与状态（B026）：船务/版师/打样默认带 orders 菜单，双击草稿行进了编辑表单，
           填完点保存被后端 403，工作白做 -->
      <BusinessListNotice v-if="notice" :state="notice" :loading="loading" noun="订单"
        @retry="retry" @reset="reset" @first="search" />
      <div v-if="!notice" class="table-bar">
        <TableColumnScroll :table="colTableRef" />
        <TableColumnConfig :state="listCols" />
      </div>
      <el-table v-show="!notice" class="business-list-table order-register" ref="colTableRef" :data="list" v-loading="loading" border stripe @header-dragend="onHeaderDragend" :row-class-name="rowClass" @selection-change="(v: any[]) => selected = v" @row-dblclick="onRowDblclick">
        <el-table-column type="selection" width="42" />
        <!-- 列头排序只在「本页即全部」时开放（B160）：后端按 id 倒序分页且不收排序参数，
             跨页时本地排序只是把当前 20 条颠倒一下，第 1 页仍然不是全库最大的那几条 -->
        <el-table-column prop="order_no" class-name="order-id" label="订单编号" width="158" :sortable="sortableLocal" />
        <!-- 同一订单的 PO 仅在单元格内分行，勾选、排序和单据操作始终按订单进行。 -->
        <el-table-column v-for="col in visiblePoColumns" :key="col.key" :prop="col.key" :label="col.label"
          :min-width="col.width" :align="col.align" class-name="order-po-cell">
          <template #default="{ row }">
            <div v-for="(line, i) in linesByOrder.get(row.id)" :key="i" class="po-line" :class="{ 'po-total': line.total }">
              <span v-if="line.unmatched && col.key === 'po_no'" class="po-warning"
                title="开票记录无法对应到具体 PO，件数计入本单开票合计。">待核对</span>
              <span class="po-value" :title="String(line[col.key] ?? (line.total && !line.style_no ? '' : '—'))">{{ line[col.key] ?? (line.total && !line.style_no ? '' : '—') }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column v-for="col in visiblePriceColumns" :key="col.key" :label="col.label"
          :min-width="col.width" align="right" class-name="order-price-cell">
          <template #default="{ row }">
            <div v-for="(line, i) in linesByOrder.get(row.id)" :key="i" class="po-line" :class="{ 'po-total': line.total }">
              <span class="po-value" :title="priceText(line, col.key)">{{ priceText(line, col.key) }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('customer')" label="中间商/买家" class-name="order-customer" min-width="156" show-overflow-tooltip><template #default="{ row }">{{ [row.middleman_name, row.buyer_name].filter(Boolean).join(' / ') || '-' }}</template></el-table-column>
        <el-table-column v-if="listCols.isVisible('delivery_date')" prop="delivery_date" class-name="order-due" label="约定交期" width="114"><template #default="{ row }"><span class="num-nowrap">{{ row.delivery_date || '-' }}</span></template></el-table-column>
        <el-table-column class-name="order-status" label="状态" width="136" fixed="right">
          <template #default="{ row }">
            <el-tag :type="statusTag(row.status)" size="small">{{ statusLabel(row.status) }}</el-tag>
            <el-tag v-if="row.approval_status === 'PENDING'" type="warning" size="small" style="margin-left:4px">待审批</el-tag>
            <!-- #76 F：出口发票收齐 + 结算单全部确认 → 已结清（与「已完成」是两回事） -->
            <el-tag v-if="row.settled_at" type="success" effect="dark" size="small" style="margin-left:4px">已结清</el-tag>
          </template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('salesperson')" prop="salesperson" class-name="order-owner" label="业务员" width="96" show-overflow-tooltip><template #default="{ row }">{{ row.salesperson || '-' }}</template></el-table-column>
        <el-table-column label="操作" fixed="right" class-name="doc-action-cell" width="142">
          <template #default="{ row }">
            <RowActions :items="orderActions(row)" :context="row.order_no" transfer-kind="order_main" :source="row" @transferred="load" />
          </template>
        </el-table-column>
      </el-table>

      <div v-if="notice !== 'failed' && (!loading || total > 0)" class="footer">
        <span class="sel-info">已选 {{ selected.length }} 条 · 共 {{ total }} 条</span>
        <el-pagination v-model:current-page="query.page" v-model:page-size="query.size" :total="total"
          :page-sizes="[10, 20, 50, 100]" layout="sizes, prev, pager, next" @change="load" />
      </div>
      <div class="tip">下单数量按尺码汇总，开票数量取自出口发票。数量显示「—」表示暂无可核对的数量。采购量 = 下单总数 × 单件耗用 × (1+损耗%)。</div>
    </div>

    <!-- 在产订单迁移导入(P3#43/ORD D10):CSV/Excel 粘贴行,外部单号留档 -->
    <el-dialog v-model="importDialog" title="在产订单迁移导入" width="640px">
      <div class="hint" style="margin-bottom:8px">
        每行一条,列序(Tab/逗号分隔):<b>外部单号,客户名称,客户PO,款号,品名,数量,币种,单价,交期(YYYY-MM-DD),状态(CONFIRMED/CONTRACTED/PRODUCING/DONE,缺省PRODUCING)</b>。客户须先在基础资料建档(按名精确匹配)。
      </div>
      <el-input v-model="importText" type="textarea" :rows="10" placeholder="从 Excel 复制粘贴到此处" />
      <div v-if="importResult" style="margin-top:8px">
        <el-alert :type="importResult.fail ? 'warning' : 'success'" :closable="false"
          :title="`成功 ${importResult.ok} 条,失败 ${importResult.fail} 条`" />
        <div v-for="f in importResult.failures" :key="f.row" class="hint">第{{ f.row }}行:{{ f.reason }}</div>
      </div>
      <template #footer>
        <el-button @click="importDialog = false">关闭</el-button>
        <el-button type="primary" :loading="importing" :disabled="!importText.trim()" @click="doImport">导入</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import RowActions, { type RowAction } from '@/components/RowActions.vue';
import ListFilterToggle from '@/components/ListFilterToggle.vue';
import BusinessListNotice from '@/components/BusinessListNotice.vue';
import { useBusinessList } from '@/utils/useBusinessList';
import TableColumnScroll from '@/components/TableColumnScroll.vue';
import TableColumnConfig from '@/components/TableColumnConfig.vue';
import { useTableColumns } from '@/utils/tableColumns';
import { errToast } from '@/api';
import { ref, reactive, computed, nextTick, onMounted } from 'vue';
import { useListState, useColumnWidths } from '@/utils/listState';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Search, Plus, Download, Delete, Upload } from '@element-plus/icons-vue';
import { parseTableText, rowsPositional } from '@/utils/parseTable';
import { orderApi } from '@/api/order';
import { contractApi } from '@/api/contract';
import { printOrder } from '@/utils/orderPrint';
import { EXPORT_ALL_MAX_PAGES } from '@/utils/exportAll';
import { readLedger } from '@/utils/financeLedger';
import { exportDocXlsx, numCell } from '@/utils/docExcel';
import { useAuthStore } from '@/stores/auth';
import { UserRole, ORDER_STATUS_LABEL } from '@i9/types';

const router = useRouter();
const authStore = useAuthStore();
const isAdmin = computed(() => authStore.hasRole(UserRole.ADMIN));
const canEdit = computed(() => authStore.hasRole(UserRole.ADMIN) || authStore.hasRole(UserRole.BUSINESS));
const canReview = computed(() => authStore.hasRole(UserRole.ADMIN) || authStore.hasRole(UserRole.SUPERVISOR));
const statuses = Object.entries(ORDER_STATUS_LABEL).map(([value, label]) => ({ value, label }));
const statusLabel = (s: string) => (ORDER_STATUS_LABEL as any)[s] ?? s;
const statusTag = (s: string) => ({ DRAFT: 'info', CONFIRMED: 'primary', CONTRACTED: 'warning', PRODUCING: 'warning', DONE: 'success' } as any)[s] ?? 'info';
const rowClass = ({ row }: { row: any }) => (row.status === 'DONE' ? 'done-row' : '');

const selected = ref<any[]>([]);
const showAdvanced = ref(false);
const query = reactive({ page: 1, size: 20, keyword: '', status: undefined as string | undefined });
// 返回列表时筛选条件、页码、调过的列宽保持原样（#139/#140，见 utils/listState.ts）
useListState('orders', { query, showAdvanced });
const { tableRef: colTableRef, onHeaderDragend } = useColumnWidths('orders');

const { list, total, loading, notice, load, retry } = useBusinessList(
  () => query,
  (params) => orderApi.list(params),
  () => { selected.value = []; },
);
const poColumns = [
  { key: 'style_no', label: '款号', width: 134, align: 'left' },
  { key: 'po_no', label: 'PO号', width: 136, align: 'left' },
  { key: 'bds_order_no', label: 'BDS订单号', width: 140, align: 'left' },
  { key: 'order_qty', label: '下单数量', width: 90, align: 'right' },
  { key: 'invoice_qty', label: '开票数量', width: 90, align: 'right' },
] as const;

const priceColumns = [
  { key: 'unit_price', label: '单品单价', width: 130 },
  { key: 'amount', label: '下单金额', width: 153 },
] as const;

const listCols = useTableColumns(
  'orders.list',
  [
    { key: 'style_no', label: '款号' },
    { key: 'po_no', label: 'PO号' },
    { key: 'bds_order_no', label: 'BDS订单号' },
    { key: 'order_qty', label: '下单数量' },
    { key: 'invoice_qty', label: '开票数量' },
    { key: 'unit_price', label: '单品单价' },
    { key: 'amount', label: '下单金额' },
    { key: 'customer', label: '中间商/买家' },
    { key: 'delivery_date', label: '约定交期' },
    { key: 'salesperson', label: '业务员' },
  ],
  () => authStore.userId,
  () => { void nextTick(() => colTableRef.value?.doLayout?.()); },
);
const visiblePoColumns = computed(() => poColumns.filter((c) => listCols.isVisible(c.key)));
const visiblePriceColumns = computed(() => priceColumns.filter((c) => listCols.isVisible(c.key)));

type PoLine = {
  unit_price?: number | null;
  currency?: string | null;
  amount?: number | null;
  po_no: string | null;
  bds_order_no: string | null;
  order_qty: number | null;
  invoice_qty: number | null;
  unmatched?: boolean;
};
type DisplayLine = PoLine & { style_no: string; total?: boolean };
function priceText(line: DisplayLine, field: 'unit_price' | 'amount') {
  if (line.unmatched || (line.total && field === 'unit_price')) return '';
  const value = line[field];
  return value == null ? '—' : ((line.currency || '') + ' ' + Number(value).toFixed(field === 'unit_price' ? 4 : 2)).trim();
}
function orderLines(row: any): DisplayLine[] {
  // 兼容旧接口。没有开票数量时保留空值，避免误报为已核实的 0 件。
  const details: PoLine[] = row.po_details?.length ? row.po_details : [{
    po_no: row.customer_po || null, bds_order_no: row.bds_order_no || null,
    order_qty: row.qty_total ?? null, invoice_qty: null,
  }];
  return details.map(line => ({
    ...line, style_no: row.style_no || row.style_name || '—',
    ...(!line.unmatched && !('unit_price' in line) ? {
      currency: row.currency, unit_price: row.unit_price, amount: details.length === 1 ? row.total_amount : null,
    } : {}),
  }));
}
const linesByOrder = computed(() => new Map(list.value.map(row => {
  const lines = orderLines(row);
  if (lines.length > 1) {
    // 旧单可能只登记了订单总数；开票数量缺失时也不能把部分合计当成开票总数。
    const invoiceQty = lines.some(line => line.invoice_qty == null) ? null
      : lines.reduce((sum, line) => sum + Number(line.invoice_qty), 0);
    const totals = row.po_totals?.length ? row.po_totals : [{currency: row.currency, amount: row.total_amount}];
    for (const [i, sum] of totals.entries()) {
      lines.push({
        total: true, style_no: i === 0 ? '合计' : '', po_no: '', bds_order_no: '',
        order_qty: i === 0 ? row.qty_total ?? null : null, invoice_qty: i === 0 ? invoiceQty : null,
        currency: sum.currency, amount: sum.amount,
      });
    }
  }
  return [row.id, lines] as const;
})));
// 改了搜索条件要回第 1 页（B107 同类）：翻到第 3 页再搜，结果不足 3 页就是一张空表
function search() { query.page = 1; load(); }
function reset() { query.keyword = ''; query.status = undefined; query.page = 1; load(); }
// 列头排序只在「本页即全部」时开放（B160，理由见模板注释）
const sortableLocal = computed(() => (total.value <= list.value.length ? true : false));
function goCreate() { router.push({ name: 'OrderCreate' }); }
function goEdit(row: any) { router.push({ name: 'OrderEdit', params: { id: row.id } }); }
// 双击与行内编辑按钮使用同一权限和状态判断（B026）。
function canEditRow(row: any) {
  return canEdit.value && !row.settled_at && (row.status === 'DRAFT' ||
    (row.approval_status !== 'PENDING' && ['CONFIRMED', 'CONTRACTED', 'PRODUCING', 'DONE'].includes(row.status)));
}
function onRowDblclick(row: any) {
  if (canEditRow(row)) goEdit(row);
  else goView(row);
}
// 行内状态动作的进行中标志（B110 同类）：同一时刻只跑一个
const acting = ref<string | null>(null);
async function runAction(key: string, fn: () => Promise<void>) {
  if (acting.value) return;
  acting.value = key;
  try { await fn(); } finally { acting.value = null; }
}

// 在产订单迁移导入(P3#43)
const importDialog = ref(false);
const importText = ref('');
const importing = ref(false);
const importResult = ref<any>(null);
async function doImport() {
  // 解析走 parseTableText：Tab/逗号自适应+引号安全（旧 split(/\t|,/) 遇名称含逗号即错列）；
  // 首行像表头自动跳过
  const rows = rowsPositional(parseTableText(importText.value), (c) => ({
    external_no: c[0], customer_name: c[1], customer_po: c[2], style_no: c[3], style_name: c[4],
    qty_total: c[5], currency: c[6], unit_price: c[7], delivery_date: c[8], status: c[9],
  }), /单号|客户|款号|PO|金额|单价/);
  importing.value = true;
  try {
    const res: any = await orderApi.importBatch(rows);
    importResult.value = res?.data ?? res;
    if (importResult.value?.ok) load();
  } finally { importing.value = false; }
}

// 三套脱敏打印(P3#32/ORD E2)。弹窗被浏览器拦截时 printOrder 会抛错,须 catch 提示用户允许弹窗(同报价/样衣侧)
async function onPrint(mode: string, row: any) {
  try { const res: any = await orderApi.get(row.id); printOrder(res.data ?? res, mode as any); }
  catch (e: any) { errToast(e?.response?.data?.msg ?? e?.message ?? '打印失败'); }
}

// 订单复制(P3#34)
// 防连点：后端 copy 无幂等，此前既无 in-flight 守卫也无确认框——点一下立刻建一张，
// 连点几次就真出几张连号草稿（8-04 样衣列表 8 条同款即同型问题）。
// 守卫必须早退在确认框之前，覆盖「确认框开着时又点一次」的窗口。
const copying = ref<number | null>(null);
async function doCopy(row: any) {
  if (copying.value !== null) return;
  // 置位必须在弹确认框【之前】：只把「检查」放在 await 前是不够的——两次快速点击会同时
  // 穿过检查（那时还是 null）、各自弹框、各自通过，最后发出两次请求真建两张草稿。
  // （单测 OrderListView.spec「连点两次只发一次」正是守着这个边界。）
  copying.value = row.id;
  // 两选确认（不照抄报价的三选：orderApi.copy 只收 id，没有 withItems 可传）
  try {
    await ElMessageBox.confirm(
      `复制订单 ${row.order_no ?? ''} 为新草稿？将一并复制用料核算与尺码矩阵。`, '复制订单', { type: 'info' },
    );
  } catch { copying.value = null; return; }   // 用户取消要复位，否则按钮永久禁用
  try {
    const res: any = await orderApi.copy(row.id);
    const d = res?.data ?? res;
    ElMessage.success(`已复制为新草稿 ${d.order_no ?? ''}`);
    load();
  } catch (e: any) { errToast(e?.response?.data?.msg ?? '复制失败'); }
  finally { copying.value = null; }
}

// 生成合同入口（设计稿 合同 A1 主流程:订单侧拆单,而非只能从合同侧反向带入）
function canGenerateContracts(row: any) {
  return canEditRow(row) && row.status !== 'DRAFT' && authStore.canMenu('contracts');
}
async function onGenContract(cmd: string, row: any) {
  if (!canGenerateContracts(row)) return;
  if (cmd === 'process') {
    router.push({ path: '/contracts/new', query: { type: 'PROCESS', order_id: row.id } });
    return;
  }
  // #128 分批下：列表入口 = 为还没下过合同的材料行生成（已下过的后端跳过并报回）；要挑行下请进订单页勾选
  try {
    await ElMessageBox.confirm(
      '将为订单里还没生成过合同的材料行按供应商分组，每个供应商各生成一张材料合同草稿（已下单的行不再重复；分色/分码材料按尺码矩阵拆行）。要挑几行先下，请进订单页勾选后生成。',
      '生成材料合同', { type: 'info', confirmButtonText: '生成', cancelButtonText: '取消' },
    );
  } catch { return; }
  try {
    const res: any = await contractApi.generateFromOrder(row.id);
    const d = res?.data ?? res;
    const unmatched: string[] = d?.unmatched ?? [];
    const skipped: Array<{ item_name: string }> = d?.skipped ?? [];
    if (d?.created) ElMessage.success(`已生成 ${d.created} 张材料合同草稿${skipped.length ? `，跳过已下单的 ${skipped.length} 行` : ''}`);
    const notes: string[] = [];
    if (skipped.length) notes.push(`已生成过合同、本次跳过：${skipped.map((x) => x.item_name).join('、')}`);
    if (unmatched.length) notes.push(`以下供应商未在工厂库中登记，对应材料先挂在「待定供应商」占位合同上：${unmatched.join('、')}。请在基础资料·工厂库补录后到合同草稿里改绑。`);
    if (notes.length) ElMessageBox.alert(notes.join('；'), '生成结果', { type: 'warning' });
    else if (!d?.created) ElMessage.warning('没有可生成的材料行');
    if (d?.created) router.push({ path: '/contracts', query: { order_id: row.id } });
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? e?.response?.data?.msg ?? '生成失败');
  }
}
function goView(row: any) { router.push({ name: 'OrderView', params: { id: row.id } }); }
async function doApprove(row: any) {
  await runAction(`approve:${row.id}`, async () => {
    try { await orderApi.approve(row.id); ElMessage.success('已审批，订单可下单'); load(); }
    catch (e: any) { errToast(e?.response?.data?.msg ?? '审批失败'); }
  });
}
// 撤回下单（已下单→草稿，可再编辑；已生成合同起后端会拦截）
async function doRevert(row: any) {
  if (acting.value) return;
  try {
    await ElMessageBox.confirm(`确认撤回订单「${row.order_no}」？撤回后回到草稿可修改，重新下单需重走审批校验。`, '撤回下单', { type: 'warning' });
  } catch { return; }
  await runAction(`revert:${row.id}`, async () => {
    try { await orderApi.revert(row.id); ElMessage.success('已撤回为草稿'); load(); }
    catch (e: any) { errToast(e?.response?.data?.msg ?? '撤回失败'); }
  });
}
function canDeleteDraft(row: any) {
  return row.status === 'DRAFT' && (isAdmin.value || (authStore.role === UserRole.BUSINESS
    && authStore.userId != null && Number(row.created_by) === Number(authStore.userId)));
}
async function removeDraft(row: any) {
  if (acting.value || !canDeleteDraft(row) || row.delete_blocked_by?.length) return;
  await runAction('remove:' + row.id, async () => {
    try {
      await ElMessageBox.confirm(`确认删除订单草稿「${row.order_no}」？`, '删除订单草稿', { type: 'warning', confirmButtonText: '确认删除' });
    } catch { return; }
    try { await orderApi.remove(row.id); ElMessage.success('已删除订单草稿'); }
    catch (e: any) { errToast(e?.response?.data?.msg ?? '删除失败'); }
    await load();
  });
}
/**
 * 批量删除。
 * 【被拦下的要说清为什么】后端不止拦「非草稿」，还会拦「名下还有未删除合同的草稿单」——
 * 原来 `catch { fail++ }` 把 msg 吞了，用户只看到「拦截 N 条」，完全不知道该去处理什么（同样式见样衣列表）。
 */
async function batchRemove() {
  try { await ElMessageBox.confirm(`确认删除选中的 ${selected.value.length} 条记录?此操作不可恢复。`, "批量删除", { type: "warning" }); } catch { return; }
  let ok = 0;
  const reasons: string[] = [];
  for (const row of selected.value) {
    try { await orderApi.remove(row.id); ok++; }
    catch (e: any) { reasons.push(`${row.order_no ?? row.id}：${e?.response?.data?.msg ?? '未知原因'}`); }
  }
  if (!reasons.length) ElMessage.success(`删除完成：成功 ${ok} 条`);
  else {
    ElMessageBox.alert(reasons.join('<br>'), `删除完成：成功 ${ok} 条，拦截 ${reasons.length} 条`,
      { dangerouslyUseHTMLString: true, confirmButtonText: '知道了' });
  }
  load();
}
// 导出：当前筛选下全量、逐页拉取（B152）。原来只导当前一页 20 行，文件却叫「订单.csv」
const exporting = ref(false);
async function exportOrders() {
  if (exporting.value) return;
  exporting.value = true;
  try {
    const orders = await readLedger(params => {
      if (params.page > EXPORT_ALL_MAX_PAGES) throw new Error('订单过多，请缩小筛选范围后分次导出。');
      return orderApi.list(params);
    }, { ...query });
    const rows = orders.flatMap(row => {
      const lines = orderLines(row);
      // 订单级数据只写在首个有效 PO 上，直接求和不会重复计入同一张订单。
      const first = lines.findIndex(line => !line.unmatched);
      // 缺少分行数量的历史订单只列一次整单金额，不能按件数猜分配。
      const headerOnly = !row.po_details?.some((p: PoLine) => 'amount' in p)
        || (lines.every(l => l.amount == null) && row.total_amount != null);
      return lines.map((line, i) => [
        row.order_no, line.style_no, line.po_no, line.bds_order_no,
        numCell(line.order_qty, '#,##0'), numCell(line.invoice_qty, '#,##0'),
        row.middleman_name, row.buyer_name, i === first ? numCell(row.qty_total, '#,##0') : '',
        !headerOnly || i === first ? numCell(line.unit_price, '#,##0.0000') : '', line.currency ?? '',
        headerOnly ? (i === first ? numCell(row.total_amount) : '') : numCell(line.amount),
        row.delivery_date, statusLabel(row.status),
        line.unmatched ? '开票记录对应的 PO 待核对' : (headerOnly && lines.length > 1 && i === first ? '历史整单金额' : ''),
      ]);
    });
    await exportDocXlsx({
      sheetName: '订单', title: '订单明细', filename: '订单.xlsx',
      blocks: [{ kind: 'table', rows, head: [
        '订单编号', ...poColumns.map(col => col.label), '中间商', '最终买家', '订单总件数',
        '单品单价', '币种', '下单金额', '约定交期', '状态', '备注',
      ] }],
    });
    ElMessage.success(`已导出全部 ${orders.length} 张订单`);
  } catch (e: any) { errToast(e?.response?.data?.msg ?? e?.message ?? '导出失败'); }
  finally { exporting.value = false; }
}
onMounted(load);

function orderActions(row: any): RowAction[] {
  const canGenerate = canGenerateContracts(row);
  const referenced = !!row.delete_blocked_by?.length;
  return [
    { label: '编辑', hidden: !canEditRow(row), run: () => goEdit(row) },
    { label: '查看', run: () => goView(row) },
    { label: row.status==='DRAFT'?'审批':'审批变更', hidden: row.approval_status !== 'PENDING' || !canReview.value, disabled: !!acting.value, run: () => row.status==='DRAFT'?doApprove(row):goView(row) },
    { label: '生成材料合同', hidden: !canGenerate, hint: '未下单的材料按供应商拆单', run: () => onGenContract('material', row) },
    { label: '生成加工合同', hidden: !canGenerate, hint: '带入订单明细', run: () => onGenContract('process', row) },
    { label: '复制', hidden: !canEdit.value, disabled: copying.value !== null, run: () => doCopy(row) },
    { label: '打印对客确认单', hint: '不含成本', run: () => onPrint('customer', row) },
    { label: '打印生产通知单', hint: '不含客户和价格', run: () => onPrint('factory', row) },
    { label: '打印内部单据', hint: '含全部字段', run: () => onPrint('internal', row) },
    { label: '撤回', hidden: row.status !== 'CONFIRMED' || row.approval_status==='PENDING' || !canEdit.value, disabled: acting.value !== null, run: () => doRevert(row) },
    { label: '删除草稿', danger: true, hidden: !canDeleteDraft(row), disabled: !!acting.value || referenced, hint: referenced ? '已被以下单据引用：' + row.delete_blocked_by.join('、') : undefined, run: () => removeDraft(row) },
  ];
}
</script>

<style scoped>
.list-page { padding: 16px; display: flex; flex-direction: column; gap: 12px; }
.toolbar-card, .table-card { background: var(--el-bg-color); border: 1px solid var(--el-border-color-light); border-radius: 6px; padding: 12px 14px; }
.toolbar { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
.tools-left, .tools-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.advanced { margin-top: 12px; padding-top: 12px; border-top: 1px dashed var(--el-border-color); }
.footer { display: flex; justify-content: space-between; align-items: center; margin-top: 12px; }
.sel-info { font-size: 14px; color: var(--el-text-color-secondary); }
.tip { margin-top: 8px; font-size: 13px; color: var(--el-text-color-secondary); }
:deep(.el-table__body .order-po-cell .cell), :deep(.el-table__body .order-price-cell .cell) { padding-inline: 0; }
.po-line { display: flex; align-items: center; gap: 4px; padding: 0 10px; height: 30px; box-sizing: border-box; font-variant-numeric: tabular-nums; }
.po-line + .po-line { border-top: 1px solid var(--el-border-color-lighter); }
.po-value { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.po-total { font-weight: 600; background: var(--el-fill-color-light); }
.po-warning { color: var(--el-color-warning-dark-2); font-size: 12px; white-space: nowrap; }
:deep(.done-row) { background: #F0F7F4 !important; }
/* 依据表格可用宽度切换，兼容菜单收起和窗口缩放。 */
.order-register { container-type: inline-size; }
.order-register[data-screen-fit] .po-line { padding-inline: 3px; height: var(--po-height, 30px); }
.order-register[data-screen-fit] .po-value { overflow-wrap: anywhere; white-space: normal; line-height: 18px; }
.order-register[data-screen-fit] :deep(.fit-sheet .order-po-cell > .cell),
.order-register[data-screen-fit] :deep(.fit-sheet .order-price-cell > .cell) { padding-inline: 0; }
/* 表头与每张订单共用列宽。订单编号下放买家，交期下放业务员，七个 PO 字段仍逐笔对齐。 */
@container (min-width: 625px) {
  .order-register[data-fit-wrapped] :deep(.fit-wrapped tr) {
    display: grid;
    grid-template-columns: 28px 106fr 90fr 81fr 94fr 58fr 58fr 85fr 94fr 76fr 80px 100px;
    grid-template-rows: auto auto;
    border-bottom: 0;
  }
  .order-register[data-fit-wrapped] :deep(.fit-wrapped tr > .el-table__cell) {
    grid-row: 1 / 3; min-width: 0; display: flex; flex-direction: column;
    justify-content: center; padding: 4px 0;
  }
  .order-register[data-fit-wrapped] :deep(.fit-wrapped tr > td::after) { display: none; }
  .order-register[data-fit-wrapped] :deep(.fit-wrapped .el-table__cell > .cell) {
    font-size: clamp(12px, 1.31cqi, 13px); line-height: 18px; padding-inline: 3px;
  }
  .order-register[data-fit-wrapped] :deep(.fit-wrapped th .cell) { text-wrap: balance; }
  /* 数字和编号统一使用半角标点，避免订单号中的连字符占满一个汉字宽。 */
  .order-register[data-fit-wrapped] :deep(.fit-wrapped td:is(.order-id,.order-due,.order-po-cell,.order-price-cell) .cell) {
    font-family: Arial, var(--font);
  }
  .order-register[data-fit-wrapped] :deep(.fit-wrapped tr > :is(.order-id,.order-customer)) { grid-column: 2; }
  .order-register[data-fit-wrapped] :deep(.fit-wrapped tr > :is(.order-due,.order-owner)) { grid-column: 10; }
  .order-register[data-fit-wrapped] :deep(.fit-wrapped tr > :is(.order-id,.order-due)) {
    grid-row: 1; justify-content: end; border-bottom: 0; padding-bottom: 0;
  }
  .order-register[data-fit-wrapped] :deep(.fit-wrapped tr > :is(.order-customer,.order-owner)) {
    grid-row: 2; justify-content: start; padding-top: 0; color: var(--gray-5); font-weight: 400;
  }
  .order-register[data-fit-wrapped] :deep(.fit-wrapped td.order-customer > .cell) {
    white-space: nowrap !important; overflow: hidden; text-overflow: ellipsis;
  }
  .order-register[data-fit-wrapped] :deep(.fit-wrapped td.order-id) { color: var(--indigo); font-weight: 600; }
  .order-register[data-fit-wrapped] :deep(.fit-wrapped tr > td:is(.order-po-cell,.order-price-cell)),
  .order-register[data-fit-wrapped] :deep(.fit-wrapped tr > td:is(.order-po-cell,.order-price-cell) > .cell) { padding: 0; }
  .order-register[data-fit-wrapped] :deep(.fit-wrapped tr > :is(.order-status,.doc-action-cell)) { text-align: center; }
  .order-register[data-fit-wrapped] :deep(.fit-wrapped .order-status .cell) {
    display: flex; flex-wrap: wrap; justify-content: center; gap: 2px;
  }
  .order-register[data-fit-wrapped] :deep(.fit-wrapped .order-status .el-tag) { margin-left: 0 !important; padding-inline: 4px; }
  .order-register[data-fit-wrapped] :deep(.fit-wrapped .row-actions) { flex-wrap: nowrap; justify-content: center; gap: 2px; }
  .order-register[data-fit-wrapped] :deep(.fit-wrapped .row-actions :is(.action-direct,.action-more)) {
    flex-shrink: 0; padding-inline: 3px;
  }
}
/* 小屏桌面将状态和操作上下对齐，给金额、编号留出宽度。 */
@container (min-width: 625px) and (max-width: 910px) {
  .order-register[data-fit-wrapped] :deep(.fit-wrapped tr) {
    grid-template-columns: 24px 98fr 85fr 73fr 61fr 38fr 38fr 54fr 63fr 68fr 92px;
  }
  .order-register[data-fit-wrapped] :deep(.fit-wrapped tr > .order-status) {
    grid-area: 1 / 11; justify-content: end; border-bottom: 0; padding-bottom: 1px;
  }
  .order-register[data-fit-wrapped] :deep(.fit-wrapped tr > .doc-action-cell) {
    grid-area: 2 / 11; justify-content: start; padding-top: 1px;
  }
  .order-register[data-fit-wrapped] :deep(.fit-wrapped .el-table__cell > .cell) { padding-inline: 2px; }
  .order-register[data-fit-wrapped] .po-line { padding-inline: 2px; }
}
</style>
