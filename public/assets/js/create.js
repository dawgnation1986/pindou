import { api, uploadImage } from './api.js';
import { state } from './state.js';
import {
  icon, esc, fmtNum, mountHeader, siteFooter, ensureLogin, toast, $, $$, debounce, clamp, spinner, confirmDialog,
} from './ui.js';
import {
  photoToPattern, renderPatternArt, boardsCount, estimateMinutes, formatDuration, parsePatternFile,
  CELL_STYLES, normalizeCellStyle,
} from './pixel.js';
import { copyText } from './share.js';

const PRESETS = [
  { key: '29', w: 29, h: 29, name: '小挂件', note: '1 块小板' },
  { key: '48', w: 48, h: 48, name: '标准方图', note: '4 块小板' },
  { key: '58', w: 58, h: 58, name: '双板大图', note: '整 4 块小板' },
  { key: '87', w: 87, h: 87, name: '九宫格', note: '整 9 块小板' },
];

function spin(text) {
  return `<span class="spinner spinner-sm" aria-hidden="true"></span><span>${esc(text)}</span>`;
}

const LIMIT_OPTIONS = [
  { value: 0, label: '自动匹配', note: '用色不设上限' },
  { value: 12, label: '12 色', note: '最好拼' },
  { value: 24, label: '24 色', note: '较细腻' },
  { value: 48, label: '48 色', note: '很细腻' },
];

const CLARITIES = [
  { key: 0, label: '柔和', note: '轻微柔化，像素更温润' },
  { key: 1, label: '标准', note: '默认锐化，细节刚好' },
  { key: 2, label: '清晰', note: '加强边缘，线条更利落' },
  { key: 3, label: '极致清晰', note: 'PRO · 2× 超采样，接近原图' },
];

export async function renderCreate(root, ctx) {
  let disposed = false;
  let timers = [];
  let seq = 0;
  let busySaving = false;
  let pendingImport = null;
  let dragDepth = 0;

  const st = {
    img: null,
    imgW: 0,
    imgH: 0,
    file: null,
    objectUrl: '',
    fileName: '',
    width: 48,
    height: 48,
    presetKey: '48',
    lockRatio: true,
    clarity: 1,
    perceptual: true,
    tolerance: 26,
    brightness: 0,
    contrast: 0,
    saturation: 0,
    limitColors: 0,
    removeBg: false,
    dither: false,
    result: null,
    computing: false,
    showAllColors: false,
    style: 'bead',
    showNumbers: false,
    autoPick: true,
  };

  // 极致清晰 PRO：自动把格数放大到约 2 倍（长边最多 256 格），用 4 倍豆子还原原图细节
  const PRO_MAX_DIM = 256;
  const effDims = () => {
    const w0 = st.width;
    const h0 = st.height;
    if (Number(st.clarity) !== 3) return { w: w0, h: h0, k: 1 };
    const k = Math.max(1, Math.min(2, PRO_MAX_DIM / Math.max(1, w0, h0)));
    let w = Math.round(w0 * k);
    let h = Math.round(h0 * k);
    while (Math.max(w, h) > PRO_MAX_DIM) {
      if (w >= h) w -= 1;
      else h -= 1;
    }
    return { w, h, k };
  };

  root.innerHTML = `
    <div class="page create-page">
      <header id="site-header"></header>
      <main class="container page-main">
        <section class="create-head">
          <div>
            <span class="hand-tag">PHOTO TO BEADS</span>
            <h1 class="page-title">照片变图纸</h1>
            <p class="page-sub">选一张喜欢的照片，调成你想要的味道。几秒钟，就能得到一张带色号的拼豆图纸。</p>
          </div>
          <div class="create-steps" aria-label="制作步骤">
            <span class="is-active"><i>1</i>上传照片</span><em>${icon('arrowRight')}</em>
            <span><i>2</i>调一调参数</span><em>${icon('arrowRight')}</em>
            <span><i>3</i>进画室开拼</span>
          </div>
        </section>
        <div data-create-body></div>
      </main>
      ${siteFooter()}
    </div>
    <input type="file" accept="image/jpeg,image/png,image/webp,image/gif" data-photo-input hidden>
    <input type="file" accept=".json,.pindou.json,application/json" data-json-input hidden>`;

  mountHeader('create');
  const body = $('[data-create-body]', root);
  const photoInput = $('[data-photo-input]', root);
  const jsonInput = $('[data-json-input]', root);

  const cleanup = () => {
    disposed = true;
    timers.forEach((t) => clearTimeout(t));
    timers = [];
    if (st.objectUrl) {
      try {
        URL.revokeObjectURL(st.objectUrl);
      } catch (err) {
        /* 忽略 */
      }
    }
  };
  ctx?.setCleanup?.(cleanup);

  const later = (fn, ms) => {
    const t = setTimeout(() => {
      if (!disposed) fn();
    }, ms);
    timers.push(t);
    return t;
  };

  /* ----------------------------- 上传区 ----------------------------- */

  const renderDropzone = () => {
    body.innerHTML = `
      <div class="drop-layout">
        <div class="dropzone" data-dropzone tabindex="0" role="button" aria-label="上传照片，生成拼豆图纸">
          <div class="dz-art" aria-hidden="true">
            <div class="dz-photo p-a"><span class="dz-sun"></span><span class="dz-hill"></span></div>
            <div class="dz-photo p-b"><span class="dz-heart">♥</span></div>
            <div class="dz-beads">
              <span style="background:#E8786B"></span><span style="background:#F0C060"></span><span style="background:#89A56B"></span>
              <span style="background:#7DAFC2"></span><span style="background:#FFF9EE"></span><span style="background:#E99AA8"></span>
              <span style="background:#B08BB5"></span><span style="background:#F4D06F"></span><span style="background:#E8786B"></span>
            </div>
            <span class="dz-plus">${icon('plus')}</span>
            <span class="dz-spark s1">✦</span><span class="dz-spark s2">✧</span>
            <svg class="dz-arrow" viewBox="0 0 90 44"><path d="M4 8c22 20 48 26 78 18M70 16l12 10-15 4" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </div>
          <span class="hand-tag">DROP YOUR PHOTO HERE</span>
          <h2>把照片拖到这里，或者点一下选择</h2>
          <p>支持 JPG / PNG / WebP / GIF，最大 ${state.config.max_upload_mb || 8} MB。正方形、竖图、横图都可以，会自动居中裁成图纸尺寸。</p>
          <span class="btn btn-ink btn-lg dz-btn">${icon('upload')} 选择一张照片</span>
          <small class="dz-tip">${icon('lock')} 照片只会保存在你自己的豆仓里</small>
        </div>
        <aside class="drop-side">
          <div class="side-card">
            <span class="side-ico c1">${icon('file')}</span>
            <h3>已经有图纸文件？</h3>
            <p>导入豆纸铺导出的 <code>.pindou.json</code> 图纸，直接存进豆仓继续编辑或分享。</p>
            <button class="btn btn-paper btn-block" type="button" data-import-json>${icon('upload')} 导入图纸文件</button>
          </div>
          <div class="side-card">
            <span class="side-ico c2">${icon('pencil')}</span>
            <h3>想从零开始画？</h3>
            <p>选一个空白画布，拿起画笔一格一格拼出你的像素画。</p>
            <a class="btn btn-paper btn-block" href="/studio" data-link>去豆仓从空白开始 ${icon('arrowRight')}</a>
          </div>
          <div class="side-card side-note">
            <span class="hand-tag">NO PHOTO? NO PROBLEM</span>
            <p>拍一杯奶茶、一束花、窗外的云，或者自家猫猫的睡颜——生活里到处都是图纸灵感。</p>
            <span class="side-doodle">✦ ✧ ✦</span>
          </div>
        </aside>
      </div>`;

    const dz = $('[data-dropzone]', body);
    dz.addEventListener('click', () => photoInput.click());
    dz.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        photoInput.click();
      }
    });
    dz.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragDepth++;
      dz.classList.add('is-drag');
    });
    dz.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });
    dz.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) dz.classList.remove('is-drag');
    });
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      dz.classList.remove('is-drag');
      const file = e.dataTransfer?.files?.[0];
      if (file) handleAnyFile(file);
    });
    $('[data-import-json]', body)?.addEventListener('click', () => jsonInput.click());
  };

  const handleAnyFile = (file) => {
    if (!file) return;
    if (/\.(json)$/i.test(file.name) || file.type === 'application/json') {
      handleJsonFile(file);
      return;
    }
    if (!/^image\/(jpeg|png|webp|gif)$/i.test(file.type)) {
      toast('这只支持 JPG / PNG / WebP / GIF 图片，或者 .pindou.json 图纸文件', 'error');
      return;
    }
    const maxBytes = (Number(state.config.max_upload_mb) || 8) * 1024 * 1024;
    if (file.size > maxBytes) {
      toast(`图片不能超过 ${state.config.max_upload_mb || 8} MB，压一压再传吧`, 'error');
      return;
    }
    loadPhoto(file);
  };

  photoInput.addEventListener('change', () => {
    const file = photoInput.files?.[0];
    photoInput.value = '';
    if (file) loadPhoto(file);
  });
  jsonInput.addEventListener('change', () => {
    const file = jsonInput.files?.[0];
    jsonInput.value = '';
    if (file) handleJsonFile(file);
  });

  const handleJsonFile = async (file) => {
    if (file.size > 4 * 1024 * 1024) {
      toast('图纸文件不能超过 4 MB', 'error');
      return;
    }
    let parsed;
    try {
      parsed = parsePatternFile(await file.text());
      parsed.title = (parsed.title || '').replace(/\.(pindou\.)?json$/i, '') || file.name.replace(/\.(pindou\.)?json$/i, '') || '导入的图纸';
    } catch (err) {
      toast(err.message || '图纸文件解析失败', 'error');
      return;
    }
    pendingImport = parsed;
    await saveImported();
  };

  const saveImported = async () => {
    if (!pendingImport) return;
    const user = await ensureLogin('登录后就能把导入的图纸保存到你的豆仓，继续编辑或分享。');
    if (!user) return;
    const btn = $('[data-import-json]', body);
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `${spin('正在导入…')}`;
    }
    try {
      const res = await api('/patterns', { method: 'POST', body: pendingImport });
      pendingImport = null;
      toast('图纸已导入，正在打开画室', 'success');
      ctx.navigate(`/studio/${res.pattern.id}`);
    } catch (err) {
      toast(err.message || '导入失败，请稍后再试', 'error');
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = `${icon('upload')} 导入图纸文件`;
      }
    }
  };

  const loadPhoto = (file) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      if (disposed) {
        URL.revokeObjectURL(url);
        return;
      }
      if (st.objectUrl) URL.revokeObjectURL(st.objectUrl);
      st.objectUrl = url;
      st.img = img;
      st.imgW = img.naturalWidth || img.width;
      st.imgH = img.naturalHeight || img.height;
      st.file = file;
      st.fileName = file.name || 'photo.jpg';
      // 按原图尺寸智能推荐图纸精细度：大图给更密的格子，避免缩小后糊成一团
      const longEdge = Math.max(st.imgW, st.imgH);
      const wantLong = longEdge >= 1600 ? 116 : longEdge >= 900 ? 87 : 58;
      const maxD = Number(state.config.max_dimension) || 128;
      const minD = Number(state.config.min_dimension) || 8;
      const L = clamp(wantLong, minD, maxD);
      let rw;
      let rh;
      if (st.imgW >= st.imgH) {
        rw = L;
        rh = clamp(Math.round((L * st.imgH) / Math.max(1, st.imgW)), minD, maxD);
      } else {
        rh = L;
        rw = clamp(Math.round((L * st.imgW) / Math.max(1, st.imgH)), minD, maxD);
      }
      st.width = rw;
      st.height = rh;
      const matchedPreset = PRESETS.find((p) => p.w === rw && p.h === rh);
      st.presetKey = matchedPreset ? matchedPreset.key : 'custom';
      st.autoPick = true;
      st.style = 'bead';
      st.brightness = 0;
      st.contrast = 0;
      st.saturation = 0;
      st.tolerance = 26;
      st.clarity = 1;
      st.perceptual = true;
      st.removeBg = false;
      st.dither = false;
      st.limitColors = 0;
      st.showAllColors = false;
      st.result = null;
      renderWorkbench();
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      toast('这张图片打不开，换一张 JPG / PNG / WebP 试试', 'error');
    };
    img.src = url;
  };

  /* ----------------------------- 工作台 ----------------------------- */

  const renderWorkbench = () => {
    body.innerHTML = `
      <div class="workbench">
        <section class="settings-card">
          <div class="set-photo">
            <img src="${esc(st.objectUrl)}" alt="上传的原图缩略图">
            <div class="set-photo-text">
              <span class="hand-tag">SOURCE PHOTO</span>
              <b title="${esc(st.fileName)}">${esc(st.fileName)}</b>
              <small>${st.imgW}×${st.imgH} 像素 · ${(st.file.size / 1024).toFixed(0)} KB</small>
            </div>
            <button class="btn btn-paper btn-sm" type="button" data-change-photo>${icon('refresh')} 换一张</button>
          </div>

          <div class="set-group">
            <h3><span class="set-no">1</span> 选尺寸 <small>决定图纸的精细程度</small></h3>
            <div class="preset-chips" data-presets>
              ${PRESETS.map((p) => `<button type="button" class="preset-chip" data-preset="${p.key}"><b>${p.name}</b><span>${p.w}×${p.h}</span><small>${p.note}</small></button>`).join('')}
              <button type="button" class="preset-chip" data-preset="custom"><b>自定义</b><span>手动调节</span><small>最长边 ${state.config.max_dimension || 128} 格</small></button>
            </div>
            <div class="custom-size" data-custom-size hidden>
              <label><span>宽</span><input type="number" data-w-input min="${state.config.min_dimension || 8}" max="${state.config.max_dimension || 128}" value="${st.width}" inputmode="numeric"></label>
              <span class="times">×</span>
              <label><span>高</span><input type="number" data-h-input min="${state.config.min_dimension || 8}" max="${state.config.max_dimension || 128}" value="${st.height}" inputmode="numeric"></label>
              <button type="button" class="btn btn-paper btn-sm lock-btn is-active" data-lock-ratio title="锁定宽高比例">${icon('lock')} 锁定比例</button>
              <button type="button" class="btn btn-paper btn-sm" data-aspect-btn>按原图比例</button>
            </div>
            <p class="set-hint" data-size-hint></p>
          </div>

          <div class="set-group">
            <h3><span class="set-no">2</span> 清晰度与配色匹配 <small>决定轮廓的利落程度和颜色的准确度</small></h3>
            <div class="clarity-row" data-clarities>
              ${CLARITIES.map((c) => `<button type="button" class="clarity-chip" data-clarity="${c.key}"><b>${c.label}</b><small>${c.note}</small></button>`).join('')}
            </div>
            <div class="set-subline">
              <div><b>感知色差匹配</b><small>按人眼感受比较颜色（Lab 色差），肤色、天空和渐变过渡会更自然；关掉则按 RGB 数值直接取最近色</small></div>
              <label class="switch" title="开启或关闭感知色差匹配"><input type="checkbox" data-perceptual ${st.perceptual ? 'checked' : ''}><span class="switch-track"><span class="switch-knob"></span></span></label>
            </div>
          </div>

          <div class="set-group">
            <h3><span class="set-no">3</span> 精简色数 <small>颜色越少越好拼</small></h3>
            <div class="chip-row" data-limits>
              ${LIMIT_OPTIONS.map((o) => `<button type="button" class="opt-chip" data-limit="${o.value}"><b>${o.label}</b><small>${o.note}</small></button>`).join('')}
            </div>
            <p class="set-hint">“自动匹配”会使用 272 色里最接近的豆子；选 12 / 24 / 48 色会先把主色挑出来再重新匹配，并给出用色清单。</p>
          </div>

          <div class="set-group">
            <h3><span class="set-no">4</span> 颜色微调 <small>往喜欢的方向调一点</small></h3>
            <div class="slider-row"><label for="adj-bright">亮度</label><input id="adj-bright" type="range" min="-50" max="50" step="1" value="${st.brightness}" data-adj="brightness"><output data-out="brightness">${st.brightness > 0 ? '+' : ''}${st.brightness}</output></div>
            <div class="slider-row"><label for="adj-contrast">对比度</label><input id="adj-contrast" type="range" min="-50" max="50" step="1" value="${st.contrast}" data-adj="contrast"><output data-out="contrast">${st.contrast > 0 ? '+' : ''}${st.contrast}</output></div>
            <div class="slider-row"><label for="adj-sat">饱和度</label><input id="adj-sat" type="range" min="-50" max="50" step="1" value="${st.saturation}" data-adj="saturation"><output data-out="saturation">${st.saturation > 0 ? '+' : ''}${st.saturation}</output></div>
          </div>

          <div class="set-group">
            <h3><span class="set-no">5</span> 背景与混色 <small>让图纸更干净或更细腻</small></h3>
            <label class="switch-row">
              <div><b>去掉纯色背景</b><small>把和图片边缘相连的相近底色变成空格子，适合白底商品图、表情包</small></div>
              <span class="switch"><input type="checkbox" data-remove-bg ${st.removeBg ? 'checked' : ''}><span class="switch-track"><span class="switch-knob"></span></span></span>
            </label>
            <div class="slider-row sub" data-tol-row ${st.removeBg ? '' : 'hidden'}>
              <label for="adj-tol">去背强度</label><input id="adj-tol" type="range" min="6" max="70" step="1" value="${st.tolerance}" data-adj="tolerance"><output data-out="tolerance">${st.tolerance}</output>
            </div>
            <label class="switch-row">
              <div><b>抖动混色</b><small>用细小的色点模拟过渡色，渐变和阴影会更自然，但用色数量会增加</small></div>
              <span class="switch"><input type="checkbox" data-dither ${st.dither ? 'checked' : ''}><span class="switch-track"><span class="switch-knob"></span></span></span>
            </label>
          </div>

          <div class="set-actions">
            <button class="btn btn-ink btn-lg btn-block" type="button" data-generate>${icon('sparkles')} 生成图纸，进入画室</button>
            <p class="save-tip">${icon('cloudCheck')} 保存后自动存进你的豆仓，随时可以回来接着改</p>
          </div>
        </section>

        <section class="preview-card">
          <div class="pv-head">
            <div><span class="hand-tag">LIVE PREVIEW</span><h3>实时预览</h3></div>
            <div class="pv-badges"><span class="pv-clarity" data-pv-clarity>标准清晰度</span><span class="pv-badge c1" data-pv-colors>— 色</span><span class="pv-badge c2" data-pv-beads>— 颗</span><button type="button" class="pv-number-toggle" data-pv-numbers aria-pressed="false" title="标数：每颗豆子上显示同色相连的序号（1、2、3…），方便照着数豆子">${icon('numbers')}<span>标数</span></button></div>
          </div>
          <div class="pv-frame">
            <div class="pv-tape"></div>
            <canvas data-preview-canvas aria-label="拼豆图纸实时预览"></canvas>
            <div class="pv-loading" data-pv-loading>${spinner('正在挑选最接近的豆子…')}</div>
            <div class="pv-empty" data-pv-empty hidden></div>
          </div>
          <div class="pv-stats">
            <div><small>图纸尺寸</small><b data-pv-size>—</b></div>
            <div><small>豆子颗数</small><b data-pv-count>—</b></div>
            <div><small>需要小板</small><b data-pv-boards>—</b></div>
            <div><small>预计用时</small><b data-pv-time>—</b></div>
          </div>
          <div class="pv-colors">
            <div class="pvc-head"><h4>用色清单</h4><span data-pvc-summary>生成后显示每个色号要用多少颗</span></div>
            <div class="pvc-list" data-pvc-list></div>
          </div>
          <div class="pv-styles">
            <div class="pvc-head"><h4>豆子样式</h4><span>生成后进画室也能随时换样式</span></div>
            <div class="pv-style-list" data-styles>
              ${CELL_STYLES.map((s) => `<button type="button" class="pv-style-chip ${s.key === st.style ? 'is-active' : ''}" data-style="${s.key}" title="${esc(s.note)}"><canvas width="36" height="36" data-style-prev="${s.key}"></canvas><b>${esc(s.name)}</b></button>`).join('')}
            </div>
          </div>
        </section>
      </div>`;
    bindWorkbench();
    syncControls();
    recompute();
  };

  const syncControls = () => {
    $$('[data-preset]', body).forEach((b) => b.classList.toggle('is-active', b.dataset.preset === st.presetKey));
    const custom = $('[data-custom-size]', body);
    if (custom) custom.hidden = st.presetKey !== 'custom';
    const wIn = $('[data-w-input]', body);
    const hIn = $('[data-h-input]', body);
    if (wIn) wIn.value = st.width;
    if (hIn) hIn.value = st.height;
    const lockBtn = $('[data-lock-ratio]', body);
    if (lockBtn) lockBtn.classList.toggle('is-active', st.lockRatio);
    $$('[data-clarity]', body).forEach((b) => b.classList.toggle('is-active', Number(b.dataset.clarity) === st.clarity));
    const perc = $('[data-perceptual]', body);
    if (perc) perc.checked = !!st.perceptual;
    $$('[data-limit]', body).forEach((b) => b.classList.toggle('is-active', Number(b.dataset.limit) === st.limitColors));
    const hint = $('[data-size-hint]', body);
    if (hint) {
      const ed = effDims();
      if (Number(st.clarity) === 3 && (ed.w !== st.width || ed.h !== st.height)) {
        const times = (ed.k * ed.k).toFixed(1).replace(/\.0$/, '');
        const exactPro = ed.w % 29 === 0 && ed.h % 29 === 0;
        hint.innerHTML = `基准尺寸 <b>${st.width}×${st.height}</b> → <b>PRO 超采样 ${ed.w}×${ed.h}</b> 格，约 <b>${fmtNum(ed.w * ed.h)}</b> 个位置（豆子约 ${times} 倍）· 需要 <b>${boardsCount(ed.w, ed.h)}</b> 块 29×29 小板${exactPro ? '（刚好铺满）' : ''} · <b>接近原图精度，预览与保存会慢一些</b>`;
      } else {
        const exact = st.width % 29 === 0 && st.height % 29 === 0;
        hint.innerHTML = `当前 <b>${st.width}×${st.height}</b> 格，约 <b>${fmtNum(st.width * st.height)}</b> 个位置 · 需要 <b>${boardsCount(st.width, st.height)}</b> 块 29×29 小板${exact ? '（刚好铺满）' : ''}${st.autoPick ? ' · <b>已按原图尺寸智能推荐</b>' : ''}${st.width * st.height > 9000 ? ' · 尺寸较大，预览会慢一点点' : ''}`;
      }
    }
    $$('[data-style]', body).forEach((b) => b.classList.toggle('is-active', b.dataset.style === st.style));
    const numBtn = $('[data-pv-numbers]', body);
    if (numBtn) {
      numBtn.classList.toggle('is-on', !!st.showNumbers);
      numBtn.setAttribute('aria-pressed', st.showNumbers ? 'true' : 'false');
    }
    const genBtn = $('[data-generate]', body);
    if (genBtn && !busySaving) {
      genBtn.disabled = st.computing;
      genBtn.innerHTML = st.computing ? `${spin('正在生成预览…')}` : `${icon('sparkles')} 生成图纸，进入画室`;
    }
  };

  const bindWorkbench = () => {
    $('[data-change-photo]', body)?.addEventListener('click', () => photoInput.click());
    $('[data-presets]', body)?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-preset]');
      if (!btn) return;
      const key = btn.dataset.preset;
      st.presetKey = key;
      st.autoPick = false;
      const preset = PRESETS.find((p) => p.key === key);
      if (preset) {
        st.width = preset.w;
        st.height = preset.h;
      } else {
        // 切到自定义时，如果原来是正方形，按原图比例给一个建议尺寸
        if (st.imgW && st.imgH) {
          const long = 58;
          if (st.imgW >= st.imgH) {
            st.width = long;
            st.height = clamp(Math.round((long * st.imgH) / st.imgW), 8, 128);
          } else {
            st.height = long;
            st.width = clamp(Math.round((long * st.imgW) / st.imgH), 8, 128);
          }
        }
      }
      st.showAllColors = false;
      syncControls();
      recompute();
    });

    const wIn = $('[data-w-input]', body);
    const hIn = $('[data-h-input]', body);
    const minD = Number(state.config.min_dimension) || 8;
    const maxD = Number(state.config.max_dimension) || 128;
    const ratio = () => st.imgW / Math.max(1, st.imgH);
    const onSizeInput = (changed) => {
      let w = clamp(parseInt(wIn.value, 10) || st.width, minD, maxD);
      let h = clamp(parseInt(hIn.value, 10) || st.height, minD, maxD);
      if (st.lockRatio) {
        if (changed === 'w') h = clamp(Math.round(w / ratio()), minD, maxD);
        else w = clamp(Math.round(h * ratio()), minD, maxD);
      }
      st.width = w;
      st.height = h;
      st.presetKey = 'custom';
      st.autoPick = false;
      syncControls();
      scheduleRecompute();
    };
    wIn?.addEventListener('input', () => onSizeInput('w'));
    hIn?.addEventListener('input', () => onSizeInput('h'));
    wIn?.addEventListener('blur', () => {
      wIn.value = st.width;
      hIn.value = st.height;
    });
    hIn?.addEventListener('blur', () => {
      wIn.value = st.width;
      hIn.value = st.height;
    });
    $('[data-lock-ratio]', body)?.addEventListener('click', () => {
      st.lockRatio = !st.lockRatio;
      if (st.lockRatio) {
        st.height = clamp(Math.round(st.width / ratio()), minD, maxD);
        st.width = clamp(Math.round(st.height * ratio()), minD, maxD);
      }
      syncControls();
      scheduleRecompute();
    });
    $('[data-aspect-btn]', body)?.addEventListener('click', () => {
      const long = Math.max(st.imgW, st.imgH) >= 1600 ? 116 : 58;
      if (st.imgW >= st.imgH) {
        st.width = long;
        st.height = clamp(Math.round((long * st.imgH) / st.imgW), minD, maxD);
      } else {
        st.height = long;
        st.width = clamp(Math.round((long * st.imgW) / st.imgH), minD, maxD);
      }
      st.width = clamp(st.width, minD, maxD);
      st.height = clamp(st.height, minD, maxD);
      st.presetKey = 'custom';
      st.autoPick = true;
      syncControls();
      recompute();
    });

    $('[data-styles]', body)?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-style]');
      if (!btn) return;
      const next = normalizeCellStyle(btn.dataset.style);
      if (next === st.style) return;
      st.style = next;
      syncControls();
      renderPreview();
    });

    $('[data-pv-numbers]', body)?.addEventListener('click', () => {
      st.showNumbers = !st.showNumbers;
      syncControls();
      renderPreview();
    });

    $('[data-limits]', body)?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-limit]');
      if (!btn) return;
      st.limitColors = Number(btn.dataset.limit) || 0;
      st.showAllColors = false;
      syncControls();
      recompute();
    });

    $('[data-clarities]', body)?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-clarity]');
      if (!btn) return;
      const v = Number(btn.dataset.clarity);
      if (v === st.clarity) return;
      if (v === 3) {
        // 极致清晰 PRO 会以约 2 倍格数做超采样（豆子约为 4 倍），先说明变化与性能开销再启用
        const ok = await confirmDialog({
          title: '开启「极致清晰 PRO」模式？',
          message:
            'PRO 会用约 2 倍格数重新采样原图（如 116×73 会升到 232×146，豆子数量约为原来的 4 倍），线条、色块和渐变都会更贴近原图。这是超大图模式：最多用到 256 格长边，预览、保存、进入画室和拼豆都会更花时间与豆子，低配设备可能有点卡。确认后会立刻换成 PRO 精度预览，不满意随时可以切回「清晰」。',
          confirmText: '我知道了，开启 PRO 极致清晰',
          cancelText: '先不用，保持原样',
          iconName: 'alert',
        });
        if (!ok) return;
      }
      st.clarity = v;
      syncControls();
      recompute();
    });

    $('[data-perceptual]', body)?.addEventListener('change', (e) => {
      st.perceptual = !!e.target.checked;
      recompute();
    });

    $$('[data-adj]', body).forEach((input) => {
      input.addEventListener('input', () => {
        const key = input.dataset.adj;
        st[key] = Number(input.value) || 0;
        const out = $(`[data-out="${key}"]`, body);
        if (out) out.textContent = key === 'tolerance' ? String(st[key]) : `${st[key] > 0 ? '+' : ''}${st[key]}`;
        scheduleRecompute();
      });
    });

    $('[data-remove-bg]', body)?.addEventListener('change', (e) => {
      st.removeBg = e.target.checked;
      const row = $('[data-tol-row]', body);
      if (row) row.hidden = !st.removeBg;
      recompute();
    });
    $('[data-dither]', body)?.addEventListener('change', (e) => {
      st.dither = e.target.checked;
      recompute();
    });

    $('[data-generate]', body)?.addEventListener('click', generate);
  };

  const scheduleRecompute = debounce(() => {
    if (!disposed) recompute();
  }, 140);

  const recompute = () => {
    if (disposed || !st.img) return;
    const mySeq = ++seq;
    st.computing = true;
    const loading = $('[data-pv-loading]', body);
    if (loading) loading.classList.remove('is-hidden');
    syncControls();
    // 让加载态先上屏，再进行像素计算
    later(() => {
      if (disposed || mySeq !== seq) return;
      try {
        const ed = effDims();
        const result = photoToPattern(st.img, {
          width: ed.w,
          height: ed.h,
          palette: state.palette,
          removeBg: st.removeBg,
          tolerance: st.tolerance,
          brightness: st.brightness,
          contrast: st.contrast,
          saturation: st.saturation,
          limitColors: st.limitColors,
          dither: st.dither,
          clarity: st.clarity,
          perceptual: st.perceptual,
        });
        result.w = ed.w;
        result.h = ed.h;
        result.scale = ed.k;
        if (mySeq !== seq) return;
        st.result = result;
        st.computing = false;
        renderPreview();
      } catch (err) {
        st.computing = false;
        st.result = null;
        if (loading) loading.classList.add('is-hidden');
        toast(err.message || '生成预览时出了点小状况，换一张图试试', 'error');
        syncControls();
      }
    }, 40);
  };

  const renderPreview = () => {
    const r = st.result;
    const canvas = $('[data-preview-canvas]', body);
    if (!canvas || !r) return;
    const loading = $('[data-pv-loading]', body);
    const emptyEl = $('[data-pv-empty]', body);
    loading?.classList.add('is-hidden');

    const rw = Number(r.w) || st.width;
    const rh = Number(r.h) || st.height;
    const maxDim = Math.max(rw, rh);
    // 预览按约 1200px 的像素宽度绘制，再由浏览器缩小到卡片宽度，小格子和色号都能看清不糊
    const cellSize = Math.max(4, Math.min(30, Math.floor(1200 / maxDim)));
    if (r.beads === 0) {
      canvas.width = 10;
      canvas.height = 10;
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, 10, 10);
      if (emptyEl) {
        emptyEl.hidden = false;
        emptyEl.innerHTML = `<b>整张图都被当成背景去掉啦</b><span>把“去背强度”调小一点，或者关掉去背景再试试。</span>`;
      }
    } else {
      if (emptyEl) emptyEl.hidden = true;
      renderPatternArt(canvas, { width: rw, height: rh, cells: r.cells }, { palette: state.palette, cellSize, background: false, style: st.style, numbers: st.showNumbers });
    }
    $$('[data-style-prev]', body).forEach((cv) => {
      if (!cv.getContext) return;
      const idxs = [0, 40, 84, 40, 120, 12, 84, 12, 0];
      renderPatternArt(cv, { width: 3, height: 3, cells: idxs }, { palette: state.palette, cellSize: 12, background: false, style: cv.dataset.stylePrev });
    });

    const setText = (sel, text) => {
      const el = $(sel, body);
      if (el) el.textContent = text;
    };
    const clarityInfo = CLARITIES.find((c) => c.key === st.clarity) || CLARITIES[1];
    setText('[data-pv-clarity]', Number(st.clarity) === 3 ? '清晰度 · 极致清晰 PRO' : `清晰度 · ${clarityInfo.label}`);
    setText('[data-pv-colors]', `${r.colors} 色`);
    setText('[data-pv-beads]', `${fmtNum(r.beads)} 颗`);
    setText('[data-pv-size]', `${rw}×${rh}`);
    setText('[data-pv-count]', `${fmtNum(r.beads)} 颗`);
    setText('[data-pv-boards]', `${boardsCount(rw, rh)} 块`);
    setText('[data-pv-time]', r.beads ? formatDuration(estimateMinutes(r.beads)) : '—');

    const pvcSummary = $('[data-pvc-summary]', body);
    const list = $('[data-pvc-list]', body);
    const used = r.used || [];
    if (pvcSummary) pvcSummary.textContent = `${used.length} 种颜色 · 按用量从多到少排列 · 点色号可复制`;
    if (list) {
      const MAX_INLINE = 12;
      const shown = st.showAllColors ? used : used.slice(0, MAX_INLINE);
      list.innerHTML =
        shown
          .map(
            (c) => `<button type="button" class="pvc-item" data-code="${esc(c.code)}" title="点击复制色号 ${esc(c.code)}">
              <span class="pvc-swatch" style="background:${c.hex}"></span>
              <span class="pvc-code"><b>${esc(c.code)}</b><small>${esc(c.series_name)}</small></span>
              <span class="pvc-count">${fmtNum(c.count)} 颗</span>
            </button>`
          )
          .join('') +
        (used.length > MAX_INLINE
          ? `<button type="button" class="pvc-more" data-pvc-more>${st.showAllColors ? '收起色号清单' : `展开全部 ${used.length} 个色号`} ${icon('chevronDown')}</button>`
          : '');
      $$('.pvc-item', list).forEach((btn) =>
        btn.addEventListener('click', async () => {
          const ok = await copyText(btn.dataset.code);
          toast(ok ? `色号 ${btn.dataset.code} 已复制` : '复制失败，请手动记住色号', ok ? 'success' : 'error', 1600);
        })
      );
      $('[data-pvc-more]', list)?.addEventListener('click', () => {
        st.showAllColors = !st.showAllColors;
        renderPreview();
      });
    }
    // 预览（重新）生成完毕：恢复“生成图纸”按钮并刷新尺寸提示等控件状态
    syncControls();
  };

  const defaultTitle = () => {
    const raw = st.fileName.replace(/\.[^.]+$/, '').trim();
    const generic = /^(img|image|photo|dsc|wx|mmexport|screenshot|截屏|屏幕截图|微信图片)[_\-\s\d]*$/i.test(raw);
    if (!raw || generic) {
      const d = new Date();
      return `我的拼豆图纸 · ${d.getMonth() + 1}/${d.getDate()}`;
    }
    return raw.replace(/[_]+/g, ' ').slice(0, 30);
  };

  const generate = async () => {
    if (busySaving) return;
    if (!st.result || st.computing) {
      toast('预览还在准备中，稍等一下下', 'info');
      return;
    }
    if (st.result.beads === 0) {
      toast('图纸里一颗豆子都没有，先调低去背强度或关掉去背景', 'error');
      return;
    }
    const user = await ensureLogin('登录后就能把这张图纸保存进你的豆仓，之后随时回来接着拼或邀请朋友一起改。');
    if (!user) return;
    busySaving = true;
    const btn = $('[data-generate]', body);
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `${spin('正在保存原图…')}`;
    }
    let uploadId = null;
    try {
      const up = await uploadImage(st.file);
      uploadId = up.upload.id;
    } catch (err) {
      // 原图保存失败时不阻塞图纸保存（例如仅图片格式识别问题），但给出提示
      if (err.code === 'quota_exceeded') {
        toast(err.message, 'error');
        busySaving = false;
        if (btn) btn.disabled = false;
        syncControls();
        return;
      }
      toast(`原图保存遇到一点问题，图纸仍会为你保存：${err.message}`, 'info', 3600);
    }
    if (btn) btn.innerHTML = `${spin('正在生成图纸…')}`;
    try {
      const payload = {
        title: defaultTitle(),
        width: Number(st.result.w) || effDims().w,
        height: Number(st.result.h) || effDims().h,
        cell_style: st.style,
        cells: st.result.cells,
      };
      if (uploadId) payload.source_upload_id = uploadId;
      const res = await api('/patterns', { method: 'POST', body: payload });
      toast('图纸已保存到你的豆仓，去画室继续完善吧', 'success');
      busySaving = false;
      ctx.navigate(`/studio/${res.pattern.id}`);
    } catch (err) {
      busySaving = false;
      toast(err.message || '保存失败，请稍后再试', 'error');
      syncControls();
    }
  };

  renderDropzone();
}
