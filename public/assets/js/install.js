/**
 * 安装向导：全新站点第一次打开时，在这里检查运行环境并创建管理员账号。
 * 安装完成后写入 storage/installed.lock，同一套程序不会再次进入安装流程。
 */
import { api } from './api.js';
import { state, setUser, refreshMe, emitAuth } from './state.js';
import { icon, esc, toast, brand, logoMark, spinner } from './ui.js';

export async function renderInstall(root, ctx) {
  ctx?.setTitle?.('安装向导 · 豆纸铺');
  root.innerHTML = `<div class="page install-page">
    <div class="install-bg" aria-hidden="true"></div>
    <div class="install-wrap">
      <div class="install-loading">${spinner('正在检查运行环境…')}</div>
    </div>
  </div>`;

  const wrap = root.querySelector('.install-wrap');
  let status;
  try {
    status = await api('/install/status');
  } catch (err) {
    wrap.innerHTML = `<div class="install-card install-error-card">
      <span class="hand-tag">INSTALL CHECK FAILED</span>
      <h1>安装检查没能完成</h1>
      <p>${esc(err?.message || '连接不上服务，请确认 PHP 服务已经启动。')}</p>
      <div class="install-actions">
        <button class="btn btn-ink" type="button" data-retry>${icon('refresh')} 重新检查</button>
      </div>
    </div>`;
    wrap.querySelector('[data-retry]')?.addEventListener('click', () => renderInstall(root, ctx));
    return;
  }

  if (status.installed || (state.config && state.config.installed === true && status.installed !== false)) {
    state.config.installed = true;
    wrap.innerHTML = `<div class="install-card install-done-card">
      <div class="install-done-art">${logoMark(84)}</div>
      <span class="hand-tag">ALREADY INSTALLED</span>
      <h1>站点已经安装好啦</h1>
      <p>不需要重复安装。${state.user ? '' : '用安装时创建的管理员账号登录，就能进入后台和你的豆仓。'}</p>
      <div class="install-actions">
        ${state.user
          ? `<a class="btn btn-ink" href="/admin" data-link>${icon('shield')} 进入管理后台</a><a class="btn btn-paper" href="/" data-link>${icon('arrowLeft')} 回到首页</a>`
          : `<a class="btn btn-ink" href="/" data-link>${icon('arrowLeft')} 去首页登录</a>`}
      </div>
    </div>`;
    return;
  }

  const checks = Array.isArray(status.checks) ? status.checks : [];
  const defaults = status.defaults || {};
  const ready = !!status.ready;
  const envBad = checks.filter((c) => !c.ok);

  wrap.innerHTML = `
    <div class="install-shell">
      <aside class="install-art">
        <div class="install-art-top">${brand(true)}</div>
        <div class="install-art-mid">
          <span class="hand-tag">WELCOME HOME</span>
          <h1>先铺好这间<br>小小的拼豆铺子</h1>
          <p>三步完成安装：检查环境、创建管理员、写入站点设置。整个过程只在本机完成，不会上传任何数据。</p>
          <ol class="install-steps">
            <li class="${ready ? 'is-ok' : 'is-todo'}"><b>1</b><span>运行环境检查</span><em>${ready ? '通过' : `${envBad.length} 项待处理`}</em></li>
            <li><b>2</b><span>创建管理员账号</span><em>下一步</em></li>
            <li><b>3</b><span>打开管理后台</span><em>完成</em></li>
          </ol>
        </div>
        <div class="install-art-beads" aria-hidden="true">
          <span style="background:#E8786B"></span><span style="background:#F0C060"></span><span style="background:#89A56B"></span><span style="background:#7DAFC2"></span><span style="background:#E99AA8"></span><span style="background:#B08BB5"></span>
        </div>
      </aside>

      <div class="install-main">
        <section class="install-card">
          <div class="install-card-head">
            <div>
              <span class="hand-tag">STEP 1 · ENVIRONMENT</span>
              <h2>运行环境检查</h2>
            </div>
            <span class="install-badge ${ready ? 'is-ok' : 'is-bad'}">${ready ? `${icon('check')} 环境就绪` : `${icon('alert')} 需要处理`}</span>
          </div>
          <ul class="install-checks">
            ${checks
              .map(
                (c) => `<li class="${c.ok ? 'is-ok' : 'is-bad'}">
                  <span class="ins-check-ico">${icon(c.ok ? 'check' : 'x')}</span>
                  <span class="ins-check-text"><b>${esc(c.label)}</b><small>${esc(c.detail || '')}</small></span>
                  <em>${c.ok ? '正常' : '未满足'}</em>
                </li>`
              )
              .join('')}
          </ul>
          ${!ready
            ? `<p class="install-warn">${icon('info')} 还有环境条件没满足，处理后再刷新本页。常见做法：在 php.ini 中打开 <code>pdo_sqlite</code>、<code>gd</code>、<code>mbstring</code> 扩展，并确认 storage 与用户目录可写。</p>`
            : ''}
        </section>

        <section class="install-card">
          <div class="install-card-head">
            <div>
              <span class="hand-tag">STEP 2 · ADMIN ACCOUNT</span>
              <h2>创建管理员与站点信息</h2>
            </div>
          </div>
          <form class="install-form" id="install-form" novalidate>
            <div class="install-grid">
              <label class="field">
                <span>站点名称 <em>1–20 个字</em></span>
                <input name="site_name" maxlength="20" value="${esc(defaults.site_name || '豆纸铺')}" required autocomplete="off">
              </label>
              <label class="field">
                <span>站点标语 <em>选填，最多 60 字</em></span>
                <input name="site_tagline" maxlength="60" value="${esc(defaults.site_tagline || '把喜欢的瞬间，拼成一颗一颗的小确幸')}" autocomplete="off">
              </label>
            </div>
            <fieldset class="install-fieldset">
              <legend>${icon('shield')} 管理员账号</legend>
              <div class="install-grid">
                <label class="field">
                  <span>用户名 <em>3–20 位小写字母 / 数字 / 下划线</em></span>
                  <input name="username" maxlength="20" placeholder="比如 shopkeeper" required autocomplete="username" spellcheck="false">
                </label>
                <label class="field">
                  <span>昵称 <em>显示在画室和后台，最多 16 字</em></span>
                  <input name="display_name" maxlength="16" placeholder="比如 豆铺掌柜" autocomplete="nickname">
                </label>
                <label class="field">
                  <span>密码 <em>6–72 位，记牢它哦</em></span>
                  <input name="password" type="password" maxlength="72" placeholder="至少 6 位" required autocomplete="new-password">
                </label>
                <label class="field">
                  <span>确认密码 <em>再输入一次</em></span>
                  <input name="password2" type="password" maxlength="72" placeholder="两次要一样" required autocomplete="new-password">
                </label>
              </div>
            </fieldset>
            <div class="install-toggles">
              <label class="install-radio-line">
                <input type="checkbox" name="seed_demo" checked>
                <span><b>顺便放入一组演示数据</b><small>包含 demo 等 4 位演示用户与十几张示例图纸，方便先熟悉广场和画室；之后可在后台管理或删除。</small></span>
              </label>
              <label class="install-radio-line">
                <input type="checkbox" name="registration_open" checked>
                <span><b>开放新用户注册</b><small>关闭后只能由管理员在后台创建账号，随时可以再打开。</small></span>
              </label>
            </div>
            <p class="form-error" data-install-error></p>
            <div class="install-actions">
              <button class="btn btn-paper" type="button" data-recheck>${icon('refresh')} 重新检查环境</button>
              <button class="btn btn-ink btn-lg" type="submit" ${ready ? '' : 'disabled'}>${icon('sparkles')} 完成安装并进入后台</button>
            </div>
          </form>
        </section>
        <p class="install-foot">${icon('lock')} 安装完成后会生成 <code>storage/installed.lock</code> 并自动登录管理员账号；你的密码只以哈希形式保存在本地数据库。</p>
      </div>
    </div>`;

  const form = wrap.querySelector('#install-form');
  const errEl = wrap.querySelector('[data-install-error]');
  wrap.querySelector('[data-recheck]')?.addEventListener('click', () => renderInstall(root, ctx));

  const showError = (msg) => {
    if (errEl) errEl.textContent = msg || '';
  };

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (form.dataset.busy) return;
    showError('');
    const fd = new FormData(form);
    const payload = {
      site_name: String(fd.get('site_name') || '').trim(),
      site_tagline: String(fd.get('site_tagline') || '').trim(),
      username: String(fd.get('username') || '').trim().toLowerCase(),
      display_name: String(fd.get('display_name') || '').trim(),
      password: String(fd.get('password') || ''),
      password2: String(fd.get('password2') || ''),
      seed_demo: !!fd.get('seed_demo'),
      registration_open: !!fd.get('registration_open'),
    };
    if (!payload.site_name) {
      showError('先给站点起个名字吧');
      form.querySelector('[name="site_name"]')?.focus();
      return;
    }
    if (!/^[a-z0-9_]{3,20}$/.test(payload.username)) {
      showError('管理员用户名需要 3–20 位，只支持小写字母、数字和下划线');
      form.querySelector('[name="username"]')?.focus();
      return;
    }
    if (payload.password.length < 6) {
      showError('管理员密码至少需要 6 位');
      form.querySelector('[name="password"]')?.focus();
      return;
    }
    if (payload.password !== payload.password2) {
      showError('两次输入的密码不一样，再核对一下');
      form.querySelector('[name="password2"]')?.focus();
      return;
    }
    form.dataset.busy = '1';
    const submitBtn = form.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;
    const originalText = submitBtn ? submitBtn.innerHTML : '';
    if (submitBtn) submitBtn.innerHTML = `${spinner('正在铺好豆纸铺…')}`;
    try {
      const res = await api('/install/run', { method: 'POST', body: payload });
      // 安装成功后当前会话已经登录为管理员
      if (res.user) setUser(res.user);
      state.config.installed = true;
      state.config.site_name = payload.site_name;
      state.config.site_tagline = payload.site_tagline;
      state.config.registration_open = payload.registration_open;
      state.config.demo = payload.seed_demo
        ? { username: 'demo', password: 'pindou123' }
        : null;
      try {
        await refreshMe();
      } catch (err) {
        /* 忽略 */
      }
      emitAuth();
      toast(`安装完成！欢迎你，${res.user?.display_name || payload.username}`, 'success', 3200);
      delete form.dataset.busy;
      if (ctx && typeof ctx.navigate === 'function') ctx.navigate(res.redirect || '/admin');
      else location.href = res.redirect || '/admin';
    } catch (err) {
      delete form.dataset.busy;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = originalText;
      }
      showError(err?.message || '安装没有成功，请稍后再试');
      toast(err?.message || '安装没有成功，请稍后再试', 'error');
      if (err?.code === 'already_installed') {
        state.config.installed = true;
        setTimeout(() => renderInstall(root, ctx), 600);
      }
    }
  });

  setTimeout(() => form?.querySelector('[name="username"]')?.focus(), 80);
}
