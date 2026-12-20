import { api } from './api.js';
import { state } from './state.js';
import {
  icon, esc, fmtNum, fmtDate, timeAgo, mountHeader, siteFooter, patternCard, bindLikeButtons,
  ensureLogin, toast, avatar, emptyState, spinner, $, $$, debounce, randomId,
} from './ui.js';
import { renderPatternArt, countsFromCells, boardsCount, estimateMinutes, formatDuration, statsFromCells } from './pixel.js';
import { copyText } from './share.js';
import { openAddFriendModal, openShareToFriendModal } from './social.js';
import { openFlashcardExport } from './card.js';

const TAGS = ['全部', '可爱', '治愈', '动物', '食物', '风景', '礼物', '清新', '甜点', '节日', '极简', '童话'];

function skeletonCards(n = 8) {
  return Array.from({ length: n })
    .map(() => `<div class="pattern-card skeleton-card"><div class="skeleton-cover"></div><div class="skeleton-line"></div><div class="skeleton-line short"></div></div>`)
    .join('');
}

/* ------------------------------------------------------------------ */
/* 创作广场                                                             */
/* ------------------------------------------------------------------ */

export async function renderExplore(root, ctx) {
  const initial = new URLSearchParams(location.search);
  const view = {
    sort: initial.get('sort') === 'new' ? 'new' : 'hot',
    tag: TAGS.includes(initial.get('tag')) ? initial.get('tag') : '全部',
    q: (initial.get('q') || '').slice(0, 30),
    items: [],
    hasMore: false,
    loading: false,
    reqSeq: 0,
  };
  let likeCleanup = null;

  root.innerHTML = `
  <div class="page explore-page">
    <header id="site-header"></header>
    <main class="container page-main">
      <section class="plaza-head reveal in-view">
        <div class="plaza-head-copy">
          <span class="hand-tag">COMMUNITY PLAZA</span>
          <h1 class="page-title">创作广场 <span class="title-spark">✦</span></h1>
          <p class="page-sub">看看大家最近在拼什么。喜欢就点一颗小心心，或者一键复刻回自己的豆仓，改一改就是你的新作品。</p>
        </div>
        <div class="plaza-note" aria-hidden="true">
          <span class="pn-tape"></span>
          <b>今日灵感</b><em>持续供应中</em>
          <span class="pn-hearts">♥ ♥ ♥</span>
        </div>
      </section>

      <section class="plaza-toolbar">
        <label class="search-box">
          ${icon('search')}
          <input type="search" data-search placeholder="搜标题、标签或作者…" value="${esc(view.q)}" maxlength="30" aria-label="搜索图纸">
          <button class="search-clear" type="button" data-clear-search hidden aria-label="清空搜索">${icon('x')}</button>
        </label>
        <div class="segmented" role="tablist" aria-label="排序方式">
          <button type="button" data-sort="hot" class="${view.sort === 'hot' ? 'is-active' : ''}">${icon('sparkles')} 最受欢迎</button>
          <button type="button" data-sort="new" class="${view.sort === 'new' ? 'is-active' : ''}">${icon('clock')} 最新发布</button>
        </div>
      </section>

      <div class="tag-row" data-tags>
        ${TAGS.map((t) => `<button type="button" class="tag-pill ${view.tag === t ? 'is-active' : ''}" data-tag="${esc(t)}">${t === '全部' ? '全部图纸' : '#' + esc(t)}</button>`).join('')}
      </div>

      <div class="plaza-result-line"><span data-result-text>正在翻找图纸…</span></div>
      <div class="plaza-grid" data-grid>${skeletonCards(8)}</div>
      <div class="load-more-wrap">
        <button class="btn btn-paper btn-lg" type="button" data-more hidden>再铺一些图纸 ${icon('arrowRight')}</button>
      </div>
    </main>
    ${siteFooter()}
  </div>`;

  mountHeader('explore');

  const grid = $('[data-grid]', root);
  const resultText = $('[data-result-text]', root);
  const moreBtn = $('[data-more]', root);
  const searchInput = $('[data-search]', root);
  const clearBtn = $('[data-clear-search]', root);

  const syncUrl = () => {
    const params = new URLSearchParams();
    if (view.sort !== 'hot') params.set('sort', view.sort);
    if (view.tag !== '全部') params.set('tag', view.tag);
    if (view.q) params.set('q', view.q);
    const qs = params.toString();
    history.replaceState({}, '', `/explore${qs ? '?' + qs : ''}`);
  };

  const paintItems = (append = false) => {
    if (likeCleanup) likeCleanup();
    likeCleanup = null;
    if (!append) grid.innerHTML = '';
    if (!view.items.length) {
      grid.innerHTML = `<div class="grid-full">${emptyState({
        iconName: 'search',
        title: '这里暂时空空的',
        text: view.q || view.tag !== '全部' ? '换个关键词或标签再找找看，或者去当第一个发布这类图纸的人？' : '还没有人发布图纸，去画室做一张然后分享到广场吧。',
        action: `<a class="btn btn-ink" href="/create" data-link>${icon('plus')} 做一张新图纸</a>`,
      })}</div>`;
      grid.classList.add('is-empty');
      return;
    }
    grid.classList.remove('is-empty');
    const html = view.items.map((p, i) => patternCard(p, append ? i + 4 : i)).join('');
    if (append) grid.insertAdjacentHTML('beforeend', html);
    else grid.innerHTML = html;
    likeCleanup = bindLikeButtons(grid, view.items);
  };

  const load = async (reset = true) => {
    const seq = ++view.reqSeq;
    view.loading = true;
    if (reset) {
      view.items = [];
      grid.classList.remove('is-empty');
      grid.innerHTML = skeletonCards(8);
      resultText.textContent = '正在翻找图纸…';
      moreBtn.hidden = true;
    } else {
      moreBtn.disabled = true;
      moreBtn.innerHTML = '正在铺开…';
    }
    syncUrl();
    const params = new URLSearchParams({ sort: view.sort, limit: '12', offset: String(reset ? 0 : view.items.length) });
    if (view.tag !== '全部') params.set('tag', view.tag);
    if (view.q) params.set('q', view.q);
    try {
      const res = await api(`/explore?${params.toString()}`);
      if (seq !== view.reqSeq) return;
      view.items = reset ? res.items : view.items.concat(res.items);
      view.hasMore = !!res.has_more;
      paintItems(!reset);
      resultText.innerHTML = `共找到 <b>${view.items.length}${view.hasMore ? '+' : ''}</b> 张图纸${view.tag !== '全部' ? ` · <span class="result-tag">#${esc(view.tag)}</span>` : ''}${view.q ? ` · 搜索“${esc(view.q)}”` : ''}`;
      moreBtn.hidden = !view.hasMore;
      moreBtn.disabled = false;
      moreBtn.innerHTML = `再铺一些图纸 ${icon('arrowRight')}`;
    } catch (err) {
      if (seq !== view.reqSeq) return;
      grid.classList.remove('is-empty');
      grid.innerHTML = `<div class="grid-full">${emptyState({
        iconName: 'alert',
        title: '图纸没有铺开',
        text: err.message || '网络好像开小差了，稍后再试一次。',
        action: `<button class="btn btn-ink" type="button" data-retry>${icon('refresh')} 重新加载</button>`,
      })}</div>`;
      resultText.textContent = '加载失败';
      moreBtn.hidden = true;
      $('[data-retry]', grid)?.addEventListener('click', () => load(true));
    } finally {
      if (seq === view.reqSeq) view.loading = false;
    }
  };

  $$('[data-sort]', root).forEach((btn) =>
    btn.addEventListener('click', () => {
      if (view.sort === btn.dataset.sort) return;
      view.sort = btn.dataset.sort;
      $$('[data-sort]', root).forEach((b) => b.classList.toggle('is-active', b === btn));
      load(true);
    })
  );
  $$('[data-tag]', root).forEach((btn) =>
    btn.addEventListener('click', () => {
      if (view.tag === btn.dataset.tag) return;
      view.tag = btn.dataset.tag;
      $$('[data-tag]', root).forEach((b) => b.classList.toggle('is-active', b === btn));
      load(true);
    })
  );
  const runSearch = debounce(() => {
    view.q = searchInput.value.trim().slice(0, 30);
    clearBtn.hidden = !view.q;
    load(true);
  }, 320);
  searchInput.addEventListener('input', () => {
    clearBtn.hidden = !searchInput.value;
    runSearch();
  });
  clearBtn.addEventListener('click', () => {
    searchInput.value = '';
    view.q = '';
    clearBtn.hidden = true;
    load(true);
    searchInput.focus();
  });
  moreBtn.addEventListener('click', () => {
    if (!view.loading && view.hasMore) load(false);
  });

  await load(true);
  ctx?.setCleanup?.(() => {
    likeCleanup?.();
  });
}

/* ------------------------------------------------------------------ */
/* 图纸详情 / 公开围观页                                                 */
/* ------------------------------------------------------------------ */

export async function renderPatternView(root, ctx, id, query) {
  const token = query?.get('room') || query?.get('token') || '';

  const shell = (inner) => {
    root.innerHTML = `<div class="page pattern-page"><header id="site-header"></header>${inner}${siteFooter()}</div>`;
    mountHeader('explore');
  };

  shell(`<main class="container page-main"><div class="page-loading">${spinner('正在把图纸铺开…')}</div></main>`);

  let p;
  try {
    p = (await api(`/patterns/${encodeURIComponent(id)}${token ? `?token=${encodeURIComponent(token)}` : ''}`)).pattern;
  } catch (err) {
    const forbidden = err.status === 403 || err.status === 404;
    shell(`<main class="container page-main">
      <div class="access-denied">
        <div class="denied-illo">${icon(forbidden ? 'lock' : 'alert')}</div>
        <span class="hand-tag">${forbidden ? 'PRIVATE PATTERN' : 'OOPS'}</span>
        <h1>${forbidden ? '这张图纸还是私密的' : '图纸没有铺开'}</h1>
        <p>${esc(err.message || '可能链接不完整，或者主人把它收回了私密。')}</p>
        <div class="denied-actions">
          <a class="btn btn-ink" href="/explore" data-link>${icon('compass')} 去创作广场逛逛</a>
          <a class="btn btn-paper" href="/studio" data-link>${icon('folder')} 回我的豆仓</a>
        </div>
      </div>
    </main>`);
    // 'compass' 若没有图标会回退为星形，不影响使用
    return;
  }

  if (!p.can_edit && p.role !== 'viewer') {
    // 理论上不会发生，兜底
  }

  const stats = statsFromCells(p.cells);
  const counts = countsFromCells(p.cells, state.palette);
  const mins = estimateMinutes(stats.beads);
  const isOwner = !!p.is_owner;
  const canEdit = !!p.can_edit;

  // 登录用户看别人的图纸时，顺便查出和作者的好友关系，好显示“加好友 / 私聊”
  let ownerRelation = null;
  if (state.user && p.owner && Number(p.owner.id) !== Number(state.user.id)) {
    try {
      ownerRelation = (await api(`/users/${p.owner.id}`)).relation || 'none';
    } catch (err) {
      ownerRelation = null;
    }
  }
  const ownerActionsHtml = () => {
    if (!state.user || !p.owner || Number(p.owner.id) === Number(state.user.id)) return '';
    if (ownerRelation === 'friends') {
      return `<div class="author-actions">
        <a class="btn btn-ink btn-sm" href="/messages?peer=${p.owner.id}" data-link>${icon('chat')} 私聊</a>
        <a class="btn btn-paper btn-sm" href="/u/${p.owner.id}" data-link>${icon('eye')} TA 的主页</a>
      </div>`;
    }
    if (ownerRelation === 'outgoing') {
      return `<div class="author-actions"><span class="ur-state is-pending">${icon('clock')} 好友申请已发送，等待通过</span></div>`;
    }
    if (ownerRelation === 'incoming') {
      return `<div class="author-actions">
        <button class="btn btn-ink btn-sm" type="button" data-owner-accept="${p.owner.id}">${icon('check')} 接受好友申请</button>
        <button class="btn btn-paper btn-sm" type="button" data-owner-reject="${p.owner.id}">忽略</button>
      </div>`;
    }
    return `<div class="author-actions">
      <button class="btn btn-ink btn-sm" type="button" data-owner-add="${p.owner.id}">${icon('userPlus')} 加为好友</button>
      <a class="btn btn-paper btn-sm" href="/u/${p.owner.id}" data-link>${icon('eye')} TA 的主页</a>
    </div>`;
  };

  shell(`<main class="container page-main">
    <div class="pattern-topline">
      <a class="back-link" href="/explore" data-link>${icon('arrowLeft')} 返回创作广场</a>
      <span class="pattern-date">${icon('clock')} 更新于 ${esc(timeAgo(p.updated_at))}</span>
    </div>
    <div class="pattern-layout">
      <section class="pattern-art-card">
        <div class="art-card-tape"></div>
        <div class="art-frame"><canvas id="pattern-canvas" aria-label="${esc(p.title)} 的拼豆图纸预览"></canvas></div>
        <div class="art-foot">
          <span>${icon('grid')} 虚线为 29×29 小板分界</span>
          <span>${icon('eye')} ${fmtNum(p.views)} 次围观</span>
        </div>
      </section>
      <aside class="pattern-info">
        <div class="info-tags">${(p.tags || []).map((t) => `<span class="tag">#${esc(t)}</span>`).join('')}</div>
        <h1 class="pattern-title">${esc(p.title)}</h1>
        ${
          p.auto_filled
            ? `<div class="cheat-stamp is-cheat" title="这张图纸使用过「一键完成」，纯手工成就已锁定">${icon('alert')}<div><b>作弊补全 · 成就已锁定</b><span>用过「一键完成」按图纸补全，不算纯手工作品</span></div></div>`
            : `<div class="cheat-stamp is-clean" title="这张图纸是一颗一颗手工画出来的">${icon('check')}<div><b>纯手工制作</b><span>一颗一颗画出来的，纯手工成就已达成</span></div></div>`
        }
        <p class="pattern-desc">${esc(p.description || '主人还没有写下介绍，但图纸本身已经足够可爱了。')}</p>

        <div class="author-card">
          ${avatar(p.owner, 'lg')}
          <div class="author-text">
            <b>${esc(p.owner?.display_name || '拼豆搭子')}</b>
            <span>@${esc(p.owner?.username || 'pindou')} · 图纸创作者${p.owner?.id ? ` · ID ${esc(p.owner.id)}` : ''}</span>
          </div>
          <span class="author-stamp">HANDMADE<br>WITH ♥</span>
        </div>
        <div class="author-actions-wrap" data-owner-actions>${ownerActionsHtml()}</div>

        <div class="stat-tiles">
          <div><b>${fmtNum(stats.beads)}</b><span>颗豆子</span></div>
          <div><b>${stats.colors}</b><span>个颜色</span></div>
          <div><b>${boardsCount(p.width, p.height)}</b><span>块小板</span></div>
          <div><b>${esc(formatDuration(mins).replace('约 ', ''))}</b><span>预计用时</span></div>
        </div>

        <div class="pattern-actions">
          <button class="btn btn-ink btn-lg" type="button" data-main-action>
            ${canEdit ? `${icon('pencil')} ${isOwner ? '进入画室编辑' : '进入协作画室'}` : `${icon('copy')} 复刻到我的画室`}
          </button>
          <button class="like-btn ${p.liked ? 'is-liked' : ''}" type="button" data-view-like aria-label="喜欢这张图纸">
            ${icon(p.liked ? 'heartFill' : 'heart')} <span>${fmtNum(p.likes)}</span>
          </button>
          <button class="btn btn-paper btn-icon" type="button" data-copy-page title="复制图纸链接" aria-label="复制图纸链接">${icon('share')}</button>
          <button class="btn btn-paper" type="button" data-export-card title="把这张图纸导出成拼豆闪卡（HTML 文件或图片）">${icon('sparkles')} 导出闪卡</button>
          ${isOwner ? `<button class="btn btn-paper" type="button" data-share-friend title="一键把图纸分享给好友">${icon('send')} 分享给好友</button>` : ''}
        </div>
        <p class="fork-hint">${canEdit
          ? (isOwner ? '这是你自己的图纸，进入画室继续修改，或打开分享面板邀请朋友一起拼。' : '你正通过邀请链接进入协作画室。')
          : '复刻后会得到一份完全属于你的副本，原图纸不会被改动。'}</p>

        <div class="color-list-card">
          <div class="cl-head"><h3>用色清单</h3><span>共 ${counts.length} 色 · ${p.width}×${p.height} 格</span></div>
          <div class="color-list" data-color-list>
            ${counts.map((c, i) => `<button type="button" class="cl-row ${i >= 8 ? 'is-extra' : ''}" data-color-copy="${c.code}">
              <span class="cl-swatch" style="background:${c.hex}"></span>
              <span class="cl-code">${c.code}<small>${c.series_name}</small></span>
              <span class="cl-count">${c.count} 颗</span>
            </button>`).join('')}
          </div>
          ${counts.length > 8 ? `<button class="cl-more" type="button" data-color-more>展开全部 ${counts.length} 个色号 ${icon('chevronDown')}</button>` : ''}
        </div>
      </aside>
    </div>
  </main>`);

  mountHeader('explore');

  // 绘制图纸
  const canvas = $('#pattern-canvas', root);
  renderPatternArt(canvas, p, { palette: state.palette, size: 740, background: true });

  // 主按钮：复刻或进入画室
  const mainBtn = $('[data-main-action]', root);
  mainBtn.addEventListener('click', async () => {
    if (canEdit) {
      ctx.navigate(`/studio/${p.id}${token ? `?room=${encodeURIComponent(token)}` : ''}`);
      return;
    }
    const user = await ensureLogin('登录后就能把这张图纸复刻到自己的豆仓，慢慢改、慢慢拼。');
    if (!user) return;
    mainBtn.disabled = true;
    mainBtn.innerHTML = `${spinnerInline()} 正在复刻…`;
    try {
      const res = await api(`/patterns/${p.id}/fork`, { method: 'POST' });
      toast('复刻成功！已经放进你的豆仓，去画室慢慢改吧', 'success');
      ctx.navigate(`/studio/${res.pattern.id}`);
    } catch (err) {
      toast(err.message || '复刻失败，请稍后再试', 'error');
      mainBtn.disabled = false;
      mainBtn.innerHTML = `${icon('copy')} 复刻到我的画室`;
    }
  });

  // 点赞
  const likeBtn = $('[data-view-like]', root);
  likeBtn.addEventListener('click', async () => {
    if (likeBtn.dataset.busy) return;
    const user = await ensureLogin('登录后就能给喜欢的图纸点小心心啦');
    if (!user) return;
    likeBtn.dataset.busy = '1';
    try {
      const res = await api(`/patterns/${p.id}/like`, { method: 'POST' });
      p.liked = res.liked;
      p.likes = res.likes;
      likeBtn.classList.toggle('is-liked', p.liked);
      likeBtn.innerHTML = `${icon(p.liked ? 'heartFill' : 'heart')} <span>${fmtNum(p.likes)}</span>`;
      likeBtn.classList.remove('pop');
      void likeBtn.offsetWidth;
      likeBtn.classList.add('pop');
    } catch (err) {
      toast(err.message || '操作失败，请重试', 'error');
    } finally {
      delete likeBtn.dataset.busy;
    }
  });

  // 复制链接
  const copyPageBtn = $('[data-copy-page]', root);
  if (copyPageBtn) {
    copyPageBtn.addEventListener('click', async () => {
      const ok = await copyText(`${location.origin}/pattern/${p.id}`);
      toast(ok ? '图纸链接已复制' : '复制失败，请手动复制地址栏链接', ok ? 'success' : 'error');
    });
  }

  // 导出拼豆闪卡：详情页都能用（作弊补全的图纸会盖上对应印章）
  const exportCardBtn = $('[data-export-card]', root);
  exportCardBtn?.addEventListener('click', () => {
    try {
      openFlashcardExport({ ...p, width: p.width, height: p.height, cells: p.cells || [] });
    } catch (err) {
      toast('闪卡导出打不开，请刷新后再试一次', 'error');
    }
  });

  // 作者好友操作：加好友 / 接受 / 忽略 / 分享给好友
  const ownerActionsHost = $('[data-owner-actions]', root);
  const paintOwnerActions = () => {
    if (ownerActionsHost) ownerActionsHost.innerHTML = ownerActionsHtml();
  };
  root.addEventListener('click', async (e) => {
    if (e.target.closest('[data-owner-add]')) {
      openAddFriendModal(p.owner, () => {
        ownerRelation = 'outgoing';
        paintOwnerActions();
      });
      return;
    }
    const acc = e.target.closest('[data-owner-accept]');
    if (acc) {
      acc.disabled = true;
      try {
        await api(`/friends/${p.owner.id}/accept`, { method: 'POST' });
        toast('你们已经是好友啦，去打个招呼吧', 'success');
        ownerRelation = 'friends';
        paintOwnerActions();
        window.dispatchEvent(new CustomEvent('pindou:social'));
      } catch (err) {
        toast(err?.message || '操作失败，请重试', 'error');
        acc.disabled = false;
      }
      return;
    }
    const rej = e.target.closest('[data-owner-reject]');
    if (rej) {
      rej.disabled = true;
      try {
        await api(`/friends/${p.owner.id}/reject`, { method: 'POST' });
        toast('已忽略这条好友申请', 'info');
        ownerRelation = 'none';
        paintOwnerActions();
        window.dispatchEvent(new CustomEvent('pindou:social'));
      } catch (err) {
        toast(err?.message || '操作失败，请重试', 'error');
        rej.disabled = false;
      }
      return;
    }
    if (e.target.closest('[data-share-friend]')) {
      openShareToFriendModal({ id: p.id, title: p.title });
    }
  });

  // 色号点击复制 & 展开
  const colorList = $('[data-color-list]', root);  colorList.addEventListener('click', async (e) => {
    const row = e.target.closest('[data-color-copy]');
    if (!row) return;
    const ok = await copyText(row.dataset.colorCopy);
    toast(ok ? `色号 ${row.dataset.colorCopy} 已复制` : '复制失败，请手动记住色号', ok ? 'success' : 'error', 1800);
  });
  const moreBtn = $('[data-color-more]', root);
  if (moreBtn) {
    moreBtn.addEventListener('click', () => {
      const expanded = colorList.classList.toggle('is-expanded');
      moreBtn.classList.toggle('is-expanded', expanded);
      moreBtn.innerHTML = expanded ? `收起色号清单 ${icon('chevronDown')}` : `展开全部 ${counts.length} 个色号 ${icon('chevronDown')}`;
    });
  }
}

function spinnerInline() {
  return '<span class="spinner spinner-sm" aria-hidden="true"></span>';
}
