<template>
  <div class="list-page">
    <div class="toolbar-card">
      <div class="toolbar">
        <div class="tools-left">
          <el-radio-group v-model="query.status" size="default" @change="reload">
            <el-radio-button label="">全部</el-radio-button>
            <el-radio-button label="PENDING">待处理</el-radio-button>
            <el-radio-button label="HANDLED">已处理</el-radio-button>
          </el-radio-group>
        </div>
        <div class="tools-right">
          <el-button :icon="Download" @click="exportHtml">导出 HTML（未处理）</el-button>
        </div>
      </div>
    </div>

    <div class="table-card">
      <div class="table-bar">
        <TableColumnScroll :table="colTableRef" />
        <TableColumnConfig :state="listCols" />
      </div>
      <el-table class="business-list-table" ref="colTableRef" :data="list" v-loading="loading" border stripe @header-dragend="onHeaderDragend">
        <el-table-column v-if="listCols.isVisible('created_at')" label="提交时间" width="152">
          <template #default="{ row }"><span class="num-nowrap">{{ fmt(row.created_at) }}</span></template>
        </el-table-column>
        <el-table-column label="提交人" width="118" show-overflow-tooltip>
          <template #default="{ row }">
            {{ row.username || row.user_id }}
            <!-- 供应商门户提的反馈：来源不同、处理口径也不同，列表上要一眼看出来 -->
            <el-tag v-if="row.user_type === 'SUPPLIER'" size="small" type="warning" effect="plain" style="margin-left:4px">供应商</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="问题描述" min-width="180" show-overflow-tooltip prop="content" />
        <el-table-column v-if="listCols.isVisible('images')" label="图片" width="96">
          <template #default="{ row }">
            <div class="thumbs">
              <!-- 用 row._imgs（已换好签名的地址），不要直接用 row.images：
                   里面可能是 private/ 下的敏感附件，裸地址一律 403，缩略图会全变成裂图 -->
              <el-image
                v-for="(u, i) in (row._imgs ?? [])" :key="i" :src="u" :preview-src-list="row._imgs" :initial-index="i"
                fit="cover" class="thumb" preview-teleported lazy />
              <span v-if="!(row._imgs ?? []).length" class="muted">—</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('page_url')" label="提交页面" width="124" show-overflow-tooltip>
          <template #default="{ row }"><span class="mono">{{ row.page_url || '—' }}</span></template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('reply')" label="回复" min-width="124" show-overflow-tooltip>
          <template #default="{ row }">
            <span v-if="row.reply" class="reply-txt">{{ row.reply }}</span>
            <span v-else class="muted">—</span>
          </template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('status')" label="状态" width="84">
          <template #default="{ row }">
            <el-tag :type="row.status === 'HANDLED' ? 'success' : 'warning'" size="small">
              {{ row.status === 'HANDLED' ? '已处理' : '待处理' }}
            </el-tag>
          </template>
        </el-table-column>
        <!-- 只读账号（开了「反馈管理」菜单的业务）不显示这一列：回复/结案仍是管理员与主管的事，
             按钮摆在那儿点下去只会 403，不如不给 -->
        <el-table-column v-if="canHandle" label="操作" fixed="right" class-name="doc-action-cell" width="138">
          <template #default="{ row }">
            <RowActions :items="feedbackActions(row)" :context="'反馈 ' + row.id" :record-id="row.id" />
          </template>
        </el-table-column>
      </el-table>

      <div class="footer">
        <span class="muted">共 {{ total }} 条</span>
        <el-pagination
          v-model:current-page="query.page" :page-size="query.size" :total="total"
          layout="prev, pager, next" @current-change="load" />
      </div>
    </div>

    <!-- 回复弹窗:把改动的业务逻辑回复给提交人(提交人登录后右下角红点提醒) -->
    <el-dialog v-model="replyOpen" title="回复提交人" width="520px" append-to-body>
      <el-form label-position="top">
        <el-form-item label="原始反馈">
          <div class="orig">{{ replyRow?.content }}</div>
        </el-form-item>
        <el-form-item label="回复内容（改动的业务逻辑 / 处理说明）" required>
          <el-input v-model="replyText" type="textarea" :rows="4" maxlength="500" show-word-limit
            placeholder="例如：您反馈的联系人部门/职务已按需求移除，电子章收集已下线…" />
        </el-form-item>
        <p class="muted">提交回复后自动标记为「已处理」，提交人登录后右下角会看到未读提醒。</p>
      </el-form>
      <template #footer>
        <el-button @click="replyOpen = false">取消</el-button>
        <el-button type="primary" :loading="replySaving" :disabled="!replyText.trim()" @click="submitReply">发送回复</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import RowActions, { type RowAction } from '@/components/RowActions.vue';
import TableColumnScroll from '@/components/TableColumnScroll.vue';
import TableColumnConfig from '@/components/TableColumnConfig.vue';
import { useTableColumns } from '@/utils/tableColumns';
import { nextTick, reactive, ref, onMounted } from 'vue';
import { useListState, useColumnWidths } from '@/utils/listState';
import { ElMessage } from 'element-plus';
import { Download } from '@element-plus/icons-vue';
import { feedbackApi } from '../../api/feedback';
import { downloadHtml } from '../../api/errorLog';
import { signedUrl } from '@/utils/secureFile';
import { useAuthStore } from '@/stores/auth';
import { UserRole } from '@i9/types';

// 回复/结案是管理级角色（ADMIN/主管）的事；只开了「反馈管理」菜单的账号只能查
const canHandle = useAuthStore().hasRole(UserRole.ADMIN);

const list = ref<any[]>([]);
const total = ref(0);
const loading = ref(false);
const query = reactive({ page: 1, size: 20, status: '' });
// 返回列表时筛选条件、页码、调过的列宽保持原样（#139/#140，见 utils/listState.ts）
useListState('feedbacks', { query });
const { tableRef: colTableRef, onHeaderDragend } = useColumnWidths('feedbacks');
const listCols = useTableColumns(
  'feedbacks.list',
  [
    { key: 'created_at', label: '提交时间' },
    { key: 'images', label: '图片' },
    { key: 'page_url', label: '提交页面' },
    { key: 'reply', label: '回复' },
    { key: 'status', label: '状态' },
  ],
  undefined,
  () => { void nextTick(() => colTableRef.value?.doLayout?.()); },
);

function imgs(s?: string): string[] {
  if (!s) return [];
  try { return JSON.parse(s); } catch { return []; }
}
function fmt(d: string) { return d ? new Date(d).toLocaleString('zh-CN') : ''; }

async function load() {
  loading.value = true;
  try {
    const res: any = await feedbackApi.list({ ...query, status: query.status || undefined });
    const rows: any[] = res.data ?? [];
    // 反馈附件大多在 misc/（公共），但也有落 private/ 的——那种裸地址点开必 403。
    // 生产日志实证：有人对着同一张 private 图反复点了 8 次都打不开。
    // 这里统一过一遍 signedUrl：公共地址原样返回，private 换成短时签名链接。
    await Promise.all(rows.map(async (r) => {
      const raw = imgs(r.images);
      r._imgs = await Promise.all(raw.map((u) => signedUrl(u).catch(() => u)));
    }));
    list.value = rows;
    total.value = res.total ?? 0;
  } finally {
    loading.value = false;
  }
}
function reload() { query.page = 1; load(); }

async function setHandled(row: any, handled: boolean) {
  await feedbackApi.markHandled(row.id, handled);
  ElMessage.success(handled ? '已标记处理' : '已重开');
  load();
}

// 回复提交人
const replyOpen = ref(false);
const replyRow = ref<any>(null);
const replyText = ref('');
const replySaving = ref(false);
function openReply(row: any) {
  replyRow.value = row;
  replyText.value = row.reply || '';
  replyOpen.value = true;
}
async function submitReply() {
  if (!replyText.value.trim()) return;
  replySaving.value = true;
  try {
    // 带回复标记已处理:后端记回复时间并置未读 → 提交人右下角红点
    await feedbackApi.markHandled(replyRow.value.id, true, replyText.value.trim());
    ElMessage.success('回复已发送，提交人将收到提醒');
    replyOpen.value = false;
    load();
  } catch { /* 拦截器已提示 */ } finally { replySaving.value = false; }
}
async function exportHtml() {
  try { await downloadHtml('/feedbacks/export', `用户反馈-${Date.now()}.html`); }
  catch (e: any) { ElMessage.error(e.message || '导出失败'); }
}

onMounted(load);

function feedbackActions(row: any): RowAction[] {
  return [
    { label: row.reply ? '改回复' : '回复', run: () => openReply(row) },
    { label: row.status !== 'HANDLED' ? '标记已处理' : '重开', run: () => setHandled(row, row.status !== 'HANDLED') },
  ];
}
</script>

<style scoped>
.list-page { padding: 16px; display: flex; flex-direction: column; gap: 12px; }
.toolbar-card, .table-card { background: var(--el-bg-color); border: 1px solid var(--el-border-color-light); border-radius: 6px; padding: 12px 14px; }
.toolbar { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
.tools-left, .tools-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.footer { display: flex; justify-content: space-between; align-items: center; margin-top: 12px; }
.muted { color: var(--gray-5, #8a94a0); font-size: 14px; }
.mono { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 13px; }
.thumbs { display: flex; gap: 4px; flex-wrap: wrap; }
.thumb { width: 34px; height: 34px; border-radius: 4px; }
.reply-txt { font-size: 14px; color: var(--teal-d, #1E6B5C); white-space: pre-wrap; }
.orig { background: var(--gray-1, #f4f6f8); border-radius: 6px; padding: 8px 10px; font-size: 14px; color: #333; white-space: pre-wrap; }
</style>
