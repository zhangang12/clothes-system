<template>
  <div
    class="top-progress"
    :style="{ transform: `scaleX(${width / 100})`, opacity: show ? 1 : 0 }"
    aria-hidden="true"
  />
</template>

<script setup lang="ts">
import { ref, computed, watch, onBeforeUnmount } from 'vue';
import { useRouter } from 'vue-router';
import { progress, progressStart, progressDone } from '../utils/progress';

// 顶部细进度条：路由跳转 + 在途请求驱动。仿 nprogress 的「先冲到一半、
// 慢慢逼近 90%、完成瞬间打满再淡出」，让等待有反馈而不虚报完成。
const width = ref(0);
const show = ref(false);
let tickTimer: number | undefined;
let delayTimer: number | undefined;
let hideTimer: number | undefined;
let resetTimer: number | undefined;

const pending = computed(() => progress.pending);

function clearAllTimers() {
  window.clearInterval(tickTimer); tickTimer = undefined;
  window.clearTimeout(delayTimer); delayTimer = undefined;
  window.clearTimeout(hideTimer); hideTimer = undefined;
  window.clearTimeout(resetTimer); resetTimer = undefined;
}

function start() {
  window.clearInterval(tickTimer); tickTimer = undefined;
  window.clearTimeout(hideTimer); hideTimer = undefined;
  window.clearTimeout(resetTimer); resetTimer = undefined;
  if (show.value && width.value < 100) return;
  if (delayTimer) return;
  // 延迟 120ms 显现，避免极快请求闪烁顶栏进度条
  delayTimer = window.setTimeout(() => {
    delayTimer = undefined;
    if (progress.pending <= 0) return;
    show.value = true;
    width.value = 12;
    tickTimer = window.setInterval(() => {
      width.value = Math.min(90, width.value + Math.max(0.5, (90 - width.value) * 0.07));
    }, 160);
  }, 120);
}

function finish() {
  window.clearInterval(tickTimer); tickTimer = undefined;
  window.clearTimeout(delayTimer); delayTimer = undefined;
  if (!show.value) { width.value = 0; return; }
  width.value = 100;
  hideTimer = window.setTimeout(() => {
    hideTimer = undefined;
    if (progress.pending > 0) return;
    show.value = false;
    resetTimer = window.setTimeout(() => {
      resetTimer = undefined;
      if (!show.value) width.value = 0;
    }, 240);
  }, 160);
}

watch(pending, (n) => {
  if (n > 0) start();
  else finish();
});

// 路由跳转也计入（懒加载路由的 chunk 下载正好被覆盖到）。
// 配对守卫：重复导航/守卫重定向时 vue-router 会短路，只有本轮 beforeEach 真的 +1 过才允许 -1。
let routePending = 0;
const router = useRouter();
const offBefore = router.beforeEach(() => { routePending += 1; progressStart(); });
const offAfter = router.afterEach(() => { if (routePending > 0) { routePending -= 1; progressDone(); } });
const offErr = router.onError(() => { if (routePending > 0) { routePending -= 1; progressDone(); } });

onBeforeUnmount(() => {
  clearAllTimers();
  offBefore();
  offAfter();
  offErr();
});
</script>

<style scoped>
.top-progress {
  position: fixed;
  top: 0; left: 0;
  width: 100%; height: 3px;
  z-index: 9999;
  pointer-events: none;
  transform-origin: 0 0;
  background: linear-gradient(90deg, var(--rust), #E8A26D);
  box-shadow: 0 0 8px rgba(209, 122, 64, 0.45);
  transition: transform 0.18s ease, opacity 0.25s ease;
}
</style>
