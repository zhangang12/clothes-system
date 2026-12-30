<template>
  <div class="fx-ledger-card">
    <div class="fx-ledger-title">{{ data.topTitle }}</div>
    <div class="fx-ledger-sub">
      外币单位：{{ data.currencyUnit }},({{ data.subCode }}){{ data.subName }}_明细分类账
    </div>
    <div class="fx-ledger-scroll">
      <table class="fx-ledger-table">
        <thead>
          <tr>
            <th colspan="2">{{ data.yearLabel }}</th>
            <th rowspan="2">凭证号</th>
            <th rowspan="2">摘　要</th>
            <th colspan="3">借　方</th>
            <th colspan="3">贷　方</th>
            <th colspan="4">结　余</th>
          </tr>
          <tr>
            <th>月</th>
            <th>日</th>
            <th>外币金额</th>
            <th>汇　率</th>
            <th>金　额</th>
            <th>外币金额</th>
            <th>汇　率</th>
            <th>金　额</th>
            <th>外币金额</th>
            <th>汇　率</th>
            <th>方向</th>
            <th>金　额</th>
          </tr>
        </thead>
        <tbody>
          <tr class="is-open">
            <td class="c" />
            <td class="c" />
            <td class="c" />
            <td>{{ data.openingLabel || '上年结转' }}</td>
            <td class="n" />
            <td class="n" />
            <td class="n" />
            <td class="n" />
            <td class="n" />
            <td class="n" />
            <td class="n">{{ fmtAmt(data.opening.orig) }}</td>
            <td class="n">{{ fmtRate(data.opening.rate) }}</td>
            <td class="c">{{ data.opening.dir }}</td>
            <td class="n">{{ fmtAmtZero(data.opening.amount) }}</td>
          </tr>
          <template v-for="(grp, gIdx) in groups" :key="grp.period || gIdx">
            <tr v-for="(row, rIdx) in grp.rows" :key="`${gIdx}-${rIdx}`">
              <td class="c">{{ row.month }}</td>
              <td class="c">{{ row.day }}</td>
              <td class="c">
                <el-button
                  v-if="row.voucherId"
                  link
                  type="primary"
                  size="small"
                  @click="$emit('openVoucher', row.voucherId)"
                >
                  {{ row.voucherNo }}
                </el-button>
                <span v-else>{{ row.voucherNo }}</span>
              </td>
              <td>{{ row.summary }}</td>
              <td class="n">{{ fmtAmt(row.debitOrig) }}</td>
              <td class="n">{{ fmtRate(row.debitRate) }}</td>
              <td class="n">{{ fmtAmt(row.debitAmount) }}</td>
              <td class="n">{{ fmtAmt(row.creditOrig) }}</td>
              <td class="n">{{ fmtRate(row.creditRate) }}</td>
              <td class="n">{{ fmtAmt(row.creditAmount) }}</td>
              <td class="n">{{ row.balanceDir === '平' ? '' : fmtAmt(row.balanceOrig) }}</td>
              <td class="n">{{ row.balanceDir === '平' ? '' : fmtRate(row.balanceRate) }}</td>
              <td class="c">{{ row.balanceDir }}</td>
              <td class="n">{{ row.balanceDir === '平' ? '' : fmtAmt(row.balanceAmount) }}</td>
            </tr>
            <tr class="is-sum">
              <td class="c" />
              <td class="c" />
              <td class="c" />
              <td>本期合计</td>
              <td class="n">{{ fmtAmt(grp.periodSummary.debitOrig) }}</td>
              <td class="n">{{ fmtRate(grp.periodSummary.debitRate) }}</td>
              <td class="n">{{ fmtAmt(grp.periodSummary.debitAmount) }}</td>
              <td class="n">{{ fmtAmt(grp.periodSummary.creditOrig) }}</td>
              <td class="n">{{ fmtRate(grp.periodSummary.creditRate) }}</td>
              <td class="n">{{ fmtAmt(grp.periodSummary.creditAmount) }}</td>
              <td class="n" />
              <td class="n" />
              <td class="c" />
              <td class="n" />
            </tr>
            <tr class="is-sum">
              <td class="c" />
              <td class="c" />
              <td class="c" />
              <td>本年累计</td>
              <td class="n">{{ fmtAmt(grp.ytdSummary.debitOrig) }}</td>
              <td class="n">{{ fmtRate(grp.ytdSummary.debitRate) }}</td>
              <td class="n">{{ fmtAmt(grp.ytdSummary.debitAmount) }}</td>
              <td class="n">{{ fmtAmt(grp.ytdSummary.creditOrig) }}</td>
              <td class="n">{{ fmtRate(grp.ytdSummary.creditRate) }}</td>
              <td class="n">{{ fmtAmt(grp.ytdSummary.creditAmount) }}</td>
              <td class="n" />
              <td class="n" />
              <td class="c" />
              <td class="n" />
            </tr>
          </template>
        </tbody>
      </table>
    </div>
    <div class="fx-ledger-foot">核算单位：{{ data.companyName }},第 1/1 页</div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { FxLedgerData, FxLedgerMonthGroup } from '@i9/types';

const props = defineProps<{ data: FxLedgerData }>();
defineEmits<{ openVoucher: [voucherId: number] }>();

const groups = computed<FxLedgerMonthGroup[]>(() => {
  if (props.data.monthGroups && props.data.monthGroups.length > 0) {
    return props.data.monthGroups;
  }
  return [
    {
      period: '',
      rows: props.data.rows,
      periodSummary: props.data.periodSummary,
      ytdSummary: props.data.ytdSummary,
    },
  ];
});

function fmtAmt(v: number | null | undefined): string {
  if (v == null || v === 0) return '';
  return Number(v).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtAmtZero(v: number | null | undefined): string {
  return Number(v ?? 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtRate(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v) || v === 0) return '';
  return Number(v).toFixed(4);
}
</script>
