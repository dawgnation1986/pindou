import { api } from './api.js';
import { state, setUser, emitAuth, refreshMe, refreshSocial } from './state.js';

/* ------------------------------------------------------------------ */
/* 基础工具                                                             */
/* ------------------------------------------------------------------ */

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

export function fmtNum(n) {
  const v = Number(n) || 0;
  if (Math.abs(v) >= 10000) return (v / 10000).toFixed(v >= 100000 ? 0 : 1).replace(/\.0$/, '') + '万';
  return v.toLocaleString('zh-CN');
}

export function fmtBytes(bytes) {
  const v = Number(bytes) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1048576) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / 1048576).toFixed(2)} MB`;
}

export function timeAgo(ts) {
  if (!ts) return '刚刚';
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - Number(ts));
  if (diff < 60) return '刚刚';
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)} 天前`;
  const d = new Date(Number(ts) * 1000);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

export function clockTime(ts) {
  const d = new Date((Number(ts) || Date.now() / 1000) * 1000);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function fmtDate(ts) {
  if (!ts) return '';
  const d = new Date(Number(ts) * 1000);
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}

export function debounce(fn, ms = 200) {
  let timer = null;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
  wrapped.cancel = () => clearTimeout(timer);
  wrapped.flush = (...args) => {
    clearTimeout(timer);
    fn(...args);
  };
  return wrapped;
}

export function randomId(len = 16) {
  const bytes = new Uint8Array(Math.ceil(len / 2));
  (globalThis.crypto || { getRandomValues: (arr) => arr.map(() => Math.floor(Math.random() * 256)) }).getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').slice(0, len);
}

export function isTypingTarget(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

/* ------------------------------------------------------------------ */
/* 图标                                                                 */
/* ------------------------------------------------------------------ */

const ICONS = {
  arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  arrowLeft: '<path d="M19 12H5m6-6-6 6 6 6"/>',
  arrowUpRight: '<path d="M7 17 17 7M8 7h9v9"/>',
  upload: '<path d="M12 16V4m0 0L7 9m5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
  sparkles: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z"/>',
  heart: '<path d="M12 20s-7-4.35-9.2-8.4C1.1 8.7 2.6 5.5 5.9 5.1c2-.3 3.8.7 4.9 2.4.1.2.4.2.5 0 1.1-1.7 2.9-2.7 4.9-2.4 3.3.4 4.8 3.6 3.1 6.5C19 15.65 12 20 12 20Z"/>',
  heartFill: '<path fill="currentColor" stroke="none" d="M12 20s-7-4.35-9.2-8.4C1.1 8.7 2.6 5.5 5.9 5.1c2-.3 3.8.7 4.9 2.4.1.2.4.2.5 0 1.1-1.7 2.9-2.7 4.9-2.4 3.3.4 4.8 3.6 3.1 6.5C19 15.65 12 20 12 20Z"/>',
  users: '<path d="M16 19v-1.5a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4V19"/><circle cx="9.5" cy="7.5" r="3.2"/><path d="M17 11a3 3 0 0 0 0-6"/><path d="M21 19v-1a3.5 3.5 0 0 0-2.5-3.3"/>',
  chat: '<path d="M20 12a7.5 7.5 0 0 1-11 6.6L4 20l1.3-4.2A7.5 7.5 0 1 1 20 12Z"/>',
  share: '<circle cx="6" cy="12" r="2.5"/><circle cx="17" cy="6" r="2.5"/><circle cx="17" cy="18" r="2.5"/><path d="M8.2 10.9l6.6-3.6M8.2 13.1l6.6 3.6"/>',
  cloudCheck: '<path d="M7 18a4.5 4.5 0 0 1-.8-8.9A6 6 0 0 1 18 9.5a4.2 4.2 0 0 1 .6 8.4"/><path d="M9 14.5l2.2 2.2L15 12.9"/>',
  pencil: '<path d="M4 20l1-4L16.2 4.8a1.8 1.8 0 0 1 2.5 0l.5.5a1.8 1.8 0 0 1 0 2.5L8 19l-4 1Z"/><path d="M14.5 6.5l3 3"/>',
  eraser: '<path d="M8 20h11M4.8 15.2l9.4-9.4a2 2 0 0 1 2.8 0l2.2 2.2a2 2 0 0 1 0 2.8L11 19H8.2L4.8 15.6a.3.3 0 0 1 0-.4Z"/><path d="M10.5 9.5l5.5 5.5"/>',
  fill: '<path d="M5 12.5 12.5 5l7 7-7 7a1.5 1.5 0 0 1-2.2 0L5 13.8a1 1 0 0 1 0-1.3Z"/><path d="M8.5 9 7 6.5M19 16.5s1.8 2 1.8 3.2a1.8 1.8 0 0 1-3.6 0c0-1.2 1.8-3.2 1.8-3.2Z"/>',
  picker: '<path d="m2 22 1-1h3l9-9"/><path d="M3 21v-3l9-9"/><path d="m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z"/>',
  hand: '<path d="M8 12V6.5a1.5 1.5 0 0 1 3 0V11m0-5.5V4.8a1.5 1.5 0 0 1 3 0V11m0-5.2a1.5 1.5 0 0 1 3 0V13m0-4.5a1.5 1.5 0 0 1 3 0V15c0 4-2.5 6.5-6.5 6.5H13c-2 0-3.3-.8-4.5-2.5L4 13.5a1.6 1.6 0 0 1 2.5-2L8 13"/>',
  undo: '<path d="M4 12 9 7m-5 5 5 5M4 12h10a5 5 0 0 1 0 10h-3"/>',
  redo: '<path d="m20 12-5-5m5 5-5 5m5-5H10a5 5 0 0 0 0 10h3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  maximize: '<path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/>',
  grid: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 10h16M4 15h16M10 4v16M15 4v16"/>',
  download: '<path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5"/><path d="M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2"/>',
  trash: '<path d="M4 7h16M9 7V4.8A.8.8 0 0 1 9.8 4h4.4a.8.8 0 0 1 .8.8V7M6.5 7l.9 12.2a1 1 0 0 0 1 .8h7.2a1 1 0 0 0 1-.8L17.5 7M10 11v5M14 11v5"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4.8A.8.8 0 0 1 4 14.2V4.8a.8.8 0 0 1 .8-.8h9.4a.8.8 0 0 1 .8.8V5"/>',
  lock: '<rect x="5" y="10.5" width="14" height="9.5" rx="2.2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/><circle cx="12" cy="15.2" r="1.1" fill="currentColor" stroke="none"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.2 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.2-3.6-8.5S9.6 5.8 12 3.5Z"/>',
  check: '<path d="m4.5 12.5 5 5 10-11"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  search: '<circle cx="10.8" cy="10.8" r="6.3"/><path d="m16 16 4.5 4.5"/>',
  send: '<path d="M21 3 10.2 13.8M21 3l-6.5 18-4.3-7.2L3 9.5 21 3Z"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.4l-1.2 1.2"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.6l1.2-1.2"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  more: '<circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/>',
  numbers: '<circle cx="12" cy="12" r="8.5"/><path d="M10.4 9.6 12.2 8.4v7.2M9 15.8h5"/>',
  hash: '<path d="M9.5 4 7.5 20M16.5 4l-2 16M4 9h16M3.5 15h16"/>',
  frame: '<path d="M4 8.2V5.6A1.6 1.6 0 0 1 5.6 4h2.6M15.8 4h2.6A1.6 1.6 0 0 1 20 5.6v2.6M20 15.8v2.6a1.6 1.6 0 0 1-1.6 1.6h-2.6M8.2 20H5.6A1.6 1.6 0 0 1 4 18.4v-2.6"/><rect x="8.4" y="8.4" width="7.2" height="7.2" rx="1.4" fill="currentColor" stroke="none"/>',
  palette: '<path d="M12 3a9 9 0 1 0 0 18c1.4 0 2.2-.9 2.2-2 0-1-.6-1.5-.6-2.3 0-.9.8-1.6 1.8-1.6h1.8A3.8 3.8 0 0 0 21 11.3C20.6 6.6 16.8 3 12 3Z"/><circle cx="7.8" cy="11" r="1" fill="currentColor" stroke="none"/><circle cx="10.5" cy="7.3" r="1" fill="currentColor" stroke="none"/><circle cx="15" cy="8" r="1" fill="currentColor" stroke="none"/>',
  folder: '<path d="M3.5 7.2A1.7 1.7 0 0 1 5.2 5.5h4l2 2.3h7.6a1.7 1.7 0 0 1 1.7 1.7v7.8a1.7 1.7 0 0 1-1.7 1.7H5.2a1.7 1.7 0 0 1-1.7-1.7V7.2Z"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  logout: '<path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M9 12h11m0 0-3.5-3.5M20 12l-3.5 3.5"/>',
  edit: '<path d="M4 20h4L19 9a2 2 0 0 0-4-4L4 16v4Z"/><path d="m13.5 6.5 4 4"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="9" cy="9.5" r="1.7"/><path d="m4.5 17 4.8-4.6 3.5 3.2 2.7-2.4 4 3.8"/>',
  bead: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3"/>',
  zoomIn: '<circle cx="10.8" cy="10.8" r="6.3"/><path d="m16 16 4.5 4.5M8 10.8h5.6M10.8 8v5.6"/>',
  zoomOut: '<circle cx="10.8" cy="10.8" r="6.3"/><path d="m16 16 4.5 4.5M8 10.8h5.6"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5"/><circle cx="12" cy="8" r="1" fill="currentColor" stroke="none"/>',
  alert: '<path d="M12 4 3 19.5h18L12 4Z"/><path d="M12 10v4.2"/><circle cx="12" cy="17" r="1" fill="currentColor" stroke="none"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.3 8.5A7.5 7.5 0 0 1 19.6 10M17.7 15.5A7.5 7.5 0 0 1 4.4 14"/>',
  wifi: '<path d="M4 9.5a12 12 0 0 1 16 0M7 13a7.5 7.5 0 0 1 10 0M10 16.3a3 3 0 0 1 4 0"/><circle cx="12" cy="19.2" r="1" fill="currentColor" stroke="none"/>',
  wifiOff: '<path d="M4 9.5a12 12 0 0 1 4.2-2.8M11.2 6.1A12 12 0 0 1 20 9.5M7 13a7.5 7.5 0 0 1 2.5-1.7M15.8 12.3A7.5 7.5 0 0 1 17 13M10 16.3a3 3 0 0 1 4 0"/><circle cx="12" cy="19.2" r="1" fill="currentColor" stroke="none"/><path d="m3.5 3.5 17 17"/>',
  play: '<path d="M8 5.5v13l10-6.5-10-6.5Z"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5M3 16l9 5 9-5"/>',
  compass: '<circle cx="12" cy="12" r="8.6"/><path d="m15.6 8.4-2.1 5.1-5.1 2.1 2.1-5.1 5.1-2.1Z"/>',
  file: '<path d="M6 3.5h7l5 5v12H6a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1Z"/><path d="M13 3.5v5h5"/>',
  shield: '<path d="M12 3 5 5.8v5.4c0 4.2 2.9 7.6 7 9.8 4.1-2.2 7-5.6 7-9.8V5.8L12 3Z"/><path d="m9 12 2.2 2.2L15.2 10"/>',
  camera: '<path d="M4 8.5h3l1.5-2.2h7L17 8.5h3v10.2H4V8.5Z"/><circle cx="12" cy="13.2" r="3.2"/>',
  sliders: '<path d="M5 6h14M5 12h14M5 18h14"/><circle cx="9" cy="6" r="2" fill="currentColor"/><circle cx="15" cy="12" r="2" fill="currentColor"/><circle cx="8" cy="18" r="2" fill="currentColor"/>',
  database: '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M18.4 5.6l-1.6 1.6M7.2 16.8l-1.6 1.6"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12"/><circle cx="4" cy="6" r="1" fill="currentColor" stroke="none"/><circle cx="4" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="4" cy="18" r="1" fill="currentColor" stroke="none"/>',
  gear: '<circle cx="12" cy="12" r="3.2"/><path d="m19 12 .1-1.6 1.5-1.2-1.5-2.6-1.8.6-1.4-1-.3-1.9h-3l-.3 1.9-1.4 1-1.8-.6-1.5 2.6 1.5 1.2L5 12l-.1 1.6-1.5 1.2 1.5 2.6 1.8-.6 1.4 1 .3 1.9h3l.3-1.9 1.4-1 1.8.6 1.5-2.6-1.5-1.2L19 12Z"/>',
  bell: '<path d="M6.2 16.5V11a5.8 5.8 0 1 1 11.6 0v5.5l1.6 2.1H4.6l1.6-2.1Z"/><path d="M10 20.4a2.1 2.1 0 0 0 4 0"/>',
  userPlus: '<circle cx="9.5" cy="8" r="3.4"/><path d="M3.5 19.5v-1a4.5 4.5 0 0 1 4.5-4.5h3a4.5 4.5 0 0 1 4.5 4.5v1"/><path d="M18.5 7v6M15.5 10h6"/>',
  gift: '<rect x="3.5" y="8.5" width="17" height="4" rx="1"/><path d="M5 12.5v7a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5v-7M12 8.5V21"/><path d="M12 8.5S10.8 4 8.2 4a2.2 2.2 0 0 0 0 4.5H12Zm0 0S13.2 4 15.8 4a2.2 2.2 0 0 1 0 4.5H12Z"/>',
  line: '<path d="M5.5 18.5 18.5 5.5"/><circle cx="5" cy="19" r="2"/><circle cx="19" cy="5" r="2"/>',
  rect: '<rect x="4" y="5" width="16" height="14" rx="2.2"/>',
  ellipse: '<ellipse cx="12" cy="12" rx="8.4" ry="6.4"/>',
  mirror: '<path d="M12 3.5v17" stroke-dasharray="2.6 2.8"/><path d="M9.6 7 4 12l5.6 5V7ZM14.4 7 20 12l-5.6 5V7Z"/>',
};


export function icon(name, cls = '') {
  const paths = ICONS[name] || ICONS.sparkles;
  return `<svg class="ico ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

export function logoMark(size = 40) {
  const petals = [
    [24, 13.5, '#E8786B'],
    [35.2, 20, '#F0C060'],
    [35.2, 33, '#89A56B'],
    [24, 39.5, '#7DAFC2'],
    [12.8, 33, '#B08BB5'],
    [12.8, 20, '#E99AA8'],
  ];
  const beads = petals
    .map(([cx, cy, color]) => `<circle cx="${cx}" cy="${cy}" r="5.4" fill="${color}" stroke="#3F2A1D" stroke-width="2.1"/><circle cx="${cx}" cy="${cy}" r="1.8" fill="#FFF8EC" stroke="#3F2A1D" stroke-width="1.2"/>`)
    .join('');
  return `<svg class="logo-mark" width="${size}" height="${size}" viewBox="0 0 48 48" aria-hidden="true">
    <rect x="2.5" y="3" width="43" height="43" rx="14" fill="#FFF9EF" stroke="#3F2A1D" stroke-width="2.8"/>
    <path d="M13 11.5 21 14" stroke="#3F2A1D" stroke-width="1.4" stroke-linecap="round" opacity=".28"/>
    ${beads}
    <circle cx="24" cy="26.5" r="4.2" fill="#3F2A1D"/>
    <circle cx="24" cy="26.5" r="1.6" fill="#FFF8EC"/>
  </svg>`;
}

export function brand(link = true) {
  const siteName = (state.config && state.config.site_name) || '豆纸铺';
  const inner = `${logoMark(40)}<span class="brand-text"><strong>${esc(siteName)}</strong><small>PINDOU PAPER</small></span>`;
  return link ? `<a class="brand" href="/" data-link aria-label="${esc(siteName)}首页">${inner}</a>` : `<span class="brand">${inner}</span>`;
}

export function avatar(user, size = 'md') {
  const u = user || {};
  const color = /^#[0-9a-fA-F]{6}$/.test(u.avatar_color || '') ? u.avatar_color : '#D98E5F';
  const emoji = u.avatar_emoji || '🙂';
  const pic = typeof u.avatar_url === 'string' && /^\/media(?:\.php)?\/avatar\/\d+\/[a-f0-9]{16}\.png$/.test(u.avatar_url) ? u.avatar_url : '';
  if (pic) {
    return `<span class="avatar avatar-${size} avatar-img" style="background:${esc(color)}" aria-hidden="true"><img src="${esc(pic)}" alt="" loading="lazy" draggable="false"></span>`;
  }
  return `<span class="avatar avatar-${size}" style="background:${esc(color)}" aria-hidden="true">${esc(emoji)}</span>`;
}

/** 小号作者头像（图纸卡片用），支持图片头像与表情头像 */
export function miniAvatar(owner) {
  const o = owner || {};
  const color = /^#[0-9a-fA-F]{6}$/.test(o.avatar_color || '') ? o.avatar_color : '#D98E5F';
  const pic = typeof o.avatar_url === 'string' && /^\/media(?:\.php)?\/avatar\/\d+\/[a-f0-9]{16}\.png$/.test(o.avatar_url) ? o.avatar_url : '';
  if (pic) {
    return `<span class="mini-avatar has-img" style="background:${esc(color)}"><img src="${esc(pic)}" alt="" loading="lazy" draggable="false"></span>`;
  }
  return `<span class="mini-avatar" style="background:${esc(color)}">${esc(o.avatar_emoji || '🙂')}</span>`;
}

/* ------------------------------------------------------------------ */
/* Toast                                                                */
/* ------------------------------------------------------------------ */

export function toast(message, type = 'info', duration = 3000) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const text = String(message ?? '').trim();
  if (!text) return;
  // 同一句提示还在屏幕上时只重置倒计时，不重复堆叠
  const key = `${type}|${text}`;
  const arm = (el, ms) => {
    clearTimeout(el.__toastHide);
    clearTimeout(el.__toastRemove);
    el.__toastHide = setTimeout(() => {
      el.classList.remove('is-in');
      el.__toastRemove = setTimeout(() => el.remove(), 260);
    }, ms);
  };
  const existing = Array.from(root.children).find((n) => n.dataset.key === key);
  if (existing) {
    el_retrigger(existing);
    arm(existing, duration);
    return;
  }
  // 同时最多保留 3 条，旧的先退场，避免手机端糊成一片
  while (root.children.length >= 3) root.firstElementChild.remove();
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.dataset.key = key;
  const ic = type === 'success' ? 'check' : type === 'error' ? 'alert' : 'sparkles';
  el.innerHTML = `${icon(ic)}<span>${esc(text)}</span>`;
  root.appendChild(el);
  requestAnimationFrame(() => el.classList.add('is-in'));
  arm(el, duration);
  function el_retrigger(node) {
    node.classList.remove('is-in');
    void node.offsetWidth;
    node.classList.add('is-in');
  }
}

/* ------------------------------------------------------------------ */
/* Modal                                                                */
/* ------------------------------------------------------------------ */

const modalStack = [];

function onGlobalModalKey(e) {
  if (e.key !== 'Escape' || !modalStack.length) return;
  const top = modalStack[modalStack.length - 1];
  if (top.dismissible) top.close();
}

export function openModal({ title = '', content = '', className = '', dismissible = true, onMount, onClose, labelledBy = '' } = {}) {
  const root = document.getElementById('modal-root') || document.body;
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `<div class="modal-card ${className}" role="dialog" aria-modal="true" ${labelledBy ? `aria-labelledby="${labelledBy}"` : ''}>
    ${dismissible ? `<button class="modal-x" type="button" aria-label="关闭">${icon('x')}</button>` : ''}
    ${title ? `<h3 class="modal-title" ${labelledBy ? `id="${labelledBy}"` : ''}>${esc(title)}</h3>` : ''}
    <div class="modal-content"></div>
  </div>`;
  const card = overlay.querySelector('.modal-card');
  const body = overlay.querySelector('.modal-content');
  body.innerHTML = content;
  let closed = false;
  const modal = {
    overlay,
    card,
    body,
    dismissible,
    close() {
      if (closed) return;
      closed = true;
      overlay.classList.remove('is-open');
      const idx = modalStack.indexOf(modal);
      if (idx >= 0) modalStack.splice(idx, 1);
      if (!modalStack.length) document.documentElement.classList.remove('modal-open');
      setTimeout(() => overlay.remove(), 200);
      if (typeof onClose === 'function') onClose();
    },
  };
  const xBtn = overlay.querySelector('.modal-x');
  if (xBtn) xBtn.addEventListener('click', () => modal.close());
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay && dismissible) modal.close();
  });
  root.appendChild(overlay);
  modalStack.push(modal);
  if (modalStack.length === 1) document.addEventListener('keydown', onGlobalModalKey);
  document.documentElement.classList.add('modal-open');
  requestAnimationFrame(() => overlay.classList.add('is-open'));
  if (typeof onMount === 'function') onMount(body, modal);
  return modal;
}

export function closeAllModals() {
  [...modalStack].reverse().forEach((m) => m.close());
}

export function confirmDialog({ title = '确定要这样做吗？', message = '', confirmText = '确定', cancelText = '再想想', danger = false, iconName = 'alert' } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const modal = openModal({
      className: 'modal-small',
      content: `<div class="confirm-box">
        <div class="confirm-icon ${danger ? 'is-danger' : ''}">${icon(iconName)}</div>
        <h3 id="confirm-title">${esc(title)}</h3>
        <p>${esc(message)}</p>
        <div class="confirm-actions">
          <button class="btn btn-paper" type="button" data-cancel>${esc(cancelText)}</button>
          <button class="btn ${danger ? 'btn-danger' : 'btn-ink'}" type="button" data-ok>${esc(confirmText)}</button>
        </div>
      </div>`,
      onMount(body, m) {
        body.querySelector('[data-cancel]').addEventListener('click', () => m.close());
        body.querySelector('[data-ok]').addEventListener('click', () => {
          done(true);
          m.close();
        });
        setTimeout(() => body.querySelector('[data-ok]')?.focus(), 30);
      },
      onClose: () => done(false),
    });
    return modal;
  });
}

/* ------------------------------------------------------------------ */
/* 登录 / 注册                                                           */
/* ------------------------------------------------------------------ */

export function authModal({ mode = 'login', message = '', onSuccess, onClose } = {}) {
  let active = mode === 'register' ? 'register' : 'login';
  let settled = false;
  const content = `
    <div class="auth-shell">
      <aside class="auth-art">
        <div class="auth-art-top">${brand(false)}</div>
        <div class="auth-art-mid">
          <span class="hand-tag">WELCOME, BEAD FRIEND</span>
          <h3>把喜欢的东西，<br>一颗一颗拼起来。</h3>
          <p>你的图纸、进度和灵感，都会好好收进专属豆仓。</p>
        </div>
        <div class="auth-beads" aria-hidden="true">
          <span style="background:#E8786B"></span><span style="background:#F0C060"></span><span style="background:#89A56B"></span><span style="background:#7DAFC2"></span><span style="background:#E99AA8"></span>
        </div>
      </aside>
      <div class="auth-main">
        <div class="auth-tabs" role="tablist">
          <button type="button" class="auth-tab" data-auth-tab="login">登录</button>
          <button type="button" class="auth-tab" data-auth-tab="register">注册新账号</button>
        </div>
        ${message ? `<p class="auth-note">${esc(message)}</p>` : ''}
        <form class="auth-form" id="auth-form" novalidate></form>
        <div class="auth-foot">
          <span>${icon('lock')} 密码只保存在本站，不会明文存储</span>
        </div>
      </div>
    </div>`;

  const modal = openModal({
    className: 'modal-auth',
    content,
    dismissible: true,
    onMount(body, m) {
      const form = body.querySelector('#auth-form');
      const renderForm = () => {
        body.querySelectorAll('[data-auth-tab]').forEach((tab) => tab.classList.toggle('is-active', tab.dataset.authTab === active));
        if (active === 'login') {
          form.innerHTML = `
            <label class="field"><span>用户名</span><input name="username" autocomplete="username" placeholder="比如 demo" maxlength="20" required></label>
            <label class="field"><span>密码</span><input name="password" type="password" autocomplete="current-password" placeholder="至少 6 位" maxlength="72" required></label>
            <p class="form-error" data-auth-error></p>
            <button class="btn btn-ink btn-block btn-lg" type="submit">回到我的豆仓 ${icon('arrowRight')}</button>
            <div class="auth-divider"><span>或者先逛逛</span></div>
            <button class="btn btn-paper btn-block" type="button" data-demo-login>${icon('sparkles')} 用体验账号一键进入 <small>demo / pindou123</small></button>`;
        } else {
          form.innerHTML = `
            <label class="field"><span>怎么称呼你</span><input name="display_name" autocomplete="nickname" placeholder="1–16 个字符，之后可以改" maxlength="16" required></label>
            <label class="field"><span>用户名</span><input name="username" autocomplete="username" placeholder="3–20 位小写字母、数字或下划线" maxlength="20" required></label>
            <label class="field"><span>密码</span><input name="password" type="password" autocomplete="new-password" placeholder="6–72 位，记牢它哦" maxlength="72" required></label>
            <p class="form-error" data-auth-error></p>
            <button class="btn btn-ink btn-block btn-lg" type="submit">建一个我的豆仓 ${icon('sparkles')}</button>`;
        }
        const errorEl = form.querySelector('[data-auth-error]');
        const submit = async (payload) => {
          errorEl.textContent = '';
          const btn = form.querySelector('button[type="submit"]');
          if (btn) btn.disabled = true;
          try {
            const res = await api(active === 'login' ? '/auth/login' : '/auth/register', { method: 'POST', body: payload });
            setUser(res.user);
            await refreshMe();
            emitAuth();
            settled = true;
            toast(active === 'login' ? `欢迎回来，${res.user.display_name}` : `豆仓开好啦，欢迎你，${res.user.display_name}`, 'success');
            m.close();
            if (typeof onSuccess === 'function') onSuccess(state.user);
          } catch (err) {
            if (errorEl) errorEl.textContent = err.message || '操作失败，请再试一次';
            if (btn) btn.disabled = false;
          }
        };
        form.onsubmit = (e) => {
          e.preventDefault();
          const fd = new FormData(form);
          const username = String(fd.get('username') || '').trim().toLowerCase();
          const password = String(fd.get('password') || '');
          const displayName = String(fd.get('display_name') || '').trim();
          if (!username || !password) {
            errorEl.textContent = '用户名和密码都要填上哦';
            return;
          }
          if (active === 'register' && !displayName) {
            errorEl.textContent = '给自己起个昵称吧';
            return;
          }
          submit(active === 'login' ? { username, password } : { username, password, display_name: displayName });
        };
        const demoBtn = form.querySelector('[data-demo-login]');
        if (demoBtn) {
          demoBtn.addEventListener('click', () => {
            active = 'login';
            const u = state.config.demo?.username || 'demo';
            const p = state.config.demo?.password || 'pindou123';
            form.querySelector('[name="username"]').value = u;
            form.querySelector('[name="password"]').value = p;
            submit({ username: u, password: p });
          });
        }
        setTimeout(() => form.querySelector('input')?.focus(), 60);
      };
      body.querySelectorAll('[data-auth-tab]').forEach((tab) => {
        tab.addEventListener('click', () => {
          active = tab.dataset.authTab;
          renderForm();
        });
      });
      renderForm();
    },
    onClose: () => {
      if (typeof onClose === 'function') onClose();
    },
  });
  return modal;
}

/**
 * 未登录时弹登录框；已登录直接返回当前用户。
 */
export function ensureLogin(message = '登录后才能继续这一步哦') {
  if (state.user) return Promise.resolve(state.user);
  return new Promise((resolve) => {
    authModal({
      message,
      onSuccess: (user) => resolve(user || state.user),
      onClose: () => resolve(state.user || null),
    });
  });
}

export function askGuestName() {
  const saved = localStorage.getItem('pindou_guest_name') || '';
  return new Promise((resolve) => {
    let settled = false;
    const done = (name) => {
      if (settled) return;
      settled = true;
      const finalName = (name || '').trim().slice(0, 12) || saved || '拼豆搭子';
      localStorage.setItem('pindou_guest_name', finalName);
      resolve(finalName);
    };
    openModal({
      className: 'modal-small',
      dismissible: false,
      content: `<div class="guest-join">
        <div class="guest-join-art">${logoMark(62)}</div>
        <span class="hand-tag">YOU'RE INVITED</span>
        <h3>你收到了一个一起拼豆的邀请</h3>
        <p>留下一个昵称，让朋友在画室里认出你。不需要注册账号也能一起拼。</p>
        <form id="guest-form">
          <label class="field"><span>你的昵称</span><input name="name" maxlength="12" placeholder="比如：爱拼豆的小鱼" value="${esc(saved)}" autocomplete="off" required></label>
          <button class="btn btn-ink btn-block btn-lg" type="submit">进入协作画室 ${icon('arrowRight')}</button>
        </form>
      </div>`,
      onMount(body, m) {
        const form = body.querySelector('#guest-form');
        const input = form.querySelector('input');
        form.addEventListener('submit', (e) => {
          e.preventDefault();
          done(input.value);
          m.close();
        });
        setTimeout(() => input.focus(), 80);
      },
      onClose: () => done(saved),
    });
  });
}

export function getGuestId() {
  let gid = localStorage.getItem('pindou_guest_id');
  if (!gid) {
    gid = 'g_' + randomId(16);
    localStorage.setItem('pindou_guest_id', gid);
  }
  return gid;
}

/**
 * 消息通知面板：好友申请可直接接受/忽略，私聊通知可一键跳到会话。
 */
export function openNotificationsModal() {
  if (!state.user) {
    authModal({ mode: 'login', message: '登录后才能查看消息通知哦' });
    return null;
  }
  const modal = openModal({
    className: 'modal-notices',
    content: '<div class="notices-body" data-notices-body></div>',
    onMount(body) {
      const host = body.querySelector('[data-notices-body]');

      const renderBody = async () => {
        host.innerHTML = spinner('正在看看谁来找你了…');
        let data;
        try {
          data = await api('/notifications');
        } catch (err) {
          host.innerHTML = `<p class="form-error">${esc(err.message || '通知加载失败')}</p>`;
          return;
        }
        const items = Array.isArray(data.items) ? data.items : [];
        const describe = (n) => {
          const a = n.actor ? `<b>${esc(n.actor.display_name)}</b>` : '系统';
          const msg = n.payload && typeof n.payload === 'object' ? n.payload : {};
          if (n.type === 'friend_request') {
            return `${a} 想加你为好友${msg.message ? `：<span class="nt-msg">${esc(msg.message)}</span>` : ''}`;
          }
          if (n.type === 'friend_accept') return `${a} 通过了你的好友申请，现在可以开始聊天了`;
          if (n.type === 'dm') return `${a} 给你发来消息：<span class="nt-msg">${esc(msg.preview || '')}</span>`;
          return `${a} 有新的动态`;
        };
        const actions = (n) => {
          if (!n.actor) return '';
          if (n.type === 'friend_request') {
            if (n.actionable === false) return '';
            return `<div class="nt-actions">
              <button class="btn btn-ink btn-sm" type="button" data-nt-accept="${n.actor.id}">${icon('check')} 接受</button>
              <button class="btn btn-paper btn-sm" type="button" data-nt-reject="${n.actor.id}">${icon('x')} 忽略</button>
            </div>`;
          }
          if (n.type === 'dm' || n.type === 'friend_accept') {
            return `<div class="nt-actions"><a class="btn btn-paper btn-sm" href="/messages?peer=${n.actor.id}" data-link data-nt-close>${icon('chat')} ${n.type === 'dm' ? '回复' : '发消息'}</a></div>`;
          }
          return '';
        };
        const unread = items.filter((i) => !i.read).length;
        host.innerHTML = `<div class="notices-panel">
          <div class="notices-head">
            <span class="notices-count">${unread ? `${unread} 条未读` : '都看完啦'}</span>
            <button class="btn btn-paper btn-sm" type="button" data-nt-readall ${items.length ? '' : 'disabled'}>${icon('check')} 全部标为已读</button>
          </div>
          ${items.length
            ? `<div class="notices-list">${items
                .map(
                  (n) => `<div class="notice-item ${n.read ? '' : 'is-unread'}" data-notice-id="${n.id}">
                    ${n.actor ? avatar(n.actor, 'sm') : `<span class="avatar avatar-sm" style="background:#8FA36B">${icon('bell')}</span>`}
                    <div class="notice-main">
                      <p>${describe(n)}</p>
                      <time>${timeAgo(n.created_at)}</time>
                      ${actions(n)}
                    </div>
                  </div>`
                )
                .join('')}</div>`
            : `<div class="notices-empty">${icon('bell')}<p>还没有新消息。<br>去创作广场逛逛，或搜索用户的唯一 ID 加个拼豆搭子吧。</p></div>`}
        </div>`;
        applyBadgesFromState();
      };

      host.addEventListener('click', async (e) => {
        const link = e.target.closest('[data-nt-close]');
        if (link) modal.close();
        const accept = e.target.closest('[data-nt-accept]');
        const reject = e.target.closest('[data-nt-reject]');
        const readAll = e.target.closest('[data-nt-readall]');
        if (accept) {
          accept.disabled = true;
          try {
            const res = await api(`/friends/${accept.dataset.ntAccept}/accept`, { method: 'POST' });
            toast(res.status === 'friends' ? '你们已经是好友啦，去打个招呼吧' : '已接受好友申请', 'success');
            await refreshSocial();
            renderBody();
          } catch (err) {
            toast(err.message || '操作失败，请重试', 'error');
            accept.disabled = false;
          }
        } else if (reject) {
          reject.disabled = true;
          try {
            await api(`/friends/${reject.dataset.ntReject}/reject`, { method: 'POST' });
            toast('已忽略这条好友申请', 'info');
            await refreshSocial();
            renderBody();
          } catch (err) {
            toast(err.message || '操作失败，请重试', 'error');
            reject.disabled = false;
          }
        } else if (readAll) {
          readAll.disabled = true;
          try {
            await api('/notifications/read', { method: 'POST', body: { ids: 'all' } });
            await refreshSocial();
            host.querySelectorAll('.notice-item.is-unread').forEach((el) => el.classList.remove('is-unread'));
            const count = host.querySelector('.notices-count');
            if (count) count.textContent = '都看完啦';
            toast('已全部标为已读', 'success', 1600);
          } catch (err) {
            toast(err.message || '操作失败，请重试', 'error');
            readAll.disabled = false;
          }
        }
      });

      // 打开面板视为查看了最新通知：先展示未读高亮，再把未读角标清掉
      (async () => {
        await renderBody();
        try {
          await api('/notifications/read', { method: 'POST', body: { ids: 'all' } });
          await refreshSocial();
        } catch (err) {
          /* 忽略 */
        }
      })();
    },
  });
  return modal;
}

function applyBadgesFromState() {
  try {
    window.dispatchEvent(new CustomEvent('pindou:social'));
  } catch (err) {
    /* 忽略 */
  }
}

/* ------------------------------------------------------------------ */
/* 导航栏                                                               */
/* ------------------------------------------------------------------ */

const NAV_ITEMS = [
  ['home', '/', '首页'],
  ['create', '/create', '照片变图纸'],
  ['explore', '/explore', '创作广场'],
  ['studio', '/studio', '我的豆仓'],
];

const NOTICE_TONE_META = {
  info: { label: '站点公告', icon: 'sparkles' },
  good: { label: '好消息', icon: 'check' },
  warn: { label: '注意', icon: 'alert' },
  urgent: { label: '重要提醒', icon: 'bell' },
};

export function noticeTime(ts) {
  const d = new Date((Number(ts) || 0) * 1000);
  if (!Number.isFinite(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 站点公告列表弹窗（顶栏公告条点击后查看全部） */
export function openAnnouncementsModal(list = []) {
  const items = (Array.isArray(list) ? list : []).filter((n) => n && String(n.body || '').trim());
  if (!items.length) return;
  const content = `<div class="notice-list">
    ${items.map((n) => {
      const tone = ['good', 'warn', 'urgent'].includes(n.tone) ? n.tone : 'info';
      const meta = NOTICE_TONE_META[tone];
      return `<article class="notice-item tone-${tone}">
        <div class="notice-item-head">
          <span class="notice-tone">${icon(meta.icon)} ${esc(meta.label)}</span>
          ${Number(n.pinned) ? `<span class="notice-pin">${icon('layers')} 置顶</span>` : ''}
          <span class="notice-time">${esc(noticeTime(n.created_at || n.updated_at))}</span>
        </div>
        ${n.title ? `<h4>${esc(n.title)}</h4>` : ''}
        <p>${esc(n.body).replace(/\n/g, '<br>')}</p>
      </article>`;
    }).join('')}
  </div>`;
  openModal({ title: '豆纸铺公告', className: 'modal-announce', content });
}

export function mountHeader(active = 'home') {
  const header = document.getElementById('site-header');
  if (!header) return;
  header.dataset.active = active;
  if (header.__authAbort) header.__authAbort.abort();
  const ac = new AbortController();
  header.__authAbort = ac;
  const user = state.user;
  const isAdmin = !!(user && user.role === 'admin');
  const notices = Array.isArray(state.config?.announcements) ? state.config.announcements : [];
  const legacyNotice = String(state.config?.announcement || '').trim();
  const noticeKey = notices.length ? 'n:' + notices.map((n) => `${n.id}:${n.updated_at}`).join('.') : legacyNotice;
  const topNotice = notices[0] || (legacyNotice ? { id: 0, title: '', body: legacyNotice, tone: 'info', pinned: false } : null);
  const notice = topNotice ? String(topNotice.body || '').trim() : '';
  let noticeDismissed = false;
  try {
    noticeDismissed = notice !== '' && sessionStorage.getItem('pindou_notice_off') === noticeKey;
  } catch (err) {
    /* 忽略隐私模式 */
  }
  const noticeTone = ['good', 'warn', 'urgent'].includes(topNotice?.tone) ? topNotice.tone : 'info';
  const noticeTitle = topNotice && topNotice.title ? `<b class="sa-title">${esc(topNotice.title)}</b>` : '';
  header.innerHTML = `
    <div class="container nav-wrap">
      ${brand(true)}
      <button class="nav-toggle" type="button" data-nav-toggle aria-label="展开导航">${icon('grid')}</button>
      <nav class="site-nav" aria-label="主导航">
        ${NAV_ITEMS.map(([key, href, label]) => `<a href="${href}" data-link class="${active === key ? 'is-active' : ''}">${label}</a>`).join('')}
        <div class="nav-mobile-extra">
          ${user
            ? `<button type="button" data-open-theme>${icon('palette')} 外观与配色</button>
               ${isAdmin ? `<a href="/admin" data-link>${icon('shield')} 管理员后台</a>` : ''}
               <button type="button" data-logout>${icon('logout')} 退出登录</button>`
            : `<button type="button" data-open-auth>${icon('sparkles')} 登录 / 注册</button>
               <button type="button" data-open-theme>${icon('palette')} 外观与配色</button>`}
        </div>
      </nav>
      <div class="nav-actions">
        ${user
          ? `<a class="icon-btn nav-social" href="/friends" data-link title="好友" aria-label="好友">${icon('users')}<span class="nav-badge" data-badge="friends" hidden></span></a>
             <a class="icon-btn nav-social" href="/messages" data-link title="私聊消息" aria-label="私聊消息">${icon('chat')}<span class="nav-badge" data-badge="messages" hidden></span></a>
             <button class="icon-btn nav-social" type="button" data-open-notices title="消息通知" aria-label="消息通知">${icon('bell')}<span class="nav-badge" data-badge="notices" hidden></span></button>
             <a class="nav-user" href="/studio" data-link title="进入我的豆仓">
               ${avatar(user, 'sm')}<span class="nav-user-name">${esc(user.display_name)}</span>
             </a>
             <button class="icon-btn" type="button" data-open-theme title="外观与配色" aria-label="外观与配色">${icon('palette')}</button>
             ${isAdmin ? `<a class="icon-btn nav-admin" href="/admin" data-link title="管理员后台" aria-label="管理员后台">${icon('shield')}</a>` : ''}
             <a class="btn btn-ink btn-sm nav-create" href="/create" data-link>${icon('plus')} 开始创作</a>
             <button class="icon-btn" type="button" data-logout title="退出登录" aria-label="退出登录">${icon('logout')}</button>`
          : `<button class="btn btn-paper btn-sm" type="button" data-open-auth>登录</button>
             <button class="icon-btn" type="button" data-open-theme title="外观与配色" aria-label="外观与配色">${icon('palette')}</button>
             <a class="btn btn-ink btn-sm nav-create" href="/create" data-link>${icon('sparkles')} 免费做图纸</a>`}
      </div>
    </div>
    ${notice && !noticeDismissed ? `<div class="site-announce tone-${noticeTone}" data-announce role="status"><button type="button" class="sa-text" data-announce-open>${icon(noticeTone === 'urgent' ? 'bell' : noticeTone === 'warn' ? 'alert' : 'sparkles')} ${noticeTitle}<span class="sa-body">${esc(notice)}</span></button>${notices.length > 1 ? `<button type="button" class="sa-more" data-announce-open>共 ${notices.length} 条公告</button>` : ''}<button type="button" class="sa-close" data-announce-close aria-label="关闭公告">${icon('x')}</button></div>` : ''}`;
  header.querySelector('[data-nav-toggle]')?.addEventListener('click', () => header.classList.toggle('nav-open'));
  header.querySelectorAll('.site-nav a').forEach((a) => a.addEventListener('click', () => header.classList.remove('nav-open')));
  header.querySelectorAll('[data-open-auth]').forEach((btn) => btn.addEventListener('click', () => authModal({ mode: 'login' })));
  header.querySelectorAll('[data-open-theme]').forEach((btn) =>
    btn.addEventListener('click', () => window.dispatchEvent(new CustomEvent('pindou:open-theme')))
  );
  header.querySelectorAll('[data-announce-close]').forEach((btn) =>
    btn.addEventListener('click', () => {
      try {
        sessionStorage.setItem('pindou_notice_off', noticeKey);
      } catch (err) {
        /* 忽略 */
      }
      header.querySelector('[data-announce]')?.remove();
    })
  );
  header.querySelectorAll('[data-announce-open]').forEach((btn) =>
    btn.addEventListener('click', () => openAnnouncementsModal(notices.length ? notices : [topNotice]))
  );
  header.querySelectorAll('[data-logout]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      try {
        await api('/auth/logout', { method: 'POST' });
      } catch (err) {
        /* 忽略退出时网络错误 */
      }
      setUser(null);
      emitAuth();
      toast('已退出登录，你的图纸都还在豆仓里', 'info');
    })
  );
  header.querySelectorAll('[data-open-notices]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (btn.dataset.busy) return;
      btn.dataset.busy = '1';
      try {
        await openNotificationsModal();
      } finally {
        delete btn.dataset.busy;
      }
    });
  });
  // 顶栏好友 / 私聊 / 通知角标
  const applyBadges = () => {
    if (!header.isConnected) return;
    const s = state.social || {};
    const paint = (name, n) => {
      const el = header.querySelector(`[data-badge="${name}"]`);
      if (!el) return;
      const num = Number(n) || 0;
      el.hidden = num <= 0;
      el.textContent = num > 99 ? '99+' : String(num);
    };
    paint('friends', s.friend_requests);
    paint('messages', s.unread_messages);
    paint('notices', s.unread_notifications);
  };
  applyBadges();
  window.addEventListener('pindou:social', applyBadges, { signal: ac.signal });
  if (user) {
    const tick = async () => {
      if (document.hidden || !state.user) return;
      await refreshSocial({ silent: true });
      applyBadges();
    };
    const timer = setInterval(tick, 22000);
    ac.signal.addEventListener('abort', () => clearInterval(timer));
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) tick();
    }, { signal: ac.signal });
  }
  window.addEventListener('pindou:auth', () => mountHeader(active), { signal: ac.signal });
  // 资料里的头像/昵称更新后只重绘顶栏，不打断当前页面与弹窗
  window.addEventListener('pindou:profile', () => mountHeader(active), { signal: ac.signal });
}

/* ------------------------------------------------------------------ */
/* 图纸卡片                                                             */
/* ------------------------------------------------------------------ */

export function patternCard(p, idx = 0, opts = {}) {
  const owner = p.owner || {};
  const tags = Array.isArray(p.tags) ? p.tags : [];
  return `<article class="pattern-card tilt-${idx % 4}" data-pattern-id="${p.id}">
    <div class="pc-cover">
      ${opts.ribbon ? `<span class="pc-ribbon">${esc(opts.ribbon)}</span>` : ''}
      <a href="/pattern/${p.id}" data-link aria-label="查看《${esc(p.title)}》">
        <img src="${esc(p.cover)}" alt="${esc(p.title)} 的拼豆图纸封面" loading="lazy" draggable="false">
      </a>
      <button class="pc-like ${p.liked ? 'is-liked' : ''}" type="button" data-like="${p.id}" aria-label="喜欢这张图纸">
        ${icon(p.liked ? 'heartFill' : 'heart')}<span>${fmtNum(p.likes)}</span>
      </button>
    </div>
    <div class="pc-body">
      <div class="pc-tags">${tags.slice(0, 2).map((t) => `<span class="tag">#${esc(t)}</span>`).join('')}${p.width ? `<span class="pc-size">${p.width}×${p.height}</span>` : ''}</div>
      <h3 class="pc-title"><a href="/pattern/${p.id}" data-link>${esc(p.title)}</a></h3>
      <div class="pc-meta">
        <span class="pc-author">
          ${miniAvatar(owner)}
          ${esc(owner.display_name || '拼豆搭子')}
        </span>
        <span class="pc-stat">${icon('heart', 'ico-xs')} ${fmtNum(p.forks || 0)} 人复刻</span>
      </div>
    </div>
  </article>`;
}

function paintLikeButton(btn, item) {
  btn.classList.toggle('is-liked', !!item.liked);
  btn.innerHTML = `${icon(item.liked ? 'heartFill' : 'heart')}<span>${fmtNum(item.likes)}</span>`;
  btn.classList.remove('pop');
  void btn.offsetWidth;
  btn.classList.add('pop');
}

export function bindLikeButtons(root, items, onChange) {
  const handler = async (e) => {
    const btn = e.target.closest('[data-like]');
    if (!btn || !root.contains(btn)) return;
    e.preventDefault();
    e.stopPropagation();
    const id = Number(btn.dataset.like);
    const item = items.find((x) => Number(x.id) === id);
    if (!item || btn.dataset.busy) return;
    const user = await ensureLogin('登录后就能给喜欢的图纸点小心心啦');
    if (!user) return;
    btn.dataset.busy = '1';
    try {
      const res = await api(`/patterns/${id}/like`, { method: 'POST' });
      item.liked = res.liked;
      item.likes = res.likes;
      root.querySelectorAll(`[data-like="${id}"]`).forEach((b) => paintLikeButton(b, item));
      if (typeof onChange === 'function') onChange(item);
    } catch (err) {
      toast(err.message || '操作失败，请再试一次', 'error');
    } finally {
      delete btn.dataset.busy;
    }
  };
  root.addEventListener('click', handler);
  return () => root.removeEventListener('click', handler);
}

export function emptyState({ iconName = 'folder', title, text, action = '' }) {
  return `<div class="empty-state">
    <div class="empty-illo">${icon(iconName)}</div>
    <h3>${esc(title)}</h3>
    <p>${esc(text)}</p>
    ${action}
  </div>`;
}

export function siteFooter() {
  return `<footer class="site-footer">
    <div class="container footer-inner">
      <div class="footer-brand">
        ${brand(true)}
        <p>${esc((state.config && state.config.site_tagline) || '用一颗一颗豆子，把日子拼成喜欢的样子。')}</p>
      </div>
      <div class="footer-links">
        <div><b>开始拼豆</b><a href="/create" data-link>照片变图纸</a><a href="/explore" data-link>创作广场</a><a href="/studio" data-link>我的豆仓</a></div>
        <div><b>小提示</b><span>29×29 为一小块板</span><span>拼好后盖纸中温熨烫</span><span>数据保存在本站豆仓</span></div>
      </div>
    </div>
    <div class="container footer-bottom"><span>© ${new Date().getFullYear()} 豆纸铺 · Pindou Paper</span><span>手作一点，慢一点，也没关系。</span></div>
  </footer>`;
}

export function spinner(text = '正在加载…') {
  return `<div class="loading-block"><span class="spinner" aria-hidden="true"></span><span>${esc(text)}</span></div>`;
}
