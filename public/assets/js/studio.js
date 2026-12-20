import { api, uploadImage, uploadAvatarFile } from './api.js';
import { state, refreshMe, emitAuth } from './state.js';
import { quickTheme, loadLocalTheme, THEME_PRESETS } from './theme.js';
import {
  icon, esc, fmtNum, fmtBytes, timeAgo, mountHeader, siteFooter, authModal, ensureLogin,
  confirmDialog, toast, openModal, avatar, emptyState, spinner, $, $$, debounce, randomId,
} from './ui.js';
import { openShareModal, openPublishModal } from './share.js';
import { parsePatternFile } from './pixel.js';

export async function renderStudio(root, ctx) {
  let disposed = false;
  let items = [];
  let storage = { used: 0, quota: 100 * 1024 * 1024, percent: 0 };
  let filter = { tab: 'all', q: '' };
  let liveTimer = null;
  let currentCleanup = [];

  const clearLocal = () => {
    currentCleanup.forEach((fn) => {
      try {
        fn();
      } catch (err) {
        /* 忽略 */
      }
    });
    currentCleanup = [];
  };

  const stopLiveWatch = () => {
    if (liveTimer) clearInterval(liveTimer);
    liveTimer = null;
  };

  const onAuth = () => {
    if (disposed) return;
    clearLocal();
    stopLiveWatch();
    boot();
  };

  window.addEventListener('pindou:auth', onAuth);
  ctx?.setCleanup?.(() => {
    disposed = true;
    clearLocal();
    stopLiveWatch();
    window.removeEventListener('pindou:auth', onAuth);
  });

  const renderGate = () => {
    root.innerHTML = `
      <div class="page studio-page">
        <header id="site-header"></header>
        <main class="container page-main">
          <div class="auth-gate">
            <div class="gate-art" aria-hidden="true">
              <div class="gate-folder">${icon('folder')}</div>
              <span class="gate-bead b1"></span><span class="gate-bead b2"></span><span class="gate-bead b3"></span><span class="gate-bead b4"></span>
              <span class="gate-tape"></span>
            </div>
            <span class="hand-tag">YOUR OWN BEAD SHELF</span>
            <h1>先登录，再打开你的豆仓</h1>
            <p>登录后，你做的每一张拼豆图纸、上传的原图、拼到一半的进度都会好好收在这里。换一台设备打开，也还在。</p>
            <div class="gate-actions">
              <button class="btn btn-ink btn-lg" type="button" data-gate-login>${icon('arrowRight')} 登录 / 注册</button>
              <a class="btn btn-paper btn-lg" href="/explore" data-link>先去广场逛逛</a>
            </div>
            <p class="gate-tip">${icon('info')} 体验账号 demo / pindou123 里已经放了几张示例图纸</p>
          </div>
        </main>
        ${siteFooter()}
      </div>`;
    mountHeader('studio');
    root.querySelector('[data-gate-login]')?.addEventListener('click', () => authModal({ mode: 'login' }));
  };

  const renderLoading = () => {
    root.innerHTML = `
      <div class="page studio-page">
        <header id="site-header"></header>
        <main class="container page-main"><div class="page-loading">${spinner('正在整理你的豆仓…')}</div></main>
        ${siteFooter()}
      </div>`;
    mountHeader('studio');
  };

  const boot = async () => {
    if (!state.user) {
      renderGate();
      return;
    }
    renderLoading();
    try {
      const res = await api('/patterns');
      if (disposed) return;
      items = res.items || [];
      storage = res.storage || storage;
      state.storage = storage;
      renderStudioPage();
    } catch (err) {
      if (disposed) return;
      if (err.status === 401) {
        state.user = null;
        renderGate();
        return;
      }
      root.innerHTML = `<div class="page studio-page"><header id="site-header"></header><main class="container page-main"><div class="page-loading">${emptyState({
        iconName: 'alert',
        title: '豆仓暂时打不开',
        text: err.message || '稍等一会儿再刷新试试。',
        action: `<button class="btn btn-ink" type="button" onclick="location.reload()">${icon('refresh')} 刷新页面</button>`,
      })}</div></main>${siteFooter()}</div>`;
      mountHeader('studio');
    }
  };

  const quickThemeButtons = (theme) => {
    const picks = [
      ['caramel', '焦糖', '#fbf2e3', '#e3845c'],
      ['matcha', '抹茶', '#f1f5e6', '#7ba85a'],
      ['sakura', '樱花', '#fdf0f2', '#e9849b'],
      ['ocean', '海盐', '#edf5f9', '#4f9ec2'],
      ['grape', '葡萄', '#f5f0fb', '#8f6fce'],
      ['midnight', '夜灯', '#201b18', '#f0956a'],
    ];
    return picks
      .map(([key, name, bg, dot]) => {
        const on = theme.preset === key && !theme.paper && !theme.accent;
        return `<button class="profile-mini-swatch ${on ? 'is-active' : ''}" type="button" data-quick-preset="${key}" data-quick-name="${name}" title="一键换成${name}配色" aria-pressed="${on}"><i style="background:${bg};box-shadow:inset -6px -6px 0 0 ${dot}"></i>${name}</button>`;
      })
      .join('');
  };

  const joinedLabel = (ts) => {
    const t = Number(ts) || 0;
    if (!t) return '很久以前';
    const d = new Date(t * 1000);
    return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月`;
  };

  const renderStudioPage = () => {
    const user = state.user;
    const activeTheme = loadLocalTheme();
    root.innerHTML = `
      <div class="page studio-page">
        <header id="site-header"></header>
        <main class="container page-main">
          <section class="studio-head">
            <div>
              <span class="hand-tag">MY BEAD SHELF</span>
              <h1 class="page-title">我的豆仓</h1>
              <p class="page-sub">每一张图纸都替你收好了。随时回来接着拼，也可以把灵感分享给朋友。</p>
            </div>
            <div class="studio-head-actions">
              <button class="btn btn-paper" type="button" data-import-btn>${icon('upload')} 导入图纸文件</button>
              <button class="btn btn-paper" type="button" data-blank-btn>${icon('plus')} 从空白开始</button>
              <a class="btn btn-ink" href="/create" data-link>${icon('sparkles')} 照片变图纸</a>
              <input type="file" accept=".json,.pindou.json,application/json" data-import-input hidden>
            </div>
          </section>

          <div class="studio-dash">
            <section class="profile-card">
              <div class="profile-main">
                ${avatar(user, 'xl')}
                <div class="profile-text">
                  <div class="profile-name-row"><h2>${esc(user.display_name)}</h2><span class="profile-handle">@${esc(user.username)}</span></div>
                  <div class="profile-badges">
                    <span class="role-badge">${icon('sparkles')} 豆仓主理人</span>
                    ${user.role === 'admin' ? `<span class="role-badge is-admin">${icon('shield')} 管理员</span>` : ''}
                    <span class="role-badge is-joined">${icon('clock')} ${joinedLabel(user.created_at)} 加入</span>
                    <button class="role-badge is-id" type="button" data-copy-uid title="复制我的用户唯一 ID，发给朋友就能加你好友">${icon('copy')} 我的 ID：${esc(user.id)}</button>
                  </div>
                  <p class="profile-bio">${esc(user.bio || '这个人很可爱，还没有写介绍。')}</p>
                  <div class="profile-quick" data-quick-themes>
                    ${quickThemeButtons(activeTheme)}
                    <button class="profile-mini-swatch" type="button" data-open-theme-quick>${icon('palette')} 更多配色</button>
                  </div>
                </div>
              </div>
              <div class="profile-actions">
                <button class="btn btn-paper btn-sm" type="button" data-edit-profile>${icon('edit')} 编辑资料</button>
                <a class="btn btn-paper btn-sm" href="/friends" data-link>${icon('users')} 好友与申请</a>
                <a class="btn btn-paper btn-sm" href="/messages" data-link>${icon('chat')} 私聊</a>
                ${user.role === 'admin' ? `<a class="btn btn-paper btn-sm" href="/admin" data-link>${icon('shield')} 管理后台</a>` : ''}
              </div>
            </section>
            <section class="storage-card">
              <div class="storage-top">
                <div class="storage-title"><span class="storage-ico">${icon('folder')}</span><div><b>我的存储空间</b><small>图纸、封面和上传的原图都在这里</small></div></div>
                <div class="storage-number"><b data-storage-used>—</b><span>/ ${fmtBytes(storage.quota)}</span></div>
              </div>
              <div class="storage-bar"><i data-storage-bar style="width:0%"></i></div>
              <div class="storage-foot"><span data-storage-detail>正在计算…</span><span>容量还很充裕，放心拼</span></div>
            </section>
          </div>

          <div class="studio-stats" data-studio-stats></div>

          <div class="studio-toolbar">
            <div class="studio-tabs" data-studio-tabs role="tablist"></div>
            <label class="search-box search-box-sm">${icon('search')}<input type="search" data-studio-search placeholder="在豆仓里找图纸…" maxlength="30" aria-label="搜索我的图纸"></label>
          </div>

          <div class="studio-grid" data-studio-grid></div>
        </main>
        ${siteFooter()}
      </div>`;
    mountHeader('studio');
    refreshDashboard();
    bindStatic();
    startLiveWatch();
  };

  // 协作徽标：无人时「可协作」→ 有伙伴在线「正在多人协作」→ 主人冻结离开「正在多人协作冻结中」
  const collabBadge = (p) => {
    if (!p.collab_enabled) return '';
    if (p.collab_frozen) {
      return `<span class="badge is-collab is-frozen" title="画室已冻结：伙伴只能查看和聊天，主人回来会自动解冻">${icon('lock')} 正在多人协作冻结中</span>`;
    }
    const others = Number(p.live_others) || 0;
    if (others > 0) {
      return `<span class="badge is-collab is-live" title="当前有 ${others} 位伙伴在线一起拼">${icon('users')} 正在多人协作</span>`;
    }
    return `<span class="badge is-collab" title="邀请链接有效，可随时邀请伙伴一起拼">${icon('users')} 可协作</span>`;
  };

  // 轻量轮询在线状态：伙伴进入/离开、主人冻结或重新打开画室后，豆仓卡片徽标几秒内同步
  const startLiveWatch = () => {
    stopLiveWatch();
    liveTimer = setInterval(async () => {
      if (disposed || document.hidden) return;
      try {
        const res = await api('/patterns/live');
        if (disposed) return;
        const map = new Map((res.items || []).map((x) => [Number(x.id), x]));
        let changed = false;
        items.forEach((p) => {
          const l = map.get(Number(p.id));
          if (!l) return;
          const next = {
            collab_enabled: !!l.collab_enabled,
            collab_frozen: !!l.collab_frozen,
            owner_away: !!l.owner_away,
            live_others: Number(l.live_others) || 0,
            live_total: Number(l.live_total) || 0,
          };
          if (
            !!p.collab_enabled !== next.collab_enabled ||
            !!p.collab_frozen !== next.collab_frozen ||
            !!p.owner_away !== next.owner_away ||
            Number(p.live_others || 0) !== next.live_others ||
            Number(p.live_total || 0) !== next.live_total
          ) {
            Object.assign(p, next);
            changed = true;
          }
        });
        if (changed) refreshDashboard();
      } catch (err) {
        /* 轮询失败忽略，下次再试 */
      }
    }, 6000);
  };

  const filteredItems = () => {
    const q = filter.q.trim().toLowerCase();
    return items.filter((p) => {
      if (filter.tab === 'private' && p.visibility !== 'private') return false;
      if (filter.tab === 'public' && p.visibility !== 'public') return false;
      if (filter.tab === 'collab' && !p.collab_enabled) return false;
      if (q) {
        const hay = `${p.title} ${p.description || ''} ${(p.tags || []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  };

  const refreshDashboard = () => {
    const totalBeads = items.reduce((s, p) => s + (p.beads || 0), 0);
    const totalLikes = items.reduce((s, p) => s + (p.likes || 0), 0);
    const pub = items.filter((p) => p.visibility === 'public').length;
    const statsEl = $('[data-studio-stats]', root);
    if (statsEl) {
      statsEl.innerHTML = `
        <div class="sstat"><span class="sstat-ico c1">${icon('image')}</span><div><b>${items.length}</b><span>张图纸</span></div></div>
        <div class="sstat"><span class="sstat-ico c2">${icon('globe')}</span><div><b>${pub}</b><span>张已发布</span></div></div>
        <div class="sstat"><span class="sstat-ico c3">${icon('bead')}</span><div><b>${fmtNum(totalBeads)}</b><span>颗豆子等着被拼</span></div></div>
        <div class="sstat"><span class="sstat-ico c4">${icon('heart')}</span><div><b>${fmtNum(totalLikes)}</b><span>次收到喜欢</span></div></div>`;
    }
    const pct = Math.max(0, Math.min(100, Number(storage.percent) || (storage.used / storage.quota) * 100 || 0));
    const usedEl = $('[data-storage-used]', root);
    if (usedEl) usedEl.textContent = fmtBytes(storage.used);
    const barEl = $('[data-storage-bar]', root);
    if (barEl) barEl.style.width = `${Math.max(2, pct).toFixed(1)}%`;
    const detailEl = $('[data-storage-detail]', root);
    if (detailEl) detailEl.textContent = `${items.length} 张图纸 · 已用 ${pct.toFixed(1)}% · 剩余 ${fmtBytes(Math.max(0, storage.quota - storage.used))}`;

    const tabsEl = $('[data-studio-tabs]', root);
    if (tabsEl) {
      const counts = {
        all: items.length,
        private: items.filter((p) => p.visibility === 'private').length,
        public: items.filter((p) => p.visibility === 'public').length,
        collab: items.filter((p) => p.collab_enabled).length,
      };
      const tabs = [
        ['all', '全部图纸'],
        ['private', '私密草稿'],
        ['public', '已发布'],
        ['collab', '可协作'],
      ];
      tabsEl.innerHTML = tabs
        .map(([key, label]) => `<button type="button" class="studio-tab ${filter.tab === key ? 'is-active' : ''}" data-tab="${key}">${label}<span>${counts[key]}</span></button>`)
        .join('');
      tabsEl.querySelectorAll('[data-tab]').forEach((btn) =>
        btn.addEventListener('click', () => {
          filter.tab = btn.dataset.tab;
          refreshDashboard();
        })
      );
    }
    renderGrid();
  };

  const updateItem = (updated) => {
    const idx = items.findIndex((p) => p.id === updated.id);
    if (idx >= 0) items[idx] = { ...items[idx], ...updated };
    refreshDashboard();
  };

  const renderGrid = () => {
    const grid = $('[data-studio-grid]', root);
    if (!grid) return;
    const list = filteredItems();
    if (!list.length) {
      const isFiltered = filter.q || filter.tab !== 'all';
      grid.innerHTML = `<div class="grid-full">${emptyState({
        iconName: isFiltered ? 'search' : 'folder',
        title: isFiltered ? '这里没有找到图纸' : '豆仓里还空着呢',
        text: isFiltered ? '换个关键词或切换分类看看。' : '上传一张喜欢的照片，几秒钟就能拥有第一张拼豆图纸；也可以从空白画布开始慢慢画。',
        action: `<a class="btn btn-ink" href="/create" data-link>${icon('sparkles')} 做第一张图纸</a>`,
      })}</div>`;
      return;
    }
    grid.innerHTML = list
      .map((p, i) => {
        const isPublic = p.visibility === 'public';
        return `<article class="studio-card tilt-${i % 4}" data-id="${p.id}">
          <div class="sc-cover">
            <a href="/studio/${p.id}" data-link aria-label="进入《${esc(p.title)}》的画室">
              <img src="${esc(p.cover)}" alt="${esc(p.title)} 封面" loading="lazy" draggable="false">
            </a>
            <div class="sc-badges">
              <span class="badge ${isPublic ? 'is-public' : 'is-private'}">${icon(isPublic ? 'globe' : 'lock')} ${isPublic ? '已发布' : '私密'}</span>
              ${collabBadge(p)}
              ${p.auto_filled ? `<span class="badge is-cheat" title="这张图纸使用过「一键完成」，已标记为作弊补全，纯手工成就已锁定">${icon('alert')} 作弊补全</span>` : ''}
            </div>
          </div>
          <div class="sc-body">
            <h3><a href="/studio/${p.id}" data-link>${esc(p.title)}</a></h3>
            <p class="sc-meta">${p.width}×${p.height} 格 · ${p.colors_count} 色 · ${fmtNum(p.beads)} 颗</p>
            <p class="sc-desc">${esc(p.description || '还没有写介绍，点进画室慢慢补充吧。')}</p>
            <div class="sc-foot">
              <span class="sc-time">${icon('clock')} ${esc(timeAgo(p.updated_at))}更新</span>
              <div class="sc-actions">
                <a class="btn btn-ink btn-sm" href="/studio/${p.id}" data-link>进入画室</a>
                <button class="icon-btn sm" type="button" data-action="share" title="分享与协作" aria-label="分享与协作">${icon('share')}</button>
                <button class="icon-btn sm" type="button" data-action="publish" title="${isPublic ? '管理广场发布' : '发布到广场'}" aria-label="发布设置">${icon('globe')}</button>
                ${isPublic ? `<a class="icon-btn sm" href="/pattern/${p.id}" data-link title="在广场查看" aria-label="在广场查看">${icon('eye')}</a>` : ''}
                <button class="icon-btn sm" type="button" data-action="duplicate" title="复制一份" aria-label="复制一份">${icon('copy')}</button>
                <button class="icon-btn sm danger" type="button" data-action="delete" title="删除图纸" aria-label="删除图纸">${icon('trash')}</button>
              </div>
            </div>
          </div>
        </article>`;
      })
      .join('');
  };

  const bindStatic = () => {
    const grid = $('[data-studio-grid]', root);
    const search = $('[data-studio-search]', root);
    const fileInput = $('[data-import-input]', root);

    grid.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const card = btn.closest('[data-id]');
      const item = items.find((p) => p.id === Number(card?.dataset.id));
      if (!item) return;
      const action = btn.dataset.action;
      if (action === 'share') {
        openShareModal(item, {
          isOwner: true,
          onChange: (updated) => {
            updateItem(updated);
          },
        });
      } else if (action === 'publish') {
        openPublishModal(item, {
          onChange: (updated) => {
            updateItem(updated);
          },
        });
      } else if (action === 'duplicate') {
        if (btn.dataset.busy) return;
        btn.dataset.busy = '1';
        try {
          const res = await api(`/patterns/${item.id}/duplicate`, { method: 'POST' });
          toast(`已复制为《${res.pattern.title}》`, 'success');
          await reloadItems();
        } catch (err) {
          toast(err.message || '复制失败，请重试', 'error');
        } finally {
          delete btn.dataset.busy;
        }
      } else if (action === 'delete') {
        const ok = await confirmDialog({
          title: `要删掉《${item.title}》吗？`,
          message: '删除后图纸、封面和关联的上传原图都会一起消失，无法恢复。',
          confirmText: '确认删除',
          danger: true,
        });
        if (!ok) return;
        try {
          await api(`/patterns/${item.id}`, { method: 'DELETE' });
          toast('图纸已经删掉了', 'success');
          await reloadItems();
        } catch (err) {
          toast(err.message || '删除失败，请重试', 'error');
        }
      }
    });

    search.addEventListener(
      'input',
      debounce(() => {
        filter.q = search.value;
        renderGrid();
      }, 180)
    );

    $('[data-edit-profile]', root)?.addEventListener('click', openProfileModal);
    $('[data-copy-uid]', root)?.addEventListener('click', async () => {
      const uid = String(state.user?.id ?? '');
      if (!uid) return;
      let ok = false;
      try {
        await navigator.clipboard.writeText(uid);
        ok = true;
      } catch (err) {
        ok = false;
      }
      toast(ok ? `你的用户唯一 ID ${uid} 已复制，发给朋友就能加你好友` : `你的用户唯一 ID 是 ${uid}，发给朋友就能加你好友`, ok ? 'success' : 'info', 3000);
    });

    root.querySelectorAll('[data-quick-preset]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const name = btn.dataset.quickName || '新';
        const next = await quickTheme(btn.dataset.quickPreset);
        if (!next) return;
        root.querySelectorAll('[data-quick-preset]').forEach((b) => {
          const on = b.dataset.quickPreset === next.preset && !next.paper && !next.accent;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        toast(`已换成「${name}」配色，完整外观设置里还能微调`, 'success', 1900);
      })
    );
    root.querySelector('[data-open-theme-quick]')?.addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('pindou:open-theme'));
    });

    $('[data-blank-btn]', root)?.addEventListener('click', openBlankModal);

    $('[data-import-btn]', root)?.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      if (!file) return;
      if (file.size > 4 * 1024 * 1024) {
        toast('图纸文件不能超过 4 MB', 'error');
        return;
      }
      try {
        const parsed = parsePatternFile(await file.text());
        const cleanTitle = parsed.title.replace(/\.(pindou\.)?json$/i, '') || file.name.replace(/\.(pindou\.)?json$/i, '');
        const res = await api('/patterns', {
          method: 'POST',
          body: { ...parsed, title: cleanTitle.slice(0, 60) || '导入的图纸' },
        });
        toast('图纸已导入豆仓，正在打开画室', 'success');
        ctx.navigate(`/studio/${res.pattern.id}`);
      } catch (err) {
        toast(err.message || '导入失败，请检查图纸文件', 'error');
      }
    });
  };

  const reloadItems = async () => {
    try {
      const res = await api('/patterns');
      items = res.items || [];
      storage = res.storage || storage;
      state.storage = storage;
      refreshDashboard();
      const search = $('[data-studio-search]', root);
      if (search && search.value.trim() !== filter.q) filter.q = search.value;
    } catch (err) {
      toast(err.message || '刷新豆仓失败', 'error');
    }
  };

  const openProfileModal = () => {
    const u = state.user;
    const colors = ['#D98E5F', '#E3845C', '#F0A04B', '#94AA6F', '#6FA39A', '#4F9EC2', '#7C9DB1', '#8F6FCE', '#C99A4E', '#D8786B', '#DE93AB', '#7A869A'];
    const emojis = ['🧸', '🌷', '🍄', '🐱', '🍋', '🌈', '🍰', '🍓', '🐰', '🌙', '✨', '🧵', '🍪', '🐥', '🦊', '🐻', '🐼', '🌸', '🍑', '🫧', '🎀', '🧁', '🐙', '🪐'];
    let color = u.avatar_color;
    let emoji = u.avatar_emoji;
    let avatarUrl = u.avatar_url || '';
    let dirty = false;

    openModal({
      className: 'modal-small modal-form',
      content: `<div class="profile-form pf-modal">
        <span class="hand-tag">EDIT PROFILE</span>
        <h3>编辑我的资料</h3>
        <form id="profile-form" novalidate>
          <div class="pf-avatar-row">
            <div class="pf-avatar-preview" data-avatar-preview></div>
            <div class="pf-avatar-side">
              <b>我的头像</b>
              <small>用表情 + 颜色，或者上传一张自己的图片；图片会居中裁成方形，支持 JPG / PNG / WebP / GIF（≤ 4 MB）。</small>
              <div class="pf-mode-switch" data-mode-switch>
                <button type="button" data-mode="emoji">表情头像</button>
                <button type="button" data-mode="image">图片头像</button>
              </div>
              <div class="pf-avatar-btns" data-image-actions>
                <button class="btn btn-ink btn-sm" type="button" data-upload-avatar>${icon('upload')} <span data-upload-label>选择图片</span></button>
                <button class="btn btn-paper btn-sm" type="button" data-remove-avatar>${icon('trash')} 移除图片</button>
              </div>
              <input type="file" accept="image/jpeg,image/png,image/webp,image/gif" data-avatar-input hidden>
            </div>
          </div>
          <label class="field"><span>昵称</span><input name="display_name" maxlength="16" value="${esc(u.display_name)}" required></label>
          <label class="field"><span>一句话介绍 <em>选填，最多 80 字</em></span><input name="bio" maxlength="80" value="${esc(u.bio || '')}" placeholder="比如：喜欢拼软乎乎的小东西"></label>
          <div data-emoji-area>
            <div class="field"><span>头像颜色</span><div class="color-picks" data-color-picks>${colors.map((c) => `<button type="button" class="color-pick ${c.toLowerCase() === String(u.avatar_color).toLowerCase() ? 'is-active' : ''}" style="background:${c}" data-color="${c}" aria-label="选择颜色 ${c}"></button>`).join('')}</div></div>
            <div class="field"><span>头像表情</span><div class="emoji-picks" data-emoji-picks>${emojis.map((em) => `<button type="button" class="emoji-pick ${em === u.avatar_emoji ? 'is-active' : ''}" data-emoji="${em}">${em}</button>`).join('')}</div></div>
          </div>
          <p class="form-error" data-profile-error></p>
          <div class="modal-actions"><button class="btn btn-paper" type="button" data-cancel>取消</button><button class="btn btn-ink" type="submit">${icon('check')} 保存资料</button></div>
        </form>
        <div class="pf-security">
          <div class="pf-security-head">
            <div><b>${icon('lock')} 登录密码</b><small>定期换一个更安心的密码；改完后其它设备需要重新登录</small></div>
            <button class="btn btn-paper btn-sm" type="button" data-toggle-password>修改密码</button>
          </div>
          <form class="pf-security-form" id="password-form" data-password-form hidden novalidate>
            <label class="field"><span>当前密码</span><input name="old_password" type="password" autocomplete="current-password" placeholder="现在的密码" maxlength="72" required></label>
            <label class="field"><span>新密码</span><input name="new_password" type="password" autocomplete="new-password" placeholder="6–72 位" maxlength="72" required></label>
            <label class="field"><span>确认新密码</span><input name="confirm_password" type="password" autocomplete="new-password" placeholder="再输一遍新密码" maxlength="72" required></label>
            <div class="pf-security-actions"><span class="form-error" data-password-error></span><button class="btn btn-ink btn-sm" type="submit">${icon('check')} 更新密码</button></div>
          </form>
        </div>
      </div>`,
      onMount(body, m) {
        const previewHost = body.querySelector('[data-avatar-preview]');
        const emojiArea = body.querySelector('[data-emoji-area]');
        const imageActions = body.querySelector('[data-image-actions]');
        const modeBtns = body.querySelectorAll('[data-mode]');
        const avatarInput = body.querySelector('[data-avatar-input]');
        let mode = avatarUrl ? 'image' : 'emoji';
        let uploading = false;

        const renderPreview = () => {
          previewHost.innerHTML =
            avatar({ avatar_color: color, avatar_emoji: emoji, avatar_url: avatarUrl }, 'xl') +
            `<span class="pf-avatar-camera">${icon('camera')}</span>` +
            (uploading ? `<span class="pf-avatar-uploading">${icon('refresh')}</span>` : '');
        };

        const syncMode = () => {
          if (!avatarUrl) mode = 'emoji';
          modeBtns.forEach((b) => b.classList.toggle('is-active', b.dataset.mode === mode));
          emojiArea.hidden = mode === 'image';
          imageActions.hidden = mode !== 'image';
          const rm = body.querySelector('[data-remove-avatar]');
          if (rm) rm.hidden = !avatarUrl;
          const lbl = body.querySelector('[data-upload-label]');
          if (lbl) lbl.textContent = avatarUrl ? '换一张图片' : '选择图片';
          const up = body.querySelector('[data-upload-avatar]');
          if (up) up.disabled = uploading;
          renderPreview();
        };

        const removeAvatar = async () => {
          if (!avatarUrl) return;
          try {
            const res = await api('/me/avatar', { method: 'DELETE' });
            if (res.user) state.user = { ...state.user, ...res.user };
            avatarUrl = '';
            mode = 'emoji';
            dirty = true;
            toast('已移除图片头像，回到表情头像', 'info', 2000);
            try {
              window.dispatchEvent(new CustomEvent('pindou:profile'));
            } catch (err) {
              /* 忽略 */
            }
          } catch (err) {
            toast(err.message || '移除头像失败，请重试', 'error');
          }
          syncMode();
        };

        modeBtns.forEach((btn) =>
          btn.addEventListener('click', () => {
            if (btn.dataset.mode === 'image') {
              mode = 'image';
              syncMode();
              if (!avatarUrl) avatarInput.click();
            } else if (avatarUrl) {
              removeAvatar();
            } else {
              mode = 'emoji';
              syncMode();
            }
          })
        );

        body.querySelector('[data-upload-avatar]')?.addEventListener('click', () => avatarInput.click());
        body.querySelector('[data-remove-avatar]')?.addEventListener('click', removeAvatar);
        avatarInput.addEventListener('change', async () => {
          const file = avatarInput.files?.[0];
          avatarInput.value = '';
          if (!file) return;
          if (!/^image\/(jpeg|png|webp|gif)$/i.test(file.type)) {
            toast('头像支持 JPG / PNG / WebP / GIF 图片', 'error');
            return;
          }
          if (file.size > 4 * 1024 * 1024) {
            toast('头像图片不能超过 4 MB，换一张小一点的吧', 'error');
            return;
          }
          uploading = true;
          mode = 'image';
          syncMode();
          try {
            const res = await uploadAvatarFile(file);
            if (res.user) state.user = { ...state.user, ...res.user };
            avatarUrl = res.user?.avatar_url || '';
            dirty = true;
            // 顶栏立刻换成新头像，避免“换完头像但还显示旧头像”
            try {
              window.dispatchEvent(new CustomEvent('pindou:profile'));
            } catch (err) {
              /* 忽略 */
            }
            toast('图片头像已经换好啦', 'success', 2000);
          } catch (err) {
            toast(err.message || '头像上传失败，请重试', 'error');
          } finally {
            uploading = false;
            syncMode();
          }
        });

        body.querySelectorAll('[data-color]').forEach((btn) =>
          btn.addEventListener('click', () => {
            color = btn.dataset.color;
            body.querySelectorAll('[data-color]').forEach((b) => b.classList.toggle('is-active', b === btn));
            renderPreview();
          })
        );
        body.querySelectorAll('[data-emoji]').forEach((btn) =>
          btn.addEventListener('click', () => {
            emoji = btn.dataset.emoji;
            body.querySelectorAll('[data-emoji]').forEach((b) => b.classList.toggle('is-active', b === btn));
            renderPreview();
          })
        );

        body.querySelector('[data-cancel]').addEventListener('click', () => m.close());

        const form = body.querySelector('#profile-form');
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(form);
          const errEl = body.querySelector('[data-profile-error]');
          const submitBtn = form.querySelector('button[type="submit"]');
          errEl.textContent = '';
          const displayName = String(fd.get('display_name') || '').trim();
          if (!displayName) {
            errEl.textContent = '给自己起个昵称吧';
            return;
          }
          submitBtn.disabled = true;
          try {
            const res = await api('/me', {
              method: 'PUT',
              body: {
                display_name: displayName,
                bio: String(fd.get('bio') || '').trim(),
                avatar_color: color,
                avatar_emoji: emoji,
              },
            });
            state.user = { ...state.user, ...res.user };
            await refreshMe();
            dirty = false;
            toast('资料已经更新', 'success');
            m.close();
            emitAuth();
          } catch (err) {
            errEl.textContent = err.message || '保存失败，请重试';
            submitBtn.disabled = false;
          }
        });

        // 修改密码
        const pwToggle = body.querySelector('[data-toggle-password]');
        const pwForm = body.querySelector('[data-password-form]');
        pwToggle?.addEventListener('click', () => {
          pwForm.hidden = !pwForm.hidden;
          pwToggle.textContent = pwForm.hidden ? '修改密码' : '收起';
          if (!pwForm.hidden) pwForm.querySelector('input')?.focus();
        });
        pwForm?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(pwForm);
          const oldPw = String(fd.get('old_password') || '');
          const newPw = String(fd.get('new_password') || '');
          const confirmPw = String(fd.get('confirm_password') || '');
          const errEl = body.querySelector('[data-password-error]');
          errEl.textContent = '';
          if (!oldPw || !newPw) {
            errEl.textContent = '当前密码和新密码都要填上';
            return;
          }
          if (newPw.length < 6 || newPw.length > 72) {
            errEl.textContent = '新密码需要 6–72 位';
            return;
          }
          if (newPw !== confirmPw) {
            errEl.textContent = '两次输入的新密码不一样';
            return;
          }
          const btn = pwForm.querySelector('button[type="submit"]');
          btn.disabled = true;
          try {
            await api('/me/password', { method: 'PUT', body: { old_password: oldPw, new_password: newPw } });
            pwForm.reset();
            pwForm.hidden = true;
            pwToggle.textContent = '修改密码';
            toast('登录密码已更新，其它设备需要重新登录', 'success', 3200);
          } catch (err) {
            errEl.textContent = err.message || '修改失败，请重试';
          } finally {
            btn.disabled = false;
          }
        });

        syncMode();
      },
      onClose: () => {
        if (dirty) emitAuth();
      },
    });
  };

  const openBlankModal = () => {
    const presets = [16, 24, 32, 48, 64];
    openModal({
      className: 'modal-small modal-form',
      content: `<div class="profile-form blank-form">
        <span class="hand-tag">START FROM SCRATCH</span>
        <h3>从空白画布开始</h3>
        <form id="blank-form">
          <label class="field"><span>图纸名字</span><input name="title" maxlength="60" value="我的空白画布" required></label>
          <div class="field"><span>画布尺寸</span><div class="size-picks" data-size-picks>${presets.map((n) => `<button type="button" class="size-pick ${n === 32 ? 'is-active' : ''}" data-size="${n}">${n}×${n}</button>`).join('')}</div></div>
          <div class="field"><span>底色</span><div class="bg-picks" data-bg-picks>
            <button type="button" class="bg-pick is-active" data-bg="clear"><i class="bg-swatch bg-clear"></i>透明</button>
            <button type="button" class="bg-pick" data-bg="H13"><i class="bg-swatch" style="background:#F5ECD2"></i>米白</button>
            <button type="button" class="bg-pick" data-bg="H1"><i class="bg-swatch" style="background:#FDFBFF"></i>云朵白</button>
          </div></div>
          <p class="form-error" data-blank-error></p>
          <div class="modal-actions"><button class="btn btn-paper" type="button" data-cancel>取消</button><button class="btn btn-ink" type="submit">${icon('pencil')} 创建空白画布</button></div>
        </form>
      </div>`,
      onMount(body, m) {
        let size = 32;
        let bg = 'clear';
        body.querySelectorAll('[data-size]').forEach((btn) =>
          btn.addEventListener('click', () => {
            size = Number(btn.dataset.size);
            body.querySelectorAll('[data-size]').forEach((b) => b.classList.toggle('is-active', b === btn));
          })
        );
        body.querySelectorAll('[data-bg]').forEach((btn) =>
          btn.addEventListener('click', () => {
            bg = btn.dataset.bg;
            body.querySelectorAll('[data-bg]').forEach((b) => b.classList.toggle('is-active', b === btn));
          })
        );
        body.querySelector('[data-cancel]').addEventListener('click', () => m.close());
        const form = body.querySelector('#blank-form');
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const errEl = body.querySelector('[data-blank-error]');
          const submitBtn = form.querySelector('button[type="submit"]');
          errEl.textContent = '';
          submitBtn.disabled = true;
          const title = String(new FormData(form).get('title') || '我的空白画布').trim() || '我的空白画布';
          let fill = -1;
          if (bg !== 'clear') {
            const found = state.palette.find((c) => c.code === bg);
            fill = found ? state.palette.indexOf(found) : -1;
          }
          const cells = new Array(size * size).fill(fill);
          try {
            const res = await api('/patterns', { method: 'POST', body: { title, width: size, height: size, cells } });
            toast('空白画布准备好了，开始拼吧', 'success');
            m.close();
            ctx.navigate(`/studio/${res.pattern.id}`);
          } catch (err) {
            errEl.textContent = err.message || '创建失败，请重试';
            submitBtn.disabled = false;
          }
        });
      },
    });
  };

  const start = async () => {
    // 拉一次最新用户信息，保证昵称/头像不是旧缓存
    if (state.user) await refreshMe();
    if (disposed) return;
    boot();
  };
  await start();
}
