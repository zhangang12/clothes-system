<template>
  <router-link v-if="link" :to="to" target="_blank" rel="noopener" :title="'查看原单 ' + number">{{ number }}</router-link>
  <span v-else>{{ number }}</span>
</template>
<script setup lang="ts">
import { computed } from 'vue';
import type { CostSheetDocument } from '@i9/types';
const props = defineProps<{ number: string; link?: CostSheetDocument }>();
const to = computed(() => props.link?.type === 'contract'
  ? { path: '/contracts', query: { open: props.link.id } }
  : { path: '/reconciliations/' + props.link?.id + '/view' });
</script>
<style scoped>
a { color: var(--el-color-primary); text-decoration: underline; text-underline-offset: 2px; }
</style>
