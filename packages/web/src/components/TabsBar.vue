<template>
  <!-- 多页签：模块间快速切换 -->
  <div class="tabs-shell">
    <nav ref="barRef" class="tabs-bar" aria-label="已打开的页面" @wheel="onWheel">
      <div
        v-for="t in tabs.tabs"
        :key="t.path"
        class="tab"
        :class="{ active: t.path === route.fullPath, home: t.path === HOME }"
        @mousedown.middle.prevent="onMiddle(t.path)"
        @contextmenu.prevent="openMenu($event, t.path)"
      >
        <button type="button" class="tab-link" :aria-current="t.path === route.fullPath ? 'page' : undefined"
          @click="go(t.path)" @keydown.shift.f10.prevent="openFromKey($event, t.path)">{{ t.title }}</button>
        <button v-if="t.path !== HOME" type="button" class="tab-x" :aria-label="`关闭${t.title}页签`"
          @click="onClose(t.path, true)"><el-icon><Close /></el-icon></button>
      </div>

      <!-- 右键菜单：关闭其他 / 关闭全部 -->
      <div v-if="menu.show" ref="menuRef" class="tab-menu" role="menu"
        @keydown.esc.stop.prevent="dismissMenu"
        @keydown.down.prevent="moveMenu(1)"
        @keydown.up.prevent="moveMenu(-1)"
        @focusout="onMenuFocusOut" :style="{ left: menu.x + 'px', top: menu.y + 'px' }">
        <button v-if="menu.path !== HOME" type="button" role="menuitem" class="tab-menu-item" @click="doCloseCurrent">关闭当前</button>
        <button type="button" role="menuitem" class="tab-menu-item" @click="doCloseOthers">关闭其他</button>
        <button type="button" role="menuitem" class="tab-menu-item" @click="doCloseAll">关闭全部</button>
      </div>
    </nav>
    <div v-if="tabs.tabs.length > 1" class="tabs-actions">
      <button type="button" class="tabs-more-btn" aria-label="页签操作" title="页签操作"
        @click.stop="openMenuFromBtn">
        <el-icon><MoreFilled /></el-icon>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { reactive, ref, nextTick, onBeforeUnmount, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Close, MoreFilled } from '@element-plus/icons-vue';
import { useTabsStore } from '../stores/tabs';

const HOME = '/dashboard';
const route = useRoute();
const router = useRouter();
const tabs = useTabsStore();
const menu = reactive({ show: false, x: 0, y: 0, path: '' });
const barRef = ref<HTMLElement>();
const menuRef = ref<HTMLElement>();
let opener: HTMLElement | null = null;

// 每次导航登记页签（含首屏），并保证当前页签在可视区内（页签多到溢出时）
watch(() => route.fullPath, async () => {
  tabs.open(route);
  await nextTick();
  barRef.value?.querySelector('.tab.active')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
}, { immediate: true });

// 滚轮直接横滚页签栏（栏是横向的，竖向滚轮在这里没别的意义）
function onWheel(e: WheelEvent) {
  const el = barRef.value;
  if (!el || el.scrollWidth <= el.clientWidth) return;
  e.preventDefault();
  el.scrollLeft += Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
}

// 鼠标中键快速关页签（浏览器标签页的习惯动作）
function onMiddle(path: string) {
  if (path !== HOME) onClose(path);
}

function go(path: string) {
  if (path !== route.fullPath) router.push(path);
}
async function onClose(path: string, restoreFocus = false) {
  const next = tabs.close(path);
  if (path === route.fullPath) await router.push(next);
  if (restoreFocus) await focusActiveTab();
}
async function focusActiveTab() {
  await nextTick();
  barRef.value?.querySelector<HTMLElement>('.tab.active .tab-link')?.focus({ preventScroll: true });
}
function openMenu(e: MouseEvent, path: string) {
  const group = e.currentTarget as HTMLElement;
  showMenu(path, e.clientX, e.clientY, group.querySelector('button'));
}
function openFromKey(e: KeyboardEvent, path: string) {
  const button = e.currentTarget as HTMLElement;
  const rect = button.getBoundingClientRect();
  showMenu(path, rect.left, rect.bottom, button);
}
async function showMenu(path: string, x: number, y: number, input: HTMLElement | null) {
  opener = input;
  Object.assign(menu, { show: true, path, x, y });
  await nextTick();
  const panel = menuRef.value;
  if (!panel) return;
  menu.x = Math.max(4, Math.min(x, window.innerWidth - panel.offsetWidth - 4));
  menu.y = Math.max(4, Math.min(y, window.innerHeight - panel.offsetHeight - 4));
  panel.querySelector('button')?.focus({ preventScroll: true });
}
function closeMenu() { menu.show = false; }
watch(() => menu.show, (visible) => {
  if (visible) document.addEventListener('click', closeMenu);
  else document.removeEventListener('click', closeMenu);
});
function onMenuFocusOut(event: FocusEvent) {
  if (!menuRef.value?.contains(event.relatedTarget as Node | null)) closeMenu();
}
function dismissMenu() { closeMenu(); opener?.focus({ preventScroll: true }); }
function moveMenu(delta: number) {
  const buttons = Array.from(menuRef.value?.querySelectorAll<HTMLButtonElement>('button') ?? []);
  if (!buttons.length) return;
  const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
  buttons[(idx + delta + buttons.length) % buttons.length]?.focus({ preventScroll: true });
}
function openMenuFromBtn(e: MouseEvent) {
  const btn = e.currentTarget as HTMLElement;
  const rect = btn.getBoundingClientRect();
  showMenu(route.fullPath, rect.right - 112, rect.bottom + 4, btn);
}
async function doCloseCurrent() {
  const target = menu.path;
  closeMenu();
  await onClose(target, true);
}
async function doCloseOthers() {
  tabs.closeOthers(menu.path);
  if (menu.path !== route.fullPath) await router.push(menu.path);
  closeMenu();
  await focusActiveTab();
}
async function doCloseAll() {
  await router.push(tabs.closeAll());
  closeMenu();
  await focusActiveTab();
}

onBeforeUnmount(() => document.removeEventListener('click', closeMenu));
</script>

<style scoped>
/* 页签栏：贴着顶栏，米白底把白色的页签「托」起来，形成层次 */
.tabs-shell {
  display: flex; align-items: center; flex-shrink: 0; min-width: 0;
  height: 40px; background: var(--gray-0); border-bottom: 1px solid var(--gray-1);
}
.tabs-bar {
  display: flex; align-items: center; gap: 6px; flex: 1; min-width: 0;
  height: 100%; padding: 0 12px 0 16px;
  overflow-x: auto; overflow-y: hidden;
  scrollbar-width: thin; scrollbar-color: var(--gray-3) transparent;
}
.tabs-actions {
  flex: none; display: flex; align-items: center; padding: 0 10px 0 4px;
  border-left: 1px solid var(--gray-1); height: 24px;
}
.tabs-more-btn {
  display: grid; place-items: center; width: 26px; height: 26px;
  border: 0; border-radius: var(--r); background: transparent;
  color: var(--gray-5); cursor: pointer;
  transition: background-color 0.14s var(--ease-out), color 0.14s var(--ease-out);
}
.tabs-more-btn:hover { background: #fff; color: var(--indigo); }


.tab {
  display: inline-flex; align-items: center; flex: 0 0 auto;
  height: 28px; padding: 0;
  border-radius: 14px;
  border: 1px solid transparent;
  background: #fff;
  font-size: 13.5px; color: var(--gray-5); cursor: pointer; user-select: none;
  transition: color .14s var(--ease-out), background .14s var(--ease-out), box-shadow .14s var(--ease-out);
}
.tab:hover { color: var(--indigo); box-shadow: var(--shadow-sm); }

/* 当前页签：靛蓝实心 + 一点投影，让「我在哪」一眼可见 */
.tab.active {
  background: var(--indigo); color: #fff; font-weight: 500;
  box-shadow: 0 2px 8px rgba(30, 58, 95, .22);
}
/* 工作台是固定页签，给个铁锈橙小点暗示它关不掉 */
.tab.home .tab-link::before {
  margin-right: 7px;
  content: ''; width: 6px; height: 6px; border-radius: 50%;
  background: var(--rust); flex: 0 0 auto;
}
.tab.home.active .tab-link::before { background: #fff; }

.tab-link, .tab-x, .tab-menu-item {
  appearance: none; border: none; background: transparent; color: inherit; font: inherit; cursor: pointer;
}
.tab-link { display: flex; align-items: center; height: 100%; white-space: nowrap; border-radius: inherit; padding: 0 10px; }
.tab-x { display: grid; place-items: center; width: 22px; height: 22px; margin-right: 3px; padding: 0; border-radius: 50%; font-size: 12px; }
.tab-x:hover { background: rgba(30, 58, 95, .12); }
.tab.active .tab-x:hover { background: rgba(255, 255, 255, .22); }
.tab-link:focus-visible, .tab-x:focus-visible { outline: 2px solid currentColor; outline-offset: -3px; }
.tab-menu {
  position: fixed; z-index: 1800; min-width: 112px; padding: 4px;
  background: #fff; border: 1px solid var(--gray-1); border-radius: var(--r-md);
  box-shadow: var(--shadow-md); font-size: 13.5px;
}
.tab-menu-item { display: block; width: 100%; text-align: left; padding: 7px 12px; border-radius: 5px; cursor: pointer; color: var(--gray-7); }
.tab-menu-item:hover, .tab-menu-item:focus-visible { background: var(--gray-0); color: var(--indigo); }

@media (prefers-reduced-motion: reduce) { .tab { transition: none; } }
</style>
