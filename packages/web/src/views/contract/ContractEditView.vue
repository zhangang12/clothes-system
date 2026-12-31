<template>
  <div class="edit-page" v-loading="loading">
    <!-- 工具栏：标题 + 状态 + 门户进度 + 操作按钮（设计稿 04 v1.3 编辑页顶栏） -->
    <div class="toolbar-card">
      <div class="head-row">
        <div class="head-left">
          <el-button link @click="goBack">← 返回列表</el-button>
          <span class="page-title">{{ pageTitle }}</span>
          <DocumentSectionMenu />
          <el-tag size="small" :type="portalTagType(form.portal_status)">{{ portalLabel(form.portal_status) }}</el-tag>
          <el-tag v-if="form.approval_status === 'PENDING'" type="warning" size="small">待审批</el-tag>
        </div>
        <div class="head-right">
          <CompanyTransferButton v-if="contractId && transferSource" kind="contract" :source="transferSource" :has-unsaved-changes="draft.isDirty" />
          <el-button v-if="editable" type="primary" :loading="saving" @click="save">保存</el-button>
          <el-button v-if="!editable && contractId && canEdit" :loading="saving" @click="saveRemarkOnly">保存备注</el-button>
          <el-button v-if="canReviseContract" type="primary" plain @click="revisionDialog?.openSubmit(contractId!)">变更明细/单价</el-button>
          <el-button v-if="pendingRevision && canApproveRevision" type="warning" @click="revisionDialog?.openReview(contractId!)">审批变更</el-button>
          <el-button v-else-if="pendingRevision && canCancelRevision" type="warning" plain @click="revisionDialog?.openReview(contractId!)">查看待审变更</el-button>
          <el-button v-if="editable" @click="openImportDialog">选订单款号带入</el-button>
          <el-button v-if="contractId && form.portal_status === 'DRAFT' && canEdit" type="warning" plain :loading="pushing" @click="doPush">
            {{ isProcess ? '推送工厂' : '推送供应商' }}
          </el-button>
          <el-button v-if="contractId" @click="doPrint">生成 PDF</el-button>
          <el-button v-if="contractId" @click="exportExcel">导出Excel</el-button>
          <el-button v-if="contractId && form.type === 'MATERIAL' && canEdit" plain @click="goSupplement">补料</el-button>
          <el-button v-if="contractId && canEdit" plain @click="goCopy">复制</el-button>
        </div>
      </div>
      <!-- 门户进度：待推送 ▸ 待盖章 ▸ 待发货 ▸ 待对账 ▸ 待开票（设计稿 E1） -->
      <el-steps :active="portalStep" finish-status="success" simple class="portal-steps">
        <el-step title="待推送" /><el-step title="待盖章" /><el-step title="待发货" /><el-step title="待对账" /><el-step title="待开票" />
      </el-steps>
      <el-alert v-if="!editable && (contractId || !canEdit)" type="warning" :closable="false" show-icon :title="lockHint" />
      <el-alert v-if="pendingRevision" type="warning" :closable="false" show-icon style="margin-top:8px">
        <template #title>
          <span>本合同有一笔明细/单价变更待主管审批（原总额 {{ Number(pendingRevision.details?.old_total ?? 0).toFixed(2) }} → 拟变更为 {{ Number(pendingRevision.details?.new_total ?? 0).toFixed(2) }}，提交人：{{ pendingRevision.actor_name || '—' }}，原因：{{ pendingRevision.reason }}）</span>
          <el-button v-if="canApproveRevision" type="primary" link size="small" style="margin-left:8px" @click="revisionDialog?.openReview(contractId!)">去审批</el-button>
          <el-button v-else-if="canCancelRevision" type="primary" link size="small" style="margin-left:8px" @click="revisionDialog?.openReview(contractId!)">查看 / 撤回</el-button>
        </template>
      </el-alert>
    </div>

    <!-- 关联单据快速跳转:上游 订单/报价单/母合同、下游 对账单。各 chip 随反查数据到达陆续出现(不用 loading:
         有 loading 时组件会把已拿到的 chip 一并藏起来),报价单须经订单中转故最晚到。 -->
    <DocLinks :links="docLinks" />

    <RuleHint>合同分材料/加工两类,甲乙丙方按类型区分;<b>推送或盖章后关键字段锁定、仅备注可改</b>(需改先撤销推送回草稿);定金+中期+尾款须=100%;<b>发货地址＝该款加工厂地址</b>(材料从供应商直发加工厂;<b>该订单还没建加工合同时填不出来</b>,建好后自动补上,也可手填);<b>担保人身份证等敏感附件加密存储、限授权可见</b>。</RuleHint>
    <!-- ▣ 合同基础信息 -->
    <div class="section-card">
      <h3 class="sec-title" tabindex="-1" data-document-section="合同基础信息">▣ 合同基础信息 <span class="sec-sub">{{ isProcess ? '受托方(加工厂) / 委托方(本司)' : '含甲方(供方) / 乙方(需方) / 丙方(担保)' }}</span></h3>
      <el-form :model="form" label-width="130px" :disabled="!editable">
        <el-row :gutter="16">
          <el-col :span="8"><el-form-item label="合同编号"><el-input :model-value="form.contract_no || '（保存后自动生成）'" disabled /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="合同类型"><el-input :model-value="typeLabel(form.type)" disabled /></el-form-item></el-col>
          <el-col :span="8">
            <!-- 材料合同可以不关联订单（挂卡/销样面料本来就没订单，2026-08-11 King #75）；
                 加工/补料合同仍然必填，后端也会挡 -->
            <el-form-item label="关联订单" :required="!isMaterial">
              <!-- 远程搜索（B096）：订单已超 100 张，「拉前 100 条 + 本地过滤」的老订单永远搜不到，口径见 utils/remoteOptions.ts -->
              <el-select
                v-model="form.order_id" filterable remote reserve-keyword clearable
                :remote-method="searchOrders" :loading="orderSearching"
                :placeholder="isMaterial ? '输入订单号 / 款号搜索；挂卡/销样等无订单采购可留空' : '输入订单号 / 款号搜索'"
                style="width:100%" :disabled="!!contractId || isSupplement" @change="onOrderChange"
              >
                <el-option v-for="o in orders" :key="o.id" :label="`${o.order_no} · ${o.style_no || ''}`" :value="o.id" />
              </el-select>
              <div v-if="isMaterial && !form.order_id && !contractId" class="no-order-tip">
                未关联订单：明细需手工填写，不会从订单带料
              </div>
            </el-form-item>
          </el-col>
          <el-col v-if="contractId" :span="8"><el-form-item label="建单人"><el-input :model-value="creatorName || '—'" disabled /></el-form-item></el-col>
          <el-col :span="8"><el-form-item :label="isProcess ? '签订地址' : '签约地点'"><el-input v-model="form.sign_place" placeholder="默认本司地址" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item :label="isProcess ? '签订日期' : '签约日期'"><el-date-picker v-model="form.sign_date" type="date" value-format="YYYY-MM-DD" style="width:100%" /></el-form-item></el-col>
          <el-col :span="8">
            <el-form-item :label="isProcess ? '受托方(加工厂)' : '甲方(供方)'" required>
              <el-select v-model="form.factory_id" filterable :placeholder="isProcess ? '从工厂资料选加工厂' : '从工厂资料选供应商'" style="width:100%">
                <el-option v-for="f in filteredFactories" :key="f.id" :label="`${f.factory_no} · ${f.name}`" :value="f.id" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="8"><el-form-item :label="isProcess ? '受托方地址' : '甲方住所'"><el-input :model-value="selectedFactory?.address || '—'" disabled /></el-form-item></el-col>
          <el-col :span="8"><el-form-item :label="isProcess ? '受托方代表/电话' : '甲方代表/电话'"><el-input :model-value="factoryContact" disabled /></el-form-item></el-col>
          <el-col :span="8">
            <el-form-item :label="isProcess ? '委托方(本司)' : '乙方(需方)'">
              <el-input :model-value="currentCompany?.name" readonly aria-label="合同所属公司" />
            </el-form-item>
          </el-col>
          <el-col :span="8"><el-form-item :label="isProcess ? '委托方代表' : '乙方代表'"><el-input v-model="form.company_rep" placeholder="默认当前业务（登录人），可改" /></el-form-item></el-col>
          <el-col v-if="isProcess" :span="8"><el-form-item label="交货期限"><el-date-picker v-model="form.delivery_deadline" type="date" value-format="YYYY-MM-DD" style="width:100%" placeholder="默认=订单交期−10天" /></el-form-item></el-col>
          <el-col v-else :span="8"><el-form-item label="发货地址"><el-input v-model="form.ship_to_address" placeholder="留空＝保存时自动带该款加工厂地址（需先建加工合同）；也可手填" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="担保人(丙方)"><el-input v-model="form.guarantor" placeholder="个人担保方，一般留空" /></el-form-item></el-col>
          <el-col :span="8">
            <el-form-item label="担保人身份证照片">
              <div class="photo-cell">
                <el-image v-if="guarantorPhotoView" :src="guarantorPhotoView" :preview-src-list="[guarantorPhotoView]" fit="cover" class="thumb" />
                <el-upload :show-file-list="false" :http-request="(o: any) => uploadTo(o, (url) => (form.guarantor_id_photo = url), true)" accept="image/*" :disabled="!editable">
                  <el-button size="small" plain>{{ form.guarantor_id_photo ? '重新上传' : '点选上传(选填)' }}</el-button>
                </el-upload>
                <el-button v-if="editable && form.guarantor_id_photo" size="small" link type="danger" @click="form.guarantor_id_photo = ''">清除</el-button>
              </div>
            </el-form-item>
          </el-col>
          <el-col :span="6">
            <el-form-item>
              <template #label>
                币种
                <el-tooltip placement="top"
                  content="材料/加工合同是对国内供应商的采购合同，一律人民币（CNY）；订单上的外销币种是对外销售用的，两者不是一回事，不要跟着订单选。下方单价/总价列头标的就是人民币。">
                  <el-icon style="margin-left:2px;vertical-align:-2px"><InfoFilled /></el-icon>
                </el-tooltip>
              </template>
              <el-select v-model="form.currency" style="width:100%"><el-option label="CNY" value="CNY" /><el-option label="USD" value="USD" /></el-select>
            </el-form-item>
          </el-col>
          <!-- 【#123】1/4 栅格 + 130px 标签，再带左右加减按钮，输入区只剩一两个字符宽（业务截图：中期% 只看得见一个字符）——去掉按钮 -->
          <el-col :span="6"><el-form-item label="定金%"><el-input-number v-model="form.deposit_ratio" :min="0" :max="100" :precision="2" :controls="false" style="width:100%" /></el-form-item></el-col>
          <el-col :span="6"><el-form-item label="中期%"><el-input-number v-model="form.mid_ratio" :min="0" :max="100" :precision="2" :controls="false" style="width:100%" /></el-form-item></el-col>
          <el-col :span="6"><el-form-item label="尾款%"><el-input-number v-model="form.final_ratio" :min="0" :max="100" :precision="2" :controls="false" style="width:100%" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="账期(天)"><el-input-number v-model="form.account_period_days" :min="0" :controls="false" style="width:100%" /></el-form-item></el-col>
          <el-col :span="8">
            <el-form-item>
              <template #label>
                最后发货日
                <el-tooltip content="整单出货截止日（成衣/货物最迟出厂日期）；与每行「交货期限」是两个字段：交货期限=该行材料应交日期（默认订单交期−45天，通常更早）" placement="top">
                  <el-icon style="margin-left:2px;vertical-align:-2px"><InfoFilled /></el-icon>
                </el-tooltip>
              </template>
              <el-date-picker v-model="form.last_ship_date" type="date" value-format="YYYY-MM-DD" style="width:100%" />
            </el-form-item>
          </el-col>
          <!-- 备注不随状态锁（推送后仍可改），但要随权限锁（B023） -->
          <el-col :span="8"><el-form-item label="备注"><el-input v-model="form.remark" :disabled="!canEdit" /></el-form-item></el-col>
        </el-row>
        <div class="ratio-hint" :class="{ bad: ratioSum !== 100 }">定金+中期+尾款 = {{ ratioSum }}%（须=100%）</div>
      </el-form>
    </div>

    <!-- ▣ 关联款号（多选，D2） -->
    <div class="section-card">
      <h3 class="sec-title" tabindex="-1" data-document-section="关联款号">▣ 关联款号（多选） <span class="sec-sub">{{ form.order_id ? `同一订单内多选款号，带出对应${isProcess ? '款式' : '材料'}` : '未关联订单：款号可留空（挂卡/销样面料无款号），也可手工添加' }}</span></h3>
      <div class="style-tags">
        <el-tag v-for="s in styleNoList" :key="s" closable :disable-transitions="true" @close="removeStyleNo(s)" class="style-tag">☑ {{ s }}</el-tag>
        <el-input v-if="styleInputVisible" ref="styleInputRef" v-model="styleInputValue" size="small" style="width:160px" @keyup.enter="confirmStyleNo" @blur="confirmStyleNo" />
        <el-button v-else-if="editable" size="small" @click="showStyleInput">＋ 添加款号…</el-button>
      </div>
    </div>

    <!-- ▣ 货物明细 -->
    <div class="section-card">
      <h3 class="sec-title" tabindex="-1" data-document-section="货物明细">▣ 货物明细
        <span class="sec-sub">{{ isProcess ? '款式/数量/交期，填单价算总价' : '按分色/分码出表 · 数量取订单采购量(含损耗) · 交货期限默认该款交期−45天' }}</span>
      </h3>
      <!-- #217 YSM：补料合同 = 复制原合同明细、各行数量默认 0；0 数量行代表「这次不补」，不是错误 -->
      <el-alert v-if="isSupplement" class="supplement-tip" type="info" :closable="false" show-icon
        title="只需填写本次要补的数量，不补的行留 0 即可，保存会自动清理" />
      <div v-if="editable" class="line-btns">
        <el-button size="small" @click="addLine">＋ 添加行</el-button>
        <el-button size="small" :disabled="!selectedLines.length" @click="removeSelectedLines">— 删除</el-button>
        <!-- #217：补料合同一键清理「这次不补」的 0 数量行，角标=可清理行数 -->
        <el-badge v-if="isSupplement" :value="zeroQtyRows.length" :hidden="!zeroQtyRows.length" type="warning" class="zero-qty-badge">
          <el-button size="small" :disabled="!zeroQtyRows.length" @click="hitCleanZeroQtyLines">清理 0 数量行</el-button>
        </el-badge>
        <el-tooltip placement="top" content="把勾中的行原样再来一份，插在它自己下面">
          <el-button size="small" :disabled="!selectedLines.length" @click="copySelectedLines">⧉ 复制选中</el-button>
        </el-tooltip>
        <!-- #156（2026-09-24 YSM：「这交期能批量填吗」）：勾了行只填勾中的，一行没勾就填全部 -->
        <el-popover v-model:visible="bulkDateVisible" trigger="click" placement="bottom-start" :width="260">
          <template #reference>
            <el-button size="small">批量设交期</el-button>
          </template>
          <div class="bulk-date">
            <el-date-picker v-model="bulkDate" type="date" value-format="YYYY-MM-DD" size="small" style="width:100%" placeholder="选一个交期" />
            <div class="bulk-date-hint">{{ selectedLines.length ? `填到勾中的 ${selectedLines.length} 行` : `没勾行：填到全部 ${form.materials.length} 行` }}</div>
            <el-button size="small" type="primary" :disabled="!bulkDate || !form.materials.length" @click="applyBulkDate">应用</el-button>
          </div>
        </el-popover>
        <el-button size="small" type="primary" plain @click="openImportDialog">从订单带入</el-button>
      </div>
      <div class="table-bar">
        <div class="table-bar-left">
          <MaterialRowFinder :rows="form.materials" :table="materialLookupTable" name-key="item_name" detail-key="style_no" placeholder="搜索品名或款号" />
        </div>
        <TableColumnScroll :table="materialLookupTable" />
        <TableColumnConfig :state="goodsCols" note="按账号保存，隐藏列不影响合同保存与导出。" />
      </div>
      <el-table :data="form.materials" ref="materialLookupTable" border size="small" v-keynav :row-class-name="goodsRowClass" @selection-change="(v: any[]) => (selectedLines = v)">
        <el-table-column v-if="editable" type="selection" width="40" fixed="left" />
        <el-table-column type="index" label="#" width="44" fixed="left" />
        <template v-if="!isProcess">
          <el-table-column v-if="goodsCols.isVisible('style_no')" label="款号" width="120"><template #default="{ row }"><el-input v-model="row.style_no" size="small" :disabled="!editable" /></template></el-table-column>
          <el-table-column label="品名" min-width="140" fixed="left"><template #default="{ row }"><el-input v-model="row.item_name" size="small" :disabled="!editable" /></template></el-table-column>
          <el-table-column v-if="goodsCols.isVisible('spec')" label="规格" min-width="110"><template #default="{ row }"><el-input v-model="row.spec" size="small" :disabled="!editable" /></template></el-table-column>
          <el-table-column v-if="goodsCols.isVisible('color')" label="颜色" width="90"><template #default="{ row }"><el-input v-model="row.color" size="small" :disabled="!editable" /></template></el-table-column>
          <el-table-column v-if="goodsCols.isVisible('size')" label="尺码/码" width="84"><template #default="{ row }"><el-input v-model="row.size" size="small" placeholder="—" :disabled="!editable" /></template></el-table-column>
        </template>
        <template v-else>
          <el-table-column label="货号" width="130"><template #default="{ row }"><el-input v-model="row.style_no" size="small" :disabled="!editable" /></template></el-table-column>
          <el-table-column label="品名及规格" min-width="160"><template #default="{ row }"><el-input v-model="row.item_name" size="small" :disabled="!editable" /></template></el-table-column>
        </template>
        <el-table-column v-if="goodsCols.isVisible('unit')" label="单位" width="92">
          <template #default="{ row }">
            <el-select v-model="row.unit" size="small" filterable allow-create default-first-option placeholder="选或输" style="width:100%" :disabled="!editable">
              <el-option v-for="u in UNIT_OPTIONS" :key="u" :label="u" :value="u" />
            </el-select>
          </template>
        </el-table-column>
        <el-table-column label="数量" width="110">
          <template #default="{ row }">
            <el-tooltip :content="`数量来源：${row.qty_source || '手填'}（可微调、不回写订单）`" placement="top">
              <el-input-number v-model="row.qty" :min="0" :precision="2" size="small" :controls="false" style="width:100%" :disabled="!editable" />
            </el-tooltip>
          </template>
        </el-table-column>
        <!-- 需求 1（2026-12-09）：只读「实发数量」列，插在「数量」与「单价」之间。
             数据来自发货批次按 material_id 归集（跳过驳回批次）；**绝不改写合同原数量/总价**，
             超发只在数字旁标 +差额，合同额仍以 contract.total_amount 为准。 -->
        <el-table-column v-if="showShippedColumn" label="实发数量" width="120" align="right">
          <template #default="{ row }">
            <span class="shipped-qty">{{ fmtQty(shippedQtyOf(row)) }}</span>
            <span v-if="overShippedQtyOf(row) > 0" class="shipped-over" :title="`已超发 ${fmtQty(overShippedQtyOf(row))}`">+{{ fmtQty(overShippedQtyOf(row)) }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="isProcess ? '加工单价(RMB)' : '单价(元)'" width="150">
          <template #default="{ row }">
            <div style="display:flex;align-items:center;gap:2px">
              <el-input-number v-model="row.unit_price" :min="0" :precision="4" size="small" :controls="false" style="flex:1" :disabled="!editable" />
              <el-tooltip content="取历史同款价(最近合同,P3#41)" placement="top">
                <el-button v-if="editable" link size="small" @click="fetchPriceHint(row)">历史价</el-button>
              </el-tooltip>
            </div>
          </template>
        </el-table-column>
        <el-table-column :label="isProcess ? '总价(RMB)' : '小计(元)'" width="110" align="right">
          <template #default="{ row }">{{ lineAmount(row) }}</template>
        </el-table-column>
        <template v-if="!isProcess">
          <!-- 拉链三件套：订单带入的快照，供应商合同按真实版式要各自成列（2026-08-08）-->
          <el-table-column v-if="goodsCols.isVisible('puller')" label="拉头" width="88"><template #default="{ row }"><el-input v-model="row.puller" size="small" :disabled="!editable" /></template></el-table-column>
          <el-table-column v-if="goodsCols.isVisible('zipper_teeth')" label="拉齿" width="88"><template #default="{ row }"><el-input v-model="row.zipper_teeth" size="small" :disabled="!editable" /></template></el-table-column>
          <el-table-column v-if="goodsCols.isVisible('code_band')" label="码带" width="88"><template #default="{ row }"><el-input v-model="row.code_band" size="small" :disabled="!editable" /></template></el-table-column>
        </template>
        <el-table-column v-if="goodsCols.isVisible('delivery_date')" :label="isProcess ? '交期' : '交货期限'" width="140">
          <template #default="{ row }"><el-date-picker v-model="row.delivery_date" type="date" value-format="YYYY-MM-DD" size="small" style="width:100%" :disabled="!editable" /></template>
        </el-table-column>
        <el-table-column v-if="!isProcess && goodsCols.isVisible('photo')" label="照片" width="96">
          <template #default="{ row }">
            <div class="photo-cell">
              <!-- lazy：材料明细一页几十行，不加的话进页面就并发拉几十张原图（单张最大 1.9MB） -->
                <el-image v-if="row.photo_url" :src="row.photo_url" :preview-src-list="[row.photo_url]" fit="cover" class="thumb-sm" lazy />
              <el-upload v-if="editable" :show-file-list="false" :http-request="(o: any) => uploadTo(o, (url) => (row.photo_url = url))" accept="image/*">
                <el-button size="small" link>上传</el-button>
              </el-upload>
              <!-- #125 YSM：只有上传没有删除，传错了只能覆盖 -->
              <el-button v-if="editable && row.photo_url" size="small" link type="danger" title="移除照片" @click="row.photo_url = ''">✕</el-button>
            </div>
          </template>
        </el-table-column>
        <el-table-column v-if="editable" label="操作" class-name="doc-action-cell" width="96" fixed="right">
          <template #default="{ $index }">
            <el-tooltip content="复制这一行，插到下面（同款不同色只改一两个字）" placement="top">
              <el-button link size="small" @click="copyLine($index)">复制</el-button>
            </el-tooltip>
            <el-tooltip content="在这一行上面插一个空行（漏填的那行补在这儿）" placement="top">
              <el-button link size="small" @click="insertLine($index)">插入</el-button>
            </el-tooltip>
          </template>
        </el-table-column>
      </el-table>
      <!-- 部分批次没按物料行填报（或行合计小于批次总量）时，差额归不到具体色/码，当面说清 -->
      <div v-if="showShippedColumn && shippedUnassigned > 0" class="shipped-unassigned-tip">
        有 {{ fmtQty(shippedUnassigned) }} 件未按物料行填报，无法归到具体色/码。
      </div>
      <div class="totals-row">
        <span v-if="isProcess">合计数量：<b>{{ totalQty }}</b>　</span>
        总价合计：<b class="grand">{{ form.currency }} {{ totalAmount.toFixed(2) }}</b>
        <!-- 需求 1：只读「实发核算金额」= Σ(实发数量 × 合同单价)；合同总价仍是上面的合同原额 -->
        <span v-if="hasActiveShipments" class="shipped-total">
          　实发核算金额：<b>{{ form.currency }} {{ shippedTotalAmount.toFixed(2) }}</b>
          <span v-if="shippedUnassigned > 0" class="shipped-total-note">（存在未按物料行填报的批次，以对账单金额为准）</span>
        </span>
      </div>
    </div>

    <!-- ▣ 历次明细/单价变更记录 -->
    <div v-if="revisions.length" class="section-card">
      <h3 class="sec-title" tabindex="-1" data-document-section="变更记录">▣ 合同明细与单价变更记录
        <span class="sec-sub">已生效变更将同步反映在合同明细、打印件、供应商门户及翻单历史单价提示中</span>
      </h3>
      <el-table :data="revisions" border size="small">
        <el-table-column label="状态" width="96" align="center">
          <template #default="{ row }">
            <el-tag v-if="row.state === 'APPLIED'" size="small" type="success">已生效</el-tag>
            <el-tag v-else-if="row.state === 'PENDING'" size="small" type="warning">待审批</el-tag>
            <el-tag v-else-if="row.state === 'REJECTED'" size="small" type="danger">已驳回</el-tag>
            <el-tag v-else size="small" type="info">已撤回</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="总额变化" width="180">
          <template #default="{ row }">
            <span v-if="row.details?.old_total == null || row.details?.new_total == null">—</span>
            <span v-else>{{ Number(row.details.old_total).toFixed(2) }} → <b>{{ Number(row.details.new_total).toFixed(2) }}</b></span>
          </template>
        </el-table-column>
        <el-table-column prop="reason" label="变更原因" min-width="180" show-overflow-tooltip />
        <el-table-column label="变更明细摘要" min-width="220">
          <template #default="{ row }">{{ formatRevisionSummary(row) }}</template>
        </el-table-column>
        <el-table-column label="提交 / 审批" min-width="170">
          <template #default="{ row }">
            <div>提交：{{ row.actor_name || '—' }}（{{ fmtDateTime(row.created_at) }}）</div>
            <div v-if="row.reviewed_at">处理：{{ row.reviewer_name || '—' }}（{{ fmtDateTime(row.reviewed_at) }}）{{ row.review_remark ? ' · ' + row.review_remark : '' }}</div>
          </template>
        </el-table-column>
        <el-table-column v-if="pendingRevision" label="操作" width="92" align="center">
          <template #default="{ row }">
            <el-button v-if="row.state === 'PENDING' && (canApproveRevision || canCancelRevision)" link type="primary" size="small" @click="revisionDialog?.openReview(contractId!)">
              {{ canApproveRevision ? '审批' : '查看/撤回' }}
            </el-button>
            <span v-else>—</span>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <!-- ▣ 价格包含项（加工合同，设计稿 D4） -->
    <div v-if="isProcess" class="section-card">
      <h3 class="sec-title" tabindex="-1" data-document-section="价格包含项">▣ 价格包含项（勾选） <span class="sec-sub">取自真实加工合同「以上价格包含…」写法；仅汇入 PDF 文字不改金额</span></h3>
      <el-checkbox-group v-model="form.price_includes" :disabled="!editable">
        <el-checkbox v-for="p in PRICE_INCLUDE_OPTIONS" :key="p" :value="p" :label="p" />
      </el-checkbox-group>
      <div class="price-extra">
        <span class="excl">☒ 胶袋（默认不含）</span>
        <span>增值税 <el-input-number v-model="form.vat_rate" :min="0" :max="100" :precision="2" size="small" :controls="false" style="width:80px" :disabled="!editable" /> %（含，不另计）</span>
        <el-input v-model="form.price_other" placeholder="其他（手填补充包含/不含说明）" style="width:320px" size="small" :disabled="!editable" />
      </div>
    </div>

    <!-- ▣ 合同条款（模板 · 可配置填空，设计稿 D3） -->
    <div class="section-card">
      <h3 class="sec-title" tabindex="-1" data-document-section="合同条款">▣ 合同条款（模板 · 可配置） <span class="sec-sub">基础模板大部分固定，填空处可改；保存后随合同归档</span></h3>
      <div v-for="t in termDefs" :key="t.key" class="term-row">
        <div class="term-label">{{ t.label }} <el-tag v-if="t.critical" type="danger" size="small" effect="plain">关键</el-tag><el-tag v-else size="small" effect="plain" type="info">模板</el-tag></div>
        <el-input v-model="terms[t.key]" type="textarea" autosize :disabled="!editable" />
      </div>
      <div v-if="form.guarantor" class="term-row">
        <div class="term-label">丙方担保条款 <el-tag type="warning" size="small" effect="plain">自动</el-tag></div>
        <div class="term-auto">已填担保人「{{ form.guarantor }}」——生成 PDF 时自动插入丙方连带责任担保条款（设计稿 D7）。</div>
      </div>
    </div>

    <!-- ▣ 落款 · 盖章（#contract-stamp：单票核对「去补盖章件」定位到这里） -->
    <div id="contract-stamp" class="section-card">
      <h3 class="sec-title" tabindex="-1" data-document-section="落款 · 盖章">▣ 落款 · 盖章 <span class="sec-sub">电子章自动贴 PDF 落款（业务诉求）；也可上传纸质盖章合同照片</span></h3>
      <el-descriptions :column="2" border size="small">
        <el-descriptions-item :label="isProcess ? '受托方代表' : '甲方代表'">{{ selectedFactory?.contact_name || '—' }}</el-descriptions-item>
        <el-descriptions-item :label="isProcess ? '委托方代表' : '乙方代表'">{{ form.company_rep || '—' }}</el-descriptions-item>
        <el-descriptions-item label="签约时间">{{ form.sign_date || '—' }}</el-descriptions-item>
        <el-descriptions-item label="盖章方式">① 电子章(自动贴PDF落款)　② 上传纸质盖章合同照片</el-descriptions-item>
        <!-- 签章状态（2026-12-09 单票核对闭环）：电子章 / 纸质盖章件 / 尚未签章，一眼看清缺什么 -->
        <el-descriptions-item :label="isProcess ? '受托方签章' : '甲方签章'" :span="2">
          <div class="stamp-state">
            <template v-if="stampedElectronic">
              <el-tag type="success" size="small">已盖电子章</el-tag>
              <span v-if="form.stamped_by_supplier">签章人 {{ form.stamped_by_supplier }}</span>
              <span v-if="form.stamped_at">{{ fmtDateTime(form.stamped_at) }}</span>
              <el-tag v-if="Number(form.revised) === 1" type="danger" size="small">改版待重签</el-tag>
            </template>
            <template v-else-if="stampedPaper">
              <el-tag type="success" size="small">已有纸质盖章件</el-tag>
              <span v-if="form.stamped_by_supplier">补录人 {{ form.stamped_by_supplier }}</span>
              <span v-if="form.stamped_at">{{ fmtDateTime(form.stamped_at) }}</span>
              <el-tag v-if="Number(form.revised) === 1" type="danger" size="small">改版待重签</el-tag>
            </template>
            <span v-else class="stamp-note">尚未签章（供应商可在门户电子签章，或由业务/管理员在此上传纸质盖章件）</span>
          </div>
        </el-descriptions-item>
        <el-descriptions-item :label="isProcess ? '委托方盖章' : '乙方盖章'">✓ 本司电子章随 PDF 生成自动贴入落款</el-descriptions-item>
        <el-descriptions-item label="纸质盖章件">
          <div class="stamp-upload">
            <el-upload v-if="canUploadStamp" :show-file-list="false" :http-request="uploadPaperStamp" accept="image/*,.pdf">
              <el-button size="small" type="primary" plain :loading="stampUploading">{{ form.stamp_paper_url ? '重新上传纸质盖章件' : '上传纸质盖章件' }}</el-button>
            </el-upload>
            <span v-else-if="form.status === 'CANCELLED'" class="stamp-note">合同已作废，不能再补传盖章件</span>
            <span v-else-if="!canEdit" class="stamp-note">仅业务或管理员可补传盖章件</span>
            <span v-else-if="!contractId" class="stamp-note">保存合同后可补传纸质盖章件</span>
            <el-link v-if="form.stamp_paper_url" type="primary" @click="openStampPreview">预览盖章件</el-link>
          </div>
        </el-descriptions-item>
      </el-descriptions>
    </div>

    <!-- 选订单款号带入 -->
    <el-dialog v-model="importDialogVisible" :title="isProcess ? '选订单款号带入（款式/数量/交期）' : '选订单款号带入（勾选材料 · 默认 单耗×订单件数）'" :width="isProcess ? '560px' : '820px'">
      <el-form label-width="90px">
        <el-form-item label="关联订单">
          <!-- 同 B096：弹窗里这个也要走远程搜索，只修主下拉的回显救不了这里 -->
          <el-select v-model="importOrderId" filterable remote reserve-keyword :remote-method="searchOrders" :loading="orderSearching"
            placeholder="输入订单号 / 款号搜索" style="width:100%" @change="loadImportMaterials">
            <el-option v-for="o in orders" :key="o.id" :label="`${o.order_no} · ${o.style_no || ''}`" :value="o.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="带入方式">
          <el-radio-group v-model="importMode">
            <el-radio value="replace">替换现有明细</el-radio>
            <el-radio value="append">追加到现有明细</el-radio>
          </el-radio-group>
        </el-form-item>
        <!-- 材料合同：勾选要带入的材料（用户反馈：不要全部带出）；数量默认 单耗×订单件数，可改 -->
        <el-form-item v-if="!isProcess" label="选择材料" v-loading="importing">
          <div style="width:100%">
            <el-table v-if="importMaterials.length" :data="importMaterials" size="small" border max-height="320"
              @selection-change="(v: any[]) => (importChecked = v)">
              <el-table-column type="selection" width="40" />
              <el-table-column prop="item_name" label="品名" min-width="140">
                <template #default="{ row }">
                  {{ row.item_name }}
                  <!-- 已下过合同的料标出来（含合进别的订单合同的，11-03）：再勾一次就是重复下单 -->
                  <el-tooltip v-if="row.contracts.length" :content="`已生成合同：${row.contracts.map((c: any) => c.contract_no).join('、')}`" placement="top">
                    <el-tag type="success" size="small" effect="light" class="ordered-tag">已订</el-tag>
                  </el-tooltip>
                </template>
              </el-table-column>
              <el-table-column prop="supplier" label="供应商" min-width="110"><template #default="{ row }">{{ row.supplier || '—' }}</template></el-table-column>
              <el-table-column prop="spec" label="规格" min-width="110"><template #default="{ row }">{{ row.spec || '—' }}</template></el-table-column>
              <el-table-column prop="puller" label="拉头" width="80"><template #default="{ row }">{{ row.puller || '—' }}</template></el-table-column>
              <el-table-column prop="zipper_teeth" label="拉齿" width="80"><template #default="{ row }">{{ row.zipper_teeth || '—' }}</template></el-table-column>
              <el-table-column prop="code_band" label="码带" width="80"><template #default="{ row }">{{ row.code_band || '—' }}</template></el-table-column>
              <el-table-column prop="color" label="颜色" width="80"><template #default="{ row }">{{ row.color || '—' }}</template></el-table-column>
              <el-table-column prop="unit" label="单位" width="60" />
              <el-table-column label="单耗" width="80" align="right"><template #default="{ row }">{{ row.net_usage }}</template></el-table-column>
              <el-table-column label="拆分" width="80" align="center">
                <template #default="{ row }">
                  <el-tag v-if="row.split_mode && row.split_mode !== 'NONE'" size="small" type="warning">{{ ORDER_SPLIT_MODE_LABEL[row.split_mode] ?? row.split_mode }}</el-tag>
                  <span v-else class="muted">不拆</span>
                </template>
              </el-table-column>
              <el-table-column label="带入数量" min-width="150">
                <template #default="{ row }">
                  <!-- 分色/分码材料：按订单尺码矩阵拆行（合同要分尺寸），显示拆行预览不可手改。
                       拆行结果在装载候选时算好一次（row.splits），别在模板里每行反复算（B150 同类） -->
                  <div v-if="row.splits.length">
                    <el-tag v-for="l in row.splits" :key="l.key" size="small" style="margin:1px 2px">{{ l.dim === 'both' ? `${l.color}·${l.size}` : l.key }}{{ l.size && dimOfRaw(row.raw, l.size) ? `(${dimOfRaw(row.raw, l.size)})` : '' }}: {{ l.qty }}</el-tag>
                  </div>
                  <el-input-number v-else v-model="row.qty" :min="0" :precision="2" size="small" :controls="false" style="width:100%" />
                </template>
              </el-table-column>
            </el-table>
            <p v-else class="muted" style="margin:0">{{ importOrderId ? '该订单无用料核算记录' : '选择订单后列出可带入的材料' }}</p>
            <p v-if="importMaterials.length" class="muted" style="margin:6px 0 0">数量默认 = 单耗 × 订单件数（{{ importOrderQty }} 件），可直接改；标记 按尺码/按颜色 的材料按订单尺码矩阵自动拆行；已勾 {{ importChecked.length }} 行</p>
          </div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="importDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="importing" @click="doImport">{{ isProcess ? '带入' : `带入 ${importChecked.length} 行` }}</el-button>
      </template>
    </el-dialog>

    <!-- 纸质盖章件（图片/PDF）预览：复用应用内预览，自动换短时签名链接 -->
    <FilePreviewDialog ref="preview" />
    <ContractRevisionDialog ref="revisionDialog" @done="onRevisionDone" />
  </div>
</template>

<script setup lang="ts">
import CompanyTransferButton from '@/components/CompanyTransferButton.vue';
import FilePreviewDialog from '@/components/FilePreviewDialog.vue';
import ContractRevisionDialog from './ContractRevisionDialog.vue';
import type { TransferSource } from '@/api/companyScope';
import MaterialRowFinder from '@/components/MaterialRowFinder.vue';
import TableColumnConfig from '@/components/TableColumnConfig.vue';
import TableColumnScroll from '@/components/TableColumnScroll.vue';
import DocumentSectionMenu from '@/components/DocumentSectionMenu.vue';
import { useTableColumns } from '@/utils/tableColumns';
import { dateOrNull, txt } from '@/utils/clearable';
import { splitLinesOf } from '@/utils/splitLines';
import { ORDER_SPLIT_MODE_LABEL, UserRole } from '@i9/types';
import { todayStr } from '@/utils/format';
import { useRemoteOptions, listParams } from '@/utils/remoteOptions';
import { blankPriceRows, blankPriceMessage, applyBulkDeliveryDate } from './contractChecks';
import { errToast } from '@/api';
import { ref, shallowRef, reactive, computed, onMounted, nextTick, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { InfoFilled } from '@element-plus/icons-vue';
import { contractApi } from '@/api/contract';
import { factoryApi } from '@/api/factory';
import { orderApi } from '@/api/order';
import { reconciliationApi } from '@/api/reconciliation';
import type { DocLink } from '@/components/DocLinks.vue';
import { currentCompany } from '@/utils/companyScope';
import { companyApi } from '@/api/company';
import { uploadApi, uploadErrMsg } from '@/api/upload';
import { signedUrl } from '@/utils/secureFile';
import { useFormDraft } from '@/utils/formDraft';
import { fmtDateTime } from '@/utils/format';
import { printContract } from '@/utils/contractPrint';
import { exportContractExcel } from '@/utils/contractExcel';
import { useAuthStore } from '@/stores/auth';
import { UNIT_OPTIONS } from '@/constants/units';
import { duplicateAt, insertAbove, duplicateSelected } from '@/utils/rowOps';
import { checkGoodsLines } from '@/utils/lineCheck';
import { shipCompare } from './shipCompare';

const materialLookupTable = ref<({ $el: HTMLElement; doLayout?: () => void }) | null>(null);
const preview = ref<InstanceType<typeof FilePreviewDialog>>();
const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();

const transferSource = shallowRef<TransferSource>();
const contractId = ref<number | null>(route.params.id ? Number(route.params.id) : null);
const loading = ref(false);
const saving = ref(false);
// 需求 1（2026-12-09）：合同详情里的发货批次，独立 ref 保存——**不进 form、不进 buildDto**。
// 只用只读展示「实发数量」与「实发核算金额」，绝不能拿它改写合同原数量/总价（盖章件快照）。
// 新建 / 复制 / 补料场景一律清空（applyDetail 里 asCopy 分支），避免复制件沿用源合同的实发。
const detailShipments = ref<any[]>([]);

// 价格包含项选项（设计稿 04 v1.3 加工合同：真实合同写法）
const PRICE_INCLUDE_OPTIONS = ['工缴', '裁剪', '线', '后道', '运费', '纸箱', '拷贝纸', '干燥剂', '运杂费', '进仓费'];

// 条款模板（设计稿 D3：材料/加工各一套，可配置填空）
const MATERIAL_TERMS = [
  { key: 'quality', label: '第二条 质量标准', critical: false, def: '颜色：同确认样；成份：按封样；缩水率：≤3%；交货前提交 5 份样品双方签字封存。' },
  { key: 'delivery_method', label: '第三条 交货方式', critical: false, def: '由甲方运送至乙方指定地点，运费由甲方承担。' },
  { key: 'acceptance', label: '第四条 货物验收', critical: false, def: '乙方享有自主验货权；质量异议期限：6 个月。' },
  { key: 'settlement', label: '第五条 货款结算', critical: true, def: '按本合同约定账期结算（发货日 + 账期天数 = 付款到期日）。' },
  { key: 'breach', label: '第六条 违约责任', critical: false, def: '逾期交货每天 5‰，逾期超 7 天可解约；逾期付款每天 5‰。' },
  { key: 'dispute', label: '第七~八条 争议解决 / 其他', critical: false, def: '协商不成提交签订地仲裁/法院；本协议一式贰份，双方各执壹份。' },
];
const PROCESS_TERMS = [
  { key: 'price_clause', label: '加工费及价格', critical: true, def: '以上加工单价已包含「价格包含项」勾选内容，增值税含税不另计；不含项以勾选为准。' },
  { key: 'packaging', label: '包装/质量/交货', critical: false, def: '按客户要求及书面指示；受托方按委托方书面通知交至指定地点。' },
  { key: 'quality', label: '产品质量', critical: false, def: '符合品种/规格/花色/尺码规定；内在品质负责期 6 个月。' },
  { key: 'settlement', label: '结算方式', critical: true, def: '货物送达并审核无误后按账期付款；凭工厂发票 + 入库单结算。' },
  { key: 'breach_misc', label: '违约 / 变更 / 争议 / 份数', critical: false, def: '不能交货违约金 5%；委托方所在地法院管辖；一式两份各执一份。' },
];

const creatorName = ref('');
const form = reactive<any>({
  contract_no: '', type: (route.query.type as string) || 'MATERIAL', parent_id: route.query.parent_id ? Number(route.query.parent_id) : undefined,
  order_id: route.query.order_id ? Number(route.query.order_id) : undefined,
  factory_id: undefined, company_id: undefined, company_rep: authStore.realName || '',
  sign_place: '', sign_date: todayStr(),   // 本地日期（B097）：toISOString 是 UTC，早 8 点前建的合同签约日期会是昨天
  guarantor: '', guarantor_id_photo: '', ship_to_address: '', delivery_deadline: '',
  currency: 'CNY', deposit_ratio: 0, mid_ratio: 0, final_ratio: 100, // #127 业务：默认 0/0/100，免得每次改
  account_period_days: 90, last_ship_date: '', remark: '',
  style_nos: '', price_includes: [...PRICE_INCLUDE_OPTIONS], vat_rate: 13, price_other: '',
  portal_status: 'DRAFT', approval_status: 'NONE', stamped_at: null, stamped_by_supplier: '',
  // 签章留痕（2026-12-09 PC 端补传纸质盖章件闭环）：只读回填，不经 save() 提交，写库走后端 paper-stamp 接口
  stamp_mode: '', stamp_paper_url: '', revised: 0, status: 'ACTIVE',
  materials: [] as any[],
});
const terms = reactive<Record<string, string>>({});
// 本地草稿（form+terms 双对象）：输入自动暂存，保存报错/误关页面可恢复；保存成功清除
const draft = useFormDraft(`contract:${route.fullPath}`, form, {
  snapshot: () => ({ form: JSON.parse(JSON.stringify(form)), terms: { ...terms } }),
  // 合同类型不是页面上能改的字段（由路由 ?type= 决定），草稿恢复时不许覆盖它——
  // 2026-09-10 King 在新建页连撞 4 次 400「type must be one of…」，请求体里 type 整个缺失，
  // 页面上唯一能把它写空的就是这一句整体 assign；保存时再兜一道（见 save）
  restore: (d) => { const { type: _t, ...rest } = d.form ?? {}; Object.assign(form, rest); Object.assign(terms, d.terms ?? {}); },
});

const isProcess = computed(() => form.type === 'PROCESS');
const goodsCols = useTableColumns(
  () => (isProcess.value ? 'contract.goods.process' : 'contract.goods.material'),
  () => [
    { key: 'style_no', label: '款号', when: () => !isProcess.value },
    { key: 'spec', label: '规格', when: () => !isProcess.value },
    { key: 'color', label: '颜色', when: () => !isProcess.value },
    { key: 'size', label: '尺码/码', when: () => !isProcess.value },
    { key: 'unit', label: '单位' },
    { key: 'puller', label: '拉头', when: () => !isProcess.value },
    { key: 'zipper_teeth', label: '拉齿', when: () => !isProcess.value },
    { key: 'code_band', label: '码带', when: () => !isProcess.value },
    { key: 'delivery_date', label: isProcess.value ? '交期' : '交货期限' },
    { key: 'photo', label: '照片', when: () => !isProcess.value },
  ],
  () => authStore.userId,
  () => { void nextTick(() => materialLookupTable.value?.doLayout?.()); },
);
const isSupplement = computed(() => form.type === 'SUPPLEMENT');
const isMaterial = computed(() => form.type === 'MATERIAL');
// 与列表页同一份口径（后端 PATCH /contracts/:id 只放 ADMIN/BUSINESS；主管视同 ADMIN）
const canEdit = computed(() => authStore.hasRole(UserRole.ADMIN) || authStore.hasRole(UserRole.BUSINESS));
const canApproveRevision = computed(() => authStore.hasRole(UserRole.ADMIN, UserRole.SUPERVISOR));
const revisionDialog = ref<InstanceType<typeof ContractRevisionDialog> | null>(null);
const revisions = ref<any[]>([]);
const pendingRevision = ref<any>(null);
const orderSettled = ref(false);
const canCancelRevision = computed(() =>
  !!pendingRevision.value && (canApproveRevision.value || Number(pendingRevision.value.actor_id) === Number(authStore.userId)),
);
const canReviseContract = computed(() =>
  !!contractId.value
  && canEdit.value
  && !pendingRevision.value
  && form.status !== 'CANCELLED'
  && !orderSettled.value
  && ['STAMPED', 'SHIPPING', 'RECONCILED'].includes(form.portal_status),
);
const statusLocked = computed(() => form.portal_status !== 'DRAFT');
// B023：以前只看门户状态不看角色——无权账号从列表点「查看」进草稿合同，整张表单可改、保存按钮也在，填完点保存才 403
const editable = computed(() => !statusLocked.value && canEdit.value);
const lockHint = computed(() => {
  if (!canEdit.value) return '当前账号没有编辑合同的权限，本页仅供查看。';
  if (form.portal_status === 'PUSHED') return '合同已推送等待供应商盖章，关键字段已锁定（仅备注可改）；如需修改请先在列表「撤销推送」回草稿。';
  if (['STAMPED', 'SHIPPING', 'RECONCILED'].includes(form.portal_status)) {
    if (orderSettled.value) return '关联订单已结清，合同明细与单价不可再变更（仅备注可改）。';
    return '合同已盖章生效，基础信息已锁定（仅备注可改）；如需调整明细或单价，请点击右上角「变更明细/单价」提交主管审批。';
  }
  return '合同已推送/盖章，关键字段已锁定（仅备注可改）。';
});
function formatRevisionSummary(row: any): string {
  const diff = row?.details?.diff;
  if (!diff) return '—';
  const parts: string[] = [];
  for (const ch of diff.changed ?? []) {
    const desc = Array.isArray(ch.changes) && ch.changes.length ? ch.changes.join('、') : '已调整';
    parts.push(`${ch.item_name}（${desc}）`);
  }
  for (const ad of diff.added ?? []) parts.push(`新增 ${ad.item_name}`);
  for (const rm of diff.removed ?? []) parts.push(`删除 ${rm.item_name}`);
  const synced = row?.details?.synced_shipments ?? [];
  if (synced.length) parts.push(`同步重算 ${synced.length} 批未对账发货`);
  return parts.join('；') || '明细顺序调整';
}
async function onRevisionDone() {
  if (contractId.value) await loadDetail(contractId.value);
}
const pageTitle = computed(() => {
  const mode = !contractId.value ? '新建' : (editable.value ? '编辑' : '详情');
  return ({
    MATERIAL: `材料合同 · ${mode}（原料/辅料购销协议）`,
    PROCESS: `生产加工合同 · ${mode}（委托加工合同）`,
    SUPPLEMENT: `补料合同 · ${mode}`,
  } as any)[form.type] ?? `合同${mode}`;
});
const typeLabel = (t: string) => ({ MATERIAL: '材料合同', PROCESS: '生产加工合同', SUPPLEMENT: '补料合同' } as any)[t] ?? t;
const portalLabel = (s: string) => ({ DRAFT: '草稿', PUSHED: '已推送', STAMPED: '已盖章', SHIPPING: '出货中', RECONCILED: '已对账', COMPLETED: '已完成' } as any)[s] ?? s;
const portalTagType = (s: string): any => ({ DRAFT: 'info', PUSHED: 'warning', STAMPED: 'primary', SHIPPING: 'success', RECONCILED: 'success', COMPLETED: 'success' } as any)[s] ?? 'info';
const portalStep = computed(() => ({ DRAFT: 0, PUSHED: 1, STAMPED: 2, SHIPPING: 3, RECONCILED: 4, COMPLETED: 5 } as any)[form.portal_status] ?? 0);
const termDefs = computed(() => (isProcess.value ? PROCESS_TERMS : MATERIAL_TERMS));

// 引用数据
const factories = ref<any[]>([]);
// 订单下拉走远程搜索（B096）：主下拉与「选订单款号带入」弹窗共用同一份 orders。
// 直接用 useRemoteOptions 的 options 当 orders，不另存一份——另存的那份绕过它的请求序号守卫（B147）
const { options: orders, loading: orderSearching, search: searchOrders } = useRemoteOptions<any>({
  // 订单 id 规范成数字:bigint 主键经 mysql2 出来是字符串,而 form.order_id 是数字,
  // 类型不一致 el-select 匹配不到选项 → 「关联订单」回显裸数字(同 FactorySelect 的 Number() 归一惯例)
  fetch: async (kw) => (((await orderApi.list(listParams(kw))) as any).data ?? []).map((o: any) => ({ ...o, id: Number(o.id) })),
});
// 甲方按工厂类型过滤（设计稿 B2）：材料合同=材料供应商(面/辅料)；加工合同=委外加工商；含附加身份
const filteredFactories = computed(() => {
  const want = isProcess.value ? ['OUTSOURCE'] : ['FABRIC', 'ACCESSORY'];
  return factories.value.filter((f: any) => {
    // 已选中的那家照样留在选项里（#173）：类型对不上时（如占位工厂被改成了加工厂）原来下拉里没有它，
    // 框里只剩裸 ID「139」，看不出现在挂的是谁，也就不知道要改
    if (f.id === form.factory_id) return true;
    const types = [f.type, ...String(f.extra_types || '').split(',')].filter(Boolean);
    return types.some((t: string) => want.includes(t) || t === 'OTHER');
  });
});
const selectedFactory = computed(() => factories.value.find((f: any) => f.id === form.factory_id));
// 【别在这里按 factory_id 自动填发货地址】(2026-08-12 #87 Grace)
// 原来这里写的是 `form.ship_to_address = selectedFactory.address`——而材料合同的 factory_id
// **是材料供应商（甲方/发货方）**，填的等于「把布发到卖布的人那儿」，取错了对象。
// 正确的是「该款加工厂的地址」，且加工合同常常比材料合同后建，前端这时也拿不到。
// 现在由后端在建单时统一带入（见 contract.service.ts resolveShipToAddress），
// 建加工合同时还会回头补齐同订单下空着的材料合同。这里只保留手填。
const factoryContact = computed(() => {
  const f = selectedFactory.value;
  return f ? [f.contact_name, f.contact_phone].filter(Boolean).join(' / ') || '—' : '—';
});
const ratioSum = computed(() => (+form.deposit_ratio || 0) + (+form.mid_ratio || 0) + (+form.final_ratio || 0));

// —— 关联单据（单据间快速跳转）——
const relatedOrderNo = ref('');
const relatedParentNo = ref('');
const relatedQuote = ref<{ id: number; no: string } | null>(null);
const relatedRecons = ref<Array<{ id: number; no: string }>>([]);
// 合同没有 /view 路由,编辑页兼作查看页,故上游母合同也跳 ContractEdit
const docLinks = computed<DocLink[]>(() => {
  if (!contractId.value) return []; // 新建页没有关联单据可列
  const links: DocLink[] = [];
  // order_id 是非空字段:后端没回 order_no 也要用「#id」兜底给出入口,不能整条不显示
  if (form.order_id) links.push({
    key: `order-${form.order_id}`, type: 'primary',
    text: `订单 ${relatedOrderNo.value || '#' + form.order_id}`,
    to: { name: 'OrderEdit', params: { id: form.order_id } },
  });
  if (relatedQuote.value) links.push({
    key: `quote-${relatedQuote.value.id}`, type: 'success',
    text: `报价单 ${relatedQuote.value.no}`,
    to: { name: 'QuoteEdit', params: { id: relatedQuote.value.id } },
  });
  if (form.parent_id) links.push({
    key: `parent-${form.parent_id}`, type: 'warning',
    text: `母合同 ${relatedParentNo.value || '#' + form.parent_id}`,
    to: { name: 'ContractEdit', params: { id: form.parent_id } },
  });
  for (const r of relatedRecons.value) links.push({
    key: `rec-${r.id}`, type: 'info',
    text: `对账单 ${r.no}`,
    to: { name: 'ReconciliationView', params: { id: r.id } },
  });
  return links;
});
// 反查关联单据:两路并行、各自 catch,任一挂掉只少一组 chip,不能崩页面;调用方不要 await(勿挡主表单)
async function loadDocLinks(id: number) {
  await Promise.all([
    // 合同实体上没有 quote_id,报价单只能经订单中转:订单详情已同时回 quote_id + quote_no,一个请求够,不必再查报价
    form.order_id
      ? orderApi.get(form.order_id).then((res: any) => {
          const od = res.data ?? res;
          if (od?.quote_id) relatedQuote.value = { id: od.quote_id, no: od.quote_no || '#' + od.quote_id };
        }).catch(() => { /* 订单详情取不到就不显示报价单 chip */ })
      : Promise.resolve(),
    // 【没这个菜单就别发请求】对账只读接口挂了 @MenuAccess，菜单里没有「对账管理」的账号调用直接 403，
    // axios 拦截器会当场冒红字。按「没权限就隐藏，别让后端报错」先判菜单，少一组 chip 即可
    (!authStore.canMenu('reconciliations') ? Promise.resolve() : reconciliationApi.list({ contract_id: id, page: 1, size: 100 }).then((res: any) => {
      // 列表响应被 ResponseInterceptor 展开:数组在 res.data。后端若尚未支持 contract_id 过滤会回全量,前端再筛一道防串单。
      // bigint 归一:contract_id 经 mysql2 出来是字符串,入参 id 也可能是字符串(save 新建后传 created.id),统一转数字再比
      relatedRecons.value = ((res?.data ?? []) as any[])
        .filter((r: any) => Number(r?.contract_id) === Number(id))
        .map((r: any) => ({ id: r.id, no: r.reconcile_no || '#' + r.id }));
    }).catch(() => { relatedRecons.value = []; })),
  ]);
}

// 关联款号（逗号分隔字符串 ↔ 标签数组）
const styleNoList = computed(() => String(form.style_nos || '').split(',').map((s: string) => s.trim()).filter(Boolean));
const styleInputVisible = ref(false);
const styleInputValue = ref('');
const styleInputRef = ref();
function showStyleInput() { styleInputVisible.value = true; nextTick(() => styleInputRef.value?.focus()); }
function confirmStyleNo() {
  const v = styleInputValue.value.trim();
  if (v && !styleNoList.value.includes(v)) form.style_nos = [...styleNoList.value, v].join(',');
  styleInputVisible.value = false; styleInputValue.value = '';
}
function removeStyleNo(s: string) {
  if (!editable.value) return;
  form.style_nos = styleNoList.value.filter((x: string) => x !== s).join(',');
}

// 货物明细
const selectedLines = ref<any[]>([]);
// #156 批量设交期：勾了行只填勾中的，一行没勾就填全部（几十行分色分码时一行行点太慢）
const bulkDateVisible = ref(false);
const bulkDate = ref('');
function applyBulkDate() {
  const n = applyBulkDeliveryDate(form.materials, selectedLines.value, bulkDate.value);
  if (!n) return;
  ElMessage.success(`已把 ${n} 行的交期设为 ${bulkDate.value}`);
  bulkDateVisible.value = false;
}
// 历史同款价提示(P3#41/CON C3半):同款号+品名最近合同单价,点击带入
async function fetchPriceHint(row: any) {
  const styleNo = row.style_no || styleNoList.value[0] || '';
  if (!styleNo) { ElMessage.warning('请先填写款号'); return; }
  try {
    const res: any = await contractApi.priceHint(styleNo, row.item_name || undefined);
    const hints = res?.data ?? [];
    if (!hints.length) { ElMessage.info('无历史同款价格记录'); return; }
    const h = hints[0];
    await ElMessageBox.confirm(
      `历史价:${(+h.unit_price).toFixed(4)}（${h.contract_no} · ${h.item_name}）,带入当前行?`,
      '历史同款价', { confirmButtonText: '带入', cancelButtonText: '取消', type: 'info' },
    );
    row.unit_price = +h.unit_price;
  } catch { /* 取消 */ }
}

const lineAmount = (row: any) => (((+row.qty || 0) * (+row.unit_price || 0))).toFixed(2);
const totalAmount = computed(() => form.materials.reduce((s: number, m: any) => s + (+m.qty || 0) * (+m.unit_price || 0), 0));
const totalQty = computed(() => form.materials.reduce((s: number, m: any) => s + (+m.qty || 0), 0));

// ===== 需求 1（2026-12-09）：只读「实发数量」列 + 底部「实发核算金额」 =====
// 汇总口径与合同列表页「发货对比」共用 ./shipCompare 纯函数（跳过 REJECTED、按 material_id 归集、
// 未按物料行填报的批次单列 unassigned），保证两处数字一致。此处**只读**：
// 不提供任何输入控件，也不把 id / 实发派生字段写进 buildDto()。
const fmtQty = (v: any) => {
  const n = Number(v) || 0;
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
};
const activeShipments = computed(() => detailShipments.value.filter((b: any) => b?.approval_status !== 'REJECTED'));
const shippedCompare = computed(() => shipCompare(form.materials, detailShipments.value));
const shippedRowByMaterial = computed(() => {
  const map = new Map<number, any>();
  for (const row of shippedCompare.value.rows) if (row.material_id != null) map.set(row.material_id, row);
  return map;
});
/** 该行按 material_id 汇总的累计实发（未保存/新建行没有 id，恒为 0） */
const shippedQtyOf = (row: any) => (row?.id != null ? (shippedRowByMaterial.value.get(+row.id)?.shipped ?? 0) : 0);
/** 超发差额（shipped > ordered + 0.0001 时才 > 0）；只显示、不改数量 */
const overShippedQtyOf = (row: any) => (row?.id != null ? (shippedRowByMaterial.value.get(+row.id)?.overShipped ?? 0) : 0);
const hasActiveShipments = computed(() => activeShipments.value.length > 0);
// 展示条件（方案 §3.1）：合同已保存，且（已推送盖章/出货/对账，或已有未驳回批次）。
// 草稿且从没发过货的合同不显示，免得新建页莫名多一列。
const showShippedColumn = computed(() => !!contractId.value && (form.portal_status !== 'DRAFT' || hasActiveShipments.value));
// 实发核算金额 = Σ(实发数量 × 合同单价)；只读参考值，不等于合同总价，也不回写 total_amount
const shippedTotalAmount = computed(() => form.materials.reduce(
  (sum: number, m: any) => sum + shippedQtyOf(m) * (+m.unit_price || 0), 0));
const shippedUnassigned = computed(() => shippedCompare.value.unassigned);
// #217 补料合同：数量为 0（或空）的行 = 本次不补的料，不是校验错误——
// 保存时要先按补料口径处理（全 0 拦截 / 混合确认后剔除），否则会被 checkGoodsLines 当成「数量须大于 0」拦下
const zeroQtyRows = computed(() => form.materials.filter((m: any) => !(Number(m.qty) > 0)));
const emptyLine = () => ({
  item_name: '', spec: '', color: '', size: '', style_no: styleNoList.value[0] || '',
  puller: '', zipper_teeth: '', code_band: '',
  unit: isProcess.value ? '件' : '', qty: undefined, unit_price: undefined,
  delivery_date: form.delivery_deadline || '', photo_url: '', qty_source: '',
});
function addLine() {
  form.materials.push(emptyLine());
}
function removeSelectedLines() {
  form.materials = form.materials.filter((m: any) => !selectedLines.value.includes(m));
  selectedLines.value = [];
}
/** 剔除数量 <= 0 的行（补料合同里它们代表「这次不补」）；返回剔除的行数 */
function removeZeroQtyLines(): number {
  const n = zeroQtyRows.value.length;
  if (!n) return 0;
  const keep = form.materials.filter((m: any) => Number(m.qty) > 0);
  // 选中行里被删掉的对象也一并清掉，否则再点「删除」会拿旧对象去 filter（无效果但会困惑）
  selectedLines.value = selectedLines.value.filter((m: any) => keep.includes(m));
  form.materials = keep;
  return n;
}
/** #217 工具栏「清理 0 数量行」：补料合同里手工再清一遍，不等保存 */
function hitCleanZeroQtyLines() {
  const n = removeZeroQtyLines();
  if (n) ElMessage.success(`已移除 ${n} 行数量为 0 的未补料行`);
}
/** #217 补料合同数量为 0 的行淡显（不是错误，保存时会自动清理 / 也可手动清理） */
function goodsRowClass({ row }: { row: any }): string {
  return isSupplement.value && !(Number(row?.qty) > 0) ? 'supplement-zero-row' : '';
}
/**
 * 复制这一行，插到它下面（#97/#99 YSM）。
 *
 * 【为什么连 order_material_id 一起复制】它是这行对应订单里哪条料的凭据，订单页的「已订」
 * 绿标认的就是它。拆成两行本来就是同一条料分批下单，订单侧是 GROUP BY 取的、不会重复计数；
 * 反过来如果抹掉，这两行在订单里就都不算已订了。—— 整行浅拷贝即可，见 rowOps.duplicateAt。
 */
const copyLine = (idx: number) => { duplicateAt(form.materials, idx); };
/** 在这一行上面插一个空行（#100，插入方向的理由见 rowOps.insertAbove） */
const insertLine = (idx: number) => { insertAbove(form.materials, idx, emptyLine); };
/** 复制勾选的行（#97：她是勾了行来找复制按钮的） */
function copySelectedLines() {
  const n = duplicateSelected(form.materials, selectedLines.value);
  if (n) ElMessage.success(`已复制 ${n} 行`);
}

// 从订单带入（材料=勾选带入,数量默认 单耗×订单件数(用户反馈)；加工=款式/大货数/交期−10天）
const importDialogVisible = ref(false);
const importing = ref(false);
const importOrderId = ref<number | undefined>(undefined);
const importMode = ref<'replace' | 'append'>('replace');
const importMaterials = ref<any[]>([]); // 订单材料候选（勾选+数量可改）
const importChecked = ref<any[]>([]);
const importOrderQty = ref(0);
const importMatrixRows = ref<any[]>([]); // 订单尺码矩阵行（分色/分码拆行用）
const dimOfRaw = (m: any, key: string) => String(m?.size_specs?.[key] ?? '').trim();
// 与后端 contract.service expandMaterialLines 同一公式：某色(码)该料量=该色(码)件数×单件耗用×(1+损耗率)，整数类单位向上取整
// 按本地日历日往前推 N 天（B097 同类）：别经 new Date('YYYY-MM-DD') / toISOString 走 UTC 一圈
function minusDays(d: string | null | undefined, days: number): string {
  if (!d) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d));
  if (!m) return '';
  const t = new Date(+m[1], +m[2] - 1, +m[3] - days);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`;
}
// 打开带入对话框：预填当前关联订单并列出材料候选（候选随订单切换重载）
function openImportDialog() {
  importOrderId.value = form.order_id ?? importOrderId.value;
  importDialogVisible.value = true;
  loadImportMaterials();
}
// 订单上的加工厂 ID 可能是数字（API 归一）也可能是字符串（bigint）；按当前工厂下拉选项的类型落值，避免选中值回显成裸 ID
function adoptFactoryFromOrder(od: any) {
  if (form.factory_id != null || od?.factory_id == null) return;
  const match = factories.value.find((f: any) => String(f.id) === String(od.factory_id));
  form.factory_id = match ? match.id : od.factory_id;
}
// 选订单后列出材料候选：默认数量 = 单耗(net_usage) × 订单件数(qty_total)，默认不勾选（反馈：不要全部带出）
async function loadImportMaterials() {
  importMaterials.value = []; importChecked.value = []; importOrderQty.value = 0;
  if (!importOrderId.value || isProcess.value) return;
  importing.value = true;
  try {
    const res: any = await orderApi.get(importOrderId.value);
    const od = res.data ?? res;
    const orderQty = +od.qty_total || 0;
    importOrderQty.value = orderQty;
    importMatrixRows.value = od.matrix?.matrix_data?.rows ?? [];
    importMaterials.value = (od.materials ?? []).map((m: any) => ({
      raw: m,
      // 分色/分码拆行在这里算好一次，模板与带入都用它（B150 同类：原来模板里每行算两三遍）
      splits: splitLinesOf(m, importMatrixRows.value),
      item_name: m.item_name,
      spec: [m.width, m.composition].filter(Boolean).join(' / '),
      supplier: m.supplier || '',
      // 拉链三件套：表格一直有这三列，却没映射进来，恒显示「—」，带入的行也没带上（11-03 补，与生成合同同口径）
      puller: m.puller || '', zipper_teeth: m.zipper_teeth || '', code_band: m.code_band || '',
      // 已下过的合同：订单详情接口按料行查，含挂在别的订单名下的合并合同（11-03）
      contracts: (m.contracts ?? []) as Array<{ id: number; contract_no: string }>,
      color: m.color || '', unit: m.unit || '',
      net_usage: +m.net_usage || 0,
      split_mode: m.split_mode || 'NONE',
      // 【默认量取已核算的采购量】原来写 net_usage×orderQty，连 (1+损耗%) 都没乘也不取整——
      // 带入的量总是偏小，业务不改就按缺的量签（8-31 深挖实锤）。final_purchase 是人工确认过的，优先
      qty: (+m.final_purchase > 0 ? +m.final_purchase : +m.total_purchase) || +((+m.net_usage || 0) * orderQty).toFixed(2),
      // qty 实际取了哪条链：带入行的 qty_source 要如实写，不能一律标「单耗×件数」（8-31 审计）
      qty_from_purchase: ((+m.final_purchase > 0 ? +m.final_purchase : +m.total_purchase) || 0) > 0,
    }));
  } catch (e: any) { errToast(e?.response?.data?.msg ?? '加载订单材料失败'); }
  finally { importing.value = false; }
}
// 勾选的料里有已经下过合同的（本合同自己的行除外：编辑草稿时重新带入替换是正常操作），点名让业务确认。
// 只确认不硬拦：分批下单也会让同一行料进第二张合同；补料合同本来就是对下过的料再下一次，不问（11-03）
async function confirmReorder(): Promise<boolean> {
  const dup = importChecked.value
    .map((c: any) => ({
      name: c.item_name,
      // 本合同自己的行只在「替换」时不算（追加会让同一行料在本合同里出现两次，照样要问）
      nos: (c.contracts ?? [])
        .filter((k: any) => importMode.value !== 'replace' || Number(k.id) !== Number(contractId.value))
        .map((k: any) => k.contract_no),
    }))
    .filter((x: any) => x.nos.length);
  if (!dup.length) return true;
  const list = dup.slice(0, 5).map((x: any) => `${x.name}（${x.nos.join('、')}）`).join('；');
  return ElMessageBox.confirm(
    `勾选的材料中有 ${dup.length} 行已经下过合同：${list}${dup.length > 5 ? ' 等' : ''}。再带入会重复下单，确定继续？`,
    '已下过合同的材料', { confirmButtonText: '仍要带入', cancelButtonText: '取消', type: 'warning' },
  ).then(() => true).catch(() => false);
}
async function doImport() {
  if (!importOrderId.value) { ElMessage.warning('请选择订单'); return; }
  if (!isProcess.value && !isSupplement.value && !(await confirmReorder())) return;
  importing.value = true;
  try {
    const res: any = await orderApi.get(importOrderId.value);
    const od = res.data ?? res;
    if (!form.order_id) form.order_id = Number(od.id);
    if (od.style_no && !styleNoList.value.includes(od.style_no)) form.style_nos = [...styleNoList.value, od.style_no].join(',');
    let lines: any[] = [];
    if (isProcess.value) {
      adoptFactoryFromOrder(od);
      const dd = minusDays(od.delivery_date, 10);
      if (!form.delivery_deadline) form.delivery_deadline = dd;
      lines = [{ item_name: od.style_name || '加工费', style_no: od.style_no || '', unit: '件', qty: +od.qty_total || 0, unit_price: undefined, delivery_date: dd, qty_source: '大货数' }];
    } else {
      if (!importChecked.value.length) { ElMessage.warning('请至少勾选 1 行材料'); return; }
      const dd = minusDays(od.delivery_date, 45);
      for (const c of importChecked.value) {
        const splits: ReturnType<typeof splitLinesOf> = c.splits ?? splitLinesOf(c.raw, importMatrixRows.value);
        if (splits.length) {
          // 分色/分码材料：按订单尺码矩阵拆行（合同要分尺寸）——与后端 generateFromOrder 同公式；
          // 各码尺寸(size_specs)以 S(50) 形式带进 size 列，工厂按码裁料
          for (const l of splits) {
            // 尺码维度取纯尺码（size_specs 按「S」建，不是「黑色 S」——与后端同口径）
            const sizeKey = l.dim === 'color' ? '' : l.size;
            const dim = sizeKey ? String(c.raw?.size_specs?.[sizeKey] ?? '').trim() : '';
            lines.push({
              item_name: c.item_name, spec: c.spec,
              puller: c.puller, zipper_teeth: c.zipper_teeth, code_band: c.code_band,
              color: l.dim === 'size' ? (c.color || '') : l.color, size: sizeKey ? (dim ? `${sizeKey}(${dim})` : sizeKey) : '',
              style_no: od.style_no || '', unit: c.unit || '', qty: l.qty,
              unit_price: +c.raw?.unit_price || 0, delivery_date: dd, photo_url: '',
              qty_source: l.dim === 'color' ? '采购量·分色' : (l.dim === 'size' ? '采购量·分码' : '采购量·分色分码'),
              // 行级溯源：不带这个，订单那边永远标不了「已订」绿底（2026-08-10 King 反馈）。
              // 走「生成合同」的路径由后端 expandMaterialLines 写入，走本入口就得前端自己带。
              order_material_id: c.raw?.id ?? undefined,
            });
          }
        } else {
          lines.push({
            item_name: c.item_name,
            spec: c.spec,
            puller: c.puller, zipper_teeth: c.zipper_teeth, code_band: c.code_band,
            color: c.color || '', size: '', style_no: od.style_no || '',
            unit: c.unit || '', qty: +c.qty || 0,
            unit_price: +c.raw?.unit_price || 0, delivery_date: dd, photo_url: '', qty_source: c.qty_from_purchase ? '采购量含损耗' : '单耗×件数',
            order_material_id: c.raw?.id ?? undefined, // 同上：订单标绿全靠它
          });
        }
      }
    }
    form.materials = importMode.value === 'replace' ? lines : [...form.materials, ...lines];
    importDialogVisible.value = false;
    ElMessage.success(`已带入 ${lines.length} 行（数量来源：${isProcess.value ? '大货数' : '单耗×件数'}，可微调、不回写订单）`);
  } catch (e: any) { errToast(e?.response?.data?.msg ?? '带入失败'); }
  finally { importing.value = false; }
}
function onOrderChange(id: number) {
  const o = orders.value.find((x: any) => x.id === id);
  if (o?.style_no && !styleNoList.value.length) form.style_nos = o.style_no;
}

// 担保人身份证属敏感附件:缩略图/预览用短时签名链接(入库仍存原始URL)
const guarantorPhotoView = ref('');
watch(() => form.guarantor_id_photo, async (u) => {
  guarantorPhotoView.value = u ? await signedUrl(u) : '';
}, { immediate: true });

// 上传（担保人身份证 / 材料照片）
async function uploadTo(option: any, apply: (url: string) => void, sensitive = false) {
  try {
    const res: any = await uploadApi.upload(option.file as File, { sensitive });
    const url = (res.data ?? res)?.url;
    if (url) { apply(url); ElMessage.success('上传成功'); }
    option.onSuccess?.(res);
  } catch (e: any) { errToast(uploadErrMsg(e)); option.onError?.(e); } // #164：超限说清多大，不再只说「上传失败」
}

// ── 纸质盖章件（2026-12-09 单票核对闭环：PC 端补传，写库走 PATCH /contracts/:id/paper-stamp）──
// 电子章判定：门户盖章写 ESEAL；历史数据无 stamp_mode 但有签章时间且无纸质件的，按电子章展示
const stampedElectronic = computed(() => form.stamp_mode === 'ESEAL'
  || (!form.stamp_mode && !form.stamp_paper_url && !!form.stamped_at));
const stampedPaper = computed(() => form.stamp_mode === 'PAPER' || !!form.stamp_paper_url);
// 补传入口不受「已推送/盖章」的字段锁定影响，只看合同未作废 + 有编辑权限（与后端该接口的 @Roles 同口径）
const canUploadStamp = computed(() => !!contractId.value && canEdit.value && form.status !== 'CANCELLED');
const stampUploading = ref(false);
function openStampPreview() {
  if (form.stamp_paper_url) preview.value?.open(form.stamp_paper_url, '纸质盖章件');
}
async function uploadPaperStamp(option: any) {
  if (!contractId.value || stampUploading.value) return;
  // ① 草稿脏检查：isDirty 是函数（不调用永远为真值），未保存就上传会被 loadDetail 覆盖掉改动
  if (draft.isDirty()) {
    ElMessage.warning('草稿有未保存修改，请先点击『保存』再上传纸质盖章件');
    option?.onError?.(new Error('草稿有未保存修改'));
    return;
  }
  // ② 有效电子签章被纸质件覆盖前二次确认（后端会把 stamp_mode 改写为 PAPER）
  if (form.stamp_mode === 'ESEAL' && !Number(form.revised) && form.stamped_at) {
    try {
      await ElMessageBox.confirm('当前合同已有电子签章，上传纸质件将覆盖为纸质盖章记录，确认继续？', '覆盖电子签章记录',
        { confirmButtonText: '继续上传', cancelButtonText: '取消', type: 'warning' });
    } catch { option?.onError?.(new Error('已取消上传')); return; }
  }
  const id = Number(contractId.value);
  stampUploading.value = true;
  try {
    const res: any = await uploadApi.upload(option.file as File);
    const url = (res.data ?? res)?.url;
    if (!url) throw new Error('上传失败，请重试');
    await contractApi.paperStamp(id, { stamp_paper_url: url });
    option?.onSuccess?.(res);
    ElMessage.success('纸质盖章件已保存');
    await loadDetail(id);
    draft.markClean(); // 刚回填的是库里的值，别让它变成一条「未保存草稿」
  } catch (e: any) {
    errToast(uploadErrMsg(e));
    option?.onError?.(e);
  } finally { stampUploading.value = false; }
}

// 保存（新建 / 草稿编辑）
function buildDto(): Record<string, unknown> {
  const dto: Record<string, unknown> = {
    factory_id: form.factory_id, currency: form.currency,
    deposit_ratio: +form.deposit_ratio, mid_ratio: +form.mid_ratio, final_ratio: +form.final_ratio,
    account_period_days: form.account_period_days,
    sign_place: txt(form.sign_place), sign_date: dateOrNull(form.sign_date),
    company_id: currentCompany.value?.id, company_rep: txt(form.company_rep),
    guarantor: txt(form.guarantor), guarantor_id_photo: txt(form.guarantor_id_photo),
    delivery_deadline: dateOrNull(form.delivery_deadline),
    ship_to_address: txt(form.ship_to_address),
    last_ship_date: dateOrNull(form.last_ship_date),
    style_nos: txt(form.style_nos),
    remark: txt(form.remark),
    terms_json: { ...terms },
    materials: form.materials.map((m: any, idx: number) => ({
      item_name: m.item_name, spec: m.spec || undefined, color: m.color || undefined, size: m.size || undefined,
      style_no: m.style_no || undefined, delivery_date: m.delivery_date || undefined, photo_url: m.photo_url || undefined,
      unit: m.unit || undefined, qty: +m.qty || 0, unit_price: +m.unit_price || 0,
      qty_source: m.qty_source || undefined, sort_order: idx,
      // 拉链三件套此前只有「订单自动生成」那条路写得进去，页面上手改一直是白改
      puller: m.puller || undefined, zipper_teeth: m.zipper_teeth || undefined, code_band: m.code_band || undefined,
      // 行级溯源：订单页的「已订」绿标认这个，不回传等于每存一次就把标记洗一遍
      order_material_id: m.order_material_id ?? undefined,
    })),
  };
  if (isProcess.value) {
    dto.price_includes = form.price_includes;
    dto.vat_rate = +form.vat_rate;
    dto.price_other = txt(form.price_other);
  }
  return dto;
}
function validateForm(opts: { skipGoods?: boolean } = {}): string | null {
  if (!form.factory_id) return isProcess.value ? '请选择受托方（加工厂）' : '请选择甲方（供方）';
  // 材料合同允许无订单（#75）；此时款号也不强制——挂卡、销样面料本就没有款号
  if (!form.order_id && !isMaterial.value) return '请选择关联订单';
  if (!styleNoList.value.length && form.order_id) return '至少关联 1 个款号';
  // 点名到行（#111）：原来只说「品名必填、数量须大于 0」，二三十行里没人找得到是哪一行
  // #217 补料合同先跳过明细数量校验（0 数量行合法），等 save() 里按补料口径清理完再跑一次
  if (!opts.skipGoods) {
    const goodsErr = checkGoodsLines(form.materials);
    if (goodsErr) return goodsErr;
  }
  if (ratioSum.value !== 100) return '定金+中期+尾款须等于 100%';
  // 新单的签约单位由顶栏主体确定。
  if (!currentCompany.value) return '请先选择本司主体，再保存合同';
  return null;
}
/**
 * #217 补料合同保存前的 0 数量行处理。
 * 补料合同的明细是从原合同复制的，数量默认 0——0 表示「这次不补」，不是填错。
 * 全 0 说明用户还没填任何补料量（YSM 以为「主标下过订单所以不让存」），给一句能直接照做的提示；
 * 混合则确认后自动剔除 0 行，免得用户逐行删几十行。
 * @returns false = 中止保存
 */
async function prepareSupplementSave(): Promise<boolean> {
  const zero = zeroQtyRows.value.length;
  if (form.materials.length && zero === form.materials.length) {
    ElMessage.warning('请至少为 1 行需要补料的材料填写大于 0 的数量');
    return false;
  }
  if (!zero) return true;
  try {
    await ElMessageBox.confirm(
      `检测到 ${zero} 行数量为 0 的未补料行，是否自动移除后保存本次补料合同？`,
      '补料合同',
      { type: 'warning', confirmButtonText: '移除并保存', cancelButtonText: '取消' },
    );
  } catch { return false; } // 点取消：留在页面上继续改
  removeZeroQtyLines();
  return true;
}
async function save() {
  if (saving.value) return;   // 防连点：早退在任何 await 之前
  // #217 补料合同先跳过明细数量校验（0 数量行合法），基础字段先校验，免得删完行才报别的错
  const err = validateForm({ skipGoods: isSupplement.value });
  if (err) { ElMessage.warning(err); return; }
  saving.value = true;
  // #217 补料：全 0 直接拦；混合确认后剔除 0 行，再按普通合同重新过明细校验
  if (isSupplement.value && !(await prepareSupplementSave())) { saving.value = false; return; }
  if (isSupplement.value) {
    const goodsErr = checkGoodsLines(form.materials);
    if (goodsErr) { ElMessage.warning(goodsErr); saving.value = false; return; }
  }
  // B098：单价留空原来一声不吭就存了，总价 0 照样能推送给供应商盖章——存之前先问一句（不硬拦：草稿阶段确实可能先不填价）
  const noPrice = blankPriceMessage(blankPriceRows(form.materials));
  if (noPrice) {
    try {
      await ElMessageBox.confirm(noPrice, '单价未填', { type: 'warning', confirmButtonText: '仍要保存', cancelButtonText: '回去补单价' });
    } catch { saving.value = false; return; }
  }
  try {
    if (contractId.value) {
      await contractApi.update(contractId.value, buildDto());
      ElMessage.success('保存成功');
      draft.clear(); // 保存成功清草稿
      await loadDetail(contractId.value);
    } else {
      if (!form.type) form.type = (route.query.type as string) || 'MATERIAL'; // 类型丢了按路由补回，别发一个没类型的请求出去
      const dto = { ...buildDto(), type: form.type, order_id: form.order_id, parent_id: form.parent_id };
      const res: any = await contractApi.create(dto);
      const created = res.data ?? res;
      ElMessage.success(`创建成功：${created.contract_no}`);
      draft.clear();
      // bigint 归一:created.id 经 mysql2 出来可能是字符串,统一成数字,后续 update/loadDocLinks 都按数字走
      contractId.value = Number(created.id);
      router.replace(`/contracts/${contractId.value}/edit`);
      await loadDetail(contractId.value);
      void loadDocLinks(contractId.value);
    }
  } catch (e: any) { errToast(e?.response?.data?.msg ?? '保存失败'); }
  finally { saving.value = false; }
}
async function saveRemarkOnly() {
  if (!contractId.value || saving.value) return;
  saving.value = true;
  try { await contractApi.update(contractId.value, { remark: form.remark || '' }); ElMessage.success('备注已保存（其余字段已锁定）'); }
  catch (e: any) { errToast(e?.response?.data?.msg ?? '保存失败'); }
  finally { saving.value = false; }
}

// 推送中标志（B110 同类）：按钮 :loading，网络慢时再点一次不会发第二个请求
const pushing = ref(false);
async function doPush() {
  if (!contractId.value || pushing.value) return;
  pushing.value = true;
  try {
    // B098：总价为 0 的合同推给供应商盖章前先确认——多半是单价没填
    if (!(totalAmount.value > 0)) {
      try {
        await ElMessageBox.confirm('合同总金额为 0（货物明细没填单价？），确定推送给供应商盖章？', '总金额为 0', { type: 'warning', confirmButtonText: '仍要推送', cancelButtonText: '取消' });
      } catch { return; }
    }
    await contractApi.push(contractId.value);
    ElMessage.success(`已推送至${isProcess.value ? '工厂' : '供应商'}门户`);
    await loadDetail(contractId.value);
  } catch (e: any) {
    const msg = e?.response?.data?.msg ?? '推送失败';
    if (String(msg).includes('审批')) { ElMessage.warning(msg + '（已转入待审批，主管审批通过后可推送）'); await loadDetail(contractId.value); }
    else ElMessage.error(msg);
  } finally { pushing.value = false; }
}
async function doPrint() {
  if (!contractId.value) return;
  try {
    const res: any = await contractApi.get(contractId.value);
    const detail = res.data ?? res;
    const { data: company } = await companyApi.currentPrint();
    let factory = selectedFactory.value ?? factories.value.find((f: any) => String(f.id) === String(detail.factory_id));
    if (detail.factory_id && detail.stamped_at && detail.stamp_mode !== 'PAPER' && !factory?.seal_url) {
      const fRes: any = await factoryApi.get(Number(detail.factory_id)).catch(() => null);
      if (fRes) factory = { ...(factory ?? {}), ...(fRes.data ?? fRes) };
    }
    printContract(detail, factory, company ?? undefined);
  } catch (e: any) { ElMessage.error(e?.message ?? '生成失败'); }
}
// 导出 Excel(取详情含材料明细/发货批次;.xls)
async function exportExcel() {
  if (!contractId.value) return;
  try {
    const res: any = await contractApi.get(contractId.value);
    const detail = res.data ?? res;
    // 详情接口只回 factory_id 不回名字，不补的话导出件里是「工厂#12」
    const f = factories.value.find((x: any) => x.id === detail.factory_id);
    await exportContractExcel({ ...detail, factory_name: f?.name });
  } catch (e: any) { errToast(e?.response?.data?.msg ?? e?.message ?? '导出失败'); }
}
function goSupplement() { router.push(`/contracts/new?type=SUPPLEMENT&parent_id=${contractId.value}&copy_from=${contractId.value}`); }
function goCopy() { router.push(`/contracts/new?type=${form.type}&copy_from=${contractId.value}`); }
function goBack() { router.push('/contracts'); }

// 装载
async function loadRefs() {
  const [fs] = await Promise.all([
    factoryApi.select(),
    searchOrders(''),   // 订单下拉走远程搜索，这里只先摆最近一批（B096）
  ]);
  factories.value = (((fs as any).data ?? fs) as any[]) ?? [];
}
// 订单下拉是远程搜索、每次只装一批:当前选中订单可能不在其中 → 回显裸 ID。
// 选中值缺选项时按 id 单拉一条补进选项,保证回显正常(工厂/公司接口是全量不分页,无此问题)
async function ensureOrderOption() {
  const oid = form.order_id;
  if (oid == null || orders.value.some((o: any) => o.id === oid)) return;
  try {
    const res: any = await orderApi.get(oid);
    const od = res.data ?? res;
    if (od?.id != null && !orders.value.some((o: any) => o.id === Number(od.id))) {
      orders.value = [{ ...od, id: Number(od.id) }, ...orders.value];
    }
  } catch { /* 单条拉取失败不挡主流程,维持原样 */ }
}
function applyDetail(d: any, opts: { asCopy?: boolean; zeroQty?: boolean } = {}) {
  const keep = ['factory_id', 'order_id', 'currency', 'deposit_ratio', 'mid_ratio', 'final_ratio', 'account_period_days',
    'sign_place', 'company_id', 'company_rep', 'guarantor', 'guarantor_id_photo', 'delivery_deadline',
    'ship_to_address', 'style_nos', 'price_other', 'remark'];
  for (const k of keep) if (d[k] != null) (form as any)[k] = d[k];
  // bigint 归一:订单 id 与下拉选项同为数字(mysql2 出 bigint 是字符串),否则回显裸 ID
  if (d.order_id != null) form.order_id = Number(d.order_id);
  form.deposit_ratio = +d.deposit_ratio; form.mid_ratio = +d.mid_ratio; form.final_ratio = +d.final_ratio;
  form.vat_rate = d.vat_rate != null ? +d.vat_rate : form.vat_rate;
  form.price_includes = Array.isArray(d.price_includes) ? d.price_includes : form.price_includes;
  form.last_ship_date = d.last_ship_date ? String(d.last_ship_date).slice(0, 10) : '';
  form.sign_date = opts.asCopy ? todayStr() : (d.sign_date ? String(d.sign_date).slice(0, 10) : form.sign_date);
  form.delivery_deadline = d.delivery_deadline ? String(d.delivery_deadline).slice(0, 10) : form.delivery_deadline;
  if (!opts.asCopy) {
    creatorName.value = d.created_by_name || '';
    form.contract_no = d.contract_no; form.type = d.type; form.parent_id = d.parent_id ?? undefined;
    form.portal_status = d.portal_status; form.approval_status = d.approval_status;
    form.stamped_at = d.stamped_at; form.stamped_by_supplier = d.stamped_by_supplier;
    // 签章留痕回填：电子章/纸质盖章件状态与附件，决定「落款 · 盖章」区的展示与补传入口
    form.stamp_mode = d.stamp_mode || '';
    form.stamp_paper_url = d.stamp_paper_url || '';
    form.revised = Number(d.revised) || 0;
    form.status = d.status || 'ACTIVE';
  }
  const tj = d.terms_json && typeof d.terms_json === 'object' ? d.terms_json : {};
  for (const t of (form.type === 'PROCESS' ? PROCESS_TERMS : MATERIAL_TERMS)) terms[t.key] = tj[t.key] ?? t.def;
  // 需求 1：发货批次独立保存（新建 / 复制 / 补料一律清空，不能沿用源合同的实发）。
  // form.materials 每行保留只读标识 id，供实发按 material_id 归集；id 绝不进 buildDto。
  detailShipments.value = opts.asCopy ? [] : (Array.isArray(d.shipments) ? d.shipments : []);
  form.materials = (d.materials ?? []).map((m: any) => ({
    // 只读标识：仅用于把发货批次物料行归到本行，buildDto() 提交字段清单里没有它
    id: m.id != null ? Number(m.id) : undefined,
    item_name: m.item_name, spec: m.spec || '', color: m.color || '', size: m.size || '',
    style_no: m.style_no || '', unit: m.unit || '',
    // 拉链三件套：能填能存，但此前没读回来——打开合同再保存就把它们清空了
    puller: m.puller || '', zipper_teeth: m.zipper_teeth || '', code_band: m.code_band || '',
    qty: opts.zeroQty ? 0 : +m.qty, unit_price: +m.unit_price,
    delivery_date: m.delivery_date ? String(m.delivery_date).slice(0, 10) : '',
    photo_url: m.photo_url || '', qty_source: m.qty_source || '',
    // 保留行级溯源：不带的话「打开合同 → 保存」会把订单那边的已订标记洗掉
    order_material_id: m.order_material_id ?? undefined,
  }));
}
async function loadDetail(id: number) {
  const res: any = await contractApi.get(id);
  const d = res.data ?? res;
  transferSource.value = d;
  applyDetail(d);
  // 后端未回这两个单号时 docLinks 自动降级成「#id」
  relatedOrderNo.value = d.order_no ?? '';
  relatedParentNo.value = d.parent_contract_no ?? '';
  revisions.value = Array.isArray(d.revisions) ? d.revisions : [];
  pendingRevision.value = d.pending_revision ?? null;
  orderSettled.value = !!d.order_settled;
}
onMounted(async () => {
  loading.value = true;
  try {
    await loadRefs();
    // 条款默认模板
    for (const t of termDefs.value) if (terms[t.key] == null) terms[t.key] = t.def;
    if (contractId.value) {
      await loadDetail(contractId.value);
      void loadDocLinks(contractId.value); // 不 await:关联单据反查慢/失败都不该拖住主表单
    } else if (route.query.copy_from) {
      // 复制 / 补料（设计稿：补料=复制合同，编号补料-原合同号，数量默认0可改）
      const res: any = await contractApi.get(Number(route.query.copy_from));
      applyDetail(res.data ?? res, { asCopy: true, zeroQty: form.type === 'SUPPLEMENT' });
      if (form.type === 'SUPPLEMENT') ElMessage.info('补料合同：已复制原合同基础信息与材料清单，各行数量默认 0，请按实际补料量填写');
    }
    // 新建加工合同从订单生成时，沿用订单上已填的加工厂/款号/交期，避免再手填一遍
    if (!contractId.value && !route.query.copy_from && form.order_id) {
      try {
        const orderRes: any = await orderApi.get(form.order_id);
        const od = orderRes?.data ?? orderRes;
        if (od) {
          if (isProcess.value) adoptFactoryFromOrder(od);
          if (!styleNoList.value.length && od.style_no) form.style_nos = od.style_no;
          if (isProcess.value && !form.delivery_deadline && od.delivery_date) form.delivery_deadline = minusDays(od.delivery_date, 10);
        }
      } catch { /* 预填失败不挡手工填写 */ }
    }
    // 详情/复制落定后兜底:选中订单不在前 100 条选项里时单拉补入,防回显裸 ID
    await ensureOrderOption();
    if (!form.company_rep) form.company_rep = authStore.realName || '';
    await draft.restorePrompt(); // 有未保存草稿时询问恢复（数据落定后再弹，防被 load 覆盖）
  } finally { loading.value = false; }
  // 单票核对「去补盖章件」带 #contract-stamp 跳进来：等异步详情渲染完成再滚动，避免滚到空节点
  if (route.hash === '#contract-stamp') {
    await nextTick();
    document.getElementById('contract-stamp')?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  }
});
</script>

<style scoped>
.bulk-date { display: flex; flex-direction: column; gap: 8px; }
.bulk-date-hint { font-size: 12px; color: var(--el-text-color-secondary); }
.no-order-tip { font-size: 12px; color: var(--el-text-color-secondary); line-height: 1.4; margin-top: 2px; }
.ordered-tag { margin-left: 4px; }
.edit-page { display: flex; flex-direction: column; gap: 12px; }
.toolbar-card {
  position: sticky; top: 0; z-index: 6;
  background: var(--el-bg-color); border: 1px solid var(--el-border-color-light);
  border-radius: var(--r-lg); padding: 12px 16px; box-shadow: var(--shadow-xs);
}
.section-card {
  background: var(--el-bg-color); border: 1px solid var(--el-border-color-light);
  border-radius: var(--r-lg); padding: 14px 16px; box-shadow: var(--shadow-xs);
}
.head-row { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
.head-left { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.head-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.head-right :deep(.el-button + .el-button) { margin-left: 0; }
.page-title { font-size: 16px; font-weight: 600; color: var(--indigo); }
.portal-steps { margin-top: 10px; }
.sec-title {
  margin: -14px -16px 14px; padding: 10px 16px; font-size: 14px; font-weight: 600;
  color: var(--indigo); background: var(--linen); border-bottom: 1px solid var(--linen-d);
  border-radius: var(--r-lg) var(--r-lg) 0 0;
}
.sec-sub { font-size: 12.5px; color: var(--gray-5); font-weight: 400; margin-left: 8px; }
.ratio-hint { font-size: 13px; color: #1F6B5B; margin: 2px 0 0 130px; }
@media (max-width: 700px) { .ratio-hint { margin-left: 0; } }
.ratio-hint.bad { color: #C04042; font-weight: 600; }
.style-tags { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.style-tag { font-size: 14px; }
.line-btns { margin-bottom: 8px; display: flex; flex-wrap: wrap; gap: 8px; }
.line-btns > .el-button + .el-button { margin-inline-start: 0; }
/* #217：补料合同 0 数量行相关（提示条 / 清理角标 / 淡显行） */
.line-btns > .el-badge + .el-button { margin-inline-start: 0; }
.supplement-tip { margin: -4px 0 10px; }
:deep(.el-table .supplement-zero-row td.el-table__cell) { color: var(--el-text-color-placeholder); background: var(--el-fill-color-lighter); }
.totals-row { margin-top: 10px; text-align: right; font-size: 14px; color: var(--el-text-color-regular); }
.totals-row .grand { color: #C04042; font-size: 16px; }
/* 需求 1：只读「实发数量」列 / 未按物料行填报提示 / 实发核算金额 */
.shipped-qty { color: var(--el-text-color-regular); }
.shipped-over { margin-left: 4px; color: #C04042; font-weight: 600; }
.shipped-unassigned-tip { margin-top: 6px; font-size: 12px; line-height: 1.5; color: var(--el-color-warning); }
.totals-row .shipped-total { margin-left: 4px; }
.totals-row .shipped-total-note { font-size: 12px; color: var(--el-text-color-secondary); }
.price-extra { margin-top: 10px; display: flex; align-items: center; gap: 16px; flex-wrap: wrap; font-size: 14px; }
.price-extra .excl { color: #C04042; }
.term-row { margin-bottom: 12px; }
.term-label { font-size: 14px; font-weight: 600; color: var(--el-text-color-primary); margin-bottom: 4px; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.term-auto { font-size: 14px; color: #B8860B; background: var(--el-fill-color-light); border-radius: 4px; padding: 8px 10px; }
.photo-cell { display: flex; align-items: center; gap: 6px; }
/* 落款 · 盖章：签章状态与纸质盖章件补传 */
.stamp-state, .stamp-upload { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.stamp-note { font-size: 13px; color: var(--el-text-color-secondary); }
.thumb { width: 56px; height: 40px; border-radius: 4px; border: 1px solid var(--el-border-color); }
.thumb-sm { width: 36px; height: 28px; border-radius: 3px; border: 1px solid var(--el-border-color); }
@media (max-width: 700px) {
  .sec-sub { display: block; margin: 4px 0 0; }
  .price-extra > .el-input { max-width: 100%; }
  .portal-steps { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); padding: 9px 4px; }
  .portal-steps :deep(.el-step.is-simple) { flex-direction: column; gap: 4px; }
  .portal-steps :deep(.el-step__head) { padding-right: 0; }
  .portal-steps :deep(.el-step.is-simple .el-step__title) { max-width: none; font-size: 12px; line-height: 18px; white-space: nowrap; }
  .portal-steps :deep(.el-step__arrow) { display: none; }
}
</style>
