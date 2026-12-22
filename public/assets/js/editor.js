/**
 * 画室编辑器：拼豆画布绘制、色板、保存进度、多人实时协作与聊天。
 *
 * 数据流：
 * - 本地 cells 数组是完整设计（图纸）颜色；只有油漆桶改色/裁剪等设计改动才记成 [索引, 颜色] 的增量操作
 * - 云拼豆填色进度放在 placed 位图里：未填色的格子显示半透明图纸 + 底部色号，
 *   填完色的格子显示成拼好的豆子；进度以 set/clear 增量 POST /patterns/{id}/progress 保存
 * - 错色豆子不改设计色：放到格子上、与图纸颜色不同的豆子记在 beadColors 覆盖表里（随进度一起保存），
 *   右键/橡皮取下后覆盖消失，图纸原本的颜色（如 F18）立刻回来
 * - 操作先进入 pending / pendingMarks / pendingTints 队列，防抖后落库
 * - 落库成功后由实时服务广播（或对方轮询拉到）给其他成员
 * - 所有修改都以服务端 SQLite 为权威，操作是“绝对值赋值 / 位操作”，重复应用结果一致
 */
import { api } from './api.js';
import { state } from './state.js';
import {
  icon, esc, fmtNum, fmtDate, toast, openModal, askGuestName, getGuestId, spinner, brand,
  $, $$, clamp, randomId, clockTime, isTypingTarget,
} from './ui.js';
import {
  countsFromCells, statsFromCells, boardsCount, defaultColorIndex,
  exportPatternJson, exportPatternPng, exportCellSize, inkFor, shadeHex, SERIES, BOARD,
  drawPatternCell, drawGuideCell, drawHighlightWash, drawHighlightOutline, HIGHLIGHT_WASH_ALPHA,
  CELL_STYLES, normalizeCellStyle, numberLabels, drawBeadNumber,
} from './pixel.js';
import { Collab } from './collab.js';
import { copyText, inviteLinkFor, openShareModal, openPublishModal } from './share.js';
import { openFlashcardExport } from './card.js';

const PI2 = Math.PI * 2;
const MAX_UNDO = 60;
const VIEW_PREFS_KEY = 'pindou_editor_view_v2';

/* ------------------------------------------------------------------ */
/* 云拼豆填色进度（base64 位图，每格 1 bit）与画布显示开关               */
/* ------------------------------------------------------------------ */

/** 把服务端的 base64 进度位图解码成 0/1 数组（1 = 已填色/已拼成豆子） */
function decodeProgressBits(b64, total) {
  const bits = new Uint8Array(total);
  if (!b64) return bits;
  let raw;
  try {
    raw = atob(String(b64));
  } catch (err) {
    return bits;
  }
  const n = Math.min(total, raw.length * 8);
  for (let i = 0; i < n; i++) {
    if ((raw.charCodeAt(i >> 3) >> (i & 7)) & 1) bits[i] = 1;
  }
  return bits;
}

/** 错色豆子覆盖表：服务端 JSON（{格索引: 色号索引}）或对象 → Map；只收合法格与合法色号 */
function decodeBeadColors(raw, total, paletteSize) {
  const map = new Map();
  let obj = raw;
  if (typeof raw === 'string') {
    if (!raw) return map;
    try {
      obj = JSON.parse(raw);
    } catch (err) {
      return map;
    }
  }
  if (!obj || typeof obj !== 'object') return map;
  Object.keys(obj).forEach((k) => {
    const i = Number(k);
    const c = Number(obj[k]);
    if (Number.isInteger(i) && i >= 0 && i < total && Number.isInteger(c) && c >= 0 && c < paletteSize) map.set(i, c);
  });
  return map;
}

/** 画布显示开关：图纸引导层（半透明色块+色号）、色号、网格、成品预览、对称模式；存在本机 */
const MIRROR_MODES = ['off', 'h', 'v', 'hv'];
const MIRROR_LABELS = { off: '对称', h: '左右', v: '上下', hv: '四向' };

function loadViewPrefs() {
  const prefs = { guide: true, codes: true, grid: true, preview: false, numbers: false, colorNumbers: false, highlight: false, mirror: 'off' };
  try {
    const raw = JSON.parse(localStorage.getItem(VIEW_PREFS_KEY) || '{}');
    Object.keys(prefs).forEach((k) => {
      if (k === 'mirror') {
        if (MIRROR_MODES.includes(raw.mirror)) prefs.mirror = raw.mirror;
      } else if (typeof raw[k] === 'boolean') {
        prefs[k] = raw[k];
      }
    });
  } catch (err) {
    /* 忽略隐私模式 */
  }
  return prefs;
}

function saveViewPrefs(prefs) {
  try {
    localStorage.setItem(VIEW_PREFS_KEY, JSON.stringify(prefs));
  } catch (err) {
    /* 忽略隐私模式 */
  }
}

/** 画布左上「画布显示」悬浮开关组的展开/收起状态（宽屏默认展开、窄屏默认收起，记在本机） */
const VIEW_PANEL_KEY = 'pindou_editor_view_dock_v2';

function loadViewPanelOpen() {
  try {
    const raw = localStorage.getItem(VIEW_PANEL_KEY);
    if (raw === '1') return true;
    if (raw === '0') return false;
  } catch (err) {
    /* 忽略隐私模式 */
  }
  // 手机等窄屏先收成小胶囊，点一下再展开，避免一进画室就挡住画布
  return typeof window !== 'undefined' ? window.innerWidth > 860 : true;
}

function saveViewPanelOpen(open) {
  try {
    localStorage.setItem(VIEW_PANEL_KEY, open ? '1' : '0');
  } catch (err) {
    /* 忽略隐私模式 */
  }
}

/* ------------------------------------------------------------------ */
/* 小工具                                                               */
/* ------------------------------------------------------------------ */

function roundRect(g, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  g.beginPath();
  g.moveTo(x + rr, y);
  g.arcTo(x + w, y, x + w, y + h, rr);
  g.arcTo(x + w, y + h, x, y + h, rr);
  g.arcTo(x, y + h, x, y, rr);
  g.arcTo(x, y, x + w, y, rr);
  g.closePath();
}

function firstChar(name) {
  const chars = Array.from(String(name || '豆').trim());
  return chars[0] || '豆';
}

function clientIdFor(patternId) {
  const key = `pindou_cid_${patternId}`;
  let cid = localStorage.getItem(key);
  if (!cid || cid.length < 6) {
    cid = 'c' + randomId(14);
    localStorage.setItem(key, cid);
  }
  return cid;
}

/** 只接受本站头像地址，避免把任意 URL 塞进 <img> */
function safeAvatar(url) {
  return typeof url === 'string' && /^\/media(?:\.php)?\/avatar\/\d+\/[a-f0-9]{16}\.png$/.test(url) ? url : '';
}

/** 样式预览用：从调色板里挑 8 个最鲜明的颜色 */
function pickStyleTestColors(palette) {
  const colorful = [];
  (palette || []).forEach((c, i) => {
    const hex = String(c.hex || '');
    if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return;
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const sat = mx === 0 ? 0 : (mx - mn) / mx;
    if (sat > 0.35 && mx > 90) colorful.push({ i, sat });
  });
  colorful.sort((a, b) => b.sat - a.sat);
  const out = [];
  const step = Math.max(1, Math.floor(colorful.length / 8));
  for (let k = 0; k < colorful.length && out.length < 8; k += step) out.push(colorful[k].i);
  return out.length ? out : [0, 1, 2, 3, 4, 5, 6, 7];
}

/** 房间密码输入弹窗：返回 { ok, ticket } */
function askRoomPassword(patternId, token, reason = '') {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    openModal({
      className: 'modal-small modal-form modal-room-lock',
      dismissible: false,
      content: `<div class="profile-form room-lock-form">
        <div class="room-lock-ico">${icon('lock')}</div>
        <span class="hand-tag">ROOM LOCKED</span>
        <h3>这间画室上了锁</h3>
        <p class="rl-sub">${esc(reason || '主人给画室设置了房间密码，输入正确的密码才能进入一起协作。可以找主人要一下密码哦。')}</p>
        <form id="room-lock-form" novalidate>
          <label class="field"><span>房间密码 <em>4–32 位</em></span><input name="password" type="password" maxlength="32" placeholder="输入房间密码" autocomplete="off" required></label>
          <p class="form-error" data-rl-error></p>
          <div class="modal-actions">
            <button class="btn btn-paper" type="button" data-rl-cancel>先不进了</button>
            <button class="btn btn-ink" type="submit">${icon('check')} 解锁并进入</button>
          </div>
        </form>
      </div>`,
      onMount(body, m) {
        const form = body.querySelector('#room-lock-form');
        const input = form.querySelector('input');
        const errEl = body.querySelector('[data-rl-error]');
        const btn = form.querySelector('button[type="submit"]');
        body.querySelector('[data-rl-cancel]').addEventListener('click', () => {
          m.close();
          finish({ ok: false, ticket: '' });
        });
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const password = (input.value || '').trim();
          if (!password) {
            errEl.textContent = '先输入房间密码';
            input.focus();
            return;
          }
          btn.disabled = true;
          errEl.textContent = '';
          try {
            const res = await api(`/patterns/${patternId}/room-unlock`, {
              method: 'POST',
              body: { password, ...(token ? { token } : {}) },
            });
            finish({ ok: true, ticket: res.room_ticket || '' });
            m.close();
          } catch (err) {
            errEl.textContent = err?.message || '密码不对，再想想？';
            btn.disabled = false;
            input.select();
          }
        });
        setTimeout(() => input.focus(), 80);
      },
      onClose: () => finish({ ok: false, ticket: '' }),
    });
  });
}

function banRemainLabel(until, permanent = false) {
  const t = Number(until) || 0;
  if (permanent || t < 0) return '永久封禁';
  const sec = Math.max(0, t - Math.floor(Date.now() / 1000));
  if (sec >= 86400) return `剩余 ${Math.ceil(sec / 86400)} 天`;
  if (sec >= 3600) return `剩余 ${Math.floor(sec / 3600)} 小时 ${Math.ceil((sec % 3600) / 60)} 分`;
  if (sec >= 60) return `剩余 ${Math.ceil(sec / 60)} 分钟`;
  return '即将到期';
}

/* ------------------------------------------------------------------ */
/* 入口                                                                 */
/* ------------------------------------------------------------------ */

export async function renderEditor(root, ctx, rawId, query) {
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    ctx?.replace?.('/studio');
    return;
  }
  const inviteToken = query?.get('room') || query?.get('token') || '';

  root.innerHTML = `<div class="page editor-page"><div class="editor-loading">${spinner('正在把画室铺开…')}</div></div>`;

  const renderDenied = (err) => {
    const denied = err?.status === 403 || err?.status === 404;
    root.innerHTML = `<div class="page editor-denied-page">
      <div class="editor-denied">
        <div class="denied-top">${brand(true)}</div>
        <div class="access-denied">
          <div class="denied-illo">${icon(denied ? 'lock' : 'alert')}</div>
          <span class="hand-tag">${denied ? 'STUDIO ACCESS' : 'OOPS'}</span>
          <h1>${denied ? '这间画室暂时进不去' : '画室没有打开'}</h1>
          <p>${esc(err?.message || '可能邀请链接不完整，或者主人暂时关闭了协作。')}</p>
          <div class="denied-actions">
            <a class="btn btn-ink" href="/studio" data-link>${icon('folder')} 回我的豆仓</a>
            <a class="btn btn-paper" href="/explore" data-link>${icon('compass')} 去创作广场逛逛</a>
          </div>
        </div>
      </div>
    </div>`;
    ctx?.setTitle?.('画室打不开 · 豆纸铺');
  };

  let p;
  let roomTicket = '';
  const fetchDetail = async () => {
    const params = [];
    if (inviteToken) params.push(`token=${encodeURIComponent(inviteToken)}`);
    if (roomTicket) params.push(`room_ticket=${encodeURIComponent(roomTicket)}`);
    const qs = params.length ? `?${params.join('&')}` : '';
    return (await api(`/patterns/${id}${qs}`)).pattern;
  };
  try {
    p = await fetchDetail();
  } catch (err) {
    if (err && err.code === 'room_locked' && inviteToken) {
      // 这间画室设置了房间密码：先解锁，再带着房间票据重新读取图纸
      const unlocked = await askRoomPassword(id, inviteToken);
      if (unlocked.ok) {
        roomTicket = unlocked.ticket;
        try {
          p = await fetchDetail();
        } catch (err2) {
          renderDenied(err2);
          return;
        }
      } else {
        renderDenied({ status: 403, message: '这间画室设置了房间密码，输入正确的密码才能进入。' });
        return;
      }
    } else {
      renderDenied(err);
      return;
    }
  }

  // 没有编辑权限（广场公开图纸 / 私密图纸）：回到围观页
  if (!p.can_edit) {
    ctx?.replace?.(`/pattern/${id}${inviteToken ? `?room=${encodeURIComponent(inviteToken)}` : ''}`);
    return;
  }

  const isOwner = p.role === 'owner';
  const token = isOwner ? '' : inviteToken || p.collab_token || '';

  // 访客需要先留一个昵称，画室里的成员才认得出他
  let identity;
  if (isOwner && state.user) {
    identity = { clientId: clientIdFor(id), name: state.user.display_name, color: state.user.avatar_color, guestId: '', role: 'owner', avatar: safeAvatar(state.user.avatar_url), actorKey: 'u:' + state.user.id };
  } else if (state.user) {
    identity = { clientId: clientIdFor(id), name: state.user.display_name, color: state.user.avatar_color, guestId: 'u' + state.user.id, role: 'guest', avatar: safeAvatar(state.user.avatar_url), actorKey: 'u:' + state.user.id };
  } else {
    const name = await askGuestName();
    identity = { clientId: clientIdFor(id), name, color: '#8FA36B', guestId: getGuestId(), role: 'guest', avatar: '', actorKey: '' };
  }

  /* ----------------------------- 运行时状态 ----------------------------- */

  const W = Math.max(1, Number(p.width) || 1);
  const H = Math.max(1, Number(p.height) || 1);
  const total = W * H;
  const palette = state.palette;

  let cells = new Array(total).fill(-1);
  if (Array.isArray(p.cells)) {
    for (let i = 0; i < total; i++) {
      const v = Number(p.cells[i]);
      cells[i] = Number.isInteger(v) && v >= 0 && v < palette.length ? v : -1;
    }
  }

  // 云拼豆填色进度：0 = 还没填（显示半透明图纸 + 底部色号），1 = 已填色（画成拼好的豆子）
  let placed = decodeProgressBits(String(p.progress || ''), total);
  // 错色豆子覆盖：格子 index -> 放上去的豆子颜色（覆盖不写入 cells，取下豆子后恢复图纸原本颜色）
  let beadColors = decodeBeadColors(String(p.bead_colors || ''), total, palette.length);
  let progressRev = Number(p.progress_rev) || 0;
  let placedCount = 0;
  const viewPrefs = loadViewPrefs();
  let viewPanelOpen = loadViewPanelOpen();

  let rev = Number(p.revision) || 1;
  let editable = true;
  let disposed = false;
  let destroyed = false;
  let pattern = { ...p, cell_style: normalizeCellStyle(p.cell_style) };
  let frozen = !!p.collab_frozen;
  let ownerAway = !!p.owner_away;
  let kickedOut = false;
  let muted = false;
  let leaving = false;
  let readonlyCode = '';
  let stepSeq = 0;
  // 强制阅读弹窗：同一会话里同一条通知只弹一次
  let seenNotices = new Set();
  try {
    const rawSeen = sessionStorage.getItem(`pindou_room_notice_${id}`);
    if (rawSeen) seenNotices = new Set(JSON.parse(rawSeen).map(Number).filter(Boolean));
  } catch (err) {
    /* 忽略隐私模式 */
  }

  const tool = { current: 'pencil', color: defaultColorIndex(cells, palette), zoom: 1, panX: 0, panY: 0 };
  const view = { W: 0, H: 0, cell: 16, fit: 16, ox: 0, oy: 0 };
  const hover = { ix: -1, iy: -1 };
  let dpr = Math.min(2, window.devicePixelRatio || 1);

  const pending = new Map();
  /** 还没提交的填色进度：格索引 -> 0/1 */
  const pendingMarks = new Map();
  /** 还没提交的错色豆子覆盖：格索引 -> 色号索引（-1 表示去掉覆盖、回到图纸设计色） */
  const pendingTints = new Map();
  const appliedOpIds = new Set();
  const undoStack = [];
  const redoStack = [];
  let stroke = null;
  let panDrag = null;
  let spaceHeld = false;
  let saving = false;
  let saveTimer = null;
  let retryDelay = 800;
  let saveState = 'saved';
  let lastSavedAt = Number(p.updated_at) || 0;

  let members = [];
  let presenceTimer = null;
  const cursors = new Map();
  let cursorTimer = null;
  let lastCursorSent = 0;
  let lastCursorCell = '';

  let messages = [];
  let lastMessageId = 0;
  let chatUnread = 0;
  let sideTab = 'palette';
  let seriesFilter = 'all';
  let paletteQuery = '';
  let usageCounts = [];
  let countsMap = new Map();
  let activityTimer = null;

  let collab = null;
  let collabRetryTimer = null;
  let resizeObserver = null;
  let drawQueued = false;
  let statsQueued = false;

  const beadCache = new Map();
  const styleOf = (idx) => {
    if (!beadCache.has(idx)) {
      const hex = palette[idx]?.hex || '#CCCCCC';
      beadCache.set(idx, {
        base: hex,
        rim: shadeHex(hex, -0.28),
        light: shadeHex(hex, 0.38),
        dark: shadeHex(hex, -0.48),
        code: palette[idx]?.code || '',
      });
    }
    return beadCache.get(idx);
  };

  /** 当前格子上实际放着的豆子颜色：错色覆盖优先，否则就是图纸设计色；都没有返回 -1 */
  const beadIndexAt = (i) => {
    const o = beadColors.get(i);
    if (o !== undefined && palette[o]) return o;
    return cells[i] >= 0 ? cells[i] : -1;
  };

  /* ----------------------------- 对称与形状工具 ----------------------------- */

  const isShapeTool = (name) => name === 'line' || name === 'rect' || name === 'ellipse';
  const mirrorMode = () => (MIRROR_MODES.includes(viewPrefs.mirror) ? viewPrefs.mirror : 'off');

  /** 一个格子（以及它在对称模式下对应的镜像格） */
  function mirrorPoints(ix, iy) {
    const pts = [[ix, iy]];
    const m = mirrorMode();
    if (m === 'off') return pts;
    const mx = W - 1 - ix;
    const my = H - 1 - iy;
    const useX = m === 'h' || m === 'hv';
    const useY = m === 'v' || m === 'hv';
    if (useX && mx !== ix) pts.push([mx, iy]);
    if (useY && my !== iy) pts.push([ix, my]);
    if (useX && useY && mx !== ix && my !== iy) pts.push([mx, my]);
    return pts;
  }

  /** 画笔 / 橡皮在对称模式下同时对镜像位置落笔 */
  function paintMirrored(idx, erase) {
    const ix = idx % W;
    const iy = (idx - ix) / W;
    let changed = false;
    for (const [x, y] of mirrorPoints(ix, iy)) {
      if (paintAt(y * W + x, erase)) changed = true;
    }
    return changed;
  }

  /** 两点之间的整数格（Bresenham 直线） */
  function lineCells(x0, y0, x1, y1) {
    const out = [];
    let dx = Math.abs(x1 - x0);
    let sx = x0 < x1 ? 1 : -1;
    let dy = -Math.abs(y1 - y0);
    let sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (let guard = 0; guard < 2000; guard++) {
      out.push([x0, y0]);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        x0 += sx;
      }
      if (e2 <= dx) {
        err += dx;
        y0 += sy;
      }
    }
    return out;
  }

  /** 实心矩形覆盖的格子 */
  function rectCells(x0, y0, x1, y1) {
    const out = [];
    const ax = Math.min(x0, x1);
    const bx = Math.max(x0, x1);
    const ay = Math.min(y0, y1);
    const by = Math.max(y0, y1);
    for (let y = ay; y <= by; y++) {
      for (let x = ax; x <= bx; x++) out.push([x, y]);
    }
    return out;
  }

  /** 实心椭圆（按住拖出的外接矩形）覆盖的格子 */
  function ellipseCells(x0, y0, x1, y1) {
    const out = [];
    const ax = Math.min(x0, x1);
    const bx = Math.max(x0, x1);
    const ay = Math.min(y0, y1);
    const by = Math.max(y0, y1);
    const bw = bx - ax + 1;
    const bh = by - ay + 1;
    const cx = (ax + bx + 1) / 2;
    const cy = (ay + by + 1) / 2;
    const rx = bw / 2;
    const ry = bh / 2;
    for (let y = ay; y <= by; y++) {
      const dy = (y + 0.5 - cy) / ry;
      const left = 1 - dy * dy;
      if (left < -1e-9) continue;
      const span = rx * Math.sqrt(Math.max(0, left));
      for (let x = ax; x <= bx; x++) {
        const dx = (x + 0.5 - cx) / rx;
        if (dx * dx + dy * dy <= 1 + 1e-9) out.push([x, y]);
      }
    }
    return out;
  }

  /** 形状工具最终会落笔的格子索引（已展开对称镜像并去重） */
  function shapeCellList(shape) {
    let base;
    if (shape.kind === 'line') base = lineCells(shape.x0, shape.y0, shape.x1, shape.y1);
    else if (shape.kind === 'rect') base = rectCells(shape.x0, shape.y0, shape.x1, shape.y1);
    else base = ellipseCells(shape.x0, shape.y0, shape.x1, shape.y1);
    const seen = new Set();
    const list = [];
    for (const [x, y] of base) {
      for (const [mx, my] of mirrorPoints(x, y)) {
        const i = my * W + mx;
        if (!seen.has(i)) {
          seen.add(i);
          list.push(i);
        }
      }
    }
    return list;
  }

  /** 对称轴在画布上的提示（不参与保存，仅绘制） */
  function drawMirrorGuides(ox, oy, gridW, gridH) {
    const m = mirrorMode();
    if (m === 'off') return;
    g.save();
    g.strokeStyle = 'rgba(226, 121, 63, 0.82)';
    g.lineWidth = 1.6;
    g.setLineDash([6, 4]);
    g.beginPath();
    if (m === 'h' || m === 'hv') {
      const x = Math.round(ox + gridW / 2) + 0.5;
      g.moveTo(x, oy - 6);
      g.lineTo(x, oy + gridH + 6);
    }
    if (m === 'v' || m === 'hv') {
      const y = Math.round(oy + gridH / 2) + 0.5;
      g.moveTo(ox - 6, y);
      g.lineTo(ox + gridW + 6, y);
    }
    g.stroke();
    g.setLineDash([]);
    g.restore();
  }

  /** 统一读取请求里要带的票据字段 */
  const authBody = () => {
    const body = { client_id: identity.clientId };
    if (token) body.token = token;
    if (roomTicket) body.room_ticket = roomTicket;
    if (!isOwner) {
      body.actor_name = identity.name;
      body.actor_color = identity.color;
      body.guest_id = identity.guestId;
      body.actor_avatar = identity.avatar || '';
    }
    return body;
  };

  /* ----------------------------- 页面骨架 ----------------------------- */

  const published = pattern.visibility === 'public';
  root.innerHTML = `
    <div class="page editor-page" data-editor>
      <header class="ed-topbar">
        <div class="ed-topbar-left">
          <a class="ed-back" href="${isOwner ? '/studio' : `/pattern/${id}`}" data-link title="${isOwner ? '回到我的豆仓' : '查看图纸详情'}" aria-label="返回">${icon('arrowLeft')}</a>
          <div class="ed-title-wrap">
            <div class="ed-title-row">
              <h1 class="ed-title" data-pattern-title>${esc(pattern.title)}</h1>
              ${isOwner ? `<button class="ed-title-edit" type="button" data-rename title="修改图纸信息" aria-label="修改图纸信息">${icon('edit')}</button>` : ''}
            </div>
            <div class="ed-subline">
              <span class="ed-size">${W}×${H} 格</span>
              <span class="ed-progress" data-progress-chip title="这张图纸的填色进度"><i data-progress-bar></i><span data-progress-text>已填 0 / 0</span></span>
              <span class="ed-visibility" data-visibility></span>
              <button class="ed-cheat-chip" type="button" data-cheat-chip hidden>${icon('alert')} <span>作弊补全 · 成就已锁定</span></button>
              <button class="save-state" type="button" data-save-state title="进度会自动保存"></button>
            </div>
          </div>
        </div>
        <div class="ed-topbar-right">
          <div class="ed-members" data-members aria-label="在线成员"></div>
          <button class="ed-frozen-chip" type="button" data-frozen-chip title="画室当前已冻结" hidden></button>
          <button class="ed-away-chip" type="button" data-away-chip title="主人暂离状态" hidden></button>
          <span class="ed-sync" data-sync-state data-state="idle" title="协作连接状态"><i></i><span data-sync-text>准备同步</span></span>
          ${isOwner ? `<button class="btn btn-paper btn-sm" type="button" data-style-pick title="切换豆子 / 格子样式，生成后也能换">${icon('grid')} 豆子样式</button>` : ''}
          <button class="btn btn-paper btn-sm ed-fill-btn" type="button" data-auto-fill title="一键完成：按图纸把还没填的格子一次补上对应的豆子颜色">${icon('sparkles')} 一键完成</button>
          <div class="ed-export-wrap">
            <button class="btn btn-paper btn-sm" type="button" data-export aria-haspopup="true" aria-expanded="false">${icon('download')} 导出</button>
            <div class="ed-menu" data-export-menu hidden>
              <button type="button" data-export-flashcard>${icon('gift')} 导出拼豆闪卡…</button>
              <button type="button" data-export-png>${icon('image')} 导出 PNG（进度 / 成品 / 色号图纸）…</button>
              <button type="button" data-export-json>${icon('file')} 图纸文件 .pindou.json</button>
              <button type="button" data-export-copy>${icon('copy')} 复制用色清单</button>
            </div>
          </div>
          <button class="btn btn-paper btn-sm" type="button" data-share>${icon('share')} <span data-share-label>${isOwner ? '邀请协作' : '邀请朋友'}</span></button>
          ${isOwner ? `<button class="btn btn-paper btn-sm" type="button" data-owner-leave title="离开画室（可选退出界面或暂离）">${icon('logout')} <span data-owner-leave-label>${p.owner_away ? '回到画室' : '离开画室'}</span></button>` : ''}
          ${isOwner ? `<button class="btn btn-sm" type="button" data-publish></button>` : ''}
        </div>
      </header>

      <div class="ed-body">
        <aside class="ed-tools" aria-label="画图工具">
          <button class="tool-btn is-active" type="button" data-tool="pencil" title="画笔 (B)">${icon('pencil')}<span>画笔</span></button>
          <button class="tool-btn" type="button" data-tool="eraser" title="橡皮 (E)，也可以按住右键涂抹">${icon('eraser')}<span>橡皮</span></button>
          <button class="tool-btn" type="button" data-tool="picker" title="吸管 (I)：从图纸上取色">${icon('picker')}<span>吸管</span></button>
          <button class="tool-btn" type="button" data-tool="fill" title="填充 (G)：给相连的同色区域换色">${icon('fill')}<span>填充</span></button>
          <button class="tool-btn" type="button" data-tool="line" title="直线 (L)：按住拖出一条直线">${icon('line')}<span>直线</span></button>
          <button class="tool-btn" type="button" data-tool="rect" title="矩形 (R)：按住拖出实心矩形">${icon('rect')}<span>矩形</span></button>
          <button class="tool-btn" type="button" data-tool="ellipse" title="圆形 (C)：按住拖出实心椭圆 / 圆">${icon('ellipse')}<span>圆形</span></button>
          <button class="tool-btn" type="button" data-tool="hand" title="拖动画面 (H)，或按住空格拖动">${icon('hand')}<span>拖动</span></button>
          <button class="tool-btn tool-toggle" type="button" data-mirror-toggle aria-pressed="false" title="镜像对称 (M)：让画笔、橡皮、直线、矩形、圆形同时在对称位置落笔">${icon('mirror')}<span data-mirror-label>对称</span></button>
          <span class="tool-sep" aria-hidden="true"></span>
          <button class="tool-btn" type="button" data-undo title="撤销 (Ctrl + Z)" disabled>${icon('undo')}<span>撤销</span></button>
          <button class="tool-btn" type="button" data-redo title="重做 (Ctrl + Y)" disabled>${icon('redo')}<span>重做</span></button>
        </aside>

        <main class="ed-stage">
          <div class="ed-canvas-wrap" data-canvas-wrap data-tool="pencil">
            <canvas data-bead-canvas aria-label="拼豆画布：${esc(pattern.title)}"></canvas>
            <div class="ed-view-dock" data-view-panel>
              <button type="button" class="ed-view-dock-toggle" data-view-panel-toggle aria-expanded="true" aria-controls="ed-view-panel-body" title="画布显示开关：点这里展开 / 收起（图纸、色号、网格、标数、色序、高亮、预览成品）">
                ${icon('sliders')}<span class="evd-label">画布显示</span><span class="evd-count" data-view-panel-state>0/7</span><span class="evd-caret" aria-hidden="true">${icon('chevronDown')}</span>
              </button>
              <div class="ed-view-toggles" id="ed-view-panel-body" data-view-panel-body role="group" aria-label="画布显示开关">
                <button type="button" data-view-toggle="guide" title="图纸引导层：还没填色的格子显示成半透明图纸（关掉后只看到已拼好的豆子）">${icon('layers')}<span>图纸</span></button>
                <button type="button" data-view-toggle="codes" title="在未填色格子的底部显示色号">${icon('list')}<span>色号</span></button>
                <button type="button" data-view-toggle="grid" title="显示/隐藏网格线与分板虚线">${icon('grid')}<span>网格</span></button>
                <button type="button" data-view-toggle="numbers" title="标数：每颗豆子上显示同色相连的序号（1、2、3…），方便照着数豆子">${icon('numbers')}<span>标数</span></button>
                <button type="button" data-view-toggle="colorNumbers" title="按色编号：开启后在右边色卡选一个颜色，图纸上这种颜色的色号会依次变成 1、2、3…（从左到右、从上到下）">${icon('hash')}<span>色序</span></button>
                <button type="button" data-view-toggle="highlight" title="高亮框选：把右边当前选中颜色的格子点亮并用边框框成一片，在浅色底稿上也能一眼看清（建议配合「色序」一起用）">${icon('frame')}<span>高亮</span></button>
                <button type="button" data-view-toggle="preview" title="预览整张拼完的效果（不影响填色进度）">${icon('eye')}<span>预览成品</span></button>
              </div>
            </div>
            <div class="ed-cursors" data-cursors aria-hidden="true"></div>
            <div class="ed-activity" data-activity hidden></div>
            <div class="ed-stage-hint" data-hover-info>${icon('info')} 按住拖动填色 · 直线 L / 矩形 R / 圆形 C · 对称 M · 滚轮缩放 · 右键取下</div>
            <div class="ed-zoom">
              <button type="button" data-zoom-out title="缩小 (-)" aria-label="缩小">${icon('zoomOut')}</button>
              <button type="button" class="ed-zoom-val" data-zoom-reset title="回到 100%"><span data-zoom-label>100%</span></button>
              <button type="button" data-zoom-in title="放大 (+)" aria-label="放大">${icon('zoomIn')}</button>
              <button type="button" data-zoom-fit title="适应画面 (0)" aria-label="适应画面">${icon('maximize')}</button>
            </div>
            <div class="ed-readonly-banner" data-readonly-banner hidden>${icon('lock')} <span data-readonly-text>当前为只读模式</span></div>
            <div class="ed-mute-chip" data-mute-chip hidden>${icon('lock')} <span>你已被主人禁言，暂时不能在画室里发言</span></div>
          </div>
        </main>

        <aside class="ed-side">
          <div class="ed-members-card">
            <div class="ed-members-head"><b>${icon('users')} 画室成员</b><span data-members-count>1 人在线</span>${isOwner ? `<button class="mem-bans-btn" type="button" data-open-bans title="查看并管理封禁列表">${icon('lock')} 封禁列表</button>` : ''}</div>
            <div class="ed-members-list" data-members-list></div>
            ${isOwner ? `<p class="ed-members-tip">${icon('shield')} 你是主人，可以管理成员：禁言、请出画室，封禁列表里可随时解除</p>` : ''}
          </div>
          <div class="ed-side-tabs" role="tablist" aria-label="画室面板">
            <button type="button" class="is-active" data-side-tab="palette" role="tab">${icon('palette')} 色板</button>
            <button type="button" data-side-tab="usage" role="tab">${icon('layers')} 用色</button>
            <button type="button" data-side-tab="steps" role="tab">${icon('list')} 步骤<span class="steps-badge" data-steps-badge hidden>0</span></button>
            <button type="button" data-side-tab="chat" role="tab">${icon('chat')} 聊天<span class="chat-badge" data-chat-badge hidden>0</span></button>
          </div>
          <section class="ed-side-panel" data-panel="palette">
            <div class="ed-current-color" data-current-color></div>
            <div class="ed-fill-counter" data-fill-counter>
              <div class="efc-head">
                <span class="efc-title">${icon('check')} 填色计数</span>
                <span class="efc-color" data-fc-color><i data-fc-swatch></i><b data-fc-code>—</b></span>
                <span class="efc-pct" data-fc-pct>0%</span>
              </div>
              <div class="efc-stats">
                <div class="efc-stat is-done"><small>已填</small><b><span data-fc-filled>0</span><em>颗</em></b></div>
                <div class="efc-stat is-todo"><small>未填</small><b><span data-fc-unfilled>0</span><em>颗</em></b></div>
                <div class="efc-stat is-total"><small>总计</small><b><span data-fc-total>0</span><em>颗</em></b></div>
              </div>
              <div class="efc-bar" role="progressbar" aria-label="当前颜色填色进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" data-fc-bar><i data-fc-bar-fill></i></div>
              <p class="efc-note" data-fc-note>选一个颜色，这里只统计它的已填 / 未填</p>
            </div>
            <div class="ed-palette-search" role="search">${icon('search')}<input type="search" data-palette-search placeholder="搜色号 / 色名 / 色系，如 H2、云朵白" maxlength="16" aria-label="搜索色号或颜色名" autocomplete="off"><button type="button" class="ed-search-clear" data-palette-clear hidden aria-label="清空搜索">${icon('x')}</button></div>
            <div class="ed-palette-meta" data-palette-meta></div>
            <div class="ed-series-tabs" data-series-tabs></div>
            <div class="ed-swatches" data-swatches></div>
          </section>
          <section class="ed-side-panel" data-panel="usage" hidden>
            <div class="ed-usage-head"><b>用色清单</b><small data-usage-summary></small></div>
            <div class="ed-palette-search ed-usage-search" role="search">${icon('search')}<input type="search" data-usage-search placeholder="搜用色：色号 / 色名 / 色系" maxlength="16" aria-label="搜索用色" autocomplete="off"><button type="button" class="ed-search-clear" data-usage-clear hidden aria-label="清空搜索">${icon('x')}</button></div>
            <div class="ed-usage-list" data-usage-list></div>
          </section>
          <section class="ed-side-panel ed-steps-panel" data-panel="steps" hidden>
            <div class="ed-steps-head">
              <div class="ed-steps-copy"><b>${icon('list')} 操作步骤</b><small>每一步改动都会记在这里，随时可以撤回或重做</small></div>
              <div class="ed-steps-quick">
                <button class="btn btn-paper btn-sm" type="button" data-steps-undo>${icon('undo')} 撤回上一步</button>
                <button class="btn btn-paper btn-sm" type="button" data-steps-redo>${icon('redo')} 重做</button>
              </div>
            </div>
            <div class="ed-steps-list" data-steps-list></div>
          </section>
          <section class="ed-side-panel ed-chat-panel" data-panel="chat" hidden>
            <div class="ed-chat-list" data-chat-list></div>
            <div class="ed-mute-chip ed-chat-mute" data-chat-mute hidden>${icon('lock')} <span>你已被主人禁言，解除后可以继续发言</span></div>
            <form class="ed-chat-form" data-chat-form>
              <input type="text" data-chat-input maxlength="300" placeholder="说点什么，一起拼更快…" autocomplete="off" aria-label="聊天内容">
              <button class="btn btn-ink btn-sm" type="submit" aria-label="发送消息">${icon('send')}</button>
            </form>
          </section>
        </aside>
      </div>
    </div>`;

  const $root = root;
  const canvas = $('[data-bead-canvas]', $root);
  const wrap = $('[data-canvas-wrap]', $root);
  const g = canvas.getContext('2d');
  const cursorsHost = $('[data-cursors]', $root);
  const activityEl = $('[data-activity]', $root);
  const hoverInfo = $('[data-hover-info]', $root);
  const saveStateEl = $('[data-save-state]', $root);
  const syncStateEl = $('[data-sync-state]', $root);
  const membersEl = $('[data-members]', $root);
  const membersListEl = $('[data-members-list]', $root);
  const membersCountEl = $('[data-members-count]', $root);
  const titleEl = $('[data-pattern-title]', $root);
  const visibilityEl = $('[data-visibility]', $root);
  const cheatChip = $('[data-cheat-chip]', $root);
  const autoFillBtn = $('[data-auto-fill]', $root);
  const publishBtn = $('[data-publish]', $root);
  const exportMenu = $('[data-export-menu]', $root);
  const exportBtn = $('[data-export]', $root);
  const zoomLabel = $('[data-zoom-label]', $root);
  const mirrorBtn = $('[data-mirror-toggle]', $root);
  const mirrorLabel = $('[data-mirror-label]', $root);
  const currentColorEl = $('[data-current-color]', $root);
  const swatchesHost = $('[data-swatches]', $root);
  const seriesHost = $('[data-series-tabs]', $root);
  const paletteSearch = $('[data-palette-search]', $root);
  const paletteMeta = $('[data-palette-meta]', $root);
  const paletteClear = $('[data-palette-clear]', $root);
  const usageSearch = $('[data-usage-search]', $root);
  const usageClear = $('[data-usage-clear]', $root);
  const progressChip = $('[data-progress-chip]', $root);
  const progressBar = $('[data-progress-bar]', $root);
  const progressText = $('[data-progress-text]', $root);
  const fillCounterEl = $('[data-fill-counter]', $root);
  const fcPct = $('[data-fc-pct]', $root);
  const fcSwatch = $('[data-fc-swatch]', $root);
  const fcCode = $('[data-fc-code]', $root);
  const fcFilled = $('[data-fc-filled]', $root);
  const fcUnfilled = $('[data-fc-unfilled]', $root);
  const fcTotal = $('[data-fc-total]', $root);
  const fcBar = $('[data-fc-bar]', $root);
  const fcBarFill = $('[data-fc-bar-fill]', $root);
  const fcNote = $('[data-fc-note]', $root);
  const usageHost = $('[data-usage-list]', $root);
  const usageSummary = $('[data-usage-summary]', $root);
  const chatList = $('[data-chat-list]', $root);
  const chatForm = $('[data-chat-form]', $root);
  const chatInput = $('[data-chat-input]', $root);
  const chatBadge = $('[data-chat-badge]', $root);
  const readonlyBanner = $('[data-readonly-banner]', $root);
  const readonlyText = $('[data-readonly-text]', $root);
  const undoBtn = $('[data-undo]', $root);
  const redoBtn = $('[data-redo]', $root);
  const frozenChip = $('[data-frozen-chip]', $root);
  const awayChip = $('[data-away-chip]', $root);
  const ownerLeaveLabel = $('[data-owner-leave-label]', $root);
  const muteChip = $('[data-mute-chip]', $root);
  const chatMute = $('[data-chat-mute]', $root);
  const stepsListEl = $('[data-steps-list]', $root);
  const stepsBadge = $('[data-steps-badge]', $root);
  const stepsUndoBtn = $('[data-steps-undo]', $root);
  const stepsRedoBtn = $('[data-steps-redo]', $root);
  const chatSendBtn = chatForm?.querySelector('button[type="submit"]');

  ctx?.setTitle?.(`${pattern.title} · 画室 · 豆纸铺`);

  /* ----------------------------- 清理 ----------------------------- */

  const onBeforeUnload = (e) => {
    if (!isOwner || leaving || destroyed || !pattern.collab_enabled) return;
    const others = members.some((m) => m.clientId !== identity.clientId);
    if (pending.size || pendingMarks.size || pendingTints.size || others) {
      try {
        flushBeacon();
      } catch (err) {
        /* 忽略 */
      }
      e.preventDefault();
      e.returnValue = '画室还有伙伴在线，确定要暂时关闭页面吗？';
      return e.returnValue;
    }
  };

  const leaveGuard = async (target) => {
    if (disposed || destroyed || leaving) return true;
    if (!isOwner || kickedOut) return true;
    try {
      const u = new URL(String(target || '/'), location.origin);
      if (u.pathname === `/studio/${id}`) return true;
    } catch (err) {
      /* 忽略 */
    }
    const others = members.filter((m) => m.clientId !== identity.clientId).length;
    if (!others && !pending.size && !pendingMarks.size && !pendingTints.size) return true;
    if (!pattern.collab_enabled && !pending.size && !pendingMarks.size && !pendingTints.size && !others) return true;
    // 离开前先把主人自己的改动送出去
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    try {
      flushBeacon();
    } catch (err) {
      /* 忽略 */
    }
    const res = await openLeaveModal(others);
    if (res === 'exit') {
      leaving = true;
      return true;
    }
    // 选择“暂离”（不退出界面）或“先不走了”：取消这次导航，主人留在画室里
    return false;
  };

  const cleanup = () => {
    if (destroyed) return;
    // 退出前把还没保存的改动送出去
    try {
      flushBeacon();
    } catch (err) {
      /* 忽略 */
    }
    destroyed = true;
    disposed = true;
    if (window.__pindouNavGuard === leaveGuard) window.__pindouNavGuard = null;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    if (collabRetryTimer) clearTimeout(collabRetryTimer);
    if (cursorTimer) clearInterval(cursorTimer);
    if (activityTimer) clearTimeout(activityTimer);
    if (presenceTimer) clearInterval(presenceTimer);
    presenceTimer = null;
    // 离开画室：立刻把自己的在线记录清掉，豆仓徽标不用等 35 秒过期
    try {
      sendPresence(true);
    } catch (err) {
      /* 忽略 */
    }
    try {
      collab?.close();
    } catch (err) {
      /* 忽略 */
    }
    collab = null;
    try {
      resizeObserver?.disconnect();
    } catch (err) {
      /* 忽略 */
    }
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pagehide', flushBeacon);
    window.removeEventListener('beforeunload', onBeforeUnload);
    document.removeEventListener('visibilitychange', onVisibility);
    document.removeEventListener('pointerdown', onDocPointerDown, true);
    window.removeEventListener('pointercancel', onPointerUp);
    window.removeEventListener('resize', onWinResize);
  };
  ctx?.setCleanup?.(cleanup);
  window.addEventListener('beforeunload', onBeforeUnload);
  window.__pindouNavGuard = leaveGuard;

  /* ----------------------------- 提示与状态 ----------------------------- */

  function showActivity(text) {
    if (!activityEl) return;
    activityEl.innerHTML = esc(text);
    activityEl.hidden = false;
    activityEl.classList.remove('is-in');
    void activityEl.offsetWidth;
    activityEl.classList.add('is-in');
    if (activityTimer) clearTimeout(activityTimer);
    activityTimer = setTimeout(() => {
      if (!activityEl) return;
      activityEl.classList.remove('is-in');
      setTimeout(() => {
        if (activityEl && !activityEl.classList.contains('is-in')) activityEl.hidden = true;
      }, 260);
    }, 2200);
  }

  function updateSaveState() {
    if (!saveStateEl) return;
    saveStateEl.dataset.state = saveState;
    if (saveState === 'saving') {
      saveStateEl.innerHTML = `<span class="ss-dot"></span>正在保存…`;
      saveStateEl.title = '改动正在存进豆仓';
    } else if (saveState === 'saved') {
      saveStateEl.innerHTML = `${icon('cloudCheck')} 已保存${lastSavedAt ? ` · ${clockTime(lastSavedAt)}` : ''}`;
      saveStateEl.title = '每一笔改动都会自动保存';
    } else if (saveState === 'dirty') {
      saveStateEl.innerHTML = `<span class="ss-dot"></span>有改动待保存`;
      saveStateEl.title = '马上自动保存';
    } else if (saveState === 'error') {
      saveStateEl.innerHTML = `${icon('alert')} 保存失败，点此重试`;
      saveStateEl.title = '网络开小差了，点击重新保存';
    } else if (saveState === 'readonly') {
      saveStateEl.innerHTML = `${icon('lock')} 只读模式`;
      saveStateEl.title = '当前只能查看，不能修改';
    }
  }

  function setSaveState(next) {
    if (saveState === next) return;
    saveState = next;
    updateSaveState();
  }

  function setSyncState(status) {
    if (!syncStateEl) return;
    const map = {
      live: ['实时同步中', 'live'],
      connecting: ['正在连接实时服务…', 'connecting'],
      polling: ['轮询同步中（实时服务未连上）', 'polling'],
      offline: ['未能连接协作服务', 'offline'],
      forbidden: ['无法加入协作', 'offline'],
      idle: ['准备同步', 'idle'],
    };
    const [text, stateName] = map[status] || map.idle;
    syncStateEl.dataset.state = stateName;
    const textEl = $('[data-sync-text]', syncStateEl);
    if (textEl) textEl.textContent = text;
    syncStateEl.title = status === 'live'
      ? '已连上实时协作服务：成员、光标和改动都会即时同步'
      : status === 'polling'
        ? '实时服务暂时没连上，已自动切换成每 1.4 秒轮询一次，功能不受影响'
        : text;
  }

  function setReadonly(reason, code = '') {
    editable = false;
    readonlyCode = code;
    stroke = null;
    panDrag = null;
    wrap.classList.remove('is-drawing');
    readonlyBanner.hidden = false;
    if (readonlyText) readonlyText.textContent = reason || '当前为只读模式，不能再修改这张图纸';
    ['pencil', 'eraser', 'fill', 'undo', 'redo'].forEach((name) => {
      const btn = $(`[data-tool="${name}"], [data-${name}]`, $root);
      if (btn) btn.disabled = true;
    });
    syncAutoFillBtn();
    updateStepsUI();
    if (saveState !== 'error') {
      saveState = 'readonly';
      updateSaveState();
    }
  }

  /** 画室解冻 / 重新获得权限后恢复可编辑状态 */
  function restoreEditable() {
    editable = true;
    readonlyCode = '';
    readonlyBanner.hidden = true;
    ['pencil', 'eraser', 'fill'].forEach((name) => {
      const btn = $(`[data-tool="${name}"]`, $root);
      if (btn) btn.disabled = false;
    });
    syncAutoFillBtn();
    updateUndoUI();
    updateStepsUI();
    if (saveState === 'readonly') {
      saveState = pending.size || pendingMarks.size || pendingTints.size ? 'dirty' : 'saved';
      updateSaveState();
    }
    requestDraw();
  }

  function renderMuteBanner() {
    const blocked = muted && !isOwner;
    const closedRoom = readonlyCode === 'collab_off';
    const kicked = (kickedOut || closedRoom) && !isOwner;
    if (muteChip) muteChip.hidden = !(blocked && !kickedOut);
    if (chatMute) chatMute.hidden = !(blocked && !kickedOut);
    if (chatInput) {
      chatInput.disabled = blocked || kicked;
      chatInput.placeholder = closedRoom
        ? '主人关闭了实时协作，暂时不能发言'
        : kickedOut && !isOwner
          ? '你已被请出画室，暂时不能发言'
          : blocked
            ? '你已被主人禁言，暂时不能发言'
            : '说点什么，一起拼更快…';
    }
    if (chatSendBtn) chatSendBtn.disabled = blocked || kicked;
  }

  function renderFrozenChip() {
    if (!frozenChip) return;
    if (!isOwner) {
      frozenChip.hidden = true;
      return;
    }
    frozenChip.hidden = !frozen;
    if (frozen) frozenChip.innerHTML = `${icon('lock')} 画室已冻结 · 点此解冻`;
    frozenChip.title = frozen ? '画室冻结中：伙伴只能查看和聊天，点击立即解冻' : '画室运行中';
  }

  /* ----------------------------- 强制阅读通知 / 主人暂离 ----------------------------- */

  function markNoticeSeen(nid) {
    const num = Number(nid) || 0;
    if (!num) return;
    seenNotices.add(num);
    try {
      const list = [...seenNotices].slice(-30);
      seenNotices = new Set(list);
      sessionStorage.setItem(`pindou_room_notice_${id}`, JSON.stringify(list));
    } catch (err) {
      /* 忽略隐私模式 */
    }
  }

  /** 主人选择“强制阅读弹窗”时，所有在画室的伙伴都会看到这个不可点空白关闭的弹窗 */
  function showRoomNotice(notice) {
    if (!notice || !notice.id || !String(notice.body || '').trim()) return;
    const nid = Number(notice.id) || 0;
    if (!nid || seenNotices.has(nid)) return;
    // 主人自己发起的离开通知不用弹给自己
    if (isOwner) {
      markNoticeSeen(nid);
      return;
    }
    markNoticeSeen(nid);
    openModal({
      className: 'modal-room-notice',
      dismissible: false,
      content: `<div class="room-notice-panel">
        <div class="rn-art">${icon('bell')}</div>
        <span class="hand-tag">ROOM NOTICE</span>
        <h3>${esc(notice.title || '画室通知')}</h3>
        <p>${esc(notice.body)}</p>
        <div class="rn-meta">${notice.actor_name ? `${esc(notice.actor_name)} · ` : ''}${clockTime(notice.created_at)}</div>
        <div class="rn-actions">
          <button class="btn btn-ink btn-lg" type="button" data-rn-ok>${icon('check')} 我知道啦</button>
        </div>
        <small class="rn-tip">${icon('info')} 点一下按钮后才能继续操作画室</small>
      </div>`,
      onMount(body, m) {
        const okBtn = body.querySelector('[data-rn-ok]');
        okBtn?.addEventListener('click', () => {
          if (okBtn.dataset.busy) return;
          okBtn.dataset.busy = '1';
          m.close();
        });
        setTimeout(() => okBtn?.focus(), 80);
      },
    });
  }

  function renderOwnerAwayUI() {
    if (awayChip) {
      if (!ownerAway) {
        awayChip.hidden = true;
      } else {
        awayChip.hidden = false;
        awayChip.classList.toggle('is-owner', isOwner);
        awayChip.disabled = !isOwner;
        awayChip.innerHTML = isOwner
          ? `${icon('logout')} 你正在暂离 · 点此回到画室`
          : `${icon('clock')} 主人暂时走开了`;
        awayChip.title = isOwner ? '点击回到画室，恢复协作并通知伙伴' : '主人暂时走开，画室按主人离开时的设置继续';
      }
    }
    if (ownerLeaveLabel) {
      ownerLeaveLabel.textContent = ownerAway ? '回到画室' : '离开画室';
    }
  }

  async function returnToRoomFlow(silent = false) {
    if (!isOwner || !ownerAway) return;
    try {
      const res = await api(`/patterns/${id}/room-return`, { method: 'POST' });
      ownerAway = false;
      pattern.owner_away = false;
      frozen = false;
      pattern.collab_frozen = false;
      renderOwnerAwayUI();
      renderFrozenChip();
      if (res.restored && !silent) toast('欢迎回到画室，已经告诉伙伴们你回来啦', 'success', 3000);
    } catch (err) {
      if (!silent) toast(err?.message || '回到画室失败，请再试一次', 'error');
    }
  }

  /** 画室冻结 / 解冻时更新界面（主人端只显示状态，访客端切换只读） */
  function applyFrozenUI(announce = true) {
    renderFrozenChip();
    if (isOwner || kickedOut) return;
    if (frozen) {
      setReadonly('主人暂时离开了画室，画室已冻结，等主人回来后再继续编辑吧', 'frozen');
      if (announce) toast('主人暂时离开了画室，画室已冻结：现在只能查看和聊天', 'info', 3600);
    } else if (readonlyCode === 'frozen') {
      restoreEditable();
      if (announce) toast('主人回来啦，画室已解冻，可以继续一起拼了', 'success', 3200);
      if (pending.size || pendingMarks.size || pendingTints.size) scheduleFlush(220);
    }
  }

  /** 还没按图纸填上的格子数（图纸上有设计色、但还没放豆子） */
  function countUnfilledDesign() {
    let n = 0;
    for (let i = 0; i < total; i++) {
      if (cells[i] >= 0 && !placed[i]) n++;
    }
    return n;
  }

  /** 「一键完成」当前为什么不能用（空串 = 可以用）；不能用时点按钮会弹出这段说明 */
  function autoFillBlockReason() {
    if (!editable) return readonlyText?.textContent || '当前为只读模式，不能使用「一键完成」';
    if (statsSnapshot.beads === 0) return '空白画布没有图纸色块，没法一键完成：先画点东西，或换一张有图纸的再试';
    if (countUnfilledDesign() === 0) return '图纸已经按图纸全部完成了，没有还需要填的格子';
    return '';
  }

  /** 一键完成按钮：不可用时不禁用点击（点一下会说明原因），只用变淡样式提示；用过之后按钮带「作弊」态 */
  function syncAutoFillBtn() {
    if (!autoFillBtn) return;
    const reason = autoFillBlockReason();
    autoFillBtn.classList.toggle('is-blocked', !!reason);
    autoFillBtn.setAttribute('aria-disabled', reason ? 'true' : 'false');
    autoFillBtn.classList.toggle('is-cheat', !!pattern.auto_filled);
    if (reason) autoFillBtn.title = `${reason}（点一下查看说明）`;
    else if (pattern.auto_filled) autoFillBtn.title = '一键完成：按图纸把还没填的格子一次补上对应颜色（这张图纸已被标记为作弊补全，再次使用不会改变标记）';
    else autoFillBtn.title = '一键完成：按图纸把还没填的格子一次补上对应的豆子颜色（会像开作弊存档一样永久标记图纸、锁定纯手工成就）';
  }

  /** 顶栏的作弊补全徽标（用过一键完成后永久显示） */
  function renderCheatUI() {
    const cheat = !!pattern.auto_filled;
    if (cheatChip) {
      cheatChip.hidden = !cheat;
      if (cheat) {
        const at = Number(pattern.auto_fill_at) || 0;
        cheatChip.title = `这张图纸在${at ? ` ${fmtDate(at)} ` : '此前'}用过「一键完成」，已永久标记为作弊补全；纯手工成就已锁定，之后继续手绘、撤销或擦掉重画也不会恢复`;
      }
    }
    syncAutoFillBtn();
  }

  function refreshMetaUI() {
    const isPublic = pattern.visibility === 'public';
    if (titleEl) titleEl.textContent = pattern.title;
    ctx?.setTitle?.(`${pattern.title} · 画室 · 豆纸铺`);
    if (visibilityEl) {
      visibilityEl.className = `ed-visibility ${isPublic ? 'is-public' : 'is-private'}`;
      visibilityEl.innerHTML = `${icon(isPublic ? 'globe' : 'lock')} ${isPublic ? '已发布到广场' : '私密图纸'}${pattern.collab_enabled ? ' · 可协作' : ''}`;
    }
    if (publishBtn) {
      publishBtn.className = `btn btn-sm ${isPublic ? 'btn-paper' : 'btn-ink'}`;
      publishBtn.innerHTML = `${icon('globe')} ${isPublic ? '管理发布' : '发布到广场'}`;
      publishBtn.title = isPublic ? '管理广场上的发布信息' : '把图纸分享到创作广场';
    }
    renderCheatUI();
  }

  /* ----------------------------- 画布渲染 ----------------------------- */

  function computeFit() {
    const padX = view.W < 560 ? 18 : 52;
    const padY = view.H < 420 ? 18 : 52;
    return Math.max(2, Math.min(34, (view.W - padX * 2) / W, (view.H - padY * 2) / H));
  }

  function clampPan() {
    const cell = view.fit * tool.zoom;
    const gridW = W * cell;
    const gridH = H * cell;
    const limX = (gridW + view.W) / 2 - 70;
    const limY = (gridH + view.H) / 2 - 70;
    tool.panX = clamp(tool.panX, -Math.max(0, limX), Math.max(0, limX));
    tool.panY = clamp(tool.panY, -Math.max(0, limY), Math.max(0, limY));
  }

  function resizeCanvas() {
    const rect = wrap.getBoundingClientRect();
    const w = Math.max(160, Math.round(rect.width));
    const h = Math.max(160, Math.round(rect.height));
    dpr = Math.min(2, window.devicePixelRatio || 1);
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const first = view.W === 0;
    view.W = w;
    view.H = h;
    view.fit = computeFit();
    if (first) {
      tool.zoom = 1;
      tool.panX = 0;
      tool.panY = 0;
    }
    clampPan();
    requestDraw();
  }

  function requestDraw() {
    if (drawQueued || disposed) return;
    drawQueued = true;
    requestAnimationFrame(() => {
      drawQueued = false;
      if (!disposed) draw();
    });
  }

  function draw() {
    if (view.W <= 0) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, view.W, view.H);

    const cell = view.fit * tool.zoom;
    const gridW = W * cell;
    const gridH = H * cell;
    const ox = (view.W - gridW) / 2 + tool.panX;
    const oy = (view.H - gridH) / 2 + tool.panY;
    view.cell = cell;
    view.ox = ox;
    view.oy = oy;

    // 只绘制视口内可见的格子，放大后的大图纸也能保持顺滑
    const ix0 = Math.max(0, Math.floor(-ox / cell));
    const ix1 = Math.min(W - 1, Math.floor((view.W - ox) / cell));
    const iy0 = Math.max(0, Math.floor(-oy / cell));
    const iy1 = Math.min(H - 1, Math.floor((view.H - oy) / cell));

    // 图纸下方的卡纸与投影
    g.save();
    g.shadowColor = 'rgba(63, 42, 29, 0.2)';
    g.shadowBlur = 26;
    g.shadowOffsetY = 10;
    g.fillStyle = '#FBF4E8';
    roundRect(g, ox - 12, oy - 12, gridW + 24, gridH + 24, 18);
    g.fill();
    g.restore();
    g.strokeStyle = 'rgba(63, 42, 29, 0.18)';
    g.lineWidth = 1;
    roundRect(g, ox - 11.5, oy - 11.5, gridW + 23, gridH + 23, 18);
    g.stroke();

    // 拼豆底板：奶油纸色，豆子与空格定位点都落在这张底板上
    g.fillStyle = '#F9F2E6';
    g.fillRect(ox, oy, gridW, gridH);

    // 空格子的定位小点
    if (cell >= 8) {
      g.fillStyle = 'rgba(150, 118, 86, 0.26)';
      const r = Math.max(0.7, cell * 0.075);
      for (let iy = iy0; iy <= iy1; iy++) {
        const rowBase = iy * W;
        const cy = oy + iy * cell + cell / 2;
        for (let ix = ix0; ix <= ix1; ix++) {
          if (cells[rowBase + ix] >= 0 || placed[rowBase + ix]) continue;
          g.beginPath();
          g.arc(ox + ix * cell + cell / 2, cy, r, 0, PI2);
          g.fill();
        }
      }
    }

    // 格子：已填色的格子画拼好的豆子（错色豆子用实际放上去的颜色，色号消失）；
    // 未填色的格子按「图纸」开关画半透明图纸（设计色不变，底部色号受「色号」开关控制）
    const cellStyle = normalizeCellStyle(pattern.cell_style);
    const previewAll = viewPrefs.preview;
    const showGuide = viewPrefs.guide && !previewAll;
    const showCodes = viewPrefs.codes && !previewAll;
    // 高亮框选：当前选中颜色的未填色图纸格点亮 + 用框圈成一片（淡底稿上也能一眼看清）
    const hlColor = viewPrefs.highlight && showGuide && Number.isInteger(tool.color) ? tool.color : -1;
    const hlAt = (ix, iy) => {
      if (hlColor < 0 || ix < 0 || ix >= W || iy < 0 || iy >= H) return false;
      const i = iy * W + ix;
      return !placed[i] && cells[i] === hlColor;
    };
    // 按色编号：把当前选中颜色的格子按行优先编号 1、2、3…（用数字替换色号）
    let selectedLabels = null;
    if (viewPrefs.colorNumbers) {
      selectedLabels = new Int32Array(total);
      let seq = 0;
      for (let i = 0; i < total; i++) {
        const c = cells[i];
        if (c === tool.color || (c < 0 && placed[i] && beadIndexAt(i) === tool.color)) selectedLabels[i] = ++seq;
      }
    }
    for (let iy = iy0; iy <= iy1; iy++) {
      const rowBase = iy * W;
      const y = oy + iy * cell;
      for (let ix = ix0; ix <= ix1; ix++) {
        const i = rowBase + ix;
        const x = ox + ix * cell;
        if (placed[i]) {
          const beadIdx = beadIndexAt(i);
          if (beadIdx < 0) continue;
          drawPatternCell(g, x, y, cell, styleOf(beadIdx), cellStyle, false);
          continue;
        }
        const idx = cells[i];
        if (idx === undefined || idx < 0) continue;
        const col = styleOf(idx);
        if (previewAll) {
          drawPatternCell(g, x, y, cell, col, cellStyle, false);
        } else if (showGuide) {
          const seqLabel = selectedLabels && selectedLabels[i] ? String(selectedLabels[i]) : null;
          const hl = hlColor >= 0 && idx === hlColor;
          if (hl) drawHighlightWash(g, x, y, cell, col);
          drawGuideCell(g, x, y, cell, col, showCodes || !!seqLabel, seqLabel, hl ? HIGHLIGHT_WASH_ALPHA : 0);
        }
      }
    }

    // 网格线：细格线可与开关一起隐藏，外侧另有每 29 格小板分界虚线与底板外框
    if (viewPrefs.grid && cell >= 7) {
      g.strokeStyle = 'rgba(63, 42, 29, 0.075)';
      g.lineWidth = 1;
      g.beginPath();
      for (let ix = ix0; ix <= ix1 + 1; ix++) {
        const x = Math.round(ox + ix * cell) + 0.5;
        g.moveTo(x, oy);
        g.lineTo(x, oy + gridH);
      }
      for (let iy = iy0; iy <= iy1 + 1; iy++) {
        const y = Math.round(oy + iy * cell) + 0.5;
        g.moveTo(ox, y);
        g.lineTo(ox + gridW, y);
      }
      g.stroke();
    }

    // 每 29 格的小板分界虚线
    if (viewPrefs.grid && cell >= 4) {
      g.strokeStyle = 'rgba(63, 42, 29, 0.34)';
      g.lineWidth = 1.4;
      g.setLineDash([5, 4]);
      g.beginPath();
      for (let ix = BOARD; ix < W; ix += BOARD) {
        const x = Math.round(ox + ix * cell) + 0.5;
        g.moveTo(x, oy);
        g.lineTo(x, oy + gridH);
      }
      for (let iy = BOARD; iy < H; iy += BOARD) {
        const y = Math.round(oy + iy * cell) + 0.5;
        g.moveTo(ox, y);
        g.lineTo(ox + gridW, y);
      }
      g.stroke();
      g.setLineDash([]);
    }

    // 底板外框
    g.strokeStyle = 'rgba(63, 42, 29, 0.5)';
    g.lineWidth = 1.6;
    g.strokeRect(ox, oy, gridW, gridH);

    // 高亮框选：沿选中颜色格子的外轮廓画一圈浅色光晕 + 深墨框
    if (hlColor >= 0) drawHighlightOutline(g, ox, oy, cell, W, H, ix0, ix1, iy0, iy1, hlAt);

    // 标数：给已经显示成豆子的格子叠加同色连块序号（预览成品时整张都标）
    if (viewPrefs.numbers) {
      const effCells = new Int32Array(total);
      for (let i = 0; i < total; i++) effCells[i] = placed[i] ? beadIndexAt(i) : cells[i];
      const labels = numberLabels(W, H, effCells);
      for (let iy = iy0; iy <= iy1; iy++) {
        const rowBase = iy * W;
        const y = oy + iy * cell;
        for (let ix = ix0; ix <= ix1; ix++) {
          const i = rowBase + ix;
          if (!placed[i] && !previewAll) continue;
          const idx = effCells[i];
          const label = labels[i];
          if (idx < 0 || !label) continue;
          const col = palette[idx];
          if (!col) continue;
          drawBeadNumber(g, ox + ix * cell, y, cell, label, col.hex);
        }
      }
    }

    // 按色编号 + 预览成品：成品豆子上也标出当前选中颜色的序号
    if (viewPrefs.colorNumbers && previewAll && selectedLabels) {
      for (let iy = iy0; iy <= iy1; iy++) {
        const rowBase = iy * W;
        const y = oy + iy * cell;
        for (let ix = ix0; ix <= ix1; ix++) {
          const i = rowBase + ix;
          const label = selectedLabels[i];
          if (!label) continue;
          const idx = placed[i] ? beadIndexAt(i) : cells[i];
          if (idx === undefined || idx < 0) continue;
          const col = palette[idx];
          if (col) drawBeadNumber(g, ox + ix * cell, y, cell, label, col.hex);
        }
      }
    }

    // 对称模式的对称轴提示
    if (editable && cell >= 4) drawMirrorGuides(ox, oy, gridW, gridH);

    // 悬停格子高亮
    const hoverInside = hover.ix >= 0 && hover.ix < W && hover.iy >= 0 && hover.iy < H;
    if (editable && hoverInside && tool.current !== 'hand' && !spaceHeld) {
      const x = ox + hover.ix * cell;
      const y = oy + hover.iy * cell;
      // 浅色垫底描边，深色豆子上也能看清选框
      g.strokeStyle = 'rgba(255, 253, 248, 0.92)';
      g.lineWidth = Math.max(2.2, Math.min(4, cell * 0.15));
      roundRect(g, x + 1.6, y + 1.6, Math.max(2, cell - 3.2), Math.max(2, cell - 3.2), Math.min(6, cell * 0.2));
      g.stroke();
      g.strokeStyle = tool.current === 'eraser' ? 'rgba(199, 84, 68, 0.95)' : 'rgba(63, 42, 29, 0.78)';
      g.lineWidth = Math.max(1.6, Math.min(3, cell * 0.13));
      if (tool.current === 'fill') g.setLineDash([4, 3]);
      roundRect(g, x + 1.2, y + 1.2, Math.max(2, cell - 2.4), Math.max(2, cell - 2.4), Math.min(6, cell * 0.22));
      g.stroke();
      g.setLineDash([]);
    }

    // 直线 / 矩形 / 圆形拖动过程中的落笔预览（松开才真正落笔，可一步撤销）
    if (editable && stroke && stroke.shape) {
      const s = stroke.shape;
      const previewList = shapeCellList(s);
      g.save();
      g.globalAlpha = 0.48;
      g.fillStyle = stroke.erase ? '#C75444' : styleOf(tool.color).base;
      const rad = Math.max(1.5, Math.min(6, cell * 0.2));
      for (const i of previewList) {
        const px = i % W;
        const py = (i - px) / W;
        roundRect(g, ox + px * cell + 1, oy + py * cell + 1, Math.max(2, cell - 2), Math.max(2, cell - 2), rad);
        g.fill();
      }
      g.restore();
      g.save();
      g.strokeStyle = stroke.erase ? 'rgba(199, 84, 68, 0.95)' : 'rgba(63, 42, 29, 0.78)';
      g.lineWidth = Math.max(1.6, Math.min(3, cell * 0.12));
      g.setLineDash([5, 4]);
      if (s.kind === 'line') {
        g.beginPath();
        g.moveTo(ox + (s.x0 + 0.5) * cell, oy + (s.y0 + 0.5) * cell);
        g.lineTo(ox + (s.x1 + 0.5) * cell, oy + (s.y1 + 0.5) * cell);
        g.stroke();
      } else {
        const bx = Math.min(s.x0, s.x1);
        const by = Math.min(s.y0, s.y1);
        const bw = Math.abs(s.x1 - s.x0) + 1;
        const bh = Math.abs(s.y1 - s.y0) + 1;
        g.strokeRect(ox + bx * cell + 0.5, oy + by * cell + 0.5, bw * cell - 1, bh * cell - 1);
      }
      g.setLineDash([]);
      g.restore();
    }

    // 空图纸的引导提示（空白画布上放下第一颗豆子后立刻消失）
    if (statsSnapshot.beads === 0 && placedCount === 0) {
      const text = editable ? '从右边挑一个颜色，点一下画布开始拼吧' : '这张图纸还是空白的';
      g.font = '600 15px "LXGW WenKai", "Microsoft YaHei", sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      const tw = g.measureText(text).width + 34;
      const tx = view.W / 2;
      const ty = view.H / 2;
      g.fillStyle = 'rgba(255, 251, 243, 0.94)';
      roundRect(g, tx - tw / 2, ty - 19, tw, 38, 19);
      g.fill();
      g.strokeStyle = 'rgba(63, 42, 29, 0.25)';
      g.lineWidth = 1.2;
      g.stroke();
      g.fillStyle = '#6B4A32';
      g.fillText(text, tx, ty + 0.5);
    }

    if (zoomLabel) zoomLabel.textContent = `${Math.round(tool.zoom * 100)}%`;
    positionCursors();
  }

  const requestStats = () => {
    if (statsQueued || disposed) return;
    statsQueued = true;
    requestAnimationFrame(() => {
      statsQueued = false;
      if (!disposed) refreshStats();
    });
  };

  /* ----------------------------- 远程光标 ----------------------------- */

  function cursorScreen(x, y) {
    return [view.ox + (x + 0.5) * view.cell, view.oy + (y + 0.5) * view.cell];
  }

  function positionCursors() {
    if (!cursorsHost) return;
    const cell = view.cell;
    cursors.forEach((c) => {
      if (!c.el) return;
      const inGrid = c.x >= -0.5 && c.y >= -0.5 && c.x < W && c.y < H;
      if (!inGrid) {
        c.el.style.display = 'none';
        return;
      }
      const sx = view.ox + (c.x + 0.5) * cell;
      const sy = view.oy + (c.y + 0.5) * cell;
      const visible = sx > -30 && sy > -30 && sx < view.W + 30 && sy < view.H + 30;
      c.el.style.display = visible ? '' : 'none';
      if (visible) {
        c.el.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px)`;
        c.el.style.setProperty('--rc', c.color || '#8FA36B');
        c.el.style.setProperty('--rc-size', `${Math.max(10, Math.min(46, cell)).toFixed(0)}px`);
      }
    });
  }

  function upsertCursor(msg) {
    if (!msg || msg.clientId === identity.clientId) return;
    if (!(msg.x >= 0) || !(msg.y >= 0)) {
      removeCursor(msg.clientId);
      return;
    }
    let c = cursors.get(msg.clientId);
    if (!c) {
      const el = document.createElement('div');
      el.className = 'remote-cursor';
      el.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3.5 19.5 11l-6.4 1.7L10 19 5 3.5Z" fill="currentColor" stroke="#FFFBF3" stroke-width="1.6" stroke-linejoin="round"/></svg><span class="rc-name"></span>`;
      cursorsHost.appendChild(el);
      c = { el, nameEl: el.querySelector('.rc-name'), x: 0, y: 0, at: 0, color: msg.color, name: msg.name };
      cursors.set(msg.clientId, c);
    }
    c.x = Number(msg.x) || 0;
    c.y = Number(msg.y) || 0;
    c.at = Date.now();
    c.color = msg.color || c.color || '#8FA36B';
    c.name = msg.name || c.name || '拼豆搭子';
    if (c.nameEl.textContent !== c.name) c.nameEl.textContent = c.name;
    c.el.style.display = '';
    positionCursors();
  }

  function removeCursor(clientId) {
    const c = cursors.get(clientId);
    if (c) {
      c.el?.remove();
      cursors.delete(clientId);
    }
  }

  function syncCursorsWithMembers() {
    const alive = new Set(members.map((m) => m.clientId));
    [...cursors.keys()].forEach((cid) => {
      if (!alive.has(cid)) removeCursor(cid);
    });
    members.forEach((m) => {
      if (m.clientId === identity.clientId) return;
      if (m.cursor && m.cursor.x >= 0 && m.cursor.y >= 0) {
        upsertCursor({ clientId: m.clientId, x: m.cursor.x, y: m.cursor.y, name: m.name, color: m.color });
      }
    });
  }

  function maybeSendCursor(ix, iy) {
    if (!collab || collab.status !== 'live') return;
    const inside = ix >= 0 && ix < W && iy >= 0 && iy < H;
    const key = inside ? `${ix},${iy}` : 'out';
    if (key === lastCursorCell) return;
    const now = Date.now();
    if (now - lastCursorSent < 55) return;
    lastCursorSent = now;
    lastCursorCell = key;
    collab.sendCursor(inside ? ix : -1, inside ? iy : -1);
  }

  /* ----------------------------- 成员 ----------------------------- */

  function memberList() {
    const list = members.map((m) => ({ ...m }));
    if (!list.some((m) => m.clientId === identity.clientId)) {
      list.unshift({
        clientId: identity.clientId,
        name: identity.name,
        color: identity.color,
        role: identity.role,
        avatar_url: identity.avatar || '',
        actor_key: identity.actorKey || '',
        muted: !!muted,
      });
    } else {
      // 保证自己能显示最新头像（例如刚换过头像）
      const mine = list.find((m) => m.clientId === identity.clientId);
      if (mine && !mine.avatar_url && identity.avatar) mine.avatar_url = identity.avatar;
    }
    return list;
  }

  function memberAvatarHtml(m, cls = 'mem-avatar') {
    const color = /^#[0-9a-fA-F]{6}$/.test(m.color || '') ? m.color : '#8FA36B';
    const pic = safeAvatar(m.avatar_url);
    if (pic) {
      return `<i class="${cls} has-img" style="background:${esc(color)}"><img src="${esc(pic)}" alt="" draggable="false"></i>`;
    }
    return `<i class="${cls}" style="background:${esc(color)}">${esc(firstChar(m.name))}</i>`;
  }

  function renderMembers() {
    const list = memberList();
    const live = collab && (collab.status === 'live' || collab.status === 'polling');
    if (membersCountEl) membersCountEl.textContent = live ? `${list.length} 人在线` : `${list.length} 人`;
    if (membersEl) {
      membersEl.innerHTML = list
        .slice(0, 5)
        .map((m) => {
          const me = m.clientId === identity.clientId;
          const pic = safeAvatar(m.avatar_url);
          const title = `${m.name}${me ? '（我）' : ''}${m.role === 'owner' ? ' · 主人' : ''}${m.muted ? ' · 已禁言' : ''}`;
          const color = esc(m.color || '#8FA36B');
          return pic
            ? `<span class="mem-avatar has-img" style="background:${color}" title="${esc(title)}"><img src="${esc(pic)}" alt="" draggable="false"></span>`
            : `<span class="mem-avatar" style="background:${color}" title="${esc(title)}">${esc(firstChar(m.name))}</span>`;
        })
        .join('') + (list.length > 5 ? `<span class="mem-more">+${list.length - 5}</span>` : '');
    }
    if (membersListEl) {
      membersListEl.innerHTML = list
        .map((m) => {
          const me = m.clientId === identity.clientId;
          const memOwner = m.role === 'owner';
          const canManage = isOwner && !me && !memOwner && !!(m.actor_key || m.clientId);
          const av = memberAvatarHtml(m, 'mem-avatar');
          const mutedTag = m.muted ? `<em class="mem-muted-tag" title="已被主人禁言，暂时不能发言">已禁言</em>` : '';
          const manageBtn = canManage
            ? `<button class="mem-manage" type="button" data-mem-manage="${esc(m.clientId)}" title="管理成员 ${esc(m.name)}（禁言 / 请出画室）" aria-label="管理成员 ${esc(m.name)}">${icon('more')}</button>`
            : '';
          return `<div class="mem-chip ${me ? 'is-me' : ''} ${m.muted ? 'is-muted' : ''}" data-mem-cid="${esc(m.clientId)}">
            ${av}
            <span class="mem-name">${esc(m.name)}${me ? '（我）' : ''}</span>
            <em class="mem-role ${memOwner ? 'is-owner' : ''}">${memOwner ? '主人' : '伙伴'}</em>
            ${mutedTag}${manageBtn}
          </div>`;
        })
        .join('');
    }
  }

  /* ----------------------------- 成员管理（仅主人） ----------------------------- */

  /* ----------------------------- 封禁列表（仅主人） ----------------------------- */

  const KICK_DURATIONS = [
    [10, '10 分钟'],
    [30, '30 分钟'],
    [60, '1 小时'],
    [360, '6 小时'],
    [1440, '1 天'],
    [10080, '7 天'],
    [0, '永久'],
  ];

  /** 拉取并渲染封禁列表，解封按钮用事件委托 */
  async function loadBanList(listEl, emptyText = '当前没有被封禁的成员') {
    if (!listEl) return;
    listEl.onclick = async (e) => {
      const btn = e.target.closest('[data-unban-key]');
      if (!btn || btn.disabled) return;
      btn.disabled = true;
      const old = btn.innerHTML;
      btn.innerHTML = `${icon('clock')} 解除中…`;
      try {
        const res = await api(`/patterns/${id}/room-unban`, { method: 'POST', body: { actor_key: btn.dataset.unbanKey } });
        toast(`已解除 ${res.actor_name || '该成员'} 的封禁，对方可以重新进入画室了`, 'success', 3400);
        await loadBanList(listEl, emptyText);
      } catch (err) {
        toast(err?.message || '解除失败，请再试一次', 'error');
        btn.disabled = false;
        btn.innerHTML = old;
      }
    };
    listEl.innerHTML = `<div class="mm-bans-empty">${spinner('正在读取封禁列表…')}</div>`;
    try {
      const res = await api(`/patterns/${id}/room-bans`);
      const items = Array.isArray(res.items) ? res.items : [];
      if (!items.length) {
        listEl.innerHTML = `<div class="mm-bans-empty is-ok">${icon('check')} <span>${esc(emptyText)}</span></div>`;
        return;
      }
      listEl.innerHTML = items
        .map(
          (it) => `<div class="mm-ban-row${it.permanent ? ' is-permanent' : ''}">
            <span class="mm-ban-avatar">${esc(firstChar(it.actor_name || '豆'))}</span>
            <div class="mm-ban-info">
              <b>${esc(it.actor_name || '拼豆搭子')}${it.is_guest ? '<em>访客</em>' : ''}</b>
              <small>${esc(it.permanent ? '永久封禁' : banRemainLabel(it.banned_until, false))}${it.reason ? ` · ${esc(it.reason)}` : ''}</small>
            </div>
            <button class="btn btn-paper btn-sm" type="button" data-unban-key="${esc(it.actor_key)}">${icon('check')} 解除</button>
          </div>`
        )
        .join('');
    } catch (err) {
      listEl.innerHTML = `<div class="mm-bans-empty is-error">${icon('alert')} <span>${esc(err?.message || '封禁列表没读出来，稍后再试')}</span></div>`;
    }
  }

  function openBanListModal() {
    openModal({
      className: 'modal-ban-list',
      content: `<div class="mm-bans-panel">
        <div class="mm-art">${icon('lock')}</div>
        <span class="hand-tag">BLOCKED LIST</span>
        <h3>画室封禁列表</h3>
        <p class="af-hint">被请出画室的成员会留在这里，到期后自动解除；也可以随时点「解除」，对方立刻就能重新进入画室。</p>
        <div class="mm-ban-list" data-mm-ban-list></div>
        <div class="modal-actions"><button class="btn btn-paper" type="button" data-cancel>关闭</button></div>
      </div>`,
      onMount(body, m2) {
        body.querySelector('[data-cancel]').addEventListener('click', () => m2.close());
        loadBanList(body.querySelector('[data-mm-ban-list]'));
      },
    });
  }

  function openMemberManage(m) {
    const targetAvatar = safeAvatar(m.avatar_url);
    let kicked = false;
    openModal({
      className: 'modal-small modal-form modal-member-manage',
      content: `<div class="profile-form mem-manage-form">
        <div class="mm-art">${icon('shield')}</div>
        <span class="hand-tag">ROOM CONTROL</span>
        <h3>管理成员</h3>
        <div class="af-target mm-target">
          ${targetAvatar ? `<span class="avatar avatar-md avatar-img"><img src="${esc(targetAvatar)}" alt=""></span>` : `<span class="avatar avatar-md" style="background:${esc(m.color || '#8FA36B')}">${esc(firstChar(m.name))}</span>`}
          <div><b>${esc(m.name)}</b><span>${m.role === 'owner' ? '主人' : '协作伙伴'}${m.muted ? ' · 已禁言' : ' · 正常发言'}</span></div>
        </div>
        <p class="af-hint">只有画室主人可以管理成员。禁言后对方仍可看图、拼豆，只是不能发言；请出画室后可选择封禁时长与原因，对方会被立刻断开并在一段时间内无法再次进入。</p>
        <div class="mm-actions">
          <button class="btn btn-paper" type="button" data-mm-mute="${m.muted ? '0' : '1'}">${icon(m.muted ? 'chat' : 'lock')} ${m.muted ? '解除禁言' : '禁言该成员'}</button>
        </div>

        <div class="mm-kick-box">
          <div class="mm-kick-title">${icon('logout')} 请出画室</div>
          <div class="mm-kick-durs" role="radiogroup" aria-label="封禁时长">
            ${KICK_DURATIONS.map(([val, label]) => `<button class="mm-dur${val === 30 ? ' is-on' : ''}" type="button" data-mm-dur="${val}" aria-pressed="${val === 30}">${label}</button>`).join('')}
          </div>
          <label class="mm-reason-wrap"><span>原因（选填，会告知对方）</span>
            <input type="text" class="mm-reason" maxlength="80" placeholder="例如：一直刷屏 / 乱改大家的图纸">
          </label>
          <button class="btn btn-danger btn-block" type="button" data-mm-kick>${icon('logout')} 请出画室（30 分钟）</button>
        </div>

        <div class="mm-ban-sec">
          <div class="mm-ban-head"><b>${icon('lock')} 封禁列表</b><span>被请出的成员都在这里，可随时解除</span></div>
          <div class="mm-ban-list" data-mm-ban-list></div>
        </div>

        <p class="form-error" data-mm-error></p>
        <div class="modal-actions"><button class="btn btn-paper" type="button" data-cancel>关闭</button></div>
      </div>`,
      onMount(body, m2) {
        const errEl = body.querySelector('[data-mm-error]');
        const listEl = body.querySelector('[data-mm-ban-list]');
        const kickBtn = body.querySelector('[data-mm-kick]');
        const reasonInput = body.querySelector('.mm-reason');
        const durLabel = (mins) => (KICK_DURATIONS.find(([v]) => v === mins) || [30, '30 分钟'])[1];
        loadBanList(listEl, '还没有成员被封禁，画室很和谐');
        body.querySelector('[data-cancel]').addEventListener('click', () => m2.close());
        const muteBtn = body.querySelector('[data-mm-mute]');
        muteBtn.addEventListener('click', async () => {
          const nextMuted = muteBtn.dataset.mmMute === '1';
          muteBtn.disabled = true;
          errEl.textContent = '';
          try {
            const res = await api(`/patterns/${id}/room-mute`, {
              method: 'POST',
              body: { actor_key: m.actor_key, muted: nextMuted },
            });
            const applied = !!res.muted;
            members = members.map((x) =>
              x.clientId === m.clientId || (m.actor_key && x.actor_key === m.actor_key) ? { ...x, muted: applied } : x
            );
            renderMembers();
            toast(applied ? `已禁言 ${m.name}，对方暂时不能在画室发言` : `已解除 ${m.name} 的禁言`, 'success');
            m2.close();
          } catch (err) {
            errEl.textContent = err?.message || '操作失败，请再试一次';
            muteBtn.disabled = false;
          }
        });
        body.querySelectorAll('[data-mm-dur]').forEach((btn) => {
          btn.addEventListener('click', () => {
            body.querySelectorAll('[data-mm-dur]').forEach((b) => {
              b.classList.remove('is-on');
              b.setAttribute('aria-pressed', 'false');
            });
            btn.classList.add('is-on');
            btn.setAttribute('aria-pressed', 'true');
            if (!kicked) kickBtn.innerHTML = `${icon('logout')} 请出画室（${durLabel(Number(btn.dataset.mmDur))}）`;
          });
        });
        kickBtn.addEventListener('click', async () => {
          if (kicked) return;
          const minutes = Number(body.querySelector('.mm-dur.is-on')?.dataset.mmDur ?? 30);
          const reason = String(reasonInput?.value || '').trim();
          kickBtn.disabled = true;
          errEl.textContent = '';
          try {
            const res = await api(`/patterns/${id}/room-kick`, {
              method: 'POST',
              body: { actor_key: m.actor_key, client_id: m.clientId, minutes, reason, actor_name: m.name },
            });
            kicked = true;
            members = members.filter((x) => !(x.clientId === m.clientId || (m.actor_key && x.actor_key === m.actor_key)));
            renderMembers();
            syncCursorsWithMembers();
            const label = res.permanent ? '永久' : durLabel(Number(res.minutes));
            toast(`已把 ${m.name} 请出画室（${label}）${reason ? '：' + reason : ''}`, 'success', 3600);
            kickBtn.innerHTML = `${icon('check')} 已请出画室`;
            muteBtn.disabled = true;
            await loadBanList(listEl, '还没有成员被封禁，画室很和谐');
          } catch (err) {
            errEl.textContent = err?.message || '操作失败，请再试一次';
            kickBtn.disabled = false;
          }
        });
      },
    });
  }

  /* ----------------------------- 色板与用色 ----------------------------- */

  function seriesList() {
    const out = [];
    palette.forEach((c) => {
      if (!out.includes(c.series)) out.push(c.series);
    });
    return out;
  }

  /** 色板搜索：色号、色名、色系字母/名称、HEX 都能搜；空格分隔多个关键词时需同时命中 */
  function matchColorQuery(c, rawQuery) {
    const q = String(rawQuery || '').trim().toUpperCase();
    if (!q) return true;
    const hay = `${c.code || ''} ${c.series_name || ''} ${c.series || ''} ${c.hex || ''}`.toUpperCase();
    return q.split(/\s+/).every((t) => hay.includes(t));
  }

  function updatePaletteChrome(count) {
    if (paletteClear) paletteClear.hidden = !paletteQuery;
    if (!paletteMeta) return;
    if (paletteQuery.trim()) {
      paletteMeta.innerHTML = `找到 <b>${fmtNum(count)}</b> 个色号 · 可搜色号 / 色名 / 色系 / HEX`;
    } else if (seriesFilter !== 'all') {
      paletteMeta.textContent = `当前色系 ${fmtNum(count)} 个色号 · 共 ${palette.length} 个`;
    } else {
      paletteMeta.textContent = `共 ${palette.length} 个色号 · 可直接搜色号或色名`;
    }
  }

  function renderSeriesTabs() {
    if (!seriesHost) return;
    const list = ['all', ...seriesList()];
    seriesHost.innerHTML = list
      .map((s) => `<button type="button" class="series-tab ${seriesFilter === s && !paletteQuery.trim() ? 'is-active' : ''}" data-series="${s}">${s === 'all' ? '全部' : `${s} · ${esc(SERIES[s] || '')}`}</button>`)
      .join('');
  }

  function renderSwatches() {
    if (!swatchesHost) return;
    const searching = !!paletteQuery.trim();
    const list = [];
    for (let i = 0; i < palette.length; i++) {
      const c = palette[i];
      if (searching) {
        if (!matchColorQuery(c, paletteQuery)) continue;
      } else if (seriesFilter !== 'all' && c.series !== seriesFilter) {
        continue;
      }
      list.push({ ...c, index: i });
    }
    updatePaletteChrome(list.length);
    if (!list.length) {
      swatchesHost.innerHTML = `<p class="swatch-empty">没有找到匹配的色号，换个关键词试试（比如 H2、云朵白、糖果色）</p>`;
      return;
    }
    swatchesHost.innerHTML = list
      .map(
        (c) => `<button type="button" class="swatch ${c.index === tool.color ? 'is-active' : ''}" style="background:${c.hex};color:${inkFor(c.hex)}" data-color-index="${c.index}" title="${c.code} · ${c.series_name} · ${c.hex}" aria-label="色号 ${c.code} ${c.series_name}">${c.code}</button>`
      )
      .join('');
  }

  function renderCurrentColor() {
    if (!currentColorEl) return;
    const c = palette[tool.color];
    if (!c) {
      currentColorEl.innerHTML = '';
      updateFillCounter();
      return;
    }
    const totalCount = countsMap.get(tool.color) || 0;
    const doneCount = Math.min(totalCount, placedByColor.get(tool.color) || 0);
    const left = Math.max(0, totalCount - doneCount);
    let countText = '暂未使用';
    if (totalCount) countText = left ? `待填 ${fmtNum(left)} / ${fmtNum(totalCount)}` : `已填完 ${fmtNum(totalCount)}`;
    // 下方「填色计数」跟着当前颜色走：换颜色就只统计新颜色的已填 / 未填
    updateFillCounter();
    currentColorEl.innerHTML = `
      <span class="cc-swatch" style="background:${c.hex}"></span>
      <div class="cc-text"><small>当前颜色</small><b>${esc(c.code)} · ${esc(c.series_name)}</b></div>
      <span class="cc-count">${countText}</span>`;
  }

  function renderUsage() {
    if (!usageHost) return;
    const beads = statsSnapshot.beads;
    if (usageSummary) usageSummary.textContent = usageCounts.length ? `已填 ${fmtNum(placedCount)} / ${fmtNum(beads)} 格 · ${usageCounts.length} 色` : '';
    if (usageClear) usageClear.hidden = !usageQuery;
    if (!usageCounts.length) {
      usageHost.innerHTML = `<div class="usage-empty">${icon('palette')}<p>还没有涂上颜色。<br>从色板选一颗豆子，在图纸上填第一格吧。</p></div>`;
      return;
    }
    const max = usageCounts[0].count || 1;
    const searching = !!usageQuery.trim();
    const rows = usageCounts.filter((c) => matchColorQuery(c, usageQuery));
    if (!rows.length) {
      usageHost.innerHTML = `<p class="swatch-empty">没有找到匹配的用色，换个关键词试试</p>`;
      return;
    }
    usageHost.innerHTML = rows
      .map((c) => {
        const pct = Math.max(5, Math.round((c.count / max) * 100));
        const done = Math.min(c.count, placedByColor.get(c.index) || 0);
        const left = Math.max(0, c.count - done);
        return `<button type="button" class="usage-row ${c.index === tool.color ? 'is-active' : ''} ${left === 0 ? 'is-done' : ''}" data-color-index="${c.index}" title="${esc(c.code)} · ${esc(c.series_name)} · 共 ${fmtNum(c.count)} 颗，已填 ${fmtNum(done)} 颗，还差 ${fmtNum(left)} 颗">
          <span class="usage-swatch" style="background:${c.hex}"></span>
          <span class="usage-code"><b>${esc(c.code)}</b><small>${esc(c.series_name)}</small></span>
          <span class="usage-bar"><i style="width:${pct}%;background:${c.hex}"></i></span>
          <span class="usage-count">${left ? fmtNum(left) : icon('check')}</span>
        </button>`;
      })
      .join('');
  }

  function selectColor(idx) {
    if (!palette[idx]) return;
    tool.color = idx;
    if (tool.current === 'eraser' || tool.current === 'picker' || tool.current === 'hand') setTool('pencil');
    $$('.swatch.is-active', swatchesHost).forEach((el) => el.classList.remove('is-active'));
    const active = swatchesHost?.querySelector(`[data-color-index="${idx}"]`);
    if (active) active.classList.add('is-active');
    $$('.usage-row.is-active', usageHost).forEach((el) => el.classList.remove('is-active'));
    const row = usageHost?.querySelector(`.usage-row[data-color-index="${idx}"]`);
    if (row) row.classList.add('is-active');
    renderCurrentColor();
    // 「按色编号」模式下换颜色要立刻重绘，把序号切到新选的颜色上
    requestDraw();
  }

  /* ----------------------------- 统计 ----------------------------- */

  const statsSnapshot = { beads: 0, colors: 0, placed: 0 };
  let placedByColor = new Map();
  let usageQuery = '';

  /** 统计已填色（已拼成豆子）的总数与各色数量；只在 cells 仍有颜色的格子上计入 */
  function recountPlaced() {
    let n = 0;
    const byColor = new Map();
    for (let i = 0; i < total; i++) {
      if (!placed[i]) continue;
      // 格子上有豆子：按图纸设计色也有颜色，或是错色覆盖在原本空白的格子上
      if (cells[i] < 0 && !beadColors.has(i)) continue;
      n++;
      if (cells[i] >= 0) byColor.set(cells[i], (byColor.get(cells[i]) || 0) + 1);
    }
    placedCount = n;
    placedByColor = byColor;
    statsSnapshot.placed = n;
    return n;
  }

  function updateProgressUI() {
    const beads = statsSnapshot.beads;
    const pct = beads > 0 ? Math.min(100, Math.round((placedCount / beads) * 100)) : 0;
    if (progressBar) progressBar.style.width = `${pct}%`;
    if (progressText) progressText.textContent = beads > 0 ? `已填 ${fmtNum(placedCount)} / ${fmtNum(beads)}` : '已填 0 / 0';
    if (progressChip) {
      const done = beads > 0 && placedCount >= beads;
      progressChip.classList.toggle('is-done', done);
      progressChip.title = beads > 0
        ? `填色进度 ${pct}%：${done ? '整张图纸已经填完啦' : `还差 ${fmtNum(beads - placedCount)} 格没填`}`
        : '图纸还没上色，先从色板挑一个颜色吧';
    }
  }

  /** 「填色计数」卡片：只统计当前选中颜色（比如选了 A2 就只显示 A2 已填 / 未填 / 总计与进度） */
  function updateFillCounter() {
    if (!fillCounterEl) return;
    const col = palette[tool.color];
    if (fcSwatch) fcSwatch.style.background = col ? col.hex : 'transparent';
    if (fcCode) fcCode.textContent = col ? col.code : '—';
    const totalCount = col ? countsMap.get(tool.color) || 0 : 0;
    const filled = Math.min(totalCount, col ? placedByColor.get(tool.color) || 0 : 0);
    const unfilled = Math.max(0, totalCount - filled);
    const pct = totalCount > 0 ? Math.min(100, Math.round((filled / totalCount) * 100)) : 0;
    if (fcFilled) fcFilled.textContent = fmtNum(filled);
    if (fcUnfilled) fcUnfilled.textContent = fmtNum(unfilled);
    if (fcTotal) fcTotal.textContent = fmtNum(totalCount);
    if (fcPct) fcPct.textContent = `${pct}%`;
    if (fcBarFill) fcBarFill.style.width = `${pct}%`;
    if (fcBar) {
      fcBar.setAttribute('aria-valuenow', String(pct));
      fcBar.title = col
        ? (totalCount > 0 ? `${col.code}：已填 ${fmtNum(filled)} 颗，未填 ${fmtNum(unfilled)} 颗` : `${col.code} 这张图纸没用到`)
        : '先选一个颜色';
    }
    const allDone = totalCount > 0 && filled >= totalCount;
    fillCounterEl.classList.toggle('is-done', allDone);
    if (fcNote) {
      if (!col) fcNote.textContent = '先选一个颜色，这里只统计它的已填 / 未填';
      else if (!totalCount) fcNote.textContent = `${col.code} · ${col.series_name} 这张图纸没用到这个颜色`;
      else if (allDone) fcNote.textContent = `${col.code} · ${col.series_name} 已经填完啦`;
      else fcNote.textContent = `${col.code} · ${col.series_name}：已填 ${fmtNum(filled)} 颗，还差 ${fmtNum(unfilled)} 颗`;
    }
  }

  function refreshStats() {
    const stats = statsFromCells(cells);
    statsSnapshot.beads = stats.beads;
    statsSnapshot.colors = stats.colors;
    usageCounts = countsFromCells(cells, palette);
    countsMap = new Map(usageCounts.map((c) => [c.index, c.count]));
    const prevPlaced = placedCount;
    recountPlaced();
    if (prevPlaced !== placedCount) requestDraw();
    updateProgressUI();
    updateHoverInfo();
    renderUsage();
    renderCurrentColor();
    syncAutoFillBtn();
  }

  /* ----------------------------- 工具与操作 ----------------------------- */

  function updateUndoUI() {
    if (undoBtn) undoBtn.disabled = !editable || !undoStack.length;
    if (redoBtn) redoBtn.disabled = !editable || !redoStack.length;
    if (stepsUndoBtn) stepsUndoBtn.disabled = !editable || !undoStack.length;
    if (stepsRedoBtn) stepsRedoBtn.disabled = !editable || !redoStack.length;
  }

  function updateStepsUI() {
    if (stepsBadge) {
      stepsBadge.hidden = !undoStack.length;
      stepsBadge.textContent = undoStack.length > 99 ? '99+' : String(undoStack.length);
    }
    if (stepsUndoBtn) stepsUndoBtn.disabled = !editable || !undoStack.length;
    if (stepsRedoBtn) stepsRedoBtn.disabled = !editable || !redoStack.length;
  }

  /** 把一步操作概括成一句人话，显示在步骤面板里（颜色改动 + 填色/取下进度 + 错色豆子颜色） */
  function summarizeOps(rec) {
    const ops = Array.isArray(rec) ? rec : rec?.ops || [];
    const marks = Array.isArray(rec?.marks) ? rec.marks : [];
    const tints = Array.isArray(rec?.tints) ? rec.tints : [];
    let erased = 0;
    const codes = new Map();
    let painted = 0;
    ops.forEach((op) => {
      const after = op[2];
      if (after === undefined || after < 0) {
        erased++;
        return;
      }
      painted++;
      const code = palette[after]?.code || `#${after}`;
      codes.set(code, (codes.get(code) || 0) + 1);
    });
    const tintCodes = new Map();
    tints.forEach((t) => {
      const after = t[2];
      if (after >= 0) {
        const code = palette[after]?.code || `#${after}`;
        tintCodes.set(code, (tintCodes.get(code) || 0) + 1);
      }
    });
    let filled = 0;
    let taken = 0;
    marks.forEach((m) => {
      if (m[2] === 1) filled++;
      else if (m[2] === 0) taken++;
    });
    const parts = [];
    if (codes.size) {
      const list = [...codes.entries()].sort((a, b) => b[1] - a[1]);
      if (list.length <= 2) parts.push(list.map(([c, n]) => `${c} ×${n}`).join('、'));
      else parts.push(`${list[0][0]} 等 ${list.length} 色 · ${painted} 格`);
    }
    if (tintCodes.size) {
      const list = [...tintCodes.entries()].sort((a, b) => b[1] - a[1]);
      if (list.length <= 2) parts.push(list.map(([c, n]) => `${c} ×${n}`).join('、'));
      else parts.push(`${list[0][0]} 等 ${list.length} 色 · ${tints.length} 格`);
    }
    if (erased) parts.push(`擦除 ${erased} 格`);
    if (filled) parts.push(`填上 ${fmtNum(filled)} 格`);
    if (taken) parts.push(`取下 ${fmtNum(taken)} 颗`);
    return parts.join(' · ') || `改动 ${ops.length + marks.length + tints.length} 格`;
  }

  function renderSteps() {
    if (!stepsListEl) return;
    updateStepsUI();
    const undoRows = [...undoStack].reverse();
    const redoRows = [...redoStack].reverse();
    if (!undoRows.length && !redoRows.length) {
      stepsListEl.innerHTML = `<div class="steps-empty">${icon('list')}<p>还没有可以撤回的步骤。<br>动笔涂一涂，每一步改动都会记在这里，随时可以撤回或删除某一步。</p></div>`;
      return;
    }
    const rowHtml = (rec, kind) => {
      const isUndo = kind === 'undo';
      // 同一格可能同时改了颜色和填色进度，按格去重后再显示步数
      const touched = new Set();
      (rec.ops || []).forEach((o) => touched.add(o[0]));
      (rec.marks || []).forEach((m) => touched.add(m[0]));
      (rec.tints || []).forEach((t) => touched.add(t[0]));
      const count = touched.size || 1;
      return `<div class="step-row ${isUndo ? '' : 'is-redo'}" data-step-seq="${rec.seq}" data-step-kind="${kind}">
        <span class="step-no">${rec.seq}</span>
        <div class="step-main">
          <b>${esc(rec.summary || `改动 ${count} 格`)}</b>
          <small>${rec.at ? `${esc(clockTime(Math.floor(rec.at / 1000)))} · ` : ''}${count} 格${isUndo ? '' : ' · 已撤回'}</small>
        </div>
        <div class="step-actions">
          ${isUndo
            ? `<button class="step-btn" type="button" data-step-undo-one="${rec.seq}" title="只撤回这一步的改动，后面的步骤尽量保留">删除此步</button>
               <button class="step-btn is-ghost" type="button" data-step-goto="${rec.seq}" title="把这一步和它之后的所有步骤一起撤回">撤到此处</button>`
            : `<button class="step-btn is-redo" type="button" data-step-redo-to="${rec.seq}" title="把这一步重新做回来">恢复到此处</button>`}
        </div>
      </div>`;
    };
    stepsListEl.innerHTML = `
      <div class="steps-section">
        <div class="steps-section-head"><span>可以撤回的步骤</span><em>${undoRows.length} 步</em></div>
        ${undoRows.length ? undoRows.map((r) => rowHtml(r, 'undo')).join('') : `<p class="steps-none">没有可撤回的步骤了</p>`}
      </div>
      ${redoRows.length
        ? `<div class="steps-section steps-section-redo">
            <div class="steps-section-head"><span>已撤回 · 可以重做</span><em>${redoRows.length} 步</em></div>
            ${redoRows.map((r) => rowHtml(r, 'redo')).join('')}
          </div>`
        : ''}`;
  }

  /** 把一步记录里的改动反向写回画布（只改当前仍等于 after 的格子） */
  function revertRecord(rec, onlyUntouched = false) {
    let changed = 0;
    let skipped = 0;
    (rec.ops || []).forEach(([i, before, after]) => {
      if (onlyUntouched && cells[i] !== after) {
        skipped++;
        return;
      }
      if (cells[i] !== before) {
        cells[i] = before;
        pending.set(i, before);
        changed++;
      }
    });
    (rec.marks || []).forEach(([i, before, after]) => {
      if (onlyUntouched && placed[i] !== after) {
        skipped++;
        return;
      }
      if (placed[i] !== before) {
        placed[i] = before;
        pendingMarks.set(i, before);
        changed++;
      }
    });
    (rec.tints || []).forEach(([i, before, after]) => {
      const cur = beadColors.has(i) ? beadColors.get(i) : -1;
      if (onlyUntouched && cur !== after) {
        skipped++;
        return;
      }
      if (cur !== before) {
        if (before < 0) beadColors.delete(i);
        else beadColors.set(i, before);
        pendingTints.set(i, before);
        changed++;
      }
    });
    return { changed, skipped };
  }

  function reapplyRecord(rec) {
    let changed = 0;
    (rec.ops || []).forEach(([i, , after]) => {
      if (cells[i] !== after) {
        cells[i] = after;
        pending.set(i, after);
        changed++;
      }
    });
    (rec.marks || []).forEach(([i, , after]) => {
      if (placed[i] !== after) {
        placed[i] = after;
        pendingMarks.set(i, after);
        changed++;
      }
    });
    (rec.tints || []).forEach(([i, , after]) => {
      const cur = beadColors.has(i) ? beadColors.get(i) : -1;
      if (cur !== after) {
        if (after < 0) beadColors.delete(i);
        else beadColors.set(i, after);
        pendingTints.set(i, after);
        changed++;
      }
    });
    return changed;
  }

  function cursorForTool(name) {
    if (name === 'hand') return 'grab';
    if (name === 'picker') return 'copy';
    if (name === 'eraser' || name === 'fill') return 'cell';
    return 'crosshair';
  }

  function setTool(name) {
    if (!['pencil', 'eraser', 'picker', 'fill', 'line', 'rect', 'ellipse', 'hand'].includes(name)) return;
    tool.current = name;
    wrap.dataset.tool = name;
    $$('.tool-btn[data-tool]', $root).forEach((b) => b.classList.toggle('is-active', b.dataset.tool === name));
    canvas.style.cursor = cursorForTool(name);
    requestDraw();
  }

  /** 对称按钮外观：关闭时是普通按钮，开启后高亮并显示当前对称方向 */
  function applyMirrorUI() {
    const m = mirrorMode();
    if (!mirrorBtn) return;
    const on = m !== 'off';
    mirrorBtn.classList.toggle('is-on', on);
    mirrorBtn.classList.toggle('is-active', on);
    mirrorBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    const names = { off: '', h: '左右镜像', v: '上下镜像', hv: '四向镜像' };
    mirrorBtn.title = on
      ? `${names[m]}已开启：画笔、橡皮、直线、矩形、圆形会同时在对称位置落笔（M 切换）`
      : '镜像对称 (M)：让画笔、橡皮、直线、矩形、圆形同时在对称位置落笔';
    if (mirrorLabel) mirrorLabel.textContent = MIRROR_LABELS[m];
  }

  function cycleMirror() {
    const cur = mirrorMode();
    const next = MIRROR_MODES[(MIRROR_MODES.indexOf(cur) + 1) % MIRROR_MODES.length];
    viewPrefs.mirror = next;
    saveViewPrefs(viewPrefs);
    applyMirrorUI();
    updateHoverInfo();
    requestDraw();
    const msg = {
      off: '已关闭镜像对称',
      h: '左右对称已开启：落笔会同时画到左右对称的位置',
      v: '上下对称已开启：落笔会同时画到上下对称的位置',
      hv: '四向对称已开启：落笔会同时画到四个对称位置',
    };
    toast(msg[next], 'success', 2000);
  }

  function rememberOp(opId) {
    appliedOpIds.add(opId);
    if (appliedOpIds.size > 4000) {
      const first = appliedOpIds.values().next().value;
      appliedOpIds.delete(first);
    }
  }

  function afterLocalChange(record) {
    const stepCells = record
      ? (record.ops?.length || 0) + (record.marks?.length || 0) + (record.tints?.length || 0)
      : 0;
    if (record && stepCells) {
      stepSeq++;
      record.seq = stepSeq;
      record.at = Date.now();
      record.summary = summarizeOps(record);
      undoStack.push(record);
      if (undoStack.length > MAX_UNDO) undoStack.shift();
      redoStack.length = 0;
    }
    updateUndoUI();
    renderSteps();
    if (pending.size || pendingMarks.size || pendingTints.size) {
      setSaveState('dirty');
      scheduleFlush(500);
    }
    requestDraw();
    requestStats();
  }

  function undo() {
    if (!editable) return;
    const rec = undoStack.pop();
    if (!rec) return;
    const { changed } = revertRecord(rec);
    redoStack.push(rec);
    if (changed) {
      setSaveState('dirty');
      scheduleFlush(400);
    }
    updateUndoUI();
    renderSteps();
    requestDraw();
    requestStats();
  }

  function redo() {
    if (!editable) return;
    const rec = redoStack.pop();
    if (!rec) return;
    const changed = reapplyRecord(rec);
    undoStack.push(rec);
    if (changed) {
      setSaveState('dirty');
      scheduleFlush(400);
    }
    updateUndoUI();
    renderSteps();
    requestDraw();
    requestStats();
  }

  /** 删除某一步：只撤回这一步的改动，后面的步骤尽量保留 */
  function deleteStep(seq) {
    if (!editable) return;
    const idx = undoStack.findIndex((r) => r.seq === seq);
    if (idx < 0) return;
    const [rec] = undoStack.splice(idx, 1);
    const { changed, skipped } = revertRecord(rec, true);
    if (changed) {
      setSaveState('dirty');
      scheduleFlush(400);
    }
    updateUndoUI();
    renderSteps();
    requestDraw();
    requestStats();
    if (!changed) toast('这一步的改动已经被后面的步骤覆盖，已从步骤里移除', 'info', 2400);
    else if (skipped) toast(`已删除这一步：撤回 ${changed} 格，另外 ${skipped} 格已被后面的步骤改写，保持不动`, 'success', 2800);
    else toast(`已撤回这一步的 ${changed} 格改动`, 'success', 2200);
  }

  /** 撤到某一步之前：把这一步和它之后的所有步骤一起撤回 */
  function undoToStep(seq) {
    if (!editable) return;
    if (!undoStack.some((r) => r.seq === seq)) return;
    let steps = 0;
    let changedCells = 0;
    while (undoStack.length) {
      const rec = undoStack.pop();
      const { changed } = revertRecord(rec);
      changedCells += changed;
      redoStack.push(rec);
      steps++;
      if (rec.seq === seq) break;
    }
    if (changedCells) {
      setSaveState('dirty');
      scheduleFlush(400);
    }
    updateUndoUI();
    renderSteps();
    requestDraw();
    requestStats();
    toast(`已撤回 ${steps} 步、共 ${changedCells} 格改动，可以在下方“可以重做”里恢复`, 'success', 2600);
  }

  /** 重做到某一步：把这一步以及它之前撤回的步骤重新做回来 */
  function redoToStep(seq) {
    if (!editable) return;
    if (!redoStack.some((r) => r.seq === seq)) return;
    let steps = 0;
    let changedCells = 0;
    while (redoStack.length) {
      const rec = redoStack.pop();
      changedCells += reapplyRecord(rec);
      undoStack.push(rec);
      steps++;
      if (rec.seq === seq) break;
    }
    if (changedCells) {
      setSaveState('dirty');
      scheduleFlush(400);
    }
    updateUndoUI();
    renderSteps();
    requestDraw();
    requestStats();
    toast(`已恢复 ${steps} 步、共 ${changedCells} 格改动`, 'success', 2400);
  }

  function pickColor(idx) {
    // 吸管吸的是「画面上看到的颜色」：已填格可能是压在图上的错色豆子
    const c = placed[idx] ? beadIndexAt(idx) : cells[idx];
    if (c === undefined || c < 0) {
      toast('这里是空格子，没有颜色可以吸哦', 'info', 1600);
      return;
    }
    selectColor(c);
    setTool('pencil');
    toast(`吸到了 ${palette[c]?.code || '?'} 号豆子`, 'success', 1400);
  }

  function doFill(startIdx) {
    if (!editable) return;
    const target = cells[startIdx];
    const replacement = tool.color;
    const seen = new Uint8Array(total);
    const stack = [startIdx];
    seen[startIdx] = 1;
    const region = [];
    while (stack.length) {
      const i = stack.pop();
      if (cells[i] !== target) continue;
      region.push(i);
      const x = i % W;
      const y = (i - x) / W;
      if (x > 0 && !seen[i - 1]) {
        seen[i - 1] = 1;
        stack.push(i - 1);
      }
      if (x < W - 1 && !seen[i + 1]) {
        seen[i + 1] = 1;
        stack.push(i + 1);
      }
      if (y > 0 && !seen[i - W]) {
        seen[i - W] = 1;
        stack.push(i - W);
      }
      if (y < H - 1 && !seen[i + W]) {
        seen[i + W] = 1;
        stack.push(i + W);
      }
    }
    if (!region.length) return;
    const ops = [];
    const marks = [];
    if (target === replacement) {
      // 同色填充：把这一片还没填色的格子直接填好（已填好的不动）
      for (const i of region) {
        if (placed[i]) continue;
        placed[i] = 1;
        pendingMarks.set(i, 1);
        marks.push([i, 0, 1]);
      }
      if (!marks.length) {
        toast('这一片已经填好啦', 'info', 1400);
        return;
      }
      afterLocalChange({ ops, marks });
      return;
    }
    const tints = [];
    for (const i of region) {
      const before = cells[i];
      cells[i] = replacement;
      pending.set(i, replacement);
      ops.push([i, before, replacement]);
      if (beadColors.has(i)) {
        // 油漆桶改的是图纸设计色：压在格子上的错色豆子覆盖一并去掉，统一显示新设计色
        const prevTint = beadColors.get(i);
        beadColors.delete(i);
        pendingTints.set(i, -1);
        tints.push([i, prevTint, -1]);
      }
      if (!placed[i]) {
        placed[i] = 1;
        pendingMarks.set(i, 1);
        marks.push([i, 0, 1]);
      }
    }
    afterLocalChange({ ops, marks, tints });
  }

  function paintAt(idx, erase) {
    const before = cells[idx];
    if (before === undefined) return false;
    if (erase) {
      // 橡皮/右键：先「取下」已经填好的豆子，回到半透明图纸；同一笔里不重复改同一格
      if (stroke && stroke.marks.has(idx) && stroke.marks.get(idx).after === 0) return false;
      if (placed[idx]) {
        placed[idx] = 0;
        pendingMarks.set(idx, 0);
        if (stroke) {
          const m = stroke.marks.get(idx);
          if (m) m.after = 0;
          else stroke.marks.set(idx, { before: 1, after: 0 });
        }
        if (beadColors.has(idx)) {
          // 取下的若是错色豆子：去掉覆盖，图纸原本的设计色（如 F18）立刻回来
          const prevTint = beadColors.get(idx);
          beadColors.delete(idx);
          pendingTints.set(idx, -1);
          if (stroke) {
            const t = stroke.tints.get(idx);
            if (t) t.after = -1;
            else stroke.tints.set(idx, { before: prevTint, after: -1 });
          }
        }
        return true;
      }
      if (before < 0) return false;
      // 还没放豆子的图纸格：擦掉这一格的图纸颜色（变成空格子）
      cells[idx] = -1;
      pending.set(idx, -1);
      if (stroke) {
        const rec = stroke.ops.get(idx);
        if (rec) rec.after = -1;
        else stroke.ops.set(idx, { before, after: -1 });
      }
      return true;
    }
    const after = tool.color;
    if (!placed[idx]) {
      // 往图纸格上放豆子：豆子颜色只记进覆盖表，绝不改写 cells 图纸设计色
      placed[idx] = 1;
      pendingMarks.set(idx, 1);
      if (stroke) {
        const m = stroke.marks.get(idx);
        if (m) m.after = 1;
        else stroke.marks.set(idx, { before: 0, after: 1 });
      }
      if (before !== after || beadColors.has(idx)) {
        const prev = beadColors.has(idx) ? beadColors.get(idx) : -1;
        const next = before === after ? -1 : after;
        if (next < 0) beadColors.delete(idx);
        else beadColors.set(idx, next);
        pendingTints.set(idx, next);
        if (stroke) {
          const t = stroke.tints.get(idx);
          if (t) t.after = next;
          else stroke.tints.set(idx, { before: prev, after: next });
        }
      } else {
        // 与图纸同色：半透明引导格直接变豆子，不需要颜色覆盖
      }
      return true;
    }
    // 格子上已经有豆子：再涂色 = 换这颗豆子的颜色；涂回图纸设计色时去掉覆盖
    const cur = beadIndexAt(idx);
    if (cur === after) return false;
    const prev = beadColors.has(idx) ? beadColors.get(idx) : -1;
    const next = after === before ? -1 : after;
    const same = (prev < 0 && next < 0) || prev === next;
    if (same) return false;
    if (next < 0) beadColors.delete(idx);
    else beadColors.set(idx, next);
    pendingTints.set(idx, next);
    if (stroke) {
      const t = stroke.tints.get(idx);
      if (t) t.after = next;
      else stroke.tints.set(idx, { before: prev, after: next });
    }
    return true;
  }

  function strokeLine(x0, y0, x1, y1, erase) {
    let dx = Math.abs(x1 - x0);
    let sx = x0 < x1 ? 1 : -1;
    let dy = -Math.abs(y1 - y0);
    let sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    let guard = 0;
    for (;;) {
      paintMirrored(y0 * W + x0, erase);
      if ((x0 === x1 && y0 === y1) || ++guard > 600) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        x0 += sx;
      }
      if (e2 <= dx) {
        err += dx;
        y0 += sy;
      }
    }
  }

  /* ----------------------------- 指针交互 ----------------------------- */

  function cellAtEvent(e) {
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    return {
      px,
      py,
      ix: Math.floor((px - view.ox) / view.cell),
      iy: Math.floor((py - view.oy) / view.cell),
    };
  }

  function inGrid(ix, iy) {
    return ix >= 0 && ix < W && iy >= 0 && iy < H;
  }

  function updateHoverInfo() {
    if (!hoverInfo) return;
    if (inGrid(hover.ix, hover.iy)) {
      const cellIndex = hover.iy * W + hover.ix;
      const isPlaced = !!placed[cellIndex];
      const colIdx = isPlaced ? beadIndexAt(cellIndex) : cells[cellIndex];
      const col = colIdx >= 0 ? palette[colIdx] : null;
      if (col) {
        const state = viewPrefs.preview ? '成品预览' : isPlaced ? '已拼好' : '待填色';
        let extra = '';
        if (isPlaced && beadColors.has(cellIndex)) {
          // 错色豆子：提示图纸原本的颜色，取下豆子就会恢复
          const design = cells[cellIndex];
          const dCode = design >= 0 && palette[design] ? `${esc(palette[design].code)} ${esc(palette[design].series_name)}` : '空格子';
          extra = ` · 图纸原色 <b>${dCode}</b>（取下豆子恢复）`;
        }
        hoverInfo.innerHTML = `${icon('info')} 第 ${hover.iy + 1} 行 · 第 ${hover.ix + 1} 列 · <b>${esc(col.code)} ${esc(col.series_name)}</b> · ${state}${extra}`;
      } else {
        hoverInfo.innerHTML = `${icon('info')} 第 ${hover.iy + 1} 行 · 第 ${hover.ix + 1} 列 · 空格子`;
      }
    } else {
      const m = mirrorMode();
      const tip = m === 'off'
        ? '按住拖动填色 · 直线 L / 矩形 R / 圆形 C · 滚轮缩放 · 右键取下'
        : `${MIRROR_LABELS[m]}对称已开启（M 切换）· 直线 L / 矩形 R / 圆形 C · 右键取下`;
      hoverInfo.innerHTML = `${icon('info')} ${tip}`;
    }
  }

  function updateHover(e, pe) {
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const insideCanvas = px >= 0 && py >= 0 && px <= rect.width && py <= rect.height;
    const nx = insideCanvas ? Math.floor((px - view.ox) / view.cell) : -1;
    const ny = insideCanvas ? Math.floor((py - view.oy) / view.cell) : -1;
    if (nx !== hover.ix || ny !== hover.iy) {
      hover.ix = inGrid(nx, ny) ? nx : -1;
      hover.iy = inGrid(nx, ny) ? ny : -1;
      updateHoverInfo();
      requestDraw();
    }
    if (pe) maybeSendCursor(nx, ny);
  }

  function onPointerDown(e) {
    const pt = cellAtEvent(e);
    const wantPan = e.button === 1 || spaceHeld || tool.current === 'hand';
    if (wantPan) {
      panDrag = { startX: e.clientX, startY: e.clientY, panX: tool.panX, panY: tool.panY };
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch (err) {
        /* 忽略 */
      }
      wrap.classList.add('is-panning');
      e.preventDefault();
      return;
    }
    if (!editable) {
      toast('当前是只读模式，不能再修改这张图纸', 'info', 1800);
      return;
    }
    if (e.button !== 0 && e.button !== 2) return;
    if (!inGrid(pt.ix, pt.iy)) return;
    hover.ix = pt.ix;
    hover.iy = pt.iy;
    e.preventDefault();

    const idx = pt.iy * W + pt.ix;
    if (e.button === 0 && tool.current === 'picker') {
      pickColor(idx);
      return;
    }
    if (e.button === 0 && tool.current === 'fill') {
      doFill(idx);
      return;
    }
    const erase = tool.current === 'eraser' || e.button === 2;
    if (isShapeTool(tool.current)) {
      // 直线 / 矩形 / 圆形：先记下起点，拖动时只画预览，松手才真正落笔
      stroke = {
        ops: new Map(),
        marks: new Map(),
        tints: new Map(),
        lastX: pt.ix,
        lastY: pt.iy,
        erase,
        shape: { kind: tool.current, x0: pt.ix, y0: pt.iy, x1: pt.ix, y1: pt.iy },
      };
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch (err) {
        /* 忽略 */
      }
      wrap.classList.add('is-drawing');
      requestDraw();
      maybeSendCursor(pt.ix, pt.iy);
      return;
    }
    stroke = { ops: new Map(), marks: new Map(), tints: new Map(), lastX: pt.ix, lastY: pt.iy, erase };
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch (err) {
      /* 忽略 */
    }
    wrap.classList.add('is-drawing');
    if (paintMirrored(idx, erase)) requestDraw();
    maybeSendCursor(pt.ix, pt.iy);
  }

  function onPointerMove(e) {
    const pe = e.pointerType !== 'touch';
    updateHover(e, pe);
    if (panDrag) {
      tool.panX = panDrag.panX + (e.clientX - panDrag.startX);
      tool.panY = panDrag.panY + (e.clientY - panDrag.startY);
      clampPan();
      requestDraw();
      return;
    }
    if (!stroke) return;
    if (stroke.shape) {
      const pt = cellAtEvent(e);
      const s = stroke.shape;
      const cx = clamp(pt.ix, 0, W - 1);
      const cy = clamp(pt.iy, 0, H - 1);
      if (cx !== s.x1 || cy !== s.y1) {
        s.x1 = cx;
        s.y1 = cy;
        requestDraw();
      }
      return;
    }
    const pt = cellAtEvent(e);
    // 手指或鼠标拖出边界时，线画到最近的边缘格
    const cx = clamp(pt.ix, 0, W - 1);
    const cy = clamp(pt.iy, 0, H - 1);
    if (cx === stroke.lastX && cy === stroke.lastY) return;
    strokeLine(stroke.lastX, stroke.lastY, cx, cy, stroke.erase);
    stroke.lastX = cx;
    stroke.lastY = cy;
    requestDraw();
  }

  function endStroke() {
    if (!stroke) return;
    const s = stroke;
    if (s.shape) {
      // 松手时按最终形状逐格落笔，记成同一步改动（可一步撤销）
      const list = shapeCellList(s.shape);
      for (const i of list) paintAt(i, s.erase);
    }
    stroke = null;
    wrap.classList.remove('is-drawing');
    const ops = [];
    s.ops.forEach((v, i) => {
      if (v.before !== v.after) ops.push([i, v.before, v.after]);
    });
    const marks = [];
    s.marks.forEach((v, i) => {
      if (v.before !== v.after) marks.push([i, v.before, v.after]);
    });
    const tints = [];
    s.tints.forEach((v, i) => {
      if (v.before !== v.after) tints.push([i, v.before, v.after]);
    });
    if (ops.length || marks.length || tints.length) {
      afterLocalChange({ ops, marks, tints });
    } else {
      requestDraw();
    }
  }

  function onPointerUp(e) {
    if (panDrag) {
      panDrag = null;
      wrap.classList.remove('is-panning');
    }
    endStroke();
    if (e && e.pointerType === 'touch') maybeSendCursor(-1, -1);
  }

  function onPointerLeave() {
    if (stroke || panDrag) return;
    if (hover.ix !== -1 || hover.iy !== -1) {
      hover.ix = -1;
      hover.iy = -1;
      updateHoverInfo();
      requestDraw();
    }
    maybeSendCursor(-1, -1);
  }

  function zoomAt(px, py, factor) {
    if (view.W <= 0) return;
    const oldCell = view.fit * tool.zoom;
    const oldOx = (view.W - W * oldCell) / 2 + tool.panX;
    const oldOy = (view.H - H * oldCell) / 2 + tool.panY;
    const gx = (px - oldOx) / oldCell;
    const gy = (py - oldOy) / oldCell;
    const next = clamp(tool.zoom * factor, 0.35, 8);
    if (next === tool.zoom) return;
    tool.zoom = next;
    const newCell = view.fit * tool.zoom;
    tool.panX = px - gx * newCell - (view.W - W * newCell) / 2;
    tool.panY = py - gy * newCell - (view.H - H * newCell) / 2;
    clampPan();
    requestDraw();
  }

  function zoomBy(factor) {
    zoomAt(view.W / 2, view.H / 2, factor);
  }

  function fitView() {
    tool.zoom = 1;
    tool.panX = 0;
    tool.panY = 0;
    requestDraw();
  }

  function onWheel(e) {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const delta = clamp(e.deltaY, -140, 140);
    zoomAt(px, py, Math.exp(-delta * 0.0022));
  }

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointerleave', onPointerLeave);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);

  /* ----------------------------- 保存 ----------------------------- */

  function opsPayload(entries, opId) {
    return {
      ops: entries,
      op_id: opId,
      ...authBody(),
    };
  }

  function scheduleFlush(delay = 500) {
    if (disposed) return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      flush();
    }, delay);
  }

  async function flush() {
    if (saving || disposed || destroyed) return;
    if (!pending.size && !pendingMarks.size && !pendingTints.size) {
      if (saveState === 'dirty') setSaveState('saved');
      return;
    }
    if (!editable) return;
    saving = true;
    const snapshot = new Map(pending);
    const entries = [...snapshot.entries()];
    saveState = 'saving';
    updateSaveState();
    try {
      // 单次改动最多 6000 条（撤销一大片「一键完成」可能上万格），按批顺序保存，避免被服务端拒绝
      const BATCH = 6000;
      for (let off = 0; off < entries.length; off += BATCH) {
        const chunk = entries.slice(off, off + BATCH);
        const opId = randomId(24);
        rememberOp(opId);
        let res = null;
        let lastErr = null;
        for (let attempt = 0; attempt < 3 && !res; attempt++) {
          try {
            res = await api(`/patterns/${id}/ops`, { method: 'POST', body: opsPayload(chunk, opId) });
          } catch (e) {
            lastErr = e;
            // 权限 / 业务错误不重试，交给外层统一处理
            if (e && (e.status === 401 || e.status === 403 || e.status === 400 || e.status === 422)) throw e;
            if (attempt < 2) await new Promise((r) => setTimeout(r, 200));
          }
        }
        if (!res) throw lastErr || new Error('保存失败');
        rev = Math.max(rev, Number(res.revision) || rev);
        chunk.forEach(([i, c]) => {
          if (pending.get(i) === c) pending.delete(i);
        });
        lastSavedAt = Number(res.updated_at) || lastSavedAt;
        pattern.beads = res.beads;
        pattern.colors_count = res.colors_count;
        if (pattern.cover) pattern.cover = pattern.cover.replace(/v=\d+/, `v=${rev}`);
        if (disposed || destroyed) {
          saving = false;
          return;
        }
      }
      // 云拼豆填色进度 + 错色豆子覆盖：合并成一批按 set / clear / colors 增量提交，服务端按位合并后回传整幅
      if (pendingMarks.size || pendingTints.size) {
        const idxSet = new Set();
        pendingMarks.forEach((v, i) => idxSet.add(i));
        pendingTints.forEach((v, i) => idxSet.add(i));
        const markEntries = [...idxSet];
        for (let off = 0; off < markEntries.length; off += BATCH) {
          const chunk = markEntries.slice(off, off + BATCH);
          const snap = chunk.map((i) => ({
            i,
            mark: pendingMarks.has(i) ? pendingMarks.get(i) : undefined,
            tint: pendingTints.has(i) ? pendingTints.get(i) : undefined,
          }));
          const set = [];
          const clear = [];
          const colors = {};
          snap.forEach(({ i, mark, tint }) => {
            if (mark === 1) set.push(i);
            else if (mark === 0) clear.push(i);
            if (tint !== undefined) colors[i] = tint;
          });
          let mRes = null;
          let mErr = null;
          for (let attempt = 0; attempt < 3 && !mRes; attempt++) {
            try {
              mRes = await api(`/patterns/${id}/progress`, { method: 'POST', body: { set, clear, colors, ...authBody() } });
            } catch (e) {
              mErr = e;
              if (e && (e.status === 401 || e.status === 403 || e.status === 400 || e.status === 422)) throw e;
              if (attempt < 2) await new Promise((r) => setTimeout(r, 200));
            }
          }
          if (!mRes) throw mErr || new Error('进度保存失败');
          snap.forEach(({ i, mark, tint }) => {
            if (mark !== undefined && pendingMarks.get(i) === mark) pendingMarks.delete(i);
            if (tint !== undefined && pendingTints.get(i) === tint) pendingTints.delete(i);
          });
          if (mRes.progress !== undefined) {
            progressRev = Math.max(progressRev, Number(mRes.progress_rev) || 0);
            applyProgressBits(String(mRes.progress), mRes.bead_colors === undefined ? undefined : String(mRes.bead_colors));
          }
          if (mRes.updated_at) lastSavedAt = Number(mRes.updated_at) || lastSavedAt;
          if (disposed || destroyed) {
            saving = false;
            return;
          }
        }
      }
      retryDelay = 800;
      saving = false;
      if (disposed) return;
      if (pending.size || pendingMarks.size || pendingTints.size) {
        saveState = 'dirty';
        updateSaveState();
        scheduleFlush(160);
      } else {
        saveState = 'saved';
        updateSaveState();
      }
      requestStats();
    } catch (err) {
      saving = false;
      if (disposed) return;
      if (err && (err.status === 401 || err.status === 403)) {
        const code = err.code || '';
        if (code === 'frozen') {
          // 主人暂时离开并冻结了画室：保留本地未保存的改动，解冻后自动补交
          frozen = true;
          pattern.collab_frozen = true;
          applyFrozenUI(true);
          return;
        }
        if (code === 'room_locked' && !isOwner && token) {
          const unlocked = await askRoomPassword(id, token, '主人刚刚更新了房间密码，重新输入后就能继续保存改动啦。');
          if (unlocked.ok) {
            roomTicket = unlocked.ticket;
            try {
              collab?.close();
            } catch (e2) {
              /* 忽略 */
            }
            collab = null;
            connectCollab();
            scheduleFlush(220);
            return;
          }
        }
        if (code === 'banned' || code === 'kicked') {
          kickedOut = true;
          setReadonly(err.message || '你已被主人请出画室，暂时只能查看', code);
          renderMuteBanner();
          toast(err.message || '你已被主人请出画室，暂时只能查看', 'error', 3600);
          return;
        }
        setReadonly(err.message || '当前没有修改这张图纸的权限', code || 'forbidden');
        toast(err.message || '当前没有修改权限，图纸已切换为只读', 'error', 3200);
        return;
      }
      saveState = 'error';
      updateSaveState();
      retryDelay = Math.min(6000, Math.round(retryDelay * 1.6));
      scheduleFlush(retryDelay);
    }
  }

  function flushBeacon() {
    if (!editable || destroyed) return;
    if (!pending.size && !pendingMarks.size && !pendingTints.size) return;
    const post = (url, payload) => {
      const body = JSON.stringify(payload);
      let sent = false;
      try {
        fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Pindou-Api': '1' },
          body,
          credentials: 'same-origin',
          keepalive: true,
        }).catch(() => {});
        sent = true;
      } catch (err) {
        sent = false;
      }
      if (!sent && typeof navigator.sendBeacon === 'function') {
        try {
          navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }));
        } catch (err) {
          /* 忽略 */
        }
      }
    };
    if (pending.size) post(`/api.php/patterns/${id}/ops`, opsPayload([...pending.entries()], randomId(24)));
    if (pendingMarks.size || pendingTints.size) {
      const set = [];
      const clear = [];
      const colors = {};
      pendingMarks.forEach((v, i) => {
        if (v === 1) set.push(i);
        else clear.push(i);
      });
      pendingTints.forEach((v, i) => {
        colors[i] = v;
      });
      post(`/api.php/patterns/${id}/progress`, { set, clear, colors, ...authBody() });
    }
  }

  function onVisibility() {
    if (document.visibilityState === 'hidden') flushBeacon();
  }

  window.addEventListener('pagehide', flushBeacon);
  document.addEventListener('visibilitychange', onVisibility);

  /* ----------------------------- 接收远端操作 ----------------------------- */

  /** 用服务端回传的覆盖表替换本地错色豆子颜色，并把还没提交的本地覆盖盖回最上面 */
  function applyBeadColors(raw) {
    if (raw === undefined) return;
    const next = decodeBeadColors(typeof raw === 'string' ? raw : raw, total, palette.length);
    pendingTints.forEach((v, i) => {
      if (i < 0 || i >= total) return;
      if (v < 0) next.delete(i);
      else next.set(i, v);
    });
    beadColors = next;
  }

  /** 用服务端回传的位图替换本地填色进度，并把还没提交的本地标记盖回最上面；同时可带入覆盖表 */
  function applyProgressBits(str, beadStr) {
    if (str !== null && str !== undefined) {
      const next = decodeProgressBits(str, total);
      pendingMarks.forEach((v, i) => {
        if (i >= 0 && i < total) next[i] = v;
      });
      placed = next;
    }
    if (beadStr !== undefined) applyBeadColors(beadStr);
    recountPlaced();
    requestDraw();
    requestStats();
  }

  /** 收到填色进度（实时广播 / 轮询 / 重连补拉 / 自己提交的回包） */
  function applyProgressMessage(msg) {
    if (!msg || disposed) return;
    if (msg.progress_rev !== undefined) progressRev = Math.max(progressRev, Number(msg.progress_rev) || 0);
    if (msg.progress === undefined) {
      if (msg.bead_colors !== undefined) {
        applyBeadColors(String(msg.bead_colors));
        requestDraw();
        requestStats();
      }
      return;
    }
    const prev = placedCount;
    applyProgressBits(String(msg.progress), msg.bead_colors === undefined ? undefined : String(msg.bead_colors));
    const own = msg.clientId && msg.clientId === identity.clientId;
    if (!own && !msg.silent && placedCount !== prev) {
      const who = msg.actor?.name || '有成员';
      const diff = placedCount - prev;
      showActivity(diff > 0 ? `${who} 填上了 ${fmtNum(diff)} 格豆子` : `${who} 取下了 ${fmtNum(-diff)} 颗豆子`);
    }
  }

  function applyOpMessage(msg) {
    if (!msg || disposed) return;
    const own = msg.clientId && msg.clientId === identity.clientId;
    const opId = msg.opId ? String(msg.opId) : '';
    if (opId && appliedOpIds.has(opId)) {
      if (Number(msg.revision) > rev) rev = Number(msg.revision);
      return;
    }
    let changed = 0;
    if (Array.isArray(msg.ops)) {
      for (const op of msg.ops) {
        if (!Array.isArray(op) || op.length < 2) continue;
        const i = Number(op[0]);
        const c = Number(op[1]);
        if (!Number.isInteger(i) || i < 0 || i >= total) continue;
        if (c !== -1 && (c < 0 || c >= palette.length)) continue;
        if (cells[i] !== c) {
          cells[i] = c;
          changed++;
        }
      }
    }
    if (opId) rememberOp(opId);
    if (Number(msg.revision) > rev) rev = Number(msg.revision);
    if (msg.updated_at) pattern.updated_at = Number(msg.updated_at);
    if (changed) {
      requestDraw();
      requestStats();
    }
    if (!own && changed && msg.actor?.name) {
      showActivity(`${msg.actor.name} 刚刚涂了 ${changed} 格`);
    }
  }

  function applyReset(list, revision, meta) {
    if (Array.isArray(list)) {
      for (let i = 0; i < total; i++) {
        const v = Number(list[i]);
        cells[i] = Number.isInteger(v) && v >= 0 && v < palette.length ? v : -1;
      }
      // 还没保存的本地改动继续盖在上面，稍后会被提交
      pending.forEach((c, i) => {
        if (i >= 0 && i < total) cells[i] = c;
      });
    }
    if (meta && meta.progress !== undefined) {
      if (meta.progress_rev !== undefined) progressRev = Math.max(progressRev, Number(meta.progress_rev) || 0);
      applyProgressBits(
        String(meta.progress),
        meta.bead_colors === undefined ? undefined : String(meta.bead_colors)
      );
    } else if (meta && meta.bead_colors !== undefined) {
      applyBeadColors(String(meta.bead_colors));
    }
    if (Number(revision) > rev) rev = Number(revision);
    requestDraw();
    requestStats();
  }

  function applyMeta(msg) {
    if (!msg) return;
    let changed = false;
    if (msg.title && msg.title !== pattern.title) {
      pattern.title = msg.title;
      changed = true;
    }
    if (msg.visibility && msg.visibility !== pattern.visibility) {
      pattern.visibility = msg.visibility;
      changed = true;
    }
    // 一键完成的作弊补全标记（实时 reset 广播或轮询 /ops 都会带过来）
    if (msg.auto_filled !== undefined) {
      const flag = !!msg.auto_filled;
      const at = Number(msg.auto_fill_at) || 0;
      if (flag !== !!pattern.auto_filled || (at && at !== Number(pattern.auto_fill_at || 0))) {
        pattern.auto_filled = flag;
        if (at) pattern.auto_fill_at = at;
        changed = true;
      }
    }
    if (msg.type === 'reset') {
      if (msg.beads !== undefined) pattern.beads = Number(msg.beads) || 0;
      if (msg.colors_count !== undefined) pattern.colors_count = Number(msg.colors_count) || 0;
      if (msg.updated_at) pattern.updated_at = Number(msg.updated_at) || pattern.updated_at;
      if (msg.revision && Number(msg.revision) > rev) rev = Number(msg.revision);
      if (msg.auto_filled && msg.filled !== undefined && msg.clientId && msg.clientId !== identity.clientId) {
        const who = msg.actor?.name || '有成员';
        showActivity(`${who} 用「一键完成」按图纸补全了 ${fmtNum(Number(msg.filled) || 0)} 格，图纸被标记为作弊补全`);
        toast(`${who} 使用了「一键完成」，图纸已按图纸补全并永久标记为作弊补全（纯手工成就已锁定）`, 'info', 4200);
      }
    }
    if (msg.cell_style !== undefined) {
      const nextStyle = normalizeCellStyle(msg.cell_style);
      if (nextStyle !== pattern.cell_style) {
        pattern.cell_style = nextStyle;
        requestDraw();
      }
    }
    if (msg.has_password !== undefined) {
      pattern.has_password = !!msg.has_password;
    }
    if (msg.collab_enabled !== undefined && !!msg.collab_enabled !== !!pattern.collab_enabled) {
      pattern.collab_enabled = !!msg.collab_enabled;
      changed = true;
      if (!isOwner && !pattern.collab_enabled) {
        setReadonly('主人关闭了实时协作，图纸现在只能查看', 'collab_off');
        renderMuteBanner();
        toast('主人关闭了实时协作，当前画室变为只读', 'info', 3200);
      }
    }
    if (msg.collab_frozen !== undefined) {
      const nextFrozen = !!msg.collab_frozen;
      if (nextFrozen !== frozen) {
        frozen = nextFrozen;
        pattern.collab_frozen = nextFrozen;
        applyFrozenUI(true);
      }
    }
    if (msg.room_mute && msg.room_mute.actor_key) {
      const ak = String(msg.room_mute.actor_key);
      const mu = !!msg.room_mute.muted;
      members = members.map((x) => (x.actor_key === ak ? { ...x, muted: mu } : x));
      renderMembers();
      if (ak === identity.actorKey) {
        muted = mu;
        renderMuteBanner();
        toast(mu ? '你已被主人禁言，暂时不能在画室里发言' : '主人解除了你的禁言，可以继续聊天了', mu ? 'info' : 'success', 3200);
      }
    }
    if (msg.room_kick && msg.room_kick.actor_key) {
      const kick = msg.room_kick;
      const mine = !!identity.actorKey && kick.actor_key === identity.actorKey;
      if (mine) {
        kickedOut = true;
        const permanent = !!kick.permanent || Number(kick.banned_until) < 0;
        const remain = permanent ? '永久' : banRemainLabel(kick.banned_until, false);
        const why = kick.reason ? `，原因：${kick.reason}` : '';
        const text = `你已被主人请出画室（${remain}${why}），暂时不能再进入，只能在这里查看`;
        setReadonly(text, 'kicked');
        renderMuteBanner();
        toast(text, 'error', 3800);
        try {
          collab?.close();
        } catch (err) {
          /* 忽略 */
        }
        collab = null;
        setSyncState('offline');
        renderMembers();
        return;
      }
      members = members.filter((x) => x.actor_key !== kick.actor_key && x.clientId !== kick.client_id);
      renderMembers();
      syncCursorsWithMembers();
      setSyncState(collab && collab.status ? collab.status : 'offline');
      if (isOwner) {
        const remain = kick.permanent ? '永久' : banRemainLabel(kick.banned_until, false);
        toast(`已把 ${kick.actor_name || '成员'} 请出画室（${remain}）`, 'success', 3200);
      }
    }
    if (msg.room_unban && msg.room_unban.actor_key) {
      const ak = String(msg.room_unban.actor_key);
      if (identity.actorKey && ak === identity.actorKey && kickedOut) {
        kickedOut = false;
        if (readonlyCode === 'kicked') restoreEditable();
        renderMuteBanner();
        renderMembers();
        toast('主人解除了对你的请出，可以继续一起拼了', 'success', 3200);
        collab = null;
        connectCollab();
      } else if (isOwner) {
        toast(`已解除 ${msg.room_unban.actor_name || '成员'} 的封禁`, 'info', 2400);
      }
    }
    if (msg.room_notice) {
      showRoomNotice(msg.room_notice);
    }
    if (msg.owner_away !== undefined) {
      const wasAway = ownerAway;
      const nextAway = !!msg.owner_away;
      ownerAway = nextAway;
      pattern.owner_away = nextAway;
      renderOwnerAwayUI();
      if (!isOwner && wasAway !== nextAway && !msg.room_notice && !msg.room_kick) {
        if (nextAway) toast('主人暂时走开了，画室按主人离开时的设置继续', 'info', 3000);
        else toast('主人回到画室啦', 'success', 2600);
      }
    }
    if (changed) refreshMetaUI();
    syncFrozenChip();
  }

  function syncFrozenChip() {
    renderFrozenChip();
  }

  /* ----------------------------- 聊天 ----------------------------- */

  function renderChat() {
    if (!chatList) return;
    if (!messages.length) {
      chatList.innerHTML = `<div class="chat-empty">${icon('chat')}<p>还没有人说话。<br>和小伙伴打个招呼，一起拼更快～</p></div>`;
      return;
    }
    chatList.innerHTML = messages
      .map((m) => {
        if (m.kind === 'system') {
          return `<div class="chat-msg is-system" data-msg-id="${m.id}"><span>${esc(m.body)}</span></div>`;
        }
        const mine = !!m.client_id && m.client_id === identity.clientId;
        const pic = safeAvatar(m.sender_avatar);
        const color = esc(m.sender_color || '#8FA36B');
        const avatarHtml = pic
          ? `<span class="chat-avatar has-img" style="background:${color}"><img src="${esc(pic)}" alt="" loading="lazy" draggable="false"></span>`
          : `<span class="chat-avatar" style="background:${color}">${esc(firstChar(m.sender_name))}</span>`;
        return `<div class="chat-msg ${mine ? 'is-me' : ''}" data-msg-id="${m.id}">
          ${avatarHtml}
          <div class="chat-main">
            <div class="chat-meta"><b>${esc(m.sender_name || '拼豆搭子')}</b><time>${clockTime(m.created_at)}</time></div>
            <div class="chat-bubble">${esc(m.body)}</div>
          </div>
        </div>`;
      })
      .join('');
  }

  function scrollChatToBottom() {
    if (!chatList) return;
    chatList.scrollTop = chatList.scrollHeight;
  }

  function addMessage(msg) {
    if (!msg || msg.id === undefined || msg.id === null) return;
    const mid = Number(msg.id);
    if (messages.some((m) => Number(m.id) === mid)) return;
    messages.push(msg);
    messages.sort((a, b) => Number(a.id) - Number(b.id));
    if (messages.length > 240) messages = messages.slice(-240);
    if (mid > lastMessageId) lastMessageId = mid;
    const nearBottom = chatList ? chatList.scrollHeight - chatList.scrollTop - chatList.clientHeight < 120 : true;
    renderChat();
    const mine = msg.client_id && msg.client_id === identity.clientId;
    if (sideTab === 'chat') {
      if (nearBottom || mine) scrollChatToBottom();
    } else if (!mine && msg.kind !== 'system') {
      chatUnread++;
      if (chatBadge) {
        chatBadge.hidden = false;
        chatBadge.textContent = chatUnread > 99 ? '99+' : String(chatUnread);
      }
    }
  }

  function setSideTab(name) {
    if (!['palette', 'usage', 'steps', 'chat'].includes(name)) return;
    sideTab = name;
    $$('[data-side-tab]', $root).forEach((b) => b.classList.toggle('is-active', b.dataset.sideTab === name));
    $$('[data-panel]', $root).forEach((panel) => {
      panel.hidden = panel.dataset.panel !== name;
    });
    if (name === 'chat') {
      chatUnread = 0;
      if (chatBadge) chatBadge.hidden = true;
      requestAnimationFrame(scrollChatToBottom);
    }
  }

  chatForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (muted && !isOwner) {
      toast('你已被主人禁言，暂时不能在画室里发言', 'info', 2400);
      return;
    }
    const body = (chatInput.value || '').trim();
    if (!body) return;
    if (chatInput.dataset.busy) return;
    chatInput.dataset.busy = '1';
    const sendBtn = chatForm.querySelector('button[type="submit"]');
    if (sendBtn) sendBtn.disabled = true;
    try {
      const res = await api(`/patterns/${id}/chat`, {
        method: 'POST',
        body: { body, ...authBody() },
      });
      if (res.message) addMessage(res.message);
      chatInput.value = '';
      scrollChatToBottom();
    } catch (err) {
      if (err && err.code === 'muted') {
        muted = true;
        renderMuteBanner();
        toast(err.message || '你已被主人禁言，暂时不能在画室里发言', 'info', 3200);
      } else if (err && err.code === 'banned') {
        kickedOut = true;
        setReadonly(err.message || '你已被主人请出画室，暂时只能查看', 'kicked');
        renderMuteBanner();
        toast(err.message || '你已被主人请出画室，暂时不能发言', 'error', 3600);
      } else {
        toast(err.message || '消息没发出去，再试一次吧', 'error');
      }
    } finally {
      delete chatInput.dataset.busy;
      if (sendBtn) sendBtn.disabled = false;
      if (!chatInput.disabled) chatInput.focus();
    }
  });

  /* ----------------------------- 实时协作连接 ----------------------------- */

  function makeCollab() {
    if (!pattern.collab_enabled && !isOwner) {
      setSyncState('offline');
      return;
    }
    collab = new Collab({
      patternId: id,
      token,
      roomTicket,
      identity: { ...identity },
      handlers: {
        onIdentity(idn) {
          if (!idn) return;
          identity.clientId = idn.clientId || identity.clientId;
          identity.name = idn.name || identity.name;
          identity.color = idn.color || identity.color;
          identity.role = idn.role || identity.role;
          if (idn.guestId) identity.guestId = idn.guestId;
          if (idn.actorKey) identity.actorKey = idn.actorKey;
          if (idn.avatar !== undefined) identity.avatar = safeAvatar(idn.avatar);
          if (isOwner) identity.actorKey = identity.actorKey || (state.user ? 'u:' + state.user.id : '');
          renderMembers();
          renderFrozenChip();
        },
        onStatus(status) {
          setSyncState(status);
          renderMembers();
        },
        onPresence(users) {
          members = Array.isArray(users) ? users : [];
          syncCursorsWithMembers();
          renderMembers();
        },
        onCursor(msg) {
          upsertCursor(msg);
        },
        onOp(msg) {
          applyOpMessage(msg);
        },
        onMessage(msg) {
          addMessage(msg);
        },
        onMessages(list) {
          (list || []).forEach(addMessage);
        },
        onMeta(msg) {
          applyMeta(msg);
        },
        onProgress(msg) {
          applyProgressMessage(msg);
        },
        onReset(list, revision, meta) {
          applyReset(list, revision, meta);
        },
        getRevision: () => rev,
        getProgressRev: () => progressRev,
        getLastMessageId: () => lastMessageId,
      },
    });
  }

  async function connectCollab() {
    if (disposed || destroyed) return;
    if (!collab) makeCollab();
    if (!collab) return;
    try {
      await collab.prepare();
      if (disposed || destroyed) {
        collab?.close();
        return;
      }
      renderMembers();
      collab.connect();
    } catch (err) {
      if (disposed || destroyed) return;
      setSyncState('offline');
      if (err && (err.status === 401 || err.status === 403)) {
        if (!isOwner) {
          const code = err.code || '';
          if (code === 'kicked' || code === 'banned') kickedOut = true;
          setReadonly(err.message || '当前画室无法协作，你只能查看图纸', code || 'forbidden');
          renderMuteBanner();
          toast(err.message || '当前画室无法协作，图纸已变为只读', code === 'kicked' ? 'error' : 'info', 3400);
        } else {
          toast(err.message || '登录状态可能过期了，请刷新页面重新登录', 'error', 3200);
        }
        return;
      }
      collabRetryTimer = setTimeout(() => {
        collabRetryTimer = null;
        connectCollab();
      }, 5000);
    }
  }

  /* ----------------------------- 弹窗：图纸信息 / 分享 / 发布 / 导出 ----------------------------- */

  /* ----------------------------- 弹窗：主人离开 / 豆子样式 ----------------------------- */

  function openLeaveModal(others) {
    return new Promise((resolve) => {
      let done = false;
      let mode = 'exit';
      let policy = 'allow';
      let notify = 'system';
      const finish = (value) => {
        if (done) return;
        done = true;
        resolve(value);
      };
      const modal = openModal({
        className: 'modal-leave',
        dismissible: true,
        content: `<div class="leave-panel">
          <div class="leave-art">${icon('logout')}</div>
          <span class="hand-tag">LEAVING THE STUDIO?</span>
          <h3>主人要离开画室了</h3>
          <p class="leave-sub">${others > 0
            ? `画室里还有 <b>${others}</b> 位伙伴在线。先选好离开方式，再告诉大家你去了哪里、画室怎么继续。`
            : '你刚刚的改动已先替你保存好。先选好离开方式，再决定画室怎么继续。'}</p>

          <div class="leave-section">
            <div class="leave-sec-title"><b>1</b> 选择离开方式</div>
            <div class="leave-choice-grid">
              <button class="leave-choice is-on" type="button" data-lv-mode="exit" aria-pressed="true">
                <span class="lc-ico">${icon('logout')}</span>
                <span class="lc-text"><b>退出画室界面</b><small>确认后真的离开这间画室，回到我的豆仓；之后想来了再进来。</small></span>
              </button>
              <button class="leave-choice" type="button" data-lv-mode="away" aria-pressed="false">
                <span class="lc-ico">${icon('clock')}</span>
                <span class="lc-text"><b>不退出界面 · 人走开了（暂离）</b><small>界面还留在这里不跳转，只把状态标成“主人暂离”，点一下就能回来。</small></span>
              </button>
            </div>
          </div>

          <div class="leave-section">
            <div class="leave-sec-title"><b>2</b> 你离开后，画室怎么继续</div>
            <div class="leave-choice-grid is-three">
              <button class="leave-choice is-soft is-on" type="button" data-lv-policy="allow" aria-pressed="true">
                <span class="lc-text"><b>允许继续编辑</b><small>伙伴可以继续涂改、聊天。</small></span>
              </button>
              <button class="leave-choice is-soft" type="button" data-lv-policy="freeze" aria-pressed="false">
                <span class="lc-text"><b>冻结画室</b><small>伙伴只能查看和聊天。</small></span>
              </button>
              <button class="leave-choice is-soft" type="button" data-lv-policy="close" aria-pressed="false">
                <span class="lc-text"><b>关闭房间</b><small>停止协作，邀请链接失效。</small></span>
              </button>
            </div>
          </div>

          <div class="leave-section">
            <div class="leave-sec-title"><b>3</b> 怎么告诉画室里的伙伴</div>
            <div class="leave-choice-grid is-three">
              <button class="leave-choice is-soft is-on" type="button" data-lv-notify="system" aria-pressed="true">
                <span class="lc-text"><b>${icon('chat')} 聊天室系统消息</b><small>在聊天室弹出一条系统消息，大家都能看到。</small></span>
              </button>
              <button class="leave-choice is-soft" type="button" data-lv-notify="popup" aria-pressed="false">
                <span class="lc-text"><b>${icon('bell')} 强制阅读弹窗</b><small>直接弹窗，伙伴必须点“我知道啦”才能继续。</small></span>
              </button>
              <button class="leave-choice is-soft" type="button" data-lv-notify="none" aria-pressed="false">
                <span class="lc-text"><b>${icon('info')} 不额外通知</b><small>只更新画室状态，不打扰大家。</small></span>
              </button>
            </div>
            <label class="leave-msg-wrap"><span>想对伙伴说的话 <em>选填，留空使用默认文案</em></span>
              <input type="text" class="leave-msg" maxlength="120" placeholder="例如：我去吃个饭，大家先自由发挥～">
            </label>
          </div>

          <p class="form-error" data-leave-error></p>
          <div class="leave-foot">
            <button class="btn btn-paper" type="button" data-leave-stay>${icon('arrowLeft')} 先不走了，继续留在画室</button>
            <button class="btn btn-ink" type="button" data-leave-go>${icon('check')} <span data-leave-go-text>确认退出画室</span></button>
          </div>
        </div>`,
        onMount(body, m) {
          const errEl = body.querySelector('[data-leave-error]');
          const goBtn = body.querySelector('[data-leave-go]');
          const goText = body.querySelector('[data-leave-go-text]');
          const group = (attr) => [...body.querySelectorAll(`[data-lv-${attr}]`)];
          const select = (attr, val) => {
            group(attr).forEach((b) => {
              const on = b.getAttribute(`data-lv-${attr}`) === val;
              b.classList.toggle('is-on', on);
              b.setAttribute('aria-pressed', on ? 'true' : 'false');
            });
          };
          const syncGo = () => {
            if (mode === 'away') goText.textContent = policy === 'close' ? '确认关闭房间并暂离' : '确认暂离（不退出界面）';
            else goText.textContent = policy === 'close' ? '确认关闭房间并退出' : '确认退出画室';
          };
          const bind = (attr, setter) => {
            group(attr).forEach((b) =>
              b.addEventListener('click', () => {
                if (b.disabled) return;
                const val = b.getAttribute(`data-lv-${attr}`);
                setter(val);
                select(attr, val);
                syncGo();
              })
            );
          };
          bind('mode', (v) => {
            mode = v === 'away' ? 'away' : 'exit';
          });
          bind('policy', (v) => {
            policy = ['allow', 'freeze', 'close'].includes(v) ? v : 'allow';
          });
          bind('notify', (v) => {
            notify = ['system', 'popup', 'none'].includes(v) ? v : 'system';
          });
          body.querySelector('[data-leave-stay]').addEventListener('click', () => {
            m.close();
            finish('stay');
          });
          goBtn.addEventListener('click', async () => {
            if (goBtn.dataset.busy) return;
            goBtn.dataset.busy = '1';
            errEl.textContent = '';
            const lock = (flag) => body.querySelectorAll('.leave-choice, [data-leave-stay], [data-leave-go]').forEach((b) => b.disabled = flag);
            lock(true);
            const message = String(body.querySelector('.leave-msg')?.value || '').trim();
            try {
              const res = await api(`/patterns/${id}/leave`, { method: 'POST', body: { mode, policy, notify, message } });
              pattern = { ...pattern, collab_enabled: !!res.collab_enabled, collab_frozen: !!res.collab_frozen, owner_away: !!res.owner_away };
              frozen = !!res.collab_frozen;
              ownerAway = !!res.owner_away;
              refreshMetaUI();
              renderFrozenChip();
              renderOwnerAwayUI();
              const polText = policy === 'allow' ? '画室保持开放' : policy === 'freeze' ? '画室已冻结，伙伴只能查看和聊天' : '房间已关闭，邀请链接已失效';
              if (mode === 'exit') {
                toast(`已离开画室：${polText}`, 'success', 3200);
              } else {
                toast(`已切换为暂离：${polText}。界面先留在这里，点顶部的“回到画室”就能回来`, 'success', 3600);
              }
              finish(mode);
              m.close();
            } catch (err) {
              errEl.textContent = err?.message || '操作没有成功，请再试一次';
              lock(false);
              delete goBtn.dataset.busy;
            }
          });
        },
        onClose: () => finish('stay'),
      });
      return modal;
    });
  }

  function openStylePicker() {
    if (!isOwner) return null;
    if (typeof drawPatternCell !== 'function') {
      toast('样式模块还没加载好，刷新页面再试试', 'error');
      return null;
    }
    let current = normalizeCellStyle(pattern.cell_style);
    let busy = false;
    const modal = openModal({
      className: 'modal-style',
      content: `<div class="style-panel">
        <span class="hand-tag">BEAD STYLE</span>
        <h3>${icon('grid')} 换一种豆子样式</h3>
        <p class="style-sub">样式只是“看起来的样子”，不会改变颜色和格子数量。切换后画室画布、豆子效果导出、封面、闪卡和创作广场都会一起用新样式，伙伴也会同步看到。</p>
        <div class="style-grid" data-style-grid>
          ${CELL_STYLES.map(
            (s) => `<button type="button" class="style-item ${s.key === current ? 'is-active' : ''}" data-style-key="${s.key}">
              <canvas class="style-prev" data-style-prev="${s.key}" width="120" height="84" aria-hidden="true"></canvas>
              <b>${esc(s.name)}</b><small>${esc(s.note)}</small>
              <span class="style-check">${icon('check')}</span>
            </button>`
          ).join('')}
        </div>
        <p class="form-error" data-style-error></p>
        <div class="modal-actions">
          <button class="btn btn-paper" type="button" data-cancel>取消</button>
          <button class="btn btn-ink" type="button" data-style-apply>${icon('check')} 使用这个样式</button>
        </div>
      </div>`,
      onMount(body, m) {
        const testIdx = pickStyleTestColors(palette);
        body.querySelectorAll('[data-style-prev]').forEach((cv) => {
          const key = normalizeCellStyle(cv.dataset.stylePrev);
          const g2 = cv.getContext('2d');
          if (!g2) return;
          const cw = 24;
          const ch = 21;
          g2.clearRect(0, 0, cv.width, cv.height);
          for (let r = 0; r < 4; r++) {
            for (let c = 0; c < 5; c++) {
              const idx = testIdx[(r * 5 + c) % testIdx.length];
              const hex = palette[idx]?.hex || '#CCCCCC';
              const col = {
                base: hex,
                rim: shadeHex(hex, -0.28),
                light: shadeHex(hex, 0.38),
                dark: shadeHex(hex, -0.48),
                code: palette[idx]?.code || '',
              };
              drawPatternCell(g2, 2 + c * cw, 2 + r * ch, 22, col, key, false);
            }
          }
        });
        const grid = body.querySelector('[data-style-grid]');
        grid.addEventListener('click', (e) => {
          const item = e.target.closest('[data-style-key]');
          if (!item) return;
          current = normalizeCellStyle(item.dataset.styleKey);
          grid.querySelectorAll('.style-item').forEach((el) => el.classList.toggle('is-active', el === item));
        });
        body.querySelector('[data-cancel]').addEventListener('click', () => m.close());
        const applyBtn = body.querySelector('[data-style-apply]');
        applyBtn.addEventListener('click', async () => {
          if (busy) return;
          if (current === normalizeCellStyle(pattern.cell_style)) {
            m.close();
            return;
          }
          busy = true;
          applyBtn.disabled = true;
          const errEl = body.querySelector('[data-style-error]');
          try {
            const res = await api(`/patterns/${id}`, { method: 'PATCH', body: { cell_style: current } });
            pattern = { ...pattern, ...(res.pattern || {}) };
            pattern.cell_style = normalizeCellStyle(pattern.cell_style);
            requestDraw();
            refreshMetaUI();
            const found = CELL_STYLES.find((s) => s.key === pattern.cell_style);
            toast(`豆子样式已换成「${found ? found.name : pattern.cell_style}」，封面和导出也会跟着更新`, 'success', 2800);
            m.close();
          } catch (err) {
            errEl.textContent = err?.message || '样式没有保存成功，请再试一次';
            applyBtn.disabled = false;
            busy = false;
          }
        });
      },
    });
    return modal;
  }

  function openRenameModal() {
    openModal({
      className: 'modal-small modal-form',
      content: `<div class="profile-form">
        <span class="hand-tag">PATTERN INFO</span>
        <h3>修改图纸信息</h3>
        <form id="rename-form">
          <label class="field"><span>图纸标题 <em>最多 60 字</em></span><input name="title" maxlength="60" value="${esc(pattern.title)}" required></label>
          <label class="field"><span>一句话介绍 <em>选填，最多 300 字</em></span><textarea name="description" rows="3" maxlength="300" placeholder="写下这幅图纸的灵感或小提醒…">${esc(pattern.description || '')}</textarea></label>
          <label class="field"><span>标签 <em>用逗号分隔，最多 5 个</em></span><input name="tags" maxlength="80" value="${esc((pattern.tags || []).join('，'))}" placeholder="可爱，治愈，礼物"></label>
          <p class="form-error" data-rename-error></p>
          <div class="modal-actions"><button class="btn btn-paper" type="button" data-cancel>取消</button><button class="btn btn-ink" type="submit">${icon('check')} 保存信息</button></div>
        </form>
      </div>`,
      onMount(body, m) {
        const form = body.querySelector('#rename-form');
        const errEl = body.querySelector('[data-rename-error]');
        body.querySelector('[data-cancel]').addEventListener('click', () => m.close());
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(form);
          const title = String(fd.get('title') || '').trim();
          if (!title) {
            errEl.textContent = '标题不能是空的哦';
            return;
          }
          const submitBtn = form.querySelector('button[type="submit"]');
          errEl.textContent = '';
          submitBtn.disabled = true;
          try {
            const res = await api(`/patterns/${id}`, {
              method: 'PATCH',
              body: {
                title,
                description: String(fd.get('description') || '').trim(),
                tags: String(fd.get('tags') || '').trim(),
              },
            });
            // res.pattern 是列表摘要（不含 cells），直接合并即可保留当前画布与权限信息
            pattern = { ...pattern, ...res.pattern };
            refreshMetaUI();
            toast('图纸信息已经更新', 'success');
            m.close();
          } catch (err) {
            errEl.textContent = err.message || '保存失败，请重试';
            submitBtn.disabled = false;
          }
        });
        setTimeout(() => form.querySelector('input')?.focus(), 60);
      },
    });
  }

  function openGuestShare() {
    const link = inviteLinkFor({ ...pattern, collab_enabled: true, collab_token: pattern.collab_token || token }, token);
    openModal({
      className: 'modal-share',
      content: `<div class="share-modal">
        <div class="share-head">
          <img class="share-thumb" src="${esc(pattern.cover)}" alt="图纸封面">
          <div>
            <span class="hand-tag">SHARE THE JOY</span>
            <h3>再喊个朋友一起来拼</h3>
            <p class="share-title">${esc(pattern.title)}</p>
          </div>
        </div>
        <div class="share-link-box">
          <span class="share-link-ico">${icon('link')}</span>
          <input type="text" readonly value="${esc(link)}" aria-label="协作邀请链接" data-guest-link>
          <button class="btn btn-ink btn-sm" type="button" data-guest-copy>${icon('copy')} 复制</button>
        </div>
        <p class="share-hint">朋友打开链接、留一个昵称就能进入这间画室。只有主人可以开关协作或发布到广场，你可以把链接继续分享给其他伙伴。</p>
        <div class="share-actions"><button class="btn btn-ink" type="button" data-done>完成</button></div>
      </div>`,
      onMount(body, m) {
        const input = body.querySelector('[data-guest-link]');
        body.querySelector('[data-guest-copy]').addEventListener('click', async () => {
          const ok = await copyText(input.value);
          toast(ok ? '邀请链接已复制，去发给朋友吧' : '复制没成功，请手动选中链接复制', ok ? 'success' : 'error');
        });
        body.querySelector('[data-done]').addEventListener('click', () => m.close());
      },
    });
  }

  function openExport() {
    if (!exportMenu) return;
    exportMenu.hidden = false;
    exportBtn.setAttribute('aria-expanded', 'true');
  }

  function closeExport() {
    if (!exportMenu || exportMenu.hidden) return;
    exportMenu.hidden = true;
    exportBtn.setAttribute('aria-expanded', 'false');
  }

  function currentPattern() {
    // 导出 / 闪卡用「当前成品」：已填格按实际豆子颜色（含错色豆子覆盖），未填格按图纸设计色
    const merged = cells.slice();
    for (let i = 0; i < total; i++) {
      if (placed[i] && beadColors.has(i)) merged[i] = beadColors.get(i);
    }
    return { ...pattern, width: W, height: H, cells: merged };
  }

  /* ----------------------------- 一键完成（作弊补全） ----------------------------- */

  /** 一键完成前先把还没落库的本地改动保存好，避免「刚画的几格」被覆盖或漏算 */
  async function settlePendingBeforeFill() {
    if (!pending.size && !pendingMarks.size && !pendingTints.size) return true;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    await flush();
    for (let k = 0; k < 24 && (saving || pending.size || pendingMarks.size || pendingTints.size); k++) {
      await new Promise((r) => setTimeout(r, 150));
      if (!saving && (pending.size || pendingMarks.size || pendingTints.size) && editable) await flush();
    }
    return !pending.size && !pendingMarks.size && !pendingTints.size && !saving;
  }

  /**
   * 应用服务端「一键完成」结果：设计色 cells 不变，按图纸把没填的格子标为已填并清掉错色覆盖；
   * before 传入操作前的 { cells, placed, beadColors } 快照，用来记一步可撤销的「填上豆子 + 清错色」记录。
   */
  function applyAutoFillResult(res, before, self = false) {
    const prevPlaced = before?.placed instanceof Uint8Array ? before.placed : placed.slice();
    const prevOverrides = before?.beadColors instanceof Map ? before.beadColors : new Map(beadColors);
    const prevCells = Array.isArray(before?.cells) ? before.cells : cells.slice();
    if (Array.isArray(res.cells)) {
      for (let i = 0; i < total; i++) {
        const v = Number(res.cells[i]);
        cells[i] = Number.isInteger(v) && v >= 0 && v < palette.length ? v : -1;
      }
    }
    pending.clear();
    pendingMarks.clear();
    pendingTints.clear();
    if (res.progress !== undefined) {
      // 一键完成补出来的格子服务端已标记为已填色，画布上按图纸对应颜色显示成拼好的豆子
      progressRev = Math.max(progressRev, Number(res.progress_rev) || 0);
      placed = decodeProgressBits(String(res.progress), total);
    }
    if (res.bead_colors !== undefined) {
      beadColors = decodeBeadColors(String(res.bead_colors), total, palette.length);
    }
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    const filled = Number(res.filled) || 0;
    const stats = statsFromCells(cells);
    rev = Math.max(rev, Number(res.revision) || rev);
    pattern.auto_filled = true;
    pattern.auto_fill_at = Number(res.auto_fill_at) || Number(pattern.auto_fill_at) || 0;
    pattern.beads = Number(res.beads) || stats.beads;
    pattern.colors_count = Number(res.colors_count) || stats.colors;
    pattern.updated_at = Number(res.updated_at) || pattern.updated_at;
    lastSavedAt = pattern.updated_at || lastSavedAt;
    if (pattern.cover) pattern.cover = pattern.cover.replace(/v=\d+/, `v=${rev}`);

    // 记成可撤销的一步：撤销只还原「这些格子重新变回没填 + 错色覆盖恢复」，作弊标记与已锁定的成就不受撤销影响
    const marks = [];
    const tints = [];
    for (let i = 0; i < total; i++) {
      const wasPlaced = prevPlaced[i] ? 1 : 0;
      const nowPlaced = placed[i] ? 1 : 0;
      if (wasPlaced !== nowPlaced) marks.push([i, wasPlaced, nowPlaced]);
      const wasTint = prevOverrides.has(i) ? prevOverrides.get(i) : -1;
      const nowTint = beadColors.has(i) ? beadColors.get(i) : -1;
      if (wasTint !== nowTint) tints.push([i, wasTint, nowTint]);
    }
    const changedCells = [];
    for (let i = 0; i < total; i++) {
      if (prevCells[i] !== cells[i]) changedCells.push(i);
    }
    if (marks.length || tints.length || changedCells.length) {
      stepSeq++;
      undoStack.push({
        seq: stepSeq,
        at: Date.now(),
        ops: changedCells.map((i) => [i, prevCells[i] === undefined ? -1 : prevCells[i], cells[i]]),
        marks,
        tints,
        summary: `一键完成 · 按图纸补全 ${fmtNum(filled)} 格（作弊补全）`,
      });
      if (undoStack.length > MAX_UNDO) undoStack.shift();
      redoStack.length = 0;
    }
    saveState = 'saved';
    updateSaveState();
    updateUndoUI();
    renderSteps();
    requestDraw();
    refreshStats();
    refreshMetaUI();
    if (self) {
      toast(`已按图纸补全 ${fmtNum(filled)} 格，图纸被永久标记为「作弊补全」，纯手工成就已锁定`, 'info', 4600);
    }
  }

  function openAutoFillDialog() {
    if (!editable) {
      toast(readonlyText?.textContent || '当前为只读模式，不能使用「一键完成」', 'info', 3000);
      return;
    }
    if (statsSnapshot.beads === 0) {
      toast('空白画布没有图纸色块，没法一键完成：先画点东西，或换一张有图纸的再试', 'info', 3400);
      return;
    }
    const remain = countUnfilledDesign();
    if (remain <= 0) {
      toast('图纸已经按图纸全部完成了，没有还需要填的格子', 'info', 2800);
      return;
    }
    const done = Math.max(0, statsSnapshot.beads - remain);
    const pct = Math.round((done / statsSnapshot.beads) * 100);
    openModal({
      className: 'modal-png modal-autofill',
      content: `<div class="export-dialog fill-dialog">
        <span class="hand-tag">ONE-CLICK FINISH · CHEAT SAVE</span>
        <h3>一键完成</h3>
        <p>《${esc(pattern.title || '未命名图纸')}》按图纸还有 <b>${fmtNum(remain)}</b> 个格子没填（已完成 ${pct}%）。确认后会<b>按图纸把每个没填的格子补上它对应的豆子颜色</b>，不会改图纸原本的设计色；已经填好的格子（包括放错颜色的豆子）保持不动。</p>
        <div class="fill-warn" role="alert">${icon('alert')}<div><b>像 Minecraft 开作弊的存档一样：用了就无法回头</b><p>确认后这张图纸会<b>永久标记为「作弊补全」</b>，「纯手工成就」立刻锁定且<span>无法恢复</span>——之后继续手绘、撤销或擦掉重画，标记都不会消失；复制、复刻或分享出去的图纸也会带着这个标记。</p></div></div>
        <div class="adm-form-actions" style="margin-top:2px">
          <button class="btn btn-paper" type="button" data-fill-cancel>再想想</button>
          <button class="btn btn-danger" type="button" data-fill-go>${icon('sparkles')} 确认一键完成并标记作弊存档</button>
        </div>
      </div>`,
      onMount(body, m) {
        const goBtn = body.querySelector('[data-fill-go]');
        body.querySelector('[data-fill-cancel]')?.addEventListener('click', () => m.close());
        goBtn?.addEventListener('click', async () => {
          if (goBtn.dataset.busy) return;
          goBtn.dataset.busy = '1';
          goBtn.disabled = true;
          const oldHtml = goBtn.innerHTML;
          goBtn.innerHTML = `${icon('refresh')} 正在按图纸完成…`;
          try {
            const settled = await settlePendingBeforeFill();
            if (!settled) throw new Error('刚才的改动还没保存好，等一秒再试一次');
            const before = { cells: cells.slice(), placed: placed.slice(), beadColors: new Map(beadColors) };
            const res = await api(`/patterns/${id}/auto-fill`, { method: 'POST', body: { ...authBody() } });
            applyAutoFillResult(res, before, true);
            m.close();
          } catch (err) {
            const code = err?.code || '';
            if (code === 'already_done' || code === 'no_design') {
              m.close();
              refreshStats();
              refreshMetaUI();
              toast(err.message || '没有需要完成的格子', 'info', 3200);
              return;
            }
            if (code === 'frozen') {
              m.close();
              frozen = true;
              pattern.collab_frozen = true;
              applyFrozenUI(true);
              return;
            } else if (code === 'kicked' || code === 'banned') {
              m.close();
              kickedOut = true;
              setReadonly(err.message || '你已被主人请出画室，暂时只能查看', code);
              renderMuteBanner();
              toast(err.message || '你已被主人请出画室，暂时只能查看', 'error', 3600);
              return;
            } else if (err && (err.status === 403 || err.status === 401)) {
              m.close();
              setReadonly(err.message || '当前没有修改这张图纸的权限', code || 'forbidden');
              toast(err.message || '当前没有修改权限，图纸已切换为只读', 'error', 3200);
              return;
            } else {
              toast(err?.message || '一键完成没有成功，请再试一次', 'error', 3200);
            }
            delete goBtn.dataset.busy;
            goBtn.disabled = false;
            goBtn.innerHTML = oldHtml;
          }
        });
      },
    });
  }

  function openFlashcardDialog() {
    closeExport();
    try {
      const full = currentPattern();
      // 只展示已经拼好的豆子：未拼的格子置空（闪卡背景透明，只留下已放上去的豆子）
      const progressOnly = { ...full, cells: full.cells.map((c, i) => (placed[i] ? c : -1)) };
      openFlashcardExport(full, {
        progressPattern: progressOnly,
        placedCount,
        totalBeads: statsSnapshot.beads,
      });
    } catch (err) {
      toast('闪卡导出打不开，请刷新后再试一次', 'error');
    }
  }

  function openPngDialog() {
    closeExport();
    const maxDim = Math.max(W, H, 1);
    const snap = statsFromCells(cells);
    const placedNow = Math.min(snap.beads, placedCount);
    const estimate = (scale) => {
      const cell = exportCellSize(W, H, scale);
      const edge = maxDim * cell + 92;
      return `约 ${edge}px 长边`;
    };
    const scaleOpts = [
      [1, '标准清晰度', `${estimate(1)}，发群里、手机看刚刚好`],
      [2, '高清（推荐）', `${estimate(2)}，打印或平板对照色号都清楚`],
      [3, '超清晰', `${estimate(3)}，大图细节多时用，文件会更大`],
    ];
    let scale = 2;
    let styleKey = 'bead';
    // 默认跟随画布上的「预览成品」开关：开着导完整成品，关着导当前拼好的进度；也可以在弹窗里手动切换
    let content = viewPrefs.preview ? 'full' : 'progress';
    const contentOpts = [
      ['progress', 'eye', '当前拼好的进度', `只把已经放上去的豆子画成豆子（${fmtNum(placedNow)} / ${fmtNum(snap.beads)} 颗），还没拼的格子保留半透明图纸底稿`],
      ['full', 'sparkles', '完整成品', '整张图纸按当前豆子样式渲染，成品观感（和开着「预览成品」看到的一样）'],
    ];
    const modal = openModal({
      className: 'modal-png',
      content: `<div class="export-dialog">
        <span class="hand-tag">EXPORT SHEET</span>
        <h3>导出 PNG</h3>
        <p>《${esc(pattern.title || '未命名图纸')}》· ${W}×${H} 格 · ${snap.beads} 颗豆子 · ${snap.colors} 个颜色。导出内容默认跟随画布的「预览成品」开关（开着导完整成品，关着导当前拼好的进度），也可以在下面手动切换。</p>
        <div class="export-options" data-png-scales>
          ${scaleOpts
            .map(
              ([v, label, note]) => `<label class="export-opt ${v === scale ? 'is-active' : ''}" data-png-scale="${v}">
                <input type="radio" name="png-scale" value="${v}" ${v === scale ? 'checked' : ''}>
                <div><b>${label} · ${v}×</b><small>${note}</small></div>
              </label>`
            )
            .join('')}
        </div>
        <div class="export-style-row" data-png-styles>
          <label class="export-opt ${styleKey === 'bead' ? 'is-active' : ''}" data-png-style="bead">
            <input type="radio" name="png-style" value="bead" ${styleKey === 'bead' ? 'checked' : ''}>
            <div><b>${icon('palette')} 豆子效果</b><small>按当前豆子样式导出，拼好的成品观感</small></div>
          </label>
          <label class="export-opt ${styleKey === 'chart' ? 'is-active' : ''}" data-png-style="chart">
            <input type="radio" name="png-style" value="chart" ${styleKey === 'chart' ? 'checked' : ''}>
            <div><b>${icon('grid')} 色号图纸</b><small>单独做图纸：色块 + 色号 + 网格线，打印对照拼（始终导出完整图纸）</small></div>
          </label>
        </div>
        <div class="export-style-row" data-png-contents>
          ${contentOpts
            .map(
              ([v, ic, label, note]) => `<label class="export-opt ${v === content ? 'is-active' : ''}" data-png-content="${v}">
                <input type="radio" name="png-content" value="${v}" ${v === content ? 'checked' : ''}>
                <div><b>${icon(ic)} ${label}</b><small>${note}</small></div>
              </label>`
            )
            .join('')}
        </div>
        <label class="export-check" data-png-codes-row style="${styleKey === 'chart' ? '' : 'display:none'}"><input type="checkbox" data-png-codes checked> 在每个格子上标注色号（关掉后只保留色块）</label>
        <label class="export-check" data-png-guide-row style="${content === 'progress' ? '' : 'display:none'}"><input type="checkbox" data-png-guide-codes checked> 未拼的格子也标上色号（方便接着对照拼）</label>
        <label class="export-check" data-png-blank-row style="${content === 'progress' ? '' : 'display:none'}"><input type="checkbox" data-png-guide-blank> 未拼的格子留空（只画已经拼好的豆子，不显示半透明底稿）</label>
        <label class="export-check"><input type="checkbox" data-png-frame checked> 带上标题、尺寸统计与纸张底纹（关闭后只导出纯网格）</label>
        <div class="adm-form-actions" style="margin-top:2px">
          <button class="btn btn-paper" type="button" data-png-cancel>取消</button>
          <button class="btn btn-ink" type="button" data-png-go>${icon('download')} 开始导出 PNG</button>
        </div>
      </div>`,
      onMount(body, m) {
        const codesRow = body.querySelector('[data-png-codes-row]');
        const guideRow = body.querySelector('[data-png-guide-row]');
        const blankRow = body.querySelector('[data-png-blank-row]');
        const contentRow = body.querySelector('[data-png-contents]');
        const guideCodesBox = body.querySelector('[data-png-guide-codes]');
        const blankBox = body.querySelector('[data-png-guide-blank]');
        const syncRows = () => {
          const chart = styleKey === 'chart';
          if (codesRow) codesRow.style.display = chart ? '' : 'none';
          if (contentRow) contentRow.style.display = chart ? 'none' : '';
          const progress = !chart && content === 'progress';
          if (guideRow) guideRow.style.display = progress ? '' : 'none';
          if (blankRow) blankRow.style.display = progress ? '' : 'none';
          if (guideCodesBox) guideCodesBox.disabled = !!blankBox?.checked;
        };
        body.querySelectorAll('[data-png-scale]').forEach((opt) => {
          opt.addEventListener('click', () => {
            scale = Number(opt.dataset.pngScale) || 2;
            body.querySelectorAll('[data-png-scale]').forEach((o) => o.classList.toggle('is-active', o === opt));
          });
        });
        body.querySelectorAll('[data-png-style]').forEach((opt) => {
          opt.addEventListener('click', () => {
            styleKey = opt.dataset.pngStyle === 'chart' ? 'chart' : 'bead';
            body.querySelectorAll('[data-png-style]').forEach((o) => o.classList.toggle('is-active', o === opt));
            syncRows();
          });
        });
        body.querySelectorAll('[data-png-content]').forEach((opt) => {
          opt.addEventListener('click', () => {
            content = opt.dataset.pngContent === 'full' ? 'full' : 'progress';
            body.querySelectorAll('[data-png-content]').forEach((o) => o.classList.toggle('is-active', o === opt));
            syncRows();
          });
        });
        blankBox?.addEventListener('change', syncRows);
        syncRows();
        body.querySelector('[data-png-cancel]')?.addEventListener('click', () => m.close());
        body.querySelector('[data-png-go]')?.addEventListener('click', () => {
          const showCodes = !!body.querySelector('[data-png-codes]')?.checked;
          const guideCodes = !!guideCodesBox?.checked;
          const blankGuide = !!blankBox?.checked;
          const withFrame = !!body.querySelector('[data-png-frame]')?.checked;
          const chart = styleKey === 'chart';
          const progress = !chart && content === 'progress';
          m.close();
          try {
            exportPatternPng(currentPattern(), {
              palette,
              scale,
              showCodes: chart ? showCodes : false,
              withFrame,
              chart,
              style: chart ? 'chart' : normalizeCellStyle(pattern.cell_style),
              content: progress ? 'progress' : 'full',
              placed: progress ? placed : null,
              guide: !blankGuide,
              guideCodes: progress && !blankGuide && guideCodes,
            });
            toast(
              `正在生成 ${scale}× ${chart ? '色号图纸' : progress ? (blankGuide ? '当前拼好的豆子' : '当前拼好的进度') : '完整成品'} PNG${withFrame ? '' : '（纯网格）'}，稍等一下就会开始下载`,
              'info',
              2600
            );
          } catch (err) {
            toast('导出 PNG 失败，请再试一次', 'error');
          }
        });
      },
    });
    return modal;
  }

  function exportJson() {
    closeExport();
    try {
      exportPatternJson(currentPattern(), palette);
      toast('图纸文件已导出，可随时导入回豆仓', 'success');
    } catch (err) {
      toast('导出图纸文件失败，请再试一次', 'error');
    }
  }

  async function copyColorList() {
    closeExport();
    refreshStats();
    const stats = statsFromCells(cells);
    if (!usageCounts.length) {
      toast('图纸还是空白的，没有色号可以复制', 'info');
      return;
    }
    const lines = [
      `《${pattern.title}》拼豆用色清单`,
      `${W}×${H} 格 · 共 ${stats.beads} 颗豆子 · ${stats.colors} 个颜色 · 约 ${boardsCount(W, H)} 块小板`,
      '',
      ...usageCounts.map((c, i) => `${String(i + 1).padStart(2, '0')}. ${c.code}（${c.series_name}）  ${c.count} 颗`),
    ];
    const ok = await copyText(lines.join('\n'));
    toast(ok ? '用色清单已复制到剪贴板' : '复制没成功，可以改用「导出 PNG」保存色号', ok ? 'success' : 'error');
  }

  function openCollabModal() {
    if (isOwner) {
      openShareModal(pattern, {
        isOwner: true,
        onChange(updated) {
          pattern = { ...pattern, ...updated };
          refreshMetaUI();
        },
      });
    } else {
      openGuestShare();
    }
  }

  function openPublish() {
    openPublishModal(pattern, {
      onChange(updated) {
        pattern = { ...pattern, ...updated };
        refreshMetaUI();
      },
    });
  }

  /* ----------------------------- 事件绑定：顶栏与面板 ----------------------------- */

  $('[data-rename]', $root)?.addEventListener('click', openRenameModal);
  $('[data-share]', $root)?.addEventListener('click', openCollabModal);
  publishBtn?.addEventListener('click', openPublish);
  saveStateEl?.addEventListener('click', () => {
    if (saveState === 'error') {
      saveState = 'dirty';
      updateSaveState();
      flush();
    } else if (saveState === 'readonly') {
      toast(readonlyText?.textContent || '当前为只读模式', 'info');
    }
  });

  exportBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (exportMenu.hidden) openExport();
    else closeExport();
  });
  $('[data-export-flashcard]', $root)?.addEventListener('click', openFlashcardDialog);
  $('[data-export-png]', $root)?.addEventListener('click', openPngDialog);
  $('[data-export-json]', $root)?.addEventListener('click', exportJson);
  $('[data-export-copy]', $root)?.addEventListener('click', copyColorList);
  autoFillBtn?.addEventListener('click', () => {
    const reason = autoFillBlockReason();
    if (reason) {
      toast(reason, 'info', 3400);
      return;
    }
    openAutoFillDialog();
  });
  cheatChip?.addEventListener('click', () => {
    if (!pattern.auto_filled) return;
    const at = Number(pattern.auto_fill_at) || 0;
    toast(`这张图纸在${at ? ` ${fmtDate(at)} ` : '此前'}用过「一键完成」，被永久标记为作弊补全；纯手工成就已锁定，之后继续画也不会恢复`, 'info', 4600);
  });

  $$('.tool-btn[data-tool]', $root).forEach((btn) => {
    btn.addEventListener('click', () => setTool(btn.dataset.tool));
  });
  mirrorBtn?.addEventListener('click', cycleMirror);
  undoBtn?.addEventListener('click', undo);
  redoBtn?.addEventListener('click', redo);
  stepsUndoBtn?.addEventListener('click', undo);
  stepsRedoBtn?.addEventListener('click', redo);
  stepsListEl?.addEventListener('click', (e) => {
    const one = e.target.closest('[data-step-undo-one]');
    if (one) {
      deleteStep(Number(one.dataset.stepUndoOne));
      return;
    }
    const goto = e.target.closest('[data-step-goto]');
    if (goto) {
      undoToStep(Number(goto.dataset.stepGoto));
      return;
    }
    const redoTo = e.target.closest('[data-step-redo-to]');
    if (redoTo) redoToStep(Number(redoTo.dataset.stepRedoTo));
  });
  membersListEl?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mem-manage]');
    if (!btn) return;
    const target = members.find((x) => x.clientId === btn.dataset.memManage);
    if (target) openMemberManage(target);
  });
  $('[data-open-bans]', $root)?.addEventListener('click', () => openBanListModal());
  awayChip?.addEventListener('click', () => {
    if (isOwner) returnToRoomFlow();
  });
  $('[data-owner-leave]', $root)?.addEventListener('click', async () => {
    if (!isOwner) return;
    if (ownerAway) {
      await returnToRoomFlow();
      return;
    }
    const others = members.filter((m) => m.clientId !== identity.clientId).length;
    const choice = await openLeaveModal(others);
    if (choice === 'exit') {
      leaving = true;
      if (ctx?.navigate) ctx.navigate('/studio');
      else location.href = '/studio';
    }
  });
  // 主人暂离期间一旦重新动笔，自动视为“回到画室”
  wrap?.addEventListener(
    'pointerdown',
    () => {
      if (isOwner && ownerAway) returnToRoomFlow(true);
    },
    true
  );
  frozenChip?.addEventListener('click', async () => {
    if (!isOwner || !frozen || frozenChip.dataset.busy) return;
    frozenChip.dataset.busy = '1';
    try {
      const res = await api(`/patterns/${id}/freeze`, { method: 'POST', body: { frozen: false } });
      pattern = { ...pattern, ...(res.pattern || {}) };
      frozen = false;
      pattern.collab_frozen = false;
      renderFrozenChip();
      toast('画室已解冻，伙伴们可以继续一起拼了', 'success', 2800);
    } catch (err) {
      toast(err?.message || '解冻失败，请再试一次', 'error');
    } finally {
      delete frozenChip.dataset.busy;
    }
  });
  $('[data-style-pick]', $root)?.addEventListener('click', openStylePicker);
  $('[data-zoom-in]', $root)?.addEventListener('click', () => zoomBy(1.22));
  $('[data-zoom-out]', $root)?.addEventListener('click', () => zoomBy(1 / 1.22));
  $('[data-zoom-reset]', $root)?.addEventListener('click', fitView);
  $('[data-zoom-fit]', $root)?.addEventListener('click', fitView);

  $$('[data-side-tab]', $root).forEach((btn) => {
    btn.addEventListener('click', () => setSideTab(btn.dataset.sideTab));
  });

  /* 画布显示开关：图纸引导层 / 色号 / 网格 / 标数 / 色序 / 高亮 / 成品预览（浮在画布左上空白处，可折叠成小胶囊，记在本机） */
  const VIEW_TOGGLE_KEYS = ['guide', 'codes', 'grid', 'numbers', 'colorNumbers', 'highlight', 'preview'];

  function applyViewToggleUI() {
    $$('[data-view-toggle]', $root).forEach((btn) => {
      const on = !!viewPrefs[btn.dataset.viewToggle];
      btn.classList.toggle('is-on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    wrap.classList.toggle('is-preview', !!viewPrefs.preview);
    const panel = $('[data-view-panel]', $root);
    if (panel) {
      const onCount = VIEW_TOGGLE_KEYS.filter((k) => !!viewPrefs[k]).length;
      const stateEl = $('[data-view-panel-state]', panel);
      if (stateEl) stateEl.textContent = `${onCount}/${VIEW_TOGGLE_KEYS.length}`;
      panel.classList.toggle('is-collapsed', !viewPanelOpen);
      const head = $('[data-view-panel-toggle]', panel);
      if (head) {
        head.setAttribute('aria-expanded', viewPanelOpen ? 'true' : 'false');
        head.title = viewPanelOpen
          ? '点这里收起画布显示开关（图纸、色号、网格、标数、色序、高亮、预览成品）'
          : `展开画布显示开关（当前已开 ${onCount}/${VIEW_TOGGLE_KEYS.length} 项）`;
      }
      const body = $('[data-view-panel-body]', panel) || panel.querySelector('.ed-view-toggles');
      if (body) body.hidden = !viewPanelOpen;
    }
  }

  function toggleView(key) {
    if (!(key in viewPrefs)) return;
    viewPrefs[key] = !viewPrefs[key];
    saveViewPrefs(viewPrefs);
    applyViewToggleUI();
    updateHoverInfo();
    requestDraw();
    if (key === 'colorNumbers') {
      const on = !!viewPrefs.colorNumbers;
      toast(
        on ? '按色编号已开启：点右边色卡上的颜色，图纸上这种颜色的色号会依次变成 1、2、3…' : '按色编号已关闭',
        on ? 'success' : 'info',
        2600
      );
    }
    if (key === 'highlight') {
      const on = !!viewPrefs.highlight;
      toast(
        on ? '高亮框选已开启：在右边色卡点一个颜色，图纸上这种颜色的格子会点亮并框出来' : '高亮框选已关闭',
        on ? 'success' : 'info',
        2600
      );
    }
  }

  $$('[data-view-toggle]', $root).forEach((btn) => {
    btn.addEventListener('click', () => toggleView(btn.dataset.viewToggle));
  });

  // 画布左上「画布显示」悬浮开关组：点胶囊展开 / 收起
  $('[data-view-panel-toggle]', $root)?.addEventListener('click', () => {
    viewPanelOpen = !viewPanelOpen;
    saveViewPanelOpen(viewPanelOpen);
    applyViewToggleUI();
  });

  function refreshPaletteUI() {
    renderSeriesTabs();
    renderSwatches();
  }

  seriesHost?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-series]');
    if (!btn) return;
    seriesFilter = btn.dataset.series;
    paletteQuery = '';
    if (paletteSearch) paletteSearch.value = '';
    refreshPaletteUI();
  });

  paletteSearch?.addEventListener('input', () => {
    paletteQuery = paletteSearch.value || '';
    refreshPaletteUI();
  });

  paletteSearch?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      paletteQuery = '';
      paletteSearch.value = '';
      refreshPaletteUI();
    } else if (e.key === 'Enter') {
      // 回车直接选中第一个搜索结果，键盘找色更快
      const first = swatchesHost?.querySelector('[data-color-index]');
      if (first) {
        e.preventDefault();
        selectColor(Number(first.dataset.colorIndex));
      }
    }
  });

  paletteClear?.addEventListener('click', () => {
    paletteQuery = '';
    if (paletteSearch) {
      paletteSearch.value = '';
      paletteSearch.focus();
    }
    refreshPaletteUI();
  });

  /* 用色清单搜索：色号 / 色名 / 色系 / HEX */
  usageSearch?.addEventListener('input', () => {
    usageQuery = usageSearch.value || '';
    renderUsage();
  });

  usageSearch?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      usageQuery = '';
      usageSearch.value = '';
      renderUsage();
    } else if (e.key === 'Enter') {
      const first = usageHost?.querySelector('[data-color-index]');
      if (first) {
        e.preventDefault();
        selectColor(Number(first.dataset.colorIndex));
      }
    }
  });

  usageClear?.addEventListener('click', () => {
    usageQuery = '';
    if (usageSearch) {
      usageSearch.value = '';
      usageSearch.focus();
    }
    renderUsage();
  });

  swatchesHost?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-color-index]');
    if (!btn) return;
    selectColor(Number(btn.dataset.colorIndex));
  });

  usageHost?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-color-index]');
    if (!btn) return;
    selectColor(Number(btn.dataset.colorIndex));
  });

  /* ----------------------------- 键盘与全局监听 ----------------------------- */

  function onDocPointerDown(e) {
    if (exportMenu && !exportMenu.hidden && !e.target.closest('.ed-export-wrap')) closeExport();
  }

  document.addEventListener('pointerdown', onDocPointerDown, true);

  function onKeyDown(e) {
    if (document.querySelector('.modal-overlay.is-open')) return;
    const typing = isTypingTarget(e.target);
    const mod = e.ctrlKey || e.metaKey;
    if (mod && (e.key === 'z' || e.key === 'Z')) {
      if (typing) return;
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
      return;
    }
    if (mod && (e.key === 'y' || e.key === 'Y')) {
      if (typing) return;
      e.preventDefault();
      redo();
      return;
    }
    if (mod && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      flush();
      return;
    }
    if (typing || mod || e.altKey) return;
    const key = e.key.toLowerCase();
    if (e.key === ' ') {
      if (typing) return;
      if (!spaceHeld) {
        spaceHeld = true;
        wrap.classList.add('is-space');
        canvas.style.cursor = 'grab';
      }
      e.preventDefault();
      return;
    }
    if (key === 'b') setTool('pencil');
    else if (key === 'e') setTool('eraser');
    else if (key === 'i') setTool('picker');
    else if (key === 'g') setTool('fill');
    else if (key === 'l') setTool('line');
    else if (key === 'r') setTool('rect');
    else if (key === 'c') setTool('ellipse');
    else if (key === 'm') cycleMirror();
    else if (key === 'h') setTool('hand');
    else if (key === '=' || key === '+') zoomBy(1.2);
    else if (key === '-' || key === '_') zoomBy(1 / 1.2);
    else if (key === '0') fitView();
    else if (key === '[' || key === ']') selectColor((tool.color + (key === ']' ? 1 : -1) + palette.length) % palette.length);
  }

  function onKeyUp(e) {
    if (e.key === ' ') {
      spaceHeld = false;
      wrap.classList.remove('is-space');
      canvas.style.cursor = cursorForTool(tool.current);
    }
  }

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);

  /* ----------------------------- 在线心跳（豆仓「正在多人协作」状态） ----------------------------- */

  function sendPresence(leave = false) {
    if (!identity) return;
    if (leave) {
      try {
        fetch(`/api.php/patterns/${id}/presence-leave`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Pindou-Api': '1' },
          body: JSON.stringify(authBody()),
          credentials: 'same-origin',
          keepalive: true,
        }).catch(() => {});
      } catch (err) {
        /* 忽略 */
      }
      return;
    }
    api(`/patterns/${id}/presence`, { method: 'POST', body: authBody() }).catch(() => {});
  }

  function startPresence() {
    if (presenceTimer) return;
    sendPresence();
    presenceTimer = setInterval(() => {
      if (!destroyed) sendPresence();
    }, 12000);
  }

  /* ----------------------------- 启动 ----------------------------- */

  startPresence();
  refreshMetaUI();
  updateSaveState();
  setTool('pencil');
  applyMirrorUI();
  updateUndoUI();
  setSyncState('idle');
  applyViewToggleUI();
  renderSeriesTabs();
  renderSwatches();
  renderMembers();
  refreshStats();
  renderChat();
  renderSteps();
  renderFrozenChip();
  renderOwnerAwayUI();
  renderMuteBanner();
  applyFrozenUI(false);
  setSideTab('palette');
  if (p.notice) showRoomNotice(p.notice);

  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      if (!disposed) resizeCanvas();
    });
    resizeObserver.observe(wrap);
  }
  function onWinResize() {
    if (!disposed) resizeCanvas();
  }
  window.addEventListener('resize', onWinResize);
  resizeCanvas();
  // 布局稳定后再校准一次画布尺寸
  requestAnimationFrame(() => {
    if (!disposed) resizeCanvas();
  });

  // 初始聊天记录
  try {
    const chatQs = ['after=0'];
    if (token) chatQs.push(`token=${encodeURIComponent(token)}`);
    if (roomTicket) chatQs.push(`room_ticket=${encodeURIComponent(roomTicket)}`);
    const chatRes = await api(`/patterns/${id}/messages?${chatQs.join('&')}`);
    if (!disposed) {
      (chatRes.messages || []).forEach(addMessage);
      renderChat();
      if (sideTab === 'chat') scrollChatToBottom();
      if (chatRes.notice) showRoomNotice(chatRes.notice);
    }
  } catch (err) {
    /* 聊天记录拉不到不影响画图 */
  }

  // 光标过期清理
  cursorTimer = setInterval(() => {
    const now = Date.now();
    [...cursors.entries()].forEach(([cid, c]) => {
      if (now - c.at > 15000) removeCursor(cid);
    });
  }, 5000);

  // 连接实时服务（失败时内部会自动降级为轮询）
  connectCollab();
}
