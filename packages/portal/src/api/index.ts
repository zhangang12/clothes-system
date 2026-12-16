import axios from 'axios';
import { showToast } from 'vant';
import { UPLOAD_413_MSG } from '@i9/types';
import { usePortalAuthStore } from '../stores/auth';

export const http = axios.create({
  baseURL: '/api/v1',
  timeout: 15000,
});

http.interceptors.request.use((config) => {
  if (config.url === '/auth/portal/login') return config;
  const token = usePortalAuthStore().currentToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

http.interceptors.response.use(
  (res) => {
    if (res.data.code !== 0) {
      showToast(res.data.msg ?? '请求失败');
      return Promise.reject(new Error(res.data.msg));
    }
    return res.data;
  },
  (err) => {
    // 登录请求自身的失败(含 401 密码错误)放行给业务层提示,不清 token/不整页跳登录(M11)
    if ((err.config?.url ?? '').includes('/auth/portal/login')) {
      return Promise.reject(err);
    }
    if (err.response?.status === 401) {
      // 已切换账号或重新登录时，迟到的旧请求不能清掉新登录。
      const auth = usePortalAuthStore();
      const token = auth.currentToken();
      if (!token || err.config?.headers?.Authorization === `Bearer ${token}`) {
        auth.clearAuth();
        window.location.replace('/portal/login?expired=1');
      }
    } else if (err.response?.status === 413) {
      // 文件超过上限：nginx 回 HTML、后端回英文，都给不出人话（#164）
      showToast({ message: UPLOAD_413_MSG, duration: 4000 });
    } else {
      showToast(err.response?.data?.msg ?? '网络错误');
    }
    return Promise.reject(err);
  },
);
