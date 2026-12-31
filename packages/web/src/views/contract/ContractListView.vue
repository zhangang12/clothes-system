<template>
  <div class="list-page">
    <RuleHint>合同金额超阈值需主管审批后才可推送;<b>首次推送自动开通供应商门户账号</b>(账号=工厂编号;初始密码请在「系统·账号管理」重置后告知供应商);未匹配供应商的材料会生成「待定供应商」占位合同,确定后改绑。</RuleHint>
    <div class="toolbar-card">
      <div class="toolbar">
        <div class="tools-left">
          <el-button v-if="canEdit" type="primary" :icon="Plus" @click="$router.push('/contracts/new?type=MATERIAL')">新建材料合同</el-button>
          <el-button v-if="canEdit" type="primary" plain :icon="Plus" @click="$router.push('/contracts/new?type=PROCESS')">新建加工合同</el-button>
          <el-button v-if="canEdit" type="primary" plain :disabled="!picked.length || !!acting || loading"
            :loading="acting === 'batch'" @click="batchPush">批量推送门户（{{ picked.length }}）</el-button>
          <el-button plain :icon="Download" :loading="exporting" @click="exportCsv">导出</el-button>
        </div>
        <div class="tools-right">
          <el-input v-model="query.keyword" placeholder="合同号 / 供应商 / 款号" clearable style="width:220px" @keyup.enter="search" @clear="search">
            <template #prefix><el-icon><Search /></el-icon></template>
          </el-input>
          <el-select v-model="query.type" clearable placeholder="全部类型" style="width:130px" @change="search">
            <el-option label="材料合同" value="MATERIAL" /><el-option label="加工合同" value="PROCESS" /><el-option label="补料合同" value="SUPPLEMENT" />
          </el-select>
          <el-select v-model="query.portal_status" clearable placeholder="门户状态" style="width:130px" @change="search">
            <el-option v-for="s in portalStatuses" :key="s.v" :label="s.l" :value="s.v" />
          </el-select>
          <el-button type="primary" @click="search">搜索</el-button>
          <el-button @click="reset">清空</el-button>
        </div>
      </div>
    </div>

    <div class="table-card">
      <BusinessListNotice v-if="notice" :state="notice" :loading="loading" noun="合同"
        @retry="retry" @reset="reset" @first="search" />
      <div v-if="!notice" class="table-bar">
        <TableColumnScroll :table="colTableRef" />
        <TableColumnConfig :state="listCols" />
      </div>
      <el-table v-show="!notice" class="business-list-table" ref="colTableRef" :data="list" v-loading="loading" border stripe @header-dragend="onHeaderDragend" @row-dblclick="viewDetail" @selection-change="setPicked">
        <el-table-column v-if="canEdit" type="selection" :selectable="canPick" width="44" fixed="left" />
        <!-- 列头排序只在「本页即全部」时开放（B160）：后端按 id 倒序分页且不收排序参数，
             跨页时本地排序只是把当前 20 条颠倒一下，第 1 页仍然不是全库最大的那几条 -->
        <el-table-column prop="contract_no" label="合同编号" width="164" :sortable="sortableLocal">
          <template #default="{ row }"><span class="num-nowrap">{{ row.contract_no }}</span></template>
        </el-table-column>
        <el-table-column v-if="listCols.isVisible('type')" label="类型" width="104"><template #default="{ row }"><el-tag size="small" effect="light">{{ typeLabel(row.type) }}</el-tag></template></el-table-column>
        <el-table-column label="供应商/加工厂" min-width="160" show-overflow-tooltip><template #default="{ row }">{{ factoryName(row.factory_id) }}</template></el-table-column>
        <el-table-column v-if="listCols.isVisible('style_nos')" label="关联款号" min-width="132" show-overflow-tooltip><template #default="{ row }">{{ row.style_nos || '—' }}</template></el-table-column>
        <el-table-column v-if="listCols.isVisible('total_amount')" label="合同金额" width="144" align="right"><template #default="{ row }"><span v-if="row.total_amount == null">—</span><span v-else class="num-nowrap">{{ row.currency }} {{ (+row.total_amount).toFixed(2) }}</span></template></el-table-column>
        <el-table-column v-if="listCols.isVisible('ratios')" label="定金/中期/尾款" width="164" align="center"><template #default="{ row }"><span class="num-nowrap">{{ row.deposit_ratio }}/{{ row.mid_ratio }}/{{ row.final_ratio }}%</span></template></el-table-column>
        <el-table-column v-if="listCols.isVisible('account_period_days')" prop="account_period_days" label="账期(天)" width="90" align="right" />
        <el-table-column v-if="listCols.isVisible('portal_status')" label="门户状态" width="180"><template #default="{ row }"><el-tag :type="portalTagType(row.portal_status)" size="small">{{ portalLabel(row.portal_status) }}</el-tag><el-tag v-if="row.approval_status === 'PENDING'" type="warning" size="small" style="margin-left:4px">待审批</el-tag><el-tag v-if="row.pending_revision_id" type="warning" size="small" style="margin-left:4px">变更待审</el-tag><el-tag v-else-if="Number(row.revision_count) > 0" type="info" size="small" style="margin-left:4px">已变更</el-tag><el-tag v-if="Number(row.revised) === 1 && row.portal_status === 'PUSHED'" type="danger" size="small" style="margin-left:4px">已更新</el-tag></template></el-table-column>
        <el-table-column v-if="listCols.isVisible('created_by_name')" prop="created_by_name" label="合同建单人" width="112" show-overflow-tooltip><template #default="{ row }">{{ row.created_by_name || '—' }}</template></el-table-column>
        <el-table-column v-if="listCols.isVisible('stamped_at')" prop="stamped_at" label="盖章时间" width="162"><template #default="{ row }"><span class="num-nowrap">{{ fmtDateTime(row.stamped_at) }}</span></template></el-table-column>
        <el-table-column label="操作" fixed="right" class-name="doc-action-cell" width="142">
          <template #default="{ row }">
            <RowActions :items="contractActions(row)" :context="row.contract_no" transfer-kind="contract" :source="row" @transferred="load" />
          </template>
        </el-table-column>
      </el-table>
      <div v-if="notice !== 'failed' && (!loading || total > 0)" class="footer">
        <span class="sel-info">共 {{ total }} 条</span>
        <el-pagination v-model:current-page="query.page" v-model:page-size="query.size" :total="total" :page-sizes="[10, 20, 50]" layout="sizes, prev, pager, next" @change="load" />
      </div>
      <div class="tip">材料合同不填材料明细时，自动从关联订单的用料核算带出（快照）；供应商盖章后单价锁定。</div>
    </div>

    <!-- 详情 -->
    <el-drawer v-model="detailVisible" :title="`合同详情 ${detail?.contract_no || ''}`" size="640px">
      <template #header="{ titleId, titleClass }">
        <DialogHeading :title-id="titleId" :title-class="titleClass" :title="'合同详情 ' + (detail?.contract_no || '')">
          <CompanyTransferButton v-if="detail" kind="contract" :source="detail" size="small" plain @transferred="detailVisible = false; load()" />
        </DialogHeading>
      </template>
      <template v-if="detail">
        <CompanyAssignmentHistory kind="contract" :doc-id="detail.id" />
        <el-descriptions :column="2" border size="small">
          <el-descriptions-item label="合同建单人">{{ detail.created_by_name || '—' }}</el-descriptions-item>
          <el-descriptions-item label="类型">{{ typeLabel(detail.type) }}</el-descriptions-item>
          <el-descriptions-item label="门户状态"><el-tag :type="portalTagType(detail.portal_status)" size="small">{{ portalLabel(detail.portal_status) }}</el-tag></el-descriptions-item>
          <!-- B149：金额 NULL 不能显示成 CNY 0.00，字段缺失更不能显示 NaN -->
          <el-descriptions-item label="合同金额">{{ amountText(detail.currency, detail.total_amount) }}</el-descriptions-item>
          <el-descriptions-item label="账期">{{ detail.account_period_days }} 天</el-descriptions-item>
          <el-descriptions-item label="定金/中期/尾款">{{ detail.deposit_ratio }}/{{ detail.mid_ratio }}/{{ detail.final_ratio }}%</el-descriptions-item>
          <el-descriptions-item label="最后发货日">{{ detail.last_ship_date || '—' }}</el-descriptions-item>
          <el-descriptions-item label="盖章供应商">{{ detail.stamped_by_supplier || '—' }}</el-descriptions-item>
          <el-descriptions-item label="盖章时间">{{ fmtDateTime(detail.stamped_at) }}</el-descriptions-item>
          <el-descriptions-item label="源订单">
            <el-tag v-if="detail.source_order_changed" type="warning" size="small">源订单已变更，请核对材料明细</el-tag>
            <span v-else>—</span>
          </el-descriptions-item>
          <el-descriptions-item label="盖章方式">
            <template v-if="detail.stamp_mode === 'PAPER'">
              纸质盖章 <el-link v-if="detail.stamp_paper_url" type="primary" :href="detail.stamp_paper_url" target="_blank" style="margin-left:4px">盖章照片</el-link>
            </template>
            <template v-else-if="detail.stamp_mode === 'ESEAL'">电子章</template>
            <template v-else>—</template>
          </el-descriptions-item>
        </el-descriptions>

        <h4 class="sec">发货核对（合同量 / 累计实发 / 差额 · 到期日）</h4>
        <el-descriptions :column="4" border size="small">
          <el-descriptions-item label="合同量">{{ detail.qtyStats?.contractQty ?? '—' }}</el-descriptions-item>
          <el-descriptions-item label="累计实发">{{ detail.qtyStats?.shippedQty ?? 0 }}</el-descriptions-item>
          <el-descriptions-item label="差额">
            <span :class="{ 'text-danger': (detail.qtyStats?.diffQty ?? 0) < 0 }">{{ detail.qtyStats?.diffQty ?? '—' }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="到期日">
            <span :class="{ 'text-danger': isOverdue(detail) }">{{ localDateStr(detail.due_date) || '—' }}</span>
            <el-tag v-if="isOverdue(detail)" type="danger" size="small" style="margin-left:4px">逾期</el-tag>
          </el-descriptions-item>
        </el-descriptions>

        <template v-if="detail.shipments?.length">
          <h4 class="sec">发货批次（逐批锁价 · 审批通过后供应商方可勾选对账）</h4>
          <!-- #211：驳回后供应商重提会再插一批，累计实发/发货对比都只认未驳回批次；这里把口径说在明面上 -->
          <div class="ship-tip">已驳回批次不计入累计实发与「发货对比」，重新发货请让供应商在门户重新提交批次。</div>
          <el-table :data="detail.shipments" size="small" border :row-class-name="shipRowClass">
            <el-table-column prop="ship_no" label="发货单号" width="140" />
            <el-table-column prop="qty" label="数量" width="76" align="right" />
            <!-- #126：这一列是本批各行按合同单价加权后的均价（金额÷数量），不是某一行的单价——
                 两块布 20 和 13 的合同，业务看到 16.64 以为算错了。改名并把各行单价放到「物料行」里 -->
            <el-table-column prop="snapshot_unit_price" width="96" align="right">
              <template #header>
                <el-tooltip content="本批发出的各行按各自合同单价加权平均（本批金额 ÷ 本批数量），供应商对账按此核对；每行实际单价见「物料行」" placement="top">
                  <span>批次均价 ⓘ</span>
                </el-tooltip>
              </template>
              <template #default="{ row }">{{ row.snapshot_unit_price != null ? (+row.snapshot_unit_price).toFixed(4) : '—' }}</template>
            </el-table-column>
            <el-table-column prop="ship_date" label="发货日" width="104" />
            <el-table-column label="物流" min-width="110">
              <template #default="{ row }">{{ [row.express_company, row.express_no].filter(Boolean).join(' ') || '—' }}</template>
            </el-table-column>
            <el-table-column label="收货地址" min-width="120" show-overflow-tooltip>
              <template #default="{ row }">{{ row.ship_address || '—' }}</template>
            </el-table-column>
            <el-table-column label="合并组" width="110" show-overflow-tooltip>
              <template #default="{ row }">{{ row.merge_no || '—' }}</template>
            </el-table-column>
            <el-table-column label="物料行" min-width="130" show-overflow-tooltip>
              <template #default="{ row }">{{ (row.items ?? []).map((it: any) => `${it.item_name ?? '行'}×${+it.qty}${it.unit_price != null ? `@${+(+it.unit_price).toFixed(4)}` : ''}`).join(' / ') || '—' }}</template>
            </el-table-column>
            <el-table-column label="附件" width="64" align="center">
              <template #default="{ row }">
                <el-link v-if="row.attach_url" type="primary" :href="row.attach_url" target="_blank">查看</el-link>
                <span v-else>—</span>
              </template>
            </el-table-column>
            <el-table-column label="审批" width="110" align="center">
              <template #default="{ row }">
                <el-tag v-if="row.reconcile_id" type="primary" size="small" effect="plain">已对账</el-tag>
                <el-tag v-else-if="row.approval_status === 'APPROVED'" type="success" size="small">已审批</el-tag>
                <!-- #211：驳回批次不是「待审批」，而且不算进累计实发；整行同时置灰（shipRowClass） -->
                <template v-else-if="row.approval_status === 'REJECTED'">
                  <el-tag type="danger" size="small" effect="plain">已驳回</el-tag>
                  <div class="ship-rejected-note">不计入累计实发</div>
                </template>
                <el-tag v-else type="warning" size="small">待审批</el-tag>
              </template>
            </el-table-column>
            <el-table-column v-if="canEdit" label="操作" class-name="doc-action-cell" width="110" align="center">
              <template #default="{ row }">
                <template v-if="!row.reconcile_id && row.approval_status !== 'APPROVED'">
                  <el-button link type="success" size="small" :loading="acting === `ship-ok:${row.id}`" :disabled="!!acting && acting !== `ship-ok:${row.id}`" @click="doApproveShipment(row, true)">通过</el-button>
                  <el-button v-if="row.approval_status !== 'REJECTED'" link type="danger" size="small" :loading="acting === `ship-no:${row.id}`" :disabled="!!acting && acting !== `ship-no:${row.id}`" @click="doApproveShipment(row, false)">驳回</el-button>
                </template>
                <span v-else>—</span>
              </template>
            </el-table-column>
          </el-table>
        </template>

        <!-- 发货对比（2026-08-08 King：「按数量发货的话，能否看到明细，就是按照订单分码分色，
             前面一列订单数 后面一列发货数这样对比？」）。合同行本身在分色/分码生成时就是拆开的，
             实发按批次物料行归到对应合同行；**没按行填报的批次归不到具体色码**，单列出来说明白，
             不能悄悄算成 0，那会让人以为某个色码一件没发。 -->
        <template v-if="shipCompare.rows.length">
          <h4 class="sec">发货对比（按色/码）</h4>
          <el-table :data="shipCompare.rows" size="small" border>
            <el-table-column type="index" label="#" width="44" />
            <el-table-column prop="item_name" label="品名" min-width="120" />
            <el-table-column label="颜色" width="100"><template #default="{ row }">{{ row.color || '—' }}</template></el-table-column>
            <el-table-column label="尺码" width="90"><template #default="{ row }">{{ row.size || '—' }}</template></el-table-column>
            <el-table-column label="订单数" width="96" align="right"><template #default="{ row }">{{ nfmt(row.ordered) }}</template></el-table-column>
            <el-table-column label="已发数" width="96" align="right"><template #default="{ row }">{{ nfmt(row.shipped) }}</template></el-table-column>
            <el-table-column label="差额" width="96" align="right">
              <template #default="{ row }">
                <span :class="row.diff > 0 ? 'text-warn' : (row.diff < 0 ? 'text-danger' : '')">{{ nfmt(row.diff) }}</span>
              </template>
            </el-table-column>
            <el-table-column label="进度" min-width="120">
              <template #default="{ row }">
                <el-progress :percentage="row.pct" :status="row.pct >= 100 ? 'success' : undefined" :stroke-width="10" />
              </template>
            </el-table-column>
          </el-table>
          <div class="cmp-tip">
            差额 = 订单数 − 已发数：正数为未发完，<span class="text-danger">负数为超发</span>；<b>已发数只计未驳回批次</b>。
            <template v-if="shipCompare.unassigned > 0">
              另有 <b>{{ nfmt(shipCompare.unassigned) }}</b> 来自 {{ shipCompare.unassignedBatches }} 个<b>未按物料行填报</b>的批次，
              无法归到具体色/码——需要精确对比的话，请供应商在门户发货时打开「按物料行填写实发数」。
            </template>
          </div>
        </template>

        <h4 class="sec">材料明细</h4>
        <el-table :data="detail.materials || []" size="small" border>
          <el-table-column type="index" label="#" width="44" />
          <el-table-column prop="item_name" label="材料名称" min-width="120" show-overflow-tooltip />
          <el-table-column prop="spec" label="规格" width="100" show-overflow-tooltip />
          <el-table-column prop="unit" label="单位" width="60" />
          <el-table-column label="单价" width="90" align="right"><template #default="{ row }">{{ fmtPrice(row.unit_price) }}</template></el-table-column>
          <el-table-column label="数量" width="90" align="right"><template #default="{ row }">{{ fmtQty(row.qty) }}</template></el-table-column>
          <el-table-column prop="qty_source" label="数量来源" width="110">
            <template #default="{ row }">
              <el-tag v-if="row.qty_source" size="small" :type="row.qty_source === '大货数' ? 'warning' : 'info'">{{ row.qty_source }}</el-tag>
              <span v-else>—</span>
            </template>
          </el-table-column>
          <el-table-column label="金额" width="100" align="right"><template #default="{ row }">{{ fmtMoney(row.amount) }}</template></el-table-column>
        </el-table>

        <h4 class="sec">门户流水 <el-tag v-if="detail.snapshot_json" size="small" type="success">已快照锁定</el-tag></h4>
        <el-timeline v-if="logs.length">
          <el-timeline-item v-for="l in logs" :key="l.id" :timestamp="fmtDateTime(l.created_at)" size="small">
            {{ actionLabel(l.action) }} · {{ l.operator }}（{{ l.operator_type === 'SUPPLIER' ? '供应商' : '内部' }}）
            <div v-if="l.remark" class="log-remark">
              <span v-if="remarkText(l.remark)">{{ remarkText(l.remark) }}</span>
              <el-link
                v-for="(url, index) in remarkAttachments(l.remark)" :key="url"
                type="primary"
                @click="preview?.open(url, '供应商发票')"
                :underline="false"
                style="margin-left: 6px;"
              >{{ index === 0 ? '查看发票附件' : '附件 ' + (index + 1) }}</el-link>
            </div>
          </el-timeline-item>
        </el-timeline>
        <el-empty v-else description="暂无门户流水" :image-size="60" />
      </template>
    </el-drawer>
    <FilePreviewDialog ref="preview" />
    <ContractRevisionDialog ref="revisionDialog" @done="onRevisionDone" />
  </div>
</template>

<script setup lang="ts">
import DialogHeading from '@/components/DialogHeading.vue';
import RowActions, { type RowAction } from '@/components/RowActions.vue';
import BusinessListNotice from '@/components/BusinessListNotice.vue';
import FilePreviewDialog from '@/components/FilePreviewDialog.vue';
import ContractRevisionDialog from './ContractRevisionDialog.vue';
import { useBusinessList } from '@/utils/useBusinessList';
import TableColumnScroll from '@/components/TableColumnScroll.vue';
import TableColumnConfig from '@/components/TableColumnConfig.vue';
import { useTableColumns } from '@/utils/tableColumns';
import CompanyTransferButton from '@/components/CompanyTransferButton.vue';
import CompanyAssignmentHistory from '@/components/CompanyAssignmentHistory.vue';
import { errToast } from '@/api';
import { ref, reactive, computed, nextTick, onMounted } from 'vue';
import { useListState, useColumnWidths } from '@/utils/listState';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Search, Plus, Download } from '@element-plus/icons-vue';
import { contractApi } from '@/api/contract';
import { factoryApi } from '@/api/factory';
import { printContract } from '@/utils/contractPrint';
import { exportContractExcel } from '@/utils/contractExcel';
import { exportAll } from '@/utils/exportAll';
import { fmtDateTime, fmtMoney, fmtPrice, fmtQty, todayStr } from '@/utils/format';
import { companyApi } from '@/api/company';
import { useAuthStore } from '@/stores/auth';
import { attachmentUrls, UserRole } from '@i9/types';
import { localDateStr, isPastDue, amountText } from './contractChecks';
import { shipCompare as compareShipments } from './shipCompare';

const authStore = useAuthStore();
const listCols = useTableColumns(
  'contracts.list',
  [
    { key: 'type', label: '类型' },
    { key: 'style_nos', label: '关联款号' },
    { key: 'total_amount', label: '合同金额' },
    { key: 'ratios', label: '定金/中期/尾款' },
    { key: 'account_period_days', label: '账期(天)' },
    { key: 'portal_status', label: '门户状态' },
    { key: 'created_by_name', label: '合同建单人' },
    { key: 'stamped_at', label: '盖章时间' },
  ],
  () => authStore.userId,
  () => { void nextTick(() => colTableRef.value?.doLayout?.()); },
);
const route = useRoute();
const router = useRouter();
const preview = ref<InstanceType<typeof FilePreviewDialog>>();
// 复制 / 补料的跳转放在脚本里、用 query 对象拼（2026-09-24 #154 YSM）：原来把
// `...&copy_from=` 直接写在模板的 @click 里，Vue 编译模板时把「&copy」当成 HTML 实体「©」，
// 地址变成 `parent_id=68©_from=68`——补料合同拿不到原合同（「补料合同必须指定原合同」），
// 列表「复制」也带不上源合同。7-09 起一直如此；编辑页的同名按钮写在脚本里，所以没坏。
function goCopy(row: any) {
  router.push({ path: '/contracts/new', query: { type: row.type, copy_from: String(row.id) } });
}
function goSupplement(row: any) {
  router.push({ path: '/contracts/new', query: { type: 'SUPPLEMENT', parent_id: String(row.id), copy_from: String(row.id) } });
}
const isAdmin = computed(() => authStore.hasRole(UserRole.ADMIN));
// #174（10-23 老板拍板「放开」）：业务也能删自己建的草稿合同（误点「生成合同」自己撤），管理员不限；与后端同一口径
const canDelete = (row: any) => isAdmin.value
  || (authStore.hasRole(UserRole.BUSINESS) && authStore.userId != null && Number(row.created_by) === authStore.userId);
const canEdit = computed(() => authStore.hasRole(UserRole.ADMIN) || authStore.hasRole(UserRole.BUSINESS));
const canReview = computed(() => authStore.hasRole(UserRole.ADMIN) || authStore.hasRole(UserRole.SUPERVISOR));

// 到期日逾期判断（今日>到期日 且未结束对账，对账付款串流程 D15）
// B099：按本地日历日比（到期日当天不算逾期）。原来 new Date('YYYY-MM-DD') 按 UTC 零点解析再和 new Date() 比，
// 北京时间早上 8:01 起当天到期的合同就标红「逾期」
function isOverdue(row: any): boolean {
  return isPastDue(row?.due_date, todayStr()) && row?.portal_status !== 'RECONCILED';
}
// 【筛选按「当前停在哪一步」精确匹配，不是「走过哪一步」】门户状态是条流水线：
// 草稿→已推送→已盖章→出货中→已对账→已完成。选「已盖章」只会列出**正停在**这一步的，
// 已经发货的那张虽然也盖过章，但不会出现——YSM 就是这么以为合同"不显示"的（#114）。
// 所以把待办阶段写进选项文案，让"当前状态"这层意思一眼可见。
const portalStatuses = [{ v: 'DRAFT', l: '草稿' }, { v: 'PUSHED', l: '已推送（待盖章）' }, { v: 'STAMPED', l: '已盖章（待发货）' }, { v: 'SHIPPING', l: '出货中' }, { v: 'RECONCILED', l: '已对账' }, { v: 'COMPLETED', l: '已完成' }];
const typeLabel = (t: string) => ({ MATERIAL: '材料合同', PROCESS: '加工合同', SUPPLEMENT: '补料合同' } as any)[t] ?? t;
const portalLabel = (s: string) => ({ DRAFT: '草稿', PUSHED: '已推送', STAMPED: '已盖章', SHIPPING: '出货中', RECONCILED: '已对账', COMPLETED: '已完成' } as any)[s] ?? s;
const portalTagType = (s: string): any => ({ DRAFT: 'info', PUSHED: 'warning', STAMPED: 'primary', SHIPPING: 'success', RECONCILED: 'success', COMPLETED: 'success' } as any)[s] ?? 'info';
const actionLabel = (a: string) => ({ PUSH: '推送门户', RECALL: '撤销推送', STAMP: '供应商盖章', PAPER_STAMP: '补传纸质盖章件', SHIP: '发货', SHIP_DONE: '发货完成', WITHDRAW_SHIP: '撤回发货批次', INVOICE: '上传发票', RECONCILE: '对账', REVISE_SUBMIT: '提交变更申请', REVISE: '明细/单价变更生效', REVISE_REJECT: '驳回变更申请', REVISE_CANCEL: '撤回变更申请' } as any)[a] ?? a;
// 门户流水备注：抽取 附件:<url> 作可点击链接，剩余文本正常展示
const remarkAttachments = (remark?: string) => attachmentUrls(remark?.match(/附件:(\S+)/)?.[1]);
const remarkText = (remark?: string): string => (remark ? remark.replace(/\s*·?\s*附件:\S+/, '').trim() : '');

const factories = ref<any[]>([]);
const query = reactive({ page: 1, size: 20, keyword: '', type: undefined as string | undefined, portal_status: undefined as string | undefined });
// 返回列表时筛选条件、页码、调过的列宽保持原样（#139/#140，见 utils/listState.ts）
useListState('contracts', { query });
const { tableRef: colTableRef, onHeaderDragend } = useColumnWidths('contracts');

const { list, total, loading, notice, load, retry } = useBusinessList(
  () => query,
  (params) => contractApi.list(params),
);
// 改了搜索条件要回第 1 页（B107 同类）：翻到第 3 页再搜，结果不足 3 页就是一张空表；翻页本身仍走 load
function search() { query.page = 1; load(); }
// 列头排序只在「本页即全部」时开放（B160，理由见模板注释）
const sortableLocal = computed(() => total.value <= list.value.length);
function reset() { query.keyword = ''; query.type = undefined; query.portal_status = undefined; query.page = 1; load(); }
async function loadRefs() {
  // 只拉工厂（列显示供应商名）；原来还顺带拉了前 100 条订单，页面上根本没用到（B102 同类）
  const fs: any = await factoryApi.select();
  factories.value = ((fs.data ?? fs) as any[]) ?? [];
}
// 行内状态动作的进行中标志（B110 同类）：同一时刻只跑一个，按钮 :loading
const acting = ref<string | null>(null);
async function runAction(key: string, fn: () => Promise<void>) {
  if (acting.value) return;
  acting.value = key;
  try { await fn(); } finally { acting.value = null; }
}
onMounted(() => {
  load();
  loadRefs();
  // query.open=合同ID 自动开详情弹框。站内已无处产生该链接（对账「来源合同」改跳
  // ContractEdit 的 :id 路由，见 ReconciliationListView.goContract），仅留作旧链接兼容。
  if (route.query.open) viewDetail({ id: Number(route.query.open) });
});

// detail
const detailVisible = ref(false);
const detail = ref<any>(null);

// 数字显示：去掉 decimal 带来的一串 0，整数就不显示小数
const nfmt = (v: any) => {
  const n = Number(v) || 0;
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
};

/**
 * 发货对比（按色/码）——2026-08-08 King 反馈。
 * 汇总口径（排除 REJECTED、按 material_id 归集、未按行填报单列）已抽到共享纯函数
 * ./shipCompare，编辑页「实发数量」列复用同一份逻辑，别在这里再写一份。
 * 只有一行且没有色/码时，这张表和上面的「发货核对」重复，不必再出（仅列表页这个展示取舍）。
 */
const shipCompare = computed(() => {
  const result = compareShipments(detail.value?.materials, detail.value?.shipments);
  const meaningful = result.rows.length > 1 || result.rows.some((r) => r.color || r.size);
  return { rows: meaningful ? result.rows : [], unassigned: result.unassigned, unassignedBatches: result.unassignedBatches };
});
/** #211：驳回批次整行置灰（真实 el-table 的 row-class-name；配合审批列「不计入累计实发」标注） */
function shipRowClass({ row }: { row: any }): string {
  return row?.approval_status === 'REJECTED' ? 'ship-rejected-row' : '';
}
const logs = ref<any[]>([]);
async function viewDetail(row: any) {
  const [d, l]: any = await Promise.all([contractApi.get(row.id), contractApi.getLogs(row.id)]);
  detail.value = d.data ?? d;
  logs.value = (l.data ?? l) ?? [];
  detailVisible.value = true;
}
async function doApprove(row: any) {
  await runAction(`approve:${row.id}`, async () => {
    try { await contractApi.approve(row.id); ElMessage.success('已审批，合同可推送'); load(); }
    catch (e: any) { errToast(e?.response?.data?.msg ?? '审批失败'); }
  });
}
// 发货批次审批（门户 B2：通过后供应商方可勾选该批次对账）
async function doApproveShipment(row: any, approve: boolean) {
  await runAction(`${approve ? 'ship-ok' : 'ship-no'}:${row.id}`, async () => {
    try {
      await contractApi.approveShipment(detail.value.id, row.id, approve);
      ElMessage.success(approve ? '批次已审批通过，供应商可对账' : '批次已驳回');
      await viewDetail({ id: detail.value.id });
    } catch (e: any) { errToast(e?.response?.data?.msg ?? '操作失败'); }
  });
}
async function printRow(row: any) {
  try {
    if (!factories.value.length) await loadRefs();
    const res: any = await contractApi.get(row.id);
    const detail = res.data ?? res;
    let factory = factories.value.find((f: any) => String(f.id) === String(detail.factory_id));
    if (detail.factory_id && detail.stamped_at && detail.stamp_mode !== 'PAPER' && !factory?.seal_url) {
      const fRes: any = await factoryApi.get(Number(detail.factory_id)).catch(() => null);
      if (fRes) factory = { ...(factory ?? {}), ...(fRes.data ?? fRes) };
    }
    const { data: company } = await companyApi.currentPrint();
    printContract(detail, factory, company);
  } catch (e: any) { errToast(e?.message ?? e?.response?.data?.msg ?? '打印失败'); }
}
// 导出 Excel(取详情含材料明细/发货批次;.xls)
async function exportRow(row: any) {
  try {
    const res: any = await contractApi.get(row.id);
    const detail = res.data ?? res;
    // 详情接口只回 factory_id 不回名字，不补的话导出件里是「工厂#12」
    await exportContractExcel({ ...detail, factory_name: factoryName(detail.factory_id) });
  } catch (e: any) { errToast(e?.response?.data?.msg ?? e?.message ?? '导出失败'); }
}
const picked = ref<any[]>([]);
const canPick = (row: any) => canEdit.value && row.portal_status === 'DRAFT'
  && row.approval_status !== 'PENDING' && row.approval_status !== 'REJECTED' && !!Number(row.factory_id)
  && !(row.factory_name || factoryName(row.factory_id)).includes('待定供应商');
function setPicked(rows: any[]) { picked.value = rows.filter(canPick); }
async function batchPush() {
  const rows = picked.value.filter(row => list.value.includes(row) && canPick(row));
  if (!rows.length || loading.value) return;
  await runAction('batch', async () => {
    const zero = rows.filter(row => !(Number(row.total_amount) > 0));
    const summary = rows.map(row => row.contract_no + '　' + (row.factory_name || factoryName(row.factory_id)) + '　' + (row.currency || 'CNY') + ' ' + Number(row.total_amount || 0).toFixed(2)).join('\n');
    try {
      await ElMessageBox.confirm((zero.length ? '以下合同金额为零，请核实后再推送 ' +
        zero.map(r => r.contract_no).join('、') + '\n' : '') + summary,
        '确认向供应商推送 ' + rows.length + ' 份合同？',
        { type: 'warning', customClass: 'batch-push-confirm', confirmButtonText: zero.length ? '仍要推送' : '确认推送', cancelButtonText: '取消' });
    } catch { return; }
    const failed: string[] = [];
    for (const row of rows) {
      try { await contractApi.push(row.id); }
      catch (e: any) { failed.push(row.contract_no + '　' + (e?.response?.data?.msg || '请刷新核对推送状态')); }
    }
    colTableRef.value?.clearSelection?.();
    picked.value = [];
    await load();
    if (failed.length) {
      await ElMessageBox.alert(failed.join('\n'), '成功 ' + (rows.length - failed.length) + ' 份，待核实 ' + failed.length + ' 份',
        { customClass: 'batch-push-confirm', type: 'warning' }).catch(() => {});
    } else ElMessage.success('已推送 ' + rows.length + ' 份合同');
  });
}

async function doPush(row: any) {
  await runAction(`push:${row.id}`, async () => {
    // B098：总价为 0 的合同推给供应商盖章前先确认——多半是货物明细单价没填
    if (!(Number(row.total_amount) > 0)) {
      try {
        await ElMessageBox.confirm(`合同 ${row.contract_no ?? ''} 总金额为 0（货物明细没填单价？），确定推送给供应商盖章？`, '总金额为 0', { type: 'warning', confirmButtonText: '仍要推送', cancelButtonText: '取消' });
      } catch { return; }
    }
    try { await contractApi.push(row.id); ElMessage.success('已推送至供应商门户'); load(); }
    catch (e: any) { errToast(e?.response?.data?.msg ?? '推送失败'); }
  });
}
async function doRecall(row: any) {
  await runAction(`recall:${row.id}`, async () => {
    try { await contractApi.recall(row.id); ElMessage.success('已撤销推送，合同回到草稿，可修改后重新推送'); load(); }
    catch (e: any) { errToast(e?.response?.data?.msg ?? '撤销失败'); }
  });
}
async function remove(id: number) {
  await runAction(`remove:${id}`, async () => {
    try { await contractApi.remove(id); ElMessage.success('删除成功'); load(); }
    catch (e: any) { errToast(e?.response?.data?.msg ?? '删除失败'); }
  });
}
// 导出：当前筛选下全量、逐页拉取（B152：原来只导当前一页，文件名却像全量；口径同客户/工厂列表的 exportAll）
const exporting = ref(false);
const EXPORT_COLS = [
  { key: 'contract_no', title: '合同编号' }, { key: 'type', title: '类型', format: (r: any) => typeLabel(r.type) },
  { key: 'total_amount', title: '金额' }, { key: 'currency', title: '币种' },
  { key: 'account_period_days', title: '账期' }, { key: 'portal_status', title: '门户状态', format: (r: any) => portalLabel(r.portal_status) },
];
async function exportCsv() {
  if (exporting.value) return;
  exporting.value = true;
  try {
    const n = await exportAll((p, sz) => contractApi.list({ ...query, page: p, size: sz }) as any, EXPORT_COLS, '合同');
    ElMessage.success(`已导出全部 ${n} 条`);
  } catch (e: any) { errToast(e?.response?.data?.msg ?? e?.message ?? '导出失败'); }
  finally { exporting.value = false; }
}

// 供应商/加工厂列显示（factories 引用已在 loadRefs 装载）
function factoryName(id: number): string {
  return factories.value.find((f: any) => Number(f.id) === Number(id))?.name ?? (id ? `工厂#${id}` : '—');
}

const revisionDialog = ref<InstanceType<typeof ContractRevisionDialog> | null>(null);
async function onRevisionDone() {
  await load();
  if (detailVisible.value && detail.value?.id) await viewDetail(detail.value);
}

function contractActions(row: any): RowAction[] {
  const draft = row.portal_status === 'DRAFT';
  const canRevise = canEdit.value && ['STAMPED', 'SHIPPING', 'RECONCILED'].includes(row.portal_status) && row.status !== 'CANCELLED' && !row.pending_revision_id;
  return [
    { label: draft && canEdit.value ? '编辑' : '查看', run: () => router.push(`/contracts/${row.id}/edit`) },
    { label: '详情', run: () => viewDetail(row) },
    { label: '审批变更', hidden: !row.pending_revision_id || !canReview.value, run: () => revisionDialog.value?.openReview(Number(row.id)) },
    { label: '审批', hidden: row.approval_status !== 'PENDING' || !canReview.value, loading: acting.value === `approve:${row.id}`, run: () => doApprove(row) },
    { label: '推送门户', hidden: !draft || !canEdit.value, loading: acting.value === `push:${row.id}`, run: () => doPush(row) },
    { label: '变更明细/单价', hidden: !canRevise, run: () => revisionDialog.value?.openSubmit(Number(row.id)) },
    { label: '补料', hidden: !canEdit.value || row.type !== 'MATERIAL', run: () => goSupplement(row) },
    { label: '复制', hidden: !canEdit.value, run: () => goCopy(row) },
    { label: 'PDF', run: () => printRow(row) },
    { label: '导出Excel', run: () => exportRow(row) },
    { label: '撤销推送', hidden: row.portal_status !== 'PUSHED' || !canEdit.value, loading: acting.value === `recall:${row.id}`, confirm: '撤销后合同回到草稿，可修改后重新推送。确认撤销？', run: () => doRecall(row) },
    { label: '删除', danger: true, hidden: !draft || !canDelete(row), loading: acting.value === `remove:${row.id}`, confirm: '确认删除？', run: () => remove(row.id) },
  ];
}
</script>

<style scoped>
.cmp-tip { font-size: 12px; color: var(--el-text-color-secondary); line-height: 1.7; margin-top: 6px; }
.text-warn { color: var(--el-color-warning); }
/* #211：发货批次的驳回行整行弱化（行内单元格在 el-table 内部，需 :deep 穿透 scoped） */
:deep(.el-table .ship-rejected-row td.el-table__cell) { color: var(--el-text-color-placeholder); background: var(--el-fill-color-lighter); }
.ship-rejected-note { margin-top: 2px; font-size: 11px; line-height: 1.4; color: var(--el-color-danger); }
.ship-tip { margin: -4px 0 8px; font-size: 12px; line-height: 1.7; color: var(--el-text-color-secondary); }

.list-page { padding: 16px; display: flex; flex-direction: column; gap: 12px; }
.toolbar-card, .table-card { background: var(--el-bg-color); border: 1px solid var(--el-border-color-light); border-radius: 6px; padding: 12px 14px; }
.toolbar { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
.tools-left, .tools-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.footer { display: flex; justify-content: space-between; align-items: center; margin-top: 12px; }
.sel-info { font-size: 14px; color: var(--el-text-color-secondary); }
.tip { margin-top: 8px; font-size: 13px; color: var(--el-text-color-secondary); }
.item-row { margin-bottom: 8px; }
.ratio-hint { font-size: 13px; color: #3E8E7E; margin: 4px 0 10px; }
.ratio-hint.bad { color: #C04042; font-weight: 600; }
.muted { font-size: 13px; color: var(--el-text-color-secondary); font-weight: 400; }
.sec { margin: 16px 0 8px; color: #1E3A5F; }
.log-remark { margin-top: 4px; font-size: 13px; color: var(--el-text-color-secondary); }
:global(.batch-push-confirm .el-message-box__message) { white-space: pre-line; max-height: 48vh; overflow: auto; }
</style>
