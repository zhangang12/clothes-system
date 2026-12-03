<template>
  <div ref="host" class="section-menu" @focusout="onFocusOut" @keydown.esc="onEscape">
    <button ref="trigger" type="button" class="section-trigger" :aria-expanded="open" @click="toggle">
      <List aria-hidden="true" />单据目录
    </button>
    <nav v-if="open" class="section-links" :class="{ 'align-end': alignEnd }" aria-label="本单区段">
      <button v-for="section in sections" :key="section.label" type="button" @click="jump(section.heading)">
        {{ section.label }}
      </button>
    </nav>
  </div>
</template>

<script setup lang="ts">
import { ref, shallowRef, onBeforeUnmount } from 'vue';
import { List } from '@element-plus/icons-vue';

const host = ref<HTMLElement>();
const trigger = ref<HTMLButtonElement>();
const open = ref(false);
const alignEnd = ref(false);
const sections = shallowRef<{ label: string; heading: HTMLElement }[]>([]);

function close() {
  open.value = false;
  document.removeEventListener('pointerdown', onPointerDown);
}
function toggle() {
  if (open.value) { close(); return; }
  const headings = host.value?.closest('.edit-page')?.querySelectorAll<HTMLElement>('[data-document-section]');
  sections.value = Array.from(headings ?? []).map(heading => ({
    label: (heading.dataset.documentSection ?? '').replace(/^▣\s*/, '').split('（')[0].trim(),
    heading,
  }));
  alignEnd.value = (host.value?.getBoundingClientRect().left ?? 0) + 200 > document.documentElement.clientWidth;
  open.value = true;
  document.addEventListener('pointerdown', onPointerDown);
}
function onPointerDown(event: PointerEvent) {
  if (!host.value?.contains(event.target as Node)) close();
}
function onFocusOut(event: FocusEvent) {
  if (open.value && event.relatedTarget instanceof Node && !host.value?.contains(event.relatedTarget)) close();
}
function onEscape(event: KeyboardEvent) {
  if (!open.value) return;
  event.stopPropagation();
  close();
  trigger.value?.focus();
}
function jump(target: HTMLElement) {
  close();
  if (!target.isConnected) return;
  const bar = host.value?.closest<HTMLElement>('.toolbar, .toolbar-card');
  const offset = bar && getComputedStyle(bar).position === 'sticky' ? bar.offsetHeight : 0;
  target.style.scrollMarginTop = `${offset + 12}px`;
  target.scrollIntoView({ block: 'start', inline: 'nearest' });
  target.focus({ preventScroll: true });
}
onBeforeUnmount(close);
</script>

<style scoped>
.section-menu { position: relative; display: inline-flex; flex-shrink: 0; }
.section-trigger, .section-links button { font: inherit; font-size: 13px; color: var(--el-text-color-regular); cursor: pointer; }
.section-trigger { display: inline-flex; align-items: center; gap: 5px; min-height: 32px; padding: 3px 9px; border: 1px solid var(--el-border-color); border-radius: 5px; background: var(--el-bg-color); }
.section-trigger svg { width: 15px; height: 15px; }
.section-trigger:hover, .section-trigger[aria-expanded="true"], .section-links button:hover { color: var(--el-color-primary); background: var(--el-fill-color-light); }
.section-links { position: absolute; top: calc(100% + 4px); left: 0; z-index: 12; min-width: 156px; max-height: 60vh; overflow-y: auto; padding: 4px; border: 1px solid var(--el-border-color); border-radius: 6px; background: var(--el-bg-color); box-shadow: var(--el-box-shadow-light); }
.section-links.align-end { left: auto; right: 0; }
.section-links button { display: block; width: 100%; padding: 7px 10px; border: 0; border-radius: 3px; text-align: left; white-space: nowrap; background: transparent; }
.section-menu button:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: -2px; }
</style>
