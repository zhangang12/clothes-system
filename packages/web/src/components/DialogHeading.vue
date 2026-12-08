<template>
  <div class="dialog-heading-bar">
    <div v-if="reference" class="heading-reference">
      <h2 :id="titleId" :class="titleClass">{{ title }}</h2><small>{{ reference }}</small>
    </div>
    <h2 v-else :id="titleId" :class="titleClass">{{ title }}</h2>
    <slot />
  </div>
</template>

<script setup lang="ts">
defineProps<{ title: string; reference?: string; titleId?: string; titleClass?: string }>();
</script>

<style scoped>
.heading-reference { display:flex; flex-wrap:wrap; align-items:baseline; gap:4px 14px; min-width:0; }
.heading-reference small { color:var(--el-text-color-secondary); font-size:13px; overflow-wrap:anywhere; }
</style>
