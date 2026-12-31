<template>
  <div class="contract-detail-shell">
    <van-nav-bar class="detail-nav" title="合同详情" safe-area-inset-top>
      <template #left>
        <button class="nav-action" type="button" @click="goBack"><van-icon name="arrow-left" />返回</button>
      </template>
      <template #right>
        <button v-if="contract.id" class="nav-action jump-button" type="button" aria-controls="contract-actions" @click="jumpToActions">
          合同操作<van-icon name="arrow-down" />
        </button>
      </template>
    </van-nav-bar>

    <div class="contract-detail" v-if="contract.id">

    <!-- 撤销重推提示：内部撤回修改后重新推送，供应商需重新核对盖章 -->
    <van-notice-bar
      v-if="Number(contract.revised) === 1 && contract.portal_status === 'PUSHED'"
      left-icon="info-o"
      color="#b12b2b"
      background="#fff1f0"
      text="合同已更新，请重新核对材料明细与金额后再盖章"
    />

    <!-- 已签合同主管审批通过的明细/单价变更通知（选项 2：审批即生效并显著通知工厂） -->
    <van-notice-bar
      v-if="latestRevision"
      class="revision-notice"
      wrapable
      :scrollable="false"
      left-icon="warning-o"
      color="#9a3412"
      background="#fff7ed"
      :text="latestRevisionNotice"
    />

    <!-- 状态徽标 + 四步顺序锁定进度（供应商门户设计稿 §B：🔖盖章→📦发货→🧾对账→💵开票）-->
    <div class="status-banner">当前状态：<b>{{ portalStatusLabel(contract.portal_status) }}</b></div>
    <van-steps :active="currentStep" active-color="#2E8B78" class="steps-bar">
      <van-step>盖章</van-step>
      <van-step>发货</van-step>
      <van-step>对账</van-step>
      <van-step>开票</van-step>
    </van-steps>

    <!-- Basic Info -->
    <van-cell-group title="合同信息" inset>
      <van-cell title="合同编号" :value="contract.contract_no" />
      <van-cell title="合同类型" :value="typeLabel(contract.type)" />
      <van-cell title="合同金额">
        <template #value>
          <span class="amount-value">{{ contract.currency }} {{ (+contract.total_amount).toFixed(2) }}</span>
        </template>
      </van-cell>
      <van-cell title="定金比例" :value="fmtRatio(contract.deposit_ratio)" />
      <van-cell title="中期款比例" :value="fmtRatio(contract.mid_ratio)" />
      <van-cell title="尾款比例" :value="fmtRatio(contract.final_ratio)" />
      <van-cell title="账期" :value="`${contract.account_period_days} 天`" />
      <van-cell v-if="contract.remark" title="备注" :value="contract.remark" />
    </van-cell-group>

    <!-- Materials -->
    <van-cell-group title="材料明细" inset>
      <van-cell
        v-for="m in contract.materials"
        :key="m.id"
        :title="m.item_name"
      >
        <template #label>
          <span>{{ [m.spec, m.color, m.size, m.style_no, m.unit].filter(Boolean).join(' · ') }}</span>
          <span v-if="m.delivery_date" style="margin-left:6px">交期 {{ String(m.delivery_date).slice(0, 10) }}</span>
        </template>
        <template #value>
          <div class="material-value">
            <div>单价: {{ fmtUnitPrice(m.unit_price) }}</div>
            <div>数量: {{ fmtQty(m.qty) }}</div>
            <div class="material-amount">小计: {{ (+m.amount).toFixed(2) }}</div>
          </div>
        </template>
      </van-cell>
    </van-cell-group>

    <!-- 已生效变更记录（供工厂核对最新单价与明细调整历史） -->
    <van-cell-group v-if="appliedRevisions.length" title="明细/单价变更记录（已生效）" inset>
      <van-cell
        v-for="rev in appliedRevisions"
        :key="rev.id"
        :title="`总额 ${formatRevAmount(rev.old_total)} → ${formatRevAmount(rev.new_total)}`"
        :value="rev.reviewed_at ? fmtLocalDate(rev.reviewed_at) : ''"
        :label="formatPortalRevisionLabel(rev)"
        title-class="rev-title-cell"
        value-class="rev-date-cell"
      />
    </van-cell-group>

    <!-- 加工厂订单明细同步（加工合同，设计稿 门户 A2） -->
    <van-cell-group v-if="contract.orderDetail" title="订单明细（加工同步）" inset>
      <van-cell title="订单号" :value="contract.orderDetail.order_no" />
      <van-cell title="款号" :value="contract.orderDetail.style_no || '—'" />
      <van-cell title="大货总数" :value="String(contract.orderDetail.qty_total ?? 0)" />
      <van-cell v-if="contract.orderDetail.att_board" title="大货纸板" is-link @click="openAtt(contract.orderDetail.att_board)" value="查看" />
      <van-cell v-if="contract.orderDetail.att_sizechart" title="尺寸表" is-link @click="openAtt(contract.orderDetail.att_sizechart)" value="查看" />
      <van-cell v-if="contract.orderDetail.att_filling" title="填充量" is-link @click="openAtt(contract.orderDetail.att_filling)" value="查看" />
      <van-cell v-if="contract.orderDetail.att_packing" title="包装资料" is-link @click="openAtt(contract.orderDetail.att_packing)" value="查看" />
      <van-cell v-if="contract.orderDetail.att_artwork" title="彩稿" is-link @click="openAtt(contract.orderDetail.att_artwork)" value="查看" />
      <van-cell
        v-for="(m, i) in contract.orderDetail.materials"
        :key="i"
        :title="m.item_name"
        :label="`${m.part || ''} ${m.color || ''} ${m.unit || ''}`"
        :value="`订量 ${fmtQty(m.final_purchase ?? m.total_purchase ?? 0)}`"
      />
    </van-cell-group>

    <!-- 数量搭配(尺码矩阵,门户A2:加工厂按色/码/PO 生产)-->
    <van-cell-group v-if="matrixRows.length" inset>
      <template #title>
        数量搭配（色/码/PO）
        <button class="matrix-toggle" type="button" aria-controls="order-matrix" @click="fitMatrix = !fitMatrix">
          {{ fitMatrix ? '原始宽度' : '适应屏幕' }}
        </button>
      </template>
      <div id="order-matrix" ref="matrixRegion" class="matrix-scroll" :class="{ 'matrix-fit': fitMatrix }"
           :tabindex="fitMatrix ? undefined : 0" role="region"
           :aria-label="fitMatrix ? '订单数量明细，适应屏幕' : '订单数量明细，可横向滚动'">
        <table class="matrix-table">
          <thead>
            <tr>
              <template v-if="foldMatrix">
                <th>款号 / 颜色 / 尺码</th>
                <th v-if="matrixPos.length">PO 号 / 数量</th>
              </template>
              <template v-else>
                <th>款号</th><th>颜色</th><th>尺码</th>
                <th v-for="(po, pi) in matrixPos" :key="pi">{{ po.po_no || `PO${pi + 1}` }}</th>
              </template>
              <th class="total-header">合计</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(r, ri) in matrixRows" :key="ri">
              <template v-if="foldMatrix">
                <td>{{ r.style_no || '—' }}<br>{{ r.color || '—' }} / {{ r.size || '—' }}</td>
                <td v-if="matrixPos.length">
                  <div class="matrix-po" v-for="(po, pi) in matrixPos" :key="pi">
                    <span>{{ po.po_no || `PO${pi + 1}` }}</span><b>{{ r.qtys?.[pi] || 0 }}</b>
                  </div>
                </td>
              </template>
              <template v-else>
                <td>{{ r.style_no || '—' }}</td><td>{{ r.color || '—' }}</td><td>{{ r.size || '—' }}</td>
                <td v-for="(po, pi) in matrixPos" :key="pi">{{ r.qtys?.[pi] || 0 }}</td>
              </template>
              <td class="row-total">{{ (r.qtys ?? []).reduce((a: number, b: any) => a + (+b || 0), 0) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </van-cell-group>

    <!-- 发货批次（含业务审批状态；对账勾选数据源，设计稿 05 §B2/§C）-->
    <van-cell-group v-if="contract.shipments && contract.shipments.length" title="发货批次" inset>
      <van-cell
        v-for="(s, i) in contract.shipments"
        :key="s.id"
        :title="`第${i + 1}次 · ${s.ship_no || ''}`"
        :label="[
          `${(+s.qty)} 件/条`,
          s.express_company ? `${s.express_company} ${s.express_no || ''}` : '',
          s.ship_date,
          s.merge_no ? `合并组 ${s.merge_no}` : '',
          s.ship_address || '',
          (s.items ?? []).map((it: any) => `${it.item_name ?? '行'}×${+it.qty}`).join(' / '),
        ].filter(Boolean).join(' · ')"
      >
        <template #value>
          <div class="batch-value">
            <div class="material-amount">¥{{ (+s.amount || 0).toFixed(2) }}</div>
            <van-tag v-if="s.reconcile_id" type="primary" plain>已对账</van-tag>
            <van-tag v-else-if="s.approval_status === 'APPROVED'" type="success">已审批</van-tag>
            <!-- #211：驳回批次不是「待审批」，也不计入累计已发，标签里把口径说清楚 -->
            <van-tag v-else-if="s.approval_status === 'REJECTED'" type="danger">已驳回·不计入实发</van-tag>
            <van-tag v-else type="warning">待审批</van-tag>
            <van-button
              v-if="!s.reconcile_id && ['SHIPPING', 'RECONCILED'].includes(contract.portal_status)"
              size="mini" plain type="danger" style="margin-left:6px"
              @click.stop="doWithdrawBatch(s)"
            >撤回</van-button>
          </div>
        </template>
      </van-cell>
    </van-cell-group>

    <!-- 对账单回执（含退回批注,门户B3:供应商可见退回原因并重新发起）-->
    <van-cell-group v-if="contract.reconciliations && contract.reconciliations.length" title="对账单" inset>
      <template v-for="r in contract.reconciliations" :key="r.id">
        <van-cell :title="r.reconcile_no" :label="`金额 ¥${(+r.total_amount).toFixed(2)}${r.invoice_parts?.length ? ' · ' + r.invoice_parts.length + ' 张发票' : r.invoice_no ? ' · 发票 ' + r.invoice_no : ''}`">
          <template #value>
            <van-tag v-if="r.status === 'PAID'" type="success">已付款</van-tag>
            <van-tag v-else-if="r.status === 'CONFIRMED'" type="primary">已确认</van-tag>
            <van-tag v-else-if="r.status === 'PENDING'" type="warning">业务复核中</van-tag>
            <van-tag v-else-if="r.status === 'REVIEWED'" type="warning">审批中</van-tag>
            <van-tag v-else-if="r.status === 'DRAFT' && r.review_remark" type="danger">已退回</van-tag>
            <van-tag v-else plain>草稿</van-tag>
          </template>
        </van-cell>
        <template v-if="r.invoice_no && ['CONFIRMED', 'PAID'].includes(r.status)">
          <van-cell v-for="part in r.invoice_parts?.length ? r.invoice_parts : [r]" :key="part.invoice_no"
            :title="r.invoice_parts?.length ? part.invoice_no : '发票原件'"
            :label="r.invoice_parts?.length ? '票面金额 ' + money(part.invoice_amount) : undefined">
            <template #value>
              <span v-if="part.invoice_original_count || part.has_invoice_original">已上传{{ part.invoice_original_count ? ' ' + part.invoice_original_count + ' 份' : '' }}</span>
              <van-button v-else type="primary" plain size="small" @click="openInvoiceDialog({ id: r.id, reconcile_no: r.reconcile_no, invoice_no: part.invoice_no })">补传原件</van-button>
            </template>
          </van-cell>
        </template>
        <div v-if="r.status === 'DRAFT' && r.review_remark" class="reject-remark">
          退回原因：{{ r.review_remark }}。批次已释放，请修正后重新勾选发起对账。
        </div>
        <!-- #178：业务复核加的扣款，审批通过后才显示；金额已是扣完后的，开票按这个金额 -->
        <div v-if="r.deductions && r.deductions.length" class="deduction-list">
          <div v-for="(d, i) in r.deductions" :key="i">{{ d.amount < 0 ? '扣款' : '费用' }}：{{ d.reason }} {{ d.amount < 0 ? '−' : '＋' }}¥{{ Math.abs(d.amount).toFixed(2) }}</div>
        </div>
      </template>
    </van-cell-group>

    <!-- Stamp info (shown after stamping) -->
    <van-cell-group v-if="contract.stamped_at" title="盖章信息" inset>
      <van-cell title="盖章账号" :value="contract.stamped_by_supplier" />
      <van-cell title="盖章时间" :value="fmtLocalDateTime(contract.stamped_at)" />
      <van-cell title="盖章方式" :value="contract.stamp_mode === 'PAPER' ? '纸质盖章照片' : '电子章'" />
      <van-cell v-if="contract.stamp_mode !== 'PAPER' && contract.factory?.seal_url" title="本厂电子章">
        <template #value>
          <div class="stamped-seal-row">
            <img :src="contract.factory.seal_url" alt="本厂电子章" class="stamped-seal-thumb" />
            <span class="stamped-seal-tip">已自动贴入合同 PDF</span>
          </div>
        </template>
      </van-cell>
      <van-cell v-else-if="contract.stamp_mode !== 'PAPER'" title="本厂电子章" label="补传后打印合同 PDF 自动贴章">
        <template #value>
          <van-uploader :after-read="onFactorySealRead" accept="image/*" :max-count="1" :disabled="sealUploading">
            <span class="eseal-upload-btn">{{ sealUploading ? '上传中...' : '补传电子章' }}</span>
          </van-uploader>
        </template>
      </van-cell>
    </van-cell-group>

    <!-- Operation Logs -->
    <van-cell-group v-if="contract.logs && contract.logs.length" title="操作记录" inset>
      <van-cell
        v-for="log in contract.logs"
        :key="log.id"
        :title="logActionLabel(log.action)"
        :value="formatLogOperator(log.operator, log.operator_type)"
        :label="[fmtLocalDateTime(log.created_at), log.remark].filter(Boolean).join(' · ')"
      />
    </van-cell-group>

    <!-- Action Buttons -->
    <section id="contract-actions" class="action-area" aria-labelledby="action-heading">
      <h2 ref="actionHeading" id="action-heading" tabindex="-1">合同操作</h2>
      <div v-if="contract.portal_status === 'PUSHED'" class="terms-agree">
        <van-checkbox v-model="agreedTerms" shape="square" icon-size="18px">
          我已阅读并同意合同条款
        </van-checkbox>
        <!-- #236 本厂电子章：上传一次永久生效，后续点「确认盖章」自动贴入合同 PDF 落款 -->
        <div class="eseal-card">
          <div class="eseal-head">
            <span class="eseal-title">本厂电子章</span>
            <span class="eseal-badge" :class="contract.factory?.seal_url ? 'ready' : 'empty'">
              {{ contract.factory?.seal_url ? '已配置 · 自动贴入合同 PDF' : '未上传' }}
            </span>
          </div>
          <div v-if="contract.factory?.seal_url" class="eseal-body">
            <img :src="contract.factory.seal_url" alt="本厂电子章" class="eseal-thumb" />
            <div class="eseal-meta">
              <div class="eseal-desc">点下方「确认盖章」后将自动贴入合同 PDF 落款，无需每次重传。</div>
              <van-uploader :after-read="onFactorySealRead" accept="image/*" :max-count="1" :disabled="sealUploading">
                <span class="eseal-upload-btn">{{ sealUploading ? '上传中...' : '更换电子章' }}</span>
              </van-uploader>
            </div>
          </div>
          <div v-else class="eseal-body">
            <van-uploader :after-read="onFactorySealRead" accept="image/*" :max-count="1" :disabled="sealUploading">
              <span class="eseal-upload-btn primary">{{ sealUploading ? '上传中...' : '上传本厂电子章' }}</span>
            </van-uploader>
            <div class="eseal-desc">上传一次即可，支持透明 PNG 或白底红章图，后续所有合同点盖章自动生成带章 PDF。</div>
          </div>
        </div>
        <!-- 纸质盖章照片(A3):上传则按纸质盖章留痕;不传则电子章(PDF 落款自动贴章) -->
        <div class="paper-stamp">
          <span class="upload-label">纸质盖章照片（选填，不传则按上方电子章自动生成）</span>
          <van-uploader
            v-model="stampPaperFiles"
            :after-read="onStampPaperRead"
            :max-count="1"
            accept="image/*"
            upload-text="盖章页照片"
            @delete="stampPaperUrl = ''"
          />
        </div>
      </div>
      <van-button
        v-if="contract.portal_status === 'PUSHED'"
        type="primary"
        block
        round
        size="large"
        :disabled="!agreedTerms"
        :loading="actioning"
        @click="doStamp"
      >
        确认盖章
      </van-button>

      <van-button
        v-if="['STAMPED', 'SHIPPING'].includes(contract.portal_status)"
        type="success"
        block
        round
        size="large"
        :loading="actioning"
        @click="showShipDialog = true"
      >
        {{ contract.portal_status === 'STAMPED' ? '确认出货' : '继续发货（累计 ' + fmtQty(contract.shipped_qty || 0) + '）' }}
      </van-button>

      <!-- 我要对账（设计稿 05 §C：至少一条发货被业务审批通过后可点）-->
      <van-button
        v-if="contract.portal_status === 'SHIPPING'"
        type="primary"
        block
        round
        size="large"
        :disabled="!reconcilableBatches.length"
        @click="openReconcileDialog"
      >
        我要对账{{ reconcilableBatches.length ? '' : '（待发货审批）' }}
      </van-button>

      <van-button
        v-if="contract.portal_status === 'RECONCILED'"
        type="primary"
        block
        round
        size="large"
        @click="openInvoiceDialog()"
      >
        上传发票
      </van-button>

      <!-- 发货完成（门户C3）：宣布后开票即闭环「已完成」;未宣布则开票后可继续发后续批次 -->
      <van-button
        v-if="['SHIPPING', 'RECONCILED'].includes(contract.portal_status) && !contract.ship_done_at"
        type="warning"
        plain
        block
        round
        size="large"
        :loading="actioning"
        @click="doShipDone"
      >
        发货完成（本合同不再发货）
      </van-button>
      <div v-if="contract.ship_done_at" class="await-hint">已宣布发货完成（{{ fmtLocalDate(contract.ship_done_at) }}），开票后本合同将标记「已完成」</div>
      <div v-if="contract.portal_status === 'SHIPPING'" class="await-hint">可分批继续发货；发货经业务审批后可勾选对账，对账通过后解锁开票</div>
      <div class="document-tools">
        <van-button plain icon="printer" @click="doPrint">打印合同 / 存 PDF</van-button>
        <van-button plain icon="down" @click="doExportExcel">导出 Excel</van-button>
      </div>
    </section>

    <!-- 我要对账 Dialog：勾选已审批批次 → 自动算 → 推业务审批（设计稿 05 §C）-->
    <van-dialog
      v-model:show="showReconcileDialog"
      title="我要对账"
      show-cancel-button
      confirm-button-text="确认对账 · 推业务审批"
      :confirm-button-disabled="reconcileSubmitting"
      :before-close="handleReconcileClose"
    >
      <div class="invoice-form">
        <div class="rec-hint">勾选要对账的发货批次（仅可选已审批且未对账批次）</div>
        <van-checkbox-group v-model="selectedBatchIds">
          <van-cell
            v-for="(s, i) in contract.shipments"
            :key="s.id"
            :clickable="s.approval_status === 'APPROVED' && !s.reconcile_id"
            @click="toggleBatch(s)"
          >
            <template #title>
              <van-checkbox
                :name="s.id"
                shape="square"
                icon-size="16px"
                :disabled="s.approval_status !== 'APPROVED' || !!s.reconcile_id"
                @click.stop
              >
                第{{ i + 1 }}次 {{ (+s.qty) }}{{ s.reconcile_id ? '（已对账）' : s.approval_status === 'REJECTED' ? '（已驳回，不计入实发）' : (s.approval_status !== 'APPROVED' ? '（待审批）' : '') }}
              </van-checkbox>
            </template>
            <template #value>¥{{ (+s.amount || 0).toFixed(2) }}</template>
          </van-cell>
        </van-checkbox-group>
        <van-cell title="对账单（自动生成）" label="合同单价 × 已发数量">
          <template #value>
            <span class="amount-value">¥{{ selectedTotal.toFixed(2) }}</span>
          </template>
        </van-cell>
        <div class="rec-hint">系统按合同单价与发货数量自动计算，确认后推送业务复核。</div>
      </div>
    </van-dialog>

    <!-- Shipping Dialog（批次累计 + 超发确认）-->
    <van-dialog
      v-model:show="showShipDialog"
      title="确认出货"
      show-cancel-button
      :confirm-button-disabled="shipSubmitting"
      :before-close="handleShipClose"
    >
      <div class="invoice-form">
        <van-field
          v-model="shipForm.ship_address" label="收货地址" placeholder="默认合同发货地址,可临时改"
          type="textarea" rows="1" autosize
        />
        <van-cell title="累计已发" :value="fmtQty(contract.shipped_qty || 0)" />
        <van-cell v-if="(contract.materials ?? []).length > 1" title="按物料行填写实发数" center>
          <template #right-icon><van-switch v-model="shipByLine" size="20" /></template>
        </van-cell>
        <template v-if="shipByLine">
          <div v-for="m in contract.materials" :key="m.id" class="ship-line">
            <span class="line-name">{{ m.item_name }}<span class="line-sub">（合同量 {{ +m.qty }}）</span></span>
            <van-field
              v-model="shipLineQty[m.id]" type="number" placeholder="实发数"
              class="line-input"
            />
          </div>
          <van-cell title="本次合计" :value="String(lineTotal)" />
        </template>
        <van-field v-else v-model="shipForm.qty" label="本次实发" type="number" placeholder="本次发货数量（必填）" required />
        <van-field v-model="shipForm.express_company" label="快递公司" placeholder="必填" required />
        <van-field v-model="shipForm.express_no" label="快递单号" placeholder="必填" required />
        <div class="invoice-upload">
          <span class="upload-label">附件（装箱单/货物照片）</span>
          <van-uploader
            v-model="shipFiles"
            :after-read="onShipAttachRead"
            :max-count="1"
            accept="image/*,.pdf"
            upload-text="装箱单/照片"
            @delete="shipForm.attach_url = ''"
          />
        </div>
        <van-field v-model="shipForm.remark" label="备注" placeholder="可选" />
      </div>
    </van-dialog>

    <!-- Invoice Upload Dialog -->
    <van-dialog
      v-model:show="showInvoiceDialog"
      :title="originalTarget ? '补传发票原件' : '上传发票信息'"
      :confirm-button-disabled="invoiceSubmitting || (originalTarget ? !!invoiceHint || !invoiceUrl : invoiceRows.some(row => !!row.hint))"
      show-cancel-button
      :before-close="handleInvoiceClose"
    >
      <div class="invoice-form">
        <van-cell v-if="originalTarget" :title="originalTarget.invoice_no" :label="originalTarget.reconcile_no" />
        <template v-else>
          <!-- #232/#233：同一合同有多张已确认待开票对账单时，可直接勾选合并开 1 张发票或逐张开票 -->
          <div v-if="pendingReconciliations.length > 1" class="invoice-rec-picker">
            <div class="rec-picker-title">勾选本次开票的对账单（可多选合并开一张发票）</div>
            <label v-for="r in pendingReconciliations" :key="r.id" class="rec-picker-row">
              <input
                type="checkbox"
                :checked="selectedInvoiceRecIds.includes(Number(r.id))"
                :disabled="invoiceSubmitting"
                @change="toggleInvoiceRec(Number(r.id))"
              />
              <span class="rec-picker-no">{{ r.reconcile_no }}</span>
              <span class="rec-picker-amt">¥{{ Number(r.total_amount).toFixed(2) }}</span>
            </label>
          </div>
          <div v-if="!isMultiRecMerge" class="invoice-tools">
            <van-uploader multiple accept="image/*,.pdf" result-type="file" :after-read="addInvoiceFiles" :disabled="invoiceSubmitting">
              <van-button plain size="small" type="primary" icon="photograph" :disabled="invoiceSubmitting">批量选择发票原件</van-button>
            </van-uploader>
            <span>每份文件对应一张发票。同一票号的其他页可在该票下添加。</span>
          </div>
          <div v-else class="invoice-tools">
            <span>已选 {{ selectedInvoiceRecIds.length }} 张对账单，将合并登记为一张发票；若需拆多张发票请只勾选 1 张对账单。</span>
          </div>
          <section v-for="(row, index) in invoiceRows" :key="row.key" class="invoice-entry">
            <header><strong>{{ isMultiRecMerge ? '合并发票信息' : `第 ${index + 1} 张发票` }}</strong>
              <van-button v-if="!isMultiRecMerge && invoiceRows.length > 1" plain size="mini" :disabled="invoiceSubmitting" @click="invoiceRows.splice(index, 1)">移除</van-button>
            </header>
            <van-field v-model="row.invoice_no" label="发票号" placeholder="请输入发票号（必填）" maxlength="100" required :disabled="invoiceSubmitting" />
            <van-field v-model="row.invoice_amount" label="票面金额" type="number" placeholder="请输入发票金额（必填）" required :disabled="invoiceSubmitting" />
            <div class="invoice-upload">
              <span class="upload-label">本票附件</span>
              <van-uploader v-model="row.files" :after-read="row.upload" multiple accept="image/*,.pdf" result-type="file" upload-text="照片/PDF" :disabled="invoiceSubmitting" />
              <span v-if="row.hint" role="status">{{ row.hint }}</span>
            </div>
          </section>
          <van-button v-if="!isMultiRecMerge" block plain type="primary" size="small" :disabled="invoiceSubmitting" @click="invoiceRows.push(newInvoiceRow())">添加一张发票</van-button>
          <div class="invoice-totals" role="status">
            <b>发票合计 {{ money(invoiceTotal) }}</b>
            <span v-if="invoiceDue != null">对账金额 {{ money(invoiceDue) }} · 差额 {{ money(invoiceDue - invoiceTotal) }}</span>
          </div>
          <van-field v-model="invoiceRemark" label="备注" placeholder="可选备注" :disabled="invoiceSubmitting" />
          <div class="invoice-merge-tip">一张发票涉及多份合同，请从合同列表选择「合并开票（一张发票）」。</div>
        </template>
        <div v-if="originalTarget" class="invoice-upload">
          <span class="upload-label">发票附件（可多选，也可分次添加）</span>
          <van-uploader
            v-model="invoiceFiles"
            :after-read="onInvoiceRead"
            :disabled="invoiceSubmitting"
            multiple
            accept="image/*,.pdf"
            upload-text="发票照片/PDF"
            result-type="file"
          />
          <span v-if="invoiceHint" role="status">{{ invoiceHint }}</span>
        </div>
      </div>
    </van-dialog>
  </div>

  <div v-else class="loading-state">
    <div v-if="loadingDetail" class="detail-skeleton" aria-busy="true">
      <div class="sk-box">
        <div class="sk-line sk-title"></div>
        <div class="sk-line sk-body"></div>
        <div class="sk-line sk-body"></div>
        <div class="sk-line sk-short"></div>
      </div>
      <div class="sk-box">
        <div class="sk-line sk-title"></div>
        <div class="sk-line sk-body"></div>
        <div class="sk-line sk-short"></div>
      </div>
    </div>
    <div v-else-if="loadError" class="load-error">
      <p>{{ loadError }}</p>
      <van-button size="small" type="primary" plain round @click="load">重新加载</van-button>
    </div>
  </div>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, computed, onMounted, watch, getCurrentInstance } from 'vue';
import { useRoute } from 'vue-router';
import { showConfirmDialog, showSuccessToast, showToast } from 'vant';
import { portalContractApi, portalProfileApi } from '../api/contract';
import { uploadApi } from '../api/upload';
import { useInvoiceOriginal, type InvoiceFile } from '../utils/invoiceOriginal';
import { fmtLocalDate, fmtLocalDateTime, fmtQty, fmtRatio, fmtUnitPrice, logActionLabel, formatLogOperator } from '../utils/format';
import { printContract } from '../utils/contractPrint';
import { exportPortalContractExcel } from '../utils/contractExcel';

const route = useRoute();
const actionHeading = ref<HTMLElement>();
function jumpToActions() {
  actionHeading.value?.focus({ preventScroll: true });
  actionHeading.value?.scrollIntoView({ block: 'start' });
}
const contract = ref<any>({});
const loadingDetail = ref(true);
const loadError = ref(''); // 详情加载失败文案(L29)
const actioning = ref(false);
const agreedTerms = ref(false); // 盖章前须勾选「已阅读并同意合同条款」
const showShipDialog = ref(false);
const shipSubmitting = ref(false); // 防连点：发货提交期间拦截重复确认(M12)
const shipForm = ref({ qty: '', remark: '', express_company: '', express_no: '', attach_url: '', ship_address: '' });
// 逐物料行实发数(P3#30)
const shipByLine = ref(false);
const shipLineQty = ref<Record<number, string>>({});
const lineTotal = computed(() =>
  Object.values(shipLineQty.value).reduce((s: number, v: any) => s + (Number(v) || 0), 0));
const shipFiles = ref<any[]>([]);
// 我要对账（设计稿 05 §C）
const showReconcileDialog = ref(false);
const reconcileSubmitting = ref(false); // 防连点：对账提交期间拦截重复确认(M12)
const selectedBatchIds = ref<number[]>([]);
const reconcilableBatches = computed(() =>
  (contract.value.shipments ?? []).filter((s: any) => s.approval_status === 'APPROVED' && !s.reconcile_id));
// #211 口径与 PC 端「累计实发」一致：已驳回批次不计入对账金额。
// 当前勾选入口本来就只放行 APPROVED 批次（toggleBatch / reconcilableBatches），这里再兜一道，
// 防止以后有人把勾选放开、或旧草稿里残留了驳回批次 id 时把金额算重。
const selectedTotal = computed(() =>
  (contract.value.shipments ?? [])
    .filter((s: any) => selectedBatchIds.value.includes(s.id) && s.approval_status !== 'REJECTED')
    .reduce((sum: number, s: any) => sum + (+s.amount || 0), 0));
function toggleBatch(s: any) {
  if (s.approval_status !== 'APPROVED' || s.reconcile_id) return;
  const idx = selectedBatchIds.value.indexOf(s.id);
  if (idx >= 0) selectedBatchIds.value.splice(idx, 1);
  else selectedBatchIds.value.push(s.id);
}
function openReconcileDialog() {
  selectedBatchIds.value = reconcilableBatches.value.map((s: any) => s.id); // 默认全选可对账批次
  showReconcileDialog.value = true;
}
async function handleReconcileClose(action: string) {
  if (action === 'cancel') return true;
  if (reconcileSubmitting.value) return false; // 提交中连点无效，防重复对账单(M12)
  if (!selectedBatchIds.value.length) {
    showConfirmDialog({ title: '提示', message: '请至少勾选 1 个发货批次', showCancelButton: false });
    return false;
  }
  reconcileSubmitting.value = true;
  try {
    const res = await portalContractApi.createReconcile(contract.value.id, selectedBatchIds.value);
    const rec = (res as any).data ?? res;
    showSuccessToast(`对账单 ${rec.reconcile_no ?? ''} 已推业务审批`);
    selectedBatchIds.value = [];
    await load();
    return true;
  } catch {
    return false;
  } finally {
    reconcileSubmitting.value = false;
  }
}
// 发货附件上传（装箱单/货物照片）
async function onShipAttachRead(item: any) {
  const f = Array.isArray(item) ? item[0] : item;
  f.status = 'uploading'; f.message = '上传中...';
  try {
    const res = await uploadApi.upload(f.file, { sensitive: true });
    shipForm.value.attach_url = ((res as any).data ?? res).url;
    f.status = 'done'; f.message = '';
  } catch {
    f.status = 'failed'; f.message = '上传失败'; shipForm.value.attach_url = '';
  }
}
const showInvoiceDialog = ref(false);
const invoiceRemark = ref('');
const selectedInvoiceRecIds = ref<number[]>([]);
const pendingReconciliations = computed(() =>
  (contract.value?.reconciliations ?? []).filter((r: any) => ['CONFIRMED', 'PAID'].includes(r.status) && !r.invoice_no),
);
const isMultiRecMerge = computed(() => pendingReconciliations.value.length > 1 && selectedInvoiceRecIds.value.length > 1);
let invoiceRowId = 0;
function newInvoiceRow() {
  return reactive({ key: ++invoiceRowId, invoice_no: '', invoice_amount: '',
    ...useInvoiceOriginal(() => Number(contract.value.company_id)) });
}
const invoiceRows = ref<ReturnType<typeof newInvoiceRow>[]>([]);
const invoiceTotal = computed(() => invoiceRows.value.reduce((sum, row) =>
  sum + Math.round((Number(row.invoice_amount) || 0) * 10000), 0) / 10000);
const invoiceDue = computed(() => {
  const pending = pendingReconciliations.value;
  if (!pending.length) return null;
  if (pending.length === 1) return Number(pending[0].total_amount);
  const picked = pending.filter((r: any) => selectedInvoiceRecIds.value.includes(Number(r.id)));
  if (!picked.length) return null;
  return picked.reduce((sum: number, r: any) => sum + Math.round((Number(r.total_amount) || 0) * 10000), 0) / 10000;
});
function toggleInvoiceRec(id: number) {
  const idx = selectedInvoiceRecIds.value.indexOf(id);
  if (idx >= 0) selectedInvoiceRecIds.value.splice(idx, 1);
  else selectedInvoiceRecIds.value.push(id);
  if (selectedInvoiceRecIds.value.length > 1 && invoiceRows.value.length > 1) {
    invoiceRows.value = [invoiceRows.value[0]];
  }
  if (invoiceRows.value.length === 1 && invoiceDue.value != null) {
    invoiceRows.value[0].invoice_amount = invoiceDue.value.toFixed(2);
  }
}
const money = (n: number) => Number(n).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
async function addInvoiceFiles(selection: InvoiceFile | InvoiceFile[]) {
  if (invoiceSubmitting.value) return;
  const files = Array.isArray(selection) ? selection : [selection];
  if (files.length > 1 && invoiceRows.value.length === 1 && !invoiceRows.value[0].invoice_no && !invoiceRows.value[0].files.length) {
    invoiceRows.value[0].invoice_amount = '';
  }
  const batch = files.map(file => {
    let row = invoiceRows.value.find(r => !r.invoice_no && !r.files.length && (files.length === 1 || !r.invoice_amount));
    if (!row) { row = newInvoiceRow(); invoiceRows.value.push(row); }
    file.company = Number(contract.value.company_id);
    file.status = 'uploading';
    file.message = '等待上传';
    row.files = [file];
    return { row, file };
  });
  for (const { row, file } of batch) {
    if (invoiceRows.value.includes(row)) await row.upload(file);
  }
}
const originalTarget = ref<{ id: number; invoice_no: string; reconcile_no: string }>();
const invoiceSubmitting = ref(false);
const { files: invoiceFiles, url: invoiceUrl, hint: invoiceHint, upload: onInvoiceRead } =
  useInvoiceOriginal(() => Number(contract.value?.company_id));

function openInvoiceDialog(target?: typeof originalTarget.value) {
  originalTarget.value = target;
  invoiceRemark.value = '';
  selectedInvoiceRecIds.value = target ? [] : pendingReconciliations.value.map((r: any) => Number(r.id));
  const row = newInvoiceRow();
  if (!target && pendingReconciliations.value.length >= 1 && invoiceDue.value != null) {
    row.invoice_amount = invoiceDue.value.toFixed(2);
  }
  invoiceRows.value = target ? [] : [row];
  invoiceFiles.value = [];
  showInvoiceDialog.value = true;
}

const router = (getCurrentInstance()?.appContext.config.globalProperties as { $router?: any } | undefined)?.$router ?? null;
function goBack() {
  if (window.history.state?.back && router?.back) router.back();
  else if (router?.replace) void router.replace('/portal/contracts');
}

const currentStep = computed(() => {
  // COMPLETED 映射为全部步骤完成(active=步数)，不再回退到第一步(L27)
  const map: Record<string, number> = { PUSHED: 0, STAMPED: 1, SHIPPING: 2, RECONCILED: 3, COMPLETED: 4 };
  return map[contract.value.portal_status] ?? 0;
});

function typeLabel(t: string) {
  return ({ MATERIAL: '材料合同', PROCESS: '加工合同', SUPPLEMENT: '补料合同' } as Record<string, string>)[t] ?? t;
}

// 门户状态标签（设计稿：待盖章/待发货/待对账/待开票/已完成）
function portalStatusLabel(s: string) {
  return ({ PUSHED: '待盖章', STAMPED: '待发货', SHIPPING: '待对账', RECONCILED: '待开票', COMPLETED: '已完成' } as Record<string, string>)[s] ?? s;
}

const appliedRevisions = computed<any[]>(() => Array.isArray(contract.value?.revisions) ? contract.value.revisions : []);
const latestRevision = computed<any | null>(() => appliedRevisions.value[0] ?? null);
function formatRevAmount(v: unknown): string {
  const n = Number(v);
  return Number.isFinite(n) ? `${contract.value?.currency || 'CNY'} ${n.toFixed(2)}` : '—';
}
const latestRevisionNotice = computed(() => {
  const rev = latestRevision.value;
  if (!rev) return '';
  const dt = rev.reviewed_at ? String(rev.reviewed_at).slice(0, 10) : '';
  const reasonPart = rev.reason ? `，原因：${rev.reason}` : '';
  return `合同明细/单价已变更${dt ? `（${dt}）` : ''}：原总额 ${formatRevAmount(rev.old_total)} → 现总额 ${formatRevAmount(rev.new_total)}${reasonPart}。请按最新明细核对发货与对账。`;
});
function formatPortalRevisionLabel(rev: any): string {
  const parts: string[] = [];
  if (rev.reason) parts.push(`原因：${rev.reason}`);
  const diff = rev.diff;
  if (diff) {
    const lineNotes: string[] = [];
    for (const ch of diff.changed ?? []) {
      const c = Array.isArray(ch.changes) ? ch.changes.join('、') : '已调整';
      lineNotes.push(`${ch.item_name}（${c}）`);
    }
    for (const ad of diff.added ?? []) lineNotes.push(`新增 ${ad.item_name}`);
    for (const rm of diff.removed ?? []) lineNotes.push(`删除 ${rm.item_name}`);
    if (lineNotes.length) parts.push(lineNotes.join('；'));
  }
  if (Array.isArray(rev.synced_shipments) && rev.synced_shipments.length) {
    parts.push(`同步重算未对账批次：${rev.synced_shipments.map((s: any) => s.ship_no || `#${s.shipment_id}`).join('、')}`);
  }
  return parts.join(' ｜ ');
}

// 打开订单附件（纸板/尺寸表/填充量，取第一个 URL）
function openAtt(urls: string) {
  const first = (urls || '').split(',')[0];
  if (first) window.open(first, '_blank');
}

// 打印合同：A4 版式新窗口 + 浏览器打印（电脑登录直出纸质件；数据=详情接口返回的合同+本厂+本司主体）
function doPrint() {
  try {
    printContract(contract.value, contract.value.factory, contract.value.company);
  } catch (e: any) {
    showConfirmDialog({ title: '提示', message: e?.message ?? '无法打开打印窗口', showCancelButton: false });
  }
}

// 导出 Excel（反馈 #52）：字段走白名单，见 utils/contractExcel.ts 顶部说明——
// 详情接口返回的是整个合同实体（含担保人身份证/盖章快照/内部审批字段），不能整包落表。
function doExportExcel() {
  try {
    exportPortalContractExcel(contract.value);
  } catch (e: any) {
    showConfirmDialog({ title: '导出失败', message: e?.message ?? '请稍后重试', showCancelButton: false });
  }
}

async function load() {
  loadingDetail.value = true;
  loadError.value = '';
  try {
    const res = await portalContractApi.get(Number(route.params.id));
    contract.value = (res as any).data ?? res;
  } catch (e: any) {
    // 加载失败（如越权 404）展示错误态 + 重试入口，不再全白(L29)
    loadError.value = e?.response?.data?.msg ?? e?.message ?? '合同加载失败，请稍后重试';
  } finally {
    loadingDetail.value = false;
  }
}

// 纸质盖章照片上传(A3)
// 发货弹窗打开时预填收货地址(P3#31:默认带合同发货地址,可临时改)
watch(showShipDialog, (v) => {
  if (v) {
    shipForm.value.ship_address = contract.value?.ship_to_address ?? '';
    shipByLine.value = false;
    shipLineQty.value = {};
  }
});

// 数量搭配矩阵(门户A2):orderDetail.size_matrix {pos,rows}
const matrixPos = computed(() => (contract.value?.orderDetail?.size_matrix?.pos ?? []) as any[]);
const matrixRows = computed(() => (contract.value?.orderDetail?.size_matrix?.rows ?? []) as any[]);
const fitMatrix = ref(true);
const matrixRegion = ref<HTMLElement>();
const matrixWidth = ref(0);
// 款号、颜色、尺码与合计约需 300px。余宽不足时按行列出各 PO，保留对应数量。
const foldMatrix = computed(() => fitMatrix.value && matrixWidth.value < 300 + matrixPos.value.length * 90);
watch(matrixRegion, (region, _, onCleanup) => {
  if (!region || typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver(([entry]) => { matrixWidth.value = entry.contentRect.width; });
  observer.observe(region);
  onCleanup(() => observer.disconnect());
});

const stampPaperFiles = ref<any[]>([]);
const stampPaperUrl = ref('');
const sealUploading = ref(false);
async function onFactorySealRead(item: any) {
  const f = Array.isArray(item) ? item[0] : item;
  if (!f?.file) return;
  sealUploading.value = true;
  try {
    const up = await uploadApi.uploadSeal(f.file);
    const url = ((up as any).data ?? up).url;
    const saved = await portalProfileApi.updateSeal(url);
    const finalUrl = ((saved as any).data ?? saved).seal_url ?? url;
    contract.value = {
      ...contract.value,
      factory: { ...(contract.value.factory ?? {}), seal_url: finalUrl },
    };
    showSuccessToast('本厂电子章已保存，点确认盖章即可自动贴章');
  } catch {
    showToast('电子章上传失败，请重试');
  } finally {
    sealUploading.value = false;
  }
}

async function onStampPaperRead(item: any) {
  const f = Array.isArray(item) ? item[0] : item;
  f.status = 'uploading';
  try {
    const res = await uploadApi.upload(f.file);
    stampPaperUrl.value = ((res as any).data ?? res).url;
    f.status = 'done';
  } catch {
    f.status = 'failed'; f.message = '上传失败'; stampPaperUrl.value = '';
  }
}

async function doStamp() {
  if (!agreedTerms.value) {
    showConfirmDialog({ title: '提示', message: '请先勾选「我已阅读并同意合同条款」后再盖章', showCancelButton: false });
    return;
  }
  try {
    const hasSeal = !!contract.value?.factory?.seal_url;
    await showConfirmDialog({
      title: '确认盖章',
      message: stampPaperUrl.value
        ? '将以「纸质盖章照片」留痕完成签约，盖章后合同材料明细将被锁定，确认？'
        : hasSeal
          ? '将使用已保存的本厂电子章完成签约（自动贴入合同 PDF 落款），盖章后合同材料明细将被锁定，确认盖章？'
          : '盖章即视为同意合同条款（当前尚未上传电子章图片，可随时补传后自动贴入合同 PDF 落款），盖章后合同材料明细将被锁定，确认盖章？',
    });
  } catch { return; } // 点取消静默返回，避免 unhandled rejection(L32)
  actioning.value = true;
  try {
    const res = await portalContractApi.stamp(contract.value.id, agreedTerms.value, stampPaperUrl.value || undefined);
    contract.value = { ...contract.value, ...((res as any).data ?? res) };
    showSuccessToast('盖章成功');
    await load();
  } finally {
    actioning.value = false;
  }
}

async function handleShipClose(action: string) {
  if (action === 'cancel') return true;
  if (shipSubmitting.value) return false; // 提交中连点无效，防重复发货批次(M12)
  // 数量/物流必填（总览走查P1#16）;逐物料行模式数量=Σ行(P3#30)
  const items = shipByLine.value
    ? Object.entries(shipLineQty.value)
        .filter(([, v]) => Number(v) > 0)
        .map(([mid, v]) => ({ material_id: Number(mid), qty: Number(v) }))
    : [];
  if (shipByLine.value ? !items.length : !(Number(shipForm.value.qty) > 0)) {
    showConfirmDialog({ title: '提示', message: shipByLine.value ? '请至少为一行物料填写实发数' : '请填写本次实发数量', showCancelButton: false });
    return false;
  }
  if (!shipForm.value.express_company.trim() || !shipForm.value.express_no.trim()) {
    showConfirmDialog({ title: '提示', message: '请填写物流信息（快递公司与单号）', showCancelButton: false });
    return false;
  }
  const payload = {
    qty: !shipByLine.value && shipForm.value.qty ? Number(shipForm.value.qty) : undefined,
    items: items.length ? items : undefined,
    remark: shipForm.value.remark || undefined,
    express_company: shipForm.value.express_company,
    express_no: shipForm.value.express_no,
    attach_url: shipForm.value.attach_url || undefined,
    ship_address: shipForm.value.ship_address?.trim() || undefined,
  };
  shipSubmitting.value = true;
  try {
    await portalContractApi.confirmShip(contract.value.id, payload);
    showSuccessToast('已确认出货');
    shipForm.value = { qty: '', remark: '', express_company: '', express_no: '', attach_url: '', ship_address: '' }; shipFiles.value = []; shipLineQty.value = {}; shipByLine.value = false;
    await load();
    return true;
  } catch {
    // 后端已不再抛「超过合同量」错误（超发直接放行），失败仅保持弹窗打开，错误文案由拦截器 toast(L31)
    return false;
  } finally {
    shipSubmitting.value = false;
  }
}

// 发货完成（门户C3）：宣布后开票即闭环「已完成」
async function doShipDone() {
  try {
    await showConfirmDialog({
      title: '发货完成',
      message: '确认本合同发货已全部完成？宣布后不可继续发货，开票后合同将标记「已完成」。',
    });
  } catch { return; }
  actioning.value = true;
  try {
    await portalContractApi.shipDone(contract.value.id);
    showSuccessToast('已宣布发货完成');
    await load();
  } catch (e: any) {
    showConfirmDialog({ title: '操作失败', message: e?.response?.data?.msg ?? '请稍后重试', showCancelButton: false });
  } finally { actioning.value = false; }
}

// 撤回发货批次（门户B3）：未被对账占用前可撤,累计发货量回退
async function doWithdrawBatch(batch: any) {
  try {
    await showConfirmDialog({
      title: '撤回发货批次',
      message: `确认撤回 ${batch.ship_no || '该批次'}（数量 ${+batch.qty}）？撤回后累计发货量同步回退。`,
    });
  } catch { return; }
  try {
    await portalContractApi.withdrawShipment(contract.value.id, batch.id);
    showSuccessToast('批次已撤回');
    await load();
  } catch (e: any) {
    // 透出后端业务错误文案（如 COMPLETED 合同禁止撤回）(L33)
    showConfirmDialog({ title: '撤回失败', message: e?.response?.data?.msg ?? e?.message ?? '请稍后重试', showCancelButton: false });
  }
}

async function handleInvoiceClose(action: string) {
  if (invoiceSubmitting.value) return false;
  if (action === 'cancel') return true;
  if (originalTarget.value ? (invoiceHint.value || !invoiceUrl.value) : invoiceRows.value.some(row => row.hint)) return false;
  const invoices = invoiceRows.value.map(row => ({
    invoice_no: row.invoice_no.trim(), invoice_amount: Number(row.invoice_amount), invoice_url: row.url || undefined,
  }));
  if (!originalTarget.value) {
    if (pendingReconciliations.value.length > 1 && !selectedInvoiceRecIds.value.length) {
      showConfirmDialog({ title: '请核对发票', message: '请至少勾选 1 张待开票对账单', showCancelButton: false });
      return false;
    }
    const index = invoices.findIndex(row => !row.invoice_no || !(row.invoice_amount > 0));
    let message = index >= 0 ? `请填写第 ${index + 1} 张发票的票号和金额` : '';
    if (!message && new Set(invoices.map(row => row.invoice_no.toLowerCase())).size !== invoices.length) message = '发票号重复，请逐张核对';
    if (!message && invoiceDue.value != null && Math.abs(Math.round((invoiceTotal.value - invoiceDue.value) * 10000)) > 100) {
      message = `发票合计 ${money(invoiceTotal.value)}，对账金额 ${money(invoiceDue.value)}，请核对后提交`;
    }
    if (message) { showConfirmDialog({ title: '请核对发票', message, showCancelButton: false }); return false; }
  }
  invoiceSubmitting.value = true;
  try {
    if (originalTarget.value) {
      await portalContractApi.supplementInvoice(contract.value.id, originalTarget.value.id, originalTarget.value.invoice_no, invoiceUrl.value);
      showSuccessToast('发票原件已补传');
    } else if (isMultiRecMerge.value) {
      await portalContractApi.mergeInvoice({
        reconcile_ids: selectedInvoiceRecIds.value.map(Number),
        invoice_no: invoices[0].invoice_no,
        invoice_amount: invoices[0].invoice_amount,
        invoice_url: invoices[0].invoice_url,
        remark: invoiceRemark.value || undefined,
      });
      showSuccessToast(`已合并提交发票（${selectedInvoiceRecIds.value.length} 张对账单）`);
    } else {
      await portalContractApi.uploadInvoice(contract.value.id, {
        ...(pendingReconciliations.value.length > 1 ? { reconcile_id: selectedInvoiceRecIds.value[0] } : {}),
        invoices, remark: invoiceRemark.value || undefined,
      });
      showSuccessToast('发票信息已提交');
    }
    await load();
    return true;
  } catch {
    return false;
  } finally {
    invoiceSubmitting.value = false;
  }
}

onMounted(load);
watch(() => route.params.id, (next, prev) => {
  if (next && next !== prev) void load();
});
</script>

<style scoped>
.invoice-tools, .invoice-totals { display: grid; gap: 5px; padding: 8px 12px; }
.invoice-rec-picker { padding: 8px 12px; margin-bottom: 6px; border: 1px solid #dce5e0; border-radius: 8px; background: #f8fbf9; display: grid; gap: 6px; }
.rec-picker-title { font-size: 12px; font-weight: 600; color: #23343A; }
.rec-picker-row { display: flex; align-items: center; gap: 8px; font-size: 13px; color: #323233; cursor: pointer; }
.rec-picker-no { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rec-picker-amt { font-weight: 600; color: #D17A40; font-variant-numeric: tabular-nums; }
.invoice-tools span, .invoice-totals span { font-size: 12px; color: #565f5b; }
.invoice-entry { border: 1px solid #dce5e0; border-radius: 8px; margin: 8px 0; overflow: hidden; }
.invoice-entry header { padding: 6px 12px; display: flex; align-items: center; justify-content: space-between; background: #eff5f2; }
.invoice-merge-tip { margin: 6px 16px 2px; font-size: 12px; line-height: 1.6; color: #b26a00; }
.contract-detail-shell { background: #FBF8F2; min-height: 100dvh; }
.contract-detail {
  background: #FBF8F2;
  padding-bottom: calc(28px + env(safe-area-inset-bottom, 0px));
}
.detail-skeleton { width: 100%; padding: 12px; display: grid; gap: 12px; }
.sk-box { background: #fff; border-radius: 12px; padding: 16px; display: grid; gap: 10px; }
.sk-line { height: 12px; border-radius: 6px; background: linear-gradient(90deg, #f2ede3 25%, #ebe4d6 50%, #f2ede3 75%); background-size: 200% 100%; animation: sk-pulse 1.4s ease-in-out infinite; }
.sk-title { width: 48%; height: 15px; }
.sk-body { width: 90%; }
.sk-short { width: 62%; }
@keyframes sk-pulse { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }
@media (prefers-reduced-motion: reduce) { .sk-line { animation: none; } }
.detail-nav { position: sticky; top: 0; z-index: 2; }
.nav-action { display: inline-flex; align-items: center; gap: 4px; min-height: 44px; padding: 0; border: 0; color: #fff; background: transparent; font: inherit; cursor: pointer; }
.jump-button { font-weight: 600; }
.status-banner {
  background:
    repeating-linear-gradient(45deg, rgba(255, 255, 255, 0.03) 0 2px, transparent 2px 6px),
    linear-gradient(120deg, #23343A, #2E8B78 160%);
  color: #fff; padding: 10px 16px; font-size: 14px;
}
.status-banner b { color: #F5EDDC; }
.steps-bar { background: #fff; margin-bottom: 12px; padding: 16px; }
.amount-value { color: #D17A40; font-weight: 600; }
.material-value { text-align: right; font-size: 12px; color: #646566; }
.material-amount { font-weight: 600; color: #323233; }
.batch-value { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }
.rec-hint { padding: 8px 16px; font-size: 12px; color: #969799; }
.action-area {
  display: grid;
  gap: 12px;
  margin: 16px;
  padding: 16px;
  border: 1px solid #dce5e0;
  border-radius: 12px;
  background: #fff;
}
.action-area h2 { margin: 0; color: var(--dx-ink); font-size: 17px; scroll-margin-top: calc(var(--van-nav-bar-height, 46px) + 16px); }
.document-tools { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 136px), 1fr)); gap: 8px; }
.document-tools .van-button { min-height: 44px; border-radius: 8px; }
.terms-agree { display: grid; gap: 10px; font-size: 13px; color: #646566; }
.await-hint { font-size: 13px; line-height: 1.6; color: var(--dx-gray); }
.invoice-form { padding: 16px 0; }
/* 弹窗内容区限高、内部滚动（2026-09-29 #158 King：合同 142 物料二十多行，「确认出货」按物料行填写时
   弹窗顶出屏幕，背后页面又被遮罩锁住，拉不动也点不到「确认」）。「我要对账」列全部发货批次，同样会撑长 */
.van-dialog .invoice-form { max-height: 60vh; overflow-y: auto; overscroll-behavior: contain; -webkit-overflow-scrolling: touch; }
.invoice-upload { padding: 12px 16px 4px; }
.upload-label { display: block; margin-bottom: 8px; font-size: 14px; color: #646566; }
.loading-state {
  display: flex;
  justify-content: center;
  align-items: center;
  height: 200px;
}
.load-error { text-align: center; font-size: 13px; color: #969799; }
.matrix-scroll { overflow-x: auto; padding: 8px 12px; }
.matrix-table { border-collapse: collapse; font-size: 12px; min-width: 100%; }
.matrix-table th, .matrix-table td { border: 1px solid #eee; padding: 4px 8px; text-align: center; white-space: nowrap; }
.matrix-table th { background: #fafafa; color: #666; }
.matrix-toggle {
  margin-left: auto;
  padding: 0 10px;
  min-height: 34px;
  flex: none;
  border: 1px solid #badbd1;
  border-radius: 6px;
  color: var(--dx-green-d);
  background: #fff;
  cursor: pointer;
  font-size: 13px;
}
.matrix-fit .matrix-table { width: 100%; table-layout: fixed; font-size: 13px; line-height: 1.5; }
.matrix-fit th, .matrix-fit td { white-space: normal; overflow-wrap: anywhere; padding: 6px 4px; }
.matrix-fit th { background: #eff5f2; color: var(--dx-ink); }
.matrix-fit .total-header { width: 46px; }
.matrix-po { display: flex; align-items: center; justify-content: space-between; gap: 6px; text-align: left; }
.matrix-po b { flex: none; max-width: 45%; text-align: right; color: var(--dx-green-d); }
.matrix-po + .matrix-po { margin-top: 4px; padding-top: 4px; border-top: 1px solid #edf2ef; }
.row-total { font-weight: 600; }
.ship-line { display: flex; align-items: center; padding: 4px 16px; gap: 8px; }
.line-name { flex: 1; font-size: 13px; }
.line-sub { color: #999; font-size: 11px; }
.line-input { width: 112px; flex: none; padding: 4px 8px; border: 1px solid #d5dbd8; border-radius: 6px; background: #f8faf9; }
.eseal-card {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid #d5e6e0;
  background: #f5fbf9;
  display: grid;
  gap: 8px;
}
.eseal-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.eseal-title { font-size: 13px; font-weight: 600; color: #23343a; }
.eseal-badge { font-size: 11px; padding: 1px 7px; border-radius: 999px; }
.eseal-badge.ready { background: #e3f5ef; color: #1f7a67; font-weight: 600; }
.eseal-badge.empty { background: #fff4e5; color: #b45309; }
.eseal-body { display: flex; align-items: center; gap: 12px; }
.eseal-thumb {
  width: 64px; height: 64px; object-fit: contain; flex: none;
  border: 1px dashed #cbd5e1; border-radius: 6px; background: #fff; padding: 3px;
  mix-blend-mode: multiply;
}
.eseal-meta { display: grid; gap: 6px; flex: 1; min-width: 0; }
.eseal-desc { font-size: 12px; color: #646566; line-height: 1.5; }
.eseal-upload-btn {
  display: inline-flex; align-items: center; justify-content: center;
  padding: 4px 10px; border-radius: 6px; font-size: 12px; font-weight: 500;
  color: #2E8B78; background: #fff; border: 1px solid #2E8B78; cursor: pointer; white-space: nowrap;
}
.eseal-upload-btn.primary { padding: 6px 12px; font-size: 13px; background: #2E8B78; color: #fff; }
.stamped-seal-row { display: inline-flex; align-items: center; justify-content: flex-end; gap: 8px; }
.stamped-seal-thumb { width: 42px; height: 42px; object-fit: contain; mix-blend-mode: multiply; }
.stamped-seal-tip { font-size: 12px; color: #2E8B78; }
.paper-stamp {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
}
.reject-remark {
  margin: 0 16px 10px;
  padding: 8px 10px;
  background: #fff1f0;
  color: #cf1322;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.6;
}
.deduction-list { margin: 0 16px 8px; padding: 6px 10px; font-size: 12px; line-height: 1.7; color: #646566; background: #f7f8fa; border-radius: 4px; }
:deep(.rev-title-cell) { flex: 1 1 auto; min-width: 0; }
:deep(.rev-date-cell) { flex: 0 0 auto; margin-left: 10px; white-space: nowrap; font-size: 12px; color: #8c8c8c; }
</style>
