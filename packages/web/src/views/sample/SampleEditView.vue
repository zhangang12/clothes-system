<template>
  <div class="edit-page">
    <div class="toolbar">
      <div class="title-wrap">
        <el-button link :icon="Back" @click="goBack">返回</el-button>
        <span class="title">样衣管理 · {{ modeLabel }}</span>
        <DocumentSectionMenu />
        <el-tag size="small" effect="plain" type="info">{{ patternmaker ? '版师视图' : '业务视图' }}</el-tag>
        <el-tag v-if="form.sampleNo" size="small" type="primary">{{ form.sampleNo }}</el-tag>
        <el-tag v-if="editId && sharedSample" size="small" effect="plain" type="info">历史共享</el-tag>
        <el-tag v-if="statusLabel" size="small" :type="form.status === 'ORDERED' ? 'success' : 'warning'">{{ statusLabel }}</el-tag>
      </div>
      <div class="ops">
        <CompanyTransferButton v-if="editId && transferSource" kind="sample_garment" :source="transferSource" :has-unsaved-changes="draft.isDirty" />
        <template v-if="patternmaker">
          <el-button v-if="!readonly && !pmLocked" type="primary" :icon="Check" :loading="saving" @click="savePatternmaker">保存（版师）</el-button>
        </template>
        <template v-else>
          <el-button v-if="!readonly && !statusLocked" type="primary" :icon="Check" :loading="saving" @click="save">保存</el-button>
          <!-- 状态流转按钮一律带 loading（B110）：这些接口后端多数没有锁，网络慢时用户再点一次就会走两遍 -->
          <el-button v-if="!readonly && !statusLocked && editId" type="success" :icon="Promotion" :loading="acting === 'push'" @click="pushPatternmaker">推送版师</el-button>
          <el-button v-if="!readonly && editId && ['SAMPLING', 'SHIPPED'].includes(form.status)" type="warning" plain :loading="acting === 'ship'" @click="markShipped">标记已寄出</el-button>
          <el-button v-if="!readonly && editId && form.status === 'SHIPPED'" plain :loading="acting === 'undoShip'" @click="undoShipped">撤销已寄出</el-button>
          <el-button v-if="!readonly && editId && ['RECONCILED', 'DONE'].includes(form.status)" type="success" plain :loading="acting === 'complete'" @click="markComplete">标记完成</el-button>
          <el-button v-if="editId" :icon="CopyDocument" :loading="acting === 'copy'" @click="copy">复制</el-button>
        </template>
        <el-button v-if="editId" :icon="Printer" @click="print">打印/PDF</el-button>
        <el-button v-if="editId" :icon="Download" @click="exportExcel">导出Excel</el-button>
        <el-button v-if="editId && isAdmin" type="danger" plain :icon="Delete" @click="removeSample">删除</el-button>
      </div>
    </div>

    <el-alert v-if="locked" type="warning" show-icon :closable="false" :title="lockHint" style="margin-bottom:12px" />

    <!-- 关联单据快速跳转:下游·由本样衣生成的报价单(反查见 loadRelatedQuotes;版师视图不查,报价对版师不可见) -->
    <DocLinks v-if="sourceQuote" label="来源报价" :links="[{ text: sourceQuote.quote_no, to: { name: 'QuoteView', params: { id: sourceQuote.id } } }]" />
    <DocLinks :links="docLinks" />

    <RuleHint>品名<b>文本录入、不从库导入</b>;颜色按<b>色组分列</b>,「＋色组」可加列;<b>参考价格对版师脱敏</b>;实际耗用/拉链长度/工时由版师在工作台填写;填「材料寄出单号」即自动推送版师转打样中。</RuleHint>
    <el-form ref="formRef" scroll-to-error :scroll-into-view-options="{ block: 'center', inline: 'nearest' }" :model="form" :rules="rules" label-width="104px" class="form-body">
      <!-- 基本信息 -->
      <section-block title="▣ 基本信息" badge="16 字段">
        <el-row :gutter="16">
          <el-col :span="8"><el-form-item label="样衣编号"><el-input v-model="form.sampleNo" readonly placeholder="保存后自动 S-YYYYMMDD-序号" /></el-form-item></el-col>
          <el-col :span="16">
            <el-form-item label="样衣类别" prop="categories" required>
              <el-checkbox-group v-model="categoryList" :disabled="bizDisabled">
                <el-checkbox v-for="c in sampleCategories" :key="c" :value="c" border size="small">{{ c }}</el-checkbox>
              </el-checkbox-group>
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="中间商" prop="middlemanId">
              <el-select v-model="form.middlemanId" filterable clearable placeholder="选择中间商（无中间商可空，选最终买家即可）" style="width:100%" :disabled="bizDisabled" :no-data-text="customerEmpty">
                <el-option v-for="m in middlemen" :key="m.id" :label="`${m.customer_no} · ${m.name}`" :value="m.id" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="8"><el-form-item label="客户款号" prop="styleNo" required><el-input v-model="form.styleNo" :disabled="bizDisabled" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="样衣尺码"><el-input v-model="form.sampleSize" :disabled="bizDisabled" placeholder="如 38码 / S/M/L" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="样衣数量"><el-input v-model="form.sampleQty" type="number" :min="0" :disabled="bizDisabled" placeholder="件" /></el-form-item></el-col>
          <el-col :span="8">
            <el-form-item label="关联最终买家">
              <el-select v-model="form.buyerId" filterable clearable placeholder="选择最终买家" style="width:100%" :disabled="bizDisabled" :no-data-text="customerEmpty">
                <el-option v-for="b in buyers" :key="b.id" :label="`${b.customer_no} · ${b.name}`" :value="b.id" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="制版师">
              <el-select v-if="!pmLoadFailed" v-model="form.patternmakerId" filterable clearable placeholder="选择制版师" style="width:100%" :disabled="bizDisabled" @change="onPatternmaker">
                <el-option v-for="u in pmUsers" :key="u.id" :label="u.real_name || u.username" :value="u.id" />
              </el-select>
              <el-input v-else v-model="form.patternmakerName" :disabled="bizDisabled" placeholder="制版师姓名" />
            </el-form-item>
          </el-col>
          <el-col :span="8"><el-form-item label="制单人员"><el-input v-model="form.maker" :disabled="bizDisabled" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="制单日期"><el-input v-model="form.makeDate" readonly /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="寄样日期"><el-date-picker v-model="form.shipSampleDate" type="date" value-format="YYYY-MM-DD" style="width:100%" :disabled="bizDisabled" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="收件人"><el-input v-model="form.recipient" :disabled="bizDisabled" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="文件位置"><el-input v-model="form.fileLocation" :disabled="bizDisabled" /></el-form-item></el-col>
          <el-col :span="24"><el-form-item label="成衣备注"><el-input v-model="form.garmentRemark" type="textarea" :rows="2" :disabled="bizDisabled" /></el-form-item></el-col>
        </el-row>
      </section-block>

      <!-- 图片信息 -->
      <section-block title="▣ 图片信息 / 资料附件" badge="3 槽·每槽多图+附件">
        <el-row :gutter="16">
          <el-col :span="8">
            <el-form-item label="图片1">
              <file-upload v-model="form.image1" multiple :limit="6" list-type="text"
                accept="image/*,.pdf,.xls,.xlsx" :disabled="bizDisabled"
                tip="多张图片 / PDF / Excel（首张图片带入报价/订单）" />
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="图片2">
              <file-upload v-model="form.image2" multiple :limit="6" list-type="text"
                accept="image/*,.pdf,.xls,.xlsx" :disabled="bizDisabled"
                tip="多张图片 / PDF / Excel（首张图片带入报价）" />
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="图片3">
              <file-upload v-model="form.image3" multiple :limit="6" list-type="text"
                accept="image/*,.pdf,.xls,.xlsx" :disabled="bizDisabled"
                tip="多张图片 / PDF / Excel（点文件即可下载）" />
            </el-form-item>
          </el-col>
        </el-row>
      </section-block>

      <!-- 材料明细 -->
      <section-block title="▣ 材料明细" :badge="form.materials.length + ' 行'">
        <template #actions>
          <div class="mat-tools">
            <MaterialRowFinder :rows="form.materials" :table="materialLookupTable" name-key="itemName" detail-key="part" placeholder="搜索品名或部位" />
            <TableColumnConfig :state="matCols" note="按账号保存，隐藏列不影响样衣保存与导出。" />
          </div>
        </template>
        <div v-if="!readonly && !patternmaker && !statusLocked" class="subtable-ops">
          <el-button size="small" :icon="Plus" @click="addMaterial">添加行</el-button>
          <el-button size="small" :icon="CopyDocument" :disabled="!selMaterials.length" @click="copyMaterials">复制行</el-button>
          <el-button size="small" :icon="Minus" :disabled="!selMaterials.length" @click="removeMaterials">删除</el-button>
          <el-button size="small" @click="openSheetImport">📥 表格导入</el-button>
          <!-- 批量设置供应商（勾选行一次性设置，滑雪服材料多行同一供应商场景） -->
          <el-select v-model="batchSupplierId" size="small" filterable clearable placeholder="批量设置供应商" style="width:200px">
            <el-option v-for="f in factories" :key="f.id" :label="f.name" :value="f.id" />
          </el-select>
          <el-button size="small" :disabled="!batchSupplierId || !selMaterials.length" @click="applyBatchSupplier">应用到所选{{ selMaterials.length ? `(${selMaterials.length})` : '' }}</el-button>
          <!-- 整列粘贴供应商（2026-08-12 daisy：「供应商这栏希望可以复制粘贴，不需要一个个去重复找再点」）。
               「批量设置」只解决"几十行同一个供应商"；她的场景是**每行不同、名单在 Excel 里**，
               所以要能把一整列贴进来。 -->
          <el-button size="small" :disabled="bizDisabled" @click="pasteSuppliers">📋 粘贴供应商列</el-button>
          <span class="hint">勾选后「复制行」整行复制；品名每款单独录入；「实际耗用」「拉链长度」由版师填；可点右上角「列设置」显示或隐藏不常用列</span>
        </div>
        <TableColumnScroll :table="materialLookupTable" />
        <!-- 拖拽调序（2026-10 #165 Nina：报价明细能拖、样衣材料只有箭头）：同报价页一样只认「排序」列里的手柄 -->
        <div class="table-scroll" v-rowdrag="(from: number, to: number) => moveItem(form.materials, from, to)">
          <el-table :data="form.materials" ref="materialLookupTable" size="small" border v-keynav @selection-change="(v: any[]) => selMaterials = v">
            <el-table-column type="selection" width="38" fixed="left" />
            <el-table-column label="品名" min-width="150" fixed="left"><template #default="{ row }"><el-input v-model="row.itemName" size="small" :disabled="bizDisabled" /></template></el-table-column>
            <!-- 成份挪到克重前面；不常用列（安排日期/尺寸/码带/拉链长度/拉头/拉齿）默认隐藏，可在列设置里自由勾选显示 -->
            <el-table-column v-if="matCols.isVisible('composition')" label="成份" width="120"><template #default="{ row }"><el-input v-model="row.composition" size="small" :disabled="bizDisabled" /></template></el-table-column>
            <el-table-column v-if="matCols.isVisible('gramWeight')" label="克重" width="92"><template #default="{ row }"><el-input v-model="row.gramWeight" size="small" :disabled="bizDisabled" placeholder="如350gsm" /></template></el-table-column>
            <el-table-column v-if="matCols.isVisible('width')" label="门幅" width="90"><template #default="{ row }"><el-input v-model="row.width" size="small" :disabled="bizDisabled" /></template></el-table-column>
            <el-table-column v-if="matCols.isVisible('arrangeDate')" label="安排日期" width="132"><template #default="{ row }"><el-date-picker v-model="row.arrangeDate" type="date" value-format="YYYY-MM-DD" size="small" style="width:100%" :disabled="bizDisabled" /></template></el-table-column>
            <!-- 部位在前、颜色在后（2026-08-04 business_user 反馈要求对调这两列） -->
            <el-table-column v-if="matCols.isVisible('part')" label="部位" width="104"><template #default="{ row }"><el-input v-model="row.part" size="small" :disabled="bizDisabled" /></template></el-table-column>
            <el-table-column v-if="matCols.isVisible('colors')" label="颜色（色组）" min-width="180">
              <template #default="{ row }">
                <!-- 色组动态多列（用户反馈：一款四五个色组要分开看/分开录；存储仍逗号串,UI 按组分列） -->
                <div class="color-groups">
                  <span v-for="(g, gi) in (row.colorGroups ?? [])" :key="gi" class="cg-item">
                    <el-input :model-value="g" size="small" :disabled="bizDisabled" :placeholder="`色组${gi + 1}`"
                      @update:model-value="(v: string) => setColorGroup(row, gi, v)" />
                    <el-button v-if="!bizDisabled && (row.colorGroups?.length ?? 0) > 1" link size="small" class="cg-x" @click="removeColorGroup(row, gi)">✕</el-button>
                  </span>
                  <el-button v-if="!bizDisabled" link size="small" class="cg-add" @click="addColorGroup(row)">＋色组</el-button>
                  <span v-if="!row.colorGroups?.length && bizDisabled" class="muted">—</span>
                </div>
              </template>
            </el-table-column>
            <el-table-column v-if="matCols.isVisible('codeBand')" label="码带" width="88"><template #default="{ row }"><el-input v-model="row.codeBand" size="small" :disabled="bizDisabled" /></template></el-table-column>
            <el-table-column v-if="matCols.isVisible('zipperLength')" label="拉链长度" width="96"><template #default="{ row }"><el-input v-model="row.zipperLength" size="small" :disabled="!pmEnabled && bizDisabled" /></template></el-table-column>
            <el-table-column v-if="matCols.isVisible('puller')" label="拉头" width="84"><template #default="{ row }"><el-input v-model="row.puller" size="small" :disabled="bizDisabled" /></template></el-table-column>
            <!-- 拉齿：补齐拉链三件套，随报价/订单带到供应商合同（2026-08-08） -->
            <el-table-column v-if="matCols.isVisible('zipperTeeth')" label="拉齿" width="84"><template #default="{ row }"><el-input v-model="row.zipperTeeth" size="small" :disabled="bizDisabled" /></template></el-table-column>
            <el-table-column v-if="matCols.isVisible('unit')" label="单位" width="74"><template #default="{ row }"><el-input v-model="row.unit" size="small" maxlength="20" :disabled="bizDisabled" /></template></el-table-column>
            <el-table-column v-if="matCols.isVisible('qty')" label="数量" width="88"><template #default="{ row }"><el-input v-model="row.qty" size="small" :disabled="bizDisabled" /></template></el-table-column>
            <el-table-column v-if="matCols.isVisible('size')" label="尺寸" width="104"><template #default="{ row }"><el-input v-model="row.size" size="small" :disabled="bizDisabled" /></template></el-table-column>
            <!-- 参考价格属敏感字段:版师视图隐藏(对外/版师脱敏) -->
            <el-table-column v-if="!patternmaker && matCols.isVisible('refPrice')" label="参考价格" width="96"><template #default="{ row }"><el-input v-model="row.refPrice" size="small" :disabled="bizDisabled" /></template></el-table-column>
            <el-table-column v-if="matCols.isVisible('actualUsage')" label="实际耗用" width="96"><template #default="{ row }"><el-input v-model="row.actualUsage" size="small" :disabled="!pmEnabled && bizDisabled" /></template></el-table-column>
            <el-table-column v-if="matCols.isVisible('supplier')" label="供应商" min-width="160">
              <template #default="{ row }">
                <el-select v-model="row.supplierId" size="small" filterable clearable :placeholder="row.supplierName || '选择供应商'" style="width:100%" :disabled="bizDisabled" @change="(v: number) => onSupplier(row, v)">
                  <el-option v-for="f in factories" :key="f.id" :label="f.name" :value="f.id" />
                </el-select>
              </template>
            </el-table-column>
            <el-table-column v-if="matCols.isVisible('image')" label="图片" width="88">
              <template #default="{ row }">
                <div class="mat-photo">
                  <!-- lazy：同上，只加载视口内那几行的图 -->
                  <el-image v-if="row.image" :src="row.image" :preview-src-list="[row.image]" fit="cover" class="mat-thumb" lazy />
                  <el-upload v-if="!bizDisabled || pmEnabled" :show-file-list="false" :http-request="(o: any) => uploadMatImage(o, row)" accept="image/*">
                    <el-button size="small" link>📷</el-button>
                  </el-upload>
                  <!-- 同 #125：裸 el-upload 只有上传没有删除 -->
                  <el-button v-if="(!bizDisabled || pmEnabled) && row.image" size="small" link type="danger" title="移除图片" @click="row.image = ''">✕</el-button>
                </div>
              </template>
            </el-table-column>
            <el-table-column v-if="!patternmaker && editId && matCols.isVisible('purchase')" label="采购" width="96" align="center">
              <template #default="{ row }">
                <el-tooltip :content="purchasedNo[row.id] ? `本次已生成 ${purchasedNo[row.id]}，可再生成一张（补料二轮）` : '为该行生成无合同费用对账单(打样材料,金额=数量×参考价)'" placement="top">
                  <el-button link type="warning" size="small" :loading="purchasing.has(row.id)" :disabled="!row.id" @click="doPurchase(row)">🟠生成采购</el-button>
                </el-tooltip>
              </template>
            </el-table-column>
            <el-table-column v-if="matCols.isVisible('remark')" label="备注" min-width="120"><template #default="{ row }"><el-input v-model="row.remark" size="small" :disabled="bizDisabled" /></template></el-table-column>
            <el-table-column v-if="!readonly && !patternmaker && !statusLocked" label="排序" width="96" align="center" fixed="right">
              <template #default="{ $index }">
                <el-tooltip placement="top" content="按住拖到目标位置（挪很远时比点箭头快）">
                  <span class="row-drag-handle">⣿</span>
                </el-tooltip>
                <el-button link size="small" :disabled="$index === 0" @click="moveRow(form.materials, $index, -1)">↑</el-button>
                <el-button link size="small" :disabled="$index === form.materials.length - 1" @click="moveRow(form.materials, $index, 1)">↓</el-button>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </section-block>

      <!-- 寄样跟踪(多轮) -->
      <section-block title="▣ 寄样跟踪" badge="多轮">
        <el-row :gutter="16">
          <el-col :span="8"><el-form-item label="材料寄出单号"><el-input v-model="form.materialShipNo" :disabled="bizDisabled" placeholder="填入触发推送版师" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="材料寄出日期">
            <el-date-picker v-model="form.materialShipDate" type="date" value-format="YYYY-MM-DD" :disabled="bizDisabled" placeholder="不填按今天算" style="width:100%" />
          </el-form-item></el-col>
        </el-row>
        <RuleHint tone="teal">样衣一轮打不完可分<b>多轮寄样</b>:每轮填 尺码/数量/寄样日期/单号;<b>寄回日期、工价单价由版师填</b>;各轮金额=数量×单价,<b>工价合计=各轮之和</b>自动进对账。</RuleHint>
        <div v-if="!readonly && !locked" class="subtable-ops">
          <el-button size="small" :icon="Plus" @click="addRound">加一轮</el-button>
          <el-button size="small" :icon="Minus" :disabled="!selectedRounds.length" @click="removeRounds">删除</el-button>
          <span class="hint">工价合计 ¥{{ shipRoundsTotal }}（{{ form.shipRounds.length }} 轮 · 共 {{ shipRoundsQty }} 件）</span>
        </div>
        <el-table :data="form.shipRounds" size="small" border @selection-change="(v: any[]) => selectedRounds = v">
          <el-table-column type="selection" width="40" />
          <el-table-column label="轮次" width="60"><template #default="{ $index }">{{ $index + 1 }}</template></el-table-column>
          <el-table-column label="尺码" min-width="90"><template #default="{ row }"><el-input v-model="row.size" size="small" :disabled="bizDisabled" placeholder="如 38码" /></template></el-table-column>
          <el-table-column label="数量(件)" width="96"><template #default="{ row }"><el-input v-model="row.qty" type="number" :min="0" size="small" :disabled="bizDisabled" @input="onRoundCalc(row)" /></template></el-table-column>
          <el-table-column label="寄样日期" width="150"><template #default="{ row }"><el-date-picker v-model="row.shipDate" type="date" value-format="YYYY-MM-DD" size="small" style="width:100%" :disabled="bizDisabled" /></template></el-table-column>
          <el-table-column label="寄样单号" min-width="110"><template #default="{ row }"><el-input v-model="row.shipNo" size="small" :disabled="bizDisabled" /></template></el-table-column>
          <el-table-column label="寄回日期" width="150"><template #default="{ row }"><el-date-picker v-model="row.returnDate" type="date" value-format="YYYY-MM-DD" size="small" style="width:100%" :disabled="!pmEnabled" placeholder="版师填" /></template></el-table-column>
          <el-table-column label="工价单价" width="100"><template #default="{ row }"><el-input v-model="row.laborUnitPrice" type="number" :min="0" size="small" :disabled="!pmEnabled" placeholder="版师填" @input="onRoundCalc(row)" /></template></el-table-column>
          <el-table-column label="工价金额" width="100"><template #default="{ row }"><el-input :model-value="roundAmount(row)" size="small" readonly /></template></el-table-column>
          <!-- B157：这一列原来漏了 :disabled —— 查看页(/samples/:id/view)能改备注，可页面上根本没有保存按钮，刷新即丢 -->
          <el-table-column label="备注" min-width="90"><template #default="{ row }"><el-input v-model="row.remark" size="small" :disabled="readonly || locked" /></template></el-table-column>
        </el-table>
        <el-row :gutter="16" style="margin-top:12px">
          <el-col :span="24">
            <el-form-item label="样衣意见附件">
              <file-upload v-model="form.feedbackAttachments" multiple accept="image/*,.pdf" :disabled="readonly || locked" tip="客户反馈图/PDF,可多文件(业务/版师均可上传)" />
            </el-form-item>
          </el-col>
        </el-row>
        <div class="hint">💡 版师填各轮「数量 + 工价单价」保存后,工价合计自动生成对账单 → 联动付款申请。</div>
      </section-block>

      <!-- 变更记录 -->
      <section-block v-if="editId" title="▣ 变更记录" badge="">
        <el-timeline v-if="versions.length">
          <el-timeline-item v-for="v in versions" :key="v.id" :timestamp="v.created_at" size="small">
            {{ actionLabel(v.action) }}{{ v.remark ? ` · ${v.remark}` : '' }}
          </el-timeline-item>
        </el-timeline>
        <el-empty v-else description="暂无变更记录" :image-size="60" />
      </section-block>
    </el-form>
    <PrintDesigner ref="designer" doc-key="sample" @print="(l: any) => doPrint(l)" />

    <!-- 材料电子表格导入（用户反馈：工艺单 xlsx/csv 直接导入，不定格式靠列映射） -->
    <el-dialog v-model="sheetDialog" title="📥 材料电子表格导入" width="960px" @closed="resetSheetImport">
      <div class="sheet-import">
        <div class="sheet-upload">
          <el-button size="small" type="primary" plain @click="sheetFileInput?.click()">选择文件（.xlsx / .csv）</el-button>
          <input ref="sheetFileInput" type="file" accept=".xlsx,.csv,.txt" style="display:none" @change="onSheetFile" />
          <span v-if="sheetFileName" class="muted">{{ sheetFileName }} · 共 {{ sheetRows.length }} 行</span>
        </div>
        <template v-if="sheetRows.length">
          <div class="sheet-mapping">
            <span v-for="f in sheetFields" :key="f.key" class="map-item">
              <label>{{ f.label }}{{ f.required ? ' *' : '' }}</label>
              <el-select v-model="sheetMapping[f.key]" size="small" style="width:130px">
                <el-option label="（不导入）" :value="-1" />
                <el-option v-for="c in sheetCols" :key="c.i" :label="c.label" :value="c.i" />
              </el-select>
            </span>
            <el-checkbox v-model="sheetHeader" size="small" style="margin-left:8px">表头行不导入（已自动识别）</el-checkbox>
          </div>
          <!-- #132 ZYT：品名列没映射时一行都导不进（预览「已解析 30 行」、按钮「导入 0 行」），要把原因说出来 -->
          <el-alert v-if="sheetMapping.itemName < 0" type="warning" show-icon :closable="false" style="margin:6px 0"
            title="没认出「品名」列，所以一行都导不进：请在上方「品名 *」下拉里选择品名所在的列" />
          <el-table :data="sheetPreviewRows" size="small" border max-height="300">
            <el-table-column type="index" label="#" width="44" />
            <el-table-column prop="itemName" label="品名" min-width="140" />
            <el-table-column prop="width" label="门幅" width="80" />
            <el-table-column prop="qty" label="单耗/数量" width="90" />
            <el-table-column prop="gramWeight" label="克重" width="80" />
            <el-table-column prop="part" label="部位/位置" min-width="120" />
            <!-- 色组分列预览（用户反馈：颜色一/颜色二不要合并显示） -->
            <el-table-column v-for="gi in sheetMaxColorGroups" :key="gi" :label="`色组${gi}`" min-width="100">
              <template #default="{ row }">{{ (row.colorGroups ?? splitColors(row.colors))[gi - 1] ?? '' }}</template>
            </el-table-column>
            <el-table-column prop="supplierName" label="供应商" min-width="110" />
            <el-table-column prop="remark" label="备注" min-width="100" />
          </el-table>
          <div class="sheet-foot">
            <el-radio-group v-model="sheetMode" size="small">
              <el-radio value="append">追加到现有明细</el-radio>
              <el-radio value="replace">替换现有明细</el-radio>
            </el-radio-group>
            <span class="muted">将导入 {{ sheetPreviewRows.length }} 行（{{ sheetMapping.itemName < 0 ? '品名列未映射，请先在上方选择；' : '' }}品名为空的行自动跳过；多列颜色自动合并；图片列不导入，请导入后逐个上传；分区标题行请改映射或导入后删除）</span>
          </div>
        </template>
        <el-empty v-else description="选择工艺单/材料表文件后自动解析预览" :image-size="60" />
      </div>
      <template #footer>
        <el-button @click="sheetDialog = false">取消</el-button>
        <el-button type="primary" :disabled="!sheetPreviewRows.length" @click="confirmSheetImport">导入 {{ sheetPreviewRows.length }} 行</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import CompanyTransferButton from '@/components/CompanyTransferButton.vue';
import type { TransferSource } from '@/api/companyScope';
import MaterialRowFinder from '@/components/MaterialRowFinder.vue';
import TableColumnConfig from '@/components/TableColumnConfig.vue';
import TableColumnScroll from '@/components/TableColumnScroll.vue';
import DocumentSectionMenu from '@/components/DocumentSectionMenu.vue';
import { useTableColumns } from '@/utils/tableColumns';
import { dateOrNull, txt } from '@/utils/clearable';
import { errToast } from '@/api';
import { ref, shallowRef, reactive, computed, nextTick, onMounted, h } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { halfFilledRows, halfFilledMessage } from '@/utils/lineCheck';
// colorGroups 是数组、由色组编辑同步而来，也算"填过"；不含有默认值的列
const SAMPLE_MAT_TOUCHED = ['part', 'width', 'colors', 'colorGroups', 'composition', 'qty', 'refPrice', 'supplierName', 'remark'];
import { readClipboardText, CLIPBOARD_CANCELLED } from '@/utils/clipboard';
import { parseSupplierColumn, applySupplierColumn } from '@/utils/supplierPaste';
import type { FormInstance, FormRules } from 'element-plus';
import { Back, Check, Plus, Minus, Promotion, CopyDocument, Printer, Delete, Download } from '@element-plus/icons-vue';
import { sampleApi } from '@/api/sample';
import { quoteApi } from '@/api/quote';
import { uploadApi, uploadErrMsg } from '@/api/upload';
import { useAuthStore } from '@/stores/auth';
import { customerApi } from '@/api/customer';
import { factoryApi } from '@/api/factory';
import FileUpload from '@/components/FileUpload.vue';
import type { DocLink } from '@/components/DocLinks.vue'; // 仅取类型:组件已全局注册
import { printSample } from '@/utils/samplePrint';
import PrintDesigner from '@/components/PrintDesigner.vue';
import { exportSampleExcel } from '@/utils/sampleExcel';
import { parseSheetFile, guessMapping, rowsToMaterials, MATERIAL_FIELDS } from '@/utils/sheetImport';
import { useFormDraft } from '@/utils/formDraft';
import { SAMPLE_CATEGORIES, SAMPLE_STATUS_LABEL, QUOTE_STATUS_LABEL, UserRole, SAMPLE_EDITABLE_STATUSES, SAMPLE_PM_EDITABLE_STATUSES } from '@i9/types';
import { customerEmptyText } from '@/utils/customerEmptyHint';
import { todayStr } from '@/utils/format';
import { moveItem } from '@/utils/tableRowDrag';

const SectionBlock = (props: { title: string; badge?: string }, { slots }: any) =>
  h('div', { class: 'section-block' }, [
    h('div', { class: 'section-head' }, [
      h('span', { class: 'section-title', role: 'heading', 'aria-level': 2, tabindex: -1, 'data-document-section': props.title }, props.title),
      props.badge ? h('span', { class: 'section-badge' }, props.badge) : null,
      slots.actions ? slots.actions() : null,
    ]),
    h('div', { class: 'section-body' }, slots.default?.()),
  ]);

const materialLookupTable = ref<({ $el: HTMLElement; doLayout?: () => void }) | null>(null);
const route = useRoute();
const router = useRouter();
// 单据装载失败（B106）：停在空白表单上还能编辑、能保存，一存就把材料明细清空 —— 并进 readonly，整页只读
const loadFailed = ref(false);
const readonly = computed(() => !!route.meta.readonly || loadFailed.value);
const authStore = useAuthStore();
const patternmaker = computed(() => !!route.meta.patternmaker);
const transferSource = shallowRef<TransferSource>();
const editId = computed(() => (route.params.id ? Number(route.params.id) : null));
const matCols = useTableColumns(
  () => (patternmaker.value ? 'sample.materials.pm' : 'sample.materials'),
  () => [
    { key: 'composition', label: '成份' },
    { key: 'gramWeight', label: '克重' },
    { key: 'width', label: '门幅' },
    { key: 'arrangeDate', label: '安排日期', defaultHidden: true },
    { key: 'part', label: '部位' },
    { key: 'colors', label: '颜色（色组）' },
    { key: 'codeBand', label: '码带', defaultHidden: true },
    { key: 'zipperLength', label: '拉链长度', defaultHidden: !patternmaker.value },
    { key: 'puller', label: '拉头', defaultHidden: true },
    { key: 'zipperTeeth', label: '拉齿', defaultHidden: true },
    { key: 'unit', label: '单位' },
    { key: 'qty', label: '数量' },
    { key: 'size', label: '尺寸', defaultHidden: true },
    { key: 'refPrice', label: '参考价格', when: () => !patternmaker.value },
    { key: 'actualUsage', label: '实际耗用' },
    { key: 'supplier', label: '供应商' },
    { key: 'image', label: '图片' },
    { key: 'purchase', label: '采购', when: () => !patternmaker.value && !!editId.value },
    { key: 'remark', label: '备注' },
  ],
  () => authStore.userId,
  () => { void nextTick(() => materialLookupTable.value?.doLayout?.()); },
);
const modeLabel = computed(() => (readonly.value ? '查看' : patternmaker.value ? '版师编辑' : editId.value ? '编辑' : '新建'));
// 状态锁（2026-09-09 老板拍板）：后端 update / 版师保存各有一份允许状态，与这里共用 @i9/types 的
// SAMPLE_EDITABLE_STATUSES / SAMPLE_PM_EDITABLE_STATUSES。以前页面照样让填、点保存才报
// 「该状态样衣不允许修改基本信息」（一个月被撞 21 次），现在直接置只读并在顶部说明；寄出/完成等状态动作不受影响。
const statusLocked = computed(() => !patternmaker.value && !!editId.value && !!form.status
  && !(SAMPLE_EDITABLE_STATUSES as readonly string[]).includes(form.status));
const pmLocked = computed(() => patternmaker.value && !!editId.value && !!form.status
  && !(SAMPLE_PM_EDITABLE_STATUSES as readonly string[]).includes(form.status));
const locked = computed(() => statusLocked.value || pmLocked.value || loadFailed.value);
const lockHint = computed(() => {
  const st = statusLabel.value || form.status;
  if (loadFailed.value) return '样衣没有加载成功，本页只能看——请刷新页面重试。';
  if (pmLocked.value) return `版师保存只在打样中/已寄出/已寄回/已对账阶段开放，样衣当前「${st}」，本页只能看。`;
  if (statusLocked.value) return `样衣已「${st}」，基本信息、材料明细和寄样记录都不能再改（只有待派单、打样中可以改）；寄出/完成等状态动作仍可用。`;
  return '';
});
const bizDisabled = computed(() => readonly.value || patternmaker.value || statusLocked.value); // 业务字段：查看/版师视图/状态锁只读（装载失败已并进 readonly）
const pmEnabled = computed(() => patternmaker.value && !readonly.value && !pmLocked.value);  // 版师字段：仅版师视图且状态允许时可编辑
const isAdmin = computed(() => authStore.hasRole(UserRole.ADMIN));
// 客户下拉为空时说清原因（#141 Amanda 新账号没被授权任何客户，下拉只显示「无数据」）
const customerEmpty = computed(() => customerEmptyText(isAdmin.value));

const sampleCategories = SAMPLE_CATEGORIES;
const middlemen = ref<any[]>([]);
const buyers = ref<any[]>([]);
const factories = ref<any[]>([]);
const versions = ref<any[]>([]);
const sharedSample = ref(false);
const sourceQuote = ref<{ id: number; quote_no: string } | null>(null);
const pmUsers = ref<any[]>([]);       // 制版师用户(role=PATTERNMAKER)
const pmLoadFailed = ref(false);      // 加载失败降级为文本输入

const emptyMaterial = () => ({ unit: '', itemName: '', arrangeDate: '', width: '', colors: '', colorGroups: [] as string[], part: '', composition: '', codeBand: '', zipperLength: '', puller: '', zipperTeeth: '', qty: '', gramWeight: '', size: '', refPrice: '', actualUsage: '', supplierId: undefined, supplierName: '', image: '', remark: '' });
// 色组分列（用户反馈：四五个色组要分开录/分开看）：colorGroups 数组是编辑源,colors 逗号串同步存储
const splitColors = (s: any): string[] => String(s ?? '').split(/[，,]/).map((x) => x.trim()).filter(Boolean);
function syncColors(row: any) { row.colors = (row.colorGroups ?? []).map((s: string) => s.trim()).filter(Boolean).join('，'); }
function setColorGroup(row: any, i: number, v: string) { (row.colorGroups ??= []); row.colorGroups[i] = v; syncColors(row); }
function addColorGroup(row: any) { (row.colorGroups ??= []).push(''); }
function removeColorGroup(row: any, i: number) { (row.colorGroups ?? []).splice(i, 1); syncColors(row); }
const form = reactive<any>({
  sampleNo: '', categories: '', middlemanId: undefined, styleNo: '', sampleSize: '', sampleQty: '', buyerId: undefined,
  // 本地日期（B097）：toISOString 是 UTC 日期，早 8 点前建的样衣制单日期会是昨天
  patternmakerId: undefined, patternmakerName: '', maker: authStore.realName || '', makeDate: todayStr(),
  shipSampleDate: '', recipient: '', fileLocation: '', garmentRemark: '', feedbackAttachments: '',
  image1: '', image2: '', image3: '', materialShipNo: '', materialShipDate: '',
  returnNo: '', returnDate: '', pieceCount: '', laborUnitPrice: '', status: '',
  materials: [emptyMaterial()],
  shipRounds: [] as any[],
});

// 本地草稿：输入自动暂存 localStorage，保存报错/误关页面可恢复；保存成功清除（按路由区分，各单据互不串）
const draft = useFormDraft(`sample:${route.fullPath}`, form);

const emptyRound = () => ({ size: '', qty: '', shipDate: '', shipNo: '', returnDate: '', laborUnitPrice: '', laborAmount: '', remark: '' });

const categoryList = computed({
  get: () => (form.categories ? String(form.categories).split(',').filter(Boolean) : []),
  set: (v: string[]) => { form.categories = v.join(','); },
});
const laborAmount = computed(() => {
  const p = Number(form.pieceCount), u = Number(form.laborUnitPrice);
  return p && u ? (p * u).toFixed(2) : (form.laborAmount ?? '');
});
const statusLabel = computed(() => (SAMPLE_STATUS_LABEL as any)[form.status] ?? '');

// 寄样多轮:每轮金额=数量×单价;合计供顶层展示(后端亦 Σ 回填对账)
const roundAmount = (row: any) => {
  const q = Number(row.qty), u = Number(row.laborUnitPrice);
  return q && u ? (q * u).toFixed(2) : '';
};
const onRoundCalc = (row: any) => { row.laborAmount = roundAmount(row); };
const shipRoundsTotal = computed(() => form.shipRounds.reduce((s: number, r: any) => s + (Number(roundAmount(r)) || 0), 0).toFixed(2));
const shipRoundsQty = computed(() => form.shipRounds.reduce((s: number, r: any) => s + (Number(r.qty) || 0), 0));

const formRef = ref<FormInstance>();
const designer = ref<any>(null);
const printDetail = ref<any>(null);
const saving = ref(false);
const selMaterials = ref<any[]>([]);
const selectedRounds = ref<any[]>([]);
function addRound() { form.shipRounds.push(emptyRound()); }
function removeRounds() {
  form.shipRounds = form.shipRounds.filter((r: any) => !selectedRounds.value.includes(r));
}
const rules: FormRules = {
  styleNo: [{ required: true, message: '请输入客户款号', trigger: 'blur' }],
  // 中间商可空（直接客户无中间商）：与最终买家二选一即可，保存时在 save() 里兜底拦截
  categories: [{ validator: (_r, _v, cb) => (categoryList.value.length ? cb() : cb(new Error('请选择样衣类别'))), trigger: 'change' }],
};

function addMaterial() { form.materials.push(emptyMaterial()); }
// 行上下调序（用户反馈：辅料行要能移到面料行下面；sort_order 按数组顺序落库）
function moveRow(list: any[], i: number, dir: -1 | 1) {
  const j = i + dir;
  if (j < 0 || j >= list.length) return;
  const [r] = list.splice(i, 1);
  list.splice(j, 0, r);
}
// 复制勾选行（用户反馈：面料/辅料品名价格供应商都一样、仅部位不同，不想每行重填）；
// 复制行不带 id/图片，落在原行正下方，保存时按新行插入
function copyMaterials() {
  for (const src of selMaterials.value) {
    const at = form.materials.indexOf(src);
    form.materials.splice(at + 1, 0, { ...src, id: undefined, image: '', colorGroups: [...(src.colorGroups ?? [])] });
  }
  ElMessage.success(`已复制 ${selMaterials.value.length} 行`);
}
function removeMaterials() {
  form.materials = form.materials.filter((m: any) => !selMaterials.value.includes(m));
  if (!form.materials.length) form.materials.push(emptyMaterial());
}

// ── 材料电子表格导入（用户反馈：工艺单 xlsx/csv 直接导入；不定格式靠列映射自适应） ──
const sheetDialog = ref(false);
const sheetFileInput = ref<HTMLInputElement>();
const sheetFileName = ref('');
const sheetRows = ref<string[][]>([]);
const sheetHeader = ref(true);
const sheetMode = ref<'append' | 'replace'>('append');
const sheetFields = MATERIAL_FIELDS;
const sheetMapping = reactive<Record<string, number>>(
  Object.fromEntries(MATERIAL_FIELDS.map((f) => [f.key, -1])),
);
// 表头所在行（guessMapping 在前 5 行里自动识别，兼容首行是大标题的工艺单）
const sheetHeaderRow = ref(0);
// 列选项取表头行单元格做标签，便于人工核对列映射
const sheetCols = computed(() =>
  (sheetRows.value[sheetHeaderRow.value] ?? sheetRows.value[0] ?? []).map((c, i) => ({ i, label: `列${i + 1}${c ? ' · ' + String(c).slice(0, 8) : ''}` })));
const sheetActiveMapping = computed(() => {
  const m: Record<string, number> = {};
  for (const k of Object.keys(sheetMapping)) if (sheetMapping[k] >= 0) m[k] = sheetMapping[k];
  return m;
});
// 一款多组颜色（颜色一/颜色二两列）：除已映射颜色列外，其它颜色列自动合并导入（用户反馈：两组色只能导一组）
const sheetExtraColorCols = computed(() => {
  const colorsField = MATERIAL_FIELDS.find((f) => f.key === 'colors');
  if (!colorsField) return [];
  const headerRow = sheetRows.value[sheetHeaderRow.value] ?? [];
  // 已被任何字段占用的列都不能再当作额外色组——否则一列会被同时导进两处
  // （原来只排除了 colors 自己，像"颜色"字样出现在别的已映射表头里就会重复取值）。
  const taken = new Set(Object.values(sheetActiveMapping.value).filter((v) => v != null));
  return headerRow
    .map((c, i) => ({ c, i }))
    .filter(({ c, i }) => colorsField.keywords.test(String(c ?? '')) && !taken.has(i))
    .map(({ i }) => i);
});
const sheetPreviewRows = computed(() =>
  rowsToMaterials(sheetRows.value.slice(sheetHeader.value ? sheetHeaderRow.value + 1 : 0), sheetActiveMapping.value, sheetExtraColorCols.value).slice(0, 200));
// 预览的色组列数（取各行最大组数，分列展示不合并）
const sheetMaxColorGroups = computed(() =>
  // 用结构化色组算列数，别再按逗号拆——列内逗号不是色组边界（Nina 8-04 反馈）
  Math.max(1, ...sheetPreviewRows.value.map((r: any) => (r.colorGroups?.length ?? splitColors(r.colors).length))));
function openSheetImport() { sheetDialog.value = true; }
function resetSheetImport() {
  sheetFileName.value = ''; sheetRows.value = []; sheetHeader.value = true; sheetMode.value = 'append'; sheetHeaderRow.value = 0;
  Object.keys(sheetMapping).forEach((k) => { sheetMapping[k] = -1; });
  if (sheetFileInput.value) sheetFileInput.value.value = '';
}
async function onSheetFile(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  try {
    const rows = await parseSheetFile(file);
    if (!rows.length) { ElMessage.warning('文件为空或未读到内容'); return; }
    sheetFileName.value = file.name;
    sheetRows.value = rows;
    const { mapping, hasHeader, headerRow } = guessMapping(rows);
    sheetHeaderRow.value = headerRow;
    Object.keys(sheetMapping).forEach((k) => { sheetMapping[k] = mapping[k] ?? -1; });
    sheetHeader.value = hasHeader;
    if (!hasHeader) sheetMapping.itemName = 0; // 无表头兜底：第 1 列当品名
    ElMessage.success(`已解析 ${rows.length} 行，请核对列映射`);
  } catch (err: any) { errToast(err?.message ?? '文件解析失败'); }
}
/** 整行没填过东西＝空占位行（数组/对象要看长度，见 B158；supplierId 跟着 supplierName 走，不单独算） */
function isBlankMaterial(m: any): boolean {
  return !Object.entries(m ?? {}).some(([k, v]) => {
    if (k === 'supplierId' || k === 'id') return false;
    if (Array.isArray(v)) return v.some((x) => String(x ?? '').trim() !== '');
    if (v && typeof v === 'object') return Object.keys(v).length > 0;
    return v !== '' && v != null;
  });
}
function confirmSheetImport() {
  const rows = sheetPreviewRows.value;
  if (!rows.length) { ElMessage.warning('没有可导入的材料行（请检查列映射与品名列）'); return; }
  // 供应商按名称匹配工厂库回填 supplierId（否则行内供应商列显示空白，用户以为没导上——举一反三 D2）
  let matched = 0, unmatched = 0;
  const mapped = rows.map((r) => {
    const m: any = { ...emptyMaterial(), ...r };
    // 优先用导入侧给出的结构化色组（一个源列一组，列内逗号原样保留）；
    // 只有拿不到时才退回按逗号拆——否则用户单元格里自己打的逗号会被误拆成两个色组（Nina 8-04 反馈）。
    m.colorGroups = Array.isArray(r.colorGroups) && r.colorGroups.length
      ? [...r.colorGroups] : splitColors(m.colors);
    if (m.supplierName) {
      const f = factories.value.find((x: any) => x.name === m.supplierName);
      if (f) { m.supplierId = f.id; matched++; } else unmatched++;
    }
    return m;
  });
  if (sheetMode.value === 'replace') {
    form.materials = mapped;
  } else {
    // 追加：滤掉现存完全空白行，免得空行夹在中间。
    // 【空数组也算没填】（B158）emptyMaterial() 的 colorGroups 是 []，而 `[] !== '' && [] != null` 恒为真——
    // 判据永远成立，于是第一行空占位行永远留着，得手动删
    form.materials = [...form.materials.filter((m: any) => !isBlankMaterial(m)), ...mapped];
  }
  if (!form.materials.length) form.materials = [emptyMaterial()];
  sheetDialog.value = false;
  ElMessage.success(`已导入 ${rows.length} 行材料${matched ? `，供应商匹配 ${matched} 行` : ''}${unmatched ? `，${unmatched} 行供应商未在工厂库(保留名称)` : ''}`);
}
// 行级生成采购(样衣稿🟠按钮 B方案):打样材料→无合同对账单,直接进对账付款
// 已在本次会话生成过采购的材料行 id → 单号。用于防连点与「再生成」的二次提醒。
// 只在当前会话有效：后端目前没有耐久的幂等键（每存一次样衣，材料行 id 全部重建，
// 详见 sample.service 的 update 是 delete + 全量重插），做真幂等要给对账单加来源列、
// 会撞红线一，不在本轮量级内。但会话内守卫正好盖住最高频的「连点两下」。
const purchasing = ref<Set<number>>(new Set());
const purchasedNo = ref<Record<number, string>>({});
async function doPurchase(row: any) {
  if (!row.id) { ElMessage.warning('新加的行请先保存样衣后再生成采购'); return; }
  if (purchasing.value.has(row.id)) return;   // 早退在任何 await 之前
  if (!(Number(row.qty) > 0) || !(Number(row.refPrice) > 0)) {
    ElMessage.warning('请先填写该行的 数量 与 参考价格'); return;
  }
  try {
    await ElMessageBox.confirm(
      `将为「${row.itemName}」生成打样材料对账单：${row.qty} × ${row.refPrice} = ${(Number(row.qty) * Number(row.refPrice)).toFixed(2)} 元（供应商：${row.supplierName || '未选'}），进入对账→付款流程。`,
      '生成采购', { confirmButtonText: '生成', cancelButtonText: '取消', type: 'info' },
    );
  } catch { return; }
  // 本行本次会话已生成过 → 再来一次要更强的确认（补料二轮确实可能要再采一次，所以不硬拦）
  if (purchasedNo.value[row.id]) {
    try {
      await ElMessageBox.confirm(
        `该行本次已生成过对账单 ${purchasedNo.value[row.id]}，确定再生成一张？`,
        '重复生成', { type: 'warning' },
      );
    } catch { return; }
  }
  if (purchasing.value.has(row.id)) return;
  purchasing.value.add(row.id);
  try {
    const res: any = await sampleApi.purchaseMaterial(Number(editId.value), row.id);
    const d = res?.data ?? res;
    if (d?.reconcile_no) purchasedNo.value[row.id] = d.reconcile_no;
    ElMessage.success(`已生成对账单 ${d.reconcile_no ?? ''}，可在「对账管理」提交复核`);
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? e?.response?.data?.msg ?? '生成失败');
  } finally {
    // 【必须出集合】（B114）原来只 add 不 delete：点一次（成功或失败）按钮就灰到刷新页面为止，
    // 连「再生成」的二次确认都走不到。这个集合是 in-flight 守卫，不是"已生成"的标记——
    // 「本行已生成过」记在 purchasedNo 里，那个才该留着
    purchasing.value.delete(row.id);
    purchasing.value = new Set(purchasing.value);   // Set 的增删不是响应式的，换个实例才会重渲染按钮
  }
}

function onSupplier(row: any, id: number) { row.supplierName = factories.value.find((f) => f.id === id)?.name ?? ''; }
/**
 * 从剪贴板粘贴一整列供应商（daisy 2026-08-12）。
 *
 * 【匹配口径】按工厂库的名称/简称匹配，依次尝试：完全相同 → 简称相同 → 去掉空格后相同 →
 * 唯一包含。**匹配不到的行原样保留、不清空**，并在提示里逐行报出来——
 * 静默跳过的话，业务会以为都贴上了，等到生成合同才发现有几行没供应商。
 * 同名撞车（两家工厂名字互相包含）时也不猜，一并报出来让人自己选。
 *
 * 【从哪一行开始贴】勾了行就从第一个勾选行开始，没勾就从第一行开始——
 * 与 Excel 里「点一个格子往下贴」的习惯一致。
 */
async function pasteSuppliers() {
  let text = '';
  try {
    text = await readClipboardText();
  } catch (e) {
    if (e === CLIPBOARD_CANCELLED) return;
    ElMessage.error('读取剪贴板失败，请手动粘贴');
    return;
  }
  const names = parseSupplierColumn(text);
  if (!names.length) { ElMessage.warning('没读到内容'); return; }
  // 勾了行就从第一个勾选行开始，没勾就从第一行开始——与 Excel「点一个格子往下贴」的习惯一致
  const startIdx = selMaterials.value.length ? form.materials.indexOf(selMaterials.value[0]) : 0;
  const { ok, fails } = applySupplierColumn(names, form.materials as any, startIdx, factories.value as any);
  if (!fails.length) { ElMessage.success(`已填入 ${ok} 行供应商`); return; }
  ElMessageBox.alert(
    `成功 ${ok} 行，以下没填上（原值保留，可手动选）：<br>${fails.map((x) => `· ${x}`).join('<br>')}`,
    '粘贴供应商', { dangerouslyUseHTMLString: true, confirmButtonText: '知道了' },
  );
}

// 批量设置供应商（用户反馈：滑雪服材料几十行都是同一供应商，一行行选太慢）
const batchSupplierId = ref<number | undefined>(undefined);
function applyBatchSupplier() {
  if (!batchSupplierId.value || !selMaterials.value.length) return;
  for (const row of selMaterials.value) {
    row.supplierId = batchSupplierId.value;
    onSupplier(row, batchSupplierId.value);
  }
  ElMessage.success(`已为所选 ${selMaterials.value.length} 行设置供应商`);
}
function onPatternmaker(id?: number) {
  const u = pmUsers.value.find((x) => x.id === id);
  form.patternmakerName = u ? (u.real_name || u.username) : '';
}
const actionLabel = (a: string) => ({ CREATE: '创建', UPDATE: '修改', PUSH: '推送版师', PATTERNMAKER_SAVE: '版师保存', SHIP: '已寄出', COMPLETE: '已完成', COPY: '复制' } as any)[a] ?? a;

// 下游·报价单 chips(1:N)
const relatedQuotes = ref<Array<{ id: number; no: string; status: string }>>([]);
const docLinks = computed<DocLink[]>(() => {
  if (!editId.value) return []; // 新建页没有关联单据可列
  return relatedQuotes.value.map((q) => ({
    key: `quote-${q.id}`,
    type: q.status === 'ORDERED' ? 'success' : 'primary',
    text: `报价单 ${q.no}${(QUOTE_STATUS_LABEL as any)[q.status] ? ` · ${(QUOTE_STATUS_LABEL as any)[q.status]}` : ''}`,
    to: { name: 'QuoteEdit', params: { id: q.id } },
  }));
});

// 反查下游报价单：后端无「按样衣查报价」端点，故借款号(style_no)模糊搜一批，再按 sample_id 精确过滤。
// 精确过滤兜底 → 不会串到别的样衣；只可能漏（报价款号事后被改），宁漏不错。
// 同一款号下的不同sample_id会被滤掉，故不会把别张样衣的报价单挂到这张上。
// 版师视图跳过（报价对版师不可见，会 403）
async function loadRelatedQuotes() {
  relatedQuotes.value = [];
  if (!editId.value || !form.styleNo || patternmaker.value) return;
  // 没有「客户报价」菜单的账号调这个接口会被后端挡下，axios 拦截器当场冒红字——
  // 按「没权限就隐藏，别让后端报错」先判菜单，少一组 chip 即可
  if (!authStore.canMenu('quotes')) return;
  try {
    const res: any = await quoteApi.list({ style_no: form.styleNo, page: 1, size: 100 });
    relatedQuotes.value = (((res?.data ?? []) as any[]) ?? [])
      .filter((q) => q?.quote_no && String(q.sample_id) === String(editId.value))
      .map((q) => ({ id: q.id, no: q.quote_no, status: q.status }));
  } catch { relatedQuotes.value = []; /* 反查失败就不显示这组 chip,不阻断页面 */ }
}

/**
 * 装载参考数据。
 * 【每一路各自 catch】（B106）原来是裸 Promise.all：客户/工厂接口偶发 500 就整个 reject，
 * 连带后面的 load() 不执行，编辑页停在空白表单上还能保存 —— 一存就把材料明细清空。
 */
async function loadRefs() {
  const failed: string[] = [];
  const [ms, bs, fs] = await Promise.all([
    customerApi.list({ page: 1, size: 100, type: 'MIDDLEMAN' }).catch(() => { failed.push('中间商'); return { data: [] }; }),
    customerApi.list({ page: 1, size: 100, type: 'BUYER' }).catch(() => { failed.push('最终买家'); return { data: [] }; }),
    factoryApi.select().catch(() => { failed.push('供应商'); return { data: [] }; }),
  ]);
  middlemen.value = (ms as any).data ?? [];
  buyers.value = (bs as any).data ?? [];
  factories.value = (((fs as any).data ?? fs) as any[]) ?? [];
  if (failed.length) ElMessage.warning(`${failed.join('、')}下拉加载失败，可刷新页面重试；单据内容不受影响`);
  // 制版师下拉(role=PATTERNMAKER);加载失败/无数据 → 降级为文本输入
  try {
    const us: any = await sampleApi.listPatternmakers();
    // id 归一成数字:主键 bigint 经 mysql2 出来是字符串,而 load() 回显用 Number(d.patternmaker_id),
    // 两边类型不一致时 el-select 匹配不到选项 → 回显裸 ID(归一惯例同 FactorySelect)
    pmUsers.value = (((us.data ?? us) ?? []) as any[]).map((u) => ({ ...u, id: Number(u.id) }));
    if (!pmUsers.value.length) pmLoadFailed.value = true;
  } catch { pmLoadFailed.value = true; }
}

// 选项 size:100 截断兜底:当前选中值可能不在已载入的前 100 条选项里 → 按 id 单独补拉入选项,避免回显裸 ID;
// 补拉失败(机密未授权/记录已删)则维持原样,最多回显裸 ID,与修复前行为一致,不阻断页面
async function ensureRefOption(options: any[], id: unknown) {
  if (id === null || id === undefined || id === '') return;
  if (options.some((o) => String(o.id) === String(id))) return;
  try {
    const res: any = await customerApi.get(Number(id));
    const c = res.data ?? res;
    if (c?.id !== null && c?.id !== undefined) options.unshift(c);
  } catch { /* 无选项可补,维持现状 */ }
}

async function load() {
  // 先把 id 抓在手里：页面挂在 keep-alive 标签页里，await 期间用户切去别的页签，route.params.id 就没了，
  // 后面再读 editId 会拿到 null → GET /samples/null/versions 400（error_log #21，Nina 撞过两次）
  const id = editId.value;
  if (!id) return;
  const res: any = await sampleApi.get(id);
  const d = res.data ?? res;
  transferSource.value = d;
  sharedSample.value = d.company_id === null;
  Object.assign(form, {
    sampleNo: d.sample_no, categories: d.categories ?? '', middlemanId: d.customer_id, styleNo: d.style_no,
    sampleSize: d.sample_size ?? '', sampleQty: d.sample_qty ?? '',
    buyerId: d.buyer_id ?? undefined, patternmakerId: d.patternmaker_id != null ? Number(d.patternmaker_id) : undefined,
    patternmakerName: d.patternmaker_name ?? '', maker: d.maker ?? '',
    makeDate: d.make_date ?? '', shipSampleDate: d.ship_sample_date ?? '', recipient: d.recipient ?? '',
    fileLocation: d.file_location ?? '', garmentRemark: d.garment_remark ?? '', feedbackAttachments: d.feedback_attachments ?? '',
    image1: d.image1 ?? '', image2: d.image2 ?? '', image3: d.image3 ?? '',
    materialShipNo: d.material_ship_no ?? '', materialShipDate: d.material_ship_date ?? '',
    returnNo: d.return_no ?? '', returnDate: d.return_date ?? '', pieceCount: d.piece_count ?? '',
    laborUnitPrice: d.labor_unit_price ?? '', laborAmount: d.labor_amount ?? '', status: d.status,
    materials: d.materials?.length ? d.materials.map((m: any) => ({
      id: m.id, itemName: m.item_name, arrangeDate: m.arrange_date ?? '', image: m.image ?? '', width: m.width, colors: m.colors, colorGroups: splitColors(m.colors), part: m.part,
      composition: m.composition, codeBand: m.code_band, zipperLength: m.zipper_length, puller: m.puller,
      zipperTeeth: m.zipper_teeth,
      unit: m.unit ?? '', qty: m.qty, gramWeight: m.gram_weight ?? '', size: m.size, refPrice: m.ref_price, actualUsage: m.actual_usage,
      supplierId: m.supplier_id ?? undefined, supplierName: m.supplier_name, remark: m.remark,
    })) : [emptyMaterial()],
    // 寄样多轮(后端已把存量单值合成第一轮)
    shipRounds: (d.shipRounds ?? []).map((r: any) => ({
      size: r.size ?? '', qty: r.qty ?? '', shipDate: r.ship_date ?? '', shipNo: r.ship_no ?? '',
      returnDate: r.return_date ?? '', laborUnitPrice: r.labor_unit_price ?? '',
      laborAmount: r.labor_amount ?? '', remark: r.remark ?? '',
    })),
  });
  // 中间商/买家下拉 size:100 截断兜底:当前选中值不在选项里时单独按 id 补拉(见 ensureRefOption)
  await Promise.all([
    ensureRefOption(middlemen.value, form.middlemanId),
    ensureRefOption(buyers.value, form.buyerId),
  ]);
  sourceQuote.value = null;
  if (!patternmaker.value && authStore.canMenu('quotes') && authStore.hasRole(UserRole.ADMIN, UserRole.BUSINESS, UserRole.FINANCE)) {
    sampleApi.sourceQuote(id).then(res => { if (editId.value === id) sourceQuote.value = res.data; }).catch(() => { sourceQuote.value = null; });
  }
  void loadRelatedQuotes(); // 不 await:关联单据反查不该拖住主表单
  const vs: any = await sampleApi.getVersionHistory(id);
  versions.value = (vs.data ?? vs) ?? [];
}

// '' / null → undefined（字段不发，后端 @IsOptional 放行）；其余交给 Number()。
// 注意别用 `Number(v) || undefined`：那会把合法的 0 也吞掉。
const num = (v: any) => (v === '' || v == null ? undefined : Number(v));

// 材料数值列的提交前自检。不这么做的话，用户在数量列填「若干」「2条」会得到
// 一句 materials.16.qty must be a number conforming to the specified constraints——
// 既看不懂、也不知道是第几行（下标从 0 起，还得自己 +1）。
const MATERIAL_NUM_COLS: Array<[string, string]> = [
  ['qty', '数量'], ['refPrice', '参考价格'], ['actualUsage', '实际耗用'],
];
function checkMaterialNumbers(): string | null {
  // 【整表遍历，别先按品名过滤】（B159）：过滤后的下标不是用户看到的行号——第 1 行是空占位行、
  // 第 2 行数量填「若干」，报出来却成了「第 1 行」。空行的数值格本来就是空的，下面会跳过
  const rows = form.materials;
  for (let i = 0; i < rows.length; i++) {
    for (const [key, label] of MATERIAL_NUM_COLS) {
      const raw = (rows[i] as any)[key];
      if (raw === '' || raw == null) continue;
      if (Number.isNaN(Number(raw))) {
        return `材料明细第 ${i + 1} 行「${label}」填的是「${raw}」，这一列只能填数字`;
      }
    }
  }
  return null;
}

function buildDto() {
  return {
    categories: form.categories, middlemanId: form.middlemanId ?? null, styleNo: form.styleNo,
    sampleSize: txt(form.sampleSize),
    sampleQty: form.sampleQty === '' || form.sampleQty === null ? undefined : Number(form.sampleQty),
    // 制版师清空要发 null 才清得掉（B029）：原来名字发 ''、id 发 undefined＝不改，于是列表「制版师」列变空，
    // 样衣却还留在原版师工作台（那边按 patternmaker_id 过滤），换新版师保存还会被指派归属校验拦。
    // sample_garment.patternmaker_id 可空，service 里 `dto.patternmakerId !== undefined` 才写
    buyerId: form.buyerId ?? null, patternmakerId: form.patternmakerId ?? null,
    patternmakerName: txt(form.patternmakerName), maker: txt(form.maker),
    // 空串照发：清空寄样日期要能存回去（与材料寄出日期同一处理，#96/#104）
    shipSampleDate: form.shipSampleDate ?? '', recipient: txt(form.recipient),
    // 空串照发（不是 undefined）：清空日期要能存回去，否则填错了永远删不掉
    materialShipNo: form.materialShipNo ?? '', materialShipDate: form.materialShipDate ?? '',
    fileLocation: txt(form.fileLocation), garmentRemark: txt(form.garmentRemark),
    feedbackAttachments: form.feedbackAttachments ?? '',
    image1: txt(form.image1), image2: txt(form.image2), image3: txt(form.image3),
    materials: form.materials.filter((m: any) => m.itemName).map((m: any, i: number) => {
      // colorGroups 是编辑态辅助数组，不能进 DTO（whitelist 会 400）；colors 逗号串已在编辑时同步
      const { colorGroups, ...rest } = m;
      // 数值列必须归一后再发：这几列在页面上是自由文本输入框，此前整行原样透传，
      // 空串/非数字直接撞后端 @IsNumber，报出 materials.16.qty must be a number…（2026-08-04 反馈 #08）。
      // 非数字已在 checkMaterialNumbers() 拦在提交前，这里只负责 '' → undefined 与真正的数值转换。
      return {
        ...rest, sortOrder: i,
        qty: num(m.qty), refPrice: num(m.refPrice),
        actualUsage: num(m.actualUsage), supplierId: num(m.supplierId),
      };
    }),
    shipRounds: buildRounds(),
  };
}

// 寄样多轮序列化(空行剔除;数字规整;金额=数量×单价)
function buildRounds() {
  return form.shipRounds
    .filter((r: any) => r.size || r.qty !== '' || r.shipDate || r.shipNo || r.laborUnitPrice !== '')
    .map((r: any, i: number) => ({
      sortOrder: i, roundNo: i + 1, size: r.size || undefined,
      qty: r.qty === '' || r.qty == null ? undefined : Number(r.qty),
      shipDate: r.shipDate || undefined, shipNo: r.shipNo || undefined,
      returnDate: r.returnDate || undefined,
      laborUnitPrice: r.laborUnitPrice === '' || r.laborUnitPrice == null ? undefined : Number(r.laborUnitPrice),
      laborAmount: Number(roundAmount(r)) || undefined, remark: r.remark || undefined,
    }));
}

async function save() {
  // 防连点：必须在任何 await 之前早退。此前 saving 置位排在 validate() 之后，
  // 慢保存时用户连点会真落多条（8-04 反馈截图里 8 条一模一样的待派单样衣即此类）。
  if (saving.value) return;
  saving.value = true;
  try {
    await formRef.value?.validate();
  } catch {
    saving.value = false; return;   // 校验未过：复位，否则按钮永久卡在 loading
  }
  if (!form.middlemanId && !form.buyerId) { ElMessage.error('请选择中间商或最终买家（直接客户选最终买家即可）'); saving.value = false; return; }
  const numErr = checkMaterialNumbers();
  if (numErr) { ElMessage.error(numErr); saving.value = false; return; }
  const dto = buildDto();
  // 同报价：没填品名的行会被 filter 静默丢掉，填了一半的必须拦下来（8-26 举一反三查出）
  const halfMats = halfFilledMessage('材料明细', halfFilledRows(form.materials, 'itemName', SAMPLE_MAT_TOUCHED));
  if (halfMats) { ElMessage.error(halfMats); saving.value = false; return; }
  if (!dto.materials.length) { ElMessage.error('材料明细至少 1 行且品名必填'); saving.value = false; return; }
  try {
    let id = editId.value;
    if (id) { await sampleApi.update(id, dto); ElMessage.success('更新成功'); }
    else { const r: any = await sampleApi.create(dto); id = Number((r.data ?? r)?.id); ElMessage.success('创建成功'); }
    draft.clear(); // 保存成功：清掉本地草稿，避免下次打开误提示恢复
    // 设计稿页面事件:填「材料寄出单号」保存即自动推送版师(待派单 → 打样中)
    const wasPending = editId.value ? form.status === 'PENDING' : true; // 新建后必为待派单
    if (id && form.materialShipNo && wasPending) {
      try {
        await sampleApi.push(id, { materialShipNo: form.materialShipNo, materialShipDate: dateOrNull(form.materialShipDate) });
        ElMessage.success('已自动推送版师(打样中)');
        if (editId.value) { await load(); return; } // 停留当前页并刷新
      } catch (e: any) {
        errToast(e?.response?.data?.msg ?? '自动推送版师失败');
      }
    }
    router.push({ name: 'Samples' });
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '保存失败');
  } finally { saving.value = false; }
}

// 状态流转的进行中标志（B110）：同一时刻只跑一个，按钮 :loading
const acting = ref<string | null>(null);
async function runAction(key: string, fn: () => Promise<void>) {
  if (acting.value) return;
  acting.value = key;
  try { await fn(); } finally { acting.value = null; }
}
// 标记已寄出 / 标记完成(此前接口在但界面无入口,已寄出/已完成两态在 UI 不可达)
async function markShipped() {
  if (!editId.value) return;
  await runAction('ship', async () => {
    try { await sampleApi.ship(editId.value!); ElMessage.success('已标记寄出'); await load(); }
    catch (e: any) { errToast(e?.response?.data?.msg ?? '操作失败'); }
  });
}
// 误点「标记已寄出」原先无解：状态一进已寄出就退不回来，只能新建一张（#95 nina）
async function undoShipped() {
  if (!editId.value || acting.value) return;
  try {
    await ElMessageBox.confirm('退回「打样中」，并清掉寄样日期。确定吗？', '撤销已寄出', { type: 'warning' });
  } catch { return; }
  await runAction('undoShip', async () => {
    try { await sampleApi.undoShip(editId.value!); ElMessage.success('已退回打样中'); await load(); }
    catch (e: any) { errToast(e?.response?.data?.msg ?? '操作失败'); }
  });
}
async function markComplete() {
  if (!editId.value) return;
  await runAction('complete', async () => {
    try { await sampleApi.complete(editId.value!); ElMessage.success('样衣已完成'); await load(); }
    catch (e: any) { errToast(e?.response?.data?.msg ?? '操作失败'); }
  });
}
// 材料行图片上传(设计稿:每行材料图片)
async function uploadMatImage(option: any, row: any) {
  try {
    const res: any = await uploadApi.upload(option.file as File);
    row.image = (res.data ?? res)?.url ?? '';
    option.onSuccess?.(res);
  } catch (e: any) { errToast(uploadErrMsg(e)); option.onError?.(e); } // #164：超限说清多大
}
async function pushPatternmaker() {
  if (!editId.value) return;
  await runAction('push', async () => {
    try {
      await sampleApi.push(editId.value!, { patternmakerName: txt(form.patternmakerName), materialShipNo: txt(form.materialShipNo), materialShipDate: dateOrNull(form.materialShipDate) });
      ElMessage.success('已推送版师工作台（状态→打样中）');
      await load();
    } catch (e: any) { errToast(e?.response?.data?.msg ?? '推送失败'); }
  });
}

async function savePatternmaker() {
  if (!editId.value) return;
  // 软校验:实际耗用全空时提醒确认(可继续保存)
  const noUsage = form.materials.every((m: any) => m.actualUsage === '' || m.actualUsage === null || m.actualUsage === undefined);
  if (noUsage) {
    try { await ElMessageBox.confirm('实际耗用尚未填写,确认保存?', '提示', { type: 'warning' }); } catch { return; }
  }
  saving.value = true;
  try {
    await sampleApi.patternmakerSave(editId.value, {
      // 实耗没填（'' / null）就不发：原来 Number(null) 发成 0，库里「未实测」被写成「实测 0」，还会触发一次报价同步
      materials: form.materials.filter((m: any) => m.id).map((m: any) => ({
        id: m.id, actualUsage: m.actualUsage === '' || m.actualUsage == null ? undefined : Number(m.actualUsage), zipperLength: m.zipperLength,
      })),
      returnNo: txt(form.returnNo),
      // 版师按轮填工价(#5):提交多轮,后端 Σ 回填顶层工价 → 生成对账单
      shipRounds: buildRounds(),
      feedbackAttachments: form.feedbackAttachments ?? '',
    });
    // 与业务保存一样清掉本地草稿：留着的话下次「恢复草稿」会带回旧行号（业务保存后材料行号会变），被后端按「不属于该样衣」拦下
    draft.clear();
    ElMessage.success('版师保存成功');
    router.push({ name: 'Samples' });
  } catch (e: any) {
    errToast(e?.response?.data?.msg ?? '保存失败');
  } finally { saving.value = false; }
}

async function copy() {
  if (!editId.value) return;
  // 防连点：后端 copy 无幂等，点几次建几条（8-04 反馈截图里 8 条一模一样的待派单样衣即此类）
  await runAction('copy', async () => {
    try { const r: any = await sampleApi.copy(editId.value!); ElMessage.success('已复制'); router.push({ name: 'SampleEdit', params: { id: (r.data ?? r).id } }); }
    catch (e: any) { errToast(e?.response?.data?.msg ?? '复制失败'); }
  });
}
// 删除(仅管理员;仅待派单可删,被报价引用后端拦截)
async function removeSample() {
  if (!editId.value) return;
  try { await ElMessageBox.confirm('确认删除该样衣?仅「待派单」状态可删,此操作不可恢复。', '删除样衣', { type: 'warning' }); } catch { return; }
  try { await sampleApi.remove(editId.value); ElMessage.success('已删除'); router.push({ name: 'Samples' }); }
  catch (e: any) { errToast(e?.response?.data?.msg ?? '删除失败'); }
}
// 打印/PDF(A4;材料明细脱敏,不含参考价格)
// 点「打印」先开排版操作台（左边摆元素、右边实时预览），满意了再打——
// 用户反馈 2026-08-07：分成「打印」和「列设置」两个按钮体验不好。
async function print() {
  if (!editId.value) return;
  try {
    const res: any = await sampleApi.get(editId.value);
    printDetail.value = res.data ?? res;
    designer.value?.open(printDetail.value);
  }
  catch (e: any) { errToast(e?.response?.data?.msg ?? e?.message ?? '打开失败'); }
}
function doPrint(l: any) {
  if (!printDetail.value) return;
  try { printSample(printDetail.value, l); }
  catch (e: any) { errToast(e?.message ?? '打印失败'); }
}
// 导出 Excel(基本信息+材料明细,.xls)
async function exportExcel() {
  if (!editId.value) return;
  try { const res: any = await sampleApi.get(editId.value); await exportSampleExcel(res.data ?? res); }
  catch (e: any) { errToast(e?.response?.data?.msg ?? e?.message ?? '导出失败'); }
}
function goBack() { router.push({ name: 'Samples' }); }

onMounted(async () => {
  await loadRefs();
  // 单据本体装不进来就转只读（B106）：空白表单还能编辑、能保存，一存就把材料明细清空
  try {
    await load();
  } catch (e: any) {
    loadFailed.value = true;
    errToast(`${e?.response?.data?.msg ?? e?.message ?? '样衣装载失败'}——请刷新页面重试，未加载完的单据不能编辑`);
    return;   // 没装进来就别问草稿了，恢复上去等于往空表单里灌旧数据
  }
  await draft.restorePrompt();
});
</script>

<style scoped>
/* 拖拽手柄与落点提示（v-rowdrag，与报价页同一套） */
.row-drag-handle { cursor: grab; user-select: none; color: var(--el-text-color-placeholder); margin-right: 4px; }
.row-drag-handle:active { cursor: grabbing; }
:deep(tr.row-drag-over > td) { border-top: 2px solid var(--el-color-primary) !important; }
.edit-page { padding: 16px; display: flex; flex-direction: column; gap: 14px; }
.toolbar { position: sticky; top: 0; z-index: 5; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px 14px;
  background: var(--el-bg-color); padding: 10px 14px; border: 1px solid var(--el-border-color-light); border-radius: var(--r-lg); box-shadow: var(--shadow-xs); }
.title-wrap { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.title { font-size: 16px; font-weight: 600; color: #1E3A5F; white-space: nowrap; }
.ops { display: flex; flex-wrap: wrap; gap: 8px; margin-left: auto; }
.ops :deep(.el-button + .el-button) { margin-left: 0; }
.form-body { display: flex; flex-direction: column; gap: 14px; }
.table-scroll { overflow-x: auto; }
.mat-tools { margin-left: auto; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.mat-tools :deep(.line-finder) { margin: 0; }
:deep(.section-block) { border: 1px solid var(--el-border-color-light); border-radius: var(--r-lg); overflow: hidden; background: var(--el-bg-color); }
:deep(.section-head) { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 14px; background: #F5EDDC; border-bottom: 1px solid var(--el-border-color-light); }
:deep(.section-title) { font-weight: 600; color: #1E3A5F; white-space: nowrap; }
:deep(.section-badge) { font-size: 12.5px; color: #9A4E1F; background: #fff; padding: 1px 8px; border-radius: 10px; }
:deep(.section-body) { padding: 14px; }
.subtable-ops { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 8px; }
.subtable-ops .hint, .hint { font-size: 13px; color: var(--el-text-color-secondary); }
.subtable-ops .hint { margin-left: auto; }
.mat-photo { display: flex; align-items: center; gap: 4px; }
.mat-thumb { width: 32px; height: 26px; border-radius: 3px; border: 1px solid var(--el-border-color); }
.sheet-import { display: flex; flex-direction: column; gap: 12px; }
.sheet-upload { display: flex; align-items: center; gap: 10px; }
.sheet-mapping { display: flex; align-items: flex-end; flex-wrap: wrap; gap: 10px; padding: 10px; background: var(--el-fill-color-light); border-radius: 8px; }
.map-item { display: flex; flex-direction: column; gap: 2px; }
.map-item label { font-size: 12px; color: var(--el-text-color-secondary); }
.sheet-foot { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
.muted { color: var(--el-text-color-secondary); font-size: 13px; }
.color-groups { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
.cg-item { display: inline-flex; align-items: center; }
.cg-item .el-input { width: 92px; }
.cg-x { padding: 0 1px; color: var(--el-color-danger); }
.cg-add { white-space: nowrap; }
</style>
