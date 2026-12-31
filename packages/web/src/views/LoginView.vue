<template>
  <div class="login-page">
    <!-- 左：DATEX 动态品牌封面（服装制造主题） -->
    <div class="login-brand">
      <canvas ref="fx" class="brand-fx"></canvas>
      <div class="brand-vignette"></div>
      <div class="brand-inner">
        <div class="brand-chip">
          <img src="/datex-logo.png" alt="DATEX" class="brand-logo-img" />
        </div>
        <h1>服装智造管理系统</h1>
        <ul class="brand-flow">
          <li v-for="(s, i) in flow" :key="s" :style="{ '--i': i }">
            <i class="dot"></i>{{ s }}
          </li>
        </ul>
      </div>
    </div>

    <!-- 右：登录表单 -->
    <div class="login-form-wrap">
      <div class="login-card">
        <div class="card-brand">
          <img src="/datex-mark.png" alt="" class="card-mark" />
          <span class="card-name">DATEX</span>
        </div>
        <h2>欢迎登录</h2>
        <p class="form-sub">请输入您的账户信息</p>
        <el-form ref="formRef" :model="form" :rules="rules" @submit.prevent="handleLogin" label-position="top" size="large">
          <el-form-item label="用户名" prop="username">
            <el-input ref="usernameInput" v-model="form.username" placeholder="请输入用户名" :prefix-icon="User" autocomplete="username" />
          </el-form-item>
          <el-form-item label="密码" prop="password">
            <el-input
              v-model="form.password"
              type="password"
              placeholder="请输入密码"
              :prefix-icon="Lock"
              show-password
              autocomplete="current-password"
            />
          </el-form-item>
          <el-button native-type="submit" :loading="loading" class="login-btn">
            登 录
          </el-button>
        </el-form>
        <p class="copyright">© DATEX 服装智造 · 业务与财务管理平台</p>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { User, Lock } from '@element-plus/icons-vue';
import { useAuthStore } from '../stores/auth';
import { http } from '../api/index';

const router = useRouter();
const route = useRoute();
const auth = useAuthStore();
const loading = ref(false);
const formRef = ref();
const usernameInput = ref();
const form = ref({ username: '', password: '' });
const flow = ['样衣', '报价', '订单', '合同', '对账', '结算'];
const rules = {
  username: [{ required: true, message: '请输入用户名', trigger: 'blur' }],
  password: [{ required: true, message: '请输入密码', trigger: 'blur' }],
};

async function handleLogin() {
  if (loading.value) return;
  if (!form.value.username.trim() || !form.value.password) {
    try { await formRef.value?.validate(); } catch { return; }
    return;
  }
  loading.value = true;
  try {
    const res: any = await http.post('/auth/login', {
      username: form.value.username.trim(),
      password: form.value.password,
    });
    auth.setAuth(res.data);
    const redirect = (route.query.redirect as string) ?? '/';
    router.push(redirect);
  } catch {
    // 全局 HTTP 拦截器已弹出错误提示
  } finally {
    loading.value = false;
  }
}

/* ── 动态封面：靛蓝经纬织物 + 铁锈橙走针 + 线头微粒 ── */
const fx = ref<HTMLCanvasElement>();
let raf = 0;
let stop = false;
let resizeTimer: ReturnType<typeof setTimeout> | null = null;

onMounted(() => {
  usernameInput.value?.focus?.();
  const canvas = fx.value;
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const RUST = '209, 122, 64';
  const LINEN = '245, 237, 220';
  let w = 0;
  let h = 0;

  const resize = () => {
    const r = canvas.parentElement?.getBoundingClientRect();
    if (!r || r.width <= 0 || r.height <= 0) { w = 0; h = 0; return; }
    w = r.width; h = r.height;
    canvas.width = Math.max(1, Math.floor(w * dpr));
    canvas.height = Math.max(1, Math.floor(h * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  const onResize = () => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resize();
      if (reduce && w > 0 && h > 0) frame(1200);
    }, 120);
  };
  resize();
  window.addEventListener('resize', onResize);

  const seams = [
    { x1: -0.1, y1: 0.22, x2: 1.1, y2: 0.30, sp: 0.35, hue: RUST, wide: 1.8 },
    { x1: 1.1, y1: 0.58, x2: -0.1, y2: 0.70, sp: 0.28, hue: LINEN, wide: 1.2 },
    { x1: -0.1, y1: 0.86, x2: 1.1, y2: 0.80, sp: 0.42, hue: RUST, wide: 1.6 },
  ];
  const motes = Array.from({ length: 22 }, () => ({
    x: Math.random(), y: Math.random(),
    r: 0.6 + Math.random() * 1.6,
    v: 0.015 + Math.random() * 0.035,
    a: 0.06 + Math.random() * 0.16,
    tw: Math.random() * Math.PI * 2,
  }));

  const drawWeave = (t: number) => {
    const gap = 36;
    ctx.lineWidth = 1;
    for (let y = 0; y <= h + gap; y += gap) {
      ctx.beginPath();
      const off = Math.sin(t * 0.0005 + y * 0.03) * 2.5;
      ctx.strokeStyle = `rgba(${LINEN}, 0.04)`;
      ctx.moveTo(0, y + off);
      ctx.lineTo(w, y - off);
      ctx.stroke();
    }
    for (let x = 0; x <= w + gap; x += gap) {
      ctx.beginPath();
      const off = Math.cos(t * 0.00045 + x * 0.03) * 2.5;
      ctx.strokeStyle = `rgba(${LINEN}, 0.032)`;
      ctx.moveTo(x + off, 0);
      ctx.lineTo(x - off, h);
      ctx.stroke();
    }
  };

  const drawSeams = (t: number) => {
    for (const s of seams) {
      const ax = s.x1 * w, ay = s.y1 * h, bx = s.x2 * w, by = s.y2 * h;
      ctx.save();
      ctx.setLineDash([7, 11]);
      ctx.lineDashOffset = -t * 0.04 * (s.sp * 4);
      ctx.lineCap = 'round';
      ctx.lineWidth = s.wide;
      ctx.strokeStyle = `rgba(${s.hue}, 0.48)`;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
      const p = (Math.sin(t * 0.00035 * (s.sp * 6)) + 1) / 2;
      const nx = ax + (bx - ax) * p;
      const ny = ay + (by - ay) * p;
      ctx.setLineDash([]);
      ctx.fillStyle = `rgba(${s.hue}, 0.9)`;
      ctx.beginPath();
      ctx.arc(nx, ny, 2.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  };

  const drawMotes = (t: number) => {
    for (const m of motes) {
      if (!reduce) {
        m.y -= m.v / Math.max(h, 240) * 60;
        if (m.y < -0.02) { m.y = 1.02; m.x = Math.random(); }
      }
      const tw = 0.6 + 0.4 * Math.sin(t * 0.0018 + m.tw);
      ctx.beginPath();
      ctx.fillStyle = `rgba(${LINEN}, ${m.a * tw})`;
      ctx.arc(m.x * w, m.y * h, m.r, 0, Math.PI * 2);
      ctx.fill();
    }
  };

  const frame = (t: number) => {
    if (stop) return;
    if (w > 0 && h > 0 && !document.hidden) {
      ctx.clearRect(0, 0, w, h);
      drawWeave(t);
      drawSeams(t);
      drawMotes(t);
    }
    if (!reduce && !document.hidden) raf = requestAnimationFrame(frame);
  };

  const onVisibility = () => {
    if (document.hidden) {
      cancelAnimationFrame(raf);
      raf = 0;
    } else if (!stop && !reduce && !raf) {
      raf = requestAnimationFrame(frame);
    }
  };
  document.addEventListener('visibilitychange', onVisibility);

  if (reduce) frame(1200);
  else raf = requestAnimationFrame(frame);

  onBeforeUnmount(() => {
    stop = true;
    cancelAnimationFrame(raf);
    if (resizeTimer) clearTimeout(resizeTimer);
    window.removeEventListener('resize', onResize);
    document.removeEventListener('visibilitychange', onVisibility);
  });
});
</script>

<style scoped>
/* DATEX 管理端统一视觉：靛蓝 + 棉麻米白 + 铁锈橙 */
.login-page {
  display: flex;
  min-height: 100dvh;
  background: var(--canvas, #FBF8F2);
}

/* 左侧动态品牌封面 */
.login-brand {
  flex: 1.15;
  position: relative;
  overflow: hidden;
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(155deg, #24456E 0%, #1E3A5F 48%, #12243B 100%);
}
.brand-fx { position: absolute; inset: 0; z-index: 1; }
.brand-vignette {
  position: absolute; inset: 0; z-index: 2;
  background:
    radial-gradient(120% 90% at 30% 20%, transparent 40%, rgba(12, 22, 36, 0.36) 100%),
    radial-gradient(circle at 80% 82%, rgba(209, 122, 64, 0.22) 0%, transparent 48%);
  pointer-events: none;
}
.brand-inner { position: relative; z-index: 3; padding: 0 9%; max-width: 560px; }

.brand-chip {
  width: 156px; height: 156px;
  background: #fff;
  border-radius: 26px;
  box-shadow: 0 22px 56px rgba(10, 20, 34, 0.32);
  display: flex; align-items: center; justify-content: center;
  margin-bottom: 34px;
  opacity: 0;
  animation: chipIn 0.8s var(--ease-out, cubic-bezier(0.23, 1, 0.32, 1)) 0.08s forwards;
}
.brand-logo-img { width: 124px; height: auto; display: block; }

.login-brand h1 {
  font-size: 32px; font-weight: 700; margin: 0 0 24px; letter-spacing: 2px;
  opacity: 0; animation: up 0.6s var(--ease-out, cubic-bezier(0.23, 1, 0.32, 1)) 0.25s forwards;
}
.brand-flow {
  list-style: none; margin: 0; padding: 0;
  display: flex; flex-wrap: wrap; gap: 10px 8px;
}
.brand-flow li {
  display: inline-flex; align-items: center; gap: 7px;
  font-size: 13.5px; letter-spacing: 1px; color: #F5EDDC;
  background: rgba(245, 237, 220, 0.09);
  border: 1px solid rgba(245, 237, 220, 0.20);
  padding: 6px 14px; border-radius: 999px;
  opacity: 0;
  animation: up 0.5s var(--ease-out, cubic-bezier(0.23, 1, 0.32, 1)) forwards;
  animation-delay: calc(0.45s + var(--i) * 0.07s);
}
.brand-flow .dot {
  width: 6px; height: 6px; border-radius: 50%;
  background: #D17A40;
}

@keyframes chipIn { from { opacity: 0; transform: translateY(14px) scale(0.95); } to { opacity: 1; transform: translateY(0) scale(1); } }
@keyframes up { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: translateY(0); } }

/* 右侧表单区 */
.login-form-wrap {
  flex: 1;
  display: flex; align-items: center; justify-content: center; padding: 24px;
}
.login-card {
  width: 100%; max-width: 392px; background: #fff; border: 1px solid var(--gray-1, #E5E2DA); border-radius: 16px;
  box-shadow: var(--shadow-md, 0 12px 32px rgba(30, 58, 95, 0.10)); padding: 42px 38px 30px;
}
.card-brand { display: flex; align-items: center; gap: 10px; margin-bottom: 24px; }
.card-mark { width: 36px; height: 36px; border-radius: 8px; }
.card-name { font-size: 21px; font-weight: 800; letter-spacing: 2px; color: var(--indigo, #1E3A5F); font-style: italic; }
.login-card h2 { font-size: 22px; color: var(--indigo-d, #152A45); margin: 0 0 6px; font-weight: 600; }
.form-sub { font-size: 14px; color: #5F636C; margin: 0 0 24px; }
.login-btn {
  width: 100%; margin-top: 8px; font-size: 15px; font-weight: 600; letter-spacing: 5px;
  background: var(--indigo, #1E3A5F);
  border: none; color: #fff; height: 44px;
}
.login-btn:hover { background: var(--indigo-l, #2C5180); color: #fff; }
.login-btn:active { background: var(--indigo-d, #152A45); color: #fff; }
.copyright { text-align: center; font-size: 12.5px; color: #6F7178; margin: 22px 0 0; }
.login-card :deep(.el-input__wrapper.is-focus) { box-shadow: 0 0 0 1px var(--indigo, #1E3A5F) inset, 0 0 0 3px rgba(30, 58, 95, 0.12); }
.login-card :deep(.el-input__prefix) { color: var(--indigo, #1E3A5F); }

@media (max-width: 768px) {
  .login-brand { display: none; }
  .login-card { box-shadow: none; border: none; background: transparent; padding: 24px 8px; }
}
@media (prefers-reduced-motion: reduce) {
  .brand-chip, .login-brand h1, .brand-flow li { animation: none !important; opacity: 1 !important; }
}
</style>
