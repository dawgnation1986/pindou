/**
 * 豆纸铺 · 前端入口与路由
 * 原生 ES Modules + History API，无框架依赖。
 */
import { initState, state } from './state.js';
import { icon, esc, mountHeader, siteFooter, closeAllModals } from './ui.js';
import { renderHome } from './home.js';
import { renderExplore, renderPatternView } from './explore.js';
import { renderStudio } from './studio.js';
import { renderCreate } from './create.js';
import { renderEditor } from './editor.js';
import { renderAdmin } from './admin.js';
import { renderInstall } from './install.js';
import { renderFriends, renderMessages, renderUserPage } from './social.js';
import { applyStoredTheme, syncThemeFromUser, openThemeModal } from './theme.js';

// 首屏渲染前先套用本机保存的外观（配色 / 底纹），避免闪一下默认主题
applyStoredTheme();

const defaultTitle = () => `${state.config?.site_name || '豆纸铺'} · ${state.config?.site_tagline || '把喜欢的瞬间拼成一颗一颗的小确幸'}`;
const app = document.getElementById('app');
const routeBar = document.getElementById('route-bar');

/**
 * 首次进入的站内路由：
 * 当服务器没有配置 SPA 回退（例如 Nginx 直接返回 404.html）时，
 * 404 页面会把原地址编码进 ?__r= 参数再回到首页，这里把它还原成真实路径。
 */
function resolveInitialRoute() {
  try {
    const u = new URL(location.href);
    const r = u.searchParams.get('__r');
    if (r && r.startsWith('/') && !r.startsWith('//')) {
      history.replaceState({}, '', r);
      return r;
    }
  } catch (err) {
    /* 忽略：按当前地址渲染 */
  }
  return location.pathname + location.search + location.hash;
}

let currentCleanup = null;
let navSeq = 0;
let currentPath = resolveInitialRoute();

function startProgress() {
  if (!routeBar) return;
  routeBar.classList.remove('is-done');
  routeBar.classList.add('is-active');
}

function stopProgress() {
  if (!routeBar) return;
  routeBar.classList.remove('is-active');
  routeBar.classList.add('is-done');
  setTimeout(() => routeBar.classList.remove('is-done'), 420);
}

function setCleanup(fn) {
  currentCleanup = typeof fn === 'function' ? fn : null;
}

function setTitle(title) {
  document.title = title ? String(title) : defaultTitle();
}

function runCleanup() {
  if (currentCleanup) {
    try {
      currentCleanup();
    } catch (err) {
      /* 单个页面清理失败不影响切换 */
    }
    currentCleanup = null;
  }
}

function notFound(root) {
  root.innerHTML = `
    <div class="page notfound-page">
      <header id="site-header"></header>
      <main class="container page-main">
        <div class="access-denied">
          <div class="denied-illo">${icon('compass')}</div>
          <span class="hand-tag">LOST IN PAPER</span>
          <h1>这一页好像被风吹走了</h1>
          <p>链接可能写错了，或者这张图纸被主人收进了抽屉。回首页重新铺开一张吧。</p>
          <div class="denied-actions">
            <a class="btn btn-ink" href="/" data-link>${icon('arrowLeft')} 回到首页</a>
            <a class="btn btn-paper" href="/explore" data-link>${icon('compass')} 去创作广场</a>
          </div>
        </div>
      </main>
      ${siteFooter()}
    </div>`;
  mountHeader('');
}

/**
 * 解析路径并渲染对应页面。
 * @param {string} target 形如 /studio/12?room=xxx 的站内地址
 * @param {boolean} push 是否写入浏览历史
 */
async function render(target, push = true) {
  const seq = ++navSeq;
  // 页面可以注册离开守卫（例如画室主人离开前的“关闭房间 / 暂时离开”选择）
  const guard = window.__pindouNavGuard;
  if (typeof guard === 'function') {
    let allow = true;
    try {
      allow = await guard(String(target || '/'));
    } catch (err) {
      allow = true;
    }
    if (!allow) {
      if (!push) {
        try {
          history.pushState({}, '', currentPath);
        } catch (err) {
          /* 忽略 */
        }
      }
      return;
    }
  }
  runCleanup();
  closeAllModals();
  stopProgress();
  startProgress();

  let url;
  try {
    url = new URL(target, location.origin);
  } catch (err) {
    url = new URL('/', location.origin);
  }
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const query = url.searchParams;

  if (push) {
    const next = path + (url.search || '') + (url.hash || '');
    if (next !== location.pathname + location.search + location.hash) {
      history.pushState({}, '', next);
    }
  }

  // 每次导航使用独立容器：旧页面即使还有异步收尾，也只会写进已经脱离文档的旧容器
  const view = document.createElement('div');
  view.className = 'route-view';
  // 页面进入过渡：第一次有内容写入时给容器加 is-ready，触发淡入 + 上浮动画
  // （只触发一次，之后同页内的局部重绘不会重复播放）
  let pageReveal = null;
  if (typeof MutationObserver !== 'undefined') {
    pageReveal = new MutationObserver(() => {
      if (view.childNodes.length && !view.classList.contains('is-ready')) {
        view.classList.add('is-ready');
        pageReveal && pageReveal.disconnect();
      }
    });
    pageReveal.observe(view, { childList: true });
  }
  const isFirst = !app.firstChild;
  if (isFirst) app.appendChild(view);
  else app.replaceChildren(view);

  window.scrollTo(0, 0);
  setTitle('');

  const ctx = {
    navigate(to) {
      if (seq !== navSeq) return;
      render(String(to || '/'), true);
    },
    replace(to) {
      if (seq !== navSeq) return;
      render(String(to || '/'), false);
      history.replaceState({}, '', String(to || '/'));
    },
    setCleanup(fn) {
      if (seq !== navSeq) return;
      currentCleanup = typeof fn === 'function' ? fn : null;
    },
    setTitle(title) {
      if (seq !== navSeq) return;
      setTitle(title);
    },
    get query() {
      return query;
    },
    get path() {
      return path;
    },
  };

  try {
    currentPath = location.pathname + location.search + location.hash;
    if (state.config && state.config.installed === false) {
      // 全新站点还没安装：统一进入安装向导
      if (path !== '/install') {
        try {
          history.replaceState({}, '', '/install');
          currentPath = '/install';
        } catch (err) {
          /* 忽略 */
        }
      }
      await renderInstall(view, ctx);
    } else if (path === '/install') {
      await renderInstall(view, ctx);
    } else if (path === '/') {
      await renderHome(view, ctx);
    } else if (path === '/create') {
      await renderCreate(view, ctx);
    } else if (path === '/explore') {
      await renderExplore(view, ctx);
    } else if (path === '/studio') {
      await renderStudio(view, ctx);
    } else if (path === '/friends') {
      await renderFriends(view, ctx, query);
    } else if (path === '/messages') {
      await renderMessages(view, ctx, query);
    } else if (path === '/admin' || path.startsWith('/admin/')) {
      await renderAdmin(view, ctx, query);
    } else {
      let m = path.match(/^\/pattern\/(\d+)$/);
      if (m) {
        await renderPatternView(view, ctx, m[1], query);
      } else if ((m = path.match(/^\/studio\/(\d+)$/))) {
        await renderEditor(view, ctx, m[1], query);
      } else if ((m = path.match(/^\/u\/(\d+)$/))) {
        await renderUserPage(view, ctx, m[1]);
      } else {
        notFound(view);
      }
    }
  } catch (err) {
    if (seq !== navSeq) return;
    console.error('[pindou] 页面渲染出错', err);
    view.innerHTML = `
      <div class="page notfound-page">
        <header id="site-header"></header>
        <main class="container page-main">
          <div class="access-denied">
            <div class="denied-illo">${icon('alert')}</div>
            <span class="hand-tag">SOMETHING WENT WRONG</span>
            <h1>页面开了个小差</h1>
            <p>${esc(err?.message || '刷新一下再试试，或者先回首页。')}</p>
            <div class="denied-actions">
              <button class="btn btn-ink" type="button" data-reload>${icon('refresh')} 刷新页面</button>
              <a class="btn btn-paper" href="/" data-link>${icon('arrowLeft')} 回到首页</a>
            </div>
          </div>
        </main>
        ${siteFooter()}
      </div>`;
    mountHeader('');
    view.querySelector('[data-reload]')?.addEventListener('click', () => location.reload());
  } finally {
    if (pageReveal) pageReveal.disconnect();
    if (seq === navSeq) {
      stopProgress();
      // 兜底：极少数页面在渲染结束后才填充内容时，也保证容器完成入场
      if (view.childNodes.length && !view.classList.contains('is-ready')) view.classList.add('is-ready');
    }
  }
}

/* ----------------------------- 链接拦截 ----------------------------- */

function shouldHandleLink(a, e) {
  if (!a || e.defaultPrevented) return false;
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
  if (a.target && a.target !== '_self') return false;
  if (a.hasAttribute('download')) return false;
  const raw = a.getAttribute('href');
  if (!raw || raw.startsWith('#') || /^(mailto:|tel:|javascript:|blob:|data:)/i.test(raw)) return false;
  let url;
  try {
    url = new URL(a.href, location.href);
  } catch (err) {
    return false;
  }
  if (url.origin !== location.origin) return false;
  if (/^\/(api|media)(\.php)?\//.test(url.pathname)) return false;
  return true;
}

document.addEventListener('click', (e) => {
  const a = e.target.closest ? e.target.closest('a[href]') : null;
  if (!a) return;
  if (!shouldHandleLink(a, e)) return;
  e.preventDefault();
  const url = new URL(a.href, location.href);
  const target = url.pathname + url.search + url.hash;
  if (target === location.pathname + location.search + location.hash) {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }
  render(target, true);
});

window.addEventListener('popstate', () => {
  render(location.pathname + location.search + location.hash, false);
});

/* 未捕获的接口错误只记录，不打断页面 */
window.addEventListener('unhandledrejection', (e) => {
  if (e.reason && e.reason.name === 'AbortError') e.preventDefault();
});

/* ----------------------------- 启动 ----------------------------- */

async function boot() {
  if (!app) return;
  const loading = app.querySelector('.boot-loading');
  try {
    await initState();
  } catch (err) {
    console.error('[pindou] 初始化失败', err);
  }
  // 登录用户的账号里保存过外观时，以账号设置为准
  try {
    syncThemeFromUser();
  } catch (err) {
    /* 忽略外观同步失败 */
  }
  if (loading) loading.remove();
  render(currentPath, false);
}

/* 登录 / 退出后同步一次外观 */
window.addEventListener('pindou:auth', () => {
  try {
    syncThemeFromUser();
  } catch (err) {
    /* 忽略外观同步失败 */
  }
});

/* 顶栏和豆仓里的“外观与配色”按钮统一在这里打开弹窗 */
window.addEventListener('pindou:open-theme', () => {
  openThemeModal();
});

boot();
