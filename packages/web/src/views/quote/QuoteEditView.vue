<template>
  <div class="edit-page">
    <div class="toolbar">
      <div class="title-wrap">
        <el-button link :icon="Back" @click="goBack">返回</el-button>
        <span class="title">客户报价 · {{ modeLabel }}</span>
        <DocumentSectionMenu />
        <el-tag v-if="form.quoteNo" size="small" type="primary">{{ form.quoteNo }}</el-tag>
        <el-tag v-if="sharedQuote" size="small" effect="plain">历史共享</el-tag>
        <el-tag v-if="statusLabel" size="small" :type="form.status === 'ORDERED' ? 'success' : 'warning'">{{ statusLabel }}</el-tag>
      </div>
      <div class="ops">
        <CompanyTransferButton v-if="editId && transferSource" kind="quotation" :source="transferSource" :has-unsaved-changes="draft.isDirty" />
        <el-button v-if="route.meta.readonly && canEdit && sharedQuote && !statusLocked && form.status" type="primary" @click="router.push({ name: 'QuoteEdit', params: { id: editId } })">编辑原单</el-button>
        <!-- 编辑已有报价时，状态加载出来之前不给保存：那一瞬间 statusLocked 还算不出来，点了会把空表单存上去 -->
        <el-button v-if="!contentDisabled" type="primary" :icon="Check" :loading="saving" @click="save">保存</el-button>
        <el-button v-if="editId" :icon="Printer" @click="printDialog = true">打印/PDF</el-button>
        <el-button v-if="editId" :icon="Download" @click="exportExcel">导出Excel</el-button>
        <el-button v-if="!contentDisabled && editId" :icon="Download" :loading="importing" @click="importDialog = true">从样衣导入</el-button>
        <!-- #218/#215：从样衣「只刷供应商列」（不动已调耗用与单价）。样衣里改了供应商后，草稿报价不用重新导入整表。
             没有关联样衣时禁用；具体口径见 syncSampleSuppliers。 -->
        <el-button v-if="!contentDisabled && editId" :icon="Refresh" :loading="syncingSuppliers" :disabled="!form.sampleId"
          title="把关联样衣当前的供应商刷到明细供应商列；只改供应商，不动报价耗用与单价" @click="syncSampleSuppliers">从样衣同步供应商</el-button>
        <!-- 状态流转按钮一律带 loading（B110）：这些接口后端多数没有锁，网络慢时用户再点一次就会走两遍 -->
        <el-button v-if="canProcess && ['DRAFT', 'ADJUSTING'].includes(form.status)" type="warning" :loading="acting === 'submit'" @click="submitQuote">发出报价</el-button>
        <el-button v-if="canProcess && form.status === 'QUOTED'" plain :loading="acting === 'adjust'" @click="adjustQuote">客户调整</el-button>
        <el-button v-if="canProcess && ['QUOTED', 'ADJUSTING'].includes(form.status)" type="success" :icon="Promotion" :loading="acting === 'contract'" @click="toContract">转销售合同</el-button>
        <!-- #219（需求变更）：历史共享报价可直接归属本公司，原单保留并立即可发出/转合同 -->
        <el-button v-if="editId && sharedQuote && canClaim" type="primary" :loading="claiming" @click="claimCompany">归属本公司</el-button>
        <el-button v-if="editId && canEdit" :icon="CopyDocument" :loading="copying" @click="copy">{{ sharedQuote ? '复制为本公司报价' : '复制' }}</el-button>
      </div>
    </div>

    <el-alert v-if="statusLocked" type="warning" show-icon :closable="false" :title="lockHint" style="margin-bottom:12px" />

    <el-alert v-else-if="sharedQuote" type="info" show-icon :closable="false" title="这张报价由两家公司共享。原单保存后，双方均可查看最新内容。需以本公司名义发出报价或建单时，点「归属本公司」把原单直接归入本公司（也可复制为新草稿）。" style="margin-bottom:12px" />

    <CompanyAssignmentHistory v-if="editId && form.quoteNo && !sharedQuote" kind="quotation" :doc-id="editId" />

    <!-- 关联单据快速跳转(P2#20/#23):上游样衣 + 下游被引用订单;草稿订单引用=占用中软标记(防误改被占用报价,
         单列在 DocLinks 外保证反查为空时也不丢) -->
    <div v-if="docLinks.length || occupiedByDraft" class="doc-links-bar">
      <el-tag v-if="occupiedByDraft" type="warning" size="small" effect="dark">占用中</el-tag>
      <DocLinks :links="docLinks" />
    </div>

    <!-- 打印内容勾选(P3#32/rev G1-G3):对外默认去客户信息与利润率 -->
    <el-dialog v-model="printDialog" title="打印 / 导出 PDF" width="380px">
      <el-checkbox v-model="printOpts.internal">内部留档（含客户信息与利润率）</el-checkbox><br>
      <el-checkbox v-model="printOpts.withImages">含款图（样衣图）</el-checkbox><br>
      <el-checkbox v-model="printOpts.withFees">含费用明细</el-checkbox>
      <div class="hint" style="margin-top:8px">对外报价单不含供应商/成本/客户信息与利润率；打印窗口中「另存为 PDF」即可独立导出文件。</div>
      <template #footer>
        <el-button @click="printDialog = false">取消</el-button>
        <el-button type="primary" @click="printCurrent">打印</el-button>
      </template>
    </el-dialog>

    <!-- Excel 导入预览：先让用户核对认出来的列与行数，再决定追加还是替换 -->
    <el-dialog v-model="xlsxDialog" title="Excel 导入报价明细" width="640px" destroy-on-close>
      <div v-if="xlsxErr" class="hint" style="color:var(--el-color-danger)">{{ xlsxErr }}</div>
      <template v-else>
        <p class="hint">
          文件：<b>{{ xlsxName }}</b>　识别到 <b>{{ xlsxRows.length }}</b> 行、
          <b>{{ Object.keys(xlsxMap).length }}</b> 列（品名为空的行已自动跳过）
        </p>
        <p class="hint">
          列对应：
          <el-tag v-for="f in QUOTE_ITEM_FIELDS.filter((x) => xlsxMap[x.key] != null)" :key="f.key" size="small" style="margin:2px">
            {{ f.label }} ← 第{{ (xlsxMap[f.key] ?? 0) + 1 }}列
          </el-tag>
          <span v-if="!Object.keys(xlsxMap).length" style="color:var(--el-color-danger)">一列都没认出来——请确认表头行里有「品名」等字样</span>
        </p>
        <el-table :data="xlsxRows.slice(0, 5)" size="small" border max-height="240">
          <el-table-column prop="itemName" label="品名" min-width="130" />
          <el-table-column prop="part" label="部位" width="80" />
          <el-table-column prop="color" label="颜色" width="90" />
          <el-table-column prop="unit" label="单位" width="70" />
          <el-table-column prop="quoteUsage" label="报价耗用" width="90" />
          <el-table-column prop="rmbPrice" label="人民币单价" width="100" />
          <el-table-column prop="lossRate" label="损耗%" width="70" />
        </el-table>
        <p class="hint">仅预览前 5 行。导入后可补填未识别的列，并将费用行移入下方的费用明细。</p>
      </template>
      <template #footer>
        <!-- 出错时只留「关闭」：此前照样摆着两个按不动的按钮，用户以为界面卡住了
             （2026-08-11 EVA：「鼠标也是不可操作的状态」）-->
        <el-button @click="xlsxDialog = false">{{ xlsxErr ? '关闭' : '取消' }}</el-button>
        <template v-if="!xlsxErr">
          <el-button :disabled="!xlsxRows.length" @click="applyXlsx(true)">替换现有明细</el-button>
          <el-button type="primary" :disabled="!xlsxRows.length" @click="applyXlsx(false)">追加到明细</el-button>
        </template>
      </template>
    </el-dialog>

    <RuleHint>可从样衣导入材料明细(品名在前);报价合计<b>超审批阈值需主管审批后才能发出</b>;发出后可被订单引用,<b>已成单不可再改</b>;转销售合同会自动建订单(数量留空待补矩阵)。</RuleHint>
    <el-form ref="formRef" scroll-to-error :scroll-into-view-options="{ block: 'center', inline: 'nearest' }" :model="form" :rules="rules" label-width="104px" :disabled="contentDisabled" class="form-body">
      <!-- 主要信息 -->
      <section-block title="▣ 主要信息" badge="18 字段">
        <el-row :gutter="16">
          <el-col :span="8"><el-form-item label="报价单号"><el-input v-model="form.quoteNo" readonly placeholder="保存后自动 Q-YYYYMMDD-序号" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="询价日期" prop="inquiryDate"><el-date-picker v-model="form.inquiryDate" type="date" value-format="YYYY-MM-DD" style="width:100%" /></el-form-item></el-col>
          <el-col :span="8">
            <el-form-item label="关联样衣">
              <!-- 同一页里有三处选样衣，都必须是远程搜索（#108）：只写 filterable 就是本地过滤，等于没改 -->
              <el-select
                v-model="form.sampleId" filterable remote reserve-keyword :remote-method="searchSamples"
                :loading="sampleSearching" clearable :placeholder="sharedQuote ? '搜索共享样衣的款号或编号' : '输入款号 / 样衣编号搜索'" style="width:100%" @change="onSample"
              >
                <el-option v-for="s in samples" :key="s.id" :label="`${s.sample_no} · ${s.style_no}`" :value="s.id" :disabled="sharedQuote && s.company_id !== null" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <!-- 不再无条件必填：直接客户没有中间商（2026-08-04 反馈同 #05）。
                 改为「中间商 / 最终买家至少填一个」，由下方 rules 的 validator 统一把关 -->
            <el-form-item label="中间商" prop="middlemanId">
              <el-select v-model="form.middlemanId" filterable clearable placeholder="选择中间商" style="width:100%" :no-data-text="customerEmpty" @change="onMiddleman">
                <el-option v-for="m in middlemen" :key="m.id" :label="`${m.customer_no} · ${m.name}`" :value="m.id" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="最终买家" prop="buyerId">
              <el-select v-model="form.buyerId" filterable clearable placeholder="选择最终买家" style="width:100%" :no-data-text="customerEmpty">
                <el-option v-for="b in buyers" :key="b.id" :label="`${b.customer_no} · ${b.name}`" :value="b.id" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col v-if="form.buyerId" :span="8">
            <el-form-item label="买家编号"><el-input :model-value="buyerNo" readonly placeholder="选最终买家后带出" /></el-form-item>
          </el-col>
          <el-col :span="8"><el-form-item label="客户款号" prop="styleNo"><el-input v-model="form.styleNo" /></el-form-item></el-col>
          <el-col :span="8">
            <el-form-item label="中间商联系人">
              <el-select v-model="form.middlemanContact" filterable allow-create default-first-option clearable
                placeholder="选择联系人（可自填）" style="width:100%">
                <el-option v-for="c in middlemanContacts" :key="c.value" :label="c.label" :value="c.value" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="外销币种" prop="currency" required>
              <GlobalDictSelect v-model="form.currency" type="currency" placeholder="选择或直接输入" @item="onCurrencyItem" />
            </el-form-item>
          </el-col>
          <el-col :span="8"><el-form-item label="汇率" prop="exchangeRate" required><el-input v-model="form.exchangeRate" type="number" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="贸易国别"><dict-select v-model="form.tradeCountry" :options="tradeCountries" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="结汇方式" prop="settlementMethod"><dict-select v-model="form.settlementMethod" :options="dictSettlement" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="价格条款" prop="priceTerms"><dict-select v-model="form.priceTerms" :options="dictPriceTerms" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="外销员" prop="salesperson"><el-input v-model="form.salesperson" /></el-form-item></el-col>
          <el-col :span="8">
            <el-form-item label="利润率(%)" prop="profitRate">
              <el-input v-model="form.profitRate" type="number" min="0" max="99.99" step="0.01" class="hl-input" />
            </el-form-item>
          </el-col>
          <el-col :span="8"><el-form-item label="报价数量"><el-input v-model="form.quoteQty" type="number" /></el-form-item></el-col>
        </el-row>
      </section-block>

      <!-- 图片与资料。PDF 资料：2026-09-30 #161/#162 Helen「报价里能不能插 PDF 资料，现在只能截图」，
           老板 10-01 拍板只作为附件存档——不进打印/导出、转订单不带 -->
      <section-block title="▣ 图片与资料" badge="3 字段 · 截图/拖拽/PDF">
        <el-row :gutter="16">
          <el-col :span="8"><el-form-item label="图片1"><file-upload v-model="form.image1" :disabled="contentDisabled" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="图片2"><file-upload v-model="form.image2" :disabled="contentDisabled" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="PDF 资料"><file-upload v-model="form.attachments" multiple :limit="10" list-type="text" accept="image/*,.pdf,.xlsx,.xls" :disabled="contentDisabled" tip="只存档，不进打印和导出" /></el-form-item></el-col>
        </el-row>
      </section-block>

      <!-- 报价明细 -->
      <section-block title="▣ 报价明细（从样衣导入）" :badge="form.items.length + ' 行'">
        <template #actions>
          <div class="mat-tools">
            <MaterialRowFinder :rows="form.items" :table="materialLookupTable" name-key="itemName" detail-key="part" placeholder="搜索品名或部位" />
            <TableColumnConfig :state="itemCols" note="按账号保存，隐藏列不影响报价计算、保存与导出。" />
          </div>
        </template>
        <div v-if="!contentDisabled" class="subtable-ops quote-item-ops">
          <el-button size="small" :icon="Plus" @click="addItem">添加行</el-button>
          <!-- #137 daisy：客人临时加料（比如加根拉链）要跟同类辅料排在一起。复制行落在原行正下方，
               改品名/供应商即可，比「添加行」加到末尾再一格格往上挪省事 -->
          <el-button size="small" :icon="CopyDocument" :disabled="!selItems.length" @click="copyItems">复制行</el-button>
          <el-button size="small" :icon="Minus" :disabled="!selItems.length" @click="delItems">删除</el-button>
          <el-tooltip placement="top"
            content="在 Excel 中按列序复制后粘贴追加：部位｜品名｜门幅｜颜色｜供应商｜单位｜报价耗用｜人民币单价｜损耗%｜备注">
            <el-button size="small" @click="pasteItems">Excel 粘贴</el-button>
          </el-tooltip>
          <!-- 直接导 Excel 文件（2026-08-10 Grace：老系统里已有报价，想直接导进来，
               不必先去建样衣再从样衣导入）。列名靠关键词自适应，不要求固定模板 -->
          <el-button size="small" type="primary" plain @click="xlsxInput?.click()">Excel 导入</el-button>
          <input ref="xlsxInput" type="file" accept=".xlsx,.csv,.txt" style="display:none" @change="onXlsxPick" />
          <el-button size="small" type="primary" plain :icon="Download" @click="copyLinesDialog?.open('items')">从其它报价导入</el-button>
          <el-button size="small" :icon="Bottom" :disabled="!selItems.length" @click="moveItemsToFees(selItems)">移入费用明细</el-button>
          <span class="bulk-loss">
            统一损耗%
            <el-input-number v-model="bulkLoss" size="small" :min="0" :max="100" :step="0.5" :controls="false"
              style="width:72px" @change="applyBulkLoss" />
            <el-tooltip placement="top" content="改这里会刷到下面所有明细行，新增/粘贴的行也用这个值；个别行仍可在「损耗%」列单独改">
              <span class="bulk-loss-q">?</span>
            </el-tooltip>
          </span>
          <span class="hint">含损金额 = 人民币单价 × 报价耗用 × (1 + 损耗%)；{{ fxLabel }} = 人民币单价 / 汇率</span>
        </div>
        <TableColumnScroll :table="materialLookupTable" />
        <div class="table-scroll" v-rowdrag="itemDrag">
          <el-table :data="form.items" ref="materialLookupTable" size="small" border v-keynav @selection-change="(v: any[]) => selItems = v">
            <el-table-column type="selection" width="38" fixed="left" />
            <el-table-column label="品名" min-width="150" fixed="left">
              <template #default="{ row }">
                <el-input v-model="row.itemName" size="small" />
                <el-tag v-if="row.deviatedFromSample" type="warning" size="small" style="margin-top:2px" :title="`样衣实测/预估耗用 ${row.sampleUsage}`">已偏离样衣</el-tag>
                <el-tag v-else-if="row.usageIsEstimate" type="info" size="small" style="margin-top:2px">单耗为预估</el-tag>
              </template>
            </el-table-column>
            <el-table-column v-if="itemCols.isVisible('part')" label="部位" width="94"><template #default="{ row }"><el-input v-model="row.part" size="small" /></template></el-table-column>
            <el-table-column v-if="!contentDisabled" label="报价耗用" width="100"><template #default="{ row }"><el-input v-model="row.quoteUsage" size="small" /></template></el-table-column>
            <el-table-column v-if="!contentDisabled" label="人民币单价" width="110"><template #default="{ row }"><el-input v-model="row.rmbPrice" size="small" class="hl-input" /></template></el-table-column>
            <el-table-column v-if="itemCols.isVisible('width')" label="门幅" width="84"><template #default="{ row }"><el-input v-model="row.width" size="small" /></template></el-table-column>
            <!-- #168 YSM：跟样衣一样按色组一组一格（库里仍是逗号串，从样衣导入/粘贴/保存都不变） -->
            <el-table-column v-if="itemCols.isVisible('color')" label="颜色（色组）" min-width="180"><template #default="{ row }"><ColorGroupsInput v-model="row.color" :disabled="contentDisabled" /></template></el-table-column>
            <!-- #218/#215：供应商改为从工厂档案下拉选择（与样衣管理同口径：factoryApi.select()）；
                 allow-create 保留历史手填名称，编辑旧报价不会把原来的文字丢掉 -->
            <el-table-column v-if="itemCols.isVisible('supplier')" label="供应商" min-width="155">
              <template #default="{ row }">
                <el-select v-model="row.supplier" size="small" filterable clearable allow-create default-first-option placeholder="选择或输入" style="width:100%">
                  <el-option v-for="f in supplierFactories" :key="f.id" :label="f.name" :value="f.name" />
                </el-select>
              </template>
            </el-table-column>
            <el-table-column v-if="itemCols.isVisible('unit')" label="单位" width="92">
              <template #default="{ row }">
                <el-select v-model="row.unit" size="small" filterable allow-create default-first-option placeholder="选或输" style="width:100%">
                  <el-option v-for="u in UNIT_OPTIONS" :key="u" :label="u" :value="u" />
                </el-select>
              </template>
            </el-table-column>
            <el-table-column v-if="contentDisabled" label="报价耗用" width="100"><template #default="{ row }"><el-input v-model="row.quoteUsage" size="small" /></template></el-table-column>
            <el-table-column v-if="contentDisabled" label="人民币单价" width="110"><template #default="{ row }"><el-input v-model="row.rmbPrice" size="small" class="hl-input" /></template></el-table-column>
            <el-table-column v-if="itemCols.isVisible('fxPrice')" :label="fxLabel" width="100" align="right"><template #default="{ row }">{{ usd(row.rmbPrice) }}</template></el-table-column>
            <el-table-column v-if="itemCols.isVisible('lossRate')" label="损耗%" width="84"><template #default="{ row }"><el-input v-model="row.lossRate" size="small" /></template></el-table-column>
            <el-table-column label="含损金额" width="110" align="right"><template #default="{ row }"><span class="calc">{{ lossAmt(row) }}</span></template></el-table-column>
            <el-table-column v-if="itemCols.isVisible('remark')" label="备注" min-width="110"><template #default="{ row }"><el-input v-model="row.remark" size="small" /></template></el-table-column>
            <el-table-column v-if="!contentDisabled" label="排序" width="96" align="center" fixed="right">
              <template #default="{ $index }">
                <el-tooltip placement="top" content="按住拖动可调整顺序，或将此行移入下方费用明细">
                  <span class="row-drag-handle" aria-label="拖动明细行">⣿</span>
                </el-tooltip>
                <el-button link size="small" :disabled="$index === 0" @click="moveRow(form.items, $index, -1)">↑</el-button>
                <el-button link size="small" :disabled="$index === form.items.length - 1" @click="moveRow(form.items, $index, 1)">↓</el-button>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </section-block>

      <!-- 费用明细 -->
      <section-block title="▣ 费用明细" badge="4 字段 · 自动带6行" class="quote-fees"
        :class="{ 'fee-drop-ready': draggedItems.length }" @dragover="overFees" @drop="dropInFees">
        <div v-if="!contentDisabled" class="subtable-ops">
          <el-button size="small" :icon="Plus" @click="addFee">添加行</el-button>
          <el-button size="small" :icon="Minus" :disabled="!selFees.length" @click="delFees">删除</el-button>
          <el-button size="small" type="primary" plain :icon="Download" @click="copyLinesDialog?.open('fees')">从其它报价导入费用</el-button>
          <span class="fee-drop-hint">{{ draggedItems.length ? '松开鼠标，移入费用明细' : '可从上表拖入费用行，也可直接填写。' }}</span>
        </div>
        <el-table :data="form.fees" size="small" border v-keynav style="max-width:640px" @selection-change="(v: any[]) => selFees = v">
          <el-table-column type="selection" width="38" />
          <el-table-column label="费用名称" min-width="140"><template #default="{ row }"><el-input v-model="row.feeName" size="small" /></template></el-table-column>
          <el-table-column label="人民币单价" width="120"><template #default="{ row }"><el-input v-model="row.rmbPrice" size="small" class="hl-input" /></template></el-table-column>
          <el-table-column :label="fxLabel" width="110"><template #default="{ row }">{{ usd(row.rmbPrice) }}</template></el-table-column>
          <el-table-column label="报价耗用" width="100"><template #default="{ row }"><el-input v-model="row.quoteUsage" size="small" /></template></el-table-column>
        </el-table>
        <p v-if="!contentDisabled" class="fee-rule">费用按单价 × 报价耗用计算。耗用留空按 1，材料损耗不计入费用。</p>
      </section-block>

      <!-- 报价合计 -->
      <section-block title="▣ 报价合计">
        <div v-if="!contentDisabled" class="quote-breakdown" aria-live="polite">
          <template v-if="calculated">
            <span>（含损材料 {{ pricePart(itemsSum) }} ＋ 费用 {{ pricePart(feesSum) }}）</span>
            <span>÷（1 − 利润率 {{ Number(form.profitRate) }}%）</span>
            <strong>＝ {{ rmbTotal }} 元</strong>
            <span v-if="rate > 0" class="quote-fx">按汇率 {{ rate }} 折算为 {{ usdTotal }} {{ curCode }}</span>
          </template>
          <span v-else class="quote-warning">暂无法计算，请核对金额和利润率。利润率须低于 100%。</span>
        </div>
        <el-row :gutter="16">
          <el-col :span="8"><el-form-item label="报价人民币价格" label-width="122px"><el-input :model-value="rmbTotal" readonly class="total-input" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item :label="`报价${curCode}价格`" label-width="114px"><el-input :model-value="usdTotal" readonly class="total-input" /></el-form-item></el-col>
          <el-col :span="24"><el-form-item label="备注说明"><el-input v-model="form.totalRemark" type="textarea" :rows="2" /></el-form-item></el-col>
        </el-row>
        <div v-if="contentDisabled" class="hint">显示已保存的报价金额。</div>
      </section-block>
    </el-form>

    <!-- 从样衣导入对话框 -->
    <el-dialog v-model="importDialog" title="从样衣导入材料明细" width="480px">
      <!-- 远程搜索而不是本地过滤（#107 ZYT：「样衣管理里面搜款号能搜到，为什么报价管理从样衣导入搜不到」）。
           原来只拉前 100 条样衣、filterable 在这 100 条里挑，生产上样衣已 158 条——
           第 101 条之后的款号在这儿永远搜不出来，而样衣管理页是走后端搜的，所以那边找得到。 -->
      <el-select
        v-model="importSampleId" filterable remote reserve-keyword :remote-method="searchSamples"
        :loading="sampleSearching" :placeholder="sharedQuote ? '搜索共享样衣的款号或编号' : '输入款号 / 样衣编号搜索'" style="width:100%"
      >
        <el-option v-for="s in importableSamples" :key="s.id" :label="`${s.sample_no} · ${s.style_no}`" :value="s.id" />
      </el-select>
      <p class="hint" style="margin-top:6px">全库按款号或样衣编号搜索，自动过滤已废弃样衣。</p>
      <p class="hint" style="margin-top:8px">将把样衣材料明细复制到报价明细（部位/品名/门幅/颜色/供应商/耗用），覆盖现有明细。</p>
      <template #footer>
        <el-button @click="importDialog = false">取消</el-button>
        <el-button type="primary" :loading="importing" :disabled="!importSampleId" @click="doImport">导入</el-button>
      </template>
    </el-dialog>

    <!-- 从其它报价勾选导入报价明细与费用明细 -->
    <QuoteCopyLinesDialog
      ref="copyLinesDialog"
      :current-quote-id="editId"
      :current-middleman-id="form.middlemanId"
      @import="applyImportedQuoteLines"
    />
  </div>
</template>

<script setup lang="ts">
import CompanyTransferButton from '@/components/CompanyTransferButton.vue';
import type { TransferSource } from '@/api/companyScope';
import MaterialRowFinder from '@/components/MaterialRowFinder.vue';
import DocumentSectionMenu from '@/components/DocumentSectionMenu.vue';
import CompanyAssignmentHistory from '@/components/CompanyAssignmentHistory.vue';
import { dateOrNull, txt } from '@/utils/clearable';
import { errToast } from '@/api';
import { ref, shallowRef, reactive, computed, nextTick, onMounted, h } from 'vue';
import TableColumnConfig from '@/components/TableColumnConfig.vue';
import TableColumnScroll from '@/components/TableColumnScroll.vue';
import { useTableColumns } from '@/utils/tableColumns';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import type { FormInstance, FormRules } from 'element-plus';
import { Back, Bottom, Check, Plus, Minus, Download, Promotion, CopyDocument, Printer, Refresh } from '@element-plus/icons-vue';
import { ElSelect, ElOption } from 'element-plus';
import { quoteApi } from '@/api/quote';
import { useAuthStore } from '@/stores/auth';
import { customerApi } from '@/api/customer';
import { sampleApi } from '@/api/sample';
import { factoryApi } from '@/api/factory';
import { useRemoteOptions, listParams } from '@/utils/remoteOptions';
import { currentCompany } from '@/utils/companyScope';
import GlobalDictSelect from '@/components/DictSelect.vue';
import { pasteRowsFromClipboard } from '@/utils/pasteRows';
import { parseSheetFile, guessMapping, rowsToMaterials, QUOTE_ITEM_FIELDS } from '@/utils/sheetImport';
import { CLIPBOARD_CANCELLED } from '@/utils/clipboard';
import { useFormDraft } from '@/utils/formDraft';
import ColorGroupsInput from '@/components/ColorGroupsInput.vue';
import QuoteCopyLinesDialog, { type QuoteImportPayload } from './QuoteCopyLinesDialog.vue';
import { printQuote } from '@/utils/quotePrint';
import { exportQuoteExcel } from '@/utils/quoteExcel';
import FileUpload from '@/components/FileUpload.vue';
import type { DocLink } from '@/components/DocLinks.vue'; // 仅取类型:组件已全局注册
import { DEFAULT_QUOTE_FEES, QUOTE_STATUS_LABEL, QUOTE_EDITABLE_STATUSES, UserRole } from '@i9/types';
import { customerEmptyText } from '@/utils/customerEmptyHint';
import { TRADE_COUNTRIES, DICT_PRICE_TERMS, DICT_SETTLEMENT } from '@/constants/regions';
import { UNIT_OPTIONS } from '@/constants/units';
import { halfFilledRows, halfFilledMessage } from '@/utils/lineCheck';
// 判断「这一行人填过东西没有」时看的列。**不含 lossRate**：它自带统一损耗%默认值，
// 放进来会把纯空行也判成填了一半
const QUOTE_ITEM_TOUCHED = ['part', 'width', 'color', 'supplier', 'unit', 'quoteUsage', 'rmbPrice', 'remark'];
import { moveItem } from '@/utils/tableRowDrag';
import { fxPriceLabel } from '@/utils/currency';
import { todayStr } from '@/utils/format';
import { num, checkNumericCells, type NumCol } from '@/utils/numGuard';

const SectionBlock = (props: { title: string; badge?: string }, { slots }: any) =>
  h('div', { class: 'section-block' }, [
    h('div', { class: 'section-head' }, [
      h('span', { class: 'section-title', role: 'heading', 'aria-level': 2, tabindex: -1, 'data-document-section': props.title }, props.title),
      props.badge ? h('span', { class: 'section-badge' }, props.badge) : null,
      slots.actions ? slots.actions() : null,
    ]),
    h('div', { class: 'section-body' }, slots.default?.()),
  ]);
const DictSelect = (props: any, { emit }: any) =>
  h(ElSelect, {
    modelValue: props.modelValue, filterable: true, clearable: true, allowCreate: true,
    placeholder: '点击选择', style: 'width:100%', 'onUpdate:modelValue': (v: any) => emit('update:modelValue', v),
  }, () => (props.options ?? []).map((o: string) => h(ElOption, { key: o, label: o, value: o })));

const materialLookupTable = ref<({ $el: HTMLElement; doLayout?: () => void }) | null>(null);
const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();
const itemCols = useTableColumns(
  'quote.items',
  [
    { key: 'part', label: '部位' },
    { key: 'width', label: '门幅' },
    { key: 'color', label: '颜色（色组）' },
    { key: 'supplier', label: '供应商' },
    { key: 'unit', label: '单位' },
    { key: 'fxPrice', label: '外币单价' },
    { key: 'lossRate', label: '损耗%' },
    { key: 'remark', label: '备注' },
  ],
  () => authStore.userId,
  () => { void nextTick(() => materialLookupTable.value?.doLayout?.()); },
);
const canEdit = computed(() => authStore.hasRole(UserRole.ADMIN, UserRole.BUSINESS));
// #219：历史共享报价「归属本公司」权限同报价编辑角色（含主管），后端再校客户授权
const canClaim = computed(() => authStore.hasRole(UserRole.ADMIN, UserRole.SUPERVISOR, UserRole.BUSINESS));
const claiming = ref(false);
const sharedQuote = ref(false);
const readonly = computed(() => !!route.meta.readonly || !canEdit.value);
// 状态锁（2026-09-09 老板拍板）：已报价/已成单的报价单后端一律拒改（quote.service 与这里共用 QUOTE_EDITABLE_STATUSES）。
// 以前页面照样让填、点保存才报 400「只有草稿/客户调整状态的报价单可以编辑」，一个月被撞了 47 次。
// 现在直接置只读，顶部说清出路；「客户调整」「转销售合同」等状态动作不受影响。
const statusLocked = computed(() => !!editId.value && !!form.status && !(QUOTE_EDITABLE_STATUSES as readonly string[]).includes(form.status));
const contentDisabled = computed(() => readonly.value || statusLocked.value || loadFailed.value || (!!editId.value && !form.status));
const canProcess = computed(() => !!editId.value && !!form.status && !readonly.value && !sharedQuote.value && !loadFailed.value);
const lockHint = computed(() => {
  if (loadFailed.value) return '报价单没有加载成功，本页只能看——请刷新页面重试。';
  if (!statusLocked.value) return '';
  const st = statusLabel.value || form.status;
  if (sharedQuote.value) return `共享报价当前状态为「${st}」，原单已锁定。需要另行报价时，可复制为本公司草稿。`;
  if (form.status === 'QUOTED') return `报价单已「${st}」，内容不可修改；要改价请点右上角「客户调整」，改完再「发出报价」。`;
  if (form.status === 'ORDERED') return `报价单已「${st}」（已转销售合同），不可修改；后续改动请在订单里做。`;
  return `报价单当前「${st}」，不可修改。`;
});
const transferSource = shallowRef<TransferSource>();
const editId = computed(() => (route.params.id ? Number(route.params.id) : null));
const modeLabel = computed(() => (readonly.value ? '查看' : editId.value ? '编辑' : '新建'));

const tradeCountries = TRADE_COUNTRIES, dictPriceTerms = DICT_PRICE_TERMS, dictSettlement = DICT_SETTLEMENT;
const middlemen = ref<any[]>([]);
const buyers = ref<any[]>([]);
const samples = ref<any[]>([]);
// #218/#215 报价明细供应商下拉选项：复用样衣管理的供应商口径（/factories/select 已启用工厂，含面料/辅料/其他）
const supplierFactories = ref<any[]>([]);
const importableSamples = computed(() => {
  const active = samples.value.filter((s) => s?.status !== 'ABANDONED');
  return sharedQuote.value ? active.filter((s) => s.company_id === null) : active;
});

// 统一损耗%（用户反馈 2026-08-07 daisy：「需要在上面加一个统一的，不需要每行都填」）。
// 它是「新行默认值 + 一键刷全表」，**不取消**每行那列——拉链/织带跟面料的损耗本就可能不同，
// 统一填完仍可单独改某行。DEFAULT_LOSS 是历来的默认值，别改，会动到既有报价的口径。
const DEFAULT_LOSS = 3;
const bulkLoss = ref<number | string>(DEFAULT_LOSS);
const lossOrDefault = (v: unknown) => {
  const n = Number(v);
  return v === '' || v == null || !Number.isFinite(n) ? Number(bulkLoss.value) || 0 : n;
};
/** 改「统一损耗%」即刷到所有明细行（这正是她要的"不用每行都填"） */
function applyBulkLoss() {
  const v = Number(bulkLoss.value);
  if (!Number.isFinite(v) || v < 0) return;
  form.items.forEach((r: any) => { r.lossRate = v; });
}

// sampleMaterialId：从样衣导入的行带关联键（api-fb 契约：DTO items 回传 camelCase，后端持久化到 sample_material_id）
const emptyItem = () => ({ part: '', itemName: '', width: '', color: '', supplier: '', unit: '', quoteUsage: '', rmbPrice: '', lossRate: Number(bulkLoss.value) || DEFAULT_LOSS, remark: '', sampleMaterialId: undefined as number | undefined });
const emptyFee = (n = '') => ({ feeName: n, defaultName: n, rmbPrice: '', quoteUsage: 1 });
// 客户下拉为空时说清原因（#141，非管理员多半是还没被授权客户）
const customerEmpty = computed(() => customerEmptyText(authStore.hasRole(UserRole.ADMIN)));
const form = reactive<any>({
  // 本地日期（B097）：toISOString 是 UTC 日期，早 8 点前新建的报价询价日期会是昨天
  quoteNo: '', inquiryDate: todayStr(), sampleId: undefined,
  middlemanId: undefined, buyerId: undefined, buyerNo: '', styleNo: '', middlemanContact: '',
  // 新建默认值（设计稿字典默认：英国 / T/T 30天 / FOB 上海；汇率/利润率按用户反馈默认 6.5 / 10%；编辑载入会覆盖）
  currency: 'USD', exchangeRate: 6.5, tradeCountry: '英国', settlementMethod: 'T/T 30天', priceTerms: 'FOB 上海',
  salesperson: authStore.realName || '', profitRate: 10, quoteQty: '', totalRemark: '', status: '',
  image1: '', image2: '', attachments: '',
  items: [emptyItem()], fees: DEFAULT_QUOTE_FEES.map((n) => emptyFee(n)),
});
// 本地草稿：输入自动暂存，保存报错/误关页面可恢复；保存成功清除
const draft = useFormDraft(`quote:${route.fullPath}`, form);
const copying = ref(false);   // 复制的 in-flight 守卫
// 买家编号：随所选最终买家带出（列表里就有 customer_no；编辑载入兜底用 buyer_no 快照）
const buyerNo = computed(() => buyers.value.find((b) => b.id === form.buyerId)?.customer_no ?? form.buyerNo ?? '');
// 中间商联系人下拉选项（来自中间商客户档案 contacts；可自填）
const middlemanContacts = ref<Array<{ label: string; value: string }>>([]);

const rate = computed(() => Number(form.exchangeRate) || 0);
// 外销价一栏跟随单据币种，不再写死「美金」（2026-08-04 反馈 #13：选了 CNY 还显示 $/美金）。
// 变量名 usd/usdTotal 沿用不改（改名会牵动模板与粘贴导入多处），只纠正对外展示的文案。
const curCode = computed(() => String(form.currency || 'USD').toUpperCase());
const fxLabel = computed(() => fxPriceLabel(curCode.value));
const usd = (rmb: any) => (rate.value > 0 && rmb !== '' && rmb != null ? (Number(rmb) / rate.value).toFixed(2) : '-');
const lossAmt = (row: any) => {
  const v = row2loss(row);
  return v ? v.toFixed(2) : '0.00';
};
import {quotePrice} from '@i9/types';
const storedPrice=ref<{rmb_total:number|null;usd_total:number|null}>();
const itemsSum = computed(() => form.items.filter((x:any)=>x.itemName).reduce((s: number, r: any) => s + (Number(row2loss(r))), 0));
function row2loss(row: any) { return +((Number(row.rmbPrice) || 0) * (Number(row.quoteUsage) || 0) * (1 + (num(row.lossRate) ?? 3) / 100)).toFixed(4); }
const feesSum = computed(() => form.fees.filter((x:any)=>x.feeName).reduce((s: number, f: any) => s + (Number(f.rmbPrice) || 0) * (num(f.quoteUsage) ?? 1), 0));
const pricePart = (n:number) => n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 8 });
const calculated=computed(()=>contentDisabled.value&&storedPrice.value? storedPrice.value : quotePrice(itemsSum.value,feesSum.value,Number(form.profitRate),rate.value));
const rmbTotal = computed(() => calculated.value?.rmb_total==null?'-':Number(calculated.value.rmb_total).toFixed(2));
const usdTotal = computed(() => calculated.value?.usd_total==null?'-':Number(calculated.value.usd_total).toFixed(2));
const statusLabel = computed(() => (QUOTE_STATUS_LABEL as any)[form.status] ?? '');

const formRef = ref<FormInstance>();
const saving = ref(false);
const selItems = ref<any[]>([]); const selFees = ref<any[]>([]);
const copyLinesDialog = ref<InstanceType<typeof QuoteCopyLinesDialog> | null>(null);
const importDialog = ref(false); const importSampleId = ref<number>();
const importing = ref(false);         // 导入进行中（B110 同类）
// 状态流转的进行中标志（B110）：同一时刻只跑一个，按钮 :loading
const acting = ref<string | null>(null);
async function runAction(key: string, fn: () => Promise<void>) {
  if (acting.value) return;
  acting.value = key;
  try { await fn(); } finally { acting.value = null; }
}
// 单据装载失败（B106）：停在空白表单上还能编辑、能保存，一存就把明细清空
const loadFailed = ref(false);
const rules: FormRules = {
  inquiryDate: [{ required: true, message: '请选择询价日期', trigger: 'change' }],
  // 中间商/最终买家不再各自硬必填——直接客户没有中间商、只走中间商的单子也可能没具体终端买家。
  // 但 quotation.customer_id 是 NOT NULL，单子总得挂到一个客户上，所以要求「两者至少填一个」，
  // 后端按 middlemanId ?? customerId ?? buyerId 兜底落库（与 7-27 订单/样衣同口径）。
  middlemanId: [{
    validator: (_r: any, _v: any, cb: any) => (form.middlemanId || form.buyerId
      ? cb() : cb(new Error('中间商与最终买家至少填一个'))),
    trigger: 'change',
  }],
  buyerId: [{
    validator: (_r: any, _v: any, cb: any) => (form.middlemanId || form.buyerId
      ? cb() : cb(new Error('中间商与最终买家至少填一个'))),
    trigger: 'change',
  }],
  styleNo: [{ required: true, message: '请填写客户款号', trigger: 'blur' }],
  currency: [{ required: true, message: '请选择外销币种', trigger: 'change' }],
  exchangeRate: [{ validator: (_r, _v, cb) => (rate.value > 0 ? cb() : cb(new Error('汇率必须 > 0'))), trigger: 'blur' }],
  settlementMethod: [{ required: true, message: '请选择结汇方式', trigger: 'change' }],
  priceTerms: [{ required: true, message: '请选择价格条款', trigger: 'change' }],
  salesperson: [{ required: true, message: '请填写外销员', trigger: 'blur' }],
  profitRate: [{ required: true, message: '请填写利润率', trigger: 'blur' },{pattern:/^(?:\d{1,2})(?:\.\d{1,2})?$/,message:'利润率应为 0 至 99.99%',trigger:'blur'}],
};

function addItem() { form.items.push(emptyItem()); }
// 复制行（#137）：落在原行正下方；「已偏离样衣/单耗为预估」是原行跟样衣比对出来的标记，新行不继承
function copyItems() {
  const n = selItems.value.length;
  for (const src of selItems.value) {
    const at = form.items.indexOf(src);
    if (at < 0) continue;
    // 复制出来的是报价侧新增行：清掉样衣材料关联键，否则回写供应商会误改原样衣行（#218/#215）
    form.items.splice(at + 1, 0, { ...src, usageIsEstimate: false, deviatedFromSample: false, sampleUsage: undefined, sampleMaterialId: undefined });
  }
  ElMessage.success(`已复制 ${n} 行，新行在原行正下方`);
}
function delItems() { form.items = form.items.filter((r: any) => !selItems.value.includes(r)); if (!form.items.length) form.items.push(emptyItem()); }
function addFee() { form.fees.push(emptyFee()); }
function delFees() { form.fees = form.fees.filter((r: any) => !selFees.value.includes(r)); }

function applyImportedQuoteLines(payload: QuoteImportPayload) {
  if (contentDisabled.value) return;
  const cleanNum = (v: unknown) => {
    if (v === '' || v == null) return '';
    const n = Number(v);
    return Number.isFinite(n) ? n : v;
  };
  const importedItems = (payload.items ?? [])
    .filter((i: any) => String(i?.item_name ?? '').trim())
    .map((i: any) => ({
      ...emptyItem(),
      part: i.part ?? '',
      itemName: String(i.item_name ?? '').trim(),
      width: i.width ?? '',
      color: i.color ?? '',
      supplier: i.supplier ?? '',
      unit: i.unit ?? '',
      puller: i.puller ?? '',
      zipperTeeth: i.zipper_teeth ?? '',
      codeBand: i.code_band ?? '',
      quoteUsage: cleanNum(i.quote_usage),
      rmbPrice: cleanNum(i.rmb_price),
      lossRate: lossOrDefault(i.loss_rate),
      remark: i.remark ?? '',
      // 跨报价导入的明细不继承来源报价的样衣材料关联与偏离标记
      usageIsEstimate: false,
      deviatedFromSample: false,
      sampleUsage: undefined,
      sampleMaterialId: undefined,
    }));

  if (importedItems.length) {
    const first = form.items[0];
    const onlyEmptyRow = form.items.length === 1
      && blankCell(first?.itemName)
      && QUOTE_ITEM_TOUCHED.every((key) => blankCell(first?.[key]));
    if (onlyEmptyRow) form.items = [];
    form.items.push(...importedItems);
  }

  let filledFeeCount = 0;
  let appendedFeeCount = 0;
  const incomingFees = (payload.fees ?? []).filter((f: any) => String(f?.fee_name ?? '').trim());
  if (incomingFees.length) {
    // 优先填入当前费用表中同名的空白行（含默认预设 6 行），避免重复出现同名空行；已填价格的费用保留不覆盖
    const blankSlots = new Map<string, any>();
    for (const fee of form.fees) {
      const key = String(fee?.feeName ?? '').trim();
      if (key && blankCell(fee.rmbPrice) && !blankSlots.has(key)) {
        blankSlots.set(key, fee);
      }
    }
    for (const src of incomingFees) {
      const feeName = String(src.fee_name).trim();
      const rmbPrice = cleanNum(src.rmb_price);
      const quoteUsage = blankCell(src.quote_usage) ? 1 : Number(src.quote_usage);
      const slot = blankSlots.get(feeName);
      if (slot) {
        slot.rmbPrice = rmbPrice;
        slot.quoteUsage = Number.isFinite(quoteUsage) ? quoteUsage : 1;
        slot.defaultName = '';
        blankSlots.delete(feeName);
        filledFeeCount++;
      } else {
        form.fees.push({
          feeName,
          defaultName: '',
          rmbPrice,
          quoteUsage: Number.isFinite(quoteUsage) ? quoteUsage : 1,
        });
        appendedFeeCount++;
      }
    }
  }

  const totalFees = filledFeeCount + appendedFeeCount;
  const parts: string[] = [];
  if (importedItems.length) parts.push(`${importedItems.length} 行报价明细`);
  if (totalFees) parts.push(`${totalFees} 行费用明细`);
  if (!parts.length) return;
  const srcTag = payload.sourceQuoteNo ? `从 ${payload.sourceQuoteNo} ` : '';
  const slotHint = filledFeeCount ? `（其中 ${filledFeeCount} 行费用已填入对应空白项）` : '';
  ElMessage.success(`已${srcTag}导入 ${parts.join('、')}${slotHint}`);
}

const blankCell = (value: unknown) => value == null || String(value).trim() === '';
// 老报价表有时用单独一行作分隔。同行填有金额、耗用等资料时，仍按业务明细保留。
function isFeeHeading(row: any) {
  return /^费用明细[：:]?$/.test(String(row.itemName ?? '').trim())
    && QUOTE_ITEM_TOUCHED.every((key) => blankCell(row[key]));
}

function moveItemsToFees(selected: any[]) {
  if (contentDisabled.value) return;
  const selection = new Set(selected);
  const rows = form.items.filter((row: any) => selection.has(row) && !blankCell(row.itemName));
  const charges = rows.filter((row: any) => !isFeeHeading(row));
  if (!charges.length) { ElMessage.info('请选择已填写费用名称的明细行'); return; }

  // 只填同名的空白预设行。同一行仅使用一次，已填价格（含零元）或已改耗用的费用另行保留。
  const slots = new Map<string, any>();
  for (const fee of form.fees) {
    if (fee.defaultName && fee.defaultName === fee.feeName && blankCell(fee.rmbPrice) && Number(fee.quoteUsage) === 1) {
      slots.set(fee.feeName, fee);
    }
  }
  for (const row of charges) {
    const feeName = String(row.itemName).trim();
    const fee = { feeName, rmbPrice: row.rmbPrice ?? '', quoteUsage: blankCell(row.quoteUsage) ? 1 : row.quoteUsage };
    const slot = slots.get(feeName);
    if (slot) {
      Object.assign(slot, fee, { defaultName: '' });
      slots.delete(feeName);
    } else {
      form.fees.push(fee);
    }
  }
  const moved = new Set(rows);
  const remaining = form.items.filter((row: any) => !moved.has(row));
  if (!remaining.length) remaining.push(emptyItem());
  form.items.splice(0, form.items.length, ...remaining);
  ElMessage.success(`已将 ${charges.length} 行移入费用明细`);
}

const draggedItems = shallowRef<any[]>([]);
const itemDragType = 'application/x-i9-quote-item';
const itemDrag = {
  move(from: number, to: number) {
    if (!contentDisabled.value) moveItem(form.items, from, to);
  },
  start(from: number, event: DragEvent) {
    const row = form.items[from];
    if (contentDisabled.value || !row) return;
    draggedItems.value = selItems.value.includes(row) ? [...selItems.value] : [row];
    // 在费用区以外松手时，不向其他输入框粘入排序行号。
    event.dataTransfer?.clearData('text/plain');
    event.dataTransfer?.setData(itemDragType, '1');
  },
  end() { draggedItems.value = []; },
};
function overFees(event: DragEvent) {
  if (contentDisabled.value || !draggedItems.value.length || !event.dataTransfer?.types.includes(itemDragType)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
}
function dropInFees(event: DragEvent) {
  if (!draggedItems.value.length || !event.dataTransfer?.types.includes(itemDragType)) return;
  event.preventDefault();
  moveItemsToFees(draggedItems.value);
}
// 行上下调序（用户反馈：材料顺序写好后需要可调整；sort_order 按数组顺序落库）
function moveRow(list: any[], i: number, dir: -1 | 1) {
  const j = i + dir;
  if (j < 0 || j >= list.length) return;
  const [r] = list.splice(i, 1);
  list.splice(j, 0, r);
}
// 切换中间商：直接覆盖带出价格条款/结汇方式/贸易国别（客户档案是权威来源）；联系人清空并重载选项
function onMiddleman(id: number) {
  const m = middlemen.value.find((x) => x.id === id);
  if (m) {
    form.priceTerms = m.price_terms ?? '';
    form.settlementMethod = m.settlement_method ?? '';
    form.tradeCountry = m.trade_country ?? '';
  }
  form.middlemanContact = '';
  loadContacts(id);
}

// 中间商联系人选项：取客户档案 contacts，label=姓名（职务），value=姓名
async function loadContacts(middlemanId?: number) {
  middlemanContacts.value = [];
  if (!middlemanId) return;
  try {
    const res: any = await customerApi.get(middlemanId);
    const contacts: any[] = (res.data ?? res)?.contacts ?? [];
    middlemanContacts.value = contacts
      .filter((c) => c.name)
      .map((c) => ({ label: c.title ? `${c.name}（${c.title}）` : c.name, value: c.name }));
  } catch { /* 联系人加载失败不阻断编辑 */ }
}

// 选关联样衣：带入中间商/款号/最终买家（仅当前值为空时，不覆盖已填内容）
async function onSample(id?: number) {
  if (!id) return;
  try {
    const res: any = await sampleApi.get(id);
    const s = res.data ?? res;
    // 最终买家挂在中间商名下：报价已经选了别的中间商时，样衣上的买家不是这张报价的买家，不带
    // （2026-09-15 #142 Nina：报价中间商是晋江必迪斯，导入的样衣挂在 BDS 下，带出了 BDS 的买家 SV）
    // 样衣可能是别人建的、挂在你没被授权的中间商下（2026-09-21 Amanda 选了 ZYT 建的 DATEX 样衣）。
    // 客户资料按授权可见，这种中间商带进来也存不上——当场说清楚，而不是等点保存才报错
    if (!form.middlemanId && s.customer_id && !(await canUseCustomer(s.customer_id))) {
      ElMessageBox.alert(
        `这件样衣挂在中间商「${s.middleman_name || `#${s.customer_id}`}」名下，这个客户还没授权给你，所以不能用它建报价。`
        + '请联系主管在「客户管理」里给你授权该客户后再建。',
        '客户未授权', { type: 'warning' },
      ).catch(() => {});
      if (!form.styleNo && s.style_no) form.styleNo = s.style_no;
      return;
    }
    const sameMiddleman = !form.middlemanId || String(form.middlemanId) === String(s.customer_id ?? '');
    if (!form.middlemanId && s.customer_id) {
      form.middlemanId = s.customer_id;
      loadContacts(s.customer_id);
    }
    if (!form.styleNo && s.style_no) form.styleNo = s.style_no;
    if (!form.buyerId && s.buyer_id) {
      if (!sameMiddleman) ElMessage.info('这件样衣的中间商和报价不同，样衣上的最终买家没有带入');
      // 最终买家同样按授权可见：生产上 Dean/Nina 就是这样建出了自己打不开的报价（买家 LRS 没授权给他们）
      else if (!(await canUseCustomer(s.buyer_id, 'buyer'))) {
        ElMessage.warning(`样衣上的最终买家「${s.buyer_name || `#${s.buyer_id}`}」还没授权给你，没有带入；需要的话请主管在「客户管理」授权`);
      } else form.buyerId = s.buyer_id;
    }
    // 样衣带出的中间商/买家同样可能不在前 100 条选项里 → 按需补拉
    await ensureSelectedOptions();
  } catch { /* 样衣详情失败不阻断 */ }
}

// 这个客户当前账号能不能用：已在下拉选项里 = 能；不在（可能只是没排进前 100 条）就静默查一次详情，
// 查不到（未授权，后端与「不存在」同响应）= 不能。管理员后端不限，下拉里一定有
async function canUseCustomer(id: number | string, kind: 'middleman' | 'buyer' = 'middleman'): Promise<boolean> {
  const opts = kind === 'buyer' ? buyers.value : middlemen.value;
  if (opts.some((m: any) => String(m.id) === String(id))) return true;
  try { await customerApi.get(Number(id), { silent: true }); return true; } catch { return false; }
}

// 切换币种：从 currency 字典带出默认汇率（字典 value=默认汇率）
// 币种命中字典项时带出参考汇率（DictSelect 直接给整项，省一次接口）
function onCurrencyItem(d: any) {
  const rateVal = Number(d?.value);
  if (Number.isFinite(rateVal) && rateVal > 0) form.exchangeRate = rateVal;
}

// ── Excel 文件导入（2026-08-10 Grace：老系统里已有报价，想直接导进来，
// 不必先建样衣再从样衣导入）。与「Excel 粘贴」的区别：粘贴按固定列序，导入靠表头关键词自适应，
// 因为她手上的老表列序五花八门，要求对齐模板等于没解决问题。
const xlsxInput = ref<HTMLInputElement | null>(null);
const xlsxDialog = ref(false);
const xlsxName = ref('');
const xlsxErr = ref('');
const xlsxRows = ref<any[]>([]);
const xlsxMap = ref<Record<string, number>>({});

async function onXlsxPick(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = ''; // 允许连选同一个文件（否则第二次不触发 change）
  if (!file) return;
  xlsxName.value = file.name;
  xlsxErr.value = '';
  xlsxRows.value = [];
  xlsxMap.value = {};
  xlsxDialog.value = true;
  try {
    const rows = await parseSheetFile(file, QUOTE_ITEM_FIELDS);
    const { mapping, hasHeader, headerRow } = guessMapping(rows, QUOTE_ITEM_FIELDS);
    if (!hasHeader) { xlsxErr.value = '没找到表头行——请确认第一行（或前 5 行内）有「品名」「单价」这类列名'; return; }
    xlsxMap.value = mapping;
    // 表头行本身不能当数据，从它下一行开始取
    xlsxRows.value = rowsToMaterials(rows.slice(headerRow + 1), mapping, [], QUOTE_ITEM_FIELDS)
      .filter((row) => !isFeeHeading(row));
    if (!xlsxRows.value.length) xlsxErr.value = '没解析出任何有效行（品名为空的行会被跳过）';
  } catch (err: any) {
    xlsxErr.value = err?.message ?? '文件解析失败';
  }
}

function applyXlsx(replace: boolean) {
  const toNum = (v: any) => {
    if (v === '' || v == null) return '';
    const n = Number(String(v).replace(/,/g, ''));
    return Number.isFinite(n) ? n : '';
  };
  const mapped = xlsxRows.value.map((r: any) => ({
    ...emptyItem(), ...r,
    quoteUsage: toNum(r.quoteUsage), rmbPrice: toNum(r.rmbPrice),
    // 表里没填损耗% 时用顶部「统一损耗%」兜底，与粘贴路径同口径
    lossRate: lossOrDefault(toNum(r.lossRate) === '' ? null : toNum(r.lossRate)),
  }));
  if (replace) form.items = mapped;
  else {
    // 只有一行空白行时替换它，否则真追加（与粘贴路径同行为）
    if (form.items.length === 1 && !form.items[0].itemName && !form.items[0].part) form.items = [];
    form.items.push(...mapped);
  }
  xlsxDialog.value = false;
  ElMessage.success(`已${replace ? '替换为' : '导入'} ${mapped.length} 行明细`);
}

// Excel 粘贴追加明细（列序：部位/品名/门幅/颜色/供应商/单位/报价耗用/人民币单价/损耗%/备注）
async function pasteItems() {
  try {
    const rows = await pasteRowsFromClipboard<any>([
      'part', 'itemName', 'width', 'color', 'supplier', 'unit', 'quoteUsage', 'rmbPrice', 'lossRate', 'remark',
    ]);
    const toNum = (v: any) => {
      if (v === '' || v == null) return '';
      const n = Number(String(v).replace(/,/g, ''));
      return Number.isFinite(n) ? n : '';
    };
    const mapped = rows.filter((r) => !isFeeHeading(r)).map((r: any) => ({
      ...emptyItem(), ...r,
      quoteUsage: toNum(r.quoteUsage), rmbPrice: toNum(r.rmbPrice),
      // 粘贴的表里没填损耗% 时，用顶部「统一损耗%」兜底（此前硬编码 3，统一值就白设了）
      lossRate: lossOrDefault(toNum(r.lossRate) === '' ? null : toNum(r.lossRate)),
    }));
    // 追加；若当前只有一行空白行则替换之
    if (form.items.length === 1 && !form.items[0].itemName && !form.items[0].part) form.items = [];
    form.items.push(...mapped);
    ElMessage.success(`已粘贴 ${mapped.length} 行`);
  } catch (e: any) {
    if (e === CLIPBOARD_CANCELLED) return; // 用户在兜底粘贴框里点了取消，不是错误
    ElMessage.error(e?.message ?? '粘贴失败——请先在 Excel 中复制表格区域');
  }
}

// ── #218/#215 供应商同步（方向 B 的手动入口：样衣 → 报价，只刷供应商列）──
const syncingSuppliers = ref(false);
const materialMatchKey = (name: unknown, part: unknown) => {
  const n = String(name ?? '').trim();
  const p = String(part ?? '').trim();
  return n || p ? `${n}||${p}` : '';
};
/**
 * 「从样衣同步供应商」：把关联样衣当前的材料供应商刷到本报价明细。
 * 只改明细行的 supplier，不动报价耗用、单价、费用；也不动报价状态。
 * 匹配规则（方案 §4.2）：优先用后端从样衣导入时写入的 sample_material_id（防同名材料误匹配）；
 * 历史数据没有该键时按「品名+部位」**唯一命中**才回填，命中多行就跳过不乱猜。
 * 样衣里该行没填供应商时保留报价原值——同步是补/改，不能把已有数据清空。
 */
async function syncSampleSuppliers() {
  if (syncingSuppliers.value || contentDisabled.value) return;
  if (!form.sampleId) { ElMessage.warning('请先在「关联样衣」选择样衣，再同步供应商'); return; }
  syncingSuppliers.value = true;
  try {
    const res: any = await sampleApi.get(Number(form.sampleId));
    const materials: any[] = (res?.data ?? res)?.materials ?? [];
    if (!materials.length) { ElMessage.warning('关联样衣还没有材料明细，没有可同步的供应商'); return; }
    const byLinkId = new Map<string, any>();
    const byKey = new Map<string, any[]>();
    for (const m of materials) {
      if (m?.id != null) byLinkId.set(String(m.id), m);
      const key = materialMatchKey(m?.item_name, m?.part);
      if (!key) continue;
      const list = byKey.get(key) ?? [];
      list.push(m);
      byKey.set(key, list);
    }
    let synced = 0, ambiguous = 0;
    for (const row of form.items) {
      if (!row?.itemName) continue;
      let hit: any = row.sampleMaterialId != null ? byLinkId.get(String(row.sampleMaterialId)) : undefined;
      if (!hit) {
        const candidates = byKey.get(materialMatchKey(row.itemName, row.part)) ?? [];
        if (candidates.length > 1) { ambiguous++; continue; }
        hit = candidates[0];
      }
      const name = String(hit?.supplier_name ?? '').trim();
      if (!hit || !name) continue;
      if (String(row.supplier ?? '') !== name) { row.supplier = name; synced++; }
    }
    const skipped = ambiguous ? `；${ambiguous} 行品名+部位在样衣中不唯一，已跳过` : '';
    if (synced) ElMessage.success(`已从样衣同步 ${synced} 行供应商${skipped}`);
    else ElMessage.info(`报价明细的供应商已与样衣一致，无需更新${skipped}`);
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '从样衣同步供应商失败');
  } finally {
    syncingSuppliers.value = false;
  }
}

/**
 * 报价保存后的供应商回写提示（方向 A：报价 → 样衣）。
 * 后端 update/create 响应带 supplierSync: { sampleLocked, synced }：
 * 样衣已锁定（寄样/成单等）时只提示「未回写」，不报错、不打断保存。
 */
function supplierSyncMessage(result: any): { type: 'info' | 'success'; text: string } | null {
  const data = result?.data ?? result;
  const sync = data?.supplierSync ?? data?.supplier_sync;
  if (!sync || typeof sync !== 'object') return null;
  const sampleLocked = !!(sync.sampleLocked ?? sync.sample_locked);
  const synced = Number(sync.synced ?? 0) || 0;
  if (sampleLocked) return { type: 'info', text: '报价已保存；关联样衣已锁定，未回写样衣供应商' };
  if (synced > 0) return { type: 'success', text: `报价已保存，已回写 ${synced} 行供应商到样衣` };
  return null;
}

// 编辑页直接打印当前报价单（取详情及当前主体抬头）
const printDialog = ref(false);
const printOpts = reactive({ internal: false, withImages: true, withFees: true });
async function printCurrent() {
  if (!editId.value) return;
  printDialog.value = false;
  try {
    const res: any = await quoteApi.get(editId.value);
    printQuote(res.data ?? res, currentCompany.value ?? undefined, { ...printOpts });
  } catch (e: any) { errToast(e?.message ?? e?.response?.data?.msg ?? '打印失败'); }
}

// 导出 Excel(.xls)。取详情而非用 form,保证明细与库一致;与打印不同,导出全量不脱敏
async function exportExcel() {
  if (!editId.value) return;
  try { const res: any = await quoteApi.get(editId.value); await exportQuoteExcel(res.data ?? res); }
  catch (e: any) { errToast(e?.response?.data?.msg ?? e?.message ?? '导出失败'); }
}

/**
 * 选样衣的下拉统一走远程搜索（口径与理由见 utils/remoteOptions.ts）。
 * 结果直接写回 samples（三个下拉共用同一份），但要认 useRemoteOptions 的请求序号——
 * 快速连打几个字时，先发的慢响应后到不能覆盖后发的（B147）。
 */
const sampleParams = (keyword: string) => ({
  ...listParams(keyword),
  exclude_abandoned: 1,
  ...(sharedQuote.value && { scope: 'shared' }),
});
let sampleSeq = 0;
const { loading: sampleSearching, search: searchSamples } = useRemoteOptions<any>({
  fetch: async (kw) => {
    const mine = ++sampleSeq;
    const rows = ((await sampleApi.list(sampleParams(kw))) as any).data ?? [];
    if (mine !== sampleSeq) return samples.value;   // 已有更新的搜索发出，这批结果作废
    samples.value = rows;
    return rows;
  },
});

/**
 * 装载参考数据。
 * 【每一路各自 catch】（B106）原来是裸 Promise.all：客户接口偶发 500 就整个 reject，
 * 连带后面的 load() 不执行，编辑页停在空白表单上还能保存 —— 一存就把明细清空。
 * 下拉少几个选项是小事，单据本身必须照常装载。
 */
async function loadRefs() {
  const failed: string[] = [];
  const [ms, bs, ss, fs] = await Promise.all([
    customerApi.list({ page: 1, size: 100, type: 'MIDDLEMAN' }).catch(() => { failed.push('中间商'); return { data: [] }; }),
    customerApi.list({ page: 1, size: 100, type: 'BUYER' }).catch(() => { failed.push('最终买家'); return { data: [] }; }),
    sampleApi.list(sampleParams('')).catch(() => { failed.push('样衣'); return { data: [] }; }),
    // #218/#215：供应商下拉与样衣管理同一份工厂档案；失败只少下拉选项，手填 allow-create 仍可用
    factoryApi.select().catch(() => { failed.push('供应商'); return { data: [] }; }),
  ]);
  middlemen.value = (ms as any).data ?? [];
  buyers.value = (bs as any).data ?? [];
  samples.value = (ss as any).data ?? [];
  // bigint 主键经 mysql2 出来可能是字符串：选项 id 统一 Number，value 用名称（报价行只存名称）
  supplierFactories.value = ((((fs as any).data ?? fs) as any[]) ?? []).map((f: any) => ({ ...f, id: Number(f.id) }));
  if (failed.length) ElMessage.warning(`${failed.join('、')}下拉加载失败，可刷新页面重试；单据内容不受影响`);
}

// L24：下拉只拉前 100 条，客户/买家/样衣超量后当前值可能不在选项里 → el-select 回显裸 ID。
// 校验当前选中值，缺哪个按 id 单独补拉并入选项（id 比较走字符串对齐的老惯例；补拉失败不阻断编辑）
async function ensureSelectedOptions() {
  const jobs: Promise<void>[] = [];
  if (form.middlemanId != null && !middlemen.value.some((m) => String(m.id) === String(form.middlemanId))) {
    jobs.push(customerApi.get(Number(form.middlemanId)).then((res: any) => {
      const c = res.data ?? res;
      if (c?.id != null) middlemen.value.push(c);
    }).catch(() => { /* 补拉失败不阻断编辑 */ }));
  }
  if (form.buyerId != null && !buyers.value.some((b) => String(b.id) === String(form.buyerId))) {
    jobs.push(customerApi.get(Number(form.buyerId)).then((res: any) => {
      const c = res.data ?? res;
      if (c?.id != null) buyers.value.push(c);
    }).catch(() => { /* 补拉失败不阻断编辑 */ }));
  }
  if (form.sampleId != null && !samples.value.some((s) => String(s.id) === String(form.sampleId))) {
    jobs.push(sampleApi.get(Number(form.sampleId)).then((res: any) => {
      const s = res.data ?? res;
      if (s?.id != null) samples.value.push(s);
    }).catch(() => { /* 补拉失败不阻断编辑 */ }));
  }
  await Promise.all(jobs);
}

const relatedOrders = ref<any[]>([]);
const occupiedByDraft = ref(false);
const sampleNo = ref('');
const orderStatusLabel = (st: string) =>
  ({ DRAFT: '草稿', CONFIRMED: '已下单', CONTRACTED: '已生成合同', PRODUCING: '生产中', DONE: '已完成' } as Record<string, string>)[st] ?? st;

// 关联单据 chips:上游样衣(1:1) + 下游被引用订单(1:N)。订单 type 沿用原语义:草稿=warning(即占用中)、其余=success
const docLinks = computed<DocLink[]>(() => {
  if (!editId.value) return []; // 新建页没有关联单据可列
  const links: DocLink[] = [];
  // 没反查到样衣单号就不出 chip:业务不认 ID,宁可不显示也不给裸 ID
  if (form.sampleId && sampleNo.value) links.push({
    key: `sample-${form.sampleId}`, type: 'primary',
    text: `样衣 ${sampleNo.value}`,
    to: { name: 'SampleEdit', params: { id: form.sampleId } },
  });
  for (const o of relatedOrders.value) links.push({
    key: `order-${o.id}`,
    type: o.status === 'DRAFT' ? 'warning' : 'success',
    text: `订单 ${o.order_no} · ${orderStatusLabel(o.status)}`,
    to: { name: 'OrderEdit', params: { id: o.id } },
  });
  return links;
});

// 报价上的 sample_no 只有走 import-sample 才会写,可能为空 → 先用已加载的样衣下拉兜底,再退回查详情
async function loadSampleNo() {
  if (!form.sampleId || sampleNo.value) return;
  const hit = samples.value.find((s) => String(s.id) === String(form.sampleId));
  if (hit?.sample_no) { sampleNo.value = hit.sample_no; return; }
  try {
    const res: any = await sampleApi.get(Number(form.sampleId));
    sampleNo.value = (res.data ?? res)?.sample_no ?? '';
  } catch { /* 反查失败就不显示样衣 chip,不阻断页面 */ }
}

async function load(initial = false) {
  if (!editId.value) {
    if (initial) await loadRefs();
    return;
  }
  const res: any = await quoteApi.get(editId.value);
  const d = res.data ?? res;
  storedPrice.value={rmb_total:d.rmb_total,usd_total:d.usd_total};
  transferSource.value = d;
  sharedQuote.value = d.company_id === null;
  if (initial) await loadRefs();
  relatedOrders.value = d.related_orders ?? [];
  occupiedByDraft.value = !!d.occupied_by_draft;
  sampleNo.value = d.sample_no ?? '';
  Object.assign(form, {
    quoteNo: d.quote_no, inquiryDate: d.inquiry_date ?? '', sampleId: d.sample_id ?? undefined,
    middlemanId: d.customer_id, buyerId: d.buyer_id ?? undefined, buyerNo: d.buyer_no ?? '', styleNo: d.style_no ?? '',
    middlemanContact: d.middleman_contact ?? '', currency: d.currency ?? 'USD', exchangeRate: d.exchange_rate ?? 7,
    tradeCountry: d.trade_country ?? '', settlementMethod: d.settlement_method ?? '', priceTerms: d.price_terms ?? '',
    salesperson: d.salesperson ?? '', profitRate: d.profit_rate ?? 0, quoteQty: d.quote_qty ?? '',
    totalRemark: d.total_remark ?? '', status: d.status, image1: d.image1 ?? '', image2: d.image2 ?? '',
    attachments: d.attachments ?? '',
    items: d.items?.length ? d.items.map((i: any) => ({
      part: i.part, itemName: i.item_name, width: i.width, color: i.color, supplier: i.supplier,
      puller: i.puller, zipperTeeth: i.zipper_teeth, codeBand: i.code_band,
      unit: i.unit, quoteUsage: i.quote_usage, rmbPrice: i.rmb_price, lossRate: i.loss_rate, remark: i.remark,
      usageIsEstimate: !!i.usage_is_estimate, deviatedFromSample: !!i.deviated_from_sample, sampleUsage: i.sample_usage,
      // 关联键（后端从样衣导入时写入；历史数据可能没有）：「从样衣同步供应商」优先按它精确匹配。
      // bigint 经 mysql2 出来是字符串，统一 Number 归一后再参与比较/回传
      sampleMaterialId: i.sample_material_id != null ? Number(i.sample_material_id) : undefined,
    })) : [emptyItem()],
    fees: d.fees?.length ? d.fees.map((f: any, i: number) => ({
      feeName: f.fee_name, rmbPrice: f.rmb_price, quoteUsage: Number(f.quote_usage ?? 1),
      defaultName: DEFAULT_QUOTE_FEES[i] === f.fee_name ? f.fee_name : '',
    })) : DEFAULT_QUOTE_FEES.map((n) => emptyFee(n)),
  });
  // 打开既有报价时，「统一损耗%」显示各行的实际值；各行不一致就不假装统一（留空，改了才刷全表）
  const rates: number[] = [...new Set<number>(
    (d.items ?? []).map((i: any) => Number(i.loss_rate)).filter((n: number) => Number.isFinite(n)),
  )];
  bulkLoss.value = rates.length === 1 ? rates[0] : (rates.length === 0 ? DEFAULT_LOSS : '');
  loadContacts(form.middlemanId);
  await ensureSelectedOptions(); // 当前值若被 size:100 截断则补拉入选项,防回显裸 ID
  void loadSampleNo(); // 不 await:关联单据反查不该拖住主表单
}

// 报价明细/费用的数值列自检，理由同订单：非数字 → NaN → null，静默丢值
const QUOTE_ITEM_NUM_COLS: NumCol[] = [
  ['quoteUsage', '报价耗用'], ['rmbPrice', '人民币单价'], ['lossRate', '损耗%'],
];
const QUOTE_FEE_NUM_COLS: NumCol[] = [['rmbPrice', '人民币单价'], ['quoteUsage', '报价耗用']];
function checkQuoteNumbers(): string | null {
  // 【整表传进去，别先按品名过滤】（B159）：过滤后的下标不是用户看到的行号——第 1 行是空占位行、
  // 第 2 行耗用填「若干」，报出来却成了「第 1 行」。空行的数值格本来就是空的，checkNumericCells 会跳过
  return checkNumericCells(form.items, QUOTE_ITEM_NUM_COLS, '报价明细')
    ?? checkNumericCells(form.fees, QUOTE_FEE_NUM_COLS, '费用明细');
}

function buildDto() {
  return {
    // 清空下拉框得到的是 undefined，后端把 undefined 当「不改」——必须发 null 才清得掉（#142 买家清不掉）。
    // middlemanId 不能这样发：quotation.customer_id NOT NULL，且页面规则要求中间商/买家至少一个
    inquiryDate: dateOrNull(form.inquiryDate), sampleId: form.sampleId ?? null, middlemanId: form.middlemanId,
    buyerId: form.buyerId ?? null, styleNo: txt(form.styleNo), middlemanContact: txt(form.middlemanContact),
    currency: form.currency, exchangeRate: num(form.exchangeRate), tradeCountry: txt(form.tradeCountry),
    settlementMethod: txt(form.settlementMethod), priceTerms: txt(form.priceTerms),
    // 报价数量清空要发 null 才清得掉（B111）：发 undefined 后端当「不改」，重开数字还在。quotation.quote_qty 可空
    salesperson: txt(form.salesperson), profitRate: num(form.profitRate) ?? 0, quoteQty: num(form.quoteQty) ?? null,
    totalRemark: txt(form.totalRemark), image1: txt(form.image1), image2: txt(form.image2),
    attachments: txt(form.attachments), // #161/#162：删光发空串才清得掉
    items: form.items.filter((i: any) => i.itemName).map((i: any, idx: number) => ({
      part: i.part, itemName: i.itemName, width: i.width, color: i.color, supplier: i.supplier, unit: i.unit,
      puller: i.puller, zipperTeeth: i.zipperTeeth, codeBand: i.codeBand,
      // #218/#215：回传样衣材料关联键（后端据此把报价供应商回写对应样衣行；历史行/手填行按 null，后端再按品名+部位唯一匹配兜底）
      sampleMaterialId: i.sampleMaterialId != null && Number.isFinite(Number(i.sampleMaterialId)) ? Number(i.sampleMaterialId) : null,
      quoteUsage: num(i.quoteUsage), rmbPrice: num(i.rmbPrice), lossRate: num(i.lossRate) ?? 3, remark: i.remark, sortOrder: idx,
    })),
    fees: form.fees.filter((f: any) => f.feeName).map((f: any, idx: number) => ({
      feeName: f.feeName, rmbPrice: num(f.rmbPrice), quoteUsage: num(f.quoteUsage) ?? 1, sortOrder: idx,
    })),
  };
}

async function save() {
  // 防连点：必须在任何 await 之前早退（saving 原本置位在 validate() 之后，有窗口）
  if (saving.value || contentDisabled.value) return;
  saving.value = true;
  try { await formRef.value?.validate(); } catch { saving.value = false; return; }
  // 数值列自检：非数字会变 NaN → 序列化成 null → 静默丢值，必须拦在提交前
  const numErr = checkQuoteNumbers();
  if (numErr) { ElMessage.error(numErr); saving.value = false; return; }
  const dto = buildDto();
  // 明细可空的唯一例外：已关联样衣 → 创建后自动从样衣带入材料
  // 没填品名的行会被 buildDto 的 filter 丢掉——空行丢掉是对的（表单自动补占位行），
  // 但「填了数量/单价/颜色、只漏品名」是人没填完，静默扔掉等于丢数据（8-26 举一反三查出）
  const halfItems = halfFilledMessage('报价明细', halfFilledRows(form.items, 'itemName', QUOTE_ITEM_TOUCHED));
  if (halfItems) { ElMessage.error(halfItems); saving.value = false; return; }
  if (!dto.items.length && !(form.sampleId && !editId.value)) { ElMessage.error('报价明细至少 1 行且品名必填'); saving.value = false; return; }
  try {
    if (editId.value) {
      const saved: any = await quoteApi.update(editId.value, dto);
      // #218/#215：后端会把供应商回写结果放进 supplierSync；锁定的样衣只提示不报错
      const sync = supplierSyncMessage(saved);
      if (sync?.type === 'success') ElMessage.success(sync.text);
      else if (sync) ElMessage.info(sync.text);
      else ElMessage.success('更新成功');
      draft.clear(); // 保存成功清草稿
      router.push({ name: 'Quotes' });
    } else {
      const r: any = await quoteApi.create(dto);
      const newId = (r.data ?? r).id;
      // 关联了样衣且没填明细 → 自动带入样衣材料并停留在编辑页
      if (form.sampleId && !dto.items.length) {
        // 【建单已经成功了，导入失败不能笼统报「保存失败」】（B112）原来这句抛到外层 catch，
        // 用户以为没存、再点一次 → 库里两张草稿报价。这里就地兜住，说清楚已建好、下一步点哪儿
        try {
          await quoteApi.importFromSample(newId, form.sampleId);
          ElMessage.success('已自动带入样衣材料');
        } catch (e: any) {
          errToast(`报价已创建，样衣导入失败（${e?.response?.data?.msg ?? e?.message ?? '未知原因'}），可在页面里再点「从样衣导入」`);
        }
        draft.clear();
        await router.push({ name: 'QuoteEdit', params: { id: newId } });
        await load();
        return;
      }
      const sync = supplierSyncMessage(r);
      if (sync?.type === 'success') ElMessage.success(sync.text);
      else if (sync) ElMessage.info(sync.text);
      else ElMessage.success('创建成功');
      draft.clear();
      router.push({ name: 'Quotes' });
    }
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '保存失败');
  } finally { saving.value = false; }
}
async function doImport() {
  if (contentDisabled.value || !editId.value || !importSampleId.value || importing.value) return;
  importing.value = true;
  try { await quoteApi.importFromSample(editId.value, importSampleId.value); ElMessage.success('已从样衣导入'); importDialog.value = false; await load(); }
  catch (e: any) { errToast(e?.response?.data?.msg ?? '导入失败'); }
  finally { importing.value = false; }
}
// 发出报价（草稿/客户调整→已报价；超阈值转待审批并提示）——此前 UI 缺此入口,状态机断链
async function submitQuote() {
  if (!canProcess.value) return;
  await runAction('submit', async () => {
    try { await quoteApi.submit(editId.value!); ElMessage.success('已发出报价'); await load(); }
    catch (e: any) {
      const msg = e?.response?.data?.msg ?? '发出失败';
      if (String(msg).includes('审批')) { ElMessage.warning(msg); await load(); }
      else ElMessage.error(msg);
    }
  });
}
// 客户调整（已报价→客户调整，改完可再次发出）
async function adjustQuote() {
  if (!canProcess.value) return;
  await runAction('adjust', async () => {
    try { await quoteApi.adjust(editId.value!); ElMessage.success('已进入客户调整，修改后可再次发出'); await load(); }
    catch (e: any) { errToast(e?.response?.data?.msg ?? '操作失败'); }
  });
}
async function toContract() {
  if (!canProcess.value || acting.value) return;
  // 客户调整状态建单:提示后放行(总览走查P2#28/ORD A7)
  if (form.status === 'ADJUSTING') {
    try {
      await ElMessageBox.confirm(
        '该报价处于「客户调整」中，价格尚未最终确认。确定按当前内容转销售合同并生成订单？',
        '客户调整中建单', { type: 'warning', confirmButtonText: '继续建单', cancelButtonText: '取消' },
      );
    } catch { return; }
  }
  await runAction('contract', async () => {
    try {
      const r: any = await quoteApi.toContract(editId.value!);
      const d = r.data ?? r;
      ElMessage.success('已转销售合同（已成单）');
      await load();
      // 后端已自动生成订单草稿（含报价明细导入），引导前往编辑
      if (d?.order_id) {
        try {
          await ElMessageBox.confirm(`已生成订单 ${d.order_no ?? `#${d.order_id}`}，是否前往编辑?`, '转销售合同', {
            confirmButtonText: '前往编辑', cancelButtonText: '留在本页', type: 'success',
          });
          router.push(`/orders/${d.order_id}/edit`);
        } catch { /* 留在本页 */ }
      }
    } catch (e: any) { errToast(e?.response?.data?.msg ?? '转合同失败'); }
  });
}
// #219（需求变更）：历史共享报价归属本公司（原单保留，归属后原单即可发出报价/转销售合同）
async function claimCompany() {
  if (!editId.value) return;
  const companyName = currentCompany.value?.name || '本公司';
  try {
    await ElMessageBox.confirm(
      `确认将本报价归属至【${companyName}】？归属后将不再共享，另一家公司不可见`,
      '归属本公司',
      { confirmButtonText: '确认归属', cancelButtonText: '取消', type: 'warning' },
    );
  } catch { return; }
  if (claiming.value) return;
  claiming.value = true;
  try {
    await quoteApi.claimCompany(editId.value);
    ElMessage.success(`已归属至${companyName}，现在可以直接发出报价/转销售合同`);
    await load();
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '归属失败');
  } finally {
    claiming.value = false;
  }
}
async function copy() {
  if (!editId.value) return;
  // 复制方式三选：确认=含明细/取消按钮=仅基本信息/右上关闭=不复制
  let withItems: boolean;
  try {
    const title = sharedQuote.value ? `复制为${currentCompany.value?.name || '本公司'}的报价` : '复制报价单';
    await ElMessageBox.confirm('新报价将保存为草稿。请选择是否复制报价明细与费用明细。', title, {
      distinguishCancelAndClose: true, confirmButtonText: '含明细复制', cancelButtonText: '仅基本信息', type: 'info',
    });
    withItems = true;
  } catch (action) {
    if (action !== 'cancel') return;
    withItems = false;
  }
  // 防连点：确认框只挡同一次操作，关掉后再点仍会再建一条（后端 copy 无幂等）
  if (copying.value) return;
  copying.value = true;
  try { const r: any = await quoteApi.copy(editId.value, withItems); ElMessage.success('已复制'); await router.push({ name: 'QuoteEdit', params: { id: (r.data ?? r).id } }); await load(); }
  catch (e: any) { errToast(e?.response?.data?.msg ?? '复制失败'); }
  finally { copying.value = false; }
}
function goBack() { router.push({ name: 'Quotes' }); }
onMounted(async () => {
  // 单据本体装不进来就转只读（B106）：空白表单还能编辑、能保存，一存就把明细清空
  try {
    await load(true);
  } catch (e: any) {
    loadFailed.value = true;
    errToast(`${e?.response?.data?.msg ?? e?.message ?? '报价单装载失败'}——请刷新页面重试，未加载完的单据不能编辑`);
    return;   // 没装进来就别问草稿了，恢复上去等于往空表单里灌旧数据
  }
  if (contentDisabled.value) draft.markClean();
  else await draft.restorePrompt();
});
</script>

<style scoped>
/* 统一损耗%：紧挨着工具条按钮，别抢明细表的视觉重量 */
.bulk-loss { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; color: var(--el-text-color-regular); margin-left: 4px; }
.bulk-loss-q { display: inline-flex; align-items: center; justify-content: center; width: 15px; height: 15px; border-radius: 50%;
  border: 1px solid var(--el-text-color-placeholder); color: var(--el-text-color-placeholder); font-size: 11px; cursor: help; }

/* 「占用中」标记与关联单据 chips 同排;DocLinks 自带底色/边框,这里只排版 */
.doc-links-bar { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.doc-links-bar :deep(.doc-links) { flex: 1; min-width: 0; }
.edit-page { display: flex; flex-direction: column; gap: 14px; }
.toolbar { position: sticky; top: 0; z-index: 5; display: flex; justify-content: space-between; align-items: center;
  flex-wrap: wrap; row-gap: 8px;
  background: var(--el-bg-color); padding: 10px 14px; border: 1px solid var(--el-border-color-light); border-radius: var(--r-lg); box-shadow: var(--shadow-xs); }
/* 标题不参与压缩，空间不够让按钮区换行 */
.title-wrap { display: flex; align-items: center; gap: 10px; white-space: nowrap; flex-shrink: 0; }
.title { font-size: 16px; font-weight: 600; color: var(--indigo); white-space: nowrap; }
.ops { display: flex; gap: 8px; flex-wrap: wrap; }
.ops :deep(.el-button + .el-button) { margin-left: 0; }
.form-body { display: flex; flex-direction: column; gap: 14px; }
.table-scroll { overflow-x: auto; }
.calc { color: #C04042; font-weight: 600; }
:deep(.hl-input .el-input__wrapper) { background: #EAF6F3; }
.quote-breakdown { display:flex; align-items:center; flex-wrap:wrap; gap:6px; padding:10px 12px; margin-bottom:16px; background:#eaf5f2; border-radius:5px; color:#254c4a; font-size:13px; line-height:1.65; font-variant-numeric:tabular-nums; }
.quote-breakdown strong { color:#00675e; font-size:15px; }
.quote-fx { margin-left:auto; }
.quote-warning { color:#a23f23; }
.total-input :deep(.el-input__wrapper) { background:#fff; font-weight:700; }
.total-input :deep(.el-input__inner) { font-weight:700; color:var(--el-color-primary); font-variant-numeric:tabular-nums; }
:deep(.section-block) { border: 1px solid var(--el-border-color-light); border-radius: var(--r-lg); overflow: hidden; background: var(--el-bg-color); }
:deep(.section-head) { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 14px; background: #F5EDDC; border-bottom: 1px solid var(--el-border-color-light); }
:deep(.section-title) { font-weight: 600; color: #1E3A5F; white-space: nowrap; }
:deep(.section-badge) { font-size: 12.5px; color: #9A4E1F; background: #fff; padding: 1px 8px; border-radius: 10px; }
:deep(.section-body) { padding: 14px; }
.mat-tools { margin-left: auto; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.mat-tools :deep(.line-finder) { margin: 0; }
.subtable-ops { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.quote-item-ops, .quote-fees .subtable-ops { flex-wrap: wrap; }
.fee-drop-hint, .fee-rule { color: var(--el-text-color-regular); font-size: 13px; }
.fee-rule { margin: 8px 0 0; }
.fee-drop-ready { outline: 2px dashed var(--el-color-primary); outline-offset: -2px; }
.fee-drop-ready .fee-drop-hint { color: var(--el-color-primary); font-weight: 600; }
.subtable-ops .hint, .hint { font-size: 13px; color: var(--el-text-color-secondary); }
.subtable-ops .hint { margin-left: auto; }
/* 拖拽手柄与落点提示（v-rowdrag） */
.row-drag-handle { cursor: grab; user-select: none; color: var(--el-text-color-placeholder); margin-right: 4px; }
.row-drag-handle:active { cursor: grabbing; }
:deep(tr.row-drag-over > td) { border-top: 2px solid var(--el-color-primary) !important; }
</style>
