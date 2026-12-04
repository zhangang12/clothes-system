<template>
  <div class="page-container">
    <RuleHint>拼柜<b>一票多款</b>:每款一行、金额为该款发票金额;逐笔收汇<b>按各款发票金额占比分摊</b>;在结算单点「同步发票收汇」即按订单份额拉取收汇。</RuleHint>
    <el-card class="search-card">
      <el-form inline>
        <!-- #76 E：财务/管理员多一个「按客户应收」 -->
        <el-form-item v-if="canSeeReceivables">
          <el-radio-group v-model="view" @change="onViewChange">
            <el-radio-button value="list">发票</el-radio-button>
            <el-radio-button value="receivables">按客户应收</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <template v-if="view === 'list'">
          <el-form-item label="关键词">
            <el-input v-model="keyword" placeholder="发票号 / 客户" clearable style="width:200px" @clear="search" @keyup.enter="search" />
          </el-form-item>
          <el-form-item v-if="customerFilter">
            <el-tag closable @close="clearCustomerFilter">客户：{{ customerFilter.name }}</el-tag>
          </el-form-item>
          <el-form-item>
            <el-button type="primary" :icon="Search" @click="search">搜索</el-button>
          </el-form-item>
        </template>
      </el-form>
    </el-card>

    <!-- #76 E qiao「收款后上传水单，可统计出已收汇金额和未收汇金额」：每家客户已开票、已收汇、未收汇 -->
    <el-card v-if="view === 'receivables'" v-loading="recLoading">
      <template #header>
        <div class="card-header"><span>按客户应收（同币种相加，不同币种分开）</span></div>
      </template>
      <TableColumnScroll :table="receivableTable" />
      <el-table class="business-list-table" ref="receivableTable" :data="receivables" border stripe empty-text="还没有出口发票">
        <el-table-column prop="customer" label="客户" min-width="160" show-overflow-tooltip />
        <el-table-column prop="currency" label="币种" width="70" />
        <el-table-column prop="invoice_count" label="发票张数" width="90" align="right" />
        <el-table-column label="已开票" width="130" align="right"><template #default="{ row }">{{ money(row.invoiced) }}</template></el-table-column>
        <el-table-column label="已收汇" width="130" align="right"><template #default="{ row }">{{ money(row.received) }}</template></el-table-column>
        <el-table-column label="未收汇" width="130" align="right">
          <template #default="{ row }"><span :class="{ 'rec-open': row.outstanding > 0.01 }">{{ money(row.outstanding) }}</span></template>
        </el-table-column>
        <el-table-column label="未收齐的发票" width="170">
          <template #default="{ row }">
            <template v-if="row.open_count">{{ row.open_count }} 张<span v-if="row.oldest_open_date" class="rec-sub">，最早 {{ row.oldest_open_date }}</span></template>
            <span v-else class="rec-sub">都已收齐</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="90" fixed="right">
          <template #default="{ row }"><el-button link type="primary" size="small" @click="showCustomerInvoices(row)">看发票</el-button></template>
        </el-table-column>
      </el-table>
      <div v-if="recTotals.length" class="rec-total">
        合计：<span v-for="t in recTotals" :key="t.currency" class="rec-total-item">{{ t.currency }} 已开票 {{ money(t.invoiced) }} · 已收汇 {{ money(t.received) }} · 未收汇 {{ money(t.outstanding) }}</span>
      </div>
    </el-card>

    <el-card v-show="view === 'list'">
      <template #header>
        <div class="card-header">
          <span>出口发票（收入侧留痕 · 拼柜一票多款按金额占比分摊收汇）</span>
          <el-button v-if="canEdit" type="primary" :icon="Plus" @click="openCreate">登记发票</el-button>
        </div>
      </template>

      <TableColumnScroll :table="invoiceTable" />
      <el-table class="business-list-table" ref="invoiceTable" :data="list" v-loading="loading" border stripe>
        <el-table-column prop="invoice_no" label="发票号" width="160" />
        <el-table-column prop="invoice_date" label="开票日期" width="110">
          <template #default="{ row }">{{ row.invoice_date || '—' }}</template>
        </el-table-column>
        <el-table-column prop="etd" label="预计开船日期（ETD）" width="158">
          <template #default="{ row }">{{ row.etd || '—' }}</template>
        </el-table-column>
        <el-table-column prop="customer_name" label="抬头客户" width="140" show-overflow-tooltip>
          <template #default="{ row }">{{ row.customer_name || '—' }}</template>
        </el-table-column>
        <el-table-column label="款项行" min-width="180" show-overflow-tooltip>
          <template #default="{ row }">
            {{ (row.items ?? []).map((it: any) => `${it.style_no ?? '款'}:${amountText(Number(it.amount))}`).join(' / ') || '—' }}
          </template>
        </el-table-column>
        <el-table-column prop="total_amount" label="发票总额" min-width="130" align="right">
          <template #default="{ row }">{{ row.currency || 'USD' }} {{ amountText(Number(row.total_amount)) }}</template>
        </el-table-column>
        <el-table-column label="已收汇" min-width="145" align="right">
          <template #default="{ row }">
            {{ row.currency || 'USD' }} {{ amountText(Number(row.receipt_total ?? 0)) }}
            <el-tag v-if="+(row.receipt_total ?? 0) + 0.01 < +row.total_amount" type="warning" size="small">待收汇</el-tag>
            <el-tag v-else type="success" size="small">已收齐</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="210" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" size="small" @click="viewDetail(row.id)">详情/收汇</el-button>
            <template v-if="canMaintain(row)">
              <el-tooltip v-if="blockReason(row)" :content="blockReason(row)" placement="top">
                <span class="locked-label" tabindex="0">已锁定</span>
              </el-tooltip>
              <template v-else>
                <el-button link type="primary" size="small" :loading="loadingEditId === Number(row.id)" @click="openEdit(row)">修改</el-button>
                <el-button link type="danger" size="small" :disabled="deletingId !== null" @click="confirmRemove(row)">删除</el-button>
              </template>
            </template>
          </template>
        </el-table-column>
      </el-table>

      <div class="pagination">
        <el-pagination v-model:current-page="page" v-model:page-size="size" :total="total"
          :page-sizes="[10, 20, 50]" layout="total, sizes, prev, pager, next" @change="load" />
      </div>
    </el-card>

    <!-- 登记发票 -->
    <el-dialog v-model="createVisible" :title="editing ? '修改出口发票' : '登记出口发票'" width="min(700px, 96vw)"
      :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving" append-to-body @close="invalidateImport">
      <div class="invoice-import">
        <div><b>发票附件</b><small>支持 Excel、图片和 PDF，单个文件最大 20 MB。上传后可核对、修改识别结果。</small></div>
        <div><el-button size="small" @click="exportInvoiceTemplate">下载 Excel 模板</el-button>
          <el-button size="small" type="primary" plain :loading="importing" :disabled="saving" @click="fileInput?.click()">上传并识别</el-button>
          <input ref="fileInput" hidden type="file" accept=".xlsx,.xls,.png,.jpg,.jpeg,.webp,.pdf" @change="importSource" /></div>
        <el-link v-if="form.source_url" type="primary" @click="preview?.open(form.source_url,'出口发票原件')">查看已上传原件</el-link>
        <div v-if="importNotes.length" class="import-notes" role="status">
          <div v-for="note in importNotes" :key="note">{{ note }}</div>
          <el-checkbox v-model="checkedImport">已按原件核对以上项目</el-checkbox>
        </div>
      </div>
      <el-alert v-if="formError" type="error" :title="formError" :closable="false" show-icon class="form-error" />
      <el-form :model="form" label-width="90px" :disabled="importing || saving">
        <el-form-item label="发票号" required>
          <el-input v-model="form.invoice_no" placeholder="唯一" />
        </el-form-item>
        <el-row :gutter="16">
          <el-col :xs="24" :sm="12">
            <el-form-item label="开票日期">
              <el-date-picker v-model="form.invoice_date" type="date" value-format="YYYY-MM-DD" style="width:100%" />
            </el-form-item>
          </el-col>
          <el-col :xs="24" :sm="12">
            <el-form-item class="etd-field" label="船期（ETD）" label-width="100px" title="预计开船日期（ETD）">
              <el-date-picker v-model="form.etd" aria-label="预计开船日期（ETD）" type="date" value-format="YYYY-MM-DD" placeholder="选填" clearable style="width:100%" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="16">
          <el-col :span="12">
            <!-- #76 E：挂上客户才进得了「按客户应收」；不选时按款项行订单的客户带出（订单都属于同一家时） -->
            <el-form-item label="客户">
              <el-select v-model="form.customer_id" filterable remote clearable :remote-method="searchCustomers" :loading="customersLoading"
                placeholder="不选按订单的客户带出" style="width:100%" @change="onPickCustomer">
                <el-option v-if="form.customer_id && !customers.some(c => Number(c.id) === form.customer_id)"
                  :value="form.customer_id" :label="selectedCustomerLabel || ('已关联客户 #' + form.customer_id)" />
                <el-option v-for="c in customers" :key="c.id" :label="c.name" :value="Number(c.id)" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="抬头客户">
              <el-input v-model="form.customer_name" placeholder="不填用客户的英文全称" />
            </el-form-item>
          </el-col>
          <el-col :span="24">
            <el-form-item label="备注">
              <el-input v-model="form.remark" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-divider>款项行（拼柜一票多款：每款一行，金额为该款发票金额）</el-divider>
        <div v-for="(it, idx) in form.items" :key="it.key" class="item-row">
          <el-row :gutter="8" align="middle">
            <el-col :span="10">
              <!-- 远程搜索（B102）：原来只拉前 100 张当「全部」，订单超过 100 张后最老的从下拉里消失 -->
              <el-select
                v-model="it.order_id" filterable remote reserve-keyword clearable :remote-method="searchOrders" :loading="ordersLoading"
                placeholder="关联订单(输入款号/订单号搜索)" style="width:100%" @change="(v: any) => onPickOrder(it, v)"
              >
                <el-option v-if="it.order_id && !orders.some(o => Number(o.id) === Number(it.order_id))"
                  :value="it.order_id" :label="it.order_label || ('已关联订单 #' + it.order_id)" />
                <el-option v-for="o in orders" :key="o.id" :label="`${o.style_no || '无款号'} · ${o.order_no}`" :value="o.id" />
              </el-select>
            </el-col>
            <el-col :span="6"><el-input v-model="it.style_no" placeholder="款号" /></el-col>
            <el-col :span="5">
              <el-input-number v-model="it.amount" :min="editing ? 0.0001 : 0.01" :precision="editing ? 4 : 2" :controls="false" :placeholder="'金额 ' + form.currency" style="width:100%" />
            </el-col>
            <el-col :span="3"><el-button link type="danger" :aria-label="'删除第 ' + (idx + 1) + ' 行'" @click="form.items.splice(idx, 1)">删除行</el-button></el-col>
          </el-row>
        </div>
        <el-button style="width:100%;margin-top:8px" @click="form.items.push(newItem())">+ 加款项行</el-button>
        <div class="hint" style="margin-top:6px">发票总额（{{ form.currency }}） <b>{{ amountText(itemsTotal) }}</b></div>
      </el-form>
      <template #footer>
        <el-button :disabled="saving" @click="createVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" :disabled="importing" @click="doCreate">保存</el-button>
      </template>
    </el-dialog>

    <!-- 详情/收汇 -->
    <el-dialog v-model="detailVisible" title="发票详情 · 逐笔收汇" width="760px" destroy-on-close>
      <template v-if="detail">
        <CompanyAssignmentHistory kind="export_invoice" :doc-id="detail.id" />
        <div v-if="canEdit" class="invoice-actions">
          <template v-if="canMaintain(detail) && !blockReason(detail)">
            <el-button type="primary" plain size="small" :loading="loadingEditId === Number(detail.id)" @click="openEdit(detail)">修改发票</el-button>
            <el-button type="danger" plain size="small" :disabled="deletingId !== null" @click="confirmRemove(detail)">删除发票</el-button>
          </template>
          <span v-else class="hint">{{ blockReason(detail) || '此发票由其他人员登记，可联系经办人或财务修改。' }}</span>
        </div>
        <el-descriptions :column="3" border size="small">
          <el-descriptions-item label="发票号">{{ detail.invoice_no }}</el-descriptions-item>
          <el-descriptions-item label="开票日期">{{ detail.invoice_date || '—' }}</el-descriptions-item>
          <el-descriptions-item label="预计开船日期（ETD）">{{ detail.etd || '—' }}</el-descriptions-item>
          <el-descriptions-item v-if="detail.source_url" label="发票原件"><el-link type="primary" @click="preview?.open(detail.source_url,'出口发票原件')">查看附件</el-link></el-descriptions-item>
          <el-descriptions-item label="发票总额">{{ detail.currency || 'USD' }} {{ amountText(Number(detail.total_amount)) }}</el-descriptions-item>
          <el-descriptions-item :label="'已收/差额（' + (detail.currency || 'USD') + '）'">
            {{ amountText(Number(detail.receipt_total)) }} / <span :class="{ 'text-danger': +detail.receipt_balance > 0.01 }">{{ amountText(Number(detail.receipt_balance)) }}</span>
          </el-descriptions-item>
        </el-descriptions>
        <el-divider content-position="left">款项行（收汇按金额占比分摊到各款）</el-divider>
        <el-table :data="detail.items" border size="small">
          <el-table-column prop="style_no" label="款号" width="130" />
          <el-table-column prop="order_id" label="订单ID" width="90" align="center">
            <template #default="{ row }">{{ row.order_id ?? '—' }}</template>
          </el-table-column>
          <el-table-column prop="amount" :label="'金额（' + (detail.currency || 'USD') + '）'" width="110" align="right">
            <template #default="{ row }">{{ amountText(Number(row.amount)) }}</template>
          </el-table-column>
          <el-table-column label="占比" align="right">
            <template #default="{ row }">{{ +detail.total_amount ? ((+row.amount / +detail.total_amount) * 100).toFixed(1) + '%' : '—' }}</template>
          </el-table-column>
        </el-table>
        <el-divider content-position="left">逐笔收汇（多笔多汇率）</el-divider>
        <div class="detail-toolbar" v-if="canEdit">
          <el-button size="small" type="primary" @click="receiptVisible = true">+ 登记收汇</el-button>
        </div>
        <el-table :data="detail.receipts" border size="small">
          <el-table-column prop="receipt_date" label="日期" width="110" />
          <el-table-column prop="amount" :label="'金额（' + (detail.currency || 'USD') + '）'" width="110" align="right">
            <template #default="{ row }">{{ amountText(Number(row.amount)) }}</template>
          </el-table-column>
          <el-table-column prop="exchange_rate" label="汇率" width="90" align="right">
            <template #default="{ row }">{{ row.exchange_rate != null ? (+row.exchange_rate).toFixed(4) : '—' }}</template>
          </el-table-column>
          <el-table-column label="水单" width="70" align="center">
            <template #default="{ row }">
              <el-link v-if="row.slip_url" type="primary" @click="preview?.open(row.slip_url, '付款水单')">查看</el-link>
              <span v-else>—</span>
            </template>
          </el-table-column>
          <el-table-column prop="remark" label="备注" show-overflow-tooltip />
          <el-table-column v-if="canSeeReceivables" label="操作" width="70" align="center">
            <template #default="{ row }">
              <el-popconfirm title="删除该笔收汇？" @confirm="doRemoveReceipt(row.id)">
                <template #reference><el-button link type="danger" size="small">删除</el-button></template>
              </el-popconfirm>
            </template>
          </el-table-column>
        </el-table>
      </template>
    </el-dialog>

    <!-- 登记收汇 -->
    <el-dialog v-model="receiptVisible" title="登记收汇" width="440px">
      <el-form :model="receiptForm" label-width="90px">
        <el-form-item :label="'金额（' + (detail?.currency || 'USD') + '）'" required>
          <el-input-number v-model="receiptForm.amount" :min="0.01" :precision="2" style="width:100%" />
        </el-form-item>
        <el-form-item label="该笔汇率">
          <el-input-number v-model="receiptForm.exchange_rate" :min="0" :precision="4" placeholder="按银行水单" style="width:100%" />
        </el-form-item>
        <el-form-item label="收汇日期" required>
          <el-date-picker v-model="receiptForm.receipt_date" type="date" value-format="YYYY-MM-DD" style="width:100%" />
        </el-form-item>
        <el-form-item label="银行水单">
          <FileUpload v-model="receiptForm.slip_url" :limit="1" accept="image/*,.pdf" list-type="text" sensitive />
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="receiptForm.remark" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="receiptVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="doAddReceipt">确认</el-button>
      </template>
    </el-dialog>
  </div>

    <FilePreviewDialog ref="preview" />
</template>

<script setup lang="ts">
import TableColumnScroll from '@/components/TableColumnScroll.vue';
import CompanyAssignmentHistory from '@/components/CompanyAssignmentHistory.vue';
import { errToast } from '@/api';
import { useRoute, useRouter } from 'vue-router';
import { ref, reactive, computed, onMounted, onBeforeUnmount } from 'vue';
import { droppedButFilledRows, droppedMessage } from '@/utils/lineCheck';
import { ElMessage, ElMessageBox } from 'element-plus';
import { exportInvoiceTemplate } from '@/utils/exportInvoiceTemplate';
import { Search, Plus } from '@element-plus/icons-vue';
import FilePreviewDialog from '@/components/FilePreviewDialog.vue';
import { exportInvoiceApi } from '@/api/exportInvoice';
import { customerApi } from '@/api/customer';
import { useRemoteOptions } from '@/utils/remoteOptions';
import { useAuthStore } from '@/stores/auth';
import { UserRole } from '@i9/types';
import FileUpload from '@/components/FileUpload.vue';

const invoiceTable = ref();
const receivableTable = ref();
const authStore = useAuthStore();
const preview = ref<any>(null);
const isAdmin = computed(() => authStore.hasRole(UserRole.ADMIN));
const canEdit = computed(() => isAdmin.value || authStore.hasRole(UserRole.FINANCE) || authStore.hasRole(UserRole.BUSINESS));
// 按客户应收接口只给管理员/财务（后端 @Roles 同口径），别人不显示入口
const canSeeReceivables = computed(() => isAdmin.value || authStore.hasRole(UserRole.FINANCE));

const loading = ref(false);
const saving = ref(false);
const route = useRoute();
const router = useRouter();
const list = ref<any[]>([]);
const total = ref(0);
const page = ref(1);
const size = ref(20);
const keyword = ref('');

async function load() {
  loading.value = true;
  try {
    const res: any = await exportInvoiceApi.list({
      page: page.value, size: size.value, keyword: keyword.value || undefined, customer_id: customerFilter.value?.id,
    });
    list.value = res?.data ?? [];
    total.value = res?.total ?? 0;
  } finally { loading.value = false; }
}

// 点「搜索」时页码归 1（B107）：翻到第 3 页再搜，结果不足 3 页会得到一张空表
function search() { page.value = 1; load(); }

// ── #76 E 按客户应收 ──
const view = ref<'list' | 'receivables'>('list');
const receivables = ref<any[]>([]);
const recLoading = ref(false);
const customerFilter = ref<{ id: number; name: string } | null>(null);
async function loadReceivables() {
  recLoading.value = true;
  try { receivables.value = ((await exportInvoiceApi.receivables()) as any)?.data ?? []; }
  catch (e: any) { errToast(e?.response?.data?.msg ?? '应收汇总获取失败'); }
  finally { recLoading.value = false; }
}
function onViewChange(v: any) { if (v === 'receivables') loadReceivables(); }
const recTotals = computed(() => {
  const by = new Map<string, { currency: string; invoiced: number; received: number; outstanding: number }>();
  for (const r of receivables.value) {
    const t = by.get(r.currency) ?? { currency: r.currency, invoiced: 0, received: 0, outstanding: 0 };
    t.invoiced += +r.invoiced; t.received += +r.received; t.outstanding += +r.outstanding;
    by.set(r.currency, t);
  }
  return [...by.values()];
});
/** 看某家客户的发票：有客户的按客户筛；没挂客户的按抬头文字搜（「未填客户」那组没法筛，只回到全部） */
function showCustomerInvoices(row: any) {
  view.value = 'list';
  if (row.customer_id != null) { customerFilter.value = { id: Number(row.customer_id), name: row.customer }; keyword.value = ''; }
  else { customerFilter.value = null; keyword.value = row.customer === '未填客户' ? '' : row.customer; }
  search();
}
function clearCustomerFilter() { customerFilter.value = null; search(); }
const money = (v: any) => (Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// 登记发票的客户下拉：远程搜索（客户接口一页最多 100 条）
const { options: customers, loading: customersLoading, search: searchCustomers } = useRemoteOptions<any>({
  fetch: async (kw) => ((await customerApi.list({ page: 1, size: 50, ...(kw ? { keyword: kw } : {}) } as any)) as any).data ?? [],
});
function onPickCustomer(id: any) {
  const c = customers.value.find((x: any) => Number(x.id) === Number(id));
  selectedCustomerLabel.value = c?.name || '';
  // 抬头空着时顺手用客户的英文全称（没有就用名称）补上；已经填了就不动
  if (c && !String(form.customer_name ?? '').trim()) form.customer_name = c.legal_name || c.name || '';
}

// 关联订单下拉走后端搜索（B102）：进页面先摆最近一批，输入时按款号/订单号去后端搜
const { options: orders, loading: ordersLoading, search: searchOrders } = useRemoteOptions<any>({
  fetch: async (kw) => (((await exportInvoiceApi.orderOptions(kw)) as any).data ?? []).map((o:any)=>({...o,id:Number(o.id)})),
});
const loadOrders = () => searchOrders('');
const loadCustomers = () => searchCustomers('');
function onPickOrder(it: InvoiceItemForm, id?: number) {
  const o = orders.value.find((x: any) => x.id === id);
  it.order_label = o?.order_no || '';
  if (o?.style_no && !it.style_no) it.style_no = o.style_no;
}
onMounted(async () => {
  await Promise.all([load(), ...(canEdit.value ? [loadOrders(), loadCustomers()] : [])]);
  // 别的单据跳过来(/export-invoices/:id/view):自动打开该单详情
  const rid = Number(route.params.id);
  if (rid) {
    await viewDetail(rid);
  }
});

// 登记和修改共用表单。编辑时从详情复制字段，取消不会改动列表或已保存的明细。
const createVisible = ref(false);
const editing = ref<{ id: number; version: string; source: string } | null>(null);
const formError = ref('');
const loadingEditId = ref<number | null>(null);
const deletingId = ref<number | null>(null);
const selectedCustomerLabel = ref('');
let recordRequest = 0;
let lineKey = 0;
let mounted = true;
function newItem(item?: { order_id?: number | string; style_no?: string; amount?: number | string; order_no?: string }) {
  return {
    key: ++lineKey,
    order_id: item?.order_id ? Number(item.order_id) : undefined,
    order_label: item?.order_no || '',
    style_no: item?.style_no || '',
    amount: item?.amount != null ? Number(item.amount) : undefined,
  };
}
type InvoiceItemForm = ReturnType<typeof newItem>;
const form = reactive({
  source_url: '', invoice_no: '', invoice_date: '', etd: '', currency: 'USD', customer_name: '', customer_id: undefined as number | undefined, remark: '',
  items: [newItem()],
});
const itemsTotal = computed(() => form.items.reduce((s, it) => s + Math.round((Number(it.amount) || 0) * 10000), 0) / 10000);
const amountText = (value: number) => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
function canMaintain(invoice: any) {
  return canSeeReceivables.value || (canEdit.value && !!authStore.userId && Number(invoice.created_by) === authStore.userId);
}
function blockReason(invoice: any): string {
  return invoice.mutation_block_reason || (Number(invoice.receipt_count) > 0 || invoice.receipts?.length || Number(invoice.receipt_total) > 0
    ? '已登记收汇，发票已锁定。' : '');
}
function invalidateImport() {
  importVersion++;
  importing.value = false;
}
function resetForm() {
  invalidateImport();
  editing.value = null;
  selectedCustomerLabel.value = '';
  formError.value = '';
  importNotes.value = [];
  checkedImport.value = false;
  Object.assign(form, { source_url: '', invoice_no: '', invoice_date: '', etd: '', currency: 'USD', customer_name: '', customer_id: undefined, remark: '', items: [newItem()] });
}
function openCreate() {
  if (!canEdit.value) return;
  ++recordRequest;
  loadingEditId.value = null;
  resetForm();
  createVisible.value = true;
}
async function openEdit(row: any) {
  if (!canMaintain(row) || blockReason(row)) return;
  const id = Number(row.id);
  const request = ++recordRequest;
  loadingEditId.value = id;
  try {
    const res = await exportInvoiceApi.get(id);
    if (request !== recordRequest) return;
    const invoice = res?.data ?? res;
    if (!canMaintain(invoice) || blockReason(invoice) || !invoice.edit_version) {
      ElMessage.warning(blockReason(invoice) || '发票状态已变化，请刷新列表。');
      if (Number(detail.value?.id) === id) detail.value = invoice;
      void load();
      return;
    }
    resetForm();
    editing.value = { id, version: invoice.edit_version, source: invoice.source_url || '' };
    const customerId = invoice.customer_id ? Number(invoice.customer_id) : undefined;
    selectedCustomerLabel.value = invoice.customer_label || '';
    Object.assign(form, { invoice_no: invoice.invoice_no, invoice_date: invoice.invoice_date || '', etd: invoice.etd || '', currency: invoice.currency || 'USD',
      customer_name: invoice.customer_name || '', customer_id: customerId, remark: invoice.remark || '', source_url: invoice.source_url || '',
      items: (invoice.items || []).map(newItem),
    });
    createVisible.value = true;
  } catch (e: any) {
    if (request === recordRequest) errToast(e?.response?.data?.msg || '发票读取失败，请重新点击修改');
  } finally {
    if (request === recordRequest) loadingEditId.value = null;
  }
}
onBeforeUnmount(() => { mounted = false; ++recordRequest; invalidateImport(); });
const fileInput=ref<HTMLInputElement>();
const importing=ref(false), checkedImport=ref(false), importNotes=ref<string[]>([]);
let importVersion=0;
async function importSource(event:Event) {
  const input=event.target as HTMLInputElement, file=input.files?.[0]; input.value='';
  if (!file || importing.value) return;
  if (file.size>20*1024*1024) {ElMessage.warning('附件超过 20 MB');return;}
  const version = ++importVersion;
  if (form.source_url || form.invoice_no || form.invoice_date || form.etd || form.customer_id || form.customer_name || form.remark || form.items.some(r=>r.order_id || r.style_no || r.amount!=null)) {
    try {await ElMessageBox.confirm('使用本次附件替换已填写的票头和款项行？','更换发票附件',{confirmButtonText:'替换',cancelButtonText:'取消'});} catch { return; }
  }
  if (version !== importVersion || !createVisible.value) return;
  importing.value=true;
  try {
    const {data}=await exportInvoiceApi.importFile(file);
    if (version!==importVersion || !createVisible.value) return;
    form.source_url=data.source_url;
    checkedImport.value=false;
    importNotes.value=[...new Set<string>(data.error ? [data.error] : (data.warnings || []))];
    Object.assign(form,{invoice_no:data.invoice_no || '',invoice_date:data.invoice_date || '',etd:data.etd || '',customer_name:data.customer_name || '',customer_id:undefined,remark:data.remark || ''});
    const rows=(data.items || []).map((r:any,i:number)=>{
      if (r.order_id && !orders.value.some(o=>Number(o.id)===Number(r.order_id))) orders.value.push({id:Number(r.order_id),order_no:r.order_label,style_no:r.style_no});
      if (!r.order_id) importNotes.value.push('第 '+(i+1)+' 行未关联订单'+(r.order_no||r.style_no?'（'+[r.order_no,r.style_no].filter(Boolean).join(' / ')+'）':'')+'，请核对。');
      return newItem({ ...r, order_no: r.order_label });
    });
    form.items=rows.length ? rows : [newItem()];
    if (data.error) ElMessage.warning('附件已保留，请按原件填写');
    else ElMessage.success('识别结果已填入，请核对后保存');
  } catch(e:any) { if (version===importVersion) errToast(e?.response?.data?.msg || '附件上传失败，请重试'); }
  finally { if (version===importVersion) importing.value=false; }
}

async function doCreate() {
  if (importing.value || saving.value || !canEdit.value) return;
  if (importNotes.value.length && !checkedImport.value) {ElMessage.warning('请先核对附件提示的项目');return;}
  if (!form.invoice_no.trim()) { ElMessage.warning('请填写发票号'); return; }
  // 金额 ≤ 0 的行会被下面这句丢掉。全空的行丢掉是对的，但「选了订单/填了款号却没填金额」
  // 是人没填完，静默扔掉等于丢数据——原来只有"一行都不剩"时才提示，部分行被丢时一声不吭
  //（8-26 深度审查：同类问题一周内已在合同/报价/样衣上各踩一次）
  const dropped = droppedMessage('款项明细',
    droppedButFilledRows(form.items as any[], (it: any) => Number(it.amount) > 0, ['order_id', 'style_no']),
    '金额没填或不大于 0');
  if (dropped) { ElMessage.error(dropped); return; }
  const items = form.items.filter((it) => Number(it.amount) > 0);
  if (!items.length) { ElMessage.warning('请至少填写一行款项(金额>0)'); return; }
  saving.value = true;
  try {
    const current = editing.value;
    formError.value = '';
    const { source_url, ...header } = form;
    const dto = { ...header, etd: form.etd || null, items: items.map(({ order_id, style_no, amount }) => ({ order_id, style_no, amount })) };
    if (current) {
      await exportInvoiceApi.update(current.id, { ...dto, edit_version: current.version, ...(source_url !== current.source && { source_url }) });
    } else {
      await exportInvoiceApi.create({ ...dto, source_url });
    }
    if (!mounted) return;
    ElMessage.success(current ? '发票已修改' : '发票已登记');
    createVisible.value = false;
    await refreshAfterChange(current?.id);
  } catch (e: any) {
    formError.value = e?.response?.data?.msg || (editing.value ? '修改失败' : '登记失败');
    errToast(formError.value);
  } finally { saving.value = false; }
}

// 详情/收汇
const detailVisible = ref(false);
const detail = ref<any>(null);
async function viewDetail(id: number) {
  const request = ++recordRequest;
  loadingEditId.value = null;
  try {
    const res = await exportInvoiceApi.get(id);
    if (request !== recordRequest) return;
    detail.value = res?.data ?? res;
    detailVisible.value = true;
  } catch (e: any) {
    if (request === recordRequest) errToast(e?.response?.data?.msg || '发票详情读取失败');
  }
}
async function reloadDetail() {
  const id = detail.value?.id;
  if (!id) return;
  const request = recordRequest;
  const res = await exportInvoiceApi.get(id);
  if (request === recordRequest && detailVisible.value && detail.value?.id === id) detail.value = res?.data ?? res;
}
async function refreshAfterChange(id?: number) {
  try {
    await Promise.all([load(), ...(id && detailVisible.value && Number(detail.value?.id) === id ? [reloadDetail()] : [])]);
  } catch {
    errToast('数据已保存，页面刷新失败，请重新查询。');
  }
}
async function confirmRemove(invoice: any) {
  if (deletingId.value !== null || !canMaintain(invoice) || blockReason(invoice)) return;
  const id = Number(invoice.id);
  deletingId.value = id;
  try {
    try {
      await ElMessageBox.confirm(
        `删除发票 ${invoice.invoice_no} 及其全部款项行？发票总额为 ${invoice.currency || 'USD'} ${amountText(Number(invoice.total_amount))}。`,
        '删除整张出口发票', { type: 'warning', confirmButtonText: '删除整张发票', cancelButtonText: '取消' },
      );
    } catch { return; }
    if (!mounted) return;
    await exportInvoiceApi.remove(id, invoice.edit_version);
    if (!mounted) return;
    ElMessage.success('发票已删除');
    if (Number(detail.value?.id) === id) {
      detailVisible.value = false;
      detail.value = null;
    }
    if (Number(route.params.id) === id) {
      await router.replace({ name: 'ExportInvoices' });
      return;
    }
    if (page.value > 1 && list.value.length === 1 && Number(list.value[0].id) === id) page.value--;
    await refreshAfterChange();
  } catch (e: any) {
    errToast(e?.response?.data?.msg || '删除失败');
    try { await load(); } catch { /* 已显示删除失败原因，保留原列表供用户核对。 */ }
  } finally { deletingId.value = null; }
}

const receiptVisible = ref(false);
const receiptForm = reactive({
  amount: undefined as number | undefined, exchange_rate: undefined as number | undefined,
  receipt_date: '', slip_url: '', remark: '',
});
async function doAddReceipt() {
  if (!(Number(receiptForm.amount) > 0) || !receiptForm.receipt_date) { ElMessage.warning('请填写金额与日期'); return; }
  saving.value = true;
  try {
    const dto: any = { ...receiptForm };
    if (!dto.exchange_rate) delete dto.exchange_rate;
    if (!dto.slip_url) delete dto.slip_url;
    await exportInvoiceApi.addReceipt(detail.value.id, dto);
    ElMessage.success('收汇已登记');
    receiptVisible.value = false;
    Object.assign(receiptForm, { amount: undefined, exchange_rate: undefined, receipt_date: '', slip_url: '', remark: '' });
    await reloadDetail();
    load();
  } finally { saving.value = false; }
}
async function doRemoveReceipt(rid: number) {
  await exportInvoiceApi.removeReceipt(detail.value.id, rid);
  await reloadDetail();
  load();
}
</script>

<style scoped>
.page-container { padding: 16px; display: flex; flex-direction: column; gap: 12px; }
.search-card :deep(.el-card__body) { padding: 16px 16px 0; }
.card-header { display: flex; justify-content: space-between; align-items: center; }
/* #76 E 按客户应收 */
.rec-open { color: var(--el-color-danger); font-weight: 600; }
.rec-sub { color: var(--el-text-color-secondary); font-size: 12px; }
.rec-total { margin-top: 8px; font-size: 13px; }
.rec-total-item { margin-right: 16px; font-weight: 600; font-variant-numeric: tabular-nums; }
.pagination { margin-top: 16px; display: flex; justify-content: flex-end; }
.invoice-import{display:grid;gap:8px;background:#f2f5f6;border:1px solid #dce4e7;padding:14px;margin-bottom:16px;border-radius:6px}.invoice-import small{display:block;color:#546775;margin-top:5px}.import-notes{color:#885321;max-height:150px;overflow:auto;font-size:13px}
.etd-field :deep(.el-form-item__label) { white-space: nowrap; }
.form-error { margin-bottom: 12px; }
.invoice-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
.locked-label { margin-left: 8px; color: var(--el-text-color-secondary); font-size: 12px; }
.item-row { margin-bottom: 8px; }
.detail-toolbar { margin-bottom: 8px; }
.text-danger { color: #f56c6c; }
.hint { font-size: 13px; color: var(--el-text-color-secondary); }
</style>
