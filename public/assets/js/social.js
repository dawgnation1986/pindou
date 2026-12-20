/**
 * 社交页面：好友（搜索唯一 ID / 申请 / 通过）、私聊（文本 + 分享豆仓/图纸 + 加入气泡）、用户主页。
 */
import { api } from './api.js';
import { state, refreshSocial } from './state.js';
import {
  icon, esc, avatar, mountHeader, siteFooter, toast, openModal, authModal,
  spinner, timeAgo, clockTime, fmtNum, fmtDate, patternCard, bindLikeButtons, emptyState,
} from './ui.js';

/* ------------------------------------------------------------------ */
/* 公共小工具                                                           */
/* ------------------------------------------------------------------ */

function shell(root, ctx, active, title) {
  root.innerHTML = `<div class="page social-page">
    <header id="site-header"></header>
    <main class="container social-main" data-social-main></main>
    ${siteFooter()}
  </div>`;
  mountHeader(active);
  ctx?.setTitle?.(`${title} · 豆纸铺`);
  return root.querySelector('[data-social-main]');
}

function loginGate(host, title, text, onAuthed) {
  host.innerHTML = `<div class="social-gate">${emptyState({
    iconName: 'lock',
    title,
    text,
    action: `<button class="btn btn-ink btn-lg" type="button" data-gate-login>${icon('sparkles')} 登录 / 注册</button>`,
  })}</div>`;
  host.querySelector('[data-gate-login]')?.addEventListener('click', () => {
    authModal({
      mode: 'login',
      message: text,
      onSuccess: async () => {
        await refreshSocial({ silent: true });
        if (typeof onAuthed === 'function') onAuthed();
      },
    });
  });
}

function relationBadge(relation) {
  if (relation === 'friends') return `<span class="ur-state is-friends">${icon('check')} 已是好友</span>`;
  if (relation === 'outgoing') return `<span class="ur-state is-pending">${icon('clock')} 等待通过</span>`;
  if (relation === 'incoming') return `<span class="ur-state is-incoming">${icon('bell')} 想加你为好友</span>`;
  if (relation === 'self') return `<span class="ur-state">这是你自己</span>`;
  return '';
}

function findUser(map, id) {
  return map && map.get(Number(id));
}

/* ------------------------------------------------------------------ */
/* 加好友弹窗                                                           */
/* ------------------------------------------------------------------ */

export function openAddFriendModal(target, onDone) {
  const name = target.display_name || target.username || '拼豆搭子';
  openModal({
    className: 'modal-small modal-form',
    content: `<div class="profile-form add-friend-form">
      <span class="hand-tag">FRIEND REQUEST</span>
      <h3>加 ${esc(name)} 为好友</h3>
      <div class="af-target">
        ${avatar(target, 'md')}
        <div><b>${esc(name)}</b><span>@${esc(target.username)} · ID ${esc(target.id)}</span></div>
      </div>
      <p class="af-hint">发送申请后，对方会在通知里看到并选择接受或忽略。成为好友后就可以私聊，还能一键把豆仓或图纸分享给 TA。</p>
      <label class="field">
        <span>验证消息 <em>选填，最多 60 字</em></span>
        <input name="message" maxlength="60" placeholder="比如：在广场看到你的图纸，想一起拼豆" autocomplete="off">
      </label>
      <p class="form-error" data-af-error></p>
      <div class="modal-actions">
        <button class="btn btn-paper" type="button" data-cancel>再想想</button>
        <button class="btn btn-ink" type="button" data-send>${icon('userPlus')} 发送好友申请</button>
      </div>
    </div>`,
    onMount(body, m) {
      const input = body.querySelector('input[name="message"]');
      const errEl = body.querySelector('[data-af-error]');
      const sendBtn = body.querySelector('[data-send]');
      body.querySelector('[data-cancel]').addEventListener('click', () => m.close());
      const send = async () => {
        if (sendBtn.dataset.busy) return;
        sendBtn.dataset.busy = '1';
        sendBtn.disabled = true;
        errEl.textContent = '';
        try {
          const res = await api('/friends/request', {
            method: 'POST',
            body: { user_id: Number(target.id), message: (input.value || '').trim() },
          });
          toast(
            res.status === 'accepted'
              ? '对方之前也向你发过申请，你们已经是好友啦'
              : '好友申请已发送，等对方通过吧',
            'success'
          );
          await refreshSocial();
          m.close();
          if (typeof onDone === 'function') onDone(res);
        } catch (err) {
          errEl.textContent = err?.message || '申请没有发出去，请再试一次';
          sendBtn.disabled = false;
          delete sendBtn.dataset.busy;
        }
      };
      sendBtn.addEventListener('click', send);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          send();
        }
      });
      setTimeout(() => input.focus(), 60);
    },
  });
}

/* ------------------------------------------------------------------ */
/* 好友页                                                               */
/* ------------------------------------------------------------------ */

export async function renderFriends(root, ctx, query) {
  const host = shell(root, ctx, 'friends', '好友');
  if (!state.user) {
    loginGate(host, '登录后才能管理好友', '好友申请、私聊和分享图纸都需要登录账号。', () => renderFriends(root, ctx, query));
    return;
  }

  const view = {
    friends: [],
    incoming: [],
    outgoing: [],
    loading: true,
    q: '',
    results: null,
    searching: false,
    searched: false,
    error: '',
  };
  let disposed = false;
  ctx?.setCleanup?.(() => {
    disposed = true;
  });

  host.innerHTML = `${spinner('正在翻开好友名册…')}`;

  const users = new Map();
  const keep = (list) => {
    (list || []).forEach((x) => {
      const u = x.user || x;
      if (u && u.id) users.set(Number(u.id), u);
    });
  };

  const rowActions = (u, relation) => {
    if (relation === 'friends') {
      return `<a class="btn btn-ink btn-sm" href="/messages?peer=${u.id}" data-link>${icon('chat')} 发消息</a>
        <a class="btn btn-paper btn-sm" href="/u/${u.id}" data-link>主页</a>`;
    }
    if (relation === 'outgoing') return `<span class="ur-state is-pending">${icon('clock')} 等待通过</span>`;
    if (relation === 'incoming') {
      return `<button class="btn btn-ink btn-sm" type="button" data-accept-friend="${u.id}">${icon('check')} 接受</button>
        <button class="btn btn-paper btn-sm" type="button" data-reject-friend="${u.id}">忽略</button>`;
    }
    if (relation === 'self') return '';
    return `<button class="btn btn-ink btn-sm" type="button" data-add-friend="${u.id}">${icon('userPlus')} 加好友</button>
      <a class="btn btn-paper btn-sm" href="/u/${u.id}" data-link>主页</a>`;
  };

  const userRow = (u, opts = {}) => {
    const { relation = 'none', note = '', extra = '', showRelation = false } = opts;
    return `<div class="user-row" data-user-id="${u.id}">
      <a class="ur-avatar" href="/u/${u.id}" data-link aria-label="查看 ${esc(u.display_name || u.username)} 的主页">${avatar(u, 'md')}</a>
      <div class="ur-main">
        <div class="ur-title-line">
          <a class="ur-name" href="/u/${u.id}" data-link>${esc(u.display_name || u.username)}</a>
          ${showRelation ? relationBadge(relation) : ''}
        </div>
        <div class="ur-sub">
          <span class="ur-username">@${esc(u.username)}</span>
          <button class="ur-id" type="button" data-copy-id="${u.id}" title="点击复制用户唯一 ID">ID ${esc(u.id)} ${icon('copy', 'ico-xs')}</button>
        </div>
        ${u.bio ? `<p class="ur-bio">${esc(u.bio)}</p>` : ''}
        ${note ? `<p class="ur-note">${note}</p>` : ''}
      </div>
      <div class="ur-actions">${rowActions(u, relation)}${extra}</div>
    </div>`;
  };

  const renderResults = () => {
    const box = host.querySelector('[data-search-results]');
    if (!box) return;
    if (!view.searched && !view.q) {
      box.innerHTML = '';
      box.hidden = true;
      return;
    }
    box.hidden = false;
    if (view.searching) {
      box.innerHTML = `<div class="sc-card search-card">${spinner('正在找人…')}</div>`;
      return;
    }
    const items = view.results || [];
    box.innerHTML = `<div class="sc-card search-card">
      <div class="sc-head">
        <h2>${icon('search')} 搜索结果 <small>“${esc(view.q)}”</small></h2>
        <button class="btn btn-paper btn-sm" type="button" data-clear-search>${icon('x')} 收起</button>
      </div>
      ${items.length
        ? `<div class="user-list">${items.map((u) => userRow(u, { relation: u.relation || 'none', showRelation: true })).join('')}</div>
           <p class="sc-tip">${icon('info')} 搜不到？让朋友在「我的豆仓」里复制自己的用户 ID（一串数字）发给你，直接在搜索框输入数字就能精准找到 TA。</p>`
        : `<div class="sc-empty">${icon('users')}<p>没有找到匹配“${esc(view.q)}”的拼豆搭子。<br>试试对方的用户名、昵称，或者直接输入数字用户 ID。</p></div>`}
    </div>`;
  };

  const friendCard = (f) => {
    const u = f.user;
    return `<article class="friend-card" data-user-id="${u.id}">
      <div class="fc-top">
        <a class="fc-avatar" href="/u/${u.id}" data-link aria-label="查看 ${esc(u.display_name || u.username)} 的主页">${avatar(u, 'lg')}</a>
        <div class="fc-info">
          <a class="fc-name" href="/u/${u.id}" data-link>${esc(u.display_name || u.username)}</a>
          <div class="fc-meta">
            <span class="fc-username">@${esc(u.username)}</span>
            <button class="ur-id" type="button" data-copy-id="${u.id}" title="点击复制用户唯一 ID">ID ${esc(u.id)} ${icon('copy', 'ico-xs')}</button>
          </div>
        </div>
      </div>
      ${u.bio ? `<p class="fc-bio">${esc(u.bio)}</p>` : `<p class="fc-bio is-empty">这位搭子还没有写简介</p>`}
      <div class="fc-foot">
        <span class="ur-since">${icon('heart', 'ico-xs')} 好友自 ${esc(fmtDate(f.since) || timeAgo(f.since))}</span>
        <div class="fc-actions">
          <a class="btn btn-ink btn-sm" href="/messages?peer=${u.id}" data-link>${icon('chat')} 发消息</a>
          <a class="btn btn-paper btn-sm" href="/u/${u.id}" data-link>主页</a>
          <button class="ur-remove" type="button" data-remove-friend="${u.id}" title="解除好友关系" aria-label="解除与 ${esc(u.display_name || u.username)} 的好友关系">${icon('trash')}</button>
        </div>
      </div>
    </article>`;
  };

  const requestCard = (r) => {
    const u = r.user;
    const pic = avatar(u, 'md');
    return `<article class="req-card" data-user-id="${u.id}">
      <div class="req-head">
        <a class="req-avatar" href="/u/${u.id}" data-link aria-label="查看 ${esc(u.display_name || u.username)} 的主页">${pic}</a>
        <div class="req-info">
          <a class="fc-name" href="/u/${u.id}" data-link>${esc(u.display_name || u.username)}</a>
          <span class="req-sub">@${esc(u.username)} · ID ${esc(u.id)} · ${esc(timeAgo(r.created_at))} 发来申请</span>
        </div>
      </div>
      ${r.message ? `<p class="req-msg">${icon('chat', 'ico-xs')}<span>${esc(r.message)}</span></p>` : ''}
      <div class="req-actions">
        <button class="btn btn-ink btn-sm" type="button" data-accept-friend="${u.id}">${icon('check')} 接受申请</button>
        <button class="btn btn-paper btn-sm" type="button" data-reject-friend="${u.id}">忽略</button>
      </div>
    </article>`;
  };

  const outgoingRow = (r) => {
    const u = r.user;
    return `<div class="out-row" data-user-id="${u.id}">
      <a class="out-avatar" href="/u/${u.id}" data-link aria-label="查看 ${esc(u.display_name || u.username)} 的主页">${avatar(u, 'sm')}</a>
      <div class="out-info">
        <a class="fc-name" href="/u/${u.id}" data-link>${esc(u.display_name || u.username)}</a>
        <span class="out-sub">@${esc(u.username)} · ${esc(timeAgo(r.created_at))} 发出${r.message ? ` · 留言：${esc(r.message)}` : ''}</span>
      </div>
      <span class="ur-state is-pending">${icon('clock')} 等待通过</span>
    </div>`;
  };

  const renderBody = () => {
    const inCount = view.incoming.length;
    const outCount = view.outgoing.length;
    host.innerHTML = `
      <section class="social-hero friends-hero">
        <div class="sh-text">
          <span class="hand-tag">BEAD FRIENDS</span>
          <h1>拼豆路上，有人一起才好玩</h1>
          <p>输入对方的用户名、昵称，或者 <b>用户唯一 ID</b>（一串数字），就能找到 TA 并发送好友申请。通过后可以私聊，还能一键分享豆仓和图纸。</p>
          <form class="social-search" data-search-form role="search">
            <span class="ss-ico">${icon('search')}</span>
            <input type="search" data-search-input maxlength="32" placeholder="搜索唯一 ID / 用户名 / 昵称" value="${esc(view.q)}" autocomplete="off" aria-label="搜索用户">
            <button class="btn btn-ink" type="submit">${icon('search')} 找搭子</button>
          </form>
        </div>
        <div class="friends-stats" aria-label="好友概况">
          <a class="fs-tile is-friends" href="#friends-list" data-friend-scroll="list"><b>${view.friends.length}</b><span>${icon('users')} 好友</span></a>
          <a class="fs-tile is-incoming${inCount ? ' is-hot' : ''}" href="#friend-requests" data-friend-scroll="requests"><b>${inCount}</b><span>${icon('bell')} 待处理申请</span></a>
          <a class="fs-tile is-outgoing" href="#friend-outgoing" data-friend-scroll="outgoing"><b>${outCount}</b><span>${icon('send')} 我发出的</span></a>
        </div>
      </section>

      <section class="social-results" data-search-results hidden></section>

      <div class="friends-layout">
        <section class="sc-card friends-main-card" id="friends-list">
          <div class="sc-head">
            <h2>${icon('users')} 我的好友 <span class="sc-count">${view.friends.length}</span></h2>
            <a class="btn btn-paper btn-sm" href="/messages" data-link>${icon('chat')} 去私聊</a>
          </div>
          ${view.friends.length
            ? `<div class="friend-grid">${view.friends.map(friendCard).join('')}</div>`
            : `<div class="sc-empty">${icon('users')}<p>还没有好友。<br>在上面的搜索框输入对方的用户名或唯一 ID，先加一位拼豆搭子吧。</p><button class="btn btn-ink btn-sm" type="button" data-focus-search>${icon('search')} 去搜索</button></div>`}
        </section>

        <aside class="friends-side">
          <section class="sc-card requests-card" id="friend-requests">
            <div class="sc-head">
              <h2>${icon('bell')} 好友申请 ${inCount ? `<span class="sc-count is-hot">${inCount}</span>` : ''}</h2>
              ${inCount ? `<span class="sc-head-note">对方在等你的回应</span>` : ''}
            </div>
            ${inCount
              ? `<div class="req-list">${view.incoming.map(requestCard).join('')}</div>`
              : `<div class="sc-empty sc-empty-sm">${icon('check')}<p>暂时没有新的好友申请，清净得很。</p></div>`}
          </section>

          <section class="sc-card outgoing-card" id="friend-outgoing">
            <div class="sc-head">
              <h2>${icon('send')} 我发出的申请 <span class="sc-count">${outCount}</span></h2>
            </div>
            ${outCount
              ? `<div class="out-list">${view.outgoing.map(outgoingRow).join('')}</div>`
              : `<div class="sc-empty sc-empty-sm">${icon('send')}<p>没有等待通过的申请。</p></div>`}
          </section>

          <p class="social-foot-note">${icon('shield')} 好友需要对方同意；不想再收到某人的申请或消息，可以随时解除好友关系。</p>
        </aside>
      </div>`;

    renderResults();
  };

  const load = async (opts = {}) => {
    try {
      const res = await api('/friends');
      if (disposed) return;
      view.friends = res.friends || [];
      view.incoming = res.incoming || [];
      view.outgoing = res.outgoing || [];
      keep(view.friends);
      keep(view.incoming);
      keep(view.outgoing);
      view.loading = false;
      renderBody();
      if (view.q) runSearch(view.q, true);
      refreshSocial({ silent: true });
    } catch (err) {
      if (disposed) return;
      view.loading = false;
      view.error = err?.message || '好友列表加载失败';
      host.innerHTML = `<div class="social-gate">${emptyState({
        iconName: 'alert',
        title: '好友名册翻不开',
        text: view.error,
        action: `<button class="btn btn-ink" type="button" data-reload>${icon('refresh')} 重新加载</button>`,
      })}</div>`;
      host.querySelector('[data-reload]')?.addEventListener('click', () => load());
    }
  };

  let searchTimer = null;
  const runSearch = async (q, silentLoading = false) => {
    const query = (q || '').trim();
    view.q = query;
    if (!query) {
      view.results = null;
      view.searched = false;
      view.searching = false;
      renderResults();
      return;
    }
    view.searched = true;
    view.searching = !silentLoading;
    if (!silentLoading) renderResults();
    try {
      const res = await api(`/users/search?q=${encodeURIComponent(query)}`);
      if (disposed) return;
      view.results = Array.isArray(res.items) ? res.items : [];
      keep(view.results);
      view.searching = false;
      renderResults();
    } catch (err) {
      if (disposed) return;
      view.searching = false;
      view.results = [];
      renderResults();
      toast(err?.message || '搜索失败，请稍后再试', 'error');
    }
  };

  host.addEventListener('submit', (e) => {
    const form = e.target.closest('[data-search-form]');
    if (!form) return;
    e.preventDefault();
    const input = form.querySelector('[data-search-input]');
    if (searchTimer) clearTimeout(searchTimer);
    runSearch(input?.value || '');
  });

  host.addEventListener('input', (e) => {
    const input = e.target.closest('[data-search-input]');
    if (!input) return;
    view.q = input.value;
    if (searchTimer) clearTimeout(searchTimer);
    if (!input.value.trim()) {
      view.searched = false;
      view.results = null;
      renderResults();
      return;
    }
    searchTimer = setTimeout(() => runSearch(input.value), 420);
  });

  host.addEventListener('click', async (e) => {
    const scrollBtn = e.target.closest('[data-friend-scroll]');
    if (scrollBtn) {
      e.preventDefault();
      const target = host.querySelector(scrollBtn.getAttribute('href'));
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    const copyId = e.target.closest('[data-copy-id]');
    if (copyId) {
      const id = copyId.dataset.copyId;
      try {
        await navigator.clipboard.writeText(id);
        toast(`用户唯一 ID ${id} 已复制`, 'success', 1600);
      } catch (err) {
        toast(`用户唯一 ID 是 ${id}`, 'info', 2400);
      }
      return;
    }
    const addBtn = e.target.closest('[data-add-friend]');
    if (addBtn) {
      const u = findUser(users, addBtn.dataset.addFriend);
      if (u) openAddFriendModal(u, () => load());
      return;
    }
    const focusBtn = e.target.closest('[data-focus-search]');
    if (focusBtn) {
      const input = host.querySelector('[data-search-input]');
      input?.focus();
      input?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    const clearBtn = e.target.closest('[data-clear-search]');
    if (clearBtn) {
      view.q = '';
      view.results = null;
      view.searched = false;
      const input = host.querySelector('[data-search-input]');
      if (input) input.value = '';
      renderResults();
      return;
    }
    const acceptBtn = e.target.closest('[data-accept-friend]');
    if (acceptBtn) {
      acceptBtn.disabled = true;
      try {
        const res = await api(`/friends/${acceptBtn.dataset.acceptFriend}/accept`, { method: 'POST' });
        toast(res.status === 'friends' ? '你们已经是好友啦，去打个招呼吧' : '已接受好友申请', 'success');
        await refreshSocial({ silent: true });
        load();
      } catch (err) {
        toast(err?.message || '操作失败，请重试', 'error');
        acceptBtn.disabled = false;
      }
      return;
    }
    const rejectBtn = e.target.closest('[data-reject-friend]');
    if (rejectBtn) {
      rejectBtn.disabled = true;
      try {
        await api(`/friends/${rejectBtn.dataset.rejectFriend}/reject`, { method: 'POST' });
        toast('已忽略这条好友申请', 'info');
        await refreshSocial({ silent: true });
        load();
      } catch (err) {
        toast(err?.message || '操作失败，请重试', 'error');
        rejectBtn.disabled = false;
      }
      return;
    }
    const removeBtn = e.target.closest('[data-remove-friend]');
    if (removeBtn) {
      const u = findUser(users, removeBtn.dataset.removeFriend) || {};
      openModal({
        className: 'modal-small',
        content: `<div class="confirm-box">
          <div class="confirm-icon is-danger">${icon('users')}</div>
          <h3>解除与 ${esc(u.display_name || '这位搭子')} 的好友关系？</h3>
          <p>解除后对方会从你的好友列表里消失，你们将不能再私聊；以后仍然可以重新发送好友申请。</p>
          <div class="confirm-actions">
            <button class="btn btn-paper" type="button" data-cancel>再想想</button>
            <button class="btn btn-danger" type="button" data-ok>解除好友</button>
          </div>
        </div>`,
        onMount(body, m) {
          body.querySelector('[data-cancel]').addEventListener('click', () => m.close());
          body.querySelector('[data-ok]').addEventListener('click', async () => {
            const ok = body.querySelector('[data-ok]');
            ok.disabled = true;
            try {
              await api(`/friends/${removeBtn.dataset.removeFriend}`, { method: 'DELETE' });
              toast('已解除好友关系', 'info');
              m.close();
              await refreshSocial({ silent: true });
              load();
            } catch (err) {
              toast(err?.message || '操作失败，请重试', 'error');
              ok.disabled = false;
            }
          });
        },
      });
    }
  });

  await load();
}

/* ------------------------------------------------------------------ */
/* 私聊页                                                               */
/* ------------------------------------------------------------------ */

function previewOf(last) {
  if (!last) return '还没有聊过天，打个招呼吧～';
  if (last.kind === 'share_pattern') return '[图纸] ' + (last.body || '分享了一张图纸').replace(/^分享了?图纸?/, '');
  if (last.kind === 'share_warehouse') return '[豆仓] ' + (last.body || '分享了豆仓');
  if (last.kind === 'system') return last.body || '';
  return last.body || '';
}

function sharePatternCardHtml(p) {
  const openable = p.visibility === 'public' || !!p.room_token;
  const link = p.room_token ? `/studio/${p.id}?room=${encodeURIComponent(p.room_token)}` : `/pattern/${p.id}`;
  const cta = p.room_token ? '进入画室一起拼' : '查看图纸';
  return `<div class="dm-card">
    <a class="dm-card-cover" href="${link}" data-link aria-label="打开《${esc(p.title)}》"><img src="${esc(p.cover)}" alt="${esc(p.title)} 封面" loading="lazy"></a>
    <div class="dm-card-body">
      <span class="dm-card-tag">${icon('image')} 分享图纸</span>
      <b class="dm-card-title">《${esc(p.title)}》</b>
      <small>${Number(p.width) || 0}×${Number(p.height) || 0} 格 · ${fmtNum(p.beads)} 颗豆 · ${Number(p.colors_count) || 0} 色</small>
      <div class="dm-card-foot">
        <span class="dm-card-vis">${p.visibility === 'public' ? `${icon('globe')} 广场可见` : `${icon('lock')} 私密分享`}</span>
        ${openable
          ? `<a class="btn btn-ink btn-sm" href="${link}" data-link>${icon(p.room_token ? 'sparkles' : 'eye')} ${cta}</a>`
          : `<span class="dm-card-note">主人暂未开放协作，暂时打不开</span>`}
      </div>
    </div>
  </div>`;
}

function shareWarehouseCardHtml(w) {
  const u = w.user || {};
  const patterns = Array.isArray(w.patterns) ? w.patterns : [];
  return `<div class="dm-card dm-card-wh">
    <div class="dm-wh-head">
      ${avatar(u, 'md')}
      <div class="dm-wh-text">
        <span class="dm-card-tag">${icon('gift')} 分享豆仓</span>
        <b class="dm-card-title">${esc(u.display_name || '拼豆搭子')} 的豆仓</b>
        <small>公开了 ${fmtNum(w.public_count)} 张图纸${patterns.length ? `，展示了最近 ${patterns.length} 张` : ''}</small>
      </div>
    </div>
    ${patterns.length
      ? `<div class="dm-wh-covers">${patterns
          .map((x) => `<a class="dm-wh-item" href="/pattern/${x.id}" data-link title="${esc(x.title)}">
            <img src="${esc(x.cover)}" alt="${esc(x.title)} 封面" loading="lazy">
            <span>${esc(x.title)}</span>
          </a>`)
          .join('')}</div>`
      : `<p class="dm-wh-empty">${icon('folder')} TA 还没有公开的图纸，去主页逛逛吧～</p>`}
    <div class="dm-card-foot">
      <span class="dm-card-vis">${icon('folder')} 豆仓主页</span>
      <a class="btn btn-ink btn-sm" href="/u/${u.id}" data-link>${icon('arrowRight')} 逛逛 TA 的豆仓</a>
    </div>
  </div>`;
}

/** 选一张我的图纸分享给好友（未指定好友时先选好友） */
function openPatternPicker(patterns, onPick) {
  let selected = patterns[0]?.id || 0;
  openModal({
    className: 'modal-pick',
    content: `<div class="pick-panel">
      <span class="hand-tag">SHARE A PATTERN</span>
      <h3>${icon('image')} 选一张图纸分享</h3>
      <p class="pick-sub">只能在私聊里分享自己的图纸。对方点开分享卡片就能查看，开放了协作的图纸还能直接进画室一起拼。</p>
      ${patterns.length
        ? `<div class="pick-grid" data-pick-grid>
            ${patterns
              .map((p) => `<button type="button" class="pick-item ${Number(p.id) === Number(selected) ? 'is-active' : ''}" data-pick-id="${p.id}">
                <span class="pick-cover"><img src="${esc(p.cover)}" alt="${esc(p.title)} 封面" loading="lazy"></span>
                <b>${esc(p.title)}</b>
                <small>${p.width}×${p.height} · ${p.visibility === 'public' ? '广场可见' : '私密'}${p.collab_enabled ? ' · 可协作' : ''}</small>
              </button>`)
              .join('')}
          </div>
          <div class="modal-actions">
            <button class="btn btn-paper" type="button" data-cancel>取消</button>
            <button class="btn btn-ink" type="button" data-pick-go>${icon('send')} 分享这张图纸</button>
          </div>`
        : `<div class="sc-empty">${icon('image')}<p>你的豆仓里还没有图纸。<br>先去做一张，或者把喜欢的图纸复刻回来再分享吧。</p></div>
           <div class="modal-actions"><button class="btn btn-paper" type="button" data-cancel>知道了</button><a class="btn btn-ink" href="/create" data-link data-pick-close>${icon('sparkles')} 去做图纸</a></div>`}
    </div>`,
    onMount(body, m) {
      body.querySelector('[data-cancel]')?.addEventListener('click', () => m.close());
      body.querySelector('[data-pick-close]')?.addEventListener('click', () => m.close());
      const grid = body.querySelector('[data-pick-grid]');
      if (!grid) return;
      grid.addEventListener('click', (e) => {
        const item = e.target.closest('[data-pick-id]');
        if (!item) return;
        selected = Number(item.dataset.pickId);
        grid.querySelectorAll('.pick-item').forEach((el) => el.classList.toggle('is-active', el === item));
      });
      body.querySelector('[data-pick-go]')?.addEventListener('click', () => {
        if (!selected) return;
        m.close();
        onPick(selected);
      });
    },
  });
}

export async function renderMessages(root, ctx, query) {
  const host = shell(root, ctx, 'messages', '私聊');
  if (!state.user) {
    loginGate(host, '登录后才能查看私聊', '成为好友后可以在这里聊天，并一键分享豆仓或图纸。', () => renderMessages(root, ctx, query));
    return;
  }

  const dm = {
    convs: [],
    peerId: Number(query?.get('peer')) || 0,
    peer: null,
    relation: 'friends',
    messages: [],
    lastId: 0,
    loaded: false,
    loading: false,
    error: '',
    sending: false,
    pollTimer: null,
    disposed: false,
    rev: 0,
  };

  host.innerHTML = `<div class="dm-shell">
    <aside class="dm-side">
      <div class="dm-side-head">
        <h2>${icon('chat')} 私聊</h2>
        <button class="icon-btn" type="button" data-dm-refresh title="刷新会话" aria-label="刷新会话">${icon('refresh')}</button>
      </div>
      <div class="dm-convs" data-dm-convs>${spinner('正在收信…')}</div>
      <div class="dm-side-foot"><a class="btn btn-paper btn-sm btn-block" href="/friends" data-link>${icon('users')} 好友与申请</a></div>
    </aside>
    <section class="dm-chat" data-dm-chat></section>
  </div>`;

  const convsHost = host.querySelector('[data-dm-convs]');
  const chatHost = host.querySelector('[data-dm-chat]');
  ctx?.setCleanup?.(() => {
    dm.disposed = true;
    if (dm.pollTimer) clearInterval(dm.pollTimer);
    dm.pollTimer = null;
  });

  const convByPeer = (id) => dm.convs.find((c) => Number(c.user?.id) === Number(id));

  let convSig = '';

  const convsSignature = () =>
    dm.convs
      .map((c) => `${c.user?.id}:${Number(c.unread) || 0}:${c.last?.id || 0}:${c.last?.body || ''}:${c.last?.kind || ''}`)
      .join('|');

  const renderConvs = () => {
    if (!convsHost) return;
    convSig = convsSignature();
    if (!dm.convs.length) {
      convsHost.innerHTML = `<div class="dm-convs-empty">${icon('chat')}<p>还没有好友会话。<br>先加一位拼豆搭子吧。</p><a class="btn btn-ink btn-sm" href="/friends" data-link>${icon('userPlus')} 去加好友</a></div>`;
      return;
    }
    convsHost.innerHTML = dm.convs
      .map((c) => {
        const u = c.user || {};
        const last = c.last;
        const active = Number(u.id) === Number(dm.peerId);
        const time = last ? timeAgo(last.created_at) : '';
        const unread = Number(c.unread) || 0;
        return `<button type="button" class="dm-conv ${active ? 'is-active' : ''}" data-peer="${u.id}">
          <span class="dm-conv-avatar">${avatar(u, 'md')}${unread ? `<i class="dm-conv-dot">${unread > 99 ? '99+' : unread}</i>` : ''}</span>
          <span class="dm-conv-main">
            <span class="dm-conv-top"><b>${esc(u.display_name || u.username)}</b><time>${esc(time)}</time></span>
            <span class="dm-conv-preview">${esc(previewOf(last))}</span>
          </span>
        </button>`;
      })
      .join('');
  };

  const scrollMsgsToBottom = () => {
    const list = chatHost.querySelector('[data-dm-msgs]');
    if (list) list.scrollTop = list.scrollHeight;
  };

  const renderChat = () => {
    if (!dm.peerId) {
      chatHost.innerHTML = `<div class="dm-blank">${emptyState({
        iconName: 'chat',
        title: '选一位好友开始聊天吧',
        text: '左边是已添加的好友，点一下就能打开对话。还没有好友的话，先去搜索对方的唯一 ID 加一位搭子。',
        action: `<a class="btn btn-ink" href="/friends" data-link>${icon('userPlus')} 去好友页</a>`,
      })}</div>`;
      return;
    }
    const peer = dm.peer || convByPeer(dm.peerId)?.user || { id: dm.peerId, display_name: '拼豆搭子', username: 'friend' };
    const head = `<div class="dm-chat-head">
      <a class="dm-peer" href="/u/${peer.id}" data-link>
        ${avatar(peer, 'md')}
        <span class="dm-peer-text"><b>${esc(peer.display_name || peer.username)}</b><small>@${esc(peer.username || '')} · ID ${esc(peer.id)}</small></span>
      </a>
      <div class="dm-chat-actions">
        <a class="btn btn-paper btn-sm" href="/u/${peer.id}" data-link>${icon('eye')} 主页</a>
      </div>
    </div>`;

    if (dm.error) {
      chatHost.innerHTML = `${head}<div class="dm-blank">${emptyState({
        iconName: 'lock',
        title: '暂时打不开这段对话',
        text: dm.error,
        action: `<a class="btn btn-ink" href="/friends" data-link>${icon('users')} 回好友页</a>`,
      })}</div>`;
      return;
    }

    const rows = dm.messages
      .map((m) => {
        if (m.kind === 'system') {
          return `<div class="dm-row is-sys" data-mid="${m.id}"><span class="dm-sys-bubble">${icon('sparkles')} ${esc(m.body)}</span></div>`;
        }
        const mine = !!m.mine;
        const who = mine ? (state.user || {}) : peer;
        let inner = '';
        if (m.kind === 'share_pattern' && m.meta && m.meta.pattern) inner = sharePatternCardHtml(m.meta.pattern);
        else if (m.kind === 'share_warehouse' && m.meta && m.meta.warehouse) inner = shareWarehouseCardHtml(m.meta.warehouse);
        else inner = `<div class="dm-bubble">${esc(m.body)}</div>`;
        return `<div class="dm-row ${mine ? 'is-mine' : 'is-peer'} ${m.kind !== 'text' ? 'is-share' : ''}" data-mid="${m.id}">
          ${avatar(who, 'sm')}
          <div class="dm-body">${inner}<time class="dm-time">${esc(clockTime(m.created_at))}</time></div>
        </div>`;
      })
      .join('');

    chatHost.innerHTML = `${head}
      <div class="dm-msgs" data-dm-msgs>
        ${dm.loading && !dm.loaded ? spinner('正在翻聊天记录…') : rows || `<div class="dm-msgs-empty">${icon('sparkles')}<p>你们已经是好友了，发一句「嗨」开始聊天吧。</p></div>`}
      </div>
      <form class="dm-composer" data-dm-form>
        <div class="dm-share-wrap">
          <button class="icon-btn" type="button" data-dm-share-toggle title="分享豆仓或图纸" aria-label="分享豆仓或图纸" aria-haspopup="true" aria-expanded="false">${icon('gift')}</button>
          <div class="dm-share-menu" data-dm-share-menu hidden>
            <button type="button" data-share-warehouse>${icon('folder')} 分享我的豆仓</button>
            <button type="button" data-share-pattern>${icon('image')} 分享一张图纸…</button>
          </div>
        </div>
        <textarea data-dm-input rows="1" maxlength="800" placeholder="输入消息，Enter 发送，Shift + Enter 换行…" aria-label="输入消息"></textarea>
        <button class="btn btn-ink" type="submit">${icon('send')} 发送</button>
      </form>`;

    const input = chatHost.querySelector('[data-dm-input]');
    const form = chatHost.querySelector('[data-dm-form]');
    const menu = chatHost.querySelector('[data-dm-share-menu]');
    const toggle = chatHost.querySelector('[data-dm-share-toggle]');

    if (toggle && menu) {
      toggle.addEventListener('click', (e) => {
        e.stopPropagation();
        const willOpen = menu.hidden;
        menu.hidden = !willOpen;
        toggle.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      });
    }

    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      await sendText();
    });

    input?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        sendText();
      }
    });
    input?.addEventListener('input', () => {
      input.style.height = 'auto';
      input.style.height = Math.min(140, input.scrollHeight) + 'px';
    });

    chatHost.querySelector('[data-share-warehouse]')?.addEventListener('click', () => {
      menu.hidden = true;
      doShare({ kind: 'warehouse' });
    });
    chatHost.querySelector('[data-share-pattern]')?.addEventListener('click', async () => {
      menu.hidden = true;
      try {
        const res = await api('/patterns');
        const items = Array.isArray(res.items) ? res.items : [];
        openPatternPicker(items, (patternId) => doShare({ kind: 'pattern', pattern_id: patternId }));
      } catch (err) {
        toast(err?.message || '图纸列表加载失败', 'error');
      }
    });

    if (dm.loaded) requestAnimationFrame(scrollMsgsToBottom);
  };

  const redrawChat = (opts = {}) => {
    const prev = chatHost.querySelector('[data-dm-input]');
    const draft = prev ? prev.value : '';
    const wasFocused = !!prev && document.activeElement === prev;
    renderChat();
    const next = chatHost.querySelector('[data-dm-input]');
    if (next && opts.keepDraft && draft) {
      next.value = draft;
      next.style.height = 'auto';
      next.style.height = Math.min(140, next.scrollHeight) + 'px';
    }
    if (next && (wasFocused || opts.focus)) next.focus();
  };

  // 点空白处收起“分享”小菜单（只绑定一次，避免轮询重绘时重复叠加）
  const onDocClickCloseMenu = (ev) => {
    if (dm.disposed) return;
    const menuEl = chatHost.querySelector('[data-dm-share-menu]');
    if (!menuEl || menuEl.hidden) return;
    if (ev.target && ev.target.closest && ev.target.closest('.dm-share-wrap')) return;
    menuEl.hidden = true;
    chatHost.querySelector('[data-dm-share-toggle]')?.setAttribute('aria-expanded', 'false');
  };
  document.addEventListener('click', onDocClickCloseMenu, true);

  const sendText = async () => {
    if (dm.sending || !dm.peerId) return;
    const input = chatHost.querySelector('[data-dm-input]');
    const body = (input?.value || '').trim();
    if (!body) return;
    if (body.length > 800) {
      toast('单条消息最多 800 字，分几条发吧', 'info');
      return;
    }
    dm.sending = true;
    const btn = chatHost.querySelector('.dm-composer button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      const res = await api(`/messages/${dm.peerId}`, { method: 'POST', body: { body } });
      if (res.message && !dm.messages.some((m) => m.id === res.message.id)) {
        dm.messages.push(res.message);
        if (res.message.id > dm.lastId) dm.lastId = res.message.id;
      }
      redrawChat({ focus: true });
      requestAnimationFrame(scrollMsgsToBottom);
      loadConvs(true);
    } catch (err) {
      toast(err?.message || '消息没发出去，再试一次吧', 'error');
      if (btn) btn.disabled = false;
    } finally {
      dm.sending = false;
    }
  };

  const doShare = async (payload) => {
    if (!dm.peerId || dm.sending) return;
    dm.sending = true;
    try {
      const res = await api(`/messages/${dm.peerId}/share`, { method: 'POST', body: payload });
      if (res.message && !dm.messages.some((m) => m.id === res.message.id)) {
        dm.messages.push(res.message);
        if (res.message.id > dm.lastId) dm.lastId = res.message.id;
      }
      toast(payload.kind === 'warehouse' ? '已经把豆仓分享给好友啦' : '已经把图纸分享给好友啦', 'success');
      redrawChat({ keepDraft: true });
      requestAnimationFrame(scrollMsgsToBottom);
      loadConvs(true);
    } catch (err) {
      toast(err?.message || '分享没有成功，请再试一次', 'error');
    } finally {
      dm.sending = false;
    }
  };

  const loadConvs = async (render = true) => {
    try {
      const res = await api('/messages/conversations');
      if (dm.disposed) return;
      dm.convs = Array.isArray(res.items) ? res.items : [];
      if (!render) return;
      const hasList = !!convsHost.querySelector('.dm-conv');
      if (convsSignature() !== convSig || !hasList) renderConvs();
      else convsHost.querySelectorAll('.dm-conv').forEach((el) => el.classList.toggle('is-active', Number(el.dataset.peer) === Number(dm.peerId)));
    } catch (err) {
      if (dm.disposed) return;
      if (render && !convsHost.querySelector('.dm-conv')) {
        convsHost.innerHTML = `<div class="dm-convs-empty">${icon('alert')}<p>${esc(err?.message || '会话列表加载失败')}</p><button class="btn btn-paper btn-sm" type="button" data-dm-retry>${icon('refresh')} 重试</button></div>`;
      }
    }
  };

  const loadMessages = async (reset = false) => {
    if (!dm.peerId || dm.loading || dm.disposed) return;
    dm.loading = true;
    const rev = dm.rev;
    const atPeer = dm.peerId;
    try {
      const qs = reset ? '' : `?after=${encodeURIComponent(dm.lastId)}`;
      const res = await api(`/messages/${dm.peerId}${qs}`);
      if (dm.disposed || rev !== dm.rev || atPeer !== dm.peerId) return;
      dm.peer = res.peer || dm.peer;
      dm.relation = res.relation || dm.relation;
      dm.error = '';
      const list = Array.isArray(res.messages) ? res.messages : [];
      let added = 0;
      if (reset) {
        dm.messages = list;
        dm.loaded = true;
      } else {
        list.forEach((m) => {
          if (!dm.messages.some((x) => x.id === m.id)) {
            dm.messages.push(m);
            added++;
          }
        });
      }
      dm.messages.forEach((m) => {
        if (m.id > dm.lastId) dm.lastId = m.id;
      });
      const c = convByPeer(dm.peerId);
      const hadUnread = !!c && (Number(c.unread) || 0) > 0;
      if (c) c.unread = 0;
      if (reset || added > 0) {
        const listEl = chatHost.querySelector('[data-dm-msgs]');
        const nearBottom = listEl ? listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 160 : true;
        redrawChat({ keepDraft: !reset });
        if (reset || nearBottom) requestAnimationFrame(scrollMsgsToBottom);
        if (reset) renderConvs();
        if (added > 0) {
          loadConvs(true);
          refreshSocial({ silent: true });
        }
      } else if (hadUnread) {
        renderConvs();
        refreshSocial({ silent: true });
      }
    } catch (err) {
      if (dm.disposed || rev !== dm.rev) return;
      if (reset) {
        dm.error = err?.message || '这段对话暂时打不开';
        dm.loaded = true;
        dm.messages = [];
        renderChat();
      }
    } finally {
      dm.loading = false;
    }
  };

  const openPeer = async (peerId) => {
    const pid = Number(peerId) || 0;
    if (pid === dm.peerId && dm.loaded && !dm.error) return;
    dm.peerId = pid;
    dm.rev++;
    dm.peer = convByPeer(pid)?.user || null;
    dm.messages = [];
    dm.lastId = 0;
    dm.loaded = false;
    dm.error = '';
    if (pid) {
      try {
        history.replaceState({}, '', `/messages?peer=${pid}`);
      } catch (err) {
        /* 忽略 */
      }
    }
    renderConvs();
    renderChat();
    if (pid) {
      await loadMessages(true);
      refreshSocial({ silent: true });
    }
  };

  convsHost.addEventListener('click', async (e) => {
    if (e.target.closest('[data-dm-retry]')) {
      await loadConvs(true);
      return;
    }
    const btn = e.target.closest('[data-peer]');
    if (!btn) return;
    openPeer(btn.dataset.peer);
  });

  host.querySelector('[data-dm-refresh]')?.addEventListener('click', async () => {
    await loadConvs(true);
    if (dm.peerId) await loadMessages(true);
    toast('会话已经刷新', 'success', 1400);
  });

  await loadConvs(true);
  if (dm.peerId) {
    await openPeer(dm.peerId);
  } else if (dm.convs.length) {
    await openPeer(dm.convs[0].user.id);
  } else {
    renderChat();
  }

  // 轮询新消息与新会话（只重绘真正有变化的部分，不打断输入）
  dm.pollTimer = setInterval(async () => {
    if (dm.disposed || document.hidden) return;
    if (dm.peerId) await loadMessages(false);
    await loadConvs(true);
  }, 2800);

  // 页面重新可见时立刻刷新一次
  document.addEventListener(
    'visibilitychange',
    () => {
      if (dm.disposed || document.hidden) return;
      if (dm.peerId) loadMessages(false);
    },
    { passive: true }
  );
}

/* ------------------------------------------------------------------ */
/* 分享给好友（供图纸详情等页面调用）                                     */
/* ------------------------------------------------------------------ */

export async function openShareToFriendModal(pattern) {
  if (!state.user) {
    await new Promise((resolve) => {
      authModal({ mode: 'login', message: '登录后才能把图纸或豆仓分享给好友哦', onSuccess: () => resolve(true), onClose: () => resolve(false) });
    });
    if (!state.user) return;
  }
  let friends = [];
  try {
    const res = await api('/friends');
    friends = res.friends || [];
  } catch (err) {
    toast(err?.message || '好友列表加载失败', 'error');
    return;
  }
  let selected = friends[0]?.user?.id || 0;
  const title = pattern ? `分享图纸《${pattern.title}》` : '分享我的豆仓';
  openModal({
    className: 'modal-pick',
    content: `<div class="pick-panel">
      <span class="hand-tag">SHARE TO FRIEND</span>
      <h3>${icon('send')} ${esc(title)}</h3>
      <p class="pick-sub">选一位好友，TA 会在私聊里收到分享卡片，同时收到一条未读消息通知。</p>
      ${friends.length
        ? `<div class="pick-friends" data-pick-friends>
            ${friends
              .map((f) => `<button type="button" class="pick-friend ${Number(f.user.id) === Number(selected) ? 'is-active' : ''}" data-pick-friend="${f.user.id}">
                ${avatar(f.user, 'md')}
                <span><b>${esc(f.user.display_name || f.user.username)}</b><small>@${esc(f.user.username)}</small></span>
              </button>`)
              .join('')}
          </div>
          <div class="modal-actions">
            <button class="btn btn-paper" type="button" data-cancel>取消</button>
            <button class="btn btn-ink" type="button" data-pick-send>${icon('send')} 一键分享</button>
          </div>`
        : `<div class="sc-empty">${icon('users')}<p>你还没有好友可以分享。<br>先搜索对方的唯一 ID 加一位拼豆搭子吧。</p></div>
           <div class="modal-actions"><button class="btn btn-paper" type="button" data-cancel>取消</button><a class="btn btn-ink" href="/friends" data-link data-pick-close>${icon('userPlus')} 去加好友</a></div>`}
    </div>`,
    onMount(body, m) {
      body.querySelector('[data-cancel]')?.addEventListener('click', () => m.close());
      body.querySelector('[data-pick-close]')?.addEventListener('click', () => m.close());
      const list = body.querySelector('[data-pick-friends]');
      list?.addEventListener('click', (e) => {
        const item = e.target.closest('[data-pick-friend]');
        if (!item) return;
        selected = Number(item.dataset.pickFriend);
        list.querySelectorAll('.pick-friend').forEach((el) => el.classList.toggle('is-active', el === item));
      });
      body.querySelector('[data-pick-send]')?.addEventListener('click', async () => {
        if (!selected) return;
        const btn = body.querySelector('[data-pick-send]');
        btn.disabled = true;
        try {
          const payload = pattern ? { kind: 'pattern', pattern_id: Number(pattern.id) } : { kind: 'warehouse' };
          await api(`/messages/${selected}/share`, { method: 'POST', body: payload });
          toast('已经分享到私聊啦，去消息里看看吧', 'success');
          m.close();
          window.dispatchEvent(new CustomEvent('pindou:social'));
        } catch (err) {
          toast(err?.message || '分享失败，请重试', 'error');
          btn.disabled = false;
        }
      });
    },
  });
}

/* ------------------------------------------------------------------ */
/* 用户主页                                                             */
/* ------------------------------------------------------------------ */

export async function renderUserPage(root, ctx, rawId) {
  const id = Number(rawId);
  const host = shell(root, ctx, 'user', '拼豆搭子');
  if (!state.user) {
    loginGate(host, '登录后查看拼豆搭子的主页', '登录后可以看到对方的公开图纸、加好友、发私聊。', () => renderUserPage(root, ctx, rawId));
    return;
  }
  host.innerHTML = spinner('正在打开 TA 的小铺…');

  let profile;
  try {
    profile = await api(`/users/${encodeURIComponent(id)}`);
  } catch (err) {
    host.innerHTML = `<div class="social-gate">${emptyState({
      iconName: 'alert',
      title: '没有找到这位拼豆搭子',
      text: err?.message || '可能账号已停用或不存在。',
      action: `<a class="btn btn-ink" href="/friends" data-link>${icon('users')} 回好友页</a>`,
    })}</div>`;
    return;
  }

  const u = profile.user || {};
  const relation = profile.relation || 'none';
  const stats = profile.stats || {};
  const patterns = Array.isArray(profile.patterns) ? profile.patterns : [];
  ctx?.setTitle?.(`${u.display_name || u.username} 的主页 · 豆纸铺`);

  let actions = '';
  if (relation === 'self') {
    actions = `<a class="btn btn-ink" href="/studio" data-link>${icon('folder')} 我的豆仓</a><span class="up-self">这是你自己的主页</span>`;
  } else if (relation === 'friends') {
    actions = `<a class="btn btn-ink" href="/messages?peer=${u.id}" data-link>${icon('chat')} 发消息</a>
      <button class="btn btn-paper" type="button" data-share-to>${icon('gift')} 分享我的豆仓</button>
      <button class="btn btn-paper" type="button" data-remove-friend="${u.id}">${icon('x')} 解除好友</button>`;
  } else if (relation === 'outgoing') {
    actions = `<button class="btn btn-paper" type="button" disabled>${icon('clock')} 申请已发送，等待通过</button>`;
  } else if (relation === 'incoming') {
    actions = `<button class="btn btn-ink" type="button" data-accept-friend="${u.id}">${icon('check')} 接受好友申请</button>
      <button class="btn btn-paper" type="button" data-reject-friend="${u.id}">忽略</button>`;
  } else {
    actions = `<button class="btn btn-ink" type="button" data-add-friend="${u.id}">${icon('userPlus')} 加为好友</button>`;
  }

  host.innerHTML = `
    <section class="up-card">
      <div class="up-paper">
        <div class="up-avatar">${avatar(u, 'xl')}</div>
        <div class="up-main">
          <span class="hand-tag">BEAD FRIEND PROFILE</span>
          <h1>${esc(u.display_name || u.username)} ${relationBadge(relation)}</h1>
          <div class="up-sub">
            <span class="ur-username">@${esc(u.username)}</span>
            <button class="ur-id" type="button" data-copy-id="${u.id}" title="点击复制用户唯一 ID">ID ${esc(u.id)} ${icon('copy', 'ico-xs')}</button>
            <span class="up-joined">${icon('clock', 'ico-xs')} ${esc(fmtDate(u.created_at))} 加入</span>
          </div>
          <p class="up-bio">${esc(u.bio || '这位拼豆搭子还没有写自我介绍，先看看 TA 的图纸吧。')}</p>
          <div class="up-stats">
            <div><b>${fmtNum(stats.public_patterns)}</b><span>公开图纸</span></div>
            <div><b>${fmtNum(stats.likes)}</b><span>获得的喜欢</span></div>
            <div><b>${fmtNum(stats.forks)}</b><span>被复刻</span></div>
            <div><b>${fmtNum(stats.friends)}</b><span>好友</span></div>
          </div>
          <div class="up-actions" data-up-actions>${actions}</div>
        </div>
      </div>
    </section>
    <section class="up-patterns">
      <div class="sc-head sc-head-plain">
        <h2>${icon('sparkles')} ${relation === 'self' ? '我的公开图纸' : 'TA 的公开图纸'} <span class="sc-count">${patterns.length}</span></h2>
      </div>
      ${patterns.length
        ? `<div class="pattern-grid up-grid" data-up-grid>${patterns.map((p, i) => patternCard(p, i)).join('')}</div>`
        : `<div class="sc-card"><div class="sc-empty">${icon('image')}<p>${relation === 'self' ? '你还没有把图纸发布到创作广场。' : 'TA 还没有公开的图纸，等第一张作品上架吧。'}</p></div></div>`}
    </section>`;

  let likeCleanup = null;
  const grid = host.querySelector('[data-up-grid]');
  if (grid) {
    likeCleanup = bindLikeButtons(grid, patterns);
    ctx?.setCleanup?.(() => {
      if (typeof likeCleanup === 'function') likeCleanup();
    });
  }

  const reload = () => renderUserPage(root, ctx, rawId);

  host.addEventListener('click', async (e) => {
    const copyId = e.target.closest('[data-copy-id]');
    if (copyId) {
      try {
        await navigator.clipboard.writeText(copyId.dataset.copyId);
        toast(`用户唯一 ID ${copyId.dataset.copyId} 已复制`, 'success', 1600);
      } catch (err) {
        toast(`用户唯一 ID 是 ${copyId.dataset.copyId}`, 'info', 2400);
      }
      return;
    }
    if (e.target.closest('[data-add-friend]')) {
      openAddFriendModal(u, reload);
      return;
    }
    if (e.target.closest('[data-accept-friend]')) {
      const btn = e.target.closest('[data-accept-friend]');
      btn.disabled = true;
      try {
        await api(`/friends/${u.id}/accept`, { method: 'POST' });
        toast('你们已经是好友啦，去打个招呼吧', 'success');
        await refreshSocial();
        reload();
      } catch (err) {
        toast(err?.message || '操作失败，请重试', 'error');
        btn.disabled = false;
      }
      return;
    }
    if (e.target.closest('[data-reject-friend]')) {
      const btn = e.target.closest('[data-reject-friend]');
      btn.disabled = true;
      try {
        await api(`/friends/${u.id}/reject`, { method: 'POST' });
        toast('已忽略这条好友申请', 'info');
        await refreshSocial();
        reload();
      } catch (err) {
        toast(err?.message || '操作失败，请重试', 'error');
        btn.disabled = false;
      }
      return;
    }
    if (e.target.closest('[data-remove-friend]')) {
      openModal({
        className: 'modal-small',
        content: `<div class="confirm-box">
          <div class="confirm-icon is-danger">${icon('users')}</div>
          <h3>解除与 ${esc(u.display_name || '这位搭子')} 的好友关系？</h3>
          <p>解除后将不能再私聊，以后仍可重新申请加好友。</p>
          <div class="confirm-actions">
            <button class="btn btn-paper" type="button" data-cancel>再想想</button>
            <button class="btn btn-danger" type="button" data-ok>解除好友</button>
          </div>
        </div>`,
        onMount(body, m) {
          body.querySelector('[data-cancel]').addEventListener('click', () => m.close());
          body.querySelector('[data-ok]').addEventListener('click', async () => {
            const ok = body.querySelector('[data-ok]');
            ok.disabled = true;
            try {
              await api(`/friends/${u.id}`, { method: 'DELETE' });
              toast('已解除好友关系', 'info');
              m.close();
              await refreshSocial();
              reload();
            } catch (err) {
              toast(err?.message || '操作失败，请重试', 'error');
              ok.disabled = false;
            }
          });
        },
      });
      return;
    }
    if (e.target.closest('[data-share-to]')) {
      openShareToFriendModal(null);
    }
  });
}
