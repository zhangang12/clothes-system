<template>
  <div class="tax-page">
    <el-card>
      <template #header>
        <div class="heading">
          <span>出口退税 · 报关明细</span>
          <el-button type="primary" :icon="Upload" @click="openImport">导入税务原表</el-button>
        </div>
      </template>
      <el-form inline @submit.prevent="search">
        <el-form-item label="单号">
          <el-input v-model="keyword" placeholder="出口合同号 / 出口货物报关单号" clearable @clear="search" />
        </el-form-item>
        <el-form-item label="数据类型">
          <el-select v-model="state" clearable placeholder="全部" @change="search">
            <el-option label="可使用" value="可使用" /><el-option label="已使用" value="已使用" />
          </el-select>
        </el-form-item>
        <el-form-item><el-button native-type="submit" :icon="Search">查询</el-button></el-form-item>
      </el-form>
      <TableColumnScroll :table="table" />
      <el-table ref="table" v-loading="loading" :data="rows" border stripe row-key="declaration_no"
        empty-text="没有符合条件的报关明细">
        <el-table-column v-for="col in listColumns" :key="col.label" :label="col.label" :min-width="col.width"
          :align="col.numeric ? 'right' : 'left'" show-overflow-tooltip>
          <template #default="{ row }">{{ row.source_values[col.label] || '—' }}</template>
        </el-table-column>
        <el-table-column label="操作" class-name="doc-action-cell" width="78" fixed="right">
          <template #default="{ row }"><el-button link type="primary" @click="detail = row">详情</el-button></template>
        </el-table-column>
      </el-table>
      <el-pagination v-if="total" v-model:current-page="page" v-model:page-size="size" :total="total"
        layout="total, sizes, prev, pager, next" :page-sizes="[20,50,100]" @current-change="load" @size-change="search" />
    </el-card>

    <el-dialog :model-value="!!detail" title="报关明细" width="min(760px, 96vw)" @close="detail = null">
      <el-descriptions v-if="detail" :column="2" border>
        <el-descriptions-item v-for="col in TAX_DECLARATION_COLUMNS" :key="col" :label="col">{{ detail.source_values[col] || '—' }}</el-descriptions-item>
        <el-descriptions-item label="来源文件">{{ detail.source_file }}</el-descriptions-item>
      </el-descriptions>
    </el-dialog>

    <el-dialog v-model="showImport" title="导入税务原表" width="min(880px, 96vw)" destroy-on-close
      :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving">
      <div class="import-controls">
        <strong>导入公司　{{ currentCompany?.name }}</strong>
        <span>选择税务系统下载的「免退税申报 · 出口报关单管理」Excel 原表。</span>
        <div class="file-row">
          <label for="export-tax-file">税务原表</label>
          <input id="export-tax-file" type="file" accept=".xls,.xlsx" :disabled="saving" @change="selectFile" />
        </div>
      </div>
      <p v-if="reading" role="status">正在读取报关明细…</p>
      <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />
      <template v-if="preview">
        <p class="summary" aria-live="polite">
          共 {{ preview.lines.length }} 条报关明细，新增 {{ preview.counts.add }} 条，更新 {{ preview.counts.update }} 条，内容相同 {{ preview.counts.unchanged }} 条。
          <span v-if="preview.counts.older">较早文件的 {{ preview.counts.older }} 条差异保留现有记录。</span>
          <span v-if="preview.duplicateRows">表内有 {{ preview.duplicateRows }} 行完全重复，已合并。</span>
        </p>
        <el-table :data="previewRows" border size="small" max-height="320" row-key="declarationNo">
          <el-table-column prop="row" label="原表行" width="68" />
          <el-table-column prop="declarationNo" label="出口货物报关单号" min-width="184" />
          <el-table-column prop="contractNo" label="出口合同号" min-width="125" />
          <el-table-column label="导入处理" min-width="200">
            <template #default="{ row }">
              {{ labels[row.action as TaxImportAction] }}
              <div v-for="change in row.changes" :key="change.field" class="change">
                {{ change.field }}：{{ change.before || '空白' }} → {{ change.after || '空白' }}
              </div>
            </template>
          </el-table-column>
        </el-table>
        <el-pagination v-if="preview.lines.length > 20" v-model:current-page="previewPage" :page-size="20"
          :total="preview.lines.length" layout="prev, pager, next" />
      </template>
      <template #footer>
        <el-button :disabled="saving" @click="showImport=false">取消</el-button>
        <el-button v-if="file && !preview && !reading" :disabled="saving" @click="readPreview">重新预览</el-button>
        <el-button type="primary" :disabled="!preview || reading || !currentCompany" :loading="saving" @click="confirm">确认导入</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { Search, Upload } from '@element-plus/icons-vue';
import { TAX_DECLARATION_COLUMNS, type TaxColumn, type TaxDeclarationItem, type TaxImportAction, type TaxImportPreview } from '@i9/types';
import { exportTaxApi } from '@/api/exportTax';
import { currentCompany } from '@/utils/companyScope';
import TableColumnScroll from '@/components/TableColumnScroll.vue';

const table = ref();
const listColumns: { label: TaxColumn; width: number; numeric?: boolean }[] = [
  { label: '出口货物报关单号', width: 190 }, { label: '出口合同号', width: 145 }, { label: '出口日期', width: 110 },
  { label: '海关商品名称', width: 130 }, { label: '成交数量', width: 100, numeric: true }, { label: '成交单位', width: 84 },
  { label: '成交货币', width: 84 }, { label: '成交总价', width: 120, numeric: true },
  { label: '数据类型', width: 92 }, { label: '申报业务', width: 100 },
];
const labels: Record<TaxImportAction, string> = { add: '新增', update: '更新', unchanged: '内容相同', older: '保留较新记录' };
const keyword = ref('');
const state = ref('');
const page = ref(1);
const size = ref(20);
const total = ref(0);
const rows = ref<TaxDeclarationItem[]>([]);
const detail = ref<TaxDeclarationItem | null>(null);
const loading = ref(false);
const showImport = ref(false);
const file = ref<File | null>(null);
const preview = ref<TaxImportPreview | null>(null);
const error = ref('');
const reading = ref(false);
const saving = ref(false);
const previewPage = ref(1);
const previewRows = computed(() => preview.value?.lines.slice((previewPage.value - 1) * 20, previewPage.value * 20) ?? []);
let listRequest = 0;
let previewRequest = 0;

async function load() {
  const request = ++listRequest;
  loading.value = true;
  try {
    const result = await exportTaxApi.list({ page: page.value, size: size.value, keyword: keyword.value.trim(), state: state.value });
    if (request === listRequest) { rows.value = result.data; total.value = result.total; }
  } catch { if (request === listRequest) { rows.value = []; total.value = 0; } }
  finally { if (request === listRequest) loading.value = false; }
}
function search() { page.value = 1; void load(); }
function openImport() {
  ++previewRequest;
  file.value = null; preview.value = null; error.value = ''; reading.value = false; showImport.value = true;
}
function selectFile(event: Event) {
  file.value = (event.target as HTMLInputElement).files?.[0] ?? null;
  void readPreview();
}
async function readPreview() {
  const request = ++previewRequest;
  preview.value = null; error.value = ''; previewPage.value = 1;
  const selected = file.value;
  if (!selected || !currentCompany.value) { reading.value = false; return; }
  reading.value = true;
  try {
    const result = await exportTaxApi.preview(selected);
    if (request === previewRequest && result.data.companyId === currentCompany.value?.id) preview.value = result.data;
  } catch (e: any) {
    if (request === previewRequest) error.value = e?.response?.data?.msg || '读取失败，请重新选择税务原表。';
  } finally { if (request === previewRequest) reading.value = false; }
}
async function confirm() {
  const checked = preview.value;
  if (!checked || !file.value || saving.value || checked.companyId !== currentCompany.value?.id) return;
  saving.value = true; error.value = '';
  try {
    const result = await exportTaxApi.confirm(file.value, checked.token);
    if (checked.companyId !== currentCompany.value?.id) return;
    ElMessage.success('导入完成。新增 ' + result.data.add + ' 条，更新 ' + result.data.update + ' 条。');
    showImport.value = false;
    keyword.value = ''; state.value = ''; search();
  } catch (e: any) {
    error.value = e?.response?.data?.msg || '导入失败，请重新预览。';
    preview.value = null;
  } finally { saving.value = false; }
}
watch(() => currentCompany.value?.id, id => {
  ++previewRequest; ++listRequest;
  rows.value = []; total.value = 0; detail.value = null; showImport.value = false;
  preview.value = null; file.value = null; keyword.value = ''; state.value = '';
  if (id) search();
}, { immediate: true });
</script>

<style scoped>
.tax-page { padding: 16px; }
.heading, .file-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.heading { justify-content: space-between; }
.el-input { width: 238px; }
.el-select { width: 115px; }
.el-pagination { margin-top: 14px; justify-content: flex-end; overflow-x: auto; }
.import-controls { display: grid; gap: 12px; margin-bottom: 16px; }
.file-row input { max-width: 100%; }
.summary { line-height: 1.6; }
.change { margin-top: 3px; color: var(--el-text-color-regular); overflow-wrap: anywhere; }
</style>
