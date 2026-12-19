<template>
  <!-- #76 qiao「上传 PO-客人源文件（每个客人的 PO 版本都不相同）」：读客人 PO → 订单「尺码数量搭配」。
       第一次导入某家客户时人工核对列对应，系统按客户记住；之后同一客户的 PO 自动认出。原件挂到订单「客人 PO 原件」。 -->
  <el-dialog :model-value="modelValue" title="导入客人 PO" width="980px" append-to-body :close-on-click-modal="false"
    @update:model-value="(v: boolean) => emit('update:modelValue', v)" @closed="reset">
    <div class="pi">
      <div class="pi-file">
        <input ref="fileInput" type="file" accept=".xlsx,.xls,.pdf" class="pi-hidden" @change="onPicked" />
        <el-button type="primary" plain :loading="reading" @click="fileInput?.click()">选择 PO 文件（.xlsx）</el-button>
        <span v-if="fileName" class="pi-name">{{ fileName }}</span>
        <el-tag v-if="sheets.length && usedSaved" type="success" size="small">已按这家客户上次的列对应读取</el-tag>
        <el-tag v-else-if="sheets.length && customerId" type="warning" size="small">这家客户第一次导入，请核对列对应，导入后会记住</el-tag>
      </div>
      <div v-if="!customerId" class="pi-note">这张订单还没有客户（先从报价导入），列对应这次不会记住。</div>

      <template v-if="sheets.length">
        <div class="pi-sec">工作表</div>
        <el-table :data="sheets" size="small" border class="pi-sheets">
          <el-table-column width="44" align="center">
            <template #default="{ row }"><el-checkbox v-model="row.checked" :disabled="!sheetOk(row)" /></template>
          </el-table-column>
          <el-table-column prop="name" label="表名" min-width="160" show-overflow-tooltip />
          <el-table-column label="列对应" width="190">
            <template #default="{ row }">
              <span v-if="!sheetOk(row)" class="pi-bad">{{ mappingProblems(row.mapping)[0] }}</span>
              <span v-else>{{ SOURCE_LABEL[row.source as SheetSource] }}</span>
            </template>
          </el-table-column>
          <el-table-column label="读到" width="150" align="right">
            <template #default="{ row, $index }">
              <template v-if="parsed[$index]">{{ parsed[$index]!.lines.length }} 行 · {{ sumQty(parsed[$index]!.lines) }} 件</template>
              <span v-else>—</span>
            </template>
          </el-table-column>
          <el-table-column label="跳过" width="90" align="right">
            <template #default="{ $index }">{{ parsed[$index] ? skippedCount(parsed[$index]!) : '—' }}</template>
          </el-table-column>
          <el-table-column width="110" align="center">
            <template #default="{ $index }">
              <el-button link type="primary" size="small" @click="editIdx = $index">{{ editIdx === $index ? '正在核对' : '核对列' }}</el-button>
            </template>
          </el-table-column>
        </el-table>

        <div v-if="editSheet" class="pi-map">
          <div class="pi-sec">核对列对应 · {{ editSheet.name }}</div>
          <div class="pi-map-row">
            <span>表头在第</span>
            <el-input-number :model-value="editMap.headerRow + 1" :min="1" :max="Math.min(30, editSheet.rows.length)" size="small" :controls="false" style="width:70px" @update:model-value="setHeaderRow" />
            <span>行</span>
            <el-radio-group :model-value="editMap.layout" size="small" style="margin-left:16px" @update:model-value="setLayout">
              <el-radio-button value="long">一行一个尺码</el-radio-button>
              <el-radio-button value="wide">尺码横排在表头上</el-radio-button>
            </el-radio-group>
          </div>
          <div class="pi-fields">
            <div v-for="f in visibleFields" :key="f" class="pi-field">
              <label>{{ PO_FIELD_LABELS[f] }}<b v-if="requiredFields.includes(f)">*</b></label>
              <el-select :model-value="editMap.cols[f]" clearable filterable size="small" placeholder="不用" @update:model-value="(v: any) => setCol(f, v)">
                <el-option v-for="c in columnOptions" :key="c.value" :label="c.label" :value="c.value" />
              </el-select>
            </div>
            <div v-if="editMap.layout === 'wide'" class="pi-field pi-field-wide">
              <label>尺码列<b>*</b></label>
              <el-select :model-value="editMap.sizeCols" multiple collapse-tags collapse-tags-tooltip size="small" placeholder="勾选哪些列是尺码" @update:model-value="setSizeCols">
                <el-option v-for="c in columnOptions" :key="c.value" :label="c.label" :value="c.value" />
              </el-select>
            </div>
          </div>
          <div class="pi-raw">
            <table v-fit-table>
              <thead><tr><th></th><th v-for="c in rawCols" :key="c">{{ colLetter(c) }}</th></tr></thead>
              <tbody>
                <tr v-for="r in rawRows" :key="r" :class="{ 'pi-raw-head': r === editMap.headerRow }">
                  <th>{{ r + 1 }}</th>
                  <td v-for="c in rawCols" :key="c">{{ editSheet.rows[r]?.[c] ?? '' }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <template v-if="allLines.length">
          <div class="pi-sec">读到的款</div>
          <div class="pi-styles">
            <el-checkbox v-for="s in styles" :key="s.style" :model-value="styleSel.has(s.style)" @update:model-value="(v: any) => toggleStyle(s.style, !!v)">
              {{ s.style }}<span v-if="s.styleName" class="pi-sub"> {{ s.styleName }}</span>
              <span class="pi-sub"> · {{ s.qty }} 件<template v-if="s.prices.length"> · 单价 {{ s.prices.join(' / ') }}</template></span>
            </el-checkbox>
          </div>
          <div v-if="orderStyleNo && styles.length > 1" class="pi-note">本单款号是 {{ orderStyleNo }}；PO 里有 {{ styles.length }} 个款，只勾要导进这张订单的。</div>
          <div v-if="needDefaultPo" class="pi-po">
            <span>有 {{ noPoLines }} 行没有 PO 号，记到 PO：</span>
            <el-input v-model="defaultPoInput" size="small" style="width:200px" placeholder="填 PO 号" />
          </div>
          <div class="pi-notes">
            <div v-for="n in notes" :key="n">{{ n }}</div>
            <div v-for="s in allSkipped" :key="s.reason">跳过「{{ s.reason }}」{{ s.count }} 行：{{ s.samples.join('；') }}</div>
          </div>

          <div class="pi-sec">导入后的尺码数量搭配：{{ matrix.rows.length }} 行 × {{ matrix.pos.length }} 个 PO，共 {{ matrix.total }} 件</div>
          <el-table :data="matrix.rows.slice(0, PREVIEW_ROWS)" size="small" border max-height="280">
            <el-table-column prop="style_no" label="款号" min-width="120" />
            <el-table-column prop="color" label="颜色" min-width="90" />
            <el-table-column prop="size" label="尺码" width="70" />
            <el-table-column v-for="(p, pi) in matrix.pos" :key="pi" :label="p.po_no || '（PO 号）'" min-width="100" align="right">
              <template #default="{ row }">{{ row.qtys[pi] || '' }}</template>
            </el-table-column>
          </el-table>
          <div v-if="matrix.rows.length > PREVIEW_ROWS" class="pi-note">共 {{ matrix.rows.length }} 行，这里只显示前 {{ PREVIEW_ROWS }} 行。</div>
        </template>
      </template>
    </div>
    <template #footer>
      <el-button @click="emit('update:modelValue', false)">取消</el-button>
      <el-button type="primary" :loading="saving" :disabled="!canImport" @click="doImport">导入到尺码数量搭配</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { vFitTable } from '@/utils/tableFit';
import { ref, computed, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { customerApi } from '@/api/customer';
import { uploadApi, uploadErrMsg } from '@/api/upload';
import { errToast } from '@/api';
import {
  readPoWorkbook, autoDetect, applySaved, toSaved, parseLines, toMatrix, styleSummary, mappingProblems, colLetter,
  PO_FIELD_ORDER, PO_FIELD_LABELS,
  type PoField, type SheetMapping, type SavedPoMapping, type PoImportLine, type SkipStat,
} from '@/utils/poImport';

const props = withDefaults(defineProps<{
  modelValue: boolean;
  /** 订单的客户 id：列对应按它记住；没有就只读不记 */
  customerId?: number | null;
  /** 本单款号：PO 里有多个款时默认只勾它 */
  orderStyleNo?: string;
  /** 没有 PO 号列时默认记到哪个 PO（订单上填的客户 PO 号第一个） */
  defaultPo?: string;
  /** 现在尺码表有几行：有内容时导入前要确认替换 */
  existingRows?: number;
}>(), { customerId: null, orderStyleNo: '', defaultPo: '', existingRows: 0 });

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void;
  (e: 'confirm', v: { pos: any[]; rows: any[]; total: number; fileUrl: string; fileName: string }): void;
}>();

type SheetSource = 'saved' | 'auto' | 'manual' | 'none';
interface SheetState { name: string; rows: string[][]; truncated: boolean; mapping: SheetMapping | null; source: SheetSource; checked: boolean }
const SOURCE_LABEL: Record<SheetSource, string> = { saved: '按上次记住的', auto: '自动认出（请核对）', manual: '已手工核对', none: '没认出' };
const PREVIEW_ROWS = 30;

const fileInput = ref<HTMLInputElement | null>(null);
const file = ref<File | null>(null);
const fileName = ref('');
const reading = ref(false);
const saving = ref(false);
const sheets = ref<SheetState[]>([]);
const saved = ref<SavedPoMapping | null>(null);
const editIdx = ref<number | null>(null);
const edited = ref(false);
const styleSel = ref(new Set<string>());
const defaultPoInput = ref('');

const usedSaved = computed(() => sheets.value.some((s) => s.source === 'saved'));
const sheetOk = (s: SheetState) => !!s.mapping && !mappingProblems(s.mapping).length;
const parsed = computed(() => sheets.value.map((s) => (sheetOk(s) ? parseLines(s.rows, s.mapping!) : null)));
const sumQty = (lines: PoImportLine[]) => lines.reduce((t, l) => t + l.qty, 0);
const skippedCount = (p: { skipped: SkipStat[] }) => p.skipped.reduce((t, s) => t + s.count, 0);
const allLines = computed<PoImportLine[]>(() => sheets.value.flatMap((s, i) => (s.checked && parsed.value[i] ? parsed.value[i]!.lines : [])));
const allSkipped = computed(() => {
  const by = new Map<string, SkipStat>();
  sheets.value.forEach((s, i) => {
    if (!s.checked || !parsed.value[i]) return;
    for (const k of parsed.value[i]!.skipped) {
      const t = by.get(k.reason) ?? { reason: k.reason, count: 0, samples: [] };
      t.count += k.count;
      for (const x of k.samples) if (t.samples.length < 3) t.samples.push(sheets.value.length > 1 ? `${s.name} ${x}` : x);
      by.set(k.reason, t);
    }
  });
  return [...by.values()];
});
const styles = computed(() => styleSummary(allLines.value));
const usedLines = computed(() => allLines.value.filter((l) => styleSel.value.has(l.style)));
const noPoLines = computed(() => usedLines.value.filter((l) => !l.poNo).length);
const needDefaultPo = computed(() => noPoLines.value > 0);
const matrix = computed(() => toMatrix(usedLines.value, { defaultPo: defaultPoInput.value }));
const notes = computed(() => {
  const out: string[] = [];
  const filled = sheets.value.reduce((t, s, i) => t + (s.checked && parsed.value[i] ? parsed.value[i]!.filledDown : 0), 0);
  if (filled) out.push(`${filled} 行款号空着，按上一行的款号读入（同一款的续行）。`);
  if (matrix.value.dupMerged) out.push(`${matrix.value.dupMerged} 行与前面的款·色·尺码·PO 重复，件数已相加。`);
  const checked = sheets.value.filter((s) => s.checked);
  if (checked.length > 1) out.push(`勾了 ${checked.length} 张表，件数会相加；如果其中一张是汇总表，请去掉它。`);
  if (sheets.value.some((s) => s.checked && s.truncated)) out.push('有表超过 5000 行，只读了前 5000 行。');
  return out;
});
const canImport = computed(() => !saving.value && matrix.value.total > 0 && (!needDefaultPo.value || !!defaultPoInput.value.trim()));

// ── 核对列对应 ──
const editSheet = computed(() => (editIdx.value == null ? null : sheets.value[editIdx.value] ?? null));
const editMap = computed<SheetMapping>(() => editSheet.value?.mapping ?? { headerRow: 0, layout: 'long', cols: {}, sizeCols: [] });
const requiredFields = computed<PoField[]>(() => (editMap.value.layout === 'long' ? ['style', 'size', 'qty'] : ['style']));
const visibleFields = computed<PoField[]>(() => PO_FIELD_ORDER.filter((f) => editMap.value.layout === 'long' || (f !== 'size' && f !== 'qty')));
const rawCols = computed(() => {
  const s = editSheet.value;
  if (!s) return [];
  const h = editMap.value.headerRow;
  const width = Math.max(0, ...s.rows.slice(h, h + 6).map((r) => r.length));
  return Array.from({ length: Math.min(width, 40) }, (_, i) => i);
});
const rawRows = computed(() => {
  const s = editSheet.value;
  if (!s) return [];
  const start = Math.max(0, editMap.value.headerRow - 1);
  return Array.from({ length: Math.min(7, s.rows.length - start) }, (_, i) => start + i);
});
const columnOptions = computed(() => {
  const s = editSheet.value;
  if (!s) return [];
  const head = s.rows[editMap.value.headerRow] ?? [];
  return rawCols.value.map((i) => ({ value: i, label: `${colLetter(i)} · ${String(head[i] ?? '').trim() || '（空）'}` }));
});
function changeEditMap(patch: Partial<SheetMapping>) {
  const s = editSheet.value;
  if (!s) return;
  s.mapping = { ...editMap.value, ...patch, cols: { ...(patch.cols ?? editMap.value.cols) } };
  s.source = 'manual';
  edited.value = true;
  if (sheetOk(s)) s.checked = true;
  propagate(s);
}
const setHeaderRow = (n: number | undefined) => n && changeEditMap({ headerRow: n - 1 });
const setLayout = (v: any) => changeEditMap({ layout: v, sizeCols: v === 'wide' ? editMap.value.sizeCols : [] });
function setCol(f: PoField, v: number | '' | undefined | null) {
  const cols = { ...editMap.value.cols };
  if (v === '' || v == null) delete cols[f]; else cols[f] = Number(v);
  changeEditMap({ cols });
}
const setSizeCols = (v: number[]) => changeEditMap({ sizeCols: [...v].sort((a, b) => a - b) });
/** 核对好一张表后，同一份 PO 里别的表多半一样：按表头文字套过去（已手工核对过的表不动） */
function propagate(from: SheetState) {
  if (!sheetOk(from)) return;
  const { saved: texts } = toSaved(from.rows, from.mapping!);
  for (const s of sheets.value) {
    if (s === from || s.source === 'manual') continue;
    const m = applySaved(s.rows, texts);
    if (m) { s.mapping = m; s.source = 'manual'; }
  }
}

function toggleStyle(st: string, on: boolean) {
  const n = new Set(styleSel.value);
  if (on) n.add(st); else n.delete(st);
  styleSel.value = n;
}

// ── 读文件 ──
async function onPicked(e: Event) {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  input.value = ''; // 同一个文件改完再选一次也要触发
  if (f) await loadFile(f);
}
async function loadFile(f: File) {
  if (/\.pdf$/i.test(f.name)) { ElMessage.warning('PDF 读不出件数；PDF 原件可在订单「附件档案 · 客人 PO 原件」里上传存档'); return; }
  if (/\.xls$/i.test(f.name)) { ElMessage.warning('老格式 .xls 读不了，请用 Excel 另存为 .xlsx 再选'); return; }
  reading.value = true;
  try {
    const book = await readPoWorkbook(await f.arrayBuffer());
    if (props.customerId) {
      try { saved.value = ((await customerApi.getPoMapping(props.customerId)) as any)?.data?.po_mapping ?? null; }
      catch { saved.value = null; } // 读不到记住的列对应就按自动认，导入照常
    }
    sheets.value = book.map((s) => {
      const fromSaved = applySaved(s.rows, saved.value);
      const mapping = fromSaved ?? autoDetect(s.rows);
      return { name: s.name, rows: s.rows, truncated: s.truncated, mapping, source: (fromSaved ? 'saved' : mapping ? 'auto' : 'none') as SheetSource, checked: false };
    });
    // 默认勾选：认出来的表；如果有「表名 = 表内唯一 PO 号」的表，只勾这种（另一张往往是把所有 PO 平铺一遍的汇总表，全勾件数翻倍）
    const ok = sheets.value.map((s, i) => (sheetOk(s) && parsed.value[i]!.lines.length ? i : -1)).filter((i) => i >= 0);
    const perPo = ok.filter((i) => {
      const pos = [...new Set(parsed.value[i]!.lines.map((l) => l.poNo).filter(Boolean))];
      return pos.length === 1 && pos[0] === sheets.value[i].name.trim();
    });
    for (const i of perPo.length ? perPo : ok) sheets.value[i].checked = true;
    editIdx.value = ok.length ? null : 0; // 一张都没认出来，直接把核对面板打开
    file.value = f;
    fileName.value = f.name;
    edited.value = false;
  } catch (err: any) {
    errToast(err?.message || '这个文件读不出来');
  } finally { reading.value = false; }
}

// 读到的款变了就重置勾选：PO 里有本单款号且不止一款时只勾本单款号，否则全勾
watch(() => styles.value.map((s) => s.style).join('\u0001'), () => {
  const all = styles.value.map((s) => s.style);
  const own = String(props.orderStyleNo ?? '').trim();
  styleSel.value = new Set(own && all.length > 1 && all.includes(own) ? [own] : all);
});
watch(() => props.modelValue, (v) => { if (v) defaultPoInput.value = String(props.defaultPo ?? '').split(/[,，]/)[0].trim(); });

async function doImport() {
  if (!canImport.value || !file.value) return;
  if (props.existingRows > 0) {
    try {
      await ElMessageBox.confirm(`导入会替换现在的尺码数量搭配（${props.existingRows} 行）。`, '导入客人 PO', { type: 'warning', confirmButtonText: '替换', cancelButtonText: '取消' });
    } catch { return; }
  }
  saving.value = true;
  try {
    let fileUrl = '';
    try {
      const res: any = await uploadApi.upload(file.value, { sensitive: true }); // PO 里有价格，按敏感附件存
      fileUrl = (res?.data ?? res)?.url ?? '';
    } catch (e) {
      errToast(uploadErrMsg(e, 'PO 原件上传失败，没有导入'));
      return;
    }
    await rememberMapping();
    const m = matrix.value;
    emit('confirm', {
      pos: m.pos.map((p) => ({ ...p })),
      rows: m.rows.map((r) => ({ ...r, qtys: [...r.qtys] })),
      total: m.total, fileUrl, fileName: fileName.value,
    });
    emit('update:modelValue', false);
  } finally { saving.value = false; }
}

/** 记住列对应：人工核对过的那张表优先，否则第一张勾选的表；本来就是按记住的读的、又没改过，就不重复写 */
async function rememberMapping() {
  if (!props.customerId) return;
  const src = (edited.value && editSheet.value && sheetOk(editSheet.value)) ? editSheet.value : sheets.value.find((s) => s.checked && sheetOk(s));
  if (!src || (!edited.value && src.source === 'saved')) return;
  const { saved: texts, unsavable } = toSaved(src.rows, src.mapping!);
  try {
    await customerApi.savePoMapping(props.customerId, texts as any);
    if (unsavable.length) ElMessage.warning(`「${unsavable.map((f) => PO_FIELD_LABELS[f]).join('、')}」那一列表头是空的，下次认不出，需要再指定`);
  } catch (e: any) {
    ElMessage.warning(`列对应没记住（${e?.response?.data?.msg ?? '保存失败'}），下次导入需要再核对`);
  }
}

function reset() {
  file.value = null; fileName.value = ''; sheets.value = []; saved.value = null;
  editIdx.value = null; edited.value = false; styleSel.value = new Set(); saving.value = false;
}

defineExpose({ loadFile });
</script>

<style scoped>
.pi { display: flex; flex-direction: column; gap: 10px; }
.pi-hidden { display: none; }
.pi-file { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.pi-name { font-size: 13px; color: var(--el-text-color-regular); }
.pi-sec { font-weight: 600; font-size: 13px; margin-top: 4px; }
.pi-note { font-size: 12px; color: var(--el-text-color-secondary); }
.pi-bad { color: var(--el-color-danger); font-size: 12px; }
.pi-map { border: 1px solid var(--el-border-color-lighter); border-radius: 4px; padding: 10px; display: flex; flex-direction: column; gap: 8px; }
.pi-map-row { display: flex; align-items: center; gap: 6px; font-size: 13px; }
.pi-fields { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px 12px; }
.pi-field { display: flex; align-items: center; gap: 6px; }
.pi-field label { width: 96px; flex: none; font-size: 12px; color: var(--el-text-color-regular); text-align: right; }
.pi-field label b { color: var(--el-color-danger); margin-left: 2px; }
.pi-field .el-select { flex: 1; min-width: 0; }
.pi-field-wide { grid-column: 1 / -1; }
.pi-raw { overflow-x: auto; max-width: 100%; }
.pi-raw table { border-collapse: collapse; font-size: 12px; }
.pi-raw th, .pi-raw td { border: 1px solid var(--el-border-color-lighter); padding: 2px 6px; white-space: nowrap; max-width: 160px; overflow: hidden; text-overflow: ellipsis; }
.pi-raw thead th, .pi-raw tbody th { background: var(--el-fill-color-light); color: var(--el-text-color-secondary); font-weight: 400; }
.pi-raw-head td { background: var(--el-color-primary-light-9); font-weight: 600; }
.pi-styles { display: flex; flex-wrap: wrap; gap: 4px 16px; }
.pi-styles .pi-sub { margin-left: 4px; }
.pi-sub { color: var(--el-text-color-secondary); font-size: 12px; }
.pi-po { display: flex; align-items: center; gap: 8px; font-size: 13px; }
.pi-notes { font-size: 12px; color: var(--el-color-warning-dark-2); display: flex; flex-direction: column; gap: 2px; }
</style>
