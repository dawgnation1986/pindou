/**
 * 拼豆闪卡（Collectible Holo Card）：把图纸导出成可以收藏 / 分享的全息闪卡。
 * 两种形式：
 *  - 闪卡 HTML：单个网页文件，内嵌画面与样式，离线可开；立体卡砖厚度 + 全息虹彩 + 拖动旋转 / 轻点翻面
 *  - 闪卡图片 PNG：1080×1512 高清卡面（同一套全息卡面设计），直接保存或分享
 * 卡面只展示图纸、作者与统计，不印任何成就 / 作弊标记，送给朋友更自在。
 */
import { state } from './state.js';
import { esc, fmtNum, fmtDate, openModal, icon, toast } from './ui.js';
import {
  renderPatternArt, boardsCount, estimateMinutes, formatDuration, statsFromCells,
  safeFileName, downloadBlob, normalizeCellStyle,
} from './pixel.js';

const HAND_FONT = '"LXGW WenKai","KaiTi","STKaiti","Microsoft YaHei",sans-serif';
const SANS_FONT = '"Microsoft YaHei","PingFang SC",sans-serif';

function cardData(pattern) {
  const cells = Array.isArray(pattern.cells) ? pattern.cells : [];
  const stats = statsFromCells(cells);
  const W = Number(pattern.width) || 1;
  const H = Number(pattern.height) || 1;
  const owner = pattern.owner || {};
  const me = state.user || {};
  const name = String(owner.display_name || me.display_name || '拼豆搭子').slice(0, 16);
  const username = String(owner.username || me.username || 'pindou');
  const color = String(owner.avatar_color || me.avatar_color || '#8C5A3C');
  const authorId = Number(owner.id || me.id || 0) || 0;
  const tags = (Array.isArray(pattern.tags) ? pattern.tags : String(pattern.tags || '').split(','))
    .map((t) => String(t).trim()).filter(Boolean).slice(0, 4);
  const created = Number(pattern.created_at || pattern.updated_at || 0);
  const date = created ? fmtDate(created) : fmtDate(Math.floor(Date.now() / 1000));
  const mins = estimateMinutes(stats.beads);
  const desc = String(pattern.description || '').replace(/\s+/g, ' ').trim().slice(0, 56);
  return {
    id: Number(pattern.id) || 0,
    serial: String(Number(pattern.id) || 0).padStart(4, '0'),
    title: String(pattern.title || '未命名图纸').slice(0, 60),
    desc,
    tags,
    W, H,
    beads: stats.beads,
    colors: stats.colors,
    boards: boardsCount(W, H),
    timeText: formatDuration(mins).replace(/^约\s*/, '约 '),
    name,
    username,
    authorId,
    color,
    initial: Array.from(name)[0] || '豆',
    date,
    style: normalizeCellStyle(pattern.cell_style || 'bead'),
  };
}

/** 把图纸画面渲染到一个透明背景的 canvas 上（保留豆子样式；小格子自动用纯色圆点保真） */
function renderCardArt(pattern, maxPx = 860) {
  const W = Number(pattern.width) || 1;
  const H = Number(pattern.height) || 1;
  const cells = Array.isArray(pattern.cells) ? pattern.cells.map((v) => Number(v)) : [];
  const maxDim = Math.max(W, H, 1);
  const cell = Math.max(4, Math.min(28, Math.floor(maxPx / maxDim)));
  const canvas = document.createElement('canvas');
  renderPatternArt(canvas, { width: W, height: H, cells }, {
    palette: state.palette,
    cellSize: cell,
    background: false,
    grid: false,
    style: normalizeCellStyle(pattern.cell_style || 'bead'),
  });
  return canvas;
}

function rr(ctx, x, y, w, h, r) {
  const q = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + q, y);
  ctx.arcTo(x + w, y, x + w, y + h, q);
  ctx.arcTo(x + w, y + h, x, y + h, q);
  ctx.arcTo(x, y + h, x, y, q);
  ctx.arcTo(x, y, x + w, y, q);
  ctx.closePath();
}

function fitSize(ctx, text, maxWidth, base, weight, family) {
  let size = base;
  ctx.font = `${weight} ${size}px ${family}`;
  while (size > base * 0.55 && ctx.measureText(text).width > maxWidth) {
    size -= 2;
    ctx.font = `${weight} ${size}px ${family}`;
  }
  return size;
}

function ellipsis(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let s = String(text);
  while (s.length > 1 && ctx.measureText(`${s}…`).width > maxWidth) s = s.slice(0, -1);
  return `${s}…`;
}

function subLine(d) {
  const parts = [];
  if (d.tags.length) parts.push(d.tags.map((t) => `#${t}`).join(' '));
  if (d.desc) parts.push(d.desc);
  return parts.join(' · ') || '一颗一颗拼出来的小确幸';
}

function statList(d) {
  return [
    [`${d.W}×${d.H}`, '格数'],
    [fmtNum(d.beads), '颗豆子'],
    [String(d.colors), '个颜色'],
    [String(d.boards), '块小板'],
  ];
}

/* ------------------------------------------------------------------ */
/* HTML 闪卡（自包含单文件：立体卡砖 + 全息虹彩 + 拖动旋转 / 轻点翻面）      */
/* ------------------------------------------------------------------ */

export function buildFlashcardHtml(pattern) {
  const d = cardData(pattern);
  const art = renderCardArt(pattern, 900).toDataURL('image/png');
  const sub = subLine(d);
  const statsHtml = statList(d)
    .map(([value, label]) => `<li><b>${esc(value)}</b><span>${esc(label)}</span></li>`)
    .join('');
  const backStats = `${d.W}×${d.H} 格 · ${fmtNum(d.beads)} 颗豆子 · ${d.colors} 个颜色 · ${d.boards} 块小板`;
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(d.title)} · 拼豆闪卡 · 豆纸铺</title>
<style>
:root{--ink:#2E1C12;--ink2:#6B4A32;--paper:#F7EDDD;--cream:#FFFBF3;--brown:#8C5A3C;--slab:22px;--mx:50%;--my:36%;--art:url("${art}")}
*{box-sizing:border-box}
html,body{height:100%}
body{margin:0;min-height:100svh;color:#f4ead9;font-family:${SANS_FONT};background:radial-gradient(ellipse at 50% 38%,#2b1b44 0,#140d24 52%,#09060f 100%);overflow-x:hidden}
body::before{content:"";position:fixed;inset:0;pointer-events:none;background-image:radial-gradient(rgba(255,232,200,.16) 1px,transparent 1.5px),radial-gradient(rgba(170,200,255,.12) 1px,transparent 1.5px);background-size:26px 26px,61px 61px;background-position:0 0,13px 19px;mask-image:radial-gradient(ellipse at 50% 42%,#000 30%,transparent 88%)}
body::after{content:"";position:fixed;inset:-10%;pointer-events:none;background:radial-gradient(circle at 18% 18%,rgba(255,150,200,.18),transparent 34%),radial-gradient(circle at 84% 80%,rgba(120,200,255,.18),transparent 36%),radial-gradient(circle at 80% 12%,rgba(255,224,150,.14),transparent 30%)}
.room{position:relative;z-index:1;min-height:100svh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:26px 16px 22px}
.stage{perspective:1300px;perspective-origin:50% 42%}
.float-wrap{transform-style:preserve-3d;animation:cardBob 6.5s ease-in-out infinite}
.card{position:relative;width:min(78vw,382px,calc((100svh - 186px)/1.4));aspect-ratio:1/1.4;transform-style:preserve-3d;will-change:transform;cursor:grab;user-select:none;-webkit-user-select:none;touch-action:none;outline:none}
.card.is-drag{cursor:grabbing}
.card:focus-visible{outline:2px solid #ffd98a;outline-offset:14px;border-radius:26px}
@keyframes cardBob{0%,100%{transform:translateY(0)}50%{transform:translateY(-7px)}}
.face{position:absolute;inset:0;border-radius:26px;overflow:hidden;backface-visibility:hidden;-webkit-backface-visibility:hidden}
.wall{position:absolute;pointer-events:none;backface-visibility:hidden;-webkit-backface-visibility:hidden;border-radius:2px}
.wall-r{top:0;left:100%;width:var(--slab);height:100%;transform:translateX(-50%) rotateY(90deg);background:linear-gradient(90deg,#f8e8d2,#e8a9d6 28%,#96d8ee 52%,#ffc9d9 76%,#efd9c0)}
.wall-l{top:0;left:0;width:var(--slab);height:100%;transform:translateX(-50%) rotateY(-90deg);background:linear-gradient(270deg,#f8e8d2,#e8a9d6 28%,#96d8ee 52%,#ffc9d9 76%,#efd9c0)}
.wall-t{top:0;left:0;height:var(--slab);width:100%;transform:translateY(-50%) rotateX(90deg);background:linear-gradient(180deg,#fbeeda,#f0b7dd 30%,#a6e0f2 54%,#ffd0dd 78%,#f3e0c8)}
.wall-b{top:100%;left:0;height:var(--slab);width:100%;transform:translateY(-50%) rotateX(-90deg);background:linear-gradient(0deg,#f3e0c8,#f0b7dd 26%,#a6e0f2 52%,#f8e8d2)}
.front{transform:translateZ(calc(var(--slab)/2));background:linear-gradient(150deg,#40264d 0%,#251536 46%,#120b1f 100%);box-shadow:inset 0 0 0 1.5px rgba(255,226,188,.34)}
.front::before{content:"";position:absolute;inset:0;pointer-events:none;background-image:radial-gradient(rgba(255,228,190,.35) 1px,transparent 1.4px),radial-gradient(rgba(180,210,255,.24) 1px,transparent 1.4px);background-size:22px 22px,47px 47px;background-position:0 0,11px 15px;opacity:.55}
.front-paper{position:absolute;inset:10px;display:flex;flex-direction:column;gap:8px;padding:14px 14px 10px;border-radius:18px;border:2px solid var(--ink);background:var(--paper);background-image:radial-gradient(rgba(160,126,92,.2) 1px,transparent 1.5px);background-size:13px 13px;box-shadow:inset 0 0 0 4px rgba(255,248,236,.35);overflow:hidden}
.front-paper::after{content:"";position:absolute;inset:6px;border-radius:12px;border:1.4px dashed rgba(46,28,18,.24);pointer-events:none}
.fc-head{position:relative;z-index:1;display:flex;justify-content:space-between;align-items:flex-end;gap:8px;padding-bottom:7px;border-bottom:1.5px dashed rgba(46,28,18,.3)}
.fc-brand b{display:block;font:700 20px/1.05 ${HAND_FONT};letter-spacing:2px;color:var(--ink)}
.fc-brand span{display:block;margin-top:3px;font:700 8px/1.2 ${SANS_FONT};letter-spacing:2.2px;color:var(--brown)}
.fc-serial{font:700 13px/1 ${SANS_FONT};letter-spacing:1.4px;color:var(--brown);padding-bottom:2px}
.fc-art{position:relative;z-index:1;flex:1 1 auto;min-height:120px;padding:8px;border-radius:14px;border:2px solid var(--ink);background:var(--cream);box-shadow:0 2px 0 rgba(46,28,18,.14)}
.art-img{width:100%;height:100%;background-image:var(--art);background-size:contain;background-repeat:no-repeat;background-position:center}
.fc-title{position:relative;z-index:1;margin:1px 0 0;font:700 21px/1.2 ${HAND_FONT};color:var(--ink);overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical;overflow:hidden}
.fc-sub{position:relative;z-index:1;margin:0;font:500 10.5px/1.45 ${SANS_FONT};color:var(--ink2);min-height:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fc-stats{position:relative;z-index:1;list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(4,1fr);gap:6px}
.fc-stats li{padding:6px 2px 5px;border-radius:10px;border:1.6px solid rgba(46,28,18,.72);background:rgba(255,249,238,.9);text-align:center;min-width:0}
.fc-stats b{display:block;font:700 13px/1.15 ${SANS_FONT};color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fc-stats span{display:block;margin-top:2px;font:500 8.5px/1.2 ${SANS_FONT};color:var(--ink2);letter-spacing:.3px}
.fc-foot{position:relative;z-index:1;display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:1px}
.fc-maker{display:flex;align-items:center;gap:8px;min-width:0}
.fc-ava{flex:0 0 auto;width:30px;height:30px;border-radius:50%;border:2px solid var(--ink);display:grid;place-items:center;color:#FFFBF3;font:700 14px/1 ${HAND_FONT}}
.fc-maker b{display:block;font:700 13px/1.2 ${HAND_FONT};color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:170px}
.fc-maker small{display:block;margin-top:1px;font:500 8.5px/1.3 ${SANS_FONT};color:var(--ink2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:190px}
.holo-chip{flex:0 0 auto;padding:4px 8px;border-radius:8px;font:800 8.5px/1 ${SANS_FONT};letter-spacing:1.6px;color:#2a1630;background:linear-gradient(115deg,#ffe0b8,#ffb6dc 28%,#a9ecff 52%,#ffe7a6 76%,#ffb6dc);box-shadow:0 0 0 1.4px rgba(46,28,18,.65),0 1px 0 rgba(46,28,18,.4)}
.fc-footnote{position:relative;z-index:1;text-align:center;font:500 8px/1.3 ${SANS_FONT};letter-spacing:1.3px;color:rgba(46,28,18,.5)}
/* 全息光泽层：跟随指针的虹彩 + 自动漂移的光带 + 镜面高光 */
.holo{position:absolute;inset:0;border-radius:inherit;pointer-events:none;z-index:4;mix-blend-mode:color-dodge;opacity:.5;background:linear-gradient(115deg,transparent 16%,rgba(255,170,120,.3) 28%,rgba(255,236,150,.42) 38%,rgba(140,250,225,.36) 49%,rgba(125,180,255,.42) 60%,rgba(255,150,220,.34) 71%,transparent 86%);background-size:230% 230%;background-position:var(--mx) var(--my)}
.holo::after{content:"";position:absolute;inset:0;border-radius:inherit;background:linear-gradient(105deg,transparent 30%,rgba(255,255,255,.34) 43%,rgba(255,200,240,.3) 48%,rgba(170,235,255,.34) 53%,transparent 66%);background-size:260% 260%;animation:holoDrift 7.5s ease-in-out infinite}
@keyframes holoDrift{0%,100%{background-position:0% 0%}50%{background-position:100% 100%}}
.glare{position:absolute;inset:0;border-radius:inherit;pointer-events:none;z-index:5;mix-blend-mode:soft-light;background:radial-gradient(230px circle at var(--mx) var(--my),rgba(255,255,255,.85),rgba(255,255,255,.2) 42%,transparent 70%)}
/* 背面：全息深空 + 大号品牌 + 半透明图纸水印 */
.back{transform:rotateY(180deg) translateZ(calc(var(--slab)/2));background:radial-gradient(circle at 50% 28%,#32205a 0,#1b1133 56%,#0b0716 100%);box-shadow:inset 0 0 0 1.5px rgba(255,226,188,.3)}
.back::before{content:"";position:absolute;inset:0;background-image:radial-gradient(rgba(255,228,190,.4) 1px,transparent 1.4px),radial-gradient(rgba(170,210,255,.28) 1px,transparent 1.4px);background-size:24px 24px,53px 53px;background-position:0 0,9px 17px;opacity:.6}
.back-art{position:absolute;left:50%;top:47%;width:82%;height:52%;transform:translate(-50%,-50%);background-image:var(--art);background-size:contain;background-repeat:no-repeat;background-position:center;opacity:.24;filter:saturate(1.5) drop-shadow(0 0 18px rgba(160,200,255,.35))}
.back-inner{position:absolute;inset:12px;z-index:2;display:flex;flex-direction:column;align-items:center;justify-content:space-between;padding:18px 16px 16px;border-radius:16px;border:1.6px dashed rgba(255,226,188,.34);text-align:center}
.back-top{width:100%;display:flex;justify-content:space-between;font:700 8.5px/1 ${SANS_FONT};letter-spacing:1.8px;color:rgba(255,232,205,.72)}
.back-word{margin-top:auto;font:700 46px/1 ${HAND_FONT};letter-spacing:8px;padding-left:8px;background:linear-gradient(105deg,#ffe9cf,#ffb8dd 26%,#a9eeff 50%,#ffe8a6 74%,#ffb8dd);-webkit-background-clip:text;background-clip:text;color:transparent;filter:drop-shadow(0 2px 10px rgba(170,210,255,.25))}
.back-title{margin-top:12px;font:700 23px/1.25 ${HAND_FONT};color:#fdf1de;max-width:100%;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.back-stats{margin-top:10px;font:600 11px/1.5 ${SANS_FONT};color:rgba(255,234,208,.82)}
.back-maker{margin-top:5px;font:500 10px/1.5 ${SANS_FONT};color:rgba(255,232,205,.62)}
.back-note{margin-top:auto;padding-top:14px;font:500 9px/1.4 ${SANS_FONT};letter-spacing:1.2px;color:rgba(255,232,205,.5)}
/* 底部操作条（不印在卡面上） */
.controls{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:center}
.controls button{min-height:36px;padding:0 18px;border-radius:999px;border:1px solid rgba(255,228,190,.34);background:rgba(255,232,205,.1);color:#fbeeda;font:600 12.5px/1 ${SANS_FONT};letter-spacing:1px;cursor:pointer;transition:transform .16s ease,background .16s ease,border-color .16s ease}
.controls button:hover{background:rgba(255,232,205,.2);border-color:rgba(255,228,190,.6);transform:translateY(-1px)}
.controls button:active{transform:scale(.96)}
.controls button:focus-visible{outline:2px solid #ffd98a;outline-offset:3px}
.hint{margin:0;width:100%;text-align:center;font:500 11px/1.5 ${SANS_FONT};letter-spacing:.6px;color:rgba(255,232,205,.5)}
@media (max-width:420px){.fc-maker small{max-width:128px}.fc-maker b{max-width:128px}.fc-brand b{font-size:18px}.fc-title{font-size:19px}.back-word{font-size:40px}}
@media (prefers-reduced-motion:reduce){.float-wrap{animation:none}.holo::after{animation:none}}
@media print{body{background:#fff}body::before,body::after,.controls{display:none}.room{min-height:auto;padding:0}.card{width:382px}}
</style>
</head>
<body>
<div class="room">
  <div class="stage">
    <div class="float-wrap">
      <div class="card" id="fcard" tabindex="0" role="button" aria-label="${esc(d.title)} 拼豆闪卡：拖动旋转，轻点翻面">
        <div class="wall wall-r"></div>
        <div class="wall wall-l"></div>
        <div class="wall wall-t"></div>
        <div class="wall wall-b"></div>
        <div class="face front">
          <div class="front-paper">
            <header class="fc-head">
              <div class="fc-brand"><b>豆纸铺</b><span>PINDOU · BEAD CARD</span></div>
              <div class="fc-serial">NO.${esc(d.serial)}</div>
            </header>
            <div class="fc-art"><div class="art-img" role="img" aria-label="${esc(d.title)} 的拼豆图纸"></div></div>
            <h1 class="fc-title">${esc(d.title)}</h1>
            <p class="fc-sub">${esc(sub)}</p>
            <ul class="fc-stats">${statsHtml}</ul>
            <footer class="fc-foot">
              <div class="fc-maker">
                <span class="fc-ava" style="background:${esc(d.color)}">${esc(d.initial)}</span>
                <div><b>${esc(d.name)}</b><small>@${esc(d.username)} · 制作于 ${esc(d.date)} · ${esc(d.timeText)}</small></div>
              </div>
              <span class="holo-chip" aria-hidden="true">HOLO</span>
            </footer>
            <div class="fc-footnote">豆纸铺 · 每一颗都算数 · 收藏卡 NO.${esc(d.serial)}</div>
          </div>
          <div class="holo" aria-hidden="true"></div>
          <div class="glare" aria-hidden="true"></div>
        </div>
        <div class="face back" aria-hidden="true">
          <div class="back-art"></div>
          <div class="back-inner">
            <div class="back-top"><span>PINDOU · BEAD CARD</span><span>NO.${esc(d.serial)}</span></div>
            <div class="back-word">豆纸铺</div>
            <div class="back-title">${esc(d.title)}</div>
            <div class="back-stats">${esc(backStats)}</div>
            <div class="back-maker">${esc(d.name)} · @${esc(d.username)} · ${esc(d.date)}</div>
            <div class="back-note">翻回正面，看看这张拼豆图纸</div>
          </div>
          <div class="holo" aria-hidden="true"></div>
          <div class="glare" aria-hidden="true"></div>
        </div>
      </div>
    </div>
  </div>
  <div class="controls">
    <button id="flipBtn" type="button">翻面</button>
    <button id="resetBtn" type="button">居中</button>
    <p class="hint" id="hint">拖动旋转 · 轻点翻面 · 方向键微调 · 50 毫米全息卡砖</p>
  </div>
</div>
<script>
(function () {
  var card = document.getElementById('fcard');
  if (!card) return;
  var reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var ease = reduce ? 1 : 0.17;
  var easeF = reduce ? 1 : 0.13;
  var rx = -8, ry = -14, tx = -8, ty = -14, flip = 0, tf = 0;
  var dragging = false, sx = 0, sy = 0, bx = 0, by = 0, moved = 0, downAt = 0, raf = 0;
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function apply() {
    card.style.transform = 'rotateX(' + rx.toFixed(2) + 'deg) rotateY(' + (ry + flip).toFixed(2) + 'deg)';
  }
  function frame() {
    raf = 0;
    rx += (tx - rx) * ease;
    ry += (ty - ry) * ease;
    flip += (tf - flip) * easeF;
    if (Math.abs(tx - rx) < 0.06 && Math.abs(ty - ry) < 0.06 && Math.abs(tf - flip) < 0.06) {
      rx = tx; ry = ty; flip = tf; apply(); return;
    }
    apply();
    raf = requestAnimationFrame(frame);
  }
  function kick() { if (!raf) raf = requestAnimationFrame(frame); }
  function point(e) {
    var r = card.getBoundingClientRect();
    if (!r.width || !r.height) return;
    var x = clamp((e.clientX - r.left) / r.width, 0, 1);
    var y = clamp((e.clientY - r.top) / r.height, 0, 1);
    card.style.setProperty('--mx', (x * 100).toFixed(1) + '%');
    card.style.setProperty('--my', (y * 100).toFixed(1) + '%');
  }
  card.addEventListener('pointerdown', function (e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    dragging = true; moved = 0; sx = e.clientX; sy = e.clientY; bx = ty; by = tx; downAt = Date.now();
    try { card.setPointerCapture(e.pointerId); } catch (err) {}
    card.classList.add('is-drag');
    point(e);
  });
  card.addEventListener('pointermove', function (e) {
    point(e);
    if (!dragging) return;
    var dx = e.clientX - sx, dy = e.clientY - sy;
    moved = Math.max(moved, Math.abs(dx) + Math.abs(dy));
    ty = bx + dx * 0.42;
    tx = clamp(by - dy * 0.34, -42, 42);
    kick();
  });
  function release() {
    if (!dragging) return;
    dragging = false;
    card.classList.remove('is-drag');
    if (moved < 7 && (Date.now() - downAt) < 380) { tf += 180; kick(); }
  }
  card.addEventListener('pointerup', release);
  card.addEventListener('pointercancel', function () { dragging = false; card.classList.remove('is-drag'); });
  card.addEventListener('pointerleave', function () {
    if (!dragging) { card.style.setProperty('--mx', '50%'); card.style.setProperty('--my', '36%'); }
  });
  var flipBtn = document.getElementById('flipBtn');
  var resetBtn = document.getElementById('resetBtn');
  if (flipBtn) flipBtn.addEventListener('click', function () { tf += 180; kick(); });
  if (resetBtn) resetBtn.addEventListener('click', function () { tx = -8; ty = -14; tf = Math.round(tf / 360) * 360; kick(); });
  document.addEventListener('keydown', function (e) {
    var k = e.key;
    if (k === 'ArrowLeft') { ty -= 8; }
    else if (k === 'ArrowRight') { ty += 8; }
    else if (k === 'ArrowUp') { tx = clamp(tx - 6, -42, 42); }
    else if (k === 'ArrowDown') { tx = clamp(tx + 6, -42, 42); }
    else return;
    e.preventDefault();
    kick();
  });
  apply();
})();
</script>
</body>
</html>`;
}

export function exportFlashcardHtml(pattern) {
  const html = buildFlashcardHtml(pattern);
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  downloadBlob(blob, `${safeFileName(pattern.title || '拼豆图纸')}_闪卡.html`);
}

/* ------------------------------------------------------------------ */
/* PNG 闪卡（Canvas 绘制，1080×1512，与 HTML 同款全息卡面）                 */
/* ------------------------------------------------------------------ */

function drawCardPng(pattern) {
  const d = cardData(pattern);
  const CW = 1080;
  const CH = 1512;
  const canvas = document.createElement('canvas');
  canvas.width = CW;
  canvas.height = CH;
  const ctx = canvas.getContext('2d');

  // 背景：深紫夜空 + 彩色柔光 + 星点
  const bg = ctx.createRadialGradient(CW * 0.5, CH * 0.4, 40, CW * 0.5, CH * 0.5, CH * 0.78);
  bg.addColorStop(0, '#2c1b46');
  bg.addColorStop(0.55, '#140d24');
  bg.addColorStop(1, '#08050f');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, CW, CH);
  const glow1 = ctx.createRadialGradient(140, 150, 10, 140, 150, 460);
  glow1.addColorStop(0, 'rgba(255,150,205,0.22)');
  glow1.addColorStop(1, 'rgba(255,150,205,0)');
  ctx.fillStyle = glow1;
  ctx.fillRect(0, 0, CW, CH);
  const glow2 = ctx.createRadialGradient(960, 1280, 10, 960, 1280, 520);
  glow2.addColorStop(0, 'rgba(120,200,255,0.2)');
  glow2.addColorStop(1, 'rgba(120,200,255,0)');
  ctx.fillStyle = glow2;
  ctx.fillRect(0, 0, CW, CH);
  for (let i = 0; i < 120; i++) {
    const x = (i * 197 + 73) % CW;
    const y = (i * 331 + 41) % CH;
    const r = i % 6 === 0 ? 2.8 : 1.5;
    ctx.fillStyle = i % 3 === 0 ? 'rgba(255,228,190,0.34)' : 'rgba(190,215,255,0.18)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // 卡片几何：外框（卡砖）+ 内嵌纸面
  const M = 56;
  const cw = CW - M * 2;
  const ch = CH - M * 2;
  const rad = 48;

  // 卡砖厚度（底部偏移的虹彩金属侧面）
  const slab = ctx.createLinearGradient(M, M, M + cw, M + ch);
  slab.addColorStop(0, '#f8e8d2');
  slab.addColorStop(0.26, '#e8a9d6');
  slab.addColorStop(0.5, '#96d8ee');
  slab.addColorStop(0.74, '#ffc9d9');
  slab.addColorStop(1, '#f1dcc0');
  ctx.save();
  rr(ctx, M + 2, M + 14, cw, ch, rad);
  ctx.fillStyle = slab;
  ctx.fill();
  ctx.restore();

  // 卡面投影
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.55)';
  ctx.shadowBlur = 46;
  ctx.shadowOffsetY = 20;
  ctx.fillStyle = '#120b1f';
  rr(ctx, M, M, cw, ch, rad);
  ctx.fill();
  ctx.restore();

  // 卡面：深紫全息底 + 星点
  const face = ctx.createLinearGradient(M, M, M + cw, M + ch);
  face.addColorStop(0, '#40264d');
  face.addColorStop(0.48, '#251536');
  face.addColorStop(1, '#120b1f');
  ctx.save();
  rr(ctx, M, M, cw, ch, rad);
  ctx.fillStyle = face;
  ctx.fill();
  ctx.clip();
  ctx.fillStyle = 'rgba(255,228,190,0.3)';
  for (let i = 0; i < 70; i++) {
    const x = M + ((i * 131 + 37) % cw);
    const y = M + ((i * 251 + 59) % ch);
    ctx.beginPath();
    ctx.arc(x, y, i % 5 === 0 ? 2.2 : 1.2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // 虹彩描边
  const edge = ctx.createLinearGradient(M, M, M + cw, M + ch);
  edge.addColorStop(0, '#ffe6c4');
  edge.addColorStop(0.28, '#f2b7e6');
  edge.addColorStop(0.52, '#a9e6ff');
  edge.addColorStop(0.78, '#ffd0dd');
  edge.addColorStop(1, '#f3dfc8');
  ctx.save();
  ctx.lineWidth = 5;
  ctx.strokeStyle = edge;
  rr(ctx, M + 2.5, M + 2.5, cw - 5, ch - 5, rad - 2);
  ctx.stroke();
  ctx.restore();

  // 纸面（奶油色手帐卡）
  const P = M + 30;
  const pw = cw - 60;
  const ph = ch - 60;
  const prad = 30;
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.38)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 8;
  ctx.fillStyle = '#F7EDDD';
  rr(ctx, P, P, pw, ph, prad);
  ctx.fill();
  ctx.restore();
  // 纸面点阵
  ctx.save();
  rr(ctx, P, P, pw, ph, prad);
  ctx.clip();
  ctx.fillStyle = 'rgba(160,126,92,0.2)';
  for (let y = P + 14; y < P + ph; y += 18) {
    const row = Math.floor((y - P) / 18);
    for (let x = P + 14 + (row % 2) * 9; x < P + pw; x += 18) {
      ctx.beginPath();
      ctx.arc(x, y, 1.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
  ctx.lineWidth = 5;
  ctx.strokeStyle = '#2E1C12';
  rr(ctx, P, P, pw, ph, prad);
  ctx.stroke();
  // 内虚线框
  ctx.save();
  ctx.setLineDash([10, 8]);
  ctx.lineWidth = 2.4;
  ctx.strokeStyle = 'rgba(46,28,18,0.26)';
  rr(ctx, P + 18, P + 18, pw - 36, ph - 36, 20);
  ctx.stroke();
  ctx.restore();

  const X0 = P + 46;
  const X1 = P + pw - 46;
  const innerW = X1 - X0;
  const INK = '#2E1C12';
  const INK2 = '#6B4A32';

  // 顶部品牌与编号
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = INK;
  ctx.font = `700 40px ${HAND_FONT}`;
  ctx.fillText('豆纸铺', X0, 156);
  ctx.fillStyle = '#8C5A3C';
  ctx.font = `700 15px ${SANS_FONT}`;
  ctx.fillText('P I N D O U   ·   B E A D   C A R D', X0 + 150, 151);
  ctx.textAlign = 'right';
  ctx.font = `700 27px ${SANS_FONT}`;
  ctx.fillText(`NO.${d.serial}`, X1, 155);
  ctx.textAlign = 'left';
  // 分隔虚线
  ctx.save();
  ctx.setLineDash([8, 7]);
  ctx.lineWidth = 2.4;
  ctx.strokeStyle = 'rgba(46,28,18,0.3)';
  ctx.beginPath();
  ctx.moveTo(X0, 180);
  ctx.lineTo(X1, 180);
  ctx.stroke();
  ctx.restore();

  // 画面框
  const artX = X0;
  const artY = 204;
  const artW = innerW;
  const artH = 604;
  ctx.save();
  ctx.shadowColor = 'rgba(46,28,18,0.2)';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 5;
  ctx.fillStyle = '#FFFBF3';
  rr(ctx, artX, artY, artW, artH, 26);
  ctx.fill();
  ctx.restore();
  ctx.lineWidth = 5;
  ctx.strokeStyle = INK;
  rr(ctx, artX, artY, artW, artH, 26);
  ctx.stroke();

  // 嵌入图纸画面（等比居中）
  const artCanvas = renderCardArt(pattern, 840);
  const padArt = 28;
  const availW = artW - padArt * 2;
  const availH = artH - padArt * 2;
  const scale = Math.min(availW / artCanvas.width, availH / artCanvas.height, 2.4);
  const dw = artCanvas.width * scale;
  const dh = artCanvas.height * scale;
  const dx = artX + (artW - dw) / 2;
  const dy = artY + (artH - dh) / 2;
  ctx.save();
  rr(ctx, artX + 10, artY + 10, artW - 20, artH - 20, 18);
  ctx.clip();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(artCanvas, dx, dy, dw, dh);
  ctx.restore();

  // 标题
  const titleY = artY + artH + 72;
  const titleSize = fitSize(ctx, d.title, innerW, 58, 700, HAND_FONT);
  ctx.fillStyle = INK;
  ctx.font = `700 ${titleSize}px ${HAND_FONT}`;
  ctx.fillText(ellipsis(ctx, d.title, innerW), X0, titleY);

  // 标签 / 简介
  const sub = d.tags.length || d.desc ? subLine(d).replace(/ · /g, '  ·  ') : subLine(d);
  ctx.fillStyle = 'rgba(107,74,50,0.92)';
  ctx.font = `500 24px ${SANS_FONT}`;
  ctx.fillText(ellipsis(ctx, sub, innerW), X0, titleY + 42);

  // 四块统计
  const tileY = titleY + 70;
  const tileH = 118;
  const gap = 12;
  const tileW = (innerW - gap * 3) / 4;
  statList(d).forEach(([value, label], i) => {
    const tx = X0 + i * (tileW + gap);
    ctx.fillStyle = 'rgba(255,249,238,0.92)';
    rr(ctx, tx, tileY, tileW, tileH, 22);
    ctx.fill();
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = 'rgba(46,28,18,0.78)';
    rr(ctx, tx, tileY, tileW, tileH, 22);
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.fillStyle = INK;
    const vSize = fitSize(ctx, value, tileW - 22, 38, 700, SANS_FONT);
    ctx.font = `700 ${vSize}px ${SANS_FONT}`;
    ctx.fillText(value, tx + tileW / 2, tileY + 56);
    ctx.fillStyle = 'rgba(107,74,50,0.9)';
    ctx.font = `500 21px ${SANS_FONT}`;
    ctx.fillText(label, tx + tileW / 2, tileY + 92);
  });

  // 作者
  const footY = tileY + tileH + 84;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const avaR = 34;
  ctx.fillStyle = d.color;
  ctx.beginPath();
  ctx.arc(X0 + avaR, footY, avaR, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = INK;
  ctx.beginPath();
  ctx.arc(X0 + avaR, footY, avaR, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = '#FFFBF3';
  ctx.font = `700 30px ${HAND_FONT}`;
  ctx.textAlign = 'center';
  ctx.fillText(d.initial, X0 + avaR, footY + 2);
  ctx.textAlign = 'left';
  ctx.fillStyle = INK;
  ctx.font = `700 30px ${HAND_FONT}`;
  ctx.fillText(ellipsis(ctx, d.name, 400), X0 + avaR * 2 + 18, footY - 12);
  ctx.fillStyle = 'rgba(107,74,50,0.9)';
  ctx.font = `500 19px ${SANS_FONT}`;
  ctx.fillText(ellipsis(ctx, `@${d.username} · 制作于 ${d.date} · 预计用时 ${d.timeText}`, 470), X0 + avaR * 2 + 18, footY + 22);

  // 全息小标（HOLO 徽标，替代原先的成就 / 作弊印章）
  const chipW = 128;
  const chipH = 46;
  const chipX = X1 - chipW;
  const chipY = footY - chipH / 2;
  const chipGrad = ctx.createLinearGradient(chipX, chipY, chipX + chipW, chipY + chipH);
  chipGrad.addColorStop(0, '#ffe0b8');
  chipGrad.addColorStop(0.28, '#ffb6dc');
  chipGrad.addColorStop(0.52, '#a9ecff');
  chipGrad.addColorStop(0.76, '#ffe7a6');
  chipGrad.addColorStop(1, '#ffb6dc');
  ctx.fillStyle = chipGrad;
  rr(ctx, chipX, chipY, chipW, chipH, 14);
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(46,28,18,0.7)';
  rr(ctx, chipX, chipY, chipW, chipH, 14);
  ctx.stroke();
  ctx.fillStyle = '#2a1630';
  ctx.font = `800 19px ${SANS_FONT}`;
  ctx.textAlign = 'center';
  ctx.fillText('H O L O', chipX + chipW / 2, chipY + chipH / 2 + 1);

  // 底部小字
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = 'rgba(46,28,18,0.48)';
  ctx.font = `500 19px ${SANS_FONT}`;
  ctx.fillText(`豆纸铺 · 每一颗都算数 · 收藏卡 NO.${d.serial}`, CW / 2, P + ph - 34);

  // 全息虹彩覆盖层（裁切在卡面内，给纸面与卡框都镀上一层淡淡虹光）
  ctx.save();
  rr(ctx, M + 3, M + 3, cw - 6, ch - 6, rad - 2);
  ctx.clip();
  ctx.globalCompositeOperation = 'soft-light';
  const foil = ctx.createLinearGradient(M, M, M + cw, M + ch);
  foil.addColorStop(0, 'rgba(255,190,150,0)');
  foil.addColorStop(0.16, 'rgba(255,170,210,0.5)');
  foil.addColorStop(0.33, 'rgba(255,236,170,0.5)');
  foil.addColorStop(0.48, 'rgba(140,245,225,0.45)');
  foil.addColorStop(0.63, 'rgba(130,175,255,0.5)');
  foil.addColorStop(0.79, 'rgba(255,160,225,0.45)');
  foil.addColorStop(0.93, 'rgba(255,255,255,0)');
  ctx.fillStyle = foil;
  ctx.fillRect(M, M, cw, ch);
  // 斜向镜面高光
  ctx.globalCompositeOperation = 'screen';
  const beam = ctx.createLinearGradient(M, M + 200, M + cw, M + 760);
  beam.addColorStop(0, 'rgba(255,255,255,0)');
  beam.addColorStop(0.42, 'rgba(255,255,255,0.13)');
  beam.addColorStop(0.52, 'rgba(255,255,255,0.05)');
  beam.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = beam;
  ctx.fillRect(M, M, cw, ch);
  ctx.restore();

  return canvas;
}

export function exportFlashcardImage(pattern) {
  const canvas = drawCardPng(pattern);
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (!blob) {
          reject(new Error('图片生成失败'));
          return;
        }
        downloadBlob(blob, `${safeFileName(pattern.title || '拼豆图纸')}_闪卡.png`);
        resolve(true);
      }, 'image/png');
    } catch (err) {
      reject(err);
    }
  });
}

/* ------------------------------------------------------------------ */
/* 导出弹窗：选择 HTML 或图片                                            */
/* ------------------------------------------------------------------ */

export function openFlashcardExport(pattern, options = {}) {
  const d = cardData(pattern);
  const progressPattern = options.progressPattern || null;
  const placedCount = Number(options.placedCount) || 0;
  const totalBeads = Number(options.totalBeads) || 0;
  let kind = 'html';
  let progressOnly = false;
  const activePattern = () => (progressOnly && progressPattern ? progressPattern : pattern);
  const progressRow =
    progressPattern && placedCount > 0
      ? `<label class="export-check" data-fc-progress-row><input type="checkbox" data-fc-progress> 只展示已经拼好的豆子（当前进度 ${fmtNum(placedCount)} / ${fmtNum(totalBeads)} 颗），还没拼的格子留空</label>`
      : '';
  return openModal({
    className: 'modal-png modal-card-export',
    content: `<div class="export-dialog fc-export">
      <span class="hand-tag">HOLO COLLECTIBLE CARD</span>
      <h3>导出拼豆闪卡</h3>
      <p>把《${esc(d.title)}》做成一张会发光的三维全息收藏卡：透明卡砖厚度、虹彩光泽、拖动旋转还能翻到背面（${d.W}×${d.H} 格 · ${fmtNum(d.beads)} 颗豆子 · ${d.colors} 色）。</p>
      <div class="fc-note is-clean">${icon('sparkles')} <span>卡面只展示图纸、作者与统计信息，<b>不会印任何成就或作弊标记</b>，送给朋友更自在。</span></div>
      <div class="export-options" data-fc-kinds>
        <label class="export-opt is-active" data-fc-kind="html">
          <input type="radio" name="fc-kind" value="html" checked>
          <div><b>全息闪卡 HTML 文件</b><small>单个网页文件，离线双击就能打开；可拖动旋转、轻点翻面，带卡砖厚度与虹彩流光。</small></div>
        </label>
        <label class="export-opt" data-fc-kind="image">
          <input type="radio" name="fc-kind" value="image">
          <div><b>闪卡图片 PNG</b><small>1080×1512 高清全息卡面，存相册、发朋友圈或打印出来收藏。</small></div>
        </label>
      </div>
      ${progressRow}
      <div class="adm-form-actions" style="margin-top:2px">
        <button class="btn btn-paper" type="button" data-fc-cancel>取消</button>
        <button class="btn btn-ink" type="button" data-fc-go>${icon('download')} 生成并下载闪卡</button>
      </div>
    </div>`,
    onMount(body, m) {
      body.querySelectorAll('[data-fc-kind]').forEach((opt) => {
        opt.addEventListener('click', () => {
          kind = opt.dataset.fcKind === 'image' ? 'image' : 'html';
          body.querySelectorAll('[data-fc-kind]').forEach((o) => o.classList.toggle('is-active', o === opt));
          const radio = opt.querySelector('input[type="radio"]');
          if (radio) radio.checked = true;
        });
      });
      const progressBox = body.querySelector('[data-fc-progress]');
      progressBox?.addEventListener('change', () => {
        progressOnly = !!progressBox.checked;
      });
      body.querySelector('[data-fc-cancel]')?.addEventListener('click', () => m.close());
      const goBtn = body.querySelector('[data-fc-go]');
      goBtn?.addEventListener('click', async () => {
        if (goBtn.dataset.busy) return;
        goBtn.dataset.busy = '1';
        goBtn.disabled = true;
        goBtn.innerHTML = `${icon('sparkles')} 正在生成闪卡…`;
        try {
          const pat = activePattern();
          if (kind === 'image') {
            await exportFlashcardImage(pat);
            toast(`闪卡图片已开始下载：1080×1512 高清全息 PNG${progressOnly ? '（只含已拼好的豆子）' : ''}`, 'success', 3000);
          } else {
            exportFlashcardHtml(pat);
            toast(`全息闪卡 HTML 已开始下载${progressOnly ? '（只含已拼好的豆子）' : ''}，双击打开就能旋转、翻面`, 'success', 3000);
          }
          m.close();
        } catch (err) {
          toast(err?.message || '闪卡生成失败，请再试一次', 'error', 3000);
          goBtn.disabled = false;
          delete goBtn.dataset.busy;
          goBtn.innerHTML = `${icon('download')} 生成并下载闪卡`;
        }
      });
    },
  });
}
