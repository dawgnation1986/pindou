import { api } from './api.js';
import { icon, esc, toast, openModal } from './ui.js';

export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (err) {
    /* 继续降级 */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch (err) {
    return false;
  }
}

export function inviteLinkFor(pattern, token = null) {
  const base = `${window.location.origin}/studio/${pattern.id}`;
  const room = pattern.collab_enabled ? pattern.collab_token || token : token && !pattern.collab_token ? token : '';
  return room ? `${base}?room=${encodeURIComponent(room)}` : base;
}

/**
 * 分享与协作设置弹窗。
 * options: { isOwner = true, token = null, onChange(pattern) }
 */
export function openShareModal(pattern, options = {}) {
  const isOwner = options.isOwner !== false;
  const fallbackToken = options.token || null;
  let p = { ...pattern, tags: Array.isArray(pattern.tags) ? pattern.tags : [] };
  let changing = false;

  const modal = openModal({
    className: 'modal-share',
    content: '<div class="share-modal" data-share-body></div>',
    onMount(body, m) {
      const host = body.querySelector('[data-share-body]');

      const render = () => {
        const link = inviteLinkFor(p, fallbackToken);
        host.innerHTML = `
          <div class="share-head">
            <img class="share-thumb" src="${esc(p.cover)}" alt="图纸封面">
            <div>
              <span class="hand-tag">SHARE THE JOY</span>
              <h3>邀请朋友，一起拼这幅</h3>
              <p class="share-title">${esc(p.title)}</p>
            </div>
          </div>
          <div class="share-row">
            <div class="share-row-text">
              <b>${isOwner ? '允许实时协作' : '实时协作进行中'}</b>
              <small>${isOwner ? '关闭后新朋友不能再进入画室，你仍然可以独自编辑。' : '你正在以受邀伙伴的身份一起编辑这幅图纸。'}</small>
            </div>
            <label class="switch" title="${isOwner ? '开启或关闭实时协作' : ''}">
              <input type="checkbox" data-collab-toggle ${p.collab_enabled ? 'checked' : ''} ${isOwner ? '' : 'disabled'}>
              <span class="switch-track"><span class="switch-knob"></span></span>
            </label>
          </div>
          ${isOwner ? `<div class="share-room-pass">
            <div class="share-row-text">
              <b>${icon('lock')} 房间密码</b>
              <small>${p.has_password ? '已开启：朋友打开邀请链接后，需要先输入房间密码才能进入画室。' : '未设置：拿到链接就能进入画室；设置后多一层保护，只有知道密码的伙伴能进来。'}</small>
            </div>
            <form class="share-pass-form" data-pass-form>
              <input type="password" data-pass-input maxlength="32" autocomplete="new-password" placeholder="${p.has_password ? '输入新密码（4–32 位）' : '设置 4–32 位房间密码'}" aria-label="房间密码">
              <button class="btn btn-paper btn-sm" type="submit">${icon('check')} ${p.has_password ? '修改密码' : '设置密码'}</button>
              ${p.has_password ? `<button class="btn btn-paper btn-sm" type="button" data-pass-clear>${icon('x')} 取消密码</button>` : ''}
            </form>
          </div>` : ''}
          <div class="share-link-box ${p.collab_enabled ? '' : 'is-disabled'}">
            <span class="share-link-ico">${icon('link')}</span>
            <input type="text" readonly data-link-input value="${esc(link)}" aria-label="协作邀请链接">
            <button class="btn btn-ink btn-sm" type="button" data-copy-link>${icon('copy')} 复制</button>
          </div>
          <p class="share-hint">${p.collab_enabled
            ? '朋友打开链接、输入一个昵称就能加入画室，不需要注册账号；同屏能看到彼此的光标和聊天。'
            : '协作开关已关闭，现在复制出去的链接对朋友无效；打开开关后即可邀请。'}</p>
          <div class="share-state ${p.visibility === 'public' ? 'is-public' : 'is-private'}">
            ${icon(p.visibility === 'public' ? 'globe' : 'lock')}
            <span>${p.visibility === 'public' ? '已发布到创作广场，所有人都能围观和复刻；协作者仍需邀请链接。' : '目前是私密图纸，只有你和拿到邀请链接的伙伴能看到。'}</span>
          </div>
          <div class="share-actions">
            <button class="btn btn-paper" type="button" data-copy-invite>${icon('copy')} 复制邀请链接</button>
            <button class="btn btn-paper" type="button" data-open-publish>${icon('globe')} ${p.visibility === 'public' ? '管理广场发布' : '发布到创作广场'}</button>
            <button class="btn btn-ink" type="button" data-done>完成</button>
          </div>`;

        const linkInput = host.querySelector('[data-link-input]');
        const copy = async () => {
          const ok = await copyText(linkInput.value);
          toast(ok ? '邀请链接已复制，去发给朋友吧' : '复制没成功，请手动选中链接复制', ok ? 'success' : 'error');
        };
        host.querySelectorAll('[data-copy-link], [data-copy-invite]').forEach((b) => b.addEventListener('click', copy));
        host.querySelector('[data-done]').addEventListener('click', () => m.close());

        const passForm = host.querySelector('[data-pass-form]');
        if (passForm) {
          const savePass = async (password, okMsg) => {
            try {
              const res = await api(`/patterns/${p.id}/room-password`, { method: 'POST', body: { password } });
              p = { ...p, ...res.pattern, tags: res.pattern.tags || [] };
              options.onChange?.(p);
              toast(okMsg, 'success');
              render();
            } catch (err) {
              toast(err.message || '房间密码没保存成功，请重试', 'error');
            }
          };
          passForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const input = passForm.querySelector('[data-pass-input]');
            const value = (input.value || '').trim();
            if (!value) {
              toast(p.has_password ? '想取消密码的话，点右边的「取消密码」' : '先输入一个 4–32 位的房间密码', 'info');
              return;
            }
            if (value.length < 4) {
              toast('房间密码至少需要 4 位', 'error');
              return;
            }
            savePass(value, '房间密码已保存，朋友进画室前要先输密码了');
          });
          passForm.querySelector('[data-pass-clear]')?.addEventListener('click', () => savePass('', '已取消房间密码，拿到邀请链接就能进入画室了'));
        }
        const toggle = host.querySelector('[data-collab-toggle]');
        if (toggle) {
          toggle.addEventListener('change', async () => {
            if (changing) {
              toggle.checked = !toggle.checked;
              return;
            }
            changing = true;
            const enabled = toggle.checked;
            try {
              const res = await api(`/patterns/${p.id}/collab`, { method: 'POST', body: { enabled } });
              p = { ...p, ...res.pattern, tags: res.pattern.tags || [] };
              options.onChange?.(p);
              toast(enabled ? '协作已开启，邀请链接现在生效了' : '协作已关闭，新朋友暂时进不来了', 'success');
            } catch (err) {
              toggle.checked = !enabled;
              toast(err.message || '设置失败，请重试', 'error');
            } finally {
              changing = false;
              render();
            }
          });
        }
        host.querySelector('[data-open-publish]').addEventListener('click', () => {
          openPublishModal(p, {
            onChange(updated) {
              p = { ...p, ...updated };
              options.onChange?.(p);
              render();
            },
          });
        });
      };

      render();
    },
  });
  return modal;
}

/**
 * 发布到创作广场 / 管理发布信息。
 */
export function openPublishModal(pattern, options = {}) {
  let p = { ...pattern, tags: Array.isArray(pattern.tags) ? pattern.tags : [] };
  let busy = false;

  const modal = openModal({
    className: 'modal-publish',
    content: '<div class="publish-modal" data-publish-body></div>',
    onMount(body, m) {
      const host = body.querySelector('[data-publish-body]');

      const render = () => {
        const isPublic = p.visibility === 'public';
        host.innerHTML = `
          <div class="publish-head">
            <div>
              <span class="hand-tag">${isPublic ? 'LIVE IN THE PLAZA' : 'READY TO SHARE?'}</span>
              <h3>${isPublic ? '这幅图纸正在广场上发光' : '把图纸分享到创作广场'}</h3>
              <p>${isPublic ? '修改下面的信息后保存；也可以随时收回成私密图纸。' : '发布后所有人都能在广场看到、喜欢和复刻它。你随时可以收回为私密。'}</p>
            </div>
            <img class="publish-thumb" src="${esc(p.cover)}" alt="图纸封面">
          </div>
          <form class="publish-form" id="publish-form">
            <label class="field">
              <span>图纸标题 <em>${esc((p.title || '').length)}/60</em></span>
              <input name="title" maxlength="60" value="${esc(p.title || '')}" placeholder="给图纸起个让人想点开的名字" required>
            </label>
            <label class="field">
              <span>一句话介绍 <em>选填，最多 300 字</em></span>
              <textarea name="description" rows="3" maxlength="300" placeholder="这幅图纸的灵感、适合的豆子或拼的时候的小提醒…">${esc(p.description || '')}</textarea>
            </label>
            <label class="field">
              <span>标签 <em>用逗号分隔，最多 5 个</em></span>
              <input name="tags" maxlength="80" value="${esc((p.tags || []).join('，'))}" placeholder="可爱，治愈，礼物">
            </label>
            <p class="form-error" data-publish-error></p>
            <div class="publish-actions">
              ${isPublic
                ? `<button class="btn btn-paper" type="button" data-unpublish>${icon('lock')} 收回为私密</button>
                   <a class="btn btn-paper" href="/pattern/${p.id}" data-link data-view-plaza>${icon('eye')} 去广场看看</a>
                   <button class="btn btn-ink" type="submit">${icon('check')} 保存修改</button>`
                : `<button class="btn btn-paper" type="button" data-cancel>再等等</button>
                   <button class="btn btn-ink" type="submit">${icon('sparkles')} 发布到创作广场</button>`}
            </div>
          </form>`;

        const form = host.querySelector('#publish-form');
        const errEl = host.querySelector('[data-publish-error]');
        const titleInput = form.querySelector('[name="title"]');
        const counter = form.querySelector('.field span em');
        titleInput.addEventListener('input', () => {
          if (counter) counter.textContent = `${titleInput.value.length}/60`;
        });
        host.querySelector('[data-cancel]')?.addEventListener('click', () => m.close());
        host.querySelector('[data-view-plaza]')?.addEventListener('click', () => m.close());
        host.querySelector('[data-unpublish]')?.addEventListener('click', async () => {
          if (busy) return;
          busy = true;
          try {
            const res = await api(`/patterns/${p.id}/unpublish`, { method: 'POST' });
            p = { ...p, ...res.pattern, tags: res.pattern.tags || [] };
            options.onChange?.(p);
            toast('已收回为私密，只有你和协作者能看到', 'success');
            render();
          } catch (err) {
            toast(err.message || '操作失败，请重试', 'error');
          } finally {
            busy = false;
          }
        });
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (busy) return;
          const fd = new FormData(form);
          const payload = {
            title: String(fd.get('title') || '').trim(),
            description: String(fd.get('description') || '').trim(),
            tags: String(fd.get('tags') || '').trim(),
          };
          if (!payload.title) {
            errEl.textContent = '标题不能是空的哦';
            titleInput.focus();
            return;
          }
          busy = true;
          errEl.textContent = '';
          const submitBtn = form.querySelector('button[type="submit"]');
          if (submitBtn) submitBtn.disabled = true;
          try {
            const res = await api(`/patterns/${p.id}/publish`, { method: 'POST', body: payload });
            const wasPublic = isPublic;
            p = { ...p, ...res.pattern, tags: res.pattern.tags || [] };
            options.onChange?.(p);
            toast(wasPublic ? '发布信息已经更新' : '发布成功！现在大家都能够在广场看到它了', 'success');
            render();
          } catch (err) {
            errEl.textContent = err.message || '发布失败，请稍后再试';
            if (submitBtn) submitBtn.disabled = false;
          } finally {
            busy = false;
          }
        });
      };

      render();
    },
  });
  return modal;
}
