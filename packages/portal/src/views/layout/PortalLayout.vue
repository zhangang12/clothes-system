<template>
  <div class="portal-layout">
    <!-- 详情页自带带返回箭头的导航栏(meta.ownNav), 隐藏布局顶栏与底部 tabbar，释放拇指操作区 -->
    <van-nav-bar
      v-if="!route.meta.ownNav"
      title="DATEX 供应商门户"
      fixed
      placeholder
      safe-area-inset-top
    >
      <template #right>
        <button type="button" class="nav-fb-btn" aria-label="问题反馈与回复" @click="openFeedback">
          <van-icon name="chat-o" size="19" />
          <span v-if="unread > 0" class="nav-fb-dot">{{ unread > 99 ? '99+' : unread }}</span>
        </button>
      </template>
    </van-nav-bar>
    <router-view />
    <van-tabbar v-if="!route.meta.ownNav" v-model="active" route safe-area-inset-bottom>
      <van-tabbar-item icon="orders-o" to="/portal/contracts">合同</van-tabbar-item>
      <van-tabbar-item icon="user-o" to="/portal/mine">我的</van-tabbar-item>
    </van-tabbar>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue';
import { useRoute } from 'vue-router';
import { PORTAL_FEEDBACK_OPEN_EVENT, PORTAL_FEEDBACK_UNREAD_EVENT } from '../../utils/format';

const active = ref(0);
const unread = ref(0);
const route = useRoute();

function openFeedback() {
  window.dispatchEvent(new Event(PORTAL_FEEDBACK_OPEN_EVENT));
}
function onUnread(e: Event) {
  unread.value = Number((e as CustomEvent<number>).detail ?? 0);
}
onMounted(() => window.addEventListener(PORTAL_FEEDBACK_UNREAD_EVENT, onUnread));
onBeforeUnmount(() => window.removeEventListener(PORTAL_FEEDBACK_UNREAD_EVENT, onUnread));
</script>

<style scoped>
.nav-fb-btn {
  position: relative; display: inline-flex; align-items: center; justify-content: center;
  min-width: 36px; min-height: 36px; border: 0; background: transparent; color: #fff; padding: 0; cursor: pointer;
}
.nav-fb-dot {
  position: absolute; top: 2px; right: 0; min-width: 16px; height: 16px; padding: 0 4px;
  border-radius: 999px; background: var(--dx-red, #C04042); color: #fff; font-size: 10px; line-height: 16px;
}
</style>
