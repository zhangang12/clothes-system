<template>
  <div class="fin-bank-grid">
    <article
      v-for="b in accounts"
      :key="b.id"
      class="fin-bank-card"
      :class="{ 'is-fx': b.currency !== 'CNY', 'is-filter': clickable }"
      @click="clickable ? $emit('select', b) : undefined"
    >
      <div class="fin-bank-top">
        <div>
          <div class="fin-bank-name">{{ b.bank_name }}</div>
          <div class="fin-bank-code">
            {{ b.account_code }}
            <span v-if="b.account_no_masked"> · {{ b.account_no_masked }}</span>
          </div>
        </div>
        <el-tag
          size="small"
          :type="b.currency !== 'CNY' ? 'warning' : 'info'"
          effect="light"
        >
          {{ b.currency }}
        </el-tag>
      </div>

      <div class="fin-bank-bal fin-num">
        {{ fmtBalance(b) }}
      </div>

      <div class="fin-bank-meta">
        <span>{{ fmtLabel(b.parser_format) }} · {{ b.purpose || '综合结算' }}</span>
        <el-button
          v-if="editable"
          link
          type="primary"
          size="small"
          @click.stop="$emit('edit', b)"
        >
          维护
        </el-button>
      </div>
    </article>

    <button
      v-if="editable"
      type="button"
      class="fin-bank-add"
      @click="$emit('add')"
    >
      <el-icon :size="22"><Plus /></el-icon>
      <span>新增银行账户</span>
      <span style="font-size:12px;font-weight:400;color:#6F7178">自动同步 1002 下末级科目与分户账簿</span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { FIN_BANK_FORMAT_LABEL } from '@i9/types';
import type { FinBankAccountItem, FinBankParserFormat } from '@i9/types';

defineProps<{
  accounts: FinBankAccountItem[];
  editable?: boolean;
  clickable?: boolean;
}>();

defineEmits<{
  add: [];
  edit: [account: FinBankAccountItem];
  select: [account: FinBankAccountItem];
}>();

const fmtLabel = (f: FinBankParserFormat) => FIN_BANK_FORMAT_LABEL[f] ?? f;

function fmtBalance(b: FinBankAccountItem): string {
  const isFx = b.currency !== 'CNY';
  const val = isFx
    ? (b.opening_orig_debit - b.opening_orig_credit)
    : (b.opening_debit - b.opening_credit);
  const num = val.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return isFx ? `${b.currency} ${num}` : `¥ ${num}`;
}
</script>
