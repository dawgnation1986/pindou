import { api } from './api.js';
import { state } from './state.js';
import { icon, esc, fmtNum, mountHeader, siteFooter, patternCard, bindLikeButtons, $, $$ } from './ui.js';

const HEART_MINI = [
  '........',
  '.KK..KK.',
  'KPPKKPPK',
  'KPPPPPPK',
  '.KPPPPK.',
  '..KPPK..',
  '...KK...',
  '........',
];

function miniBeadsHTML(rows = HEART_MINI) {
  const map = { K: '#B7544E', P: '#F08B82', '.': '' };
  return `<div class="mini-beads" style="grid-template-columns:repeat(${rows[0].length},1fr)" aria-hidden="true">${rows
    .join('')
    .split('')
    .map((ch) => `<span class="${ch === '.' ? 'is-empty' : ''}" style="${ch === '.' ? '' : `background:${map[ch] || '#F0C060'}`}"></span>`)
    .join('')}</div>`;
}

function marqueeItems() {
  const items = ['照片一键变图纸', '272 色精准匹配', '多人实时同拼', '像手帐一样好看', '进度自动保存', '灵感广场一键复刻', '专属你的豆仓'];
  return items.map((t) => `<span class="marquee-item">${esc(t)} <i>✦</i></span>`).join('');
}

export async function renderHome(root, ctx) {
  let likeCleanup = null;
  let observer = null;

  root.innerHTML = `
  <div class="page home-page">
    <header id="site-header"></header>
    <main>
      <section class="hero">
        <div class="container hero-grid">
          <div class="hero-copy">
            <div class="hero-eyebrow reveal"><span class="tape-label">${icon('sparkles')} 手帐系 · 在线拼豆画室</span></div>
            <h1 class="hero-title reveal">
              把喜欢的瞬间，<br>拼成一颗一颗的<span class="hero-hl">小确幸<svg viewBox="0 0 220 22" preserveAspectRatio="none" aria-hidden="true"><path d="M4 14C42 4 92 4 128 11c34 6 64 6 88-2" fill="none" stroke="#E9A15B" stroke-width="7" stroke-linecap="round"/><path d="M18 19c46-6 96-5 138-2" fill="none" stroke="#E9A15B" stroke-width="4" stroke-linecap="round" opacity=".65"/></svg></span>。
            </h1>
            <p class="hero-lead reveal">上传一张照片，几秒钟生成带色号的拼豆图纸。可以一个人慢慢拼，也可以喊上朋友，在同一张图纸上实时协作、边拼边聊。</p>
            <div class="hero-cta reveal">
              <a class="btn btn-ink btn-lg" href="/create" data-link>${icon('upload')} 上传照片，生成图纸</a>
              <a class="btn btn-paper btn-lg" href="/explore" data-link>逛逛创作广场 ${icon('arrowRight')}</a>
            </div>
            <div class="hero-trust reveal">
              <span>${icon('check')} 免费开始</span>
              <span>${icon('palette')} 272 色色卡</span>
              <span>${icon('users')} 实时同拼</span>
              <span>${icon('cloudCheck')} 退出自动存进度</span>
            </div>
            <div class="hero-note reveal">
              <svg class="doodle-arrow" viewBox="0 0 96 46" aria-hidden="true"><path d="M4 8c20 16 44 26 78 24M70 20c6 5 10 9 12 12M82 32c-7 2-12 2-17 1" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
              <span>不用装 App，打开浏览器就能拼</span>
            </div>
          </div>
          <div class="hero-art reveal" aria-label="拼豆图纸灵感拼贴">
            <div class="collage-tape tape-a"></div>
            <div class="collage-tape tape-b"></div>
            <div class="collage-card main" data-art="0">
              <div class="collage-img"><div class="img-skeleton"></div></div>
              <div class="collage-caption"><b data-art-title>正在铺开图纸…</b><span>今日份可爱</span></div>
            </div>
            <div class="collage-card side-a" data-art="1">
              <div class="collage-img"><div class="img-skeleton"></div></div>
            </div>
            <div class="collage-card side-b" data-art="2">
              <div class="collage-img"><div class="img-skeleton"></div></div>
            </div>
            <div class="collage-sticker sticker-a"><span class="sticker-star">✦</span> 一颗一颗<br>拼出好心情</div>
            <div class="collage-sticker sticker-b"><span class="sticker-dot"></span> 现在可以<br><b>一起拼</b></div>
            <div class="collage-chip chip-a">${icon('bead')} <span data-hero-beads>2,304 颗豆子</span></div>
            <div class="collage-chip chip-b">${icon('palette')} 15 个颜色</div>
            <div class="collage-doodle doodle-star" aria-hidden="true">✦</div>
            <div class="collage-doodle doodle-flower" aria-hidden="true">✿</div>
            <svg class="collage-doodle doodle-swirl" viewBox="0 0 80 40" aria-hidden="true"><path d="M4 30c14-26 30-26 30-8 0 12-14 10-11 0 4-13 28-22 53-8" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>
          </div>
        </div>
      </section>

      <div class="marquee-band" aria-hidden="true">
        <div class="marquee-track">${marqueeItems()}${marqueeItems()}</div>
      </div>

      <section class="section steps-section">
        <div class="container">
          <div class="section-head reveal">
            <span class="section-kicker">HOW IT WORKS</span>
            <h2 class="section-title">三步，把照片变成<span class="marker">拼豆图纸</span></h2>
            <p class="section-sub">不用学软件，不用自己数格子。把照片交给豆纸铺，剩下的交给我们。</p>
          </div>
          <div class="steps-grid">
            <article class="step-card reveal tilt-l-1">
              <div class="step-num">01</div>
              <div class="step-visual sv-upload">
                <div class="fake-photo"><span class="fake-sun"></span><span class="fake-hill h1"></span><span class="fake-hill h2"></span><div class="fake-photo-plus">${icon('plus')}</div></div>
                <div class="fake-drop">${icon('upload')} 拖入照片</div>
              </div>
              <h3>上传一张照片</h3>
              <p>宠物、朋友、傍晚的云、爱吃的甜点……手边喜欢的照片都可以。支持 JPG / PNG / WebP / GIF。</p>
            </article>
            <div class="step-connector c1" aria-hidden="true"><svg viewBox="0 0 70 30"><path d="M4 20c18-16 36-14 52-4M48 8l9 8-12 3" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
            <article class="step-card reveal tilt-r-1">
              <div class="step-num">02</div>
              <div class="step-visual sv-tune">
                <div class="fake-sliders"><span><i style="width:68%"></i></span><span><i style="width:42%"></i></span><span><i style="width:82%"></i></span></div>
                <div class="fake-swatches">${['#E8786B', '#F0C060', '#89A56B', '#7DAFC2', '#B08BB5', '#E99AA8', '#F5D76E', '#8C5A3C'].map((c) => `<i style="background:${c}"></i>`).join('')}</div>
                <span class="fake-badge">272 色自动匹配</span>
              </div>
              <h3>调一调参数</h3>
              <p>选尺寸、去背景、精简色数，还能加一点抖动让渐变更细腻。实时预览用多少颗、多少色。</p>
            </article>
            <div class="step-connector c2" aria-hidden="true"><svg viewBox="0 0 70 30"><path d="M4 10c20 12 38 14 54 4M48 22l10-8-13-2" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
            <article class="step-card reveal tilt-l-2">
              <div class="step-num">03</div>
              <div class="step-visual sv-share">
                ${miniBeadsHTML()}
                <div class="fake-cursor cur-a">你</div>
                <div class="fake-cursor cur-b">朋友</div>
                <div class="fake-chat"><span>这里用 B13 更好看！</span><span>收到～</span></div>
              </div>
              <h3>进画室开拼</h3>
              <p>自动保存每一步进度。把邀请链接发给朋友，一起在同一张图纸上涂色、聊天、完成它。</p>
            </article>
          </div>
        </div>
      </section>

      <section class="section features-section">
        <div class="container">
          <div class="section-head reveal">
            <span class="section-kicker">MADE WITH CARE</span>
            <h2 class="section-title">不只是“转个图”那么简单</h2>
            <p class="section-sub">从第一颗豆到最后一颗，豆纸铺把拼豆时会遇到的小麻烦都提前想到了。</p>
          </div>
          <div class="bento-grid">
            <article class="bento-card bento-main reveal">
              <div class="bento-copy">
                <span class="bento-chip">${icon('sparkles')} 照片 → 图纸</span>
                <h3>像真豆子一样，<br>每一颗都画给你看</h3>
                <p>图纸按 272 色色卡逐格匹配，预览就是拼好的样子。每 29 格自动画出小板分界线，再也不怕拼串行。</p>
              </div>
              <div class="bento-visual scan-visual" aria-hidden="true">
                <div class="scan-photo"><span></span><i></i><b></b></div>
                <div class="scan-arrow">${icon('arrowRight')}</div>
                <div class="scan-beads">${miniBeadsHTML()}</div>
                <span class="scan-tag">15 色 · 2,304 颗</span>
              </div>
            </article>
            <article class="bento-card bento-colors reveal">
              <span class="bento-chip">${icon('palette')} 拼豆色卡</span>
              <h3><span class="big-number">272</span> 个色号，<br>总有一款适合你的豆</h3>
              <p>A 到 R 十一个色系，从奶油黄到复古红，按真实拼豆色卡匹配。</p>
              <div class="swatch-fan" aria-hidden="true">
                ${['A3', 'A14', 'B14', 'C3', 'D8', 'E4', 'F14', 'G4', 'H13', 'P8', 'R10'].map((code, i, arr) => {
                  const col = state.palette.find((c) => c.code === code)?.hex || ['#F7E36B', '#F26D5B', '#9CD67A', '#7FC8F0', '#C8A6F0', '#F49AB5', '#E96A6A', '#D9A066', '#F5ECD2', '#F4C95D', '#E8786B'][i] ;
                  return `<span style="background:${col}; transform:rotate(${(i - 5) * 7}deg) translateY(${Math.abs(i - 5) * 2}px)"><b>${code}</b></span>`;
                }).join('')}
              </div>
            </article>
            <article class="bento-card bento-collab reveal">
              <span class="bento-chip">${icon('users')} 多人实时协作</span>
              <h3>朋友的光标，<br>就在你的画布上</h3>
              <p>共享邀请链接，大家在同一张图纸上一起改、一起聊。改动实时同步，聊天记录也会留在画室里。</p>
              <div class="collab-demo" aria-hidden="true">
                <div class="cd-avatar a">🧸</div><div class="cd-avatar b">🌷</div><div class="cd-avatar c">🍄</div>
                <span class="cd-online"><i></i> 3 人正在同拼</span>
                <div class="cd-bubble b1">小熊的耳朵交给我！</div>
                <div class="cd-bubble b2">好耶，我负责腮红～</div>
                <div class="cd-cursor c1">豆豆酱</div>
                <div class="cd-cursor c2">小满</div>
              </div>
            </article>
            <article class="bento-card bento-storage reveal">
              <span class="bento-chip">${icon('folder')} 专属豆仓</span>
              <h3>随时退出，<br>进度都在</h3>
              <p>每一笔改动即时保存，下次打开接着拼。</p>
              <div class="storage-demo" aria-hidden="true">
                <div class="sd-head"><span>我的豆仓</span><b>18.6 / 100 MB</b></div>
                <div class="sd-bar"><i style="width:24%"></i></div>
                <div class="sd-files"><span class="sd-file f1">🧸 小熊图纸</span><span class="sd-file f2">🍰 蛋糕图纸</span><span class="sd-file f3">📷 原图</span></div>
              </div>
            </article>
            <article class="bento-card bento-plaza reveal">
              <span class="bento-chip">${icon('compass')} 创作广场</span>
              <h3>灵感不够？<br>去广场逛逛</h3>
              <p>看看大家最近在拼什么，喜欢就一键复刻成自己的图纸，改一改就是新作品。</p>
              <div class="plaza-demo" aria-hidden="true">
                <div class="pd-card p1">${miniBeadsHTML(['.KK..KK.', 'KPPKKPPK', 'KPPPPPPK', '.KPPPPK.', '..KPPK..', '...KK...', '........', '........'])}</div>
                <div class="pd-card p2"><span>🌈</span></div>
                <div class="pd-card p3"><span>🍄</span></div>
                <span class="pd-heart">${icon('heartFill')} 214</span>
              </div>
            </article>
          </div>
        </div>
      </section>

      <section class="section showcase-section">
        <div class="container">
          <div class="section-head row reveal">
            <div>
              <span class="section-kicker">FROM THE COMMUNITY</span>
              <h2 class="section-title">大家最近在拼</h2>
            </div>
            <a class="btn btn-paper" href="/explore" data-link>去广场看更多 ${icon('arrowRight')}</a>
          </div>
          <div class="home-gallery" data-home-showcase>
            ${Array.from({ length: 4 }).map(() => `<div class="pattern-card skeleton-card"><div class="skeleton-cover"></div><div class="skeleton-line"></div><div class="skeleton-line short"></div></div>`).join('')}
          </div>
          <div class="home-stats reveal">
            <div><b data-stat-patterns>—</b><span>幅公开图纸</span></div>
            <i>✦</i>
            <div><b data-stat-creators>—</b><span>位拼豆创作者</span></div>
            <i>✦</i>
            <div><b data-stat-likes>—</b><span>次喜欢</span></div>
            <i>✦</i>
            <div><b data-stat-beads>—</b><span>颗豆子正在被拼起</span></div>
          </div>
        </div>
      </section>

      <section class="section cta-section">
        <div class="container">
          <div class="cta-card reveal">
            <div class="cta-tape t1"></div><div class="cta-tape t2"></div>
            <div class="cta-copy">
              <span class="hand-tag light">READY WHEN YOU ARE</span>
              <h2>今天想把什么<br>拼起来？</h2>
              <p>一张照片、一份心意，或者只是突然冒出来的小灵感。<br>先拼一颗，剩下的交给时间。</p>
              <div class="cta-actions">
                <a class="btn btn-cream btn-lg" href="/create" data-link>${icon('upload')} 上传照片，开始拼</a>
                <a class="btn btn-outline-light btn-lg" href="/explore" data-link>先逛逛广场</a>
              </div>
            </div>
            <div class="cta-art" aria-hidden="true">
              <div class="cta-bead-grid">${miniBeadsHTML(HEART_MINI)}</div>
              <span class="cta-spark s1">✦</span><span class="cta-spark s2">✦</span><span class="cta-spark s3">✿</span>
              <div class="cta-pill">不用注册也能先试玩 ${icon('arrowRight')}</div>
            </div>
          </div>
        </div>
      </section>
    </main>
    ${siteFooter()}
  </div>`;

  mountHeader('home');

  const revealEls = $$('.reveal', root);
  if ('IntersectionObserver' in window) {
    observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('in-view');
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12, rootMargin: '0px 0px -40px 0px' }
    );
    revealEls.forEach((el) => observer.observe(el));
  } else {
    revealEls.forEach((el) => el.classList.add('in-view'));
  }

  // 首页数据：拼贴图、精选图纸与统计
  const fillArt = (cards) => {
    cards.forEach((card, i) => {
      const item = card.__item;
      const holder = card.querySelector('.collage-img');
      if (!item || !holder) return;
      holder.innerHTML = `<img src="${esc(item.cover)}" alt="${esc(item.title)} 拼豆图纸" draggable="false">`;
      const img = holder.querySelector('img');
      img.addEventListener('load', () => holder.classList.add('is-loaded'));
      card.querySelector('[data-art-title]')?.replaceChildren(document.createTextNode(item.title));
    });
  };

  try {
    const data = await api('/home');
    const feats = data.featured || [];
    const cards = $$('.collage-card[data-art]', root);
    const artItems = [feats[0], feats[1], feats[2]];
    cards.forEach((card, i) => {
      card.__item = artItems[i];
    });
    fillArt(cards);
    if (feats[0]) {
      const beadsEl = $('[data-hero-beads]', root);
      if (beadsEl) beadsEl.textContent = `${fmtNum(feats[0].beads)} 颗豆子`;
      const chipB = $('.chip-b', root);
      if (chipB) chipB.innerHTML = `${icon('palette')} ${feats[0].colors_count} 个颜色`;
    }
    const showcase = $('[data-home-showcase]', root);
    const showcaseItems = feats.slice(0, 4);
    showcase.innerHTML = showcaseItems.map((p, i) => patternCard(p, i)).join('');
    likeCleanup = bindLikeButtons(showcase, showcaseItems);
    const stats = data.stats || {};
    const setText = (sel, value) => {
      const el = $(sel, root);
      if (el) el.textContent = value;
    };
    setText('[data-stat-patterns]', fmtNum(stats.patterns));
    setText('[data-stat-creators]', fmtNum(stats.creators));
    setText('[data-stat-likes]', fmtNum(stats.likes));
    setText('[data-stat-beads]', fmtNum(stats.beads));
  } catch (err) {
    $$('.skeleton-card', root).forEach((el) => {
      el.classList.add('is-failed');
      el.innerHTML = `<div class="skeleton-msg">${icon('alert')} 灵感暂时没加载出来，稍后刷新试试</div>`;
    });
    $$('.img-skeleton', root).forEach((el, i) => {
      el.innerHTML = i === 0 ? '<span>图纸加载中…</span>' : '';
    });
  }

  // 展示位在登录状态变化后不需要重绘页面，取消旧点赞监听即可
  const onAuth = () => {
    if (likeCleanup) likeCleanup();
    likeCleanup = null;
    const showcase = $('[data-home-showcase]', root);
    if (showcase && showcase.__items) {
      likeCleanup = bindLikeButtons(showcase, showcase.__items);
    }
  };

  ctx?.setCleanup?.(() => {
    observer?.disconnect();
    likeCleanup?.();
    window.removeEventListener('pindou:auth', onAuth);
  });
}
