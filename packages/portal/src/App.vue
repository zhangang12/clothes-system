<template>
  <router-view />
  <FeedbackBubble />
</template>

<script setup lang="ts">
import { defineAsyncComponent } from 'vue';
const FeedbackBubble = defineAsyncComponent(() => import('./components/FeedbackBubble.vue'));
</script>
