<template>
  <div class="list-page">
    <!-- 工具栏 -->
    <div class="toolbar-card">
      <div class="toolbar">
        <div class="tools-left">
          <el-button v-if="canEdit" type="primary" :icon="Plus" @click="goCreate">新建</el-button>
          <el-button v-if="canImport" type="warning" plain :icon="Upload" @click="showImport = true">导入工厂资料</el-button>
          <el-button plain :icon="Download" :loading="exporting" @click="exportAllRows">导出</el-button>
          <el-dropdown trigger="click" @command="onMore">
            <el-button plain>···</el-button>
            <template #dropdown><el-dropdown-menu>
              <el-dropdown-item command="print">🖨 打印当前列表</el-dropdown-item>
              <el-dropdown-item command="copy">📋 复制到剪贴板</el-dropdown-item>
              <el-dropdown-item command="cols">👁 自定义显示列</el-dropdown-item>
              <el-dropdown-item command="reset">↺ 重置筛选</el-dropdown-item>
            </el-dropdown-menu></template>
          </el-dropdown>
          <el-button v-if="isAdmin" type="danger" plain :icon="Delete" :disabled="!selected.length" @click="batchRemove">
            删除{{ selected.length ? `(${selected.length})` : '' }}
          </el-button>
        </div>
        <div class="tools-right">
          <el-input v-model="query.keyword" placeholder="编号/名称/省市/地址/业务范围/法人" clearable style="width:280px"
            @keyup.enter="search" @clear="search">
            <template #prefix><el-icon><Search /></el-icon></template>
          </el-input>
          <el-button type="primary" @click="search">搜索</el-button>
          <el-button @click="reset">清空</el-button>
          <ListFilterToggle v-model="showAdvanced" controls="factory-advanced-filters"
            :values="[query.status, query.factory_no, query.name, query.bank_name, query.contact, query.develop_start || query.develop_end, query.type]" />
        </div>
      </div>
      <!-- 高级筛选 -->
      <el-collapse-transition>
        <div id="factory-advanced-filters" v-show="showAdvanced" class="advanced">
          <el-form inline>
            <el-form-item label="状态">
              <el-select v-model="query.status" clearable placeholder="全部" style="width:110px" @change="search">
                <el-option label="启用" :value="1" /><el-option label="停用" :value="0" />
              </el-select>
            </el-form-item>
            <el-form-item label="编号"><el-input v-model="query.factory_no" clearable style="width:120px" @keyup.enter="search" @clear="search" /></el-form-item>
            <el-form-item label="名称"><el-input v-model="query.name" clearable style="width:150px" @keyup.enter="search" @clear="search" /></el-form-item>
            <el-form-item label="开户银行"><el-input v-model="query.bank_name" clearable style="width:140px" @keyup.enter="search" @clear="search" /></el-form-item>
            <el-form-item label="联系人/手机"><el-input v-model="query.contact" clearable style="width:140px" @keyup.enter="search" @clear="search" /></el-form-item>
            <el-form-item label="开发日期">
              <el-date-picker v-model="query.develop_start" type="date" value-format="YYYY-MM-DD" placeholder="起" style="width:130px" @change="search" />
              <span style="margin:0 4px">—</span>
              <el-date-picker v-model="query.develop_end" type="date" value-format="YYYY-MM-DD" placeholder="止" style="width:130px" @change="search" />
            </el-form-item>
            <el-form-item label="工厂类型">
              <el-select v-model="query.type" clearable placeholder="全部" style="width:150px" @change="search">
                <el-option v-for="t in factoryTypes" :key="t.value" :label="t.label" :value="t.value" />
              </el-select>
            </el-form-item>
          </el-form>
        </div>
      </el-collapse-transition>
    </div>

    <!-- 列表 -->
    <div class="table-card">
      <BusinessListNotice v-if="notice" :state="notice" :loading="loading" noun="工厂"
        @retry="retry" @reset="reset" @first="search" />
      <div v-if="!notice" class="table-bar">
        <TableColumnScroll :table="tableRef" />
        <TableColumnConfig :state="listCols" />
      </div>
      <el-table v-show="!notice" class="business-list-table" :data="list" v-loading="loading" border stripe @header-dragend="onHeaderDragend" :row-class-name="rowClass"
        @selection-change="(v: any[]) => selected = v" @row-dblclick="goEdit" @row-click="onRowClick" ref="tableRef">
        <el-table-column type="selection" width="42" />
        <el-table-column v-if="listCols.isVisible('display_no')" prop="display_no" label="业务编号" width="88"><template #default="{ row }"><span class="num-nowrap">{{ row.display_no || row.factory_no }}</span></template></el-table-column>
        <el-table-column v-if="listCols.isVisible('factory_no')" prop="factory_no" label="系统编号" width="106" sortable />
        <el-table-column prop="name" label="厂商名称" min-width="140" show-overflow-tooltip />
        <el-table-column v-if="listCols.isVisible('type')" label="工厂类型" width="110">
          <template #default="{ row }">
            <el-tag size="small" effect="light" :type="typeTag(row.type)">{{ typeLabel(row.type) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('grade')" label="信用" width="64" align="center"><template #default="{ row }">{{ row.grade ? row.grade + '级' : '—' }}</template></el-table-column>
        <el-table-column v-if="listCols.isVisible('region')" label="省/市" width="92" show-overflow-tooltip>
          <template #default="{ row }">{{ [row.province, row.city].filter(Boolean).join(' ') || '-' }}</template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('last_trade_date')" label="最后交易日期" width="114">
          <template #default="{ row }">
            <span class="num-nowrap" :class="{ overdue: isOverdue(row.last_trade_date) }"><template v-if="isOverdue(row.last_trade_date)">⚠ </template>{{ row.last_trade_date || '-' }}</span>
          </template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('can_invoice')" label="开票" width="62" align="center">
          <template #default="{ row }">
            <span :style="{ color: row.can_invoice ? '#3E8E7E' : '#C04042' }">{{ row.can_invoice ? '✓' : '✗' }}</span>
          </template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('status')" label="状态" width="74">
          <template #default="{ row }">
            <el-tag :type="row.status === 1 ? 'success' : 'info'" size="small"
              :style="{ cursor: isAdmin ? 'pointer' : 'default' }" @click="isAdmin && toggleStatus(row)">
              {{ row.status === 1 ? '启用' : '停用' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" fixed="right" class-name="doc-action-cell" width="136">
          <template #default="{ row }">
            <RowActions :items="factoryActions(row)" :context="row.name" :record-id="row.id" />
          </template>
        </el-table-column>
      </el-table>

      <div v-if="notice !== 'failed' && (!loading || total > 0)" class="footer">
        <span class="sel-info">已选 {{ selected.length }} 条 · 共 {{ total }} 条</span>
        <el-pagination v-model:current-page="query.page" v-model:page-size="query.size" :total="total"
          :page-sizes="[10, 20, 50, 100]" layout="sizes, prev, pager, next" @change="load" />
      </div>
      <div class="tip">💡「最后交易日期」超过 90 天未更新的记录以红色标记，提示关注长期无往来厂商。</div>
    </div>

    <csv-import-dialog v-model="showImport" title="工厂资料"
      :template-headers="importHeaders" :parse-row="parseFactoryRow" :submit="submitImport" @done="load" />

    <el-dialog v-model="colsVisible" title="自定义显示列" width="420px">
      <div class="col-dialog-grid">
        <el-checkbox v-for="c in listCols.options.value" :key="c.key" :model-value="listCols.isVisible(c.key)" @change="listCols.toggle(c.key)">{{ c.label }}</el-checkbox>
      </div>
      <template #footer>
        <el-button @click="listCols.showAll()">全部显示</el-button>
        <el-button type="primary" @click="colsVisible = false">完成</el-button>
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
import { copyText } from '@/utils/clipboard';
import { Search, Plus, Upload, Download, Delete } from '@element-plus/icons-vue';
import { factoryApi } from '@/api/factory';
import { useAuthStore } from '@/stores/auth';
import { UserRole, FACTORY_TYPE_LABEL } from '@i9/types';
import type { Factory } from '@i9/types';
import CsvImportDialog from '@/components/CsvImportDialog.vue';
import { PROVINCE_CITIES } from '@/constants/regions';

const router = useRouter();
const authStore = useAuthStore();
const isAdmin = computed(() => authStore.hasRole(UserRole.ADMIN));
const canEdit = computed(() => authStore.hasRole(UserRole.ADMIN) || authStore.hasRole(UserRole.BUSINESS));
const factoryTypes = Object.entries(FACTORY_TYPE_LABEL).map(([value, label]) => ({ value, label }));

const typeLabel = (t: string) => (FACTORY_TYPE_LABEL as any)[t] ?? t;
const typeTag = (t: string) => ({ FABRIC: 'primary', ACCESSORY: 'success', OUTSOURCE: 'warning', FORWARDER: 'info', TESTING: 'info', EXPORT: 'danger', OTHER: 'info' } as any)[t] ?? 'info';

const selected = ref<any[]>([]);
const showAdvanced = ref(false);
const query = reactive({ page: 1, size: 20, keyword: '', type: undefined as string | undefined, status: undefined as number | undefined, factory_no: '', name: '', bank_name: '', contact: '', develop_start: '', develop_end: '' });

function isOverdue(d?: string) {
  if (!d) return false;
  return (Date.now() - new Date(d).getTime()) / 86400000 > 90;
}
const rowClass = ({ row }: { row: any }) => (isOverdue(row.last_trade_date) ? 'overdue-row' : '');

const { list, total, loading, notice, load, retry } = useBusinessList(
  () => query,
  (params) => factoryApi.list(params),
  () => { selected.value = []; lastClickIndex = -1; },
);
// 改了搜索条件要回第 1 页（B107）：翻到第 3 页再搜，结果不足 3 页就是一张空表；翻页本身仍走 load
function search() { query.page = 1; load(); }
function reset() {
  query.keyword = ''; query.type = undefined; query.status = undefined; query.page = 1; Object.assign(query, { factory_no: '', name: '', bank_name: '', contact: '', develop_start: '', develop_end: '' }); load();
}
function goCreate() { router.push({ name: 'FactoryCreate' }); }
function goEdit(row: Factory) { router.push({ name: 'FactoryEdit', params: { id: row.id } }); }
function goView(row: Factory) { router.push({ name: 'FactoryView', params: { id: row.id } }); }

async function toggleStatus(row: any) {
  try {
    await factoryApi.toggleStatus(row.id);
    ElMessage.success(row.status === 1 ? '已停用' : '已启用');
    load();
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '操作失败');
  }
}
async function remove(id: number) {
  try {
    await factoryApi.remove(id);
    ElMessage.success('删除成功');
    load();
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '删除失败');
  }
}
async function batchRemove() {
  try { await ElMessageBox.confirm(`确认删除选中的 ${selected.value.length} 条记录?此操作不可恢复。`, "批量删除", { type: "warning" }); } catch { return; }
  let ok = 0, fail = 0;
  for (const row of selected.value) {
    try { await factoryApi.remove(row.id); ok++; } catch { fail++; }
  }
  ElMessage[fail ? 'warning' : 'success'](`删除完成：成功 ${ok} 条${fail ? `，被引用拦截 ${fail} 条` : ''}`);
  load();
}
// ── Excel/CSV 批量导入 ──
const showImport = ref(false);
const importHeaders = ['厂商名称', '工厂类型', '联系人姓名', '联系人手机', '所在省份', '所在城市', '详细地址', '业务范围'];
const TYPE_BY_LABEL: Record<string, string> = Object.fromEntries(
  Object.entries(FACTORY_TYPE_LABEL).map(([code, label]) => [label, code]),
);
function parseFactoryRow(c: Record<string, string>) {
  const name = c['厂商名称'];
  const type = TYPE_BY_LABEL[c['工厂类型']];
  const contactName = c['联系人姓名'];
  if (!name) return { row: null, error: '厂商名称必填' };
  if (!type) return { row: null, error: `工厂类型无效(${c['工厂类型'] || '空'})` };
  if (!contactName) return { row: null, error: '联系人姓名必填' };
  return {
    row: {
      name, type, province: normProvince(c['所在省份']) || undefined, city: normCity(c['所在城市']) || undefined,
      address: c['详细地址'] || undefined, businessScope: c['业务范围'] || undefined,
      contacts: [{ name: contactName, mobile: c['联系人手机'] || undefined }],
    },
  };
}

// 省市后缀归一（举一反三·用户反馈数据是「广东省/东莞市」全称）：列表驱动匹配，不写死后缀规则
// （吉林市/吉林省并存，盲删后缀会错杀——先精确匹配，再试去「省/市/壮族自治区/回族自治区/维吾尔自治区/自治区」）
const REGION_SUFFIX = /(省|市|壮族自治区|回族自治区|维吾尔自治区|自治区)$/;
function normProvince(v: string): string {
  const s = (v ?? '').trim();
  if (!s) return '';
  if (PROVINCE_CITIES[s]) return s;
  const stripped = s.replace(REGION_SUFFIX, '');
  if (PROVINCE_CITIES[stripped]) return stripped;
  return s; // 匹配不上保留原值（编辑页省份下拉 allow-create 可挂）
}
function normCity(v: string): string {
  const s = (v ?? '').trim();
  if (!s) return '';
  const all = Object.values(PROVINCE_CITIES).flat();
  if (all.includes(s)) return s;
  const stripped = s.replace(/市$/, '');
  if (all.includes(stripped)) return stripped;
  return s;
}
const submitImport = (rows: any[]) => factoryApi.importBatch(rows);
function exportCsv() {
  const cols = ['factory_no', 'name', 'type', 'province', 'city', 'status'];
  const head = ['编号', '厂商名称', '类型', '省份', '城市', '状态'];
  // 转义同 utils/exportAll：内嵌双引号翻倍，防破列
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = list.value.map((r) => cols.map((c) => esc(r[c])).join(','));
  const csv = '﻿' + [head.join(','), ...rows].join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  const a = document.createElement('a'); a.href = url; a.download = '工厂资料.csv'; a.click();
  URL.revokeObjectURL(url);
}
onMounted(load);

// ===== 列表增强(基础资料稿 §列表页) =====
import { exportAll } from '@/utils/exportAll';
const canImport = computed(() => authStore.hasRole(UserRole.ADMIN) || authStore.hasRole(UserRole.BUSINESS));
const exporting = ref(false);
const tableRef = ref();
// 返回列表时筛选条件、页码、调过的列宽保持原样（#139/#140，见 utils/listState.ts）
useListState('factories', { query, showAdvanced });
const { onHeaderDragend } = useColumnWidths('factories', tableRef);
const ALL_COLS = [
  { key: 'factory_no', title: '编号' }, { key: 'name', title: '名称' }, { key: 'type', title: '类型' },
  { key: 'contact_name', title: '联系人' }, { key: 'contact_phone', title: '电话' },
  { key: 'province', title: '省份' }, { key: 'city', title: '城市' }, { key: 'address', title: '地址' },
  { key: 'bank_name', title: '开户银行' }, { key: 'bank_account', title: '银行账号' }, { key: 'tax_no', title: '税号' },
  { key: 'develop_date', title: '开发时间' }, { key: 'last_trade_date', title: '最后交易日期' },
  { key: 'grade', title: '信用' }, { key: 'status', title: '状态' },
];
const colsVisible = ref(false);
const listCols = useTableColumns(
  'factories.list',
  [
    { key: 'display_no', label: '业务编号' },
    { key: 'factory_no', label: '系统编号' },
    { key: 'type', label: '工厂类型' },
    { key: 'grade', label: '信用' },
    { key: 'region', label: '省/市' },
    { key: 'last_trade_date', label: '最后交易日期' },
    { key: 'can_invoice', label: '开票' },
    { key: 'status', label: '状态' },
  ],
  () => authStore.userId,
  () => { void nextTick(() => tableRef.value?.doLayout?.()); },
);
// 单击行=切换选中;按住 Shift=连选(设计稿 §行交互)
let lastClickIndex = -1;
function onRowClick(row: any, _col: any, event: MouseEvent) {
  const idx = list.value.indexOf(row);
  const table = tableRef.value;
  if (!table) return;
  if (event.shiftKey && lastClickIndex >= 0) {
    const [a, b] = [Math.min(lastClickIndex, idx), Math.max(lastClickIndex, idx)];
    for (let i = a; i <= b; i++) table.toggleRowSelection(list.value[i], true);
  } else {
    table.toggleRowSelection(row);
  }
  lastClickIndex = idx;
}
async function exportAllRows() {
  exporting.value = true;
  try {
    const n = await exportAll((p, sz) => factoryApi.list({ ...query, page: p, size: sz }) as any, ALL_COLS, '工厂资料');
    ElMessage.success(`已导出全部 ${n} 条(全列)`);
  } catch (e: any) { ElMessage.error(e?.message ?? '导出失败'); }
  finally { exporting.value = false; }
}
function onMore(cmd: string) {
  if (cmd === 'print') window.print();
  else if (cmd === 'copy') {
    const tsv = [ALL_COLS.map((c) => c.title).join('\t'),
      ...list.value.map((r: any) => ALL_COLS.map((c) => r[c.key] ?? '').join('\t'))].join('\n');
    // 不能直接用 navigator.clipboard：HTTP 下它是 undefined，会当场抛异常且连提示都没有
    copyText(tsv).then((ok) => (ok
      ? ElMessage.success('已复制当前页到剪贴板(可直接粘进 Excel)')
      : ElMessage.error('复制失败，请手动框选表格复制')));
  }
  else if (cmd === 'cols') colsVisible.value = true;
  else if (cmd === 'reset') reset();
}

function factoryActions(row: any): RowAction[] {
  return [
    { label: '编辑', run: () => goEdit(row) },
    { label: '查看', run: () => goView(row) },
    { label: '删除', danger: true, hidden: !isAdmin.value, confirm: '确认删除？被引用将被拦截', run: () => remove(row.id) },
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
.overdue { color: #C04042; font-weight: 600; }
:deep(.overdue-row) { background: #FDF0EF !important; }
</style>
