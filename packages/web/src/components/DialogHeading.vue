<template>
  <div class="dialog-heading-bar">
    <h2 :id="titleId" :class="titleClass">{{ title }}</h2>
    <slot />
  </div>
</template>

<script setup lang="ts">
defineProps<{ title: string; titleId?: string; titleClass?: string }>();
</script>
