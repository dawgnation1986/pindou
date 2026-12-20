/**
 * 豆纸铺 · 管理员后台
 * 运营概览 / 用户管理 / 封禁列表 / 图纸管理 / 发布管理 / 存储空间 / 站点设置 / 操作日志
 * 接口全部走 /api/admin/*，由后端 Auth::requireAdmin() 校验管理员身份。
 */
import { api } from './api.js';
import { state, refreshMe } from './state.js';
import {
  icon, esc, fmtNum, fmtBytes, timeAgo, fmtDate, mountHeader, siteFooter, authModal,
  confirmDialog, toast, openModal, avatar, emptyState, spinner,
} from './ui.js';

const TABS = [
  ['overview', '运营概览', 'compass'],
  ['users', '用户管理', 'users'],
  ['bans', '封禁列表', 'lock'],
  ['patterns', '图纸管理', 'image'],
  ['notices', '发布管理', 'bell'],
  ['storage', '存储空间', 'database'],
  ['settings', '站点设置', 'settings'],
  ['logs', '操作日志', 'list'],
];

const ACTION_META = {
  register: ['新用户注册', 'is-ok'],
  login: ['用户登录', ''],
  'login.fail': ['登录失败', 'is-off'],
  'password.change': ['修改密码', ''],
  'avatar.update': ['更新头像', ''],
  'admin.user.update': ['修改用户', 'is-admin'],
  'admin.user.ban': ['封禁账号', 'is-off'],
  'admin.user.unban': ['解除封禁', 'is-ok'],
  'admin.user.delete': ['删除用户', 'is-off'],
  'admin.notice.create': ['发布公告', 'is-public'],
  'admin.notice.update': ['更新公告', 'is-public'],
  'admin.notice.delete': ['删除公告', 'is-off'],
  'admin.pattern.visibility': ['图纸可见性', 'is-public'],
  'admin.pattern.cheat': ['作弊补全标记', 'is-off'],
  'admin.pattern.delete': ['删除图纸', 'is-off'],
  'admin.settings': ['站点设置', 'is-public'],
  'admin.maintenance': ['存储维护', ''],
  'room.kick': ['请出成员', 'is-off'],
  'room.unban': ['解除成员封禁', 'is-ok'],
  'room.leave': ['主人离开画室', ''],
  'room.return': ['主人回到画室', 'is-ok'],
  'room.freeze': ['冻结画室', ''],
  'room.unfreeze': ['解冻画室', 'is-ok'],
};

const ROLE_OPTIONS = [['admin', '管理员'], ['user', '普通用户']];

function toQuery(obj) {
  const sp = new URLSearchParams();
  Object.entries(obj || {}).forEach(([k, v]) => {
    if (v === '' || v === null || v === undefined) return;
    if (k === 'page' && Number(v) <= 1) return;
    sp.set(k, String(v));
  });
  const s = sp.toString();
  return s ? `?${s}` : '';
}

function fmtDateTime(ts) {
  if (!ts) return '—';
  const d = new Date(Number(ts) * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function badge(text, cls = '', ico = '') {
  return `<span class="adm-badge ${cls}">${ico ? icon(ico) : ''}${esc(text)}</span>`;
}

function pager(res, key) {
  const total = Number(res?.total) || 0;
  const pages = Math.max(1, Number(res?.pages) || 1);
  const page = Number(res?.page) || 1;
  if (pages <= 1) return `<div class="adm-page-foot">共 ${total} 条记录</div>`;
  return `<div class="adm-pager">
    <span class="adm-pager-info">共 ${total} 条记录 · 第 ${page} / ${pages} 页</span>
    <div class="adm-pager-btns">
      <button class="btn btn-paper btn-sm" type="button" data-page-key="${key}" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>${icon('arrowLeft')} 上一页</button>
      <button class="btn btn-paper btn-sm" type="button" data-page-key="${key}" data-page="${page + 1}" ${page >= pages ? 'disabled' : ''}>下一页 ${icon('arrowRight')}</button>
    </div>
  </div>`;
}

/* ------------------------------------------------------------------ */
/* 主入口                                                               */
/* ------------------------------------------------------------------ */

export async function renderAdmin(root, ctx, query) {
  let disposed = false;
  let seq = 0;
  let tab = 'overview';
  let mainEl = null;
  let currentAbort = null;

  const view = { users: null, patterns: null, bans: null, notices: null };
  const stateByTab = {
    users: { q: '', role: '', status: '', sort: '', page: 1 },
    bans: { page: 1 },
    patterns: { q: '', visibility: '', cheat: '', page: 1 },
    logs: { page: 1 },
  };

  const qs = query || new URLSearchParams(location.search);

  const readQuery = () => {
    const wanted = qs.get('tab') || 'overview';
    tab = TABS.some(([k]) => k === wanted) ? wanted : 'overview';
    if (tab === 'users') {
      stateByTab.users = {
        q: qs.get('q') || '',
        role: qs.get('role') || '',
        status: qs.get('status') || '',
        sort: qs.get('sort') || '',
        page: Math.max(1, Number(qs.get('page')) || 1),
      };
    } else if (tab === 'patterns') {
      stateByTab.patterns = {
        q: qs.get('q') || '',
        visibility: qs.get('visibility') || '',
        cheat: qs.get('cheat') || '',
        page: Math.max(1, Number(qs.get('page')) || 1),
      };
    } else if (tab === 'bans') {
      stateByTab.bans = { page: Math.max(1, Number(qs.get('page')) || 1) };
    } else if (tab === 'logs') {
      stateByTab.logs = { page: Math.max(1, Number(qs.get('page')) || 1) };
    }
  };

  const buildUrl = () => {
    const sp = new URLSearchParams();
    sp.set('tab', tab);
    const p = stateByTab[tab];
    if (p) {
      Object.entries(p).forEach(([k, v]) => {
        if (v === '' || v === null || v === undefined) return;
        if (k === 'page' && Number(v) <= 1) return;
        sp.set(k, String(v));
      });
    }
    return `/admin?${sp.toString()}`;
  };

  /* ----------------------------- 门禁页 ----------------------------- */

  const renderGate = () => {
    root.innerHTML = `
      <div class="page admin-page">
        <header id="site-header"></header>
        <main class="container page-main">
          <div class="auth-gate">
            <div class="gate-art" aria-hidden="true">
              <div class="gate-folder">${icon('shield')}</div>
              <span class="gate-bead b1"></span><span class="gate-bead b2"></span><span class="gate-bead b3"></span><span class="gate-bead b4"></span>
              <span class="gate-tape"></span>
            </div>
            <span class="hand-tag">ADMIN WORKBENCH</span>
            <h1>先登录管理员账号</h1>
            <p>管理后台可以查看运营数据、管理用户与存储空间、调整站点设置。请用管理员账号登录后进入。</p>
            <div class="gate-actions">
              <button class="btn btn-ink btn-lg" type="button" data-gate-login>${icon('arrowRight')} 登录账号</button>
              <a class="btn btn-paper btn-lg" href="/" data-link>先回首页</a>
            </div>
            <p class="gate-tip">${icon('info')} 体验账号 demo / pindou123 默认为管理员，登录后即可看到后台</p>
          </div>
        </main>
        ${siteFooter()}
      </div>`;
    mountHeader('');
    root.querySelector('[data-gate-login]')?.addEventListener('click', () => authModal({ mode: 'login' }));
  };

  const renderDenied = () => {
    root.innerHTML = `
      <div class="page admin-page">
        <header id="site-header"></header>
        <main class="container page-main">
          <div class="access-denied">
            <div class="denied-illo">${icon('shield')}</div>
            <span class="hand-tag">ADMINS ONLY</span>
            <h1>这里是管理员的后台</h1>
            <p>当前登录的账号「${esc(state.user?.display_name || '')}」没有后台权限。如果确实需要管理用户和存储空间，请让站点管理员在后台把它的角色设为管理员。</p>
            <div class="denied-actions">
              <a class="btn btn-ink" href="/" data-link>${icon('arrowLeft')} 回到首页</a>
              <a class="btn btn-paper" href="/studio" data-link>${icon('folder')} 去我的豆仓</a>
            </div>
          </div>
        </main>
        ${siteFooter()}
      </div>`;
    mountHeader('');
  };

  /* ----------------------------- 外壳 ----------------------------- */

  const meChip = () => {
    const u = state.user || {};
    return `${avatar(u, 'sm')}<span>${esc(u.display_name || '')} <em>管理员</em></span>`;
  };

  const syncNav = () => {
    if (root.querySelector('.admin-nav')) {
      root.querySelectorAll('[data-admin-tab]').forEach((a) => {
        a.classList.toggle('is-active', a.dataset.adminTab === tab);
      });
    }
    try {
      history.replaceState({}, '', buildUrl());
    } catch (err) {
      /* 忽略地址栏同步失败 */
    }
  };

  const onRootClick = (e) => {
    const tabLink = e.target.closest('[data-admin-tab]');
    if (tabLink && root.contains(tabLink)) {
      e.preventDefault();
      const next = tabLink.dataset.adminTab;
      if (!TABS.some(([k]) => k === next)) return;
      if (next === tab) return;
      tab = next;
      load();
      return;
    }
    const refreshBtn = e.target.closest('[data-admin-refresh]');
    if (refreshBtn && root.contains(refreshBtn)) {
      refreshBtn.disabled = true;
      load().then(() => toast('后台数据已刷新', 'success', 1600));
    }
  };

  const onMainClick = (e) => {
    if (disposed) return;
    const goto = e.target.closest('[data-goto-user]');
    if (goto && mainEl.contains(goto)) {
      e.preventDefault();
      const q = goto.dataset.gotoUser || '';
      stateByTab.users = { q, role: '', status: '', sort: '', page: 1 };
      tab = 'users';
      load();
      return;
    }
    const pagerBtn = e.target.closest('[data-page-key]');
    if (pagerBtn && mainEl.contains(pagerBtn)) {
      const key = pagerBtn.dataset.pageKey;
      const p = stateByTab[key];
      if (!p || pagerBtn.disabled) return;
      p.page = Math.max(1, Number(pagerBtn.dataset.page) || 1);
      load();
      return;
    }
    if (e.target.closest('[data-admin-retry]') && mainEl.contains(e.target.closest('[data-admin-retry]'))) {
      load();
    }
  };

  const renderShell = () => {
    root.innerHTML = `
      <div class="page admin-page">
        <header id="site-header"></header>
        <main class="container page-main admin-shell">
          <section class="admin-top">
            <div>
              <span class="hand-tag">ADMIN WORKBENCH</span>
              <h1 class="page-title">管理后台</h1>
              <p class="page-sub">管理用户与存储空间、维护广场图纸、调整站点设置，让豆纸铺稳稳地跑下去。</p>
            </div>
            <div class="admin-top-actions">
              <span class="adm-me">${meChip()}</span>
              <button class="btn btn-paper btn-sm" type="button" data-admin-refresh>${icon('refresh')} 刷新</button>
              <a class="btn btn-paper btn-sm" href="/studio" data-link>${icon('folder')} 我的豆仓</a>
              <a class="btn btn-ink btn-sm" href="/explore" data-link>${icon('compass')} 去广场</a>
            </div>
          </section>
          <div class="admin-layout">
            <aside class="admin-side">
              <nav class="admin-nav" aria-label="后台导航">
                ${TABS.map(([key, label, ico]) => `<a href="/admin?tab=${key}" data-admin-tab="${key}" class="${key === tab ? 'is-active' : ''}">${icon(ico)}<span>${label}</span></a>`).join('')}
              </nav>
              <div class="admin-side-tip">
                <b>${icon('info')} 小提示</b>
                <p>停用账号后，该用户会立刻退出且无法再登录；删除用户会连同 TA 的图纸、上传原图与头像一并清空，无法恢复。</p>
              </div>
            </aside>
            <section class="admin-main" data-admin-main aria-live="polite"></section>
          </div>
        </main>
        ${siteFooter()}
      </div>`;
    mountHeader('');
    mainEl = root.querySelector('[data-admin-main]');
    mainEl.addEventListener('click', onMainClick);
  };

  /* ----------------------------- 数据加载 ----------------------------- */

  const load = async () => {
    if (!mainEl) return;
    const my = ++seq;
    if (currentAbort) currentAbort.abort();
    const ac = new AbortController();
    currentAbort = ac;
    syncNav();
    mainEl.innerHTML = `<div class="adm-loading">${spinner('正在读取后台数据…')}</div>`;
    try {
      let html = '';
      if (tab === 'overview') html = await renderOverview(ac.signal);
      else if (tab === 'users') html = await renderUsers(ac.signal);
      else if (tab === 'bans') html = await renderBans(ac.signal);
      else if (tab === 'patterns') html = await renderPatterns(ac.signal);
      else if (tab === 'notices') html = await renderNotices(ac.signal);
      else if (tab === 'storage') html = await renderStorage(ac.signal);
      else if (tab === 'settings') html = await renderSettings(ac.signal);
      else html = await renderLogs(ac.signal);
      if (disposed || my !== seq) return;
      mainEl.innerHTML = html;
      bindTab();
    } catch (err) {
      if (disposed || my !== seq || err?.name === 'AbortError') return;
      if (err?.status === 401) {
        state.user = null;
        renderGate();
        return;
      }
      if (err?.status === 403) {
        if (state.user) state.user.role = 'user';
        renderDenied();
        return;
      }
      mainEl.innerHTML = `<div class="adm-error">${emptyState({
        iconName: 'alert',
        title: '后台数据没读出来',
        text: err?.message || '稍等一会儿再重新加载试试。',
        action: `<button class="btn btn-ink" type="button" data-admin-retry>${icon('refresh')} 重新加载</button>`,
      })}</div>`;
    }
  };

  /* ----------------------------- 概览 ----------------------------- */

  const renderOverview = async (signal) => {
    const res = await api('/admin/overview', { signal });
    const s = res.stats || {};
    const st = res.storage || { used: 0, capacity: 0, top: [] };
    const trend = Array.isArray(res.trend) ? res.trend : [];
    const recentUsers = Array.isArray(res.recent_users) ? res.recent_users : [];
    const recentPatterns = Array.isArray(res.recent_patterns) ? res.recent_patterns : [];

    const cards = [
      ['users', 'c1', '注册用户', fmtNum(s.users), `${fmtNum(s.active_users)} 位正常 · ${fmtNum((s.users || 0) - (s.active_users || 0))} 位停用/封禁`],
      ['shield', 'c2', '管理员', fmtNum(s.admins), `近 7 天新增 ${fmtNum(s.new_users_7d)} 位用户`],
      ['image', 'c3', '图纸总数', fmtNum(s.patterns), `公开 ${fmtNum(s.public_patterns)} · 私密 ${fmtNum(s.private_patterns)}`],
      ['sparkles', 'c4', '近 7 天新图纸', fmtNum(s.new_patterns_7d), `累计上传原图 ${fmtNum(s.uploads)} 张`],
      ['heart', 'c1', '收到的喜欢', fmtNum(s.likes), `累计浏览 ${fmtNum(s.views)} 次`],
      ['chat', 'c2', '协作消息', fmtNum(s.messages), '画室里的实时对话条数'],
    ];

    const statHtml = cards
      .map(
        ([ico, cls, label, value, sub]) => `<div class="adm-stat">
          <span class="adm-stat-ico ${cls}">${icon(ico)}</span>
          <div class="adm-stat-info"><b>${esc(value)}</b><span>${esc(label)}</span><small>${esc(sub)}</small></div>
        </div>`
      )
      .join('');

    const maxVal = Math.max(1, ...trend.map((d) => Math.max(Number(d.users) || 0, Number(d.patterns) || 0)));
    const trendHtml = trend.length
      ? trend
          .map((d) => {
            const users = Number(d.users) || 0;
            const patterns = Number(d.patterns) || 0;
            return `<div class="adm-trend-col" title="${esc(d.date)}：新增用户 ${users}，新增图纸 ${patterns}">
              <div class="adm-trend-bars">
                <span class="adm-bar is-users" style="height:${users ? Math.max(8, Math.round((users / maxVal) * 100)) : 0}%" data-empty="${users ? 0 : 1}"></span>
                <span class="adm-bar is-patterns" style="height:${patterns ? Math.max(8, Math.round((patterns / maxVal) * 100)) : 0}%" data-empty="${patterns ? 0 : 1}"></span>
              </div>
              <span class="adm-trend-num">${users} / ${patterns}</span>
              <span class="adm-trend-label">周${esc(d.weekday)}<small>${esc(d.date)}</small></span>
            </div>`;
          })
          .join('')
      : emptyState({ iconName: 'compass', title: '还没有趋势数据', text: '等有用户注册或上传图纸后，这里就会出现最近 7 天的变化。' });

    const stPct = st.capacity > 0 ? Math.min(100, (st.used / st.capacity) * 100) : 0;
    const topHtml = (st.top || []).length
      ? st.top
          .map((t) => {
            const pct = Number(t.percent) || 0;
            return `<div class="adm-list-row">
              <div class="adm-list-user">${avatar(t, 'sm')}<div><b>${esc(t.display_name || '已删除用户')}</b><span>@${esc(t.username || '-')}</span></div></div>
              <div class="adm-usage" style="min-width:110px">
                <div class="adm-usage-bar ${pct >= 85 ? 'is-warn' : ''}"><i style="width:${Math.max(3, Math.min(100, pct))}%"></i></div>
                <span>${fmtBytes(t.used || 0)}</span>
              </div>
            </div>`;
          })
          .join('')
      : emptyState({ iconName: 'folder', title: '还没有用户存储数据', text: '用户上传图纸后会在这里显示占用排行。' });

    const recentUsersHtml = recentUsers.length
      ? recentUsers
          .map(
            (u) => `<div class="adm-list-row">
              <div class="adm-list-user">${avatar(u, 'sm')}<div><b>${esc(u.display_name)}</b><span>@${esc(u.username)} · ${esc(fmtDate(u.created_at))} 加入</span></div></div>
              <div class="adm-list-side">
                ${badge(u.role === 'admin' ? '管理员' : '用户', u.role === 'admin' ? 'is-admin' : '', u.role === 'admin' ? 'shield' : '')}
                ${badge(u.status === 'active' ? '正常' : '已停用', u.status === 'active' ? 'is-ok' : 'is-off')}
                <button class="icon-btn sm" type="button" data-goto-user="${esc(u.username)}" title="在用户管理里查看" aria-label="在用户管理里查看 @${esc(u.username)}">${icon('edit')}</button>
              </div>
            </div>`
          )
          .join('')
      : emptyState({ iconName: 'users', title: '还没有用户', text: '等第一位拼豆搭子注册后会出现在这里。' });

    const recentPatternsHtml = recentPatterns.length
      ? recentPatterns
          .map((p) => {
            const pub = p.visibility === 'public';
            return `<div class="adm-list-row">
              <div class="adm-list-user" style="flex:1 1 auto">
                <a class="adm-thumb is-sm" href="${esc(p.cover)}" target="_blank" rel="noopener" title="查看《${esc(p.title)}》封面"><img src="${esc(p.cover)}" alt="" loading="lazy" draggable="false"></a>
                <div class="adm-recent-title">
                  ${pub ? `<a href="/pattern/${p.id}" data-link style="color:inherit;text-decoration:none"><b>${esc(p.title)}</b></a>` : `<b>${esc(p.title)}</b>`}
                  <span>@${esc(p.owner_name || '已删除用户')} · ${p.width}×${p.height} 格 · ${fmtNum(p.beads)} 颗</span>
                </div>
              </div>
              <div class="adm-list-side">
                ${badge(pub ? '公开' : '私密', pub ? 'is-public' : 'is-private', pub ? 'globe' : 'lock')}
                <span>${esc(timeAgo(p.updated_at))}</span>
              </div>
            </div>`;
          })
          .join('')
      : emptyState({ iconName: 'image', title: '还没有图纸', text: '等第一张拼豆图纸上传后会出现在这里。' });

    return `<div class="adm-view adm-overview">
      <div class="adm-stats is-six">${statHtml}</div>

      <div class="adm-two-col">
        <section class="adm-card">
          <div class="adm-card-head">
            <h3>近 7 天新增<small>用户 / 图纸</small></h3>
            <span class="adm-legend"><span><i class="lg-users"></i>新用户</span><span><i class="lg-patterns"></i>新图纸</span></span>
          </div>
          <div class="adm-trend">${trendHtml}</div>
        </section>
        <section class="adm-card">
          <div class="adm-card-head">
            <h3>存储用量<small>${fmtBytes(st.used || 0)} / ${fmtBytes(st.capacity || 0)}</small></h3>
            <a class="btn btn-paper btn-sm" href="/admin?tab=storage" data-admin-tab="storage">${icon('database')} 存储详情</a>
          </div>
          <div class="adm-usage-bar" style="height:12px;margin-bottom:14px"><i style="width:${Math.max(2, stPct).toFixed(1)}%"></i></div>
          ${topHtml}
        </section>
      </div>

      <div class="adm-two-col is-even">
        <section class="adm-card">
          <div class="adm-card-head">
            <h3>最近加入的用户</h3>
            <a class="btn btn-paper btn-sm" href="/admin?tab=users" data-admin-tab="users">全部用户 ${icon('arrowRight')}</a>
          </div>
          ${recentUsersHtml}
        </section>
        <section class="adm-card">
          <div class="adm-card-head">
            <h3>最近更新的图纸</h3>
            <a class="btn btn-paper btn-sm" href="/admin?tab=patterns" data-admin-tab="patterns">全部图纸 ${icon('arrowRight')}</a>
          </div>
          ${recentPatternsHtml}
        </section>
      </div>
    </div>`;
  };

  /* ----------------------------- 用户管理 ----------------------------- */

  const renderUsers = async (signal) => {
    const p = stateByTab.users;
    const res = await api('/admin/users' + toQuery(p), { signal });
    view.users = res.items || [];
    const rows = view.users;

    const table = rows.length
      ? `<div class="adm-table-wrap"><div class="adm-table-scroll"><table class="adm-table">
          <thead><tr>
            <th>用户</th><th>角色</th><th>状态</th><th>图纸</th><th>存储空间</th><th>注册时间</th><th>最近登录</th><th>操作</th>
          </tr></thead>
          <tbody>${rows
            .map((u) => {
              const pct = Number(u.storage?.percent) || 0;
              const banned = u.status === 'banned';
              const statusCell = banned
                ? `${badge('已封禁', 'is-off', 'lock')}<small>${u.banned_until ? `${esc(fmtDateTime(u.banned_until))} 到期` : '永久封禁'}</small>${u.ban_reason ? `<small class="adm-ban-reason">${esc(u.ban_reason)}</small>` : ''}`
                : u.status === 'disabled'
                  ? badge('已停用', 'is-off')
                  : badge('正常', 'is-ok');
              return `<tr>
                <td><div class="adm-user-cell">${avatar(u, 'md')}<div><b>${esc(u.display_name)}</b><span>@${esc(u.username)}${u.is_self ? '<em class="adm-self">当前账号</em>' : ''}</span></div></div></td>
                <td>${badge(u.role === 'admin' ? '管理员' : '普通用户', u.role === 'admin' ? 'is-admin' : '', u.role === 'admin' ? 'shield' : '')}</td>
                <td><div class="adm-status-cell">${statusCell}</div></td>
                <td><b>${fmtNum(u.patterns)}</b><small>公开 ${fmtNum(u.public_patterns)} 张</small></td>
                <td><div class="adm-usage"><div class="adm-usage-bar ${pct >= 85 ? 'is-warn' : ''}"><i style="width:${Math.max(3, Math.min(100, pct))}%"></i></div><span>${fmtBytes(u.storage?.used || 0)} / ${fmtBytes(u.storage?.quota || 0)}</span></div></td>
                <td><span class="adm-muted">${esc(fmtDate(u.created_at))}</span></td>
                <td><span class="adm-muted">${u.last_login_at ? esc(timeAgo(u.last_login_at)) : '从未登录'}</span></td>
                <td><div class="adm-row-actions">
                  <button class="btn btn-paper btn-sm" type="button" data-user-edit="${u.id}">${icon('edit')} 编辑</button>
                  ${u.is_self ? '' : banned
                    ? `<button class="btn btn-paper btn-sm" type="button" data-user-unban="${u.id}">${icon('check')} 解封</button>`
                    : `<button class="btn btn-paper btn-sm danger" type="button" data-user-ban="${u.id}">${icon('lock')} 封禁</button>`}
                  ${u.is_self ? '' : `<button class="icon-btn sm danger" type="button" data-user-del="${u.id}" title="删除用户" aria-label="删除用户 @${esc(u.username)}">${icon('trash')}</button>`}
                </div></td>
              </tr>`;
            })
            .join('')}</tbody>
        </table></div></div>`
      : `<div class="adm-card">${emptyState({
          iconName: 'search',
          title: '没有找到匹配的用户',
          text: '换成昵称、用户名或数字 ID 再搜搜看，或者把筛选条件重置一下。',
          action: `<button class="btn btn-paper" type="button" data-users-reset>${icon('refresh')} 重置筛选</button>`,
        })}</div>`;

    return `<div class="adm-view">
      <form class="adm-toolbar" data-users-form>
        <label class="search-box adm-search">${icon('search')}<input type="search" name="q" value="${esc(p.q)}" placeholder="搜昵称 / 用户名 / ID" maxlength="30" aria-label="搜索用户"></label>
        <select class="adm-select" name="role" aria-label="按角色筛选">
          <option value="">全部角色</option>
          ${ROLE_OPTIONS.map(([v, l]) => `<option value="${v}" ${p.role === v ? 'selected' : ''}>${l}</option>`).join('')}
        </select>
        <select class="adm-select" name="status" aria-label="按状态筛选">
          <option value="">全部状态</option>
          <option value="active" ${p.status === 'active' ? 'selected' : ''}>正常</option>
          <option value="disabled" ${p.status === 'disabled' ? 'selected' : ''}>已停用</option>
          <option value="banned" ${p.status === 'banned' ? 'selected' : ''}>已封禁</option>
        </select>
        <select class="adm-select" name="sort" aria-label="排序方式">
          <option value="">最新加入</option>
          <option value="storage" ${p.sort === 'storage' ? 'selected' : ''}>按存储占用</option>
          <option value="patterns" ${p.sort === 'patterns' ? 'selected' : ''}>按图纸数量</option>
        </select>
        <button class="btn btn-ink btn-sm" type="submit">${icon('search')} 筛选</button>
        <button class="btn btn-paper btn-sm" type="button" data-users-reset>重置</button>
      </form>
      ${table}
      ${pager(res, 'users')}
    </div>`;
  };

  const openUserModal = (u) => {
    const quotaMb = Math.max(1, Math.round(((Number(u.quota_bytes) || 0) / 1048576) * 10) / 10);
    openModal({
      title: '编辑用户',
      className: 'modal-user-edit',
      content: `<form class="adm-user-form" id="adm-user-form" novalidate>
        <div class="adm-edit-head">
          ${avatar(u, 'lg')}
          <div>
            <b>${esc(u.display_name)}</b>
            <span>@${esc(u.username)} · ID ${u.id}</span>
            <div class="adm-edit-stats">${fmtNum(u.patterns)} 张图纸（公开 ${fmtNum(u.public_patterns)} 张） · 已用 ${fmtBytes(u.storage?.used || 0)} / ${fmtBytes(u.storage?.quota || 0)} · ${esc(fmtDate(u.created_at))} 注册</div>
          </div>
        </div>
        <div class="adm-form-grid">
          <label class="field"><span>昵称 <em>1–16 个字</em></span><input name="display_name" maxlength="16" value="${esc(u.display_name)}" required></label>
          <label class="field"><span>简介 <em>选填，最多 80 字</em></span><input name="bio" maxlength="80" value="${esc(u.bio || '')}" placeholder="一句话介绍这位拼豆搭子"></label>
        </div>
        <div class="adm-form-grid">
          <label class="field"><span>角色${u.is_self ? ' <em>不能修改自己的角色</em>' : ''}</span>
            <select name="role" ${u.is_self ? 'disabled' : ''}>
              <option value="user" ${u.role !== 'admin' ? 'selected' : ''}>普通用户</option>
              <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>管理员</option>
            </select>
          </label>
          <label class="field"><span>账号状态${u.is_self ? ' <em>不能停用当前账号</em>' : ''}</span>
            <select name="status" ${u.is_self ? 'disabled' : ''}>
              <option value="active" ${u.status === 'active' ? 'selected' : ''}>正常</option>
              <option value="disabled" ${u.status === 'disabled' ? 'selected' : ''}>停用（立即退出，禁止登录）</option>
            </select>
          </label>
        </div>
        <label class="field"><span>存储配额（MB） <em>1–102400，调整后立即生效</em></span>
          <div class="adm-quota-row">
            <input name="quota_mb" type="number" min="1" max="102400" step="1" value="${quotaMb}" required>
            <div class="adm-quota-chips">${[50, 100, 500, 1024, 2048].map((n) => `<button type="button" data-quota-chip="${n}">${n >= 1024 ? `${Math.round((n / 1024) * 10) / 10} GB` : `${n} MB`}</button>`).join('')}</div>
          </div>
        </label>
        <label class="field"><span>重置密码 <em>选填，6–72 位；留空表示不修改</em></span>
          <input name="new_password" type="password" autocomplete="new-password" maxlength="72" placeholder="填一个临时新密码，保存后旧会话会失效">
        </label>
        <p class="form-error" data-form-error></p>
        <div class="adm-form-actions">
          <button class="btn btn-paper" type="button" data-modal-cancel>取消</button>
          <button class="btn btn-ink" type="submit">${icon('check')} 保存修改</button>
        </div>
      </form>`,
      onMount(body, modal) {
        const form = body.querySelector('#adm-user-form');
        const errEl = body.querySelector('[data-form-error]');
        body.querySelectorAll('[data-quota-chip]').forEach((chip) => {
          chip.addEventListener('click', () => {
            form.querySelector('[name="quota_mb"]').value = chip.dataset.quotaChip;
          });
        });
        body.querySelector('[data-modal-cancel]')?.addEventListener('click', () => modal.close());
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          errEl.textContent = '';
          const fd = new FormData(form);
          const displayName = String(fd.get('display_name') || '').trim();
          const bio = String(fd.get('bio') || '').trim();
          const quota = Number(fd.get('quota_mb'));
          const newPassword = String(fd.get('new_password') || '');
          if (!displayName) {
            errEl.textContent = '昵称不能为空';
            return;
          }
          if (!Number.isFinite(quota) || quota < 1 || quota > 102400) {
            errEl.textContent = '存储配额需要在 1–102400 MB 之间';
            return;
          }
          if (newPassword && newPassword.length < 6) {
            errEl.textContent = '重置密码至少需要 6 位';
            return;
          }
          const payload = { display_name: displayName, bio, quota_mb: quota };
          if (!u.is_self) {
            payload.role = String(fd.get('role') || 'user');
            payload.status = String(fd.get('status') || 'active');
          }
          if (newPassword) payload.new_password = newPassword;
          const btn = form.querySelector('button[type="submit"]');
          btn.disabled = true;
          try {
            await api(`/admin/users/${u.id}`, { method: 'PUT', body: payload });
            modal.close();
            toast(`已保存用户 @${u.username} 的修改`, 'success');
            if (u.is_self) {
              await refreshMe();
              mountHeader('');
              const chip = root.querySelector('.adm-me');
              if (chip) chip.innerHTML = meChip();
            }
            load();
          } catch (err) {
            errEl.textContent = err.message || '保存失败，请稍后再试';
            btn.disabled = false;
          }
        });
        setTimeout(() => form.querySelector('input[name="display_name"]')?.focus(), 60);
      },
    });
  };

  const BAN_DAY_OPTIONS = [
    ['1', '1 天'],
    ['3', '3 天'],
    ['7', '7 天'],
    ['30', '30 天'],
    ['90', '90 天'],
    ['0', '永久'],
  ];

  const openBanModal = (u) => {
    openModal({
      title: `封禁用户 @${u.username}`,
      className: 'modal-user-ban',
      content: `<form class="adm-ban-form" id="adm-ban-form" novalidate>
        <div class="adm-ban-head">
          ${avatar(u, 'md')}
          <div>
            <b>${esc(u.display_name)} <span>@${esc(u.username)}</span></b>
            <small>封禁后该账号会被立即退出登录，所有设备都无法再登录，直到解封或到期自动恢复。</small>
          </div>
        </div>
        <div class="field">
          <span>封禁时长</span>
          <div class="adm-ban-days" role="radiogroup" aria-label="封禁时长">
            ${BAN_DAY_OPTIONS.map(([val, label], i) => `<label class="adm-ban-day${val === '7' ? ' is-on' : ''}">
              <input type="radio" name="days" value="${val}" ${val === '7' ? 'checked' : ''}><span>${label}</span>
            </label>`).join('')}
          </div>
        </div>
        <label class="field"><span>封禁原因 <em>最多 80 字，会展示给被封禁的用户</em></span>
          <input name="reason" maxlength="80" value="${esc(u.ban_reason || '')}" placeholder="例如：发布违规内容 / 恶意骚扰他人">
        </label>
        <p class="adm-ban-tip">${icon('info')} 封禁记录会出现在「封禁列表」里，可以随时提前解除封禁。</p>
        <p class="form-error" data-form-error></p>
        <div class="adm-form-actions">
          <button class="btn btn-paper" type="button" data-modal-cancel>取消</button>
          <button class="btn btn-danger" type="submit">${icon('lock')} 确认封禁</button>
        </div>
      </form>`,
      onMount(body, modal) {
        const form = body.querySelector('#adm-ban-form');
        const errEl = body.querySelector('[data-form-error]');
        body.querySelectorAll('.adm-ban-day').forEach((lab) => {
          lab.addEventListener('click', () => {
            body.querySelectorAll('.adm-ban-day').forEach((x) => x.classList.remove('is-on'));
            lab.classList.add('is-on');
          });
        });
        body.querySelector('[data-modal-cancel]')?.addEventListener('click', () => modal.close());
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          errEl.textContent = '';
          const fd = new FormData(form);
          const days = Number(fd.get('days') ?? 7);
          const reason = String(fd.get('reason') || '').trim() || '违反社区规范';
          const btn = form.querySelector('button[type="submit"]');
          btn.disabled = true;
          try {
            await api(`/admin/users/${u.id}/ban`, { method: 'POST', body: { days, reason } });
            modal.close();
            toast(`已封禁 @${u.username}（${days > 0 ? `${days} 天后自动解封` : '永久封禁'}）`, 'success', 3600);
            load();
          } catch (err) {
            errEl.textContent = err.message || '封禁失败，请稍后再试';
            btn.disabled = false;
          }
        });
      },
    });
  };

  const unbanFlow = async (u) => {
    const ok = await confirmDialog({
      title: `解封用户 @${u.username}？`,
      message: '解封后该账号恢复正常，可以立刻重新登录，之前的图纸与存储空间都会保留。',
      confirmText: '确认解封',
      cancelText: '再等等',
      iconName: 'check',
    });
    if (!ok) return;
    try {
      await api(`/admin/users/${u.id}/unban`, { method: 'POST' });
      toast(`已解除 @${u.username} 的封禁`, 'success');
      load();
    } catch (err) {
      toast(err.message || '解封失败，请稍后再试', 'error');
    }
  };

  const deleteUserFlow = async (u) => {
    const ok = await confirmDialog({
      title: `删除用户 @${u.username}？`,
      message: `会同时删除 TA 的 ${u.patterns || 0} 张图纸、上传的原图、头像、点赞与登录会话，数据无法恢复。如果只是想暂时禁止登录，把状态改成「停用」就好。`,
      confirmText: '确认删除',
      cancelText: '先不删',
      danger: true,
      iconName: 'trash',
    });
    if (!ok) return;
    try {
      await api(`/admin/users/${u.id}`, { method: 'DELETE' });
      toast(`已删除用户 @${u.username} 及其全部作品`, 'success');
      load();
    } catch (err) {
      toast(err.message || '删除失败，请稍后再试', 'error');
    }
  };

  const bindUsers = () => {
    const form = mainEl.querySelector('[data-users-form]');
    if (form) {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const fd = new FormData(form);
        const p = stateByTab.users;
        p.q = String(fd.get('q') || '').trim();
        p.role = String(fd.get('role') || '');
        p.status = String(fd.get('status') || '');
        p.sort = String(fd.get('sort') || '');
        p.page = 1;
        load();
      });
      form.querySelectorAll('select').forEach((sel) => sel.addEventListener('change', () => form.requestSubmit()));
    }
    mainEl.querySelectorAll('[data-users-reset]').forEach((btn) =>
      btn.addEventListener('click', () => {
        stateByTab.users = { q: '', role: '', status: '', sort: '', page: 1 };
        load();
      })
    );
    mainEl.querySelectorAll('[data-user-edit]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const u = (view.users || []).find((x) => Number(x.id) === Number(btn.dataset.userEdit));
        if (u) openUserModal(u);
      })
    );
    mainEl.querySelectorAll('[data-user-del]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const u = (view.users || []).find((x) => Number(x.id) === Number(btn.dataset.userDel));
        if (u) deleteUserFlow(u);
      })
    );
    mainEl.querySelectorAll('[data-user-ban]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const u = (view.users || []).find((x) => Number(x.id) === Number(btn.dataset.userBan));
        if (u) openBanModal(u);
      })
    );
    mainEl.querySelectorAll('[data-user-unban]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const u = (view.users || []).find((x) => Number(x.id) === Number(btn.dataset.userUnban));
        if (u) unbanFlow(u);
      })
    );
  };

  /* ----------------------------- 封禁列表 ----------------------------- */

  function remainText(u) {
    if (u.permanent) return '永久封禁';
    const sec = Math.max(0, Number(u.banned_until) - Math.floor(Date.now() / 1000));
    if (sec >= 86400) return `剩余 ${Math.ceil(sec / 86400)} 天`;
    if (sec >= 3600) return `剩余 ${Math.floor(sec / 3600)} 小时 ${Math.ceil((sec % 3600) / 60)} 分`;
    if (sec >= 60) return `剩余 ${Math.ceil(sec / 60)} 分钟`;
    return '即将到期';
  }

  const renderBans = async (signal) => {
    const res = await api('/admin/bans', { signal });
    view.bans = res.items || [];
    const rows = view.bans;
    const table = rows.length
      ? `<div class="adm-table-wrap"><div class="adm-table-scroll"><table class="adm-table">
          <thead><tr><th>用户</th><th>封禁原因</th><th>封禁时长</th><th>到期时间</th><th>操作</th></tr></thead>
          <tbody>${rows
            .map((u) => `<tr>
              <td><div class="adm-user-cell">${avatar(u, 'md')}<div><b>${esc(u.display_name)}</b><span>@${esc(u.username)} · ID ${u.id}</span></div></div></td>
              <td><div class="adm-ban-cell">${esc(u.ban_reason || '未填写原因')}</div></td>
              <td>${badge(u.permanent ? '永久封禁' : remainText(u), u.permanent ? 'is-off' : 'is-warn', 'lock')}<small>${u.permanent ? '不会自动解封' : `${esc(fmtDateTime(u.banned_until))} 自动解封`}</small></td>
              <td><span class="adm-muted">最近登录：${u.last_login_at ? esc(fmtDateTime(u.last_login_at)) : '从未登录'}</span></td>
              <td><div class="adm-row-actions">
                <button class="btn btn-ink btn-sm" type="button" data-user-unban="${u.id}">${icon('check')} 解除封禁</button>
                <a class="btn btn-paper btn-sm" href="/admin?tab=users&q=${encodeURIComponent(u.username)}" data-goto-user="${esc(u.username)}">${icon('edit')} 查看资料</a>
              </div></td>
            </tr>`)
            .join('')}</tbody>
        </table></div></div>`
      : `<div class="adm-card">${emptyState({
          iconName: 'check',
          title: '封禁列表空空的',
          text: '目前在「用户管理」里封禁的账号会出现在这里，方便随时查看原因与提前解封。',
          action: `<a class="btn btn-paper" href="/admin?tab=users" data-admin-tab="users">${icon('users')} 去用户管理</a>`,
        })}</div>`;
    return `<div class="adm-view">
      <section class="adm-card adm-bans-head">
        <div class="adm-card-head" style="margin-bottom:0">
          <h3>封禁列表<small>当前生效中的账号封禁 · 共 ${fmtNum(rows.length)} 个</small></h3>
          <span class="adm-muted">${icon('info')} 到期会自动解封，也可以在这里手动提前解除</span>
        </div>
      </section>
      ${table}
    </div>`;
  };

  const bindBans = () => {
    mainEl.querySelectorAll('[data-user-unban]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const u = (view.bans || []).find((x) => Number(x.id) === Number(btn.dataset.userUnban));
        if (u) unbanFlow(u);
      })
    );
  };

  /* ----------------------------- 图纸管理 ----------------------------- */

  const renderPatterns = async (signal) => {
    const p = stateByTab.patterns;
    const res = await api('/admin/patterns' + toQuery(p), { signal });
    view.patterns = res.items || [];
    const rows = view.patterns;

    const table = rows.length
      ? `<div class="adm-table-wrap"><div class="adm-table-scroll"><table class="adm-table">
          <thead><tr>
            <th>图纸</th><th>作者</th><th>规格</th><th>互动</th><th>可见性</th><th>最近更新</th><th>操作</th>
          </tr></thead>
          <tbody>${rows
            .map((it) => {
              const pub = it.visibility === 'public';
              const cheat = !!it.auto_filled;
              const cheatTip = cheat
                ? `作弊补全${it.auto_fill_at ? ` · ${fmtDateTime(it.auto_fill_at)}` : ''} · 纯手工成就已锁定`
                : '';
              return `<tr>
                <td><div class="adm-title-cell">
                  <a class="adm-thumb is-sm" href="${esc(it.cover)}" target="_blank" rel="noopener" title="查看《${esc(it.title)}》封面"><img src="${esc(it.cover)}" alt="" loading="lazy" draggable="false"></a>
                  <div><b>${esc(it.title)}</b><span>#${it.id} · ${esc(it.description || '还没有写介绍')}</span></div>
                </div></td>
                <td><b style="font-size:13px">${esc(it.owner?.display_name || '已删除用户')}</b><small>@${esc(it.owner?.username || '-')}</small></td>
                <td><b style="font-size:13px">${it.width}×${it.height}</b><small>${it.colors_count} 色 · ${fmtNum(it.beads)} 颗</small></td>
                <td><small>${icon('heart', 'ico-xs')} ${fmtNum(it.likes)} · ${icon('eye', 'ico-xs')} ${fmtNum(it.views)} · 复刻 ${fmtNum(it.forks)}</small></td>
                <td><div class="adm-flag-cell" title="${esc(cheatTip)}">${badge(pub ? '公开' : '私密', pub ? 'is-public' : 'is-private', pub ? 'globe' : 'lock')}${cheat ? badge('作弊补全', 'is-cheat', 'alert') : ''}</div></td>
                <td><span class="adm-muted">${esc(timeAgo(it.updated_at))}</span></td>
                <td><div class="adm-row-actions">
                  ${pub ? `<a class="icon-btn sm" href="/pattern/${it.id}" data-link title="在广场查看" aria-label="在广场查看《${esc(it.title)}》">${icon('eye')}</a>` : ''}
                  <button class="btn btn-paper btn-sm" type="button" data-pattern-toggle="${it.id}">${pub ? `${icon('lock')} 设为私密` : `${icon('globe')} 公开到广场`}</button>
                  <button class="btn btn-paper btn-sm" type="button" data-pattern-cheat="${it.id}" title="${cheat ? '撤销作弊补全标记：恢复这张图纸的纯手工成就判定' : '添加作弊补全状态：等同于用过「一键完成」，纯手工成就锁定'}">${cheat ? `${icon('refresh')} 撤销作弊` : `${icon('alert')} 标记作弊`}</button>
                  <button class="icon-btn sm danger" type="button" data-pattern-del="${it.id}" title="删除图纸" aria-label="删除图纸《${esc(it.title)}》">${icon('trash')}</button>
                </div></td>
              </tr>`;
            })
            .join('')}</tbody>
        </table></div></div>`
      : `<div class="adm-card">${emptyState({
          iconName: 'image',
          title: '没有找到匹配的图纸',
          text: '试试搜索图纸标题、作者昵称，或者切换可见性筛选。',
          action: `<button class="btn btn-paper" type="button" data-patterns-reset>${icon('refresh')} 重置筛选</button>`,
        })}</div>`;

    return `<div class="adm-view">
      <form class="adm-toolbar" data-patterns-form>
        <label class="search-box adm-search">${icon('search')}<input type="search" name="q" value="${esc(p.q)}" placeholder="搜图纸标题 / 作者 / ID" maxlength="30" aria-label="搜索图纸"></label>
        <select class="adm-select" name="visibility" aria-label="按可见性筛选">
          <option value="">全部可见性</option>
          <option value="public" ${p.visibility === 'public' ? 'selected' : ''}>已公开</option>
          <option value="private" ${p.visibility === 'private' ? 'selected' : ''}>私密</option>
        </select>
        <select class="adm-select" name="cheat" aria-label="按作弊补全筛选">
          <option value="">全部来源</option>
          <option value="1" ${p.cheat === '1' ? 'selected' : ''}>仅作弊补全</option>
          <option value="0" ${p.cheat === '0' ? 'selected' : ''}>仅纯手工</option>
        </select>
        <button class="btn btn-ink btn-sm" type="submit">${icon('search')} 筛选</button>
        <button class="btn btn-paper btn-sm" type="button" data-patterns-reset>重置</button>
      </form>
      ${table}
      ${pager(res, 'patterns')}
    </div>`;
  };

  const togglePatternVisibility = async (item) => {
    const next = item.visibility === 'public' ? 'private' : 'public';
    const ok = await confirmDialog({
      title: next === 'public' ? `把《${item.title}》公开到广场？` : `把《${item.title}》设为私密？`,
      message:
        next === 'public'
          ? `公开后，所有访客都能在创作广场看到这张图纸，并可以点赞与复刻。这张图纸属于 @${item.owner?.username || '用户'}，请确认已经得到 TA 的同意。`
          : '设为私密后，广场上不再展示这张图纸，只有作者本人和持有协作邀请链接的朋友可以打开。',
      confirmText: next === 'public' ? '确认公开' : '设为私密',
      cancelText: '取消',
      danger: false,
      iconName: next === 'public' ? 'globe' : 'lock',
    });
    if (!ok) return;
    try {
      await api(`/admin/patterns/${item.id}/visibility`, { method: 'POST', body: { visibility: next } });
      toast(next === 'public' ? `《${item.title}》已公开到创作广场` : `《${item.title}》已设为私密`, 'success');
      load();
    } catch (err) {
      toast(err.message || '修改可见性失败', 'error');
    }
  };

  const togglePatternCheat = async (item) => {
    const next = !item.auto_filled;
    const ok = await confirmDialog({
      title: next ? `把《${item.title}》标记为作弊补全？` : `撤销《${item.title}》的作弊补全标记？`,
      message: next
        ? '标记后这张图纸等同于用过「一键完成」：画室里会显示「作弊补全 · 成就已锁定」，纯手工成就锁定，之后继续手绘、撤销也不会恢复（管理员可随时在这里撤销）。只改标记，不会改动已填的格子。'
        : '撤销后这张图纸不再算作弊补全：画室的作弊提示消失，恢复纯手工成就判定（已填的格子与进度不会被改动）。',
      confirmText: next ? '确认标记' : '确认撤销',
      cancelText: '取消',
      danger: next,
      iconName: next ? 'alert' : 'refresh',
    });
    if (!ok) return;
    try {
      await api(`/admin/patterns/${item.id}/cheat`, { method: 'POST', body: { cheat: next } });
      toast(next ? `《${item.title}》已标记为作弊补全` : `《${item.title}》已撤销作弊补全标记`, 'success');
      load();
    } catch (err) {
      toast(err.message || '修改作弊状态失败', 'error');
    }
  };

  const deletePatternFlow = async (item) => {
    const ok = await confirmDialog({
      title: `删除图纸《${item.title}》？`,
      message: `将删除这张图纸的封面、记录与点赞（作者 @${item.owner?.username || '用户'}），操作无法恢复。`,
      confirmText: '确认删除',
      cancelText: '先不删',
      danger: true,
      iconName: 'trash',
    });
    if (!ok) return;
    try {
      await api(`/admin/patterns/${item.id}`, { method: 'DELETE' });
      toast(`已删除图纸《${item.title}》`, 'success');
      load();
    } catch (err) {
      toast(err.message || '删除失败，请稍后再试', 'error');
    }
  };

  const bindPatterns = () => {
    const form = mainEl.querySelector('[data-patterns-form]');
    if (form) {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const fd = new FormData(form);
        const p = stateByTab.patterns;
        p.q = String(fd.get('q') || '').trim();
        p.visibility = String(fd.get('visibility') || '');
        p.cheat = String(fd.get('cheat') || '');
        p.page = 1;
        load();
      });
      form.querySelectorAll('select').forEach((sel) => sel.addEventListener('change', () => form.requestSubmit()));
    }
    mainEl.querySelectorAll('[data-patterns-reset]').forEach((btn) =>
      btn.addEventListener('click', () => {
        stateByTab.patterns = { q: '', visibility: '', cheat: '', page: 1 };
        load();
      })
    );
    mainEl.querySelectorAll('[data-pattern-toggle]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const item = (view.patterns || []).find((x) => Number(x.id) === Number(btn.dataset.patternToggle));
        if (item) togglePatternVisibility(item);
      })
    );
    mainEl.querySelectorAll('[data-pattern-cheat]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const item = (view.patterns || []).find((x) => Number(x.id) === Number(btn.dataset.patternCheat));
        if (item) togglePatternCheat(item);
      })
    );
    mainEl.querySelectorAll('[data-pattern-del]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const item = (view.patterns || []).find((x) => Number(x.id) === Number(btn.dataset.patternDel));
        if (item) deletePatternFlow(item);
      })
    );
  };

  /* ----------------------------- 发布管理（公告） ----------------------------- */

  const NOTICE_TONES = [
    ['info', '普通公告', 'sparkles'],
    ['good', '好消息', 'check'],
    ['warn', '注意事项', 'alert'],
    ['urgent', '重要提醒', 'bell'],
  ];

  const syncPublicNotices = async () => {
    try {
      const cfg = await api('/config');
      state.config.announcements = Array.isArray(cfg.announcements) ? cfg.announcements : [];
      try {
        sessionStorage.removeItem('pindou_notice_off');
      } catch (err) {
        /* 忽略隐私模式 */
      }
      mountHeader('');
    } catch (err) {
      /* 忽略配置刷新失败 */
    }
  };

  const openNoticeModal = (item) => {
    const isEdit = !!item;
    const cur = item || { title: '', body: '', tone: 'info', pinned: false, active: true };
    openModal({
      title: isEdit ? '编辑公告' : '发布新公告',
      className: 'modal-notice',
      content: `<form class="adm-notice-form" id="adm-notice-form" novalidate>
        <label class="field"><span>公告标题 <em>1–40 个字</em></span>
          <input name="title" maxlength="40" value="${esc(cur.title)}" placeholder="例如：本周六晚 10 点维护通知" required>
        </label>
        <label class="field"><span>公告内容 <em>1–300 个字，会展示在顶栏公告条与公告列表里</em></span>
          <textarea name="body" rows="4" maxlength="300" placeholder="写清楚时间、影响范围和需要大家注意的事～" required>${esc(cur.body)}</textarea>
        </label>
        <div class="field"><span>公告类型</span>
          <div class="adm-notice-tones" role="radiogroup" aria-label="公告类型">
            ${NOTICE_TONES.map(([val, label, ico]) => `<label class="adm-notice-tone tone-${val}${cur.tone === val ? ' is-on' : ''}">
              <input type="radio" name="tone" value="${val}" ${cur.tone === val ? 'checked' : ''}><span>${icon(ico)} ${label}</span>
            </label>`).join('')}
          </div>
        </div>
        <div class="adm-notice-checks">
          <label class="adm-check"><input type="checkbox" name="pinned" ${cur.pinned ? 'checked' : ''}><span>置顶展示（排在公告条最前面）</span></label>
          <label class="adm-check"><input type="checkbox" name="active" ${cur.active ? 'checked' : ''}><span>立即发布（取消勾选则先存为草稿）</span></label>
        </div>
        <p class="form-error" data-form-error></p>
        <div class="adm-form-actions">
          <button class="btn btn-paper" type="button" data-modal-cancel>取消</button>
          <button class="btn btn-ink" type="submit">${icon(isEdit ? 'check' : 'send')} ${isEdit ? '保存修改' : '发布公告'}</button>
        </div>
      </form>`,
      onMount(body, modal) {
        const form = body.querySelector('#adm-notice-form');
        const errEl = body.querySelector('[data-form-error]');
        body.querySelectorAll('.adm-notice-tone').forEach((lab) => {
          lab.addEventListener('click', () => {
            body.querySelectorAll('.adm-notice-tone').forEach((x) => x.classList.remove('is-on'));
            lab.classList.add('is-on');
          });
        });
        body.querySelector('[data-modal-cancel]')?.addEventListener('click', () => modal.close());
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          errEl.textContent = '';
          const fd = new FormData(form);
          const title = String(fd.get('title') || '').trim();
          const text = String(fd.get('body') || '').trim();
          if (!title) {
            errEl.textContent = '公告标题不能为空';
            return;
          }
          if (!text) {
            errEl.textContent = '公告内容不能为空';
            return;
          }
          const payload = {
            title,
            body: text,
            tone: String(fd.get('tone') || 'info'),
            pinned: form.querySelector('[name="pinned"]')?.checked ? 1 : 0,
            active: form.querySelector('[name="active"]')?.checked ? 1 : 0,
          };
          const btn = form.querySelector('button[type="submit"]');
          btn.disabled = true;
          try {
            if (isEdit) await api(`/admin/announcements/${item.id}`, { method: 'PUT', body: payload });
            else await api('/admin/announcements', { method: 'POST', body: payload });
            modal.close();
            toast(isEdit ? '公告已更新' : (payload.active ? '公告已发布，前台顶栏会立即显示' : '公告已存为草稿'), 'success', 3200);
            await syncPublicNotices();
            load();
          } catch (err) {
            errEl.textContent = err.message || '保存失败，请稍后再试';
            btn.disabled = false;
          }
        });
        setTimeout(() => form.querySelector('[name="title"]')?.focus(), 60);
      },
    });
  };

  const renderNotices = async (signal) => {
    const res = await api('/admin/announcements', { signal });
    const items = Array.isArray(res.items) ? res.items : [];
    view.notices = items;
    const toneOf = (t) => NOTICE_TONES.find(([k]) => k === t) || NOTICE_TONES[0];
    const list = items.length
      ? items
          .map((n) => {
            const [, toneLabel, toneIco] = toneOf(n.tone);
            return `<article class="adm-notice-row${n.active ? '' : ' is-off'}">
              <div class="adm-notice-main">
                <div class="adm-notice-tags">
                  ${badge(toneLabel, `is-tone-${n.tone}`, toneIco)}
                  ${n.pinned ? badge('置顶', 'is-public', 'layers') : ''}
                  ${n.active ? badge('展示中', 'is-ok') : badge('未启用', 'is-off')}
                </div>
                <h4>${esc(n.title)}</h4>
                <p>${esc(n.body)}</p>
                <small>${esc(n.author_name || '管理员')} · 发布于 ${esc(fmtDateTime(n.created_at))}${n.updated_at && n.updated_at !== n.created_at ? ` · 更新于 ${esc(fmtDateTime(n.updated_at))}` : ''}</small>
              </div>
              <div class="adm-row-actions">
                <button class="btn btn-paper btn-sm" type="button" data-notice-edit="${n.id}">${icon('edit')} 编辑</button>
                <button class="btn btn-paper btn-sm" type="button" data-notice-pin="${n.id}">${icon('layers')} ${n.pinned ? '取消置顶' : '置顶'}</button>
                <button class="btn btn-paper btn-sm" type="button" data-notice-toggle="${n.id}">${icon(n.active ? 'lock' : 'globe')} ${n.active ? '停用' : '启用'}</button>
                <button class="icon-btn sm danger" type="button" data-notice-del="${n.id}" title="删除公告" aria-label="删除公告《${esc(n.title)}》">${icon('trash')}</button>
              </div>
            </article>`;
          })
          .join('')
      : `<div class="adm-card">${emptyState({
          iconName: 'bell',
          title: '还没有发布过公告',
          text: '维护通知、活动消息、新功能上线……写一条公告，前台顶栏会立即展示给所有访客。',
          action: `<button class="btn btn-ink" type="button" data-notice-new>${icon('plus')} 发布第一条公告</button>`,
        })}</div>`;

    return `<div class="adm-view">
      <section class="adm-card adm-notice-hero">
        <div>
          <span class="hand-tag">NOTICE BOARD</span>
          <h3>发布管理 · 站点公告</h3>
          <p>公告会显示在所有页面的顶栏公告条上，置顶的排最前面；点击公告条可以查看全部公告。也可以继续在「站点设置」里使用旧版单条公告，两者会同时生效，但公告列表优先展示。</p>
        </div>
        <div class="adm-notice-hero-side">
          <div class="adm-notice-count"><b>${fmtNum(res.active || 0)}</b><span>条展示中 / 共 ${fmtNum(res.total || items.length)} 条</span></div>
          <button class="btn btn-ink" type="button" data-notice-new>${icon('plus')} 发布新公告</button>
        </div>
      </section>
      <div class="adm-notice-list">${list}</div>
    </div>`;
  };

  const bindNotices = () => {
    mainEl.querySelectorAll('[data-notice-new]').forEach((btn) => btn.addEventListener('click', () => openNoticeModal(null)));
    const find = (id) => (view.notices || []).find((x) => Number(x.id) === Number(id));
    mainEl.querySelectorAll('[data-notice-edit]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const item = find(btn.dataset.noticeEdit);
        if (item) openNoticeModal(item);
      })
    );
    const patch = async (item, body, okText) => {
      try {
        await api(`/admin/announcements/${item.id}`, { method: 'PUT', body });
        toast(okText, 'success', 2600);
        await syncPublicNotices();
        load();
      } catch (err) {
        toast(err.message || '操作失败，请稍后再试', 'error');
      }
    };
    mainEl.querySelectorAll('[data-notice-pin]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const item = find(btn.dataset.noticePin);
        if (item) patch(item, { pinned: item.pinned ? 0 : 1 }, item.pinned ? '已取消置顶' : '已置顶这条公告');
      })
    );
    mainEl.querySelectorAll('[data-notice-toggle]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const item = find(btn.dataset.noticeToggle);
        if (item) patch(item, { active: item.active ? 0 : 1 }, item.active ? '已停用，前台不再展示' : '已启用，前台会立即展示');
      })
    );
    mainEl.querySelectorAll('[data-notice-del]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const item = find(btn.dataset.noticeDel);
        if (!item) return;
        const ok = await confirmDialog({
          title: `删除公告《${item.title}》？`,
          message: '删除后前台顶栏将不再展示这条公告，无法恢复。',
          confirmText: '确认删除',
          cancelText: '先留着',
          danger: true,
          iconName: 'trash',
        });
        if (!ok) return;
        try {
          await api(`/admin/announcements/${item.id}`, { method: 'DELETE' });
          toast('公告已删除', 'success');
          await syncPublicNotices();
          load();
        } catch (err) {
          toast(err.message || '删除失败，请稍后再试', 'error');
        }
      })
    );
  };

  /* ----------------------------- 存储空间 ----------------------------- */

  const renderStorage = async (signal) => {
    const res = await api('/admin/storage', { signal });
    const areas = Array.isArray(res.areas) ? res.areas : [];
    const total = Number(res.total_bytes) || 0;
    const maxArea = Math.max(1, ...areas.map((a) => Number(a.bytes) || 0));
    const logical = res.logical || { used: 0, capacity: 0 };
    const pct = logical.capacity > 0 ? Math.min(100, (logical.used / logical.capacity) * 100) : 0;
    const counts = res.counts || {};
    const users = Array.isArray(res.users) ? res.users : [];

    const statHtml = [
      ['database', 'c1', '站点磁盘占用', fmtBytes(total), 'storage 目录实际占用（含数据库、日志、临时文件）'],
      ['folder', 'c2', '用户逻辑用量', fmtBytes(logical.used || 0), `配额总量 ${fmtBytes(logical.capacity || 0)} · 已用 ${pct.toFixed(1)}%`],
      ['image', 'c3', '图纸与上传', `${fmtNum(counts.patterns)} / ${fmtNum(counts.uploads)}`, `张图纸 · 张上传原图 · 操作记录 ${fmtNum(counts.ops)} 条`],
      ['chat', 'c4', '会话与日志', `${fmtNum(counts.sessions)} / ${fmtNum(counts.logs)}`, `条登录会话 · 条操作日志 · 消息 ${fmtNum(counts.messages)} 条`],
    ]
      .map(
        ([ico, cls, label, value, sub]) => `<div class="adm-stat">
          <span class="adm-stat-ico ${cls}">${icon(ico)}</span>
          <div class="adm-stat-info"><b>${esc(value)}</b><span>${esc(label)}</span><small>${esc(sub)}</small></div>
        </div>`
      )
      .join('');

    const areasHtml = areas.length
      ? areas
          .map((a) => {
            const b = Number(a.bytes) || 0;
            const share = Math.round((b / maxArea) * 100);
            return `<div class="adm-area-row">
              <span class="adm-area-label">${esc(a.label || a.key)}</span>
              <span class="adm-area-size">${fmtBytes(b)}</span>
              <div class="adm-area-bar"><i style="width:${b ? Math.max(3, share) : 0}%"></i></div>
            </div>`;
          })
          .join('')
      : emptyState({ iconName: 'database', title: '还没有文件占用记录', text: '等有用户上传图纸或产生日志后，这里会显示各项占用。' });

    const usersHtml = users.length
      ? `<div class="adm-table-wrap"><div class="adm-table-scroll"><table class="adm-table is-compact">
          <thead><tr><th>用户</th><th>存储用量</th><th>使用比例</th><th>操作</th></tr></thead>
          <tbody>${users
            .map((u) => {
              const p2 = Number(u.percent) || 0;
              return `<tr>
                <td><div class="adm-user-cell">${avatar(u, 'sm')}<div><b>${esc(u.display_name)}</b><span>@${esc(u.username)}</span></div></div></td>
                <td><b style="font-size:13px">${fmtBytes(u.used || 0)}</b><small>/ ${fmtBytes(u.quota || 0)}</small></td>
                <td><div class="adm-usage"><div class="adm-usage-bar ${p2 >= 85 ? 'is-warn' : ''}"><i style="width:${Math.max(3, Math.min(100, p2))}%"></i></div><span>${p2.toFixed(1)}%</span></div></td>
                <td><button class="btn btn-paper btn-sm" type="button" data-goto-user="${esc(u.username)}">${icon('sliders')} 调整配额</button></td>
              </tr>`;
            })
            .join('')}</tbody>
        </table></div></div>`
      : `<div class="adm-card">${emptyState({ iconName: 'users', title: '还没有用户存储数据', text: '等有用户注册并上传图纸后，这里会显示每个人的空间占用。' })}</div>`;

    const chips = [
      ['图纸', counts.patterns],
      ['上传原图', counts.uploads],
      ['操作记录', counts.ops],
      ['协作消息', counts.messages],
      ['登录会话', counts.sessions],
      ['操作日志', counts.logs],
    ]
      .map(([label, n]) => `<span class="adm-count-chip">${label} <b>${fmtNum(n || 0)}</b></span>`)
      .join('');

    return `<div class="adm-view">
      <div class="adm-stats is-four">${statHtml}</div>

      <div class="adm-two-col is-even">
        <section class="adm-card">
          <div class="adm-card-head"><h3>文件占用分布<small>storage 目录</small></h3><span class="adm-muted">合计 ${fmtBytes(total)}</span></div>
          <div class="adm-area-list">${areasHtml}</div>
        </section>
        <section class="adm-card">
          <div class="adm-card-head"><h3>存储维护</h3></div>
          <div class="adm-maint">
            <div class="adm-maint-item">
              <div><b>清理过期登录会话</b><small>删除 sessions 表里已经过期的登录记录，正在使用中的账号不受影响。</small></div>
              <button class="btn btn-paper btn-sm" type="button" data-maint="sessions">${icon('refresh')} 立即清理</button>
            </div>
            <div class="adm-maint-item">
              <div><b>清理临时文件</b><small>清掉 2 小时前遗留在 storage/tmp 的中间文件，释放磁盘空间。</small></div>
              <button class="btn btn-paper btn-sm" type="button" data-maint="tmp">${icon('trash')} 立即清理</button>
            </div>
          </div>
          <div class="adm-count-chips">${chips}</div>
        </section>
      </div>

      <section class="adm-card">
        <div class="adm-card-head"><h3>用户存储排行榜</h3><span class="adm-muted">逻辑用量 ${fmtBytes(logical.used || 0)} / 配额 ${fmtBytes(logical.capacity || 0)}</span></div>
        ${usersHtml}
      </section>
    </div>`;
  };

  const bindStorage = () => {
    mainEl.querySelectorAll('[data-maint]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const action = btn.dataset.maint;
        const isSessions = action === 'sessions';
        const ok = await confirmDialog({
          title: isSessions ? '清理过期登录会话？' : '清理临时文件？',
          message: isSessions
            ? '只会删除已经过期的登录记录，正在使用中的账号不会被退出。'
            : '只会删除 2 小时前遗留在临时目录里的文件，已经保存的图纸和封面不受影响。',
          confirmText: '开始清理',
          cancelText: '取消',
          iconName: 'trash',
        });
        if (!ok) return;
        btn.disabled = true;
        try {
          const r = await api('/admin/maintenance', { method: 'POST', body: { action } });
          toast(r.message || '已清理', 'success', 4200);
          await load();
        } catch (err) {
          toast(err.message || '清理失败，请稍后再试', 'error');
          btn.disabled = false;
        }
      })
    );
  };

  /* ----------------------------- 站点设置 ----------------------------- */

  const renderSettings = async (signal) => {
    const res = await api('/admin/settings', { signal });
    const s = res.settings || {};

    return `<div class="adm-view">
      <form class="adm-settings-form" data-settings-form novalidate>
        <section class="adm-card">
          <div class="adm-sec-head">
            <b>${icon('sparkles')} 站点信息</b>
            <small>显示在页面标题、页脚与顶栏公告里的内容，保存后立即生效。</small>
          </div>
          <div class="adm-field-grid">
            <label class="field"><span>站点名称 <em>1–20 个字</em></span><input name="site_name" maxlength="20" value="${esc(s.site_name || '')}" required></label>
            <label class="field"><span>站点标语 <em>最多 60 个字</em></span><input name="site_tagline" maxlength="60" value="${esc(s.site_tagline || '')}"></label>
            <label class="field adm-field-wide"><span>顶栏公告 <em>最多 200 个字，留空则不显示公告条</em></span>
              <textarea name="announcement" rows="3" maxlength="200" placeholder="比如：本周六晚上 10 点维护，拼豆不迷路～">${esc(s.announcement || '')}</textarea>
            </label>
          </div>
        </section>

        <section class="adm-card">
          <div class="adm-sec-head">
            <b>${icon('users')} 注册与存储</b>
            <small>控制新用户能否注册，以及默认的豆仓容量、单张上传上限与图纸尺寸范围。</small>
          </div>
          <label class="adm-switch-row">
            <span class="switch"><input type="checkbox" name="registration_open" ${s.registration_open === '1' ? 'checked' : ''}><span class="switch-track"><span class="switch-knob"></span></span></span>
            <span><b>开放新用户注册</b><small>关闭后，注册接口会直接拒绝新账号；已经注册的用户仍然可以正常登录与创作。</small></span>
          </label>
          <div class="adm-field-grid">
            <label class="field"><span>新用户默认配额 <em>10–10240 MB</em></span><input name="quota_mb" type="number" min="10" max="10240" step="10" value="${esc(s.quota_mb || '100')}" required></label>
            <label class="field"><span>单张图片上传上限 <em>1–64 MB</em></span><input name="max_upload_mb" type="number" min="1" max="64" step="0.5" value="${esc(s.max_upload_mb || '8')}" required></label>
            <label class="field"><span>图纸最小边长 <em>4–64 格</em></span><input name="min_dimension" type="number" min="4" max="64" step="1" value="${esc(s.min_dimension || '8')}" required></label>
            <label class="field"><span>图纸最大边长 <em>16–256 格</em></span><input name="max_dimension" type="number" min="16" max="256" step="1" value="${esc(s.max_dimension || '128')}" required></label>
          </div>
        </section>

        <p class="form-error" data-settings-error></p>
        <div class="adm-settings-actions">
          <span class="adm-save-hint">${icon('info')} 设置会写入数据库并立即生效；已经注册的用户配额不会跟着变化，可以在「用户管理」里单独调整。</span>
          <button class="btn btn-paper" type="button" data-settings-reset>放弃修改</button>
          <button class="btn btn-ink" type="submit">${icon('check')} 保存设置</button>
        </div>
      </form>
    </div>`;
  };

  const bindSettings = () => {
    const form = mainEl.querySelector('[data-settings-form]');
    if (!form) return;
    mainEl.querySelector('[data-settings-reset]')?.addEventListener('click', () => load());
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = mainEl.querySelector('[data-settings-error]');
      errEl.textContent = '';
      const fd = new FormData(form);
      const payload = {
        site_name: String(fd.get('site_name') || '').trim(),
        site_tagline: String(fd.get('site_tagline') || '').trim(),
        announcement: String(fd.get('announcement') || '').trim(),
        registration_open: form.querySelector('[name="registration_open"]')?.checked ? '1' : '0',
        quota_mb: Number(fd.get('quota_mb')),
        max_upload_mb: Number(fd.get('max_upload_mb')),
        max_dimension: Number(fd.get('max_dimension')),
        min_dimension: Number(fd.get('min_dimension')),
      };
      if (!payload.site_name) {
        errEl.textContent = '站点名称不能为空';
        return;
      }
      if (!Number.isFinite(payload.min_dimension) || !Number.isFinite(payload.max_dimension) || payload.min_dimension >= payload.max_dimension) {
        errEl.textContent = '图纸最小边长需要小于最大边长';
        return;
      }
      const btn = form.querySelector('button[type="submit"]');
      btn.disabled = true;
      try {
        const r = await api('/admin/settings', { method: 'PUT', body: payload });
        const sv = r.settings || payload;
        Object.assign(state.config, {
          site_name: sv.site_name,
          site_tagline: sv.site_tagline,
          announcement: sv.announcement,
          registration_open: sv.registration_open === '1',
          quota_mb: Number(sv.quota_mb),
          max_upload_mb: Number(sv.max_upload_mb),
          max_dimension: Number(sv.max_dimension),
          min_dimension: Number(sv.min_dimension),
        });
        // 让顶栏公告条与注册开关立刻按新设置呈现
        try {
          sessionStorage.removeItem('pindou_notice_off');
        } catch (err) {
          /* 忽略隐私模式 */
        }
        mountHeader('');
        toast('站点设置已保存并立即生效', 'success');
        await load();
      } catch (err) {
        errEl.textContent = err.message || '保存失败，请稍后再试';
        btn.disabled = false;
      }
    });
  };

  /* ----------------------------- 操作日志 ----------------------------- */

  const renderLogs = async (signal) => {
    const p = stateByTab.logs;
    const res = await api('/admin/logs' + toQuery({ page: p.page }), { signal });
    const items = res.items || [];

    const table = items.length
      ? `<div class="adm-table-wrap"><div class="adm-table-scroll"><table class="adm-table">
          <thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>详情</th><th>IP</th></tr></thead>
          <tbody>${items
            .map((l) => {
              const meta = ACTION_META[l.action] || [l.action || '操作', ''];
              const target = l.target_type ? `<span class="adm-log-target">${esc(l.target_type)}${l.target_id ? ` #${esc(l.target_id)}` : ''}</span>` : '';
              return `<tr>
                <td><span class="adm-muted">${fmtDateTime(l.created_at)}</span></td>
                <td><b style="font-size:13px">${esc(l.actor_name || '系统')}</b>${l.user_id ? `<small>ID ${l.user_id}</small>` : ''}</td>
                <td>${badge(meta[0], meta[1])}</td>
                <td><div class="adm-log-detail">${esc(l.detail || '—')}${target}</div></td>
                <td><span class="adm-log-ip">${esc(l.ip || '—')}</span></td>
              </tr>`;
            })
            .join('')}</tbody>
        </table></div></div>`
      : `<div class="adm-card">${emptyState({ iconName: 'list', title: '还没有操作日志', text: '登录、改密、后台操作等事件都会记录在这里，方便回溯。' })}</div>`;

    return `<div class="adm-view">
      <div class="adm-card-head" style="margin-bottom:0">
        <h3>操作日志<small>最近 25 条 / 页，倒序排列</small></h3>
        <span class="adm-muted">共 ${fmtNum(res.total || 0)} 条记录</span>
      </div>
      ${table}
      ${pager(res, 'logs')}
    </div>`;
  };

  /* ----------------------------- 绑定分发 ----------------------------- */

  const bindTab = () => {
    if (tab === 'users') bindUsers();
    else if (tab === 'bans') bindBans();
    else if (tab === 'patterns') bindPatterns();
    else if (tab === 'notices') bindNotices();
    else if (tab === 'storage') bindStorage();
    else if (tab === 'settings') bindSettings();
  };

  /* ----------------------------- 启动 ----------------------------- */

  const boot = () => {
    currentAbort?.abort();
    if (!state.user) {
      renderGate();
      return;
    }
    if (state.user.role !== 'admin') {
      renderDenied();
      return;
    }
    renderShell();
    load();
  };

  const onAuth = () => {
    if (disposed) return;
    if (!state.user || state.user.role !== 'admin' || !root.querySelector('.admin-main')) {
      boot();
      return;
    }
    const chip = root.querySelector('.adm-me');
    if (chip) chip.innerHTML = meChip();
  };

  root.addEventListener('click', onRootClick);
  window.addEventListener('pindou:auth', onAuth);
  ctx?.setCleanup?.(() => {
    disposed = true;
    currentAbort?.abort();
    root.removeEventListener('click', onRootClick);
    window.removeEventListener('pindou:auth', onAuth);
  });

  readQuery();
  try {
    ctx?.setTitle?.(`管理后台 · ${state.config?.site_name || '豆纸铺'}`);
  } catch (err) {
    /* 忽略标题设置失败 */
  }
  boot();
}
