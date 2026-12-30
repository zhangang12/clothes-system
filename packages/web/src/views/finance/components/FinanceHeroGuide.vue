<template>
  <section class="fin-hero">
    <div class="fin-hero-top">
      <div>
        <div class="fin-hero-kicker">
          <span class="fin-hero-dot" />
          <span>{{ companyName }} · 会计期间 {{ period }}</span>
        </div>
        <h2 class="fin-hero-title">{{ title }}</h2>
        <p class="fin-hero-desc">{{ description }}</p>
      </div>
      <div class="fin-hero-cta">
        <slot name="actions" />
      </div>
    </div>

    <div v-if="steps.length" class="fin-steps">
      <button
        v-for="s in steps"
        :key="s.code"
        type="button"
        class="fin-step"
        :class="{ 'is-done': s.status === 'done', 'is-active': s.status === 'active' }"
        @click="$emit('navigate', s.route)"
      >
        <div class="fin-step-top">
          <span class="fin-step-num">{{ s.code }}</span>
          <span>{{ s.status === 'done' ? '已完成' : s.status === 'active' ? '办理中' : '待办理' }}</span>
        </div>
        <div class="fin-step-name">{{ s.title }}</div>
        <div class="fin-step-meta">{{ s.metric }}</div>
      </button>
    </div>
  </section>
</template>

<script setup lang="ts">
import type { FinDashboardStep } from '@i9/types';

defineProps<{
  companyName: string;
  period: string;
  title: string;
  description: string;
  steps: FinDashboardStep[];
}>();

defineEmits<{
  navigate: [route: string];
}>();
</script>
