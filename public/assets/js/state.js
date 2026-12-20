import { api } from './api.js';

export const state = {
  user: null,
  storage: null,
  social: null,
  config: {
    installed: true,
    ws_url: '',
    ws_port: 8081,
    max_upload_mb: 8,
    max_dimension: 128,
    min_dimension: 8,
    quota_mb: 100,
    site_name: '豆纸铺',
    site_tagline: '把喜欢的瞬间，拼成一颗一颗的小确幸',
    announcement: '',
    registration_open: true,
    demo: null,
  },
  palette: [],
  paletteLoaded: false,
};

export async function initState() {
  const tasks = [
    api('/config').catch(() => null),
    api('/auth/me').catch(() => null),
    fetch('/assets/palette.json').then((r) => r.json()).catch(() => []),
  ];
  const [config, me, palette] = await Promise.all(tasks);
  if (config) {
    delete config.ok;
    state.config = { ...state.config, ...config };
  }
  if (me) {
    state.user = me.user || null;
    state.storage = me.storage || null;
    state.social = me.social || null;
  }
  if (Array.isArray(palette) && palette.length) {
    state.palette = palette;
    state.paletteLoaded = true;
  }
  return state;
}

export async function refreshMe() {
  try {
    const me = await api('/auth/me');
    state.user = me.user || null;
    state.storage = me.storage || state.storage;
    if (me.user) state.social = me.social || state.social;
    else state.social = null;
  } catch (err) {
    // 忽略网络抖动，保持当前状态
  }
  return state.user;
}

/** 拉取好友申请 / 未读私聊 / 未读通知的数量，并广播给顶栏刷新角标 */
export async function refreshSocial(opts = {}) {
  if (!state.user) {
    state.social = null;
    return null;
  }
  try {
    const res = await api('/social/summary');
    state.social = {
      friend_requests: Number(res.friend_requests) || 0,
      unread_messages: Number(res.unread_messages) || 0,
      unread_notifications: Number(res.unread_notifications) || 0,
      friends: Number(res.friends) || 0,
      total: Number(res.total) || 0,
    };
    if (opts.silent !== true) window.dispatchEvent(new CustomEvent('pindou:social'));
  } catch (err) {
    /* 忽略网络抖动，保持当前角标 */
  }
  return state.social;
}

export function setUser(user, storage) {
  state.user = user || null;
  if (storage !== undefined) state.storage = storage || null;
  if (!user) {
    state.storage = null;
    state.social = null;
  }
}

export function emitAuth() {
  window.dispatchEvent(new CustomEvent('pindou:auth'));
}

/** 通知顶栏与当前页面的角标/列表刷新 */
export function emitSocial() {
  window.dispatchEvent(new CustomEvent('pindou:social'));
}
