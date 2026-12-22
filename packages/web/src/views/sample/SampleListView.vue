<template>
  <div class="list-page">
    <RuleHint>标为「历史共享」的样衣由两家公司共同使用，修改后双方可见。新建、导入或复制的样衣归当前主体。废弃的样衣保留在列表中，下游保留快照。管理员可删除待派单且未被报价引用的样衣。「生成采购」为当前材料行生成打样对账单。填写材料寄出单号后，系统自动推送给版师。</RuleHint>
    <div class="toolbar-card">
      <div class="toolbar">
        <div class="tools-left">
          <el-button v-if="canEdit" type="primary" :icon="Plus" @click="goCreate">新建</el-button>
          <el-button v-if="canEdit && authStore.canMenu('quotes')" plain @click="showQuoteImport = true">从报价导入</el-button>
          <el-button v-if="canEdit" plain :icon="Upload" @click="showImport = true">导入文件</el-button>
          <el-button plain :icon="Download" :loading="exporting" @click="exportCsv">导出</el-button>
          <el-button v-if="canEdit" plain :icon="CopyDocument" :loading="copying" :disabled="copying || selected.length !== 1" @click="copyOne">复制</el-button>
          <el-button v-if="isAdmin" type="danger" plain :icon="Delete" :disabled="!selected.length" @click="batchRemove">
            删除{{ selected.length ? `(${selected.length})` : '' }}
          </el-button>
        </div>
        <div class="tools-right">
          <el-input v-model="query.keyword" placeholder="样衣编号/款号/中间商/买家/制版师/制单人" clearable style="width:300px"
            @keyup.enter="search" @clear="search">
            <template #prefix><el-icon><Search /></el-icon></template>
          </el-input>
          <el-button type="primary" @click="search">搜索</el-button>
          <el-button @click="reset">清空</el-button>
          <ListFilterToggle v-model="showAdvanced" controls="sample-advanced-filters"
            :values="[query.status, query.style_no, query.middleman_name, query.categories, query.patternmaker_name, query.maker, makeRange, shipRange]" />
        </div>
      </div>
      <el-collapse-transition>
        <div id="sample-advanced-filters" v-show="showAdvanced" class="advanced">
          <el-form inline>
            <el-form-item label="状态">
              <el-select v-model="query.status" clearable placeholder="全部" style="width:130px" @change="search">
                <el-option v-for="s in statuses" :key="s.value" :label="s.label" :value="s.value" />
              </el-select>
            </el-form-item>
            <el-form-item label="客户款号">
              <el-input v-model="query.style_no" clearable style="width:140px" @keyup.enter="search" @clear="search" />
            </el-form-item>
            <el-form-item label="中间商">
              <el-input v-model="query.middleman_name" clearable style="width:140px" @keyup.enter="search" @clear="search" />
            </el-form-item>
            <el-form-item label="类别">
              <el-select v-model="query.categories" clearable placeholder="全部" style="width:120px" @change="search">
                <el-option v-for="c in sampleCategories" :key="c" :label="c" :value="c" />
              </el-select>
            </el-form-item>
            <el-form-item label="制版师">
              <el-input v-model="query.patternmaker_name" clearable style="width:120px" @keyup.enter="search" @clear="search" />
            </el-form-item>
            <el-form-item label="制单人">
              <el-input v-model="query.maker" clearable style="width:120px" @keyup.enter="search" @clear="search" />
            </el-form-item>
            <el-form-item label="制单日期">
              <el-date-picker v-model="makeRange" type="daterange" value-format="YYYY-MM-DD"
                range-separator="~" start-placeholder="起" end-placeholder="止" style="width:240px" @change="search" />
            </el-form-item>
            <el-form-item label="寄出日期">
              <el-date-picker v-model="shipRange" type="daterange" value-format="YYYY-MM-DD"
                range-separator="~" start-placeholder="起" end-placeholder="止" style="width:240px" @change="search" />
            </el-form-item>
            <el-form-item>
              <el-button type="primary" @click="search">筛选</el-button>
            </el-form-item>
          </el-form>
        </div>
      </el-collapse-transition>
    </div>

    <div class="table-card">
      <!-- 双击进编辑要先看权限（B026）：版师/打样/船务双击行进了编辑表单，填完点保存被后端 403，工作白做。
           列头排序只在「本页即全部」时开放（B160）：后端按 id 倒序分页且不收排序参数，跨页本地排序是错的 -->
      <BusinessListNotice v-if="notice" :state="notice" :loading="loading" noun="样衣"
        @retry="retry" @reset="reset" @first="search" />
      <div v-if="!notice" class="table-bar">
        <TableColumnScroll :table="colTableRef" />
        <TableColumnConfig :state="listCols" />
      </div>
      <el-table v-show="!notice" class="business-list-table" ref="colTableRef" :data="list" v-loading="loading" border stripe @header-dragend="onHeaderDragend" @selection-change="(v: any[]) => selected = v" @row-dblclick="onRowDblclick">
        <el-table-column type="selection" width="42" />
        <el-table-column prop="sample_no" label="样衣编号" width="154" :sortable="sortableLocal">
          <template #default="{ row }">
            <div class="num-nowrap">{{ row.sample_no }}</div>
            <el-tag v-if="row.company_id === null" size="small" type="info" effect="plain">历史共享</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="style_no" label="客户款号" min-width="150" show-overflow-tooltip :sortable="sortableLocal" />
        <el-table-column v-if="listCols.isVisible('categories')" prop="categories" label="样衣类别" width="120" show-overflow-tooltip :sortable="sortableLocal">
          <template #default="{ row }">{{ (row.categories || '').split(',').filter(Boolean).join('·') || '-' }}</template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('middleman_name')" prop="middleman_name" label="中间商" min-width="140" show-overflow-tooltip :sortable="sortableLocal">
          <template #default="{ row }">{{ row.middleman_name || '-' }}</template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('patternmaker_name')" prop="patternmaker_name" label="制版师" width="100" show-overflow-tooltip :sortable="sortableLocal">
          <template #default="{ row }">{{ row.patternmaker_name || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('maker')" prop="maker" label="制单人" width="100" show-overflow-tooltip :sortable="sortableLocal">
          <template #default="{ row }">{{ row.maker || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('make_date')" prop="make_date" label="制单日期" width="114" :sortable="sortableLocal"><template #default="{ row }"><span class="num-nowrap">{{ row.make_date || '-' }}</span></template></el-table-column>
        <el-table-column v-if="listCols.isVisible('ship_sample_date')" prop="ship_sample_date" label="寄出日期" width="114" :sortable="sortableLocal"><template #default="{ row }"><span class="num-nowrap">{{ row.ship_sample_date || '—' }}</span></template></el-table-column>
        <el-table-column v-if="listCols.isVisible('return_date')" prop="return_date" label="寄回日期" width="114" :sortable="sortableLocal"><template #default="{ row }"><span class="num-nowrap">{{ row.return_date || '—' }}</span></template></el-table-column>
        <el-table-column v-if="listCols.isVisible('status')" prop="status" label="状态" width="100" :sortable="sortableLocal" fixed="right">
          <template #default="{ row }">
            <span v-if="row.status === 'ORDERED'" class="ordered">{{ statusLabel(row.status) }}</span>
            <el-tag v-else :type="statusTag(row.status)" size="small">{{ statusLabel(row.status) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" fixed="right" class-name="doc-action-cell" width="142">
          <template #default="{ row }">
            <RowActions :items="sampleActions(row)" :context="row.style_no" transfer-kind="sample_garment" :source="row" @transferred="load" />
          </template>
        </el-table-column>
      </el-table>

      <div v-if="notice !== 'failed' && (!loading || total > 0)" class="footer">
        <span class="sel-info">已选 {{ selected.length }} 条 · 共 {{ total }} 条</span>
        <el-pagination v-model:current-page="query.page" v-model:page-size="query.size" :total="total"
          :page-sizes="[10, 20, 50, 100]" layout="sizes, prev, pager, next" @change="load" />
      </div>
      <div class="tip">🟢「已成单」= 被客户报价转销售合同后自动置，绿色加粗显示（B1）。</div>
    </div>

    <QuoteSampleImportDialog v-if="showQuoteImport" @close="showQuoteImport = false" @done="search" />
    <csv-import-dialog v-model="showImport" title="历史样衣"
      :template-headers="importHeaders" :parse-row="parseSampleRow" :submit="submitImport" @done="load" />
  </div>

    <PrintDesigner ref="designer" doc-key="sample" @print="(l: any) => doPrint(l)" />
</template>

<script setup lang="ts">
import RowActions, { type RowAction } from '@/components/RowActions.vue';
import QuoteSampleImportDialog from './QuoteSampleImportDialog.vue';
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
import { Search, Plus, Upload, Download, Delete, CopyDocument } from '@element-plus/icons-vue';
import { sampleApi } from '@/api/sample';
import { useAuthStore } from '@/stores/auth';
import { printSample } from '@/utils/samplePrint';
import PrintDesigner from '@/components/PrintDesigner.vue';
import { exportSampleExcel } from '@/utils/sampleExcel';
import { exportAll } from '@/utils/exportAll';
import CsvImportDialog from '@/components/CsvImportDialog.vue';
import { UserRole, SAMPLE_STATUS_LABEL, SAMPLE_CATEGORIES } from '@i9/types';

const router = useRouter();
const authStore = useAuthStore();
const listCols = useTableColumns(
  'samples.list',
  [
    { key: 'categories', label: '样衣类别' },
    { key: 'middleman_name', label: '中间商' },
    { key: 'patternmaker_name', label: '制版师' },
    { key: 'maker', label: '制单人' },
    { key: 'make_date', label: '制单日期' },
    { key: 'ship_sample_date', label: '寄出日期' },
    { key: 'return_date', label: '寄回日期' },
    { key: 'status', label: '状态' },
  ],
  () => authStore.userId,
  () => { void nextTick(() => colTableRef.value?.doLayout?.()); },
);
const isAdmin = computed(() => authStore.hasRole(UserRole.ADMIN));
const canEdit = computed(() => authStore.hasRole(UserRole.ADMIN) || authStore.hasRole(UserRole.BUSINESS));
const isPatternmaker = computed(() => authStore.hasRole(UserRole.ADMIN) || authStore.hasRole(UserRole.PATTERNMAKER));
const statuses = Object.entries(SAMPLE_STATUS_LABEL).map(([value, label]) => ({ value, label }));
const sampleCategories = SAMPLE_CATEGORIES;
const statusLabel = (s: string) => (SAMPLE_STATUS_LABEL as any)[s] ?? s;
const statusTag = (s: string) => ({ PENDING: 'info', SAMPLING: 'warning', SHIPPED: 'primary', RETURNED: 'primary', RECONCILED: 'success', DONE: 'success', ABANDONED: 'danger' } as any)[s] ?? 'info';

async function doAbandon(row: any) {
  try {
    await sampleApi.abandon(row.id);
    ElMessage.success('已废弃（下游引用保留快照）');
    load();
  } catch (e: any) { errToast(e?.response?.data?.msg ?? e?.response?.data?.msg ?? '废弃失败'); }
}

const selected = ref<any[]>([]);
const showAdvanced = ref(false);
const query = reactive({
  page: 1, size: 20, keyword: '', status: undefined as string | undefined,
  style_no: '', middleman_name: '', categories: undefined as string | undefined,
  patternmaker_name: '', maker: '',
});
const makeRange = ref<[string, string] | null>(null); // 制单日期范围
const shipRange = ref<[string, string] | null>(null); // 寄出日期范围
// 返回列表时筛选条件、页码、调过的列宽保持原样（#139/#140，见 utils/listState.ts）
useListState('samples', { query, makeRange, shipRange, showAdvanced });
const { tableRef: colTableRef, onHeaderDragend } = useColumnWidths('samples');

function buildParams() {
  const params: Record<string, unknown> = { page: query.page, size: query.size };
  (['keyword', 'status', 'style_no', 'middleman_name', 'categories', 'patternmaker_name', 'maker'] as const)
    .forEach((k) => { if (query[k]) params[k] = query[k]; });
  if (makeRange.value?.[0]) { params.make_start = makeRange.value[0]; params.make_end = makeRange.value[1]; }
  if (shipRange.value?.[0]) { params.ship_start = shipRange.value[0]; params.ship_end = shipRange.value[1]; }
  return params;
}

const { list, total, loading, notice, load, retry } = useBusinessList(
  buildParams,
  (params) => sampleApi.list(params),
  () => { selected.value = []; },
);
function reset() {
  query.keyword = ''; query.status = undefined; query.page = 1;
  query.style_no = ''; query.middleman_name = ''; query.categories = undefined;
  query.patternmaker_name = ''; query.maker = '';
  makeRange.value = null; shipRange.value = null;
  load();
}
// 改了搜索条件要回第 1 页（B107 同类）：翻到第 3 页再搜，结果不足 3 页就是一张空表
function search() { query.page = 1; load(); }
// 列头排序只在「本页即全部」时开放（B160，理由见模板注释）
const sortableLocal = computed(() => total.value <= list.value.length);
function goCreate() { router.push({ name: 'SampleCreate' }); }
function goEdit(row: any) { router.push({ name: 'SampleEdit', params: { id: row.id } }); }
function goView(row: any) { router.push({ name: 'SampleView', params: { id: row.id } }); }
// 双击行：有权限才进编辑，否则进查看（B026）
function onRowDblclick(row: any) {
  if (canEdit.value) goEdit(row);
  else goView(row);
}
function goPatternmaker(row: any) { router.push({ name: 'SamplePatternmaker', params: { id: row.id } }); }

// 防连点：复制没有任何幂等保护，点 N 次就真建 N 条。8-04 反馈截图里
// S-20260804-028~034 连续 8 条同款号同状态的样衣，就是这么来的。
const copying = ref(false);
async function copyOne() {
  if (copying.value) return;
  copying.value = true;
  try { await sampleApi.copy(selected.value[0].id); ElMessage.success('已复制为新样衣（待派单）'); load(); }
  catch (e: any) { errToast(e?.response?.data?.msg ?? '复制失败'); }
  finally { copying.value = false; }
}
async function batchRemove() {
  try { await ElMessageBox.confirm(`确认删除选中的 ${selected.value.length} 条记录?此操作不可恢复。`, "批量删除", { type: "warning" }); } catch { return; }
  let ok = 0;
  const reasons: string[] = [];   // 别把后端 msg 吞掉：用户只看到「拦截 N 条」不知道为什么删不掉
  for (const row of selected.value) {
    try { await sampleApi.remove(row.id); ok++; }
    catch (e: any) {
      const msg = e?.response?.data?.msg ?? '未知原因';
      reasons.push(`${row.sample_no ?? row.id}：${msg}`);
    }
  }
  if (!reasons.length) ElMessage.success(`删除完成：成功 ${ok} 条`);
  else {
    ElMessageBox.alert(reasons.join('<br>'), `删除完成：成功 ${ok} 条，拦截 ${reasons.length} 条`,
      { dangerouslyUseHTMLString: true, confirmButtonText: '知道了' });
  }
  load();
}
// 打印/PDF(取详情含材料明细;对外脱敏,不含参考价格)
// 点「打印」先开排版操作台（左边摆元素、右边实时预览），满意了再打
const designer = ref<any>(null);
const printDetail = ref<any>(null);
async function printRow(row: any) {
  try {
    const res: any = await sampleApi.get(row.id);
    printDetail.value = res.data ?? res;
    designer.value?.open(printDetail.value);
  } catch (e: any) { errToast(e?.response?.data?.msg ?? e?.message ?? '打开失败'); }
}
function doPrint(l: any) {
  try { printSample(printDetail.value, l); }
  catch (e: any) { errToast(e?.message ?? '打印失败'); }
}
// 导出 Excel(取详情含材料明细;.xls)
async function exportRow(row: any) {
  try { const res: any = await sampleApi.get(row.id); await exportSampleExcel(res.data ?? res); }
  catch (e: any) { errToast(e?.response?.data?.msg ?? e?.message ?? '导出失败'); }
}

// ── 历史样衣 CSV 批量导入 ──
const showQuoteImport = ref(false);
const showImport = ref(false);
const importHeaders = ['客户款号', '样衣类别', '中间商名称', '制版师', '制单人', '材料品名(分号分隔)'];
function parseSampleRow(c: Record<string, string>) {
  if (!c['客户款号']) return { row: null, error: '客户款号必填' };
  if (!c['样衣类别']) return { row: null, error: '样衣类别必填' };
  if (!c['中间商名称']) return { row: null, error: '中间商名称必填' };
  if (!c['材料品名(分号分隔)']) return { row: null, error: '材料品名必填' };
  return {
    row: {
      styleNo: c['客户款号'], categories: c['样衣类别'], middlemanName: c['中间商名称'],
      patternmakerName: c['制版师'] || undefined, maker: c['制单人'] || undefined,
      materials: c['材料品名(分号分隔)'],
    },
  };
}
async function submitImport(rows: any[]) {
  const res: any = await sampleApi.importBatch(rows);
  const d = res.data ?? res;
  // 适配 CsvImportDialog 结果面板 {created, failedCount, failed:[{index,name,error}]}
  return {
    created: d.ok ?? 0,
    failedCount: d.fail ?? 0,
    failed: (d.failures ?? []).map((f: any) => ({ index: f.row, name: rows[f.row - 1]?.styleNo ?? '', error: f.reason })),
  };
}

// 导出：当前筛选下全量、逐页拉取（B152）。原来只导当前一页 20 行，文件却叫「样衣管理.csv」
const exporting = ref(false);
const EXPORT_COLS = [
  { key: 'sample_no', title: '样衣编号' }, { key: 'style_no', title: '客户款号' }, { key: 'categories', title: '样衣类别' },
  { key: 'middleman_name', title: '中间商' }, { key: 'patternmaker_name', title: '制版师' }, { key: 'maker', title: '制单人' },
  { key: 'status', title: '状态', format: (r: any) => statusLabel(r.status) }, { key: 'make_date', title: '制单日期' },
];
async function exportCsv() {
  if (exporting.value) return;
  exporting.value = true;
  try {
    const n = await exportAll((p, sz) => sampleApi.list({ ...buildParams(), page: p, size: sz }) as any, EXPORT_COLS, '样衣管理');
    ElMessage.success(`已导出全部 ${n} 条`);
  } catch (e: any) { errToast(e?.response?.data?.msg ?? e?.message ?? '导出失败'); }
  finally { exporting.value = false; }
}
onMounted(load);

function sampleActions(row: any): RowAction[] {
  return [
    { label: '编辑', hidden: !canEdit.value, run: () => goEdit(row) },
    { label: '查看', run: () => goView(row) },
    { label: '版师', hidden: !isPatternmaker.value, run: () => goPatternmaker(row) },
    { label: '打印', run: () => printRow(row) },
    { label: '导出Excel', run: () => exportRow(row) },
    { label: '废弃', danger: true, hidden: !canEdit.value || ['ORDERED','ABANDONED'].includes(row.status), confirm: '废弃后不可编辑，下游引用保留快照。确认废弃？', run: () => doAbandon(row) },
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
.ordered { color: #3E8E7E; font-weight: 700; }
</style>
