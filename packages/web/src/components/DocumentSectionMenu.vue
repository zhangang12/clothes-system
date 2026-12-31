<template>
  <div ref="host" class="section-menu" @focusout="onFocusOut" @keydown.esc="onEscape">
    <button ref="trigger" type="button" class="section-trigger" :aria-expanded="open" @click="toggle">
      <List aria-hidden="true" />单据目录
    </button>
    <nav v-if="open" ref="menuRef" class="section-links" :style="menuStyle" aria-label="本单区段"
      @keydown.down.prevent="moveItem(1)" @keydown.up.prevent="moveItem(-1)">
      <button v-for="section in sections" :key="section.label" type="button" @click="jump(section.heading)">
        {{ section.label }}
      </button>
      <div v-if="!sections.length" class="section-empty">暂无可跳转区段</div>
    </nav>
  </div>
</template>

<script setup lang="ts">
import { ref, shallowRef, onBeforeUnmount } from 'vue';
import { List } from '@element-plus/icons-vue';

const host = ref<HTMLElement>();
const trigger = ref<HTMLButtonElement>();
const menuRef = ref<HTMLElement>();
const open = ref(false);
const menuStyle = ref<Record<string, string>>({});
const sections = shallowRef<{ label: string; heading: HTMLElement }[]>([]);

function close() {
  open.value = false;
  document.removeEventListener('pointerdown', onPointerDown);
  window.removeEventListener('resize', close);
  window.removeEventListener('scroll', close, true);
}
function toggle() {
  if (open.value) { close(); return; }
  const headings = host.value?.closest('.edit-page')?.querySelectorAll<HTMLElement>('[data-document-section]');
  sections.value = Array.from(headings ?? []).map(heading => ({
    label: (heading.dataset.documentSection ?? '').replace(/^▣\s*/, '').split('（')[0].trim(),
    heading,
  }));
  const rect = trigger.value?.getBoundingClientRect();
  if (rect && (rect.width || rect.height)) {
    const rightAlign = rect.left + 180 > document.documentElement.clientWidth;
    menuStyle.value = {
      position: 'fixed',
      top: `${rect.bottom + 4}px`,
      ...(rightAlign ? { right: `${Math.max(8, document.documentElement.clientWidth - rect.right)}px`, left: 'auto' } : { left: `${Math.max(8, rect.left)}px`, right: 'auto' }),
    };
  } else {
    menuStyle.value = {};
  }
  open.value = true;
  document.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('resize', close);
  window.addEventListener('scroll', close, true);
}
function moveItem(delta: number) {
  const buttons = Array.from(menuRef.value?.querySelectorAll<HTMLButtonElement>('button') ?? []);
  if (!buttons.length) return;
  const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
  buttons[(idx + delta + buttons.length) % buttons.length]?.focus({ preventScroll: true });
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
.section-links { position: absolute; top: calc(100% + 4px); left: 0; z-index: 2100; min-width: 156px; max-height: 60dvh; overflow-y: auto; padding: 4px; border: 1px solid var(--el-border-color); border-radius: var(--r-md); background: var(--el-bg-color); box-shadow: var(--shadow-md); }
.section-empty { padding: 8px 10px; font-size: 12.5px; color: var(--gray-5); white-space: nowrap; }
.section-links button { display: block; width: 100%; padding: 7px 10px; border: 0; border-radius: 3px; text-align: left; white-space: nowrap; background: transparent; }
.section-menu button:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: -2px; }
</style>
