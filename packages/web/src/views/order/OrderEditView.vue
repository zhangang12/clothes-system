<template>
  <div class="edit-page" :inert="generating || advancing || reverting">
    <div class="toolbar">
      <div class="title-wrap">
        <el-button link :icon="Back" @click="goBack">返回</el-button>
        <span class="title">订单 · {{ modeLabel }}</span>
        <DocumentSectionMenu />
        <el-tag v-if="form.orderNo" size="small" type="primary">{{ form.orderNo }}</el-tag>
        <el-tag v-if="statusLabel" size="small" :type="form.status === 'DONE' ? 'success' : 'warning'">{{ statusLabel }}</el-tag>
        <el-tooltip v-if="settledAt" :content="`出口发票已收齐、结算单已确认（${settledAt}）`" placement="bottom">
          <el-tag size="small" type="success" effect="dark" style="margin-left:4px">已结清</el-tag>
        </el-tooltip>
      </div>
      <div class="ops">
        <CompanyTransferButton v-if="editId && transferSource" kind="order_main" :source="transferSource" :has-unsaved-changes="draft.isDirty" />
        <el-button v-if="!headerLocked" plain @click="customerPoOpen=true">上传客户 PO</el-button>
        <el-button v-if="revising" type="primary" :icon="Check" :loading="saving" @click="previewRevision">保存变更</el-button>
        <el-button v-if="showHistory" :type="pendingRevision?'primary':'default'" @click="revisionDialog?.history()">{{pendingRevision?'待审批变更':'变更记录'}}</el-button>
        <el-button v-if="!readonly" type="primary" :icon="Check" :loading="saving" @click="save">保存</el-button>
        <!-- #172（10-23 老板拍板 A）：已生成合同/生产中，只能改还没下合同的材料行 -->
        <el-button v-if="matOpen" type="primary" :icon="Check" :loading="saving" @click="saveMaterials">保存用料</el-button>
        <!-- 新建时也要有（#116/#117：两个人都在新建页找不到导入，Grace 还以为"系统不稳定"——
             其实是旧条件要求先保存草稿按钮才出现，但没人知道要先保存） -->
        <el-button v-if="!readonly" :icon="Download" :loading="importing" @click="importDialog = true">从报价导入</el-button>
        <!-- 状态流转按钮带 loading（B110 同类）：网络慢时用户会再点一次，后端多数流转没有锁 -->
        <el-button v-if="!readonly && editId && form.status !== 'DONE'" type="success" :icon="Promotion" :loading="advancing" @click="advance">推进状态</el-button>
        <el-button v-if="matOpen && !revising && form.status === 'CONFIRMED'" type="warning" :icon="RefreshLeft" :loading="reverting" @click="revert">撤回下单</el-button>
        <el-dropdown v-if="editId" trigger="click" @command="onPrintOrder">
          <el-button :icon="Printer">打印<el-icon><ArrowDown /></el-icon></el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="customer">对客确认单（无成本）</el-dropdown-item>
              <el-dropdown-item command="factory">生产通知单（无客户/价格）</el-dropdown-item>
              <el-dropdown-item command="internal">内部单据（全量）</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <!-- 导出 Excel 与打印同一套脱敏口径（#106）：订单里同时有对客价和用料成本，
             一把全量导出转手发给工厂就等于把两头的底价一起送出去 -->
        <el-dropdown v-if="editId" trigger="click" @command="onExportOrder">
          <el-button :icon="Download">导出Excel<el-icon><ArrowDown /></el-icon></el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="customer">对客确认单（无成本）</el-dropdown-item>
              <el-dropdown-item command="factory">生产通知单（无客户/价格）</el-dropdown-item>
              <el-dropdown-item command="internal">内部单据（全量）</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <el-dropdown v-if="canGenContract" trigger="click" @command="onGenContract">
          <el-button type="primary" plain :disabled="saving" :loading="generating">生成合同<el-icon><ArrowDown /></el-icon></el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <!-- #128 分批下：勾了材料行就只为勾选的行生成；没勾 = 为还没下过合同的行生成（已订的行后端跳过） -->
              <el-dropdown-item v-if="selectedOpenMats.length" command="material-selected">材料合同 · 为勾选的 {{ selectedOpenMats.length }} 行生成</el-dropdown-item>
              <el-dropdown-item command="material">材料合同 · 为未下单的材料生成（按供应商拆单）</el-dropdown-item>
              <el-dropdown-item command="process">加工合同（带入订单明细）</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </div>

    <OrderRevisionDialog v-if="showHistory && editId" ref="revisionDialog" :order-id="editId" :can-review="reviewer" :factories="factories" @saved="afterRevision" />
    <OrderMaterialSyncDialog v-if="matOpen && editId" ref="materialSyncDialog" :order-id="editId" @saved="afterMaterialsSaved" />
    <CompanyAssignmentHistory v-if="editId && form.orderNo" kind="order_main" :doc-id="editId" />

    <!-- 单据间快速跳转:上游报价 + 下游合同/结算/发票;只读查看时同样要显示(查看时更需跳转) -->
    <DocLinks :links="docLinks" :loading="docLinksLoading" />

    <el-alert
      v-if="flags.sourceQuoteChanged"
      type="warning" :closable="false" show-icon class="mark-alert"
      title="源报价已变更——转单后报价内容被修改过，可点「从报价导入」刷新明细（现有议价/矩阵会被覆盖，请核对）"
    />
    <el-alert
      v-if="flags.usageEstimated"
      type="warning" :closable="false" show-icon class="mark-alert"
      title="单耗为预估——关联样衣未填实测耗用，用料核算基于预估值，请在实测后复核"
    />

    <el-alert v-if="revising" type="info" :closable="false" title="订单仍可编辑。修改订单信息或尺码数量后，点击「保存变更」。修改材料明细（含已订材料耗用/单价等）后，点击「保存用料」。"/>
    <RuleHint v-else><b>报价数量不导入订单</b>,请在「尺码数量搭配」矩阵补录,矩阵合计自动回填大货总数;材料供应商只能<b>从工厂库选(限面/辅料)</b>;最终采购量偏离系统值超±10%需二次确认;未结清订单可点击「编辑」修改订单信息与全部材料参数,改动已订材料时可预览并勾选同步未签合同,已订行不可删除。</RuleHint>
    <div class="form-stack">
    <el-form ref="formRef" scroll-to-error :scroll-into-view-options="{ block: 'center', inline: 'nearest' }" :model="form" :rules="rules" label-width="104px" :disabled="headerLocked" class="form-body">
      <!-- 基础信息 -->
      <section-block title="▣ 基础信息" :badge="revising ? '订单变更' : '17 字段'">
        <el-row :gutter="16">
          <el-col :span="8"><el-form-item label="订单编号"><el-input v-model="form.orderNo" readonly placeholder="保存后自动 O-YYYYMMDD-序号" /></el-form-item></el-col>
          <el-col :span="8">
            <el-form-item label="关联报价单">
              <el-select
                v-model="form.quoteId" :disabled="readonly" filterable remote reserve-keyword :remote-method="searchQuotes"
                :loading="quoteSearching" clearable placeholder="搜索本公司报价单号 / 款号" style="width:100%"
                @change="onQuoteChange"
              >
                <el-option v-for="q in quotes" :key="q.id" :label="`${q.quote_no} · ${q.style_no || ''}`" :value="q.id" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="8"><el-form-item label="制单日期"><el-input v-model="form.makeDate" readonly /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="款号" prop="styleNo" :required="!revising"><el-input v-model="form.styleNo" :disabled="readonly" /></el-form-item></el-col>
          <el-col :span="8">
            <el-form-item label="PO号" prop="customerPo" required>
              <el-input v-model="form.customerPo" :maxlength="255" placeholder="PO号" :readonly="multiplePos" @input="syncSinglePo('po_no', $event)">
                <template v-if="!headerLocked && !multiplePos" #append>
                  <el-tooltip placement="top" :content="matrixPoNos.length ? `从下方矩阵带入：${matrixPoNos.join('、')}` : '下方「尺码数量搭配」里填/导入 PO 号后可批量带入'">
                    <el-button :disabled="!matrixPoNos.length" @click="fillPoFromMatrix()">从 PO 列带入</el-button>
                  </el-tooltip>
                </template>
                <!-- #176（10-28 老板拍板 A）：已生成合同/生产中，抬头锁着但客户 PO 可单独改。
                     按钮在禁用的表单里，element-plus 是「控件 disabled ?? 表单 disabled」，要显式写 false 才点得动 -->
                <template v-else-if="poEditable" #append>
                  <el-button :disabled="false" @click="openPoEdit">修改</el-button>
                </template>
              </el-input>
            </el-form-item>
          </el-col>
          <el-col :span="8"><el-form-item label="BDS订单号"><el-input v-model="form.bdsOrderNo" maxlength="100" placeholder="如有，请按客户订单填写" :readonly="multiplePos" @input="syncSinglePo('bds_order_no', $event)" /></el-form-item></el-col>
          <el-col v-if="multiplePos" :span="16">
            <el-form-item label="订单金额">
              <div class="po-totals">
                <strong v-for="t in orderTotals" :key="t.currency">{{ t.currency }} {{ t.amount }}</strong>
                <span v-if="!orderTotals.length">—</span>
                <span v-if="!headerLocked" class="hint">在「尺码数量搭配」中按 PO 修改编号、单价和币种。</span>
              </div>
            </el-form-item>
          </el-col>
          <template v-else>
            <el-col :span="8"><el-form-item label="单品单价"><el-input v-model="form.unitPrice" type="number" min="0" step="0.0001" /></el-form-item></el-col>
            <el-col :span="8"><el-form-item label="币种">
              <DictSelect v-model="form.currency" type="currency" :disabled="headerLocked" />
            </el-form-item></el-col>
          </template>
          <el-col :span="8"><el-form-item label="约定交期" prop="deliveryDate" required><el-date-picker v-model="form.deliveryDate" type="date" value-format="YYYY-MM-DD" style="width:100%" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="佣金(%)"><el-input v-model="form.commissionRate" :disabled="readonly" type="number" /></el-form-item></el-col>
          <el-col :span="8">
            <el-form-item label="生产工厂">
              <el-select v-model="form.factoryId" :disabled="readonly && !revising" filterable clearable placeholder="从委外加工商选(可后填)" style="width:100%">
                <el-option v-for="f in factories" :key="f.id" :label="f.name" :value="f.id" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="8"><el-form-item label="外销员"><el-input v-model="form.salesperson" :disabled="readonly" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="中间商"><el-input v-model="form.middlemanName" readonly placeholder="报价带入" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="最终买家"><el-input v-model="form.buyerName" readonly placeholder="报价带入" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="大货总数量"><el-input :model-value="displayTotal" readonly class="total-input" /></el-form-item></el-col>
        </el-row>
        <el-form-item label="订单备注"><el-input v-model="form.remark" type="textarea" :rows="2" /></el-form-item>
      </section-block>

      <!-- 尺码数量搭配（按 PO 号 · 可 Excel 导入，设计稿 03 v1.0 修订④） -->
      <section-block title="▣ 尺码数量搭配（按 PO 号 · 可 Excel 导入）" badge="行=款·色·尺码，列=各PO；总计回填大货总数">
        <div v-if="!headerLocked" class="subtable-ops">
          <el-button size="small" :icon="Plus" @click="addMatrixRow">加款·色·尺码行</el-button>
          <el-button size="small" :icon="Minus" :disabled="!selSizes.length" @click="delMatrixRows">删除行</el-button>
          <!-- #175 EVA：同款同色同洗标、只是尺码不同，复制整行再改尺码和数量 -->
          <el-tooltip placement="top" content="复制勾选的行插到各自下方：带上款号、颜色、洗标号，尺码和各 PO 数量留空待填">
            <el-button size="small" :icon="CopyDocument" :disabled="!selSizes.length" @click="copyMatrixRows">复制行</el-button>
          </el-tooltip>
          <el-button size="small" @click="addPoCol">＋ 加 PO 列</el-button>
          <el-button size="small" type="primary" plain @click="excelDialog = true">Excel 导入</el-button>
          <!-- #76 qiao：直接读客人发来的 PO 原件（每家格式不同，第一次核对列对应后按客户记住） -->
          <el-button size="small" type="primary" plain @click="customerPoOpen=true">导入客人 PO</el-button>
          <el-button size="small" link @click="poDialog=true">手动选列</el-button>
          <span class="hint">追加 PO 可导入原件，也可手动加列，按列填写单价和币种。</span>
        </div>
        <!-- #177（11-04 老板拍板）：已生成合同/生产中，客人拆 PO 时调整 PO 分配；款号/颜色/尺码照旧锁，合计不能变 -->
        <div v-if="poEditable && !poAllocEditing" class="subtable-ops">
          <el-button size="small" :disabled="false" @click="startPoAlloc">调整 PO 分配</el-button>
          <span class="hint">客人拆 PO 时用：可加删 PO 列、改 PO 号和目的地、在 PO 之间挪数量、复制行改洗标号；每个款·色·码的合计不能变</span>
        </div>
        <div v-if="poAllocEditing" class="subtable-ops">
          <el-tooltip placement="top" content="复制勾选的行插到各自下方：带上款号、颜色、尺码，改洗标号后把数量挪过去">
            <el-button size="small" :icon="CopyDocument" :disabled="!selSizes.length" @click="copyMatrixRows">复制行</el-button>
          </el-tooltip>
          <el-button size="small" :icon="Minus" :disabled="!selSizes.length" @click="delMatrixRows">删除行</el-button>
          <el-button size="small" :disabled="false" @click="addPoCol">＋ 加 PO 列</el-button>
          <el-button size="small" type="primary" :loading="saving" :disabled="poAllocDiffs.length > 0" @click="savePoAlloc">保存 PO 分配</el-button>
          <el-button size="small" :disabled="false" @click="cancelPoAlloc">取消</el-button>
          <span v-if="poAllocDiffs.length" class="hint po-alloc-diff">合计对不上：{{ poAllocDiffs.slice(0, 3).join('；') }}{{ poAllocDiffs.length > 3 ? ` 等 ${poAllocDiffs.length} 处` : '' }}</span>
        </div>
        <div class="table-scroll">
          <el-table :data="form.matrix.rows" size="small" border show-summary v-keynav :summary-method="matrixSummary" @selection-change="(v: any[]) => selSizes = v">
            <el-table-column v-if="!headerLocked || poAllocEditing" type="selection" width="38" />
            <el-table-column label="款号" min-width="120"><template #default="{ row }"><el-input v-model="row.style_no" size="small" :disabled="headerLocked" /></template></el-table-column>
            <el-table-column label="颜色" width="110"><template #default="{ row }"><DictSelect v-model="row.color" type="color" size="small" placeholder="选或填" :disabled="headerLocked" /></template></el-table-column>
            <!-- 洗标号/Article：工厂据此区分标类（用户反馈①）。跟着颜色走，同色通常同一洗标号 -->
            <el-table-column label="洗标号/Article" width="130">
              <template #default="{ row }"><el-input v-model="row.article" size="small" placeholder="洗标号" :disabled="mxLocked" /></template>
            </el-table-column>
            <el-table-column label="尺码" width="100"><template #default="{ row }"><DictSelect v-model="row.size" type="size" size="small" placeholder="选或填" :disabled="headerLocked" /></template></el-table-column>
            <el-table-column v-for="(_p, pi) in form.matrix.pos" :key="pi" :min-width="multiplePos ? 218 : 178" align="center">
              <!-- 表头必须经 form.matrix.pos[pi] 取值，别用 v-for 的 p（2026-11-03 Nina 截图：查看页 PO 列头全是空的）。
                   el-table 的表头只在自己读到的响应式数据变化时重画；查看页一开始 readonly=true，下面「删列」那句
                   短路没读 form.matrix，load() 整个换掉 form.matrix 后表头不重画、还绑着最初的空 PO 对象——
                   只有一个 PO 列时尤其（不触发列重排）。经 form.matrix 取值，换矩阵时表头一定跟着重画 -->
              <template #header>
                <div class="po-head">
                  <el-input v-model="form.matrix.pos[pi].po_no" size="small" placeholder="PO号" :disabled="mxLocked" @input="syncPoHeader('po_no')" />
                  <el-input v-model="form.matrix.pos[pi].bds_order_no" maxlength="100" size="small" placeholder="BDS订单号（如有）" :disabled="mxLocked" @input="syncPoHeader('bds_order_no')" />
                  <div v-if="multiplePos" class="po-pricing">
                    <el-input v-model="form.matrix.pos[pi].unit_price" size="small" type="number" placeholder="单价"
                      min="0" step="0.0001" :aria-label="(form.matrix.pos[pi].po_no || '本列')+' 单价'" :disabled="headerLocked" />
                    <DictSelect v-model="form.matrix.pos[pi].currency" type="currency" size="small" placeholder="币种" :disabled="headerLocked" />
                  </div>
                  <el-select v-model="form.matrix.pos[pi].payment_route" size="small" clearable placeholder="收款方式" :disabled="headerLocked">
                    <el-option v-for="(label,k) in paymentRoutes" :key="k" :label="label" :value="k"/>
                  </el-select>
                  <DictSelect v-model="form.matrix.pos[pi].destination" type="destination" size="small" placeholder="目的地·选或填" :disabled="mxLocked" />
                  <DictSelect v-model="form.matrix.pos[pi].consignee" type="consignee" size="small" placeholder="收货人·选或填" :disabled="mxLocked" />
                  <el-button v-if="!mxLocked && form.matrix.pos.length > 1" link type="danger" size="small" :disabled="false" @click="delPoCol(pi)">删列</el-button>
                </div>
              </template>
              <template #default="{ row }">
                <el-input v-model="row.qtys[pi]" size="small" type="number" :disabled="mxLocked" />
              </template>
            </el-table-column>
            <el-table-column label="TOTAL QTY" width="100" align="right">
              <template #default="{ row }"><b>{{ rowTotal(row) }}</b></template>
            </el-table-column>
          </el-table>
        </div>
        <!-- 总数量搭配（不分 PO，系统自动汇总） -->
        <div v-if="summaryRows.length" class="matrix-summary">
          <div class="summary-title">总数量搭配（不分 PO · 系统按款·色·码汇总所有 PO）</div>
          <el-table :data="summaryRows" size="small" border>
            <el-table-column prop="style_no" label="款号" min-width="120" />
            <el-table-column prop="color" label="颜色" width="100" />
            <el-table-column prop="size" label="尺码" width="90" />
            <el-table-column prop="qty" label="数量" width="100" align="right" />
          </el-table>
        </div>
      </section-block>

      <!-- 附件档案 6 类（#76 加「客人 PO 原件」） -->
      <section-block title="▣ 附件档案" badge="6 类 · 多文件">
        <el-row :gutter="16">
          <el-col :span="8"><el-form-item label="彩稿"><file-upload v-model="form.att1" multiple :disabled="headerLocked" accept="image/*,application/pdf" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="大货尺寸表"><file-upload v-model="form.att2" multiple :disabled="headerLocked" accept="image/*,application/pdf,.xlsx,.xls" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="大货纸板"><file-upload v-model="form.att3" multiple :disabled="headerLocked" accept="image/*,application/pdf" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="包装资料"><file-upload v-model="form.att4" multiple :disabled="headerLocked" accept="image/*,application/pdf" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="填充量"><file-upload v-model="form.att5" multiple :disabled="headerLocked" accept="image/*,application/pdf,.xlsx,.xls" /></el-form-item></el-col>
          <!-- PO 里有价格，按敏感附件存（看要签名）；「导入客人 PO」会自动把原件挂到这里 -->
          <el-col :span="8"><el-form-item label="客人 PO 原件"><file-upload v-model="form.att6" multiple sensitive :disabled="headerLocked" accept=".xlsx,.xls,application/pdf,image/*" /></el-form-item></el-col>
        </el-row>
      </section-block>

    </el-form>
    <!-- 材料明细单独一个表单（#172）：已生成合同后抬头/矩阵仍锁，用料区要能放开。
         区里的按钮、批量设置这些没写 disabled 的控件跟随所在表单，拆开后它们跟 matReadonly 走；
         行内格子另按 rowLocked 逐格判（见 rowLocked 的注释） -->
    <el-form :model="form" label-width="104px" :disabled="matReadonly" class="form-body">
      <!-- 材料明细 -->
      <section-block title="▣ 材料明细" :badge="materialCount + ' 行'">
        <template #actions>
          <div class="mat-tools">
            <MaterialRowFinder :rows="form.materials" :table="materialLookupTable" name-key="itemName" detail-key="part" placeholder="搜索品名或部位" />
            <el-popover trigger="click" placement="bottom-end" width="min(304px, 94vw)" :persistent="false">
              <template #reference>
                <button type="button" class="mat-columns-trigger">
                  <el-icon><Setting /></el-icon>列设置<span v-if="hiddenMatCount">已隐藏 {{ hiddenMatCount }} 列</span>
                </button>
              </template>
              <!-- 使用独立显示控件，查看状态下也能切换列，不改变表单的编辑权限。 -->
              <div class="mat-columns">
                <div class="mat-columns-head">
                  <strong>显示列</strong>
                  <button type="button" @click="showAllMatColumns">全部显示</button>
                  <button type="button" @click="restoreMatColumns">恢复默认</button>
                </div>
                <div class="mat-columns-list">
                  <label v-for="c in optionalMatColumns" :key="c.key">
                    <input type="checkbox" :checked="matVisible(c.key)" @change="toggleMatColumn(c.key)" />{{ c.label }}
                  </label>
                </div>
                <div class="mat-columns-note">按账号在本机保存。隐藏列不影响合同和导出。</div>
              </div>
            </el-popover>
          </div>
        </template>
        <!-- #131 daisy：分批下合同的入口放在材料表正上方——勾选要先下的行、点生成。
             非草稿订单从列表只能进「查看」，所以这一栏不受 readonly 控制；顶部「生成合同」下拉保留 -->
        <div v-if="canGenContract" class="subtable-ops gen-ops">
          <el-button size="small" type="primary" :disabled="!selectedOpenMats.length || saving" :loading="generating" @click="onGenContract('material-selected')">
            {{ selectedOpenMats.length ? '为勾选的 ' + selectedOpenMats.length + ' 行生成材料合同' : '为勾选行生成材料合同' }}
          </el-button>
          <el-button size="small" plain :disabled="saving || generating" @click="onGenContract('material')">为未下单的材料生成</el-button>
          <el-button size="small" type="success" plain :disabled="saving || generating" @click="onGenContract('process')">生成加工合同</el-button>
          <span class="hint">按供应商分批生成，已订材料自动跳过。</span>
        </div>
        <QuoteMaterialsPicker v-if="canFillMaterials" :style-no="form.styleNo"
          :customer-id="orderCustomerId ?? quoteCustomerId" :quote-id="form.quoteId"
          :disabled="saving || generating" @fill="fillMaterials" />
        <div v-if="materialCount && matOpen" class="material-note">
          <span v-if="pendingMaterialSource">已从 {{ pendingMaterialSource }} 填入，请核对单位、供应商和采购量后点击「保存用料」。</span>
          <span v-else-if="hasAutoChanges">最终采购量已按新规则预填，保存用料后生效。</span>
          <span v-else-if="form.materials.some((m:any) => m.contracted)">绿色「已订」行已生成合同：可修改参数（不可删除），保存用料时可预览并勾选同步未签合同。</span>
          <span v-else>修改后请点击「保存用料」。</span>
        </div>
        <div v-if="!matReadonly" class="subtable-ops">
          <el-button size="small" :icon="Plus" @click="addMat">添加行</el-button>
          <el-tooltip placement="top" content="复制勾选的材料行插到各自下方（剥离已订状态，便于改颜色/部位/规格）">
            <el-button size="small" :icon="CopyDocument" :disabled="!selMats.length" @click="copyMats">复制行</el-button>
          </el-tooltip>
          <el-button size="small" :icon="Minus" :disabled="!selMats.length" @click="delMats">删除</el-button>
          <!-- 批量设置（滑雪服/大货几十行同供应商同单位同损耗场景，对照样衣反馈举一反三） -->
          <el-select v-model="batchField.supplier" size="small" filterable clearable placeholder="批量:供应商" style="width:170px">
            <el-option v-for="f in supplierFactories" :key="f.id" :label="f.name" :value="f.name" />
          </el-select>
          <el-input v-model="batchField.unit" size="small" placeholder="批量:单位" style="width:90px" />
          <label style="display:inline-flex;align-items:center;gap:6px;white-space:nowrap;font-size:13px">批量损耗率
            <el-input v-model.trim="batchField.loss" size="small" inputmode="decimal" placeholder="如 3" style="width:96px"><template #suffix>%</template></el-input>
          </label>
          <el-button size="small" :disabled="!selMats.length || (!batchField.supplier && !batchField.unit && batchField.loss === '')" @click="applyBatchMats">应用到所选{{ selMats.length ? `(${selMats.length})` : '' }}</el-button>
          <span class="hint">最终采购量默认向上取整。选「不取整」保留小数，清空手填值可恢复自动计算。</span>
        </div>
        <TableColumnScroll :table="materialLookupTable" />
        <div class="table-scroll">
          <!-- 【row-key 必须有】（#121）：el-table 对 :data 是 deep watch，展开面板里每敲一个字符
               （尺寸列写 row.sizeSpecs）都会触发 setData→updateExpandRows；element-plus 源码里
               无 rowKey 的分支是 expandRows=[] 直接清空——面板应声关闭、输入框连焦点一起没了，
               填 57.5 要重新点开 4 次。有 rowKey 则按键保留展开状态（store/expand.ts 实证）。 -->
          <el-table class="business-list-table order-materials" :data="form.materials" ref="materialLookupTable" :row-key="matRowKey" size="small" border v-keynav :row-class-name="matRowClass" @selection-change="(v: any[]) => selMats = v">
            <el-table-column type="expand" width="32" fixed="left">
              <template #default="{ row }">
                <div class="split-preview">
                  <template v-if="row.splitMode !== 'NONE' && row.splitMode !== 'PER_COLOR'">
                    <div class="split-title">分{{ splitLabel(row.splitMode) }}出量（某{{ splitLabel(row.splitMode) }}该料量=该{{ splitLabel(row.splitMode) }}数量×单件耗用×(1+损耗率)；生成材料合同时按此分行）{{ hasSizeDim(row.splitMode) ? '；「尺寸」列按码填（拉链/织带等），不填与门幅一致' : '' }}</div>
                    <el-table :data="splitPreview(row)" size="small" border style="max-width:760px">
                      <el-table-column prop="label" :label="splitDimLabel(row.splitMode)" width="120" />
                      <el-table-column prop="groupQty" label="件数" width="90" align="right" />
                      <el-table-column prop="qty" label="该料采购量" width="120" align="right" />
                      <el-table-column prop="formula" label="公式" min-width="180" />
                      <!-- 各码尺寸（用户反馈：拉链/织带按码不同尺寸）——占位=材料行门幅/尺寸，不填即与通用一致。
                           注意按 srow.size 存取而不是 srow.key：BY_BOTH 的 key 是「黑色 S」，而
                           size_specs 后端是按纯尺码「S」建表的，用 key 存会对不上、尺寸带不进合同 -->
                      <el-table-column v-if="hasSizeDim(row.splitMode)" label="尺寸" width="120">
                        <template #default="{ row: srow }">
                          <el-input v-if="!rowLocked(row)" v-model="row.sizeSpecs[srow.size]" size="small" :placeholder="row.width || '同门幅'" />
                          <span v-else>{{ row.sizeSpecs?.[srow.size] || row.width || '—' }}</span>
                        </template>
                      </el-table-column>
                    </el-table>
                    <div v-if="!splitPreview(row).length" class="hint">尺码数量搭配暂无{{ splitDimLabel(row.splitMode) }}数据，先在上方矩阵填写{{ row.splitMode === 'BY_BOTH' ? '（颜色与尺码都要填才成组）' : '' }}</div>
                  </template>
                  <span v-else-if="row.splitMode === 'PER_COLOR'" class="hint">按色单行：本行只代表「{{ row.color || '（未选颜色）' }}」一个颜色，采购量 = 该色 {{ colorPiecesOf(form.matrix.rows, row.color) }} 件 × 单件耗用 × (1+损耗率)；供应商/单价按本行填，生成材料合同时本行单独成一行。其它颜色各建一行（同名、选不同颜色）。</span>
                  <span v-else class="hint">该料不拆分（整单量核算）；选「按颜色/按尺码/颜色+尺码」后此处按矩阵出分行预览</span>
                </div>
              </template>
            </el-table-column>
            <el-table-column type="selection" width="38" fixed="left" />
            <el-table-column label="品名" class-name="mat-primary" min-width="150" fixed="left">
              <template #default="{ row }">
                <div class="mat-name">
                  <el-input v-model="row.itemName" :disabled="rowLocked(row)" size="small" />
                  <!-- 已生成合同的料标出来，未标 = 还没订（用户反馈 2026-08-03）；
                       底色之外再给标签，不单靠颜色传达信息 -->
                  <el-tooltip v-if="row.contracted" :content="contractedTip(row)" placement="top">
                    <el-tag type="success" size="small" effect="light" class="mat-tag">已订</el-tag>
                  </el-tooltip>
                </div>
              </template>
            </el-table-column>
            <el-table-column v-if="matVisible('part')" label="部位" width="90"><template #default="{ row }"><el-input v-model="row.part" :disabled="rowLocked(row)" size="small" /></template></el-table-column>
            <el-table-column v-if="matVisible('width')" label="门幅/尺寸" width="100"><template #header>门幅/<wbr>尺寸</template><template #default="{ row }"><el-input v-model="row.width" :disabled="rowLocked(row)" size="small" /></template></el-table-column>
            <el-table-column v-if="matVisible('color')" label="颜色" width="120">
              <template #default="{ row }">
                <!-- 按颜色/色码拆的行：颜色由矩阵决定，这格手填会误导（daisy 填的「咖色」≠矩阵的「浅棕18-1048」）-->
                <el-tooltip v-if="row.splitMode === 'BY_COLOR' || row.splitMode === 'BY_BOTH'" placement="top"
                  content="该料按数量搭配矩阵自动分色，颜色以矩阵为准，不用手填">
                  <el-tag size="small" effect="plain" type="success">自动分色</el-tag>
                </el-tooltip>
                <!-- 按色单行（#122）：一行一个颜色，只能从矩阵里选——手打的外号对不上矩阵，该色件数就是 0 -->
                <el-select v-else-if="row.splitMode === 'PER_COLOR'" v-model="row.color" @change="row.finalPurchase = ''" :disabled="rowLocked(row)" size="small" filterable placeholder="选矩阵颜色" style="width:100%"
                  :class="{ 'dev-warn': row.color && !matrixColors.includes(row.color) }">
                  <el-option v-for="c in matrixColors" :key="c" :label="c" :value="c" />
                </el-select>
                <el-input v-else v-model="row.color" :disabled="rowLocked(row)" size="small" />
              </template>
            </el-table-column>
            <el-table-column v-if="matVisible('composition')" label="成份" width="100"><template #default="{ row }"><el-input v-model="row.composition" :disabled="rowLocked(row)" size="small" /></template></el-table-column>
            <!-- 拉链三件套：报价带入、此处可改，生成合同时快照进合同行（供应商合同按真实版式各自成列）-->
            <el-table-column v-if="matVisible('puller')" label="拉头" width="88"><template #default="{ row }"><el-input v-model="row.puller" :disabled="rowLocked(row)" size="small" /></template></el-table-column>
            <el-table-column v-if="matVisible('zipperTeeth')" label="拉齿" width="88"><template #default="{ row }"><el-input v-model="row.zipperTeeth" :disabled="rowLocked(row)" size="small" /></template></el-table-column>
            <el-table-column v-if="matVisible('codeBand')" label="码带" width="88"><template #default="{ row }"><el-input v-model="row.codeBand" :disabled="rowLocked(row)" size="small" /></template></el-table-column>
            <el-table-column v-if="matVisible('supplier')" label="供应商" min-width="130"><template #default="{ row }"><el-select v-model="row.supplier" :disabled="rowLocked(row)" size="small" filterable clearable placeholder="从工厂库选(面/辅料)" style="width:100%"><el-option v-for="f in supplierFactories" :key="f.id" :label="f.name" :value="f.name" /></el-select></template></el-table-column>
            <el-table-column v-if="matVisible('unit')" label="单位" width="70"><template #default="{ row }"><el-input v-model="row.unit" :disabled="rowLocked(row)" size="small" /></template></el-table-column>
            <el-table-column v-if="matVisible('unitPrice')" align="right" class-name="mat-number" label="单价(元)" width="90"><template #default="{ row }"><el-input v-model="row.unitPrice" :disabled="rowLocked(row)" size="small" type="number" /></template></el-table-column>
            <el-table-column v-if="matVisible('netUsage')" align="right" class-name="mat-number" label="单件耗用" width="90"><template #default="{ row }"><el-input v-model="row.netUsage" :disabled="rowLocked(row)" size="small" /></template></el-table-column>
            <el-table-column v-if="matVisible('lossRate')" align="right" class-name="mat-number" label="损耗%" width="72"><template #default="{ row }"><el-input v-model="row.lossRate" :disabled="rowLocked(row)" size="small" /></template></el-table-column>
            <el-table-column v-if="matVisible('roundUp')" label="取整" width="92"><template #default="{ row }"><el-select v-model="row.roundUp" :disabled="rowLocked(row)" size="small" style="width:100%" clearable placeholder="自动"><el-option label="强制取整" :value="1" /><el-option label="不取整" :value="0" /></el-select></template></el-table-column>
            <el-table-column v-if="matVisible('splitMode')" label="拆分" width="100"><template #default="{ row }"><el-select v-model="row.splitMode" @change="row.finalPurchase = ''" :disabled="rowLocked(row)" size="small" style="width:100%"><el-option label="不拆" value="NONE" /><el-option label="按尺码" value="BY_SIZE" /><el-option label="按颜色" value="BY_COLOR" /><el-option label="颜色+尺码" value="BY_BOTH" /><el-option label="按色单行" value="PER_COLOR" /></el-select></template></el-table-column>
            <!-- 【分色要摆在面上】（#120 B改良版）：系统一直在按矩阵分色，但这列只显示整单总数，
                 分组藏在展开面板里——daisy 以为没分色，自己一色建一行，合同翻倍多签 20.2 万。
                 现在拆分行直接把各组量写在总数下面；矩阵分不出组时也明说，不再无声退回整单。 -->
            <el-table-column fixed="right" align="right" label="系统采购量" width="118">
              <template #default="{ row }">
                <span class="calc">{{ sysPurchase(row) }}</span>
                <div v-if="row.splitMode !== 'NONE'" class="split-mini" :class="{ warn: splitWarn(row) }">{{ splitSummary(row) }}</div>
              </template>
            </el-table-column>
            <el-table-column fixed="right" class-name="mat-final mat-number" align="right" label="最终采购量" width="120">
              <template #default="{ row }">
                <el-input :model-value="finalValue(row)" :disabled="rowLocked(row)" size="small" inputmode="decimal"
                  :class="{ 'dev-warn': deviated(row), 'manual-final': !rowLocked(row) && hasManual(row) }"
                  :title="hasManual(row) ? '手动填写，清空后恢复自动计算' : '按系统采购量自动计算'"
                  @update:model-value="editFinal(row, $event)" @blur="checkDeviation(row)" />
              </template>
            </el-table-column>
            <el-table-column v-if="editId && matVisible('shippedQty')" label="实际发货数量" width="145" align="right">
              <template #header>
                <el-tooltip content="按材料累计工厂实发量，含待审核批次，已驳回和撤回的批次不计。无可核对明细时显示横线。">
                  <span>实际发货<wbr>数量</span>
                </el-tooltip>
                <el-button link type="primary" :disabled="false" :loading="refreshingShipped" @click="refreshShipped">刷新</el-button>
              </template>
              <template #default="{ row }">{{ row.shippedQty ?? '—' }}</template>
            </el-table-column>
            <el-table-column v-if="matVisible('remark')" label="备注" min-width="100"><template #default="{ row }"><el-input v-model="row.remark" :disabled="rowLocked(row)" size="small" /></template></el-table-column>
            <el-table-column v-if="!matReadonly" label="操作" class-name="doc-action-cell" width="60" fixed="right">
              <template #default="{ $index }">
                <el-tooltip content="复制这一行插到下方（同一种料多个颜色可快速复制后修改颜色）" placement="top">
                  <el-button link size="small" @click="copyMatLine($index)">复制</el-button>
                </el-tooltip>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </section-block>

    </el-form>
    <el-form :model="form" label-width="104px" :disabled="readonly" class="form-body">
      <!-- 用料核算 -->
      <section-block title="▣ 用料核算" badge="">
        <el-form-item label="整单核算模式">
          <el-radio-group v-model="form.splitMode">
            <el-radio value="NONE">不拆分</el-radio>
            <el-radio value="BY_SIZE">按尺码</el-radio>
            <el-radio value="BY_COLOR">按颜色</el-radio>
            <el-radio value="BY_BOTH">颜色+尺码</el-radio>
          </el-radio-group>
        </el-form-item>
        <div class="hint">采购量公式：不拆分 = 大货总数×单件耗用×(1+损耗率)；按分码/分色分别出量；按色单行 = 该色件数×单件耗用×(1+损耗率)，一行一色、供应商与单价按行填（同一种料不同颜色不同供应商/单价时用）。分色或分码生成合同时，有单耗的材料按各组用量计算。</div>
      </section-block>
    </el-form>
    </div>

    <!-- #176：已生成合同/生产中的订单单独改客户 PO（放在表单外，别被表单的禁用带上） -->
    <el-dialog v-model="poEditVisible" title="修改客户 PO 号" width="480px" append-to-body>
      <el-input v-model="poEditValue" :maxlength="255" show-word-limit placeholder="多个 PO 用逗号分隔" />
      <div class="hint po-edit-hint">
        只改客户 PO，订单其它内容和已生成的合同、对账单不变。
        <el-button v-if="matrixPoNos.length" link type="primary" size="small" @click="fillPoEditFromMatrix">从 PO 列带入</el-button>
      </div>
      <template #footer>
        <el-button @click="poEditVisible = false">取消</el-button>
        <el-button type="primary" :loading="poSaving" :disabled="!poEditValue.trim()" @click="savePoEdit">保存</el-button>
      </template>
    </el-dialog>

    <!-- Excel 导入尺码数量搭配（设计稿 03：4 步 · 含 PO 维度） -->
    <CustomerPoDialog v-model="customerPoOpen" :id="editId||undefined" :style-no="form.styleNo" :pos="form.matrix.pos" @apply="applyCustomerPo" @manual="poDialog=true"/>
    <PoImportDialog v-model="poDialog" :customer-id="poCustomerId" :order-style-no="form.styleNo" :default-po="form.customerPo"
      :existing-rows="filledMatrixRows" @confirm="onPoImported" />
    <el-dialog v-model="excelDialog" title="Excel 导入尺码数量搭配" width="680px">
      <div class="excel-steps">
        <p>① 下载固定模板（列：款号/颜色/洗标号/尺码 + 各「PO号|目的地|收货人」列），用 Excel 打开按客户排期填好；旧版无洗标号的模板仍可导入；</p>
        <p>② <b>改完直接按保存</b>再上传即可（不用另存为 CSV）；手里的旧 CSV 模板照样能传；③ 系统校验（款号/尺码/数值，异常行红色标出）；④ 确认入库生成搭配表。</p>
      </div>
      <div class="excel-ops">
        <el-button size="small" @click="downloadTemplate">下载模板（Excel · 含当前矩阵）</el-button>
        <input ref="csvFileRef" type="file" accept=".xlsx,.csv,.txt" style="display:none" @change="onCsvPicked" />
        <el-button size="small" type="primary" plain @click="csvFileRef?.click()">上传（Excel / CSV）</el-button>
      </div>
      <template v-if="excelPreview">
        <div class="excel-check" :class="{ bad: excelErrors.length }">
          {{ excelErrors.length ? `✗ 发现 ${excelErrors.length} 处异常，请修正后重新上传：` : `✓ 校验通过：${excelPreview.rows.length} 行 × ${excelPreview.pos.length} 个 PO，总计 ${excelTotal}` }}
        </div>
        <ul v-if="excelErrors.length" class="excel-errors"><li v-for="(e, i) in excelErrors.slice(0, 8)" :key="i">{{ e }}</li></ul>
        <el-table v-else :data="excelPreview.rows.slice(0, 6)" size="small" border>
          <el-table-column prop="style_no" label="款号" min-width="110" />
          <el-table-column prop="color" label="颜色" width="90" />
          <el-table-column prop="article" label="洗标号" width="110" />
          <el-table-column prop="size" label="尺码" width="80" />
          <el-table-column v-for="(p, pi) in excelPreview.pos" :key="pi" :label="p.po_no" width="100" align="right">
            <template #default="{ row }">{{ row.qtys[pi] || 0 }}</template>
          </el-table-column>
        </el-table>
      </template>
      <template #footer>
        <el-button @click="excelDialog = false">取消</el-button>
        <el-button type="primary" :disabled="!excelPreview || !!excelErrors.length" @click="confirmExcel">确认入库</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="importDialog" title="从报价导入" width="480px">
      <!-- 远程搜索（同 #108）：报价已 117 条，本地过滤只能在前 100 条里找 -->
      <el-select
        v-model="importQuoteId" filterable remote reserve-keyword :remote-method="searchQuotes"
        :loading="quoteSearching" placeholder="输入报价单号 / 款号搜索" style="width:100%"
      >
        <!-- 只列可导入状态（与后端 A7 同口径）：昨天有人选了草稿报价、被拒后原地重试 10 次
             ——列一个必然被拒的选项还不说原因，等于给人挖坑（error_log id=16 实证）-->
        <el-option v-for="q in importableQuotes" :key="q.id" :label="`${q.quote_no} · ${q.style_no || ''}（${QUOTE_STATUS_LABEL[q.status as QuoteStatus] ?? q.status}）`" :value="q.id" />
      </el-select>
      <p class="hint" style="margin-top:6px">按报价单号或款号查找本公司报价。新订单需引用历史共享报价时，请在「客户报价」复制为本公司报价。</p>
      <p class="hint" style="margin-top:8px">带出款号/客户/中间商/最终买家 + 复制报价明细到材料明细（单件耗用=报价耗用），快照。新建页导入会先按该报价建立草稿订单。只列「已报价」及之后状态的报价；草稿报价请先在报价页发出。</p>
      <template #footer>
        <el-button @click="importDialog = false">取消</el-button>
        <el-button type="primary" :loading="importing" :disabled="!importQuoteId" @click="doImport">导入</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import OrderRevisionDialog from './OrderRevisionDialog.vue';
import CompanyTransferButton from '@/components/CompanyTransferButton.vue';
import type { TransferSource } from '@/api/companyScope';
import MaterialRowFinder from '@/components/MaterialRowFinder.vue';
import TableColumnScroll from '@/components/TableColumnScroll.vue';
import { useMaterialColumns } from './materialColumns';
import DocumentSectionMenu from '@/components/DocumentSectionMenu.vue';
import CompanyAssignmentHistory from '@/components/CompanyAssignmentHistory.vue';
import { dateOrNull, txt } from '@/utils/clearable';
import { INT_UNITS, splitLinesOf } from '@/utils/splitLines';
import { todayStr, fmtDateTime } from '@/utils/format';
import { errToast } from '@/api';
import { ref, shallowRef, reactive, computed, onMounted, onActivated, h } from 'vue';
import { useRoute, useRouter, type RouteLocationRaw } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import type { FormInstance, FormRules } from 'element-plus';
import { Back, Check, Plus, Minus, Download, Promotion, ArrowDown, Printer, RefreshLeft, CopyDocument, Setting } from '@element-plus/icons-vue';
import {checkPoPrices, mergePo, paymentRoutes, poAmounts, poPrice, type CustomerPo, type PoPrice} from './customerPo';
import CustomerPoDialog from './CustomerPoDialog.vue';
import OrderMaterialSyncDialog from './OrderMaterialSyncDialog.vue';
import { orderApi } from '@/api/order';
import QuoteMaterialsPicker from './QuoteMaterialsPicker.vue';
import DictSelect from '@/components/DictSelect.vue';
import { printOrder } from '@/utils/orderPrint';
import { num, checkNumericCells, type NumCol } from '@/utils/numGuard';
import { useFormDraft } from '@/utils/formDraft';
import { contractApi } from '@/api/contract';
import { quoteApi } from '@/api/quote';
import { useRemoteOptions, listParams } from '@/utils/remoteOptions';
import { halfFilledRows, halfFilledMessage, duplicateSplitGroups, duplicateSplitMessage } from '@/utils/lineCheck';
// 判断"这行人填过东西没有"的列；不含 lossRate（有默认值 3）
const ORDER_MAT_TOUCHED = ['part', 'width', 'color', 'composition', 'supplier', 'unit', 'unitPrice', 'netUsage', 'finalPurchase'];
import { settlementApi } from '@/api/settlement';
import { exportInvoiceApi } from '@/api/exportInvoice';
import { factoryApi } from '@/api/factory';
import FileUpload from '@/components/FileUpload.vue';
import PoImportDialog from '@/components/PoImportDialog.vue';
import { customsDocApi } from '@/api/customsDoc';
import { ORDER_STATUS_LABEL, QuoteStatus, UserRole, QUOTE_STATUS_LABEL, matrixColorsOf, colorPiecesOf, perColorRowErrors, draftOrderFromQuotePayload } from '@i9/types';
import { useAuthStore } from '@/stores/auth';
import { downloadBlob } from '@/utils/docExcel';

const SectionBlock = (props: { title: string; badge?: string }, { slots }: any) =>
  h('div', { class: 'section-block' }, [
    h('div', { class: 'section-head' }, [
      h('span', { class: 'section-title', role: 'heading', 'aria-level': 2, tabindex: -1, 'data-document-section': props.title }, props.title),
      props.badge ? h('span', { class: 'section-badge' }, props.badge) : null,
      slots.actions?.(),
    ]),
    h('div', { class: 'section-body' }, slots.default?.()),
  ]);

const materialLookupTable = ref<{ $el: HTMLElement } | null>(null);
const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();

// 三套脱敏打印(P3#32)。弹窗被浏览器拦截时 printOrder 会抛错,须 catch 提示用户允许弹窗(同报价/样衣侧)
async function onExportOrder(mode: string) {
  if (!editId.value) return;
  try {
    const res: any = await orderApi.get(editId.value);
    const { exportOrderExcel } = await import('@/utils/orderExcel');
    await exportOrderExcel(res.data ?? res, mode as any);
  } catch (e: any) { errToast(e?.response?.data?.msg ?? e?.message ?? '导出失败'); }
}
async function onPrintOrder(mode: string) {
  if (!editId.value) return;
  try { const res: any = await orderApi.get(editId.value); printOrder(res.data ?? res, mode as any); }
  catch (e: any) { errToast(e?.response?.data?.msg ?? e?.message ?? '打印失败'); }
}

// 生成合同入口（设计稿 合同 A1 主流程:订单侧拆单）。已下单/已生成合同/生产中都可以继续下（#128 分批）
// 修订模式（已下单/已生成合同/生产中）同样保留生成合同入口和分批勾选，不再只留在订单列表菜单里
const generating = ref(false);
const selectedOpenMats = computed(() => selMats.value.filter((r: any) => !r.contracted));
async function onGenContract(cmd: string) {
  if (!canGenContract.value || saving.value || generating.value) return;
  if (draft.isDirty()) {
    ElMessage.warning('请先保存订单变更和用料，再生成合同。');
    return;
  }
  if (cmd === 'process') {
    router.push({ path: '/contracts/new', query: { type: 'PROCESS', order_id: editId.value } });
    return;
  }
  // #128 分批下合同：勾了行就只为勾选的行生成；没勾 = 为还没下过合同的行生成。
  // 已下过合同的行（绿色「已订」）后端会跳过并报回来，这里提前算个数让人心里有数；同一供应商分批会得到多张合同。
  const bySelection = cmd === 'material-selected';
  const selected = bySelection ? selectedOpenMats.value.map((r: any) => Number(r.id)) : [];
  // 接口将空数组解释为「全部未订」，勾选模式必须保证有可生成的真实材料行。
  if (bySelection && !selected.length) { ElMessage.warning('请勾选未订材料。'); return; }
  if (selected.some((id: number) => !Number.isSafeInteger(id) || id < 1)) { ElMessage.warning('请先保存用料，再生成材料合同。'); return; }
  if (hasAutoChanges.value) {
    ElMessage.warning('请先保存用料，核对最终采购量后再生成材料合同。');
    return;
  }
  const already = form.materials.filter((r: any) => r.contracted).length;
  generating.value = true;
  try {
    await ElMessageBox.confirm(
      bySelection
        ? `仅为勾选的 ${selected.length} 行未订材料按供应商生成合同草稿。其余材料可分批生成。`
        : `将为订单里还没生成过合同的材料行按供应商分组，每个供应商各生成一张材料合同草稿${already ? `（已下单的 ${already} 行不再重复）` : ''}；分色/分码材料按尺码矩阵拆行。`,
      '生成材料合同', { type: 'info', confirmButtonText: '生成', cancelButtonText: '取消' },
    );
  } catch { generating.value = false; return; }
  try {
    const res: any = await contractApi.generateFromOrder(Number(editId.value), selected);
    const d = res?.data ?? res;
    const unmatched: string[] = d?.unmatched ?? [];
    const skipped: Array<{ item_name: string }> = d?.skipped ?? [];
    if (d?.created) ElMessage.success(`已生成 ${d.created} 张材料合同草稿${skipped.length ? `，跳过已下单的 ${skipped.length} 行` : ''}`);
    const notes: string[] = [];
    if (skipped.length) notes.push(`已生成过合同、本次跳过：${skipped.map((x) => x.item_name).join('、')}`);
    // 未匹配的供应商并非没生成：会挂到「待定供应商」占位合同上（合同页规则提示同此口径），确定后在草稿里改绑
    if (unmatched.length) notes.push(`以下供应商未在工厂库中登记，对应材料先挂在「待定供应商」占位合同上：${unmatched.join('、')}。请在基础资料·工厂库补录后到合同草稿里改绑。`);
    if (notes.length) ElMessageBox.alert(notes.join('；'), '生成结果', { type: 'warning' });
    else if (!d?.created) ElMessage.warning('没有可生成的材料行');
    if (d?.created || skipped.length) {
      selMats.value = [];
      try {
        await load();
        void loadDocLinks();
      } catch {
        loadFailed.value = true;
        errToast('合同处理完成，订单刷新失败。请刷新后核对已订材料，避免重复生成。');
      }
    }
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '生成失败');
  } finally { generating.value = false; }
}
// 只读=查看路由,或订单非草稿(非草稿仅可看不可改,与后端"只有草稿可编辑"一致,防误操作),
// 或本单没装载成功（B106：空白表单可编辑 + 可保存 = 一存就把矩阵和材料清空）
const readonly = computed(() => !!route.meta.readonly || loadFailed.value
  || (!!editId.value && !!form.status && form.status !== 'DRAFT'));
const transferSource = shallowRef<TransferSource>();
const editId = computed(() => (route.params.id ? Number(route.params.id) : null));
const { optionalMatColumns, hiddenMatCount, matVisible, toggleMatColumn, showAllMatColumns, restoreMatColumns } =
  useMaterialColumns(() => authStore.userId, () => !!editId.value);
// #172（10-23 老板拍板 A）：已生成合同/生产中的订单，还没下合同的材料行仍可改（抬头/矩阵照旧锁）。
// 角色与后端 PUT /orders/:id/materials 同一批（管理员/业务）；非草稿订单从列表进的是查看页，这里同样放开
const revisionDialog=ref<InstanceType<typeof OrderRevisionDialog>>();
const materialSyncDialog = ref<InstanceType<typeof OrderMaterialSyncDialog>>();
const pendingRevision=ref(false);
const reviewer=computed(()=>authStore.hasRole(UserRole.ADMIN)||authStore.hasRole(UserRole.SUPERVISOR));
const editor=computed(()=>authStore.hasRole(UserRole.ADMIN)||authStore.hasRole(UserRole.BUSINESS));
const showHistory=computed(()=>!!editId.value && !!form.status && form.status!=='DRAFT' && (editor.value||reviewer.value));
const matOpen = computed(() => !!editId.value && !loadFailed.value && editor.value && !settledAt.value
  && !pendingRevision.value && ['CONFIRMED', 'CONTRACTED', 'PRODUCING', 'DONE'].includes(form.status));
const canGenContract = computed(() => matOpen.value && authStore.canMenu('contracts'));
const revising=computed(()=>route.name==='OrderEdit' && matOpen.value);
const headerLocked=computed(()=>readonly.value&&!revising.value);
const matReadonly = computed(() => readonly.value && !matOpen.value);
// #176：未结清的已生成合同/生产中/已完成订单，查看页客户 PO 可单独改
const poEditable = computed(() => !revising.value && matOpen.value && ['CONTRACTED', 'PRODUCING', 'DONE'].includes(form.status));
/**
 * 这一行能不能改：整块只读时全锁；方案 B 放开未结清非草稿订单里已订材料行的编辑（删除仍拦截），
 * 草稿状态下若存在已订行继续保持锁定。
 */
const rowLocked = (row: any) => matReadonly.value || (form.status === 'DRAFT' && !!row?.contracted);
const modeLabel = computed(() => (headerLocked.value ? '查看' : editId.value ? '编辑' : '新建'));

// 报价下拉：远程搜索（口径与理由见 utils/remoteOptions.ts）。
// 直接用它的 options 当 quotes，不另存一份——另存的那份绕过 useRemoteOptions 的请求序号守卫（B147）
const { options: quotes, loading: quoteSearching, search: searchQuotes } = useRemoteOptions<any>({
  fetch: async (kw) => ((await quoteApi.list({ ...listParams(kw), scope: 'owned' })) as any).data ?? [],
});
/**
 * 选中报价带出的客户 ID（B105）。
 *
 * 【为什么不能保存时再去 quotes 里找】quotes 是远程搜索的结果，每搜一次就被整体替换：
 * 选好报价后又打开下拉搜了别的关键字，保存时 `quotes.find(...)` 就找不到那张了，
 * 于是报「请先选择关联报价单」——可框里明明还显示着它。所以选中那一刻就把客户记下来。
 */
const quoteCustomerId = ref<number | undefined>(undefined);
// 已存订单自己的客户（详情接口带回）。表单的 customerId 从没被赋过值，导入客人 PO 要按客户记列对应，得单独记下
const orderCustomerId = ref<number | undefined>(undefined);
// #76 F 已结清时间（详情接口带回；出口发票收齐 + 结算单全部确认时后端自动打上）
const settledAt = ref('');
function rememberQuoteCustomer(q: any) {
  const cid = q?.customer_id;
  if (cid !== undefined && cid !== null && String(cid) !== '') quoteCustomerId.value = Number(cid);
}
function onQuoteChange(id?: number) {
  if (id == null) { quoteCustomerId.value = undefined; return; }
  rememberQuoteCustomer(quotes.value.find((q: any) => String(q.id) === String(id)));
}
/**
 * 当前关联报价不在已搜到的那一批里时按 id 补拉进选项（B103）。
 * 报价页、合同页早就有这套（ensureSelectedOptions / ensureOrderOption），订单页一直没有——
 * 打开一张三个月前的订单，「关联报价单」框里显示的是裸数字 ID。
 */
async function ensureQuoteOption() {
  const qid = form.quoteId;
  if (qid == null) return;
  if (quotes.value.some((q: any) => String(q.id) === String(qid))) {
    onQuoteChange(qid);
    return;
  }
  try {
    // 静默：看不到这张报价（客户机密未授权，后端与「不存在」同响应）时只是回显裸 ID，
    // 不能冒「报价单 #377 不存在」的红字——2026-09-22 财务打开订单 120 实测到（B103 补拉引入）
    const res: any = await quoteApi.get(Number(qid), { silent: true });
    const q = res.data ?? res;
    if (q?.id != null) { quotes.value = [q, ...quotes.value]; rememberQuoteCustomer(q); }
  } catch { /* 补拉失败不阻断编辑，最多回显裸 ID（与修复前一致） */ }
}
const factories = ref<any[]>([]);
const supplierFactories = ref<any[]>([]);


// 尺码数量搭配矩阵（设计稿 03：行=款·色·尺码，列=各 PO（PO号/目的地/收货人），格=数量）
const emptyPo = () => ({ po_no: '', bds_order_no: '', destination: '', consignee: '' });
const emptyMatrixRow = (poCount: number) => ({ style_no: '', color: '', article: '', size: '', qtys: Array(poCount).fill('') });
const emptyMat = () => ({ id: undefined as number | undefined, itemName: '', part: '', width: '', color: '', composition: '', puller: '', zipperTeeth: '', codeBand: '', supplier: '', unit: '', unitPrice: '', netUsage: '', lossRate: 3, splitMode: 'NONE', finalPurchase: '', roundUp: null, remark: '', sizeSpecs: {} as Record<string, string>, contracted: false, contracts: [] as Array<{ id: number; contract_no: string }> });
const form = reactive<any>({
  remark:'', orderNo: '', quoteId: undefined, customerPo: '', bdsOrderNo: '', styleNo: '', unitPrice: '', currency: 'USD',
  deliveryDate: '', commissionRate: 0, factoryId: undefined, middlemanName: '', buyerName: '',
  // 本地日期（B097）：toISOString 是 UTC 日期，早 8 点前建的单制单日期会是昨天
  salesperson: '', makeDate: todayStr(), splitMode: 'NONE', status: '',
  att1: '', att2: '', att3: '', att4: '', att5: '', att6: '',
  matrix: { pos: [emptyPo()], rows: [emptyMatrixRow(1)] }, materials: [emptyMat()],
});
// 本地草稿：输入自动暂存，保存报错/误关页面可恢复；保存成功清除
const draft = useFormDraft(`order:${route.fullPath}`, form);

const rowTotal = (row: any) => (row.qtys ?? []).reduce((s: number, q: any) => s + (Number(q) || 0), 0);
const qtyTotal = computed(() => form.matrix.rows.reduce((s: number, r: any) => s + rowTotal(r), 0));
// 表尾：各 PO 合计 + 总计（设计稿：改动实时重算）
// 固定列数不手写死，以模板列定义为单一来源：「各PO合计」放「款号」列下，PO 列从「尺码」列之后开始。
// （曾因模板新增「洗标号/Article」列而此处写死的 3/4 未同步，整行错位一列——增删固定列务必只改模板）
function matrixSummary({ columns }: any) {
  const labelIdx = columns.findIndex((c: any) => c.label === '款号');
  const poStart = columns.findIndex((c: any) => c.label === '尺码') + 1;
  return columns.map((_: any, i: number) => {
    if (i === labelIdx) return '各PO合计';
    if (i < poStart) return '';
    if (i === columns.length - 1) return String(qtyTotal.value);
    const pi = i - poStart;
    return String(form.matrix.rows.reduce((s: number, r: any) => s + (Number(r.qtys?.[pi]) || 0), 0));
  });
}
// 总数量搭配（不分 PO）：按款·色·码汇总所有 PO（设计稿：回填大货总数量）
const summaryRows = computed(() => {
  const map = new Map<string, any>();
  for (const r of form.matrix.rows) {
    const qty = rowTotal(r);
    if (!qty) continue;
    const key = `${r.style_no}|${r.color}|${r.size}`;
    const cur = map.get(key) ?? { style_no: r.style_no, color: r.color, size: r.size, qty: 0 };
    cur.qty += qty;
    map.set(key, cur);
  }
  return [...map.values()];
});
// 分色/分码出量预览（设计稿：某色该料量 = 该色数量×单件耗用×(1+损耗率)；整数类向上取整）
// 【必须与后端 contract.service.expandMaterialLines 的分组口径逐字一致】
// 这里是预览、那里是真出合同行，两边算不一样就是"看到的和生成的对不上"。
// BY_BOTH 的 key 用「颜色 空格 尺码」，颜色或尺码缺一个就跳过该行（拼出"黑色 "这种空维度没意义）。
// key 只用于分组、label 只用于显示——两者必须分开：
// 颜色里本来就带空格（导入的色号形如「10 White 增白色」），用拼串当 key 会有歧义；
// 而 JSON 串又不能直接印给用户看。后端 expandMaterialLines 用同样的 JSON key 分组。
function splitKeyOf(mode: string, r: any): { key: string; label: string; color: string; size: string } {
  const color = String(r?.color ?? '').trim();
  const size = String(r?.size ?? '').trim();
  if (mode === 'BY_COLOR') return { key: color, label: color, color, size: '' };
  if (mode === 'BY_SIZE') return { key: size, label: size, color: '', size };
  const both = color && size;
  return { key: both ? JSON.stringify([color, size]) : '', label: both ? `${color} ${size}` : '', color, size };
}
/** 材料行（页面 camelCase）→ 共享拆行工具认的 snake_case 形状，保证与合同/打印一个口径 */
function toSplitRow(mat: any) {
  return {
    split_mode: mat.splitMode, net_usage: mat.netUsage, loss_rate: mat.lossRate,
    // 后端的「已核算采购量」= final_purchase>0 ? final_purchase : total_purchase；
    // 页面上 total_purchase 的对应物就是 sysPurchase(mat)
    final_purchase: Number(finalValue(mat)) || 0, total_purchase: sysPurchase(mat),
    round_up: mat.roundUp, unit: mat.unit, color: mat.color, size_specs: mat.sizeSpecs,
  };
}
function splitPreviewOf(mat: any) {
  const groups = new Map<string, number>();
  const dims = new Map<string, { color: string; size: string; label: string }>();
  for (const r of form.matrix.rows) {
    const { key, label, color, size } = splitKeyOf(mat.splitMode, r);
    const qty = rowTotal(r);
    if (!key || !qty) continue;
    groups.set(key, (groups.get(key) ?? 0) + qty);
    if (!dims.has(key)) dims.set(key, { color, size, label });
  }
  const per = Number(mat.netUsage) || 0;
  const loss = 1 + (num(mat.lossRate) ?? 3) / 100;
  const shouldRound = mat.roundUp === 1 || mat.roundUp === 0 ? mat.roundUp === 1 : !!(mat.unit && INT_UNITS.includes(mat.unit));
  // 【各组出量交给共享的 splitLinesOf 算】（B104）：单件耗用为空时后端是**按件数占比分摊已核算采购量**，
  // 这里原来直接乘 0 —— 于是「只填最终采购量、没填单耗」的料在展开面板里每组都是 0，生成的合同却是有量的。
  const qtyByKey = new Map(splitLinesOf(toSplitRow(mat), form.matrix.rows).map((l) => [l.key, l.qty]));
  const base = Number(finalValue(mat)) || sysPurchase(mat) || 0;
  return [...groups].map(([key, groupQty]) => {
    const d = dims.get(key) ?? { color: '', size: '', label: key };
    return {
      key, ...d, groupQty, qty: qtyByKey.get(key) ?? 0,
      formula: per > 0
        ? `${groupQty} × ${per} × ${loss.toFixed(2)}${shouldRound ? ' ↑取整' : ''}`
        : `未填单件耗用，按件数占比分摊采购量 ${base}`,
    };
  });
}
/**
 * 分组出量预览（模板里每行要读两三次）。
 * 【为什么要缓存】（B150）el-table 对 :data 是深监听，矩阵 60 行 × 材料 30 行时，在任一格里每敲一个字符
 * 都会把每行的分组重算两三遍（约 5000 次），输入明显发滞。这里整表算一次、模板只做 Map 查询。
 */
const splitPreviewCache = computed(() => {
  const m = new Map<any, ReturnType<typeof splitPreviewOf>>();
  for (const row of form.materials) {
    if (row?.splitMode && row.splitMode !== 'NONE' && row.splitMode !== 'PER_COLOR') m.set(row, splitPreviewOf(row));
  }
  return m;
});
function splitPreview(mat: any) {
  return splitPreviewCache.value.get(mat) ?? [];
}
/** 分组摘要（摆在「系统采购量」下面）：最多点 3 组，多了给总数——细节仍看展开面板 */
/** 按色单行的小字：该色件数；同名的按色单行没把矩阵颜色建全时提示（不拦，可能确实只用于部分颜色） */
function perColorSummary(row: any): string {
  if (!row.color) return '请选颜色';
  const pieces = colorPiecesOf(form.matrix.rows, row.color);
  if (!pieces) return `「${row.color}」矩阵里没有件数`;
  const name = String(row.itemName ?? '').trim();
  const covered = form.materials
    .filter((m: any) => m.splitMode === 'PER_COLOR' && String(m.itemName ?? '').trim() === name)
    .map((m: any) => String(m.color ?? '').trim());
  const missing = matrixColors.value.filter((c) => !covered.includes(c));
  return `该色 ${pieces} 件` + (missing.length ? `；未建：${missing.join('、')}` : '');
}
function splitWarn(row: any): boolean {
  return row.splitMode === 'PER_COLOR' ? !colorPiecesOf(form.matrix.rows, row.color) : !splitPreview(row).length;
}
function splitSummary(row: any): string {
  if (row.splitMode === 'PER_COLOR') return perColorSummary(row);
  const gs = splitPreview(row);
  if (!gs.length) return '矩阵未分出组，按整单计';
  const head = gs.slice(0, 3).map((g: any) => `${g.label} ${g.qty}`).join(' / ');
  return gs.length > 3 ? `${head} 等 ${gs.length} 组` : head;
}
const splitLabel = (m: string) => (m === 'BY_COLOR' ? '色' : m === 'BY_SIZE' ? '码' : '色分码');
const splitDimLabel = (m: string) => (m === 'BY_COLOR' ? '颜色' : m === 'BY_SIZE' ? '尺码' : '颜色+尺码');
// 「尺寸」列（拉链/织带按码不同尺寸）只要拆分维度里含尺码就该出现
const hasSizeDim = (m: string) => m === 'BY_SIZE' || m === 'BY_BOTH';
const statusLabel = computed(() => (ORDER_STATUS_LABEL as any)[form.status] ?? '');
const matrixColors = computed(() => matrixColorsOf(form.matrix.rows));
const materialQty = computed(() => matOpen.value && JSON.stringify(form.matrix) === originalMatrix ? originalQty : qtyTotal.value);
function sysPurchase(row: any) {
  const per = (Number(row.netUsage) || 0) * (1 + (num(row.lossRate) ?? 3) / 100);
  // 按色单行的基数是该色件数（与后端 buildMaterials 同口径）
  const base = row.splitMode === 'PER_COLOR' ? colorPiecesOf(form.matrix.rows, row.color)
    : materialQty.value;
  let v = base * per;
  const shouldRound = row.roundUp === 1 || row.roundUp === 0
    ? row.roundUp === 1
    : !!(row.unit && INT_UNITS.includes(row.unit));
  // 精度跟库里一致（B151）：order.service 存的是 4 位，页面按 2 位显示的话，
  // 「系统采购量」与库里的 total_purchase 对不上，±10% 偏离校验的基数也跟着差一截
  v = shouldRound ? Math.ceil(+v.toFixed(8)) : +v.toFixed(4);
  return v;
}
// 只把手填值放进表单。自动值随件数、损耗或单耗变化，不触发「有用料未保存」。
const editingFinal = shallowRef<any>(null);
const hasManual = (row: any) => row.finalPurchase != null && String(row.finalPurchase).trim() !== '';
const matFormulaKey = (r: any) =>
  [Number(r.netUsage ?? 0), Number(r.lossRate ?? 0), r.unit ?? '', r.splitMode ?? 'NONE', r.color ?? '', r.roundUp ?? ''].join('|');
function finalValue(row: any) {
  if (rowLocked(row)) return row.savedFinal ?? row.finalPurchase ?? '';
  if (editingFinal.value === row || hasManual(row)) return row.finalPurchase;
  if (row.contracted && row.savedFinal != null && row.savedFormula === matFormulaKey(row)) {
    return row.savedFinal;
  }
  const system = sysPurchase(row);
  return system > 0 ? (row.roundUp === 0 ? system : Math.ceil(system)) : '';
}
function editFinal(row: any, amount: string) {
  if (rowLocked(row)) return;
  editingFinal.value = row;
  row.finalPurchase = amount;
}
function savedOverride(m: any) {
  if (!(Number(m.final_purchase) > 0)) return '';
  // 老单没有来源标记。只要不同于原系统量就保留，含手工填入的整米数。
  const manual = m.final_purchase_manual == null
    ? Number(m.final_purchase) !== Number(m.total_purchase)
    : Number(m.final_purchase_manual) === 1;
  return manual ? m.final_purchase : '';
}
const hasAutoChanges = computed(() => form.materials.some((row: any) =>
  row.id && row.savedFinal !== undefined && !row.contracted && !rowLocked(row) && !hasManual(row) && Number(finalValue(row)) !== Number(row.savedFinal || 0)));
function deviated(row: any) {
  const sys = sysPurchase(row); const fin = Number(row.finalPurchase);
  return row.finalPurchase !== '' && sys > 0 && Math.abs(fin - sys) / sys > 0.1;
}
async function checkDeviation(row: any) {
  if (editingFinal.value !== row) return;
  editingFinal.value = null;
  if (!String(row.finalPurchase).trim() || Number(row.finalPurchase) === 0) row.finalPurchase = '';
  if (deviated(row)) {
    try {
      await ElMessageBox.confirm(`最终采购量偏离系统值超 ±10%（系统 ${sysPurchase(row)}，当前 ${row.finalPurchase}），确认？`, '二次确认', { type: 'warning' });
    } catch { row.finalPurchase = ''; }
  }
}

const formRef = ref<FormInstance>();
const saving = ref(false);
const selSizes = ref<any[]>([]); const selMats = ref<any[]>([]);
const importDialog = ref(false);
const importing = ref(false);   // 导入进行中：按钮 :loading，慢网络下再点一次不会又建一张草稿单（B110 同类）
// 参考数据/单据装载失败（B106）：接口挂了就停在空白表单上，且 form.status 为空导致 readonly=false 仍可编辑，
// 补几个必填项一保存就把矩阵和材料清空。装载失败时整页转只读并说明。
const loadFailed = ref(false);
// 可导入的报价（与后端 importFromQuote 的 A7 校验同一份口径：QUOTED/ADJUSTING/ORDERED）。
// 草稿报价不列——列出来也必被后端拒，只会让人反复撞墙
const IMPORTABLE_QUOTE_STATUSES: string[] = [QuoteStatus.QUOTED, QuoteStatus.ADJUSTING, QuoteStatus.ORDERED];
const importableQuotes = computed(() => quotes.value.filter((q: any) => IMPORTABLE_QUOTE_STATUSES.includes(q.status))); const importQuoteId = ref<number>();
const rules: FormRules = {
  customerPo: [{ required: true, message: '请输入客户PO号', trigger: 'blur' }],
  styleNo: [{ required: true, message: '请输入客户款号', trigger: 'blur' }],
  deliveryDate: [{ required: true, message: '请选择约定交期', trigger: 'change' }],
};

function addMatrixRow() { form.matrix.rows.push(emptyMatrixRow(form.matrix.pos.length)); }
/**
 * 复制尺码数量行（#175 EVA）：插在原行正下方，带上款号/颜色/洗标号。
 * 【尺码和数量不跟着复制】复制的目的就是改尺码；数量照抄的话，忘改一格大货总数就多算一遍、采购量跟着多
 */
function copyMatrixRows() {
  const idxs = form.matrix.rows
    .map((r: any, i: number) => (selSizes.value.includes(r) ? i : -1))
    .filter((i: number) => i >= 0)
    .sort((a: number, b: number) => b - a); // 从后往前插，前面的下标不受影响
  for (const i of idxs) {
    const src = form.matrix.rows[i];
    form.matrix.rows.splice(i + 1, 0, {
      ...emptyMatrixRow(form.matrix.pos.length), style_no: src.style_no, color: src.color, article: src.article,
      // 调整 PO 分配时尺码是锁的、复制是为了改洗标号，尺码要跟着带上
      ...(poAllocEditing.value ? { size: src.size } : {}),
    });
  }
}
// #177（11-04 老板拍板）：已生成合同/生产中的订单「调整 PO 分配」。每个款·色·码的合计必须不变（后端会校验，
// 这里先算出来给业务看，对不上不让保存）；不动材料、合同、金额
const poAllocEditing = ref(false);
const poAllocBase = ref(new Map<string, number>());
const mxLocked = computed(() => headerLocked.value && !poAllocEditing.value);
const mxKey = (r: any) => [r.style_no, r.color, r.size].map((v) => String(v ?? '').trim()).join(' / ');
function mxTotals(rows: any[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rows) {
    const q = rowTotal(r);
    if (q) m.set(mxKey(r), (m.get(mxKey(r)) ?? 0) + q);
  }
  return m;
}
const poAllocDiffs = computed<string[]>(() => {
  if (!poAllocEditing.value) return [];
  const base = poAllocBase.value;
  const now = mxTotals(form.matrix.rows);
  return [...new Set([...base.keys(), ...now.keys()])]
    .filter((k) => (base.get(k) ?? 0) !== (now.get(k) ?? 0))
    .map((k) => `${k} 原 ${base.get(k) ?? 0} 件，现在 ${now.get(k) ?? 0} 件`);
});
function startPoAlloc() { poAllocBase.value = mxTotals(form.matrix.rows); poAllocEditing.value = true; }
async function cancelPoAlloc() { poAllocEditing.value = false; await load(); }
async function savePoAlloc() {
  if (saving.value || !editId.value) return;
  if (!validPoColumns()) return;
  if (poAllocDiffs.value.length) { ElMessage.error('每个款·色·码的合计不能变，请先调平'); return; }
  if (form.matrix.pos.some((p: any) => !String(p.po_no ?? '').trim())) { ElMessage.error('每个 PO 列都要填 PO 号'); return; }
  saving.value = true;
  try {
    await orderApi.updatePoAllocation(editId.value, buildDto().matrix_data);
    ElMessage.success('PO 分配已保存');
    poAllocEditing.value = false;
    await load();
    draft.markClean();
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '保存失败');
  } finally { saving.value = false; }
}
function delMatrixRows() {
  form.matrix.rows = form.matrix.rows.filter((r: any) => !selSizes.value.includes(r));
  if (!form.matrix.rows.length) form.matrix.rows.push(emptyMatrixRow(form.matrix.pos.length));
}
// 旧订单仅有表头价格。进入多 PO 模式前先把原价格固定在原列，之后按列编辑。
function columnPrice(p: any): PoPrice {
  if (!multiplePos.value) return poPrice(form.unitPrice, form.currency);
  return poPrice(p.unit_price === undefined ? form.unitPrice : p.unit_price, p.currency ?? form.currency);
}
const orderTotals = computed(() => poAmounts(form.matrix.pos.map(columnPrice), form.matrix.rows));
function showSinglePrice() {
  const p = form.matrix.pos[0];
  if (multiplePos.value || !p) return;
  if (p.unit_price !== undefined) form.unitPrice = p.unit_price ?? '';
  if (p.currency) form.currency = p.currency;
}
// 老订单可能只在表头记录一个 BDS 号，追加前将已知编号保留在原列。
function existingColumn(p:any) {
  const column={...p,...columnPrice(p)};
  if (!multiplePos.value) {
    if (!column.po_no && (qtyTotal.value || originalQty) && !codeSeparator.test(form.customerPo)) column.po_no=form.customerPo.trim();
    if (column.po_no && !column.original_po_no && column.headerOriginalPo) column.original_po_no=column.headerOriginalPo;
  }
  if (!column.bds_order_no && form.bdsOrderNo && !codeSeparator.test(form.bdsOrderNo)
    && !form.matrix.pos.some((v:any)=>v.bds_order_no)) column.bds_order_no=form.bdsOrderNo.trim();
  return column;
}
// 历史订单若只有总数，仅当原 PO 唯一时才能把原数量放回该列。未知颜色和尺码留空。
function matrixForAppend() {
  const pos=form.matrix.pos.map(existingColumn), rows=form.matrix.rows;
  if (codeSeparator.test(form.bdsOrderNo) && !pos.some((p:any)=>p.bds_order_no))
    throw new Error('请先核对原订单各列的 BDS 订单号。');
  if (!editId.value || !originalQty) return {pos,rows};
  const unallocated='请先在「尺码数量搭配」中核对原 PO 和数量，避免覆盖原订单。';
  if (qtyTotal.value) {
    if (qtyTotal.value!==originalQty && JSON.stringify(form.matrix)===originalMatrix) throw new Error(unallocated);
    return {pos,rows};
  }
  const po=String(pos[0]?.po_no||'').trim();
  const header=form.customerPo.trim();
  if (pos.length!==1 || !po || po===PO_PLACEHOLDER || codeSeparator.test(po) || codeSeparator.test(header)
    || (header && header.toUpperCase()!==po.toUpperCase()) || rows.length!==1
    || !Number.isSafeInteger(originalQty) || originalQty<=0) throw new Error(unallocated);
  return {pos,rows:[{...rows[0],style_no:rows[0].style_no||form.styleNo,qtys:[originalQty]}]};
}
function addPoCol() {
  if (!poAllocEditing.value && !qtyTotal.value && originalQty && !multiplePos.value && !codeSeparator.test(form.customerPo)) {
    try { form.matrix=matrixForAppend(); }
    catch(e) { errToast((e as Error).message); return; }
  } else form.matrix.pos=form.matrix.pos.map(existingColumn);
  form.matrix.pos.push({ ...emptyPo(), ...poPrice(form.unitPrice, form.currency) });
  for (const r of form.matrix.rows) r.qtys.push('');
}
function delPoCol(pi: number) {
  form.matrix.pos.splice(pi, 1);
  showSinglePrice();
  for (const r of form.matrix.rows) r.qtys.splice(pi, 1);
  syncPoHeader('po_no');
  syncPoHeader('bds_order_no');
}
function addMat() { form.materials.push(emptyMat()); }
// 已生成合同的材料行上浅绿底（未标 = 还没订）；标签在品名列，色弱用户不靠底色也能分辨
function matRowClass({ row }: { row: any }) { return row.contracted ? 'mat-contracted' : ''; }
// 「已订」提示的合同号。合同挂在别的订单名下（几张订单的料合进一张合同）时点明是哪张订单，
// 不然业务在本订单的合同里找不到它（11-03 起这类行也算已订）
function contractedTip(row: any): string {
  const nos = (row.contracts || []).map((c: any) => (c.order_id != null && c.order_no && Number(c.order_id) !== Number(editId.value)
    ? `${c.contract_no}（挂在订单 ${c.order_no} 名下）` : c.contract_no));
  return `已生成合同：${nos.join('、') || '—'}`;
}
// 批量设置 供应商/单位/损耗%（几十行同值场景，与样衣批量供应商同款）
const batchField = reactive({ supplier: '', unit: '', loss: '' });
function applyBatchMats() {
  // #172：已生成合同的订单里，「已订」行是锁的，批量设置跳过它们
  if (batchField.loss !== '' && !/^\d+(\.\d+)?$/.test(batchField.loss)) {
    ElMessage.warning('损耗率请填写非负数字，如 3 表示 3%。'); return;
  }
  const targets = selMats.value.filter((r: any) => !rowLocked(r));
  const skipped = selMats.value.length - targets.length;
  for (const r of targets) {
    if (batchField.supplier) r.supplier = batchField.supplier;
    if (batchField.unit) r.unit = batchField.unit;
    if (batchField.loss !== '') r.lossRate = batchField.loss;
  }
  ElMessage.success(`已批量设置 ${targets.length} 行${skipped ? `（${skipped} 行已生成合同，未改）` : ''}`);
}
/**
 * 复制材料行（#118 daisy：「TC底PU 下合同有黑/酒红/咖三色，报价只有黑色」——
 * 复制整行改个颜色，别逐格重打）。
 * 【必须剥掉 id 和已订标记】行上的 id 是数据库行主键，后端按 id **原地更新**：
 * 带着 id 复制等于两行写同一条记录，后存的覆盖先存的、静默丢一行；
 * contracted/contracts 是「已订」绿标，新行还没下过单，继承过来会误导。
 */
// 材料行的稳定 row-key：用 WeakMap 发号，不往行对象塞字段——塞了会进保存载荷/复制逻辑，
// 而且渲染期改响应式对象有触发重渲染循环的风险。新建/带入/复制出的新对象自动拿到新号。
const matUidMap = new WeakMap<object, number>();
let matUidSeq = 0;
function matRowKey(r: object): string {
  let u = matUidMap.get(r);
  if (!u) { u = ++matUidSeq; matUidMap.set(r, u); }
  return String(u);
}

function cloneMatRow(src: any) {
  return {
    ...src,
    id: undefined,
    finalPurchase: '',
    savedFinal: undefined,
    savedFormula: undefined,
    shippedQty: undefined,
    contracted: false,
    contracts: [],
    sizeSpecs: src.sizeSpecs ? { ...src.sizeSpecs } : {},
  };
}

function copyMatLine(idx: number) {
  const src = form.materials[idx];
  if (!src) return;
  form.materials.splice(idx + 1, 0, cloneMatRow(src));
}

function copyMats() {
  const picked = [...selMats.value];
  if (!picked.length) return;
  // 按原表行号倒序插在各自正下方，避免多选顺序与行序不一致导致插错位置
  const ordered = picked
    .map((src) => ({ src, idx: form.materials.indexOf(src) }))
    .filter((x) => x.idx >= 0)
    .sort((a, b) => b.idx - a.idx);
  for (const { src, idx } of ordered) {
    form.materials.splice(idx + 1, 0, cloneMatRow(src));
  }
  ElMessage.success(`已复制 ${ordered.length} 行`);
}
/**
 * 删除勾选的材料行。
 * 【已生成合同的行删不掉】后端会拦（400「已生成合同不能删除」）：合同行还挂着它的 order_material_id，
 * 删了订单侧的料，合同那边的溯源就悬空了。按「没权限就隐藏，别让后端报错」的口径，前端先挑出来不删并点名，
 * 勾选框保留（批量设置供应商/单位还要用）。要真删就先处理对应合同。
 */
function delMats() {
  const picked = selMats.value;
  const locked = picked.filter((r: any) => r.contracted);
  const removable = picked.filter((r: any) => !r.contracted);
  if (locked.length) {
    const names = locked.map((r: any) => r.itemName || '（未填品名）').slice(0, 3).join('、');
    ElMessage.warning(`${names}${locked.length > 3 ? ` 等 ${locked.length} 行` : ''} 已生成合同，不能删除，请先处理对应合同`);
  }
  if (!removable.length) return;
  form.materials = form.materials.filter((r: any) => !removable.includes(r));
  if (!form.materials.length) form.materials.push(emptyMat());
}

/**
 * 装载参考数据。
 * 【每一路各自 catch】（B106）原来是裸 Promise.all：工厂接口偶发 500 就整个 reject，
 * 连带后面的 load() 不执行，编辑页停在空白表单上还能保存 —— 一存就把矩阵和材料清空。
 * 下拉少几个选项是小事，单据本身必须照常装载。
 */
const refreshingShipped = ref(false);
async function refreshShipped() {
  const id = editId.value;
  if (!id || refreshingShipped.value) return;
  refreshingShipped.value = true;
  try {
    const res: any = await orderApi.get(id);
    if (id !== editId.value) return;
    const qty = new Map((res.data ?? res).materials.map((r:any) => [String(r.id), r.shipped_qty]));
    const dirty = draft.isDirty();
    for (const m of form.materials) if (m.id) m.shippedQty = qty.get(String(m.id));
    if (!dirty) draft.markClean();
  } catch { ElMessage.warning('实际发货数量刷新失败，请重试'); }
  finally { refreshingShipped.value = false; }
}
onActivated(() => { if (form.orderNo) void refreshShipped(); });

async function loadRefs() {
  // 生产工厂只选「委外加工商」(设计稿 订单 B3)；材料供应商从工厂库全量点选(设计稿 订单 B9)
  const failed: string[] = [];
  const [, fs, allF] = await Promise.all([
    searchQuotes('').catch(() => { failed.push('报价'); }),   // 报价下拉走远程搜索，这里只先摆最近一批
    factoryApi.select('OUTSOURCE').catch(() => { failed.push('生产工厂'); return { data: [] }; }),
    factoryApi.select('FABRIC,ACCESSORY').catch(() => { failed.push('材料供应商'); return { data: [] }; }), // 只可从工厂库点选且限面/辅料(总览走查P1#13)
  ]);
  factories.value = (((fs as any).data ?? fs) as any[]) ?? [];
  supplierFactories.value = (((allF as any).data ?? allF) as any[]) ?? [];
  if (failed.length) ElMessage.warning(`${failed.join('、')}下拉加载失败，可刷新页面重试；单据内容不受影响`);
}
const flags = reactive({ sourceQuoteChanged: false, usageEstimated: false });

// —— 关联单据(单据间快速跳转)——
const quoteNo = ref('');
const relContracts = ref<any[]>([]);
const relSettlements = ref<any[]>([]);
const relInvoices = ref<any[]>([]);
const relCustomsDocs = ref<any[]>([]); // #76 D 这张订单的清关单据存档
const docLinksLoading = ref(false);

const docLinks = computed(() => {
  const out: Array<{ key: string; text: string; to: RouteLocationRaw; type: 'primary' | 'success' | 'warning' | 'info' }> = [];
  // 上游·报价:quote_no 拿不到也要出链接,退化成 ID 兜底(合同无 /view 路由,ContractEdit 兼作查看)
  if (form.quoteId) {
    out.push({
      key: `q${form.quoteId}`, type: 'primary',
      text: quoteNo.value ? `报价 ${quoteNo.value}` : `报价 #${form.quoteId}`,
      to: { name: 'QuoteEdit', params: { id: form.quoteId } },
    });
  }
  // 下游·合同:一张订单可有多张(材料/加工/补料)
  for (const c of relContracts.value) {
    out.push({
      key: `c${c.id}`, type: 'warning',
      text: `合同 ${c.contract_no || `#${c.id}`}`,
      to: { name: 'ContractEdit', params: { id: c.id } },
    });
  }
  for (const s of relSettlements.value) {
    out.push({
      key: `s${s.id}`, type: 'success',
      text: `结算 ${s.settlement_no || `#${s.id}`}`,
      to: { name: 'SettlementView', params: { id: s.id } },
    });
  }
  for (const i of relInvoices.value) {
    out.push({
      key: `i${i.id}`, type: 'info',
      text: i.invoice_no ? `出口合同号 ${i.invoice_no}` : `出口发票 #${i.id}`,
      to: { name: 'ExportInvoiceView', params: { id: i.id } },
    });
  }
  // #76 D：存过的清关单据（一张 chip 汇总，点进清关工具只看这张订单的存档）
  if (relCustomsDocs.value.length) {
    out.push({
      key: 'cd', type: 'info',
      text: `清关单据 ${relCustomsDocs.value.length} 份`,
      to: { path: '/ai-tools/customs-docs', query: { order_id: String(editId.value) } },
    });
  }
  return out;
});

// 三组下游反查并发发出且各自独立降级:某组失败/后端过滤未就绪只丢该组 chip,不拖垮其它组与主表单
async function loadDocLinks() {
  if (!editId.value) return; // 新建页没有关联单据
  const id = editId.value;
  docLinksLoading.value = true;
  try {
    // 列表响应被 ResponseInterceptor 展开({items,total,...} → data=items),故数组取 res.data
    const rows = (r: PromiseSettledResult<any>) =>
      (r.status === 'fulfilled' && Array.isArray(r.value?.data) ? r.value.data : []);
    // 【没这个菜单就别发请求】合同/结算的只读接口挂了 @MenuAccess，菜单里没有这一项的角色（典型是船务）
    // 调用直接 403，axios 拦截器会当场冒一条红字——按「没权限就隐藏，别让后端报错」的口径先判菜单，
    // 少一组关联单据 chip 即可（canMenu 与后端 resolveMenuKeys 同一份口径，见 stores/auth.ts）
    const skip = Promise.resolve({ data: [] });
    const [cs, ss, is, cd] = await Promise.allSettled([
      authStore.canMenu('contracts') ? contractApi.list({ order_id: id, page: 1, size: 100 }) : skip,
      authStore.canMenu('settlements') ? settlementApi.list({ order_id: id, page: 1, size: 100 }) : skip,
      exportInvoiceApi.list({ order_id: id, page: 1, size: 100 }),
      authStore.canMenu('ai-tools') ? customsDocApi.list({ order_id: id, page: 1, size: 100 }) : skip, // 存档接口跟 AI 工具集菜单
    ]);
    // 后端若尚未支持 ?order_id= 会返回全量,故再按 order_id 兜一道(字段缺失的行放行)
    const mine = (r: any) => r?.order_id == null || +r.order_id === id;
    relContracts.value = rows(cs).filter(mine);
    relSettlements.value = rows(ss).filter(mine);
    // 发票的 order_id 挂在款项行上(一票多款),主表无此列,故按 items 判定
    relInvoices.value = rows(is).filter((v: any) =>
      !Array.isArray(v?.items) || v.items.some((it: any) => +it.order_id === id));
    relCustomsDocs.value = rows(cd);
  } finally {
    docLinksLoading.value = false;
  }
}

function materialSnapshot() {
  // 实发数刷新不是人工修改。只有手填用料待保存时，才阻止订单变更覆盖这些输入。
  return JSON.stringify(form.materials, (key, val) => key === 'shippedQty' ? undefined : val);
}
let originalMaterials = '';
const initiallyEmpty = ref(false);
const pendingMaterialSource = ref('');
const materialCount = computed(() => form.materials.filter((r: any) => r.itemName?.trim()).length);
const canFillMaterials = computed(() => !matReadonly.value && editor.value && (!editId.value || initiallyEmpty.value)
  && (form.materials.length === 0 || (form.materials.length === 1 &&
    Object.entries(emptyMat()).every(([key, value]) => JSON.stringify(form.materials[0][key]) === JSON.stringify(value)))));
function fillMaterials({ quoteNo, items }: { quoteNo: string; items: any[] }) {
  if (!canFillMaterials.value || saving.value || !items.length) return;
  if (items.some(it => !it.item_name?.trim())) return errToast('报价中存在空白品名，请先核对原报价。');
  form.materials = items.map(it => ({
    ...emptyMat(), quoteItemId: it.id, itemName: it.item_name, part: it.part ?? '', width: it.width ?? '',
    color: it.color ?? '', composition: it.composition ?? '', puller: it.puller ?? '',
    zipperTeeth: it.zipper_teeth ?? '', codeBand: it.code_band ?? '', supplier: it.supplier ?? '',
    unit: it.unit ?? '', unitPrice: it.rmb_price ?? '', netUsage: it.quote_usage ?? '', lossRate: it.loss_rate ?? 3,
  }));
  pendingMaterialSource.value = quoteNo;
  selMats.value = [];
  ElMessage.success('已填入 ' + items.length + ' 行材料，请核对后点击「' + (matOpen.value ? '保存用料' : '保存') + '」。');
}
async function load(materialsOnly = false) {
  if (!editId.value) return;
  const res: any = await orderApi.get(editId.value);
  const d = res.data ?? res;
  initiallyEmpty.value = !d.materials?.length;
  pendingMaterialSource.value = '';
  editingFinal.value = null;
  form.materials = d.materials?.length ? d.materials.map((m: any) => ({
    // id 必须原样带回（保存时回传），否则已订标记与合同关联会丢失。
    id: m.id, shippedQty: m.shipped_qty,
    itemName: m.item_name, part: m.part, width: m.width, color: m.color, composition: m.composition,
    puller: m.puller ?? '', zipperTeeth: m.zipper_teeth ?? '', codeBand: m.code_band ?? '',
    supplier: m.supplier, unit: m.unit, unitPrice: m.unit_price ?? '', netUsage: m.net_usage, lossRate: m.loss_rate, splitMode: m.split_mode ?? 'NONE',
    quoteItemId: m.quote_item_id, savedFinal: m.final_purchase, finalPurchase: savedOverride(m),
    roundUp: m.round_up == null ? null : Number(m.round_up), remark: m.remark,
    savedFormula: matFormulaKey({
      netUsage: m.net_usage, lossRate: m.loss_rate, unit: m.unit, splitMode: m.split_mode ?? 'NONE',
      color: m.color, roundUp: m.round_up == null ? null : Number(m.round_up),
    }),
    sizeSpecs: m.size_specs ?? {},
    contracted: !!m.contracted, contracts: m.contracts ?? [],
  })) : [emptyMat()];
  originalMaterials = materialSnapshot();
  // 保存用料时如果同时改过订单信息，保留输入与原变更版本，避免覆盖待核对的变更。
  if (materialsOnly) return;
  transferSource.value = d;
  pendingRevision.value=d.approval_status==='PENDING'&&d.status!=='DRAFT';
  revisionBase=d.revision_key;
  originalQty=Number(d.qty_total||0);
  orderCustomerId.value = d.customer_id != null && String(d.customer_id) !== '' ? Number(d.customer_id) : undefined;
  settledAt.value = d.settled_at ? fmtDateTime(d.settled_at) : ''; // UTC ISO → 本地时间
  flags.sourceQuoteChanged = !!d.source_quote_changed;
  flags.usageEstimated = !!d.usage_estimated;
  quoteNo.value = d.quote_no ?? '';
  // 矩阵装载：新结构 {pos,rows(qtys[])} 直接用；旧平铺行 {style,color,size,po,dest,qty} 自动升级为 PO 列
  const md = d.matrix?.matrix_data;
  let matrix = { pos: [emptyPo()], rows: [emptyMatrixRow(1)] };
  if (Array.isArray(md?.pos) && Array.isArray(md?.rows)) {
    matrix = {
      pos: md.pos.length ? md.pos.map((p: any) => ({ ...p })) : [emptyPo()],
      rows: md.rows.length
        ? md.rows.map((r: any) => ({ style_no: r.style_no ?? '', color: r.color ?? '', article: r.article ?? '', size: r.size ?? '', qtys: [...(r.qtys ?? [])].concat(Array(Math.max(0, (md.pos.length || 1) - (r.qtys?.length ?? 0))).fill('')) }))
        : [emptyMatrixRow(md.pos.length || 1)],
    };
  } else if (Array.isArray(md?.rows) && md.rows.length) {
    const poNames: string[] = [...new Set(md.rows.map((r: any) => String(r.po || '').trim()))] as string[];
    const pos = poNames.map((p) => ({ ...emptyPo(), po_no: p || '（未填PO）', destination: md.rows.find((r: any) => (r.po || '') === p)?.dest ?? '' }));
    matrix = {
      pos: pos.length ? pos : [emptyPo()],
      rows: md.rows.map((r: any) => {
        const qtys = Array(Math.max(pos.length, 1)).fill('');
        const pi = Math.max(0, poNames.indexOf(String(r.po || '').trim()));
        qtys[pi] = r.qty ?? '';
        return { style_no: r.style ?? r.style_no ?? '', color: r.color ?? '', article: r.article ?? '', size: r.size ?? '', qtys };
      }),
    };
  }
  Object.assign(form, {
    remark:d.remark??'', orderNo: d.order_no, quoteId: d.quote_id ?? undefined, customerPo: d.customer_po ?? '', bdsOrderNo: d.bds_order_no ?? '', styleNo: d.style_no ?? '',
    unitPrice: d.unit_price ?? '', currency: d.currency ?? 'USD', deliveryDate: d.delivery_date ?? '',
    commissionRate: d.commission_rate ?? 0, factoryId: d.factory_id ?? undefined, middlemanName: d.middleman_name ?? '',
    buyerName: d.buyer_name ?? '', salesperson: d.salesperson ?? '', makeDate: d.make_date ?? '', splitMode: d.split_mode ?? 'NONE', status: d.status,
    att1: d.att_artwork ?? '', att2: d.att_sizechart ?? '', att3: d.att_board ?? '', att4: d.att_packing ?? '', att5: d.att_filling ?? '',
    att6: d.att_po ?? '',
    matrix,
  });
  showSinglePrice();
  for (const p of form.matrix.pos) {
    if (multiplePos.value) Object.assign(p, columnPrice(p));
    rememberPo(p);
    // 仅表头有编号时，将原号绑定到装载时的列。删除该列后，不得把新列视作原号更正。
    if (!multiplePos.value && !p.po_no && !codeSeparator.test(form.customerPo)) p.headerOriginalPo=form.customerPo.trim();
  }
  originalValues=revisionFields();
  originalMatrix=JSON.stringify(form.matrix);
  draft.markClean();
}

let revisionBase='',originalMatrix='',originalQty=0;
const displayTotal=computed(()=>revising.value&&JSON.stringify(form.matrix)===originalMatrix?originalQty:qtyTotal.value);
let originalValues:Record<string,any>={};
function revisionFields(){
 return {customer_po:form.customerPo.trim(),bds_order_no:(form.bdsOrderNo || '').trim(),unit_price:num(form.unitPrice)??null,currency:form.currency.trim().toUpperCase(),delivery_date:form.deliveryDate||null,
 factory_id:form.factoryId??null,remark:form.remark,att_artwork:form.att1,att_sizechart:form.att2,att_board:form.att3,att_packing:form.att4,att_filling:form.att5,att_po:form.att6};
}
async function previewRevision(){
 if(!editId.value||!revising.value||saving.value)return;
 if(!validPoColumns()) return;
 if(materialSnapshot() !== originalMaterials) return errToast('请先点击「保存用料」。订单信息和尺码数量将保留，再点击「保存变更」。');
 const body:Record<string,any>={base:revisionBase};
 for(const [key,val] of Object.entries(revisionFields()))if(val!==originalValues[key])body[key]=val;
 const singlePriceChanged = !multiplePos.value && qtyTotal.value > 0 && qtyTotal.value === originalQty
   && ('unit_price' in body || 'currency' in body);
 if(singlePriceChanged || JSON.stringify(form.matrix)!==originalMatrix){
   if(form.matrix.rows.some((r:any)=>r.qtys.some((n:any)=>!Number.isSafeInteger(Number(n))||Number(n)<0)))return errToast('尺码数量须为非负整数');
   body.matrix=buildDto().matrix_data;
 }
 if(Object.keys(body).length===1)return errToast('订单没有变化');
 saving.value=true;
 try{
   const {data}=await orderApi.revise(editId.value,body);
   revisionDialog.value?.open(body,data);
 }catch(e:any){errToast(e.response?.data?.msg||'无法核对变更，请刷新后重试');}
 finally{saving.value=false;}
}
async function afterRevision(){
 await load();   // 保存变更后留在原订单页，随时继续修改/推进，不退出到列表
}

// 用料核算数值列的提交前自检：非数字会变 NaN → JSON 序列化成 null → 静默丢值，
// 采购量直接按 0 算（比报错更糟：用户完全不知道数据没进去）。
const ORDER_MAT_NUM_COLS: NumCol[] = [
  ['unitPrice', '单价(元)'], ['netUsage', '单件耗用'], ['lossRate', '损耗%'], ['finalPurchase', '最终采购量'],
];
function checkOrderNumbers(): string | null {
  // 没填品名的材料行会被 buildDto 的 filter 静默丢掉——空行丢掉是对的，
  // 但「填了供应商/耗用/单价却漏了品名」是人没填完（8-26 深度审查，同类第 7 处）
  const half = halfFilledMessage('材料明细', halfFilledRows(form.materials, 'itemName', ORDER_MAT_TOUCHED));
  if (half) return half;
  // 同名材料多行 + 标了拆分 = 每行都把矩阵拆一遍，合同按行数翻倍（#120，多签过 20.2 万）
  const dup = duplicateSplitMessage('材料明细', duplicateSplitGroups(form.materials, 'itemName', 'splitMode'));
  if (dup) return dup;
  // 按色单行：颜色必须是矩阵里的颜色（与后端 buildMaterials 同一份规则）
  const pc = perColorRowErrors(form.materials.filter((m: any) => m.itemName).map((m: any) => ({ color: m.color, mode: m.splitMode })), matrixColors.value);
  if (pc.length) return `材料明细第 ${pc[0].rowNo} 行：${pc[0].reason}${pc.length > 1 ? `（另有 ${pc.length - 1} 行同类问题）` : ''}`;
  // 【整表传进去，别先按品名过滤】（B159）：过滤后的下标不是用户看到的行号——第 1 行是空占位行、
  // 第 2 行数量填「若干」，报出来却成了「第 1 行」。空行的数值格本来就是空的，checkNumericCells 会跳过
  const numberError = checkNumericCells(form.materials, ORDER_MAT_NUM_COLS, '材料明细');
  if (numberError) return numberError;
  const invalid = form.materials.findIndex((m: any) => hasManual(m) && (!Number.isFinite(Number(m.finalPurchase)) || Number(m.finalPurchase) < 0));
  return invalid < 0 ? null : '材料明细第 ' + (invalid + 1) + ' 行的最终采购量须为正数，清空后将自动计算。';
}

function buildDto() {
  // 客户取「选中那一刻记下的」而不是现在去 quotes 里找（B105）：quotes 每次远程搜索都被整体替换，
  // 选好报价后又搜了别的关键字，find 就找不到了 → 保存报「请先选择关联报价单」
  const q = quotes.value.find((x: any) => String(x.id) === String(form.quoteId));
  return {
    // 别把 `?? 0` 加回来：0 不是任何客户的 ID，等于把「没填客户」伪装成合法值送进
    // NOT NULL 列，后端只能回一句看不懂的 400。缺失时就让它是 undefined，由 save() 前置拦下并给中文提示。
    ...(editId.value && initiallyEmpty.value && { expect_empty_materials: true }),
    quote_id: form.quoteId, customer_id: q?.customer_id ?? quoteCustomerId.value ?? form.customerId,
    remark: form.remark, customer_po: form.customerPo, bds_order_no: form.bdsOrderNo?.trim() || '', style_no: form.styleNo?.trim(),
    // 清空要发 null 才清得掉（B024）：后端 `dto[k] !== undefined` 才写，发 undefined = 不改。
    // 两列都是 nullable（order_main.unit_price / factory_id），DTO 上 @IsOptional 对 null 同样放行
    unit_price: num(form.unitPrice) ?? null, currency: form.currency.trim().toUpperCase(), delivery_date: dateOrNull(form.deliveryDate),
    commission_rate: num(form.commissionRate) ?? 0, factory_id: form.factoryId ?? null, salesperson: txt(form.salesperson),
    split_mode: form.splitMode, qty_total: qtyTotal.value,
    att_artwork: txt(form.att1), att_sizechart: txt(form.att2), att_board: txt(form.att3),
    att_packing: txt(form.att4), att_filling: txt(form.att5), att_po: txt(form.att6),
    matrix_data: {
      pos: form.matrix.pos.map((p: any) => {
        const po = String(p.po_no ?? '').trim();
        return {
          po_no: po, bds_order_no: String(p.bds_order_no ?? '').trim(), destination: p.destination, consignee: p.consignee,
          ...columnPrice(p),
          ...(p.payment_route ? { payment_route: p.payment_route } : {}),
          ...(editId.value && po && p.original_po_no && p.original_po_no !== po ? { original_po_no: p.original_po_no } : {}),
        };
      }),
      rows: form.matrix.rows
        .filter((r: any) => rowTotal(r) > 0 || r.style_no || r.color || r.size || r.article)
        .map((r: any) => ({ style_no: r.style_no, color: r.color, article: r.article, size: r.size, qtys: r.qtys.map((q: any) => Number(q) || 0) })),
    },
    materials: form.materials.filter((m: any) => m.itemName).map((m: any, i: number) => ({
      id: m.id ?? undefined,
      item_name: m.itemName, part: m.part ?? '', width: m.width ?? '', color: m.color ?? '', composition: m.composition ?? '',
      puller: m.puller ?? '', zipper_teeth: m.zipperTeeth ?? '', code_band: m.codeBand ?? '',
      supplier: m.supplier ?? '', unit: m.unit ?? '', unit_price: num(m.unitPrice) ?? null, net_usage: num(m.netUsage), loss_rate: num(m.lossRate) ?? 3,
      split_mode: m.splitMode, quote_item_id: m.quoteItemId ?? undefined,
      final_purchase_manual: hasManual(m) && Number(m.finalPurchase) > 0 ? 1 : 0,
      final_purchase: hasManual(m) && Number(m.finalPurchase) > 0 ? num(m.finalPurchase) : undefined,
      // 【条件要与界面一致】界面按 hasSizeDim（BY_SIZE 或 BY_BOTH）显示「尺寸」列让人填，
      // 这里却只发 BY_SIZE——选「颜色+尺码」时填的尺寸保存即丢，合同明细自然带不进尺寸（#113 YSM）。
      // 后端本就支持：contract.service.ts 里写着「BY_BOTH 时按尺码维度取」。
      size_specs: hasSizeDim(m.splitMode) && m.sizeSpecs && Object.values(m.sizeSpecs).some((v: any) => String(v ?? '').trim()) ? m.sizeSpecs : undefined,
      round_up: m.roundUp === 1 || m.roundUp === 0 ? m.roundUp : undefined, sort_order: i,
    })),
  };
}

// 保留同款不同批次，下单前先展示本公司已有订单，不自动合并历史单据。
async function confirmStyle(style: string | undefined) {
  const key = style?.trim().toUpperCase();
  if (!key) return true;
  const result = await orderApi.list({keyword:key, page:1, size:100});
  const same = (result.data || []).filter((o:any) => o.style_no?.trim().toUpperCase() === key);
  if (!same.length) return true;
  const examples = same.slice(0,3).map((o:any) => [o.order_no,o.customer_po && 'PO ' + o.customer_po,
    o.bds_order_no && 'BDS ' + o.bds_order_no].filter(Boolean).join(' · '));
  try {
    await ElMessageBox.confirm('本公司已登记同款订单 ' + examples.join('、') +
      '。请在原订单追加 PO，保留原合同和收款记录。', '核对同款订单',
      {type:'warning',confirmButtonText:same.length===1?'打开原订单':'查看同款订单',cancelButtonText:'返回核对'});
    await router.push(same.length===1?{name:'OrderEdit',params:{id:same[0].id}}:{name:'Orders',query:{keyword:key}});
    return false;
  } catch { return false; }
}
async function save() {
  // 防连点：必须在任何 await 之前早退（saving 原本置位在 validate() 之后，有窗口）
  if (saving.value || !validPoColumns()) return;
  saving.value = true;
  try { await formRef.value?.validate(); } catch { saving.value = false; return; }
  // 数值列自检：非数字会变 NaN → 序列化成 null → 静默丢值（采购量按 0 算），必须拦在提交前
  const numErr = checkOrderNumbers();
  if (numErr) { ElMessage.error(numErr); saving.value = false; return; }
  const dto = buildDto();
  // 客户缺失就地拦下并说人话。此前 buildDto 用 `?? 0` 兜底送出一个不存在的客户 ID，
  // 用户只会看到后端一句英文 400，完全不知道是"没关联报价"。
  if (!editId.value && !dto.customer_id) {
    ElMessage.error('请先选择「关联报价单」——订单的客户/中间商由报价带出，不挂报价无法建单');
    saving.value = false; return;
  }
  try {
    if (editId.value) {
      await orderApi.update(editId.value, dto);
      ElMessage.success('更新成功');
      await load();          // 保存后留在当前订单页，不退出，方便直接推进状态/继续修改
    } else {
      // 原来这里写「建议先关联报价…已按当前信息创建」，两句都是错的：订单的客户来自报价，
      // 不挂报价就没有 customer_id，后端 NOT NULL 必然 400，根本没有"已创建"。改成如实拦下。
      if (!await confirmStyle(dto.style_no)) return;
      const res: any = await orderApi.create(dto);
      const created = res?.data ?? res;
      const id = Number(created?.id);
      ElMessage.success('创建成功');
      draft.clear();
      if (Number.isFinite(id) && id > 0) {
        // 新建保存后同样留在订单编辑页（换成已有单地址），不用回列表再重新进入才能点推进
        await router.replace({ name: 'OrderEdit', params: { id } });
      } else {
        loadFailed.value = true;
        errToast('订单已创建，但未返回订单编号。请返回订单列表查看，避免重复创建。');
      }
    }
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '保存失败（新建订单需先从报价导入带出客户）');
  } finally { saving.value = false; }
}
/**
 * #172：已生成合同/生产中的订单只存材料表（PUT /orders/:id/materials）。
 * 整张材料表原样提交，后端对「已订」行按库里原样保留、只认排序；抬头与矩阵不提交也不会被改。
 * 存完留在本页重新装载（拿回新行的 ID 与最新「已订」标记），并把草稿基线校准到新数据上
 */
async function afterMaterialsSaved(data?: any) {
  const synced = Number(data?.synced_contracts ?? 0);
  ElMessage.success(synced ? `用料已保存，并同步更新 ${synced} 份采购合同` : '用料已保存');
  const hasOrderEdits = (revising.value || poAllocEditing.value) && (
    JSON.stringify(form.matrix) !== originalMatrix || Object.entries(revisionFields()).some(([k, v]) => v !== originalValues[k])
  );
  await load(hasOrderEdits);
  if (synced) void loadDocLinks();
}
async function saveMaterials() {
  if (saving.value || !editId.value) return;
  const numErr = checkOrderNumbers();
  if (numErr) { ElMessage.error(numErr); return; }
  saving.value = true;
  try {
    const mats = buildDto().materials;
    const res: any = await orderApi.updateMaterials(editId.value, mats, initiallyEmpty.value);
    const data = res?.data ?? res;
    if (data?.needs_confirm) {
      materialSyncDialog.value?.open(mats, initiallyEmpty.value, data);
      return;
    }
    await afterMaterialsSaved(data);
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '保存失败');
  } finally { saving.value = false; }
}
// ===== Excel(CSV) 导入尺码数量搭配（设计稿 03：模板→上传→校验→确认入库） =====
const excelDialog = ref(false);

// ── #76 导入客人 PO（读原件 → 尺码数量搭配；列对应按客户记住；原件挂「客人 PO 原件」）──
const poDialog = ref(false);
const customerPoOpen=ref(false);
async function applyCustomerPo(po:CustomerPo){
 const first=po.lines[0];
 if(!first||headerLocked.value||(form.styleNo && form.styleNo.trim().toUpperCase()!==first.style.toUpperCase()))return errToast('请在可编辑的同款订单中上传 PO。');
 try{
   // 不改原表，确认后再一次换入。原单仅有表头编号时，单个 PO 可准确对应原数量。
   const next=mergePo(matrixForAppend(),po);
   const dates=new Set(po.lines.map(l=>l.date));
   const importDate=dates.size===1 ? first.date : '';
   // 交期仍为整单字段。追加 PO 不把旧单交期改成本次交期。
   const updateDate=importDate && (!next.kept || !form.deliveryDate);
   const changes=next.changed.slice(0,3);
   if(next.changed.length>3)changes.push('等 '+next.changed.length+' 个 PO');
   if(updateDate && form.deliveryDate && form.deliveryDate!==importDate)
     changes.push('交期 '+form.deliveryDate+' → '+importDate);
   if(changes.length){
     try{await ElMessageBox.confirm('请核对以下变更。'+changes.join('，'),'核对 PO 变更',{confirmButtonText:'确认更新',cancelButtonText:'取消'});}catch{return;}
   }
   form.matrix=next.matrix;form.styleNo=first.style;form.customerPo=next.numbers;
   form.bdsOrderNo=next.bds||form.bdsOrderNo;
   if(!next.kept){
     form.currency=next.matrix.pos[0].currency;
     form.unitPrice=String(next.matrix.pos[0].unit_price);
   }
   if(updateDate)form.deliveryDate=importDate;
   else if(dates.size>1 || (importDate && form.deliveryDate!==importDate))ElMessage.warning('本次交期与原单不同或有多个交期，请核对订单的约定交期。');
   form.att6=[form.att6,po.url].filter(Boolean).join(',');
   if(!editId.value&&!form.quoteId){
     await searchQuotes(first.style);
     const matches=quotes.value.filter((q:any)=>q.style_no?.trim().toUpperCase()===first.style.toUpperCase() && q.customer_id && q.status!=='VOID');
     if(matches.length===1 && !form.quoteId && form.styleNo===first.style){
       form.quoteId=matches[0].id;rememberQuoteCustomer(matches[0]);
     }else if(!form.quoteId) ElMessage.warning('未找到唯一的同款报价，请选择关联报价单。');
   }
   ElMessage.success('已填入 '+first.style+' 的 PO、数量、单价和币种，请核对后保存。');
 }catch(e:any){errToast(e.message||'PO 填写失败');}
}
/** 列对应按订单的客户记：已存订单用它自己的客户，新建页用所选报价带出的客户 */
const poCustomerId = computed<number | null>(() => {
  const q = quotes.value.find((x: any) => String(x.id) === String(form.quoteId));
  const cid = orderCustomerId.value ?? q?.customer_id ?? quoteCustomerId.value;
  return cid != null && String(cid) !== '' ? Number(cid) : null;
});
/** 现在尺码表里真有内容的行（空白占位行不算）：有内容时导入前要确认替换 */
const filledMatrixRows = computed(() =>
  (form.matrix?.rows ?? []).filter((r: any) => rowTotal(r) > 0 || String(r?.style_no ?? '').trim()).length);
// 手动选列及尺码模板仅提供数量。按编号保留价格、收款方式和原号，不能按列序号套用。
function replaceQuantityColumns(columns:any[]) {
  const old = new Map<string,any>(form.matrix.pos.map(existingColumn).map((p:any)=>[String(p.po_no||'').trim().toUpperCase(), p]));
  form.matrix.pos = columns.map(p=>{
    const previous=old.get(String(p.po_no||'').trim().toUpperCase());
    return {...(previous || poPrice(form.unitPrice,form.currency)), ...p};
  });
  showSinglePrice();
}
function onPoImported(v: { pos: any[]; rows: any[]; total: number; fileUrl: string; fileName: string }) {
  replaceQuantityColumns(v.pos);
  form.matrix.rows = v.rows;
  if (v.fileUrl) form.att6 = [String(form.att6 ?? '').trim(), v.fileUrl].filter(Boolean).join(',');
  fillPoFromMatrix({ silent: true });
  ElMessage.success(`已导入：${v.rows.length} 行 × ${v.pos.length} 个 PO，共 ${v.total} 件；原件已挂到「客人 PO 原件」，保存订单后生效`);
}
const csvFileRef = ref<HTMLInputElement>();
const excelPreview = ref<{ pos: any[]; rows: any[] } | null>(null);
const excelErrors = ref<string[]>([]);
const excelTotal = computed(() => (excelPreview.value?.rows ?? []).reduce((s: number, r: any) => s + rowTotal(r), 0));
/**
 * 下载模板（2026-08-14 YSM #105：「表格下载保存不了原格式呢？所以订单也上传不了」）。
 *
 * 【原来为什么会卡住】模板发的是 CSV，页面还要求「Excel 另存为 CSV UTF-8」再传。
 * 可她在 Excel 里改完直接按保存，Excel 会弹「CSV 不支持多工作表…」，多数人顺手存成 .xlsx——
 * 而上传框只收 .csv，于是「下载下来的表，改完就传不回去」。中文 Windows 上还有第二个坑：
 * 「另存为 CSV」默认写 GBK，我们按 UTF-8 读，整片乱码。
 * 现在模板直接发 .xlsx：改完按保存就行，不用另存、也没有编码问题。
 */
async function downloadTemplate() {
  const pos = form.matrix.pos.filter((p: any) => p.po_no).length ? form.matrix.pos : [{ po_no: 'PO-0001', destination: '目的地', consignee: '收货人' }];
  const head = ['款号', '颜色', '洗标号', '尺码', ...pos.map((p: any) => `${p.po_no || 'PO'}|${p.destination || ''}|${p.consignee || ''}`)];
  const dataRows = form.matrix.rows.filter((r: any) => r.style_no || rowTotal(r) > 0);
  const body = (dataRows.length ? dataRows : [{ style_no: form.styleNo || 'KH-0001', color: '黑色', article: '', size: 'S', qtys: [] }])
    .map((r: any) => [r.style_no ?? '', r.color ?? '', r.article ?? '', r.size ?? '',
      // 数量写成数字而不是文本，否则 Excel 里合计不出来、单元格还挂个绿角标
      ...pos.map((_: any, pi: number) => (r.qtys?.[pi] === undefined || r.qtys?.[pi] === '' ? '' : Number(r.qtys[pi])))]);
  const ExcelJS = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('尺码数量搭配');
  ws.addRow(head);
  for (const r of body) ws.addRow(r);
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: 'frozen', ySplit: 1 }];   // 冻住表头，几十行时不用来回滚
  ws.columns = head.map((_h: string, i: number) => ({ width: i < 4 ? 16 : 15 })) as any;
  const buf = await wb.xlsx.writeBuffer();
  downloadBlob(
    new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    `尺码数量搭配-${form.styleNo || '模板'}.xlsx`,
  );
}
/** 读文件成表格：xlsx / csv 都收（#105，口径与理由见 utils/sheetGrid.ts） */
async function readGrid(file: File): Promise<string[][]> {
  const { readGrid: read } = await import('@/utils/sheetGrid');
  const { parseXlsx } = await import('@/utils/sheetPreview');
  // 【导入不能吃预览的 200 行上限】（B095）parseXlsx 的截断是给「附件在线预览」定的，
  // 导入链复用它会让 230 行的搭配表只进 200 行，还提示「校验通过 200 行」。这里把上限放开，
  // 大文件仍有 15MB 的字节闸拦着
  return read(file, (buf) => parseXlsx(buf, { maxRows: Number.MAX_SAFE_INTEGER }));
}

async function onCsvPicked(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';           // 先清空：同一个文件改完再传一次也要能触发 change
  if (!file) return;
  excelErrors.value = []; excelPreview.value = null;
  let grid: string[][];
  try {
    grid = await readGrid(file);
  } catch (err: any) {
    excelErrors.value = [err?.message || '这个文件读不出来，请用「下载模板」导出的 xlsx 再试'];
    return;
  }
  {
    if (grid.length < 2) { excelErrors.value = ['文件为空或只有表头']; return; }
    const head = grid[0].map((h) => h.trim());
    // 洗标号是后加的列：新模板为 款号/颜色/洗标号/尺码+PO…，老模板(无洗标号)仍须能导入，
    // 否则客户手里已有的模板文件一夜作废。据表头自适应固定列数。
    const hasArticle = head[2] === '洗标号' || head[2] === '洗标号/Article';
    const FIXED = hasArticle ? 4 : 3;
    const sizeIdx = hasArticle ? 3 : 2;
    if (head[0] !== '款号' || head[1] !== '颜色' || head[sizeIdx] !== '尺码') {
      excelErrors.value = [`表头须为 款号/颜色/洗标号/尺码（或旧版 款号/颜色/尺码），当前:${head.slice(0, FIXED).join('/')}，请用「下载模板」的格式`]; return;
    }
    const pos = head.slice(FIXED).map((h, i) => {
      const [po_no, destination = '', consignee = ''] = h.split('|').map((x) => x.trim());
      if (!po_no) excelErrors.value.push(`第 ${i + FIXED + 1} 列 PO 表头为空（格式:PO号|目的地|收货人）`);
      return { po_no, destination, consignee };
    });
    if (!pos.length) { excelErrors.value.push('至少需要 1 个 PO 列'); return; }
    const rows = grid.slice(1).map((cells, ri) => {
      const style_no = (cells[0] ?? '').trim(); const color = (cells[1] ?? '').trim();
      const article = hasArticle ? (cells[2] ?? '').trim() : '';
      const size = (cells[sizeIdx] ?? '').trim();
      if (!style_no) excelErrors.value.push(`第 ${ri + 2} 行：款号为空`);
      if (!size) excelErrors.value.push(`第 ${ri + 2} 行：尺码为空`);
      const qtys = pos.map((_, pi) => {
        const raw = (cells[pi + FIXED] ?? '').trim();
        if (raw === '') return 0;
        const n = Number(raw);
        if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
          excelErrors.value.push(`第 ${ri + 2} 行「${pos[pi].po_no}」列：数量“${raw}”须为非负整数`);
          return 0;
        }
        return n;
      });
      return { style_no, color, article, size, qtys };
    });
    if (!rows.some((r) => rowTotal(r) > 0)) excelErrors.value.push('至少 1 个数量格需大于 0');
    excelPreview.value = { pos, rows };
  }
}
function confirmExcel() {
  if (!excelPreview.value || excelErrors.value.length) return;
  replaceQuantityColumns(excelPreview.value.pos);
  form.matrix.rows = excelPreview.value.rows.map((r) => ({ ...r, qtys: [...r.qtys] }));
  excelDialog.value = false; excelPreview.value = null;
  fillPoFromMatrix({ silent: true }); // 导入后顺手把客户PO号带上（用户反馈 2026-08-07 King：「太多了」）
  ElMessage.success(`已生成搭配表：${form.matrix.rows.length} 行 × ${form.matrix.pos.length} 个 PO，总计 ${qtyTotal.value}（已回填大货总数量）`);
}

// ── 客户PO号从矩阵 PO 列带入（2026-08-07 King：「PO号能不能按照导入的PO自动填进去，太多了」）──
// 【为什么要限长】customer_po 这次已从 VARCHAR(50) 加宽到 255（见 init.sql / hotfix-schema），
// 但仍有上限；PO 多到装不下时**宁可少填并明确告知**，也不能让它超长——超了保存直接 500 Data too long，
// 正是 CLAUDE.md 里「组合值超列宽」那类事故。
const CUSTOMER_PO_MAX = 255;
const PO_PLACEHOLDER = '（未填PO）';
const multiplePos = computed(() => form.matrix.pos.length > 1);
const codeSeparator = /[,，、;；\n]/;
type PoField = 'po_no' | 'bds_order_no';
function validPoColumns() {
  const priceError=checkPoPrices(form.matrix.pos.map((p:any)=>({ po_no:p.po_no, ...columnPrice(p) })));
  if(priceError){ errToast(priceError); return false; }
  // 旧订单可能仅在表头合写多个编号。未改动这些编号时允许按原样保存。
  const changedHeader = !multiplePos.value && (
    (form.customerPo !== originalValues.customer_po && codeSeparator.test(form.customerPo))
    || (form.bdsOrderNo !== originalValues.bds_order_no && codeSeparator.test(form.bdsOrderNo))
  );
  const changedColumn = form.matrix.pos.some((p: any) => p.po_no !== p.original_po_no && codeSeparator.test(p.po_no));
  if (!changedHeader && !changedColumn) return true;
  errToast('每个 PO 需单独填写。请在「尺码数量搭配」中点击「＋ 加 PO 列」，分别填写 PO号和 BDS订单号。');
  return false;
}
// 原号跟随列，避免删列、追加 PO 或调换顺序时错用相邻列的历史编号。
function rememberPo(p: any) {
  const po = String(p.po_no ?? '').trim();
  if (po && po !== PO_PLACEHOLDER) p.original_po_no = po;
  else delete p.original_po_no;
}
function syncSinglePo(key: PoField, value: string) {
  if (form.matrix.pos.length !== 1 || codeSeparator.test(value)) return;
  // 历史单可能没有尺码表。只改表头时不凭空创建一张零件数的尺码表。
  if (revising.value && !qtyTotal.value && !form.matrix.pos[0].original_po_no) return;
  form.matrix.pos[0][key] = value;
}
function syncPoHeader(key: PoField) {
  const values = form.matrix.pos.map((p: any) => String(p[key] ?? '').trim())
    .filter((v: string) => v && v !== PO_PLACEHOLDER);
  const text = [...new Set(values)].join(', ');
  if (key === 'po_no') form.customerPo = text;
  else form.bdsOrderNo = text;
}
/** 矩阵里真实填了的 PO 号，去重保序 */
const matrixPoNos = computed<string[]>(() => [...new Set(
  (form.matrix?.pos ?? [])
    .map((p: any) => String(p?.po_no ?? '').trim())
    .filter((v: string) => v && v !== PO_PLACEHOLDER),
)] as string[]);

/** 矩阵 PO 号拼成客户 PO 串：逐个累加，装不下就停——不做截断，避免把一个 PO 号切成半截 */
function joinMatrixPos(): { text: string; kept: number; dropped: number } {
  const all = matrixPoNos.value;
  const kept: string[] = [];
  for (const po of all) {
    const next = [...kept, po].join(', ');
    if (next.length > CUSTOMER_PO_MAX) break;
    kept.push(po);
  }
  return { text: kept.join(', '), kept: kept.length, dropped: all.length - kept.length };
}
function fillPoFromMatrix(opts: { silent?: boolean } = {}) {
  if (!matrixPoNos.value.length) {
    if (!opts.silent) ElMessage.warning('尺码数量搭配里还没有填 PO 号');
    return;
  }
  const r = joinMatrixPos();
  form.customerPo = r.text;
  if (r.dropped > 0) {
    ElMessage.warning(`已带入 ${r.kept} 个 PO 号；还有 ${r.dropped} 个因字段长度上限未带入，请自行取舍`);
  } else if (!opts.silent) {
    ElMessage.success(`已带入 ${r.kept} 个 PO 号`);
  }
}

// ── #176：已生成合同/生产中的订单单独改客户 PO（PATCH /orders/:id/customer-po）──
const poEditVisible = ref(false);
const poEditValue = ref('');
const poSaving = ref(false);
function openPoEdit() {
  poEditValue.value = form.customerPo ?? '';
  poEditVisible.value = true;
}
function fillPoEditFromMatrix() {
  const r = joinMatrixPos();
  poEditValue.value = r.text;
  if (r.dropped > 0) ElMessage.warning(`已带入 ${r.kept} 个 PO 号；还有 ${r.dropped} 个因字段长度上限未带入，请自行取舍`);
}
async function savePoEdit() {
  const v = poEditValue.value.trim();
  if (!v || !editId.value || poSaving.value) return;
  poSaving.value = true;
  try {
    const res: any = await orderApi.updateCustomerPo(editId.value, v);
    // 只把这一栏换成已存的值；别的格子若有没保存的改动（如用料），草稿照旧留着，没有才把基线校准过来
    const wasDirty = draft.isDirty();
    form.customerPo = res?.data?.customer_po ?? v;
    if (!poAllocEditing.value && !multiplePos.value && !codeSeparator.test(form.customerPo)) {
      syncSinglePo('po_no', form.customerPo);
      rememberPo(form.matrix.pos[0]);
      originalMatrix = JSON.stringify(form.matrix);
      originalValues.customer_po = form.customerPo;
    }
    if (!wasDirty) draft.markClean();
    poEditVisible.value = false;
    ElMessage.success('客户PO已修改');
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '修改失败');
  } finally { poSaving.value = false; }
}

async function doImport() {
  if (!importQuoteId.value || importing.value) return;
  importing.value = true;
  let id = editId.value;
  const isNew = !id;
  try {
    if (isNew) {
      // 新建页：后端导入接口需要订单 id，而字段映射（quote_item_id 关联、「源报价已变更」水位、
      // 材料行展开）只在后端有一份——前端照抄一遍必然漂移（本周 #109/#110 就是这么错的）。
      // 所以先用所选报价静默建一张草稿，**先跳到草稿编辑页再导入**：万一导入被拒
      // （比如选了草稿态报价），人已经站在草稿上，重试不会再建一张单。
      const q: any = (await quoteApi.get(importQuoteId.value)) as any;
      const qd = q?.data ?? q;
      // 请求体走共享包（@i9/types）：这里手写字面量时漏过后端必填的 qty_total，新建页导入必 400（error_log #29）
      if (!await confirmStyle(qd?.style_no)) return;
      const res: any = await orderApi.create(draftOrderFromQuotePayload({ quote_id: importQuoteId.value, customer_id: qd?.customer_id, style_no: qd?.style_no }));
      id = Number((res?.data ?? res)?.id);
      if (!id) throw new Error('草稿订单创建失败');
    }
    // 【先导入、后跳转】（B025）原来是先 router.replace 再导入：MainLayout 是 `<component :key="$route.fullPath">`，
    // replace 必然整页重建，导入请求与其后的 load() 都落在**已销毁的旧实例**上，新实例自己并发拉了一遍数据——
    // 于是「提示已导入，材料明细却空白，要手动刷新」。现在导入在本实例里跑完，再把人送到草稿页由新实例自己 load。
    await orderApi.importFromQuote(id!, importQuoteId.value);
    importDialog.value = false;
    ElMessage.success(isNew ? '已按报价建立草稿订单并导入明细' : '已从报价导入');
    if (isNew) { await router.replace({ name: 'OrderEdit', params: { id } }); return; }
    await load();
  } catch (e: any) {
    const msg = e?.response?.data?.msg ?? e?.message ?? '导入失败';
    // 草稿单已经建出来了、只是导入这一步失败：不能笼统说「导入失败」让人再点一次（会再建一张单，
    // 同 B112 的口径）。照样把人送到这张草稿上，说清楚下一步怎么做
    if (isNew && id) {
      importDialog.value = false;
      errToast(`已按报价建立草稿订单，但材料明细导入失败（${msg}），可在本页再点「从报价导入」重试`);
      await router.replace({ name: 'OrderEdit', params: { id } });
      return;
    }
    errToast(msg);
  } finally { importing.value = false; }
}
const advancing = ref(false);
const reverting = ref(false);
async function advance() {
  if (!editId.value || advancing.value || saving.value || readonly.value) return;
  if (draft.isDirty()) { ElMessage.warning('订单有未保存的修改，请先保存再推进。'); return; }
  advancing.value = true;
  try { await orderApi.advance(editId.value); ElMessage.success('状态已推进'); await load(); }
  catch (e: any) { errToast(e?.response?.data?.msg ?? '推进失败'); }
  finally { advancing.value = false; }
}
// 撤回下单（已下单→草稿，可再编辑；已生成合同起不可撤回——后端拦截）
async function revert() {
  if (!editId.value || reverting.value) return;
  if (draft.isDirty()) { ElMessage.warning('订单有未保存的修改，请先保存再撤回。'); return; }
  try {
    await ElMessageBox.confirm('撤回后订单回到草稿可修改，重新下单需重走审批校验。确认撤回？', '撤回下单', { type: 'warning' });
  } catch { return; }
  reverting.value = true;
  try { await orderApi.revert(editId.value); ElMessage.success('已撤回为草稿，可直接修改'); await load(); }
  catch (e: any) { errToast(e?.response?.data?.msg ?? '撤回失败'); }
  finally { reverting.value = false; }
}
function goBack() { router.push({ name: 'Orders' }); }
// 关联单据不阻塞主表单:不 await,拉回来再渲染 chip
onMounted(async () => {
  await loadRefs();
  // 单据本体装不进来就转只读（B106）：空白表单还能编辑、能保存，一存就把矩阵和材料清空
  try {
    await load();
    await ensureQuoteOption();   // 关联报价不在搜到的那批里时按 id 补拉，别回显裸 ID（B103）
  } catch (e: any) {
    loadFailed.value = true;
    errToast(`${e?.response?.data?.msg ?? e?.message ?? '订单装载失败'}——请刷新页面重试，未加载完的单据不能编辑`);
    return;   // 没装进来就别问草稿了，恢复上去等于往空表单里灌旧数据
  }
  void loadDocLinks();
  if(revising.value || pendingRevision.value)draft.markClean();
  else await draft.restorePrompt();
  if(pendingRevision.value && reviewer.value)void revisionDialog.value?.history();
  if(route.query?.po==='upload' && !headerLocked.value)customerPoOpen.value=true;
  else if(editId.value&&route.query?.po){
    const k='pending-customer-po-'+editId.value;
    const pending=sessionStorage.getItem(k);
    if(pending){
      sessionStorage.removeItem(k);
      await applyCustomerPo(JSON.parse(pending));
    }
  }
});
</script>

<style scoped>
.material-note { display:flex; align-items:center; gap:10px; margin-bottom:8px; font-size:13px; color:var(--el-text-color-regular); }
.manual-final :deep(.el-input__inner) { color:var(--el-color-primary); font-weight:600; }
.edit-page { padding: 16px; display: flex; flex-direction: column; gap: 14px; }
.mark-alert { margin-bottom: 8px; }
.toolbar { position: sticky; top: 0; z-index: 5; display: flex; justify-content: space-between; align-items: center;
  background: var(--el-bg-color); padding: 10px 14px; border: 1px solid var(--el-border-color-light); border-radius: 6px; }
.toolbar { flex-wrap: wrap; gap: 10px 14px; }
.title-wrap { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.title-wrap .title { white-space: nowrap; }
.title { font-size: 16px; font-weight: 600; color: #1E3A5F; }
.ops { display: flex; gap: 8px; flex-wrap: wrap; margin-left: auto; justify-content: flex-end; }
.ops :deep(.el-button + .el-button) { margin-left: 0; }
.form-body { display: flex; flex-direction: column; gap: 14px; }
.form-stack { display: flex; flex-direction: column; gap: 14px; }

.mat-tools { margin-left: auto; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.mat-tools :deep(.line-finder) { margin: 0; }
.mat-columns-trigger { display: inline-flex; align-items: center; gap: 5px; font: inherit; font-size: 13px; padding: 4px 10px; color: var(--el-color-primary); background: var(--el-bg-color); border: 1px solid var(--el-border-color); border-radius: 4px; cursor: pointer; }
.mat-columns-trigger:hover { border-color: var(--el-color-primary); }
.mat-columns-trigger span { color: var(--el-text-color-regular); font-size: 12px; }
.mat-columns-head { display: flex; gap: 12px; align-items: center; }
.mat-columns-head strong { margin-right: auto; color: var(--el-text-color-primary); }
.mat-columns-head button { border: 0; background: none; color: var(--el-color-primary); font: inherit; font-size: 13px; padding: 2px 0; cursor: pointer; }
.mat-columns-head button:hover { text-decoration: underline; }
.mat-columns-list { margin: 8px 0; display: grid; grid-template-columns: repeat(2, 1fr); max-height: min(52vh, 320px); overflow: auto; }
.mat-columns-list label { display: flex; align-items: center; gap: 7px; cursor: pointer; padding: 5px 6px; font-size: 13px; }
.mat-columns-list label:hover { background: var(--el-fill-color-light); }
.mat-columns-list input { margin: 0; accent-color: var(--el-color-primary); }
.mat-columns-note { border-top: 1px solid var(--el-border-color-lighter); padding-top: 8px; font-size: 12px; color: var(--el-text-color-regular); }
.po-edit-hint { margin-top: 8px; }
.table-scroll { overflow-x: auto; }
.calc { color: #C04042; font-weight: 600; }
.total-input :deep(.el-input__wrapper) { background: #EAF6F3; font-weight: 700; }
:deep(.dev-warn .el-input__wrapper) { box-shadow: 0 0 0 1px #C04042 inset; }
/* 已生成合同的材料行（用户反馈 2026-08-03）：浅绿底 + 品名列「已订」标签，未标 = 还没订 */
:deep(.el-table .mat-contracted > td.el-table__cell) { background: #EAF6F3; }
:deep(.el-table .mat-contracted:hover > td.el-table__cell) { background: #DCEFE9; }
.mat-name { display: flex; align-items: center; gap: 6px; }
.mat-name .el-input { flex: 1; min-width: 0; }
.split-mini { font-size: 11px; line-height: 1.5; color: var(--el-color-success); white-space: normal; }
.split-mini.warn { color: var(--el-color-warning); }
.mat-tag { flex: none; }
:deep(.section-block) { border: 1px solid var(--el-border-color-light); border-radius: 6px; overflow: hidden; }
:deep(.section-head) { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 14px; background: #F5EDDC; border-bottom: 1px solid var(--el-border-color-light); }
:deep(.section-title) { font-weight: 600; color: #1E3A5F; }
:deep(.section-badge) { font-size: 13px; color: #C8901E; background: #fff; padding: 1px 8px; border-radius: 10px; }
:deep(.section-body) { padding: 14px; }
.subtable-ops { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 8px; }
.po-head { display: flex; flex-direction: column; gap: 3px; padding: 4px 0; }
.po-totals { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 16px; }
.po-totals strong { font-variant-numeric: tabular-nums; color: var(--el-color-primary); }
.po-pricing { display: grid; grid-template-columns: minmax(96px, 1fr) minmax(80px, .85fr); gap: 4px; }
.matrix-summary { margin-top: 12px; }
.summary-title { font-size: 14px; font-weight: 600; color: #1E3A5F; margin-bottom: 6px; }
.split-preview { padding: 8px 12px; }
.split-title { font-size: 13px; color: var(--el-text-color-secondary); margin-bottom: 6px; }
.excel-steps p { font-size: 14px; color: var(--el-text-color-regular); margin: 4px 0; }
.excel-ops { display: flex; gap: 8px; margin: 10px 0; }
.excel-check { font-size: 14px; color: #3E8E7E; font-weight: 600; margin-bottom: 6px; }
.excel-check.bad { color: #C04042; }
.excel-errors { margin: 0 0 8px; padding-left: 18px; font-size: 13px; color: #C04042; }
.subtable-ops .hint, .hint { font-size: 13px; color: var(--el-text-color-secondary); }
.subtable-ops .hint { margin-left: auto; }
.subtable-ops .hint.po-alloc-diff { color: var(--el-color-danger); }
/* 多个客户 PO 并列时保留单价和币种，靠窄列自动调整。 */
:deep(.fit-sheet.fit-compact .po-pricing) { grid-template-columns: minmax(0, 1fr) minmax(0, .86fr); }
@media screen {
  .order-materials[data-screen-fit] :deep(.fit-paired > :is(thead,tbody) > tr) {
    display: grid;
    grid-template-columns: var(--fit-tracks);
    grid-auto-flow: column;
    grid-template-rows: auto auto;
  }
  .order-materials[data-screen-fit] :deep(.fit-paired > :is(thead,tbody) > tr > .el-table__cell) {
    display: flex; flex-direction: column; justify-content: center;
    min-width: 0; width: auto; padding: 3px 0;
  }
  .order-materials[data-screen-fit] :deep(.fit-paired > * > tr > :is(.mat-primary,.doc-action-cell,.el-table-column--selection,.el-table__expand-column,[data-fit-control])) {
    grid-row: 1 / -1;
  }
  .order-materials[data-screen-fit] :deep(.fit-paired > tbody > tr > .el-table__expanded-cell) { grid-area: 1 / 1 / -1 / -1; }
  .order-materials[data-screen-fit] :deep(.fit-paired > tbody > tr > td[data-fit-label]::after) { display: none; }
}
/* 只收紧适应模式下的材料行，不缩放文字或重建输入控件。 */
.order-materials[data-screen-fit] :deep(.fit-sheet.fit-compact:is(:not(.fit-wrapped),.fit-paired) > * > tr > .el-table__cell > .cell) {
  padding-inline: 2px;
  font-size: 12px;
  line-height: 17px;
}
.order-materials[data-screen-fit] :deep(.fit-sheet.fit-compact:is(:not(.fit-wrapped),.fit-paired) > tbody > tr > td > .cell :is(.el-input__wrapper,.el-select__wrapper)) {
  padding-inline: 3px;
  gap: 1px;
}
.order-materials[data-screen-fit] :deep(.fit-sheet.fit-compact > thead > tr > th > .cell) { text-wrap: balance; }
.order-materials[data-screen-fit] :deep(.mat-number input) { text-align: right; font-variant-numeric: tabular-nums; }
.order-materials[data-screen-fit] :deep(.mat-final .el-input:not(.is-disabled) .el-input__wrapper) {
  background: var(--el-color-primary-light-9); font-weight: 600; color: var(--indigo);
}
.order-materials[data-screen-fit] :deep(.fit-sheet.fit-compact .doc-action-cell .el-button.is-link) { padding-inline: 3px; }
.order-materials[data-screen-fit] :deep(.fit-sheet.fit-compact .mat-tag) { padding-inline: 2px; }
.order-materials[data-screen-fit] :deep(.fit-sheet.fit-compact input[type=number]::-webkit-inner-spin-button) { margin: 0; appearance: none; }
:deep(.fit-sheet.fit-compact .mat-name) { gap: 2px; flex-wrap: wrap; }
:deep(.fit-sheet.fit-compact .mat-name .el-input) { min-width: min(70px, 100%); }
</style>
