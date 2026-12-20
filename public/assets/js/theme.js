/**
 * 豆纸铺 · 外观与主题
 * - 9 套主题配色（含一套夜幕深色）+ 自定义主色 / 纸面底色 / 底纹图案
 * - 通过覆盖文档根节点的 CSS 变量即时生效；登录用户保存后写入账号，跨设备同步
 */
import { api } from './api.js';
import { state } from './state.js';
import { icon, esc, openModal, toast } from './ui.js';

const STORAGE_KEY = 'pindou_theme_v1';

export const DEFAULT_THEME = { preset: 'caramel', accent: '', paper: '', pattern: 'dots', density: 'cozy' };

/* ------------------------------------------------------------------ */
/* 颜色小工具                                                           */
/* ------------------------------------------------------------------ */

function normHex(value, fallback = '#000000') {
  const v = String(value || '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : fallback;
}

function hexToRgb(hex) {
  const h = normHex(hex).slice(1);
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function rgbToHex(r, g, b) {
  const c = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return '#' + c(r) + c(g) + c(b);
}

function mix(a, b, t) {
  const A = hexToRgb(a);
  const B = hexToRgb(b);
  const k = Math.max(0, Math.min(1, t));
  return rgbToHex(A[0] + (B[0] - A[0]) * k, A[1] + (B[1] - A[1]) * k, A[2] + (B[2] - A[2]) * k);
}

function rgbStr(hex) {
  return hexToRgb(hex).join(', ');
}

function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function withAlpha(hex, alpha) {
  return `rgba(${rgbStr(hex)}, ${alpha})`;
}

/* ------------------------------------------------------------------ */
/* 主题预设                                                             */
/* ------------------------------------------------------------------ */

export const THEME_PRESETS = [
  {
    key: 'caramel', name: '焦糖奶油', note: '默认 · 明亮温暖',
    paper: '#fbf2e3', paper2: '#f4e7d4', card: '#fffdf7', card2: '#fffefa', line: '#ead8c2',
    ink: '#3b2719', ink2: '#6a4a33', ink3: '#8b7260', ink4: '#b5a08c',
    brown: '#98603e', caramel: '#e3845c', tape: '#f0ad5e', link: '#b25b2e',
    green: '#94aa6f', greenInk: '#4e6633', red: '#d05a4b', blue: '#82a6bd', pink: '#de93ab', yellow: '#f4c563',
  },
  {
    key: 'cocoa', name: '复古可可', note: '原来的手帐棕',
    paper: '#f7efe2', paper2: '#f1e6d5', card: '#fffbf3', card2: '#fffdf8', line: '#e6d6c2',
    ink: '#3f2a1d', ink2: '#6b4a32', ink3: '#8a7260', ink4: '#b29c88',
    brown: '#8c5a3c', caramel: '#d9825b', tape: '#e9a15b', link: '#9a552f',
    green: '#8fa36b', greenInk: '#4e6633', red: '#c9584a', blue: '#7c9db1', pink: '#d58fa4', yellow: '#f0c060',
  },
  {
    key: 'matcha', name: '抹茶奶绿', note: '清爽护眼',
    paper: '#f1f5e6', paper2: '#e7eed7', card: '#fcfef7', card2: '#fefffa', line: '#d6e2c1',
    ink: '#25301f', ink2: '#43533a', ink3: '#67785d', ink4: '#9bab90',
    brown: '#55743f', caramel: '#7ba85a', tape: '#e9c05c', link: '#4a7530',
    green: '#86ab5f', greenInk: '#3f5a2e', red: '#d06755', blue: '#82aab0', pink: '#e29fae', yellow: '#f1c95d',
  },
  {
    key: 'sakura', name: '樱花麻薯', note: '软乎乎的粉',
    paper: '#fdf0f2', paper2: '#f9e3e7', card: '#fffafb', card2: '#fffcfd', line: '#f1d3d9',
    ink: '#40282c', ink2: '#6d4a52', ink3: '#987179', ink4: '#c2a0a7',
    brown: '#ad5a6b', caramel: '#e9849b', tape: '#f3b37e', link: '#bd4f68',
    green: '#9bb07c', greenInk: '#56683c', red: '#d6585d', blue: '#8fa9c4', pink: '#ea9bb3', yellow: '#f5cc78',
  },
  {
    key: 'ocean', name: '海盐苏打', note: '干净通透',
    paper: '#edf5f9', paper2: '#e0edf3', card: '#fbfeff', card2: '#fdffff', line: '#cee0e8',
    ink: '#1f2e38', ink2: '#3d5463', ink3: '#64808f', ink4: '#9ab2bf',
    brown: '#3f7391', caramel: '#4f9ec2', tape: '#f2b45f', link: '#2a78a0',
    green: '#7cae9a', greenInk: '#3d6b5a', red: '#d3615a', blue: '#4f9ac6', pink: '#e59bb4', yellow: '#f2c868',
  },
  {
    key: 'grape', name: '葡萄汽水', note: '甜甜的紫',
    paper: '#f5f0fb', paper2: '#ebe2f6', card: '#fdfbff', card2: '#fffaff', line: '#dfd1ee',
    ink: '#2d2340', ink2: '#4e3e6b', ink3: '#766692', ink4: '#a99cc0',
    brown: '#6f55a3', caramel: '#8f6fce', tape: '#f0b269', link: '#6446ab',
    green: '#8fae86', greenInk: '#4f6a47', red: '#d7626a', blue: '#86a1d6', pink: '#e297c4', yellow: '#f2c870',
  },
  {
    key: 'lemon', name: '柠檬奶油', note: '元气满满',
    paper: '#fdf7df', paper2: '#f8eec6', card: '#fffef6', card2: '#fffffb', line: '#ece0b8',
    ink: '#3b321c', ink2: '#665634', ink3: '#8c7b55', ink4: '#b8aa84',
    brown: '#96742b', caramel: '#e3a637', tape: '#f3b84b', link: '#9e6810',
    green: '#97ad64', greenInk: '#536832', red: '#d4634f', blue: '#86a8b8', pink: '#e59aa6', yellow: '#f6c94c',
  },
  {
    key: 'peach', name: '蜜桃乌龙', note: '温柔暖橘',
    paper: '#fdf1e8', paper2: '#f9e3d3', card: '#fffbf7', card2: '#fffdfb', line: '#f0d6c2',
    ink: '#3d2a21', ink2: '#6c4c3d', ink3: '#977566', ink4: '#c1a394',
    brown: '#a35f3c', caramel: '#e98456', tape: '#f2b266', link: '#b85c27',
    green: '#98ad77', greenInk: '#536a3f', red: '#d95f52', blue: '#8aa8bd', pink: '#eb9caf', yellow: '#f5c56b',
  },
  {
    key: 'mint', name: '薄荷奶糖', note: '清凉薄荷',
    paper: '#eef8f2', paper2: '#e0f2e8', card: '#fbfefd', card2: '#fdfffe', line: '#cbe6d8',
    ink: '#20332b', ink2: '#3b574b', ink3: '#618075', ink4: '#98b3a8',
    brown: '#3d7b65', caramel: '#4fae8f', tape: '#f0b868', link: '#2a8166',
    green: '#7eb08f', greenInk: '#3f6b54', red: '#d6655d', blue: '#7faac6', pink: '#e59cb3', yellow: '#f2c96e',
  },
  {
    key: 'midnight', name: '夜灯墨蓝', note: '深色模式',
    dark: true,
    paper: '#201b18', paper2: '#181412', card: '#2c2520', card2: '#342c25', line: '#4a3e35',
    ink: '#f6ecdf', ink2: '#dccbb8', ink3: '#b6a491', ink4: '#8a7968',
    brown: '#e0a377', caramel: '#f0956a', tape: '#f2b163', link: '#f2a56e',
    green: '#a3bd7f', greenInk: '#c0d6a0', red: '#ef8173', blue: '#93b9d4', pink: '#eba4b9', yellow: '#f5cd77',
  },
];

export const PATTERNS = [
  ['dots', '圆点纸', '●'],
  ['grid', '格纹纸', '▦'],
  ['lines', '横线本', '☰'],
  ['cross', '绣点纸', '✣'],
  ['plain', '纯色纸', '□'],
];

const ACCENT_CHOICES = ['#e3845c', '#f0a04b', '#c9584a', '#d6557f', '#8f6fce', '#5b8fd6', '#3fa6a0', '#6aa84f', '#b08968', '#2f3a4a'];

const PAPER_CHOICES = ['#fbf2e3', '#fff9f0', '#fdf0f2', '#eef8f2', '#edf5f9', '#f5f0fb', '#fdf7df', '#3a332d', '#20242c'];

const PAPER_LABELS = { '#fbf2e3': '焦糖纸', '#fff9f0': '暖白纸', '#fdf0f2': '樱花纸', '#eef8f2': '薄荷纸', '#edf5f9': '海盐纸', '#f5f0fb': '葡萄纸', '#fdf7df': '柠檬纸', '#3a332d': '暖夜纸', '#20242c': '墨蓝夜' };

function findPreset(key) {
  return THEME_PRESETS.find((p) => p.key === key) || THEME_PRESETS[0];
}

/**
 * 把“预设 + 自定义主色 / 底色”展开成完整的 CSS 变量表。
 */
export function computeVars(theme) {
  const st = { ...DEFAULT_THEME, ...(theme || {}) };
  const base = findPreset(st.preset);
  let def = { ...base };

  // 自定义纸面底色：按底色明暗自动切换文字与卡纸色，保证可读性
  const customPaper = /^#[0-9a-fA-F]{6}$/.test(st.paper || '') ? st.paper.toLowerCase() : '';
  if (customPaper) {
    const dark = luminance(customPaper) < 0.36;
    const inkRef = dark ? findPreset('midnight') : base.dark ? findPreset('caramel') : base;
    def = {
      ...def,
      dark,
      paper: customPaper,
      paper2: mix(customPaper, inkRef.ink, dark ? 0.06 : 0.06),
      card: dark ? mix(customPaper, inkRef.ink, 0.09) : mix(customPaper, '#ffffff', 0.62),
      card2: dark ? mix(customPaper, inkRef.ink, 0.13) : mix(customPaper, '#ffffff', 0.8),
      line: dark ? mix(customPaper, inkRef.ink, 0.2) : mix(customPaper, inkRef.ink, 0.16),
      ink: inkRef.ink, ink2: inkRef.ink2, ink3: inkRef.ink3, ink4: inkRef.ink4,
      brown: dark ? mix(def.caramel, '#ffffff', 0.18) : mix(def.caramel, inkRef.ink, 0.34),
    };
  }

  const dark = !!def.dark;
  const customAccent = /^#[0-9a-fA-F]{6}$/.test(st.accent || '') ? st.accent.toLowerCase() : '';
  if (customAccent) {
    def.caramel = customAccent;
    def.brown = dark ? mix(customAccent, '#ffffff', 0.2) : mix(customAccent, def.ink, 0.32);
    def.link = dark ? mix(customAccent, '#ffffff', 0.22) : mix(customAccent, '#000000', 0.26);
    def.glow = customAccent;
  }

  const paper = def.paper;
  const card = def.card;
  const ink = def.ink;
  const soft = dark ? paper : '#ffffff';
  const tint = (t) => (dark ? mix(paper, '#ffffff', t * 0.11) : mix(paper, '#ffffff', t));

  const cream1 = dark ? mix(card, '#ffffff', 0.07) : tint(0.55);
  const cream2 = dark ? mix(card, '#ffffff', 0.035) : tint(0.3);
  const cream3 = dark ? mix(card, '#ffffff', 0.05) : tint(0.38);
  const cream4 = dark ? mix(card, '#ffffff', 0.09) : mix(card, '#ffffff', 0.5);
  const cream5 = def.card2;
  const cream6 = dark ? mix(def.tape, paper, 0.82) : mix(def.tape, soft, 0.72);
  const cream7 = dark ? mix(def.pink, paper, 0.84) : mix(def.pink, soft, 0.82);
  const cream8 = card;
  const sand1 = dark ? tint(0.16) : tint(0.16);
  const sand2 = tint(0.12);
  const sand3 = tint(0.08);
  const sand4 = tint(0.2);
  const sand5 = tint(0.065);
  const sand6 = tint(0.24);
  const sand7 = tint(0.145);
  const sand8 = tint(0.1);
  const sand9 = dark ? mix(paper, '#000000', 0.22) : tint(0.035);
  const sand10 = tint(0.3);
  const sand11 = tint(0.22);
  const sand12 = dark ? mix(def.pink, paper, 0.86) : mix(def.pink, soft, 0.86);
  const sand13 = tint(0.3);
  const sand14 = tint(0.2);
  const sand15 = tint(0.17);
  const sand16 = dark ? mix(def.yellow, paper, 0.82) : mix(def.yellow, soft, 0.68);
  const sand17 = tint(0.14);
  const sand18 = tint(0.18);
  const sand19 = dark ? mix(paper, ink, 0.1) : mix(paper, ink, 0.07);
  const mint1 = mix(def.green, soft, 0.78);
  const mint2 = mix(def.green, soft, 0.9);
  const mint3 = mix(def.green, soft, 0.86);
  const mint4 = mix(def.green, soft, 0.87);
  const mint5 = mix(def.green, soft, 0.88);
  const sky1 = mix(def.blue, soft, 0.84);
  const sky2 = dark ? mix(def.blue, paper, 0.72) : mix(def.blue, soft, 0.66);
  const sky3 = dark ? mix(def.blue, paper, 0.8) : mix(def.blue, soft, 0.73);
  const glow = def.glow || def.tape;

  const vars = {
    ink: def.ink, 'ink-rgb': rgbStr(def.ink), 'ink-2': def.ink2, 'ink-3': def.ink3, 'ink-4': def.ink4,
    brown: def.brown, 'brown-rgb': rgbStr(def.brown), caramel: def.caramel, tape: def.tape, link: def.link,
    paper, 'paper-rgb': rgbStr(paper), 'paper-2': def.paper2, card, 'card-2': def.card2, 'card-rgb': rgbStr(card), line: def.line,
    green: def.green, 'green-ink': def.greenInk, red: def.red, blue: def.blue, pink: def.pink, yellow: def.yellow,
    'dot-rgb': dark ? '255, 238, 216' : rgbStr(mix(def.brown, paper, 0.25)),
    'dot-alpha': dark ? '0.1' : '0.16',
    'glow-rgb': rgbStr(glow),
    'glow-1': withAlpha(glow, dark ? 0.09 : 0.2),
    'glow-2': withAlpha(def.green, dark ? 0.06 : 0.12),
    'glow-3': withAlpha(def.caramel, dark ? 0.07 : 0.1),
    'grid-line': dark ? `rgba(${rgbStr(ink)}, 0.1)` : `rgba(${rgbStr(ink)}, 0.07)`,
    'cream-1': cream1, 'cream-2': cream2, 'cream-3': cream3, 'cream-4': cream4, 'cream-5': cream5,
    'cream-6': cream6, 'cream-7': cream7, 'cream-8': cream8,
    'cream1-rgb': rgbStr(cream1), 'cream6-rgb': rgbStr(cream6),
    'sand-1': sand1, 'sand-2': sand2, 'sand-3': sand3, 'sand-4': sand4, 'sand-5': sand5, 'sand-6': sand6,
    'sand-7': sand7, 'sand-8': sand8, 'sand-9': sand9, 'sand-10': sand10, 'sand-11': sand11, 'sand-12': sand12,
    'sand-13': sand13, 'sand-14': sand14, 'sand-15': sand15, 'sand-16': sand16, 'sand-17': sand17,
    'sand-18': sand18, 'sand-19': sand19,
    'mint-1': mint1, 'mint-2': mint2, 'mint-3': mint3, 'mint-4': mint4, 'mint-5': mint5,
    'sky-1': sky1, 'sky-2': sky2, 'sky-3': sky3,
  };
  return { vars, dark, def };
}

/* ------------------------------------------------------------------ */
/* 读取 / 应用 / 保存                                                    */
/* ------------------------------------------------------------------ */

function sanitize(input) {
  const src = input && typeof input === 'object' ? input : {};
  const out = { ...DEFAULT_THEME };
  if (THEME_PRESETS.some((p) => p.key === src.preset)) out.preset = src.preset;
  if (PATTERNS.some(([k]) => k === src.pattern)) out.pattern = src.pattern;
  if (typeof src.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(src.accent)) out.accent = src.accent.toLowerCase();
  if (typeof src.paper === 'string' && /^#[0-9a-fA-F]{6}$/.test(src.paper)) out.paper = src.paper.toLowerCase();
  if (src.density === 'compact') out.density = 'compact';
  return out;
}

export function loadLocalTheme() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return sanitize(JSON.parse(raw));
  } catch (err) {
    /* 忽略损坏的本地设置 */
  }
  return { ...DEFAULT_THEME };
}

function saveLocalTheme(theme) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(theme));
  } catch (err) {
    /* 忽略隐私模式下的写入失败 */
  }
}

export function currentTheme() {
  return loadLocalTheme();
}

export function applyTheme(theme) {
  const st = sanitize(theme);
  const { vars, dark } = computeVars(st);
  const root = document.documentElement;
  for (const [key, value] of Object.entries(vars)) {
    root.style.setProperty('--' + key, value);
  }
  root.dataset.theme = st.preset;
  root.dataset.pattern = st.pattern;
  root.dataset.density = st.density;
  root.dataset.dark = dark ? '1' : '0';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', vars.paper);
  return st;
}

/**
 * 启动时尽早应用本机保存的外观；登录后若账号里存有外观则以账号为准。
 */
export function applyStoredTheme() {
  return applyTheme(loadLocalTheme());
}

export function syncThemeFromUser() {
  const remote = state.user && state.user.theme;
  if (remote && typeof remote === 'object' && remote.preset) {
    const merged = sanitize(remote);
    saveLocalTheme(merged);
    applyTheme(merged);
    return merged;
  }
  return applyTheme(loadLocalTheme());
}

/* ------------------------------------------------------------------ */
/* 外观设置弹窗                                                         */
/* ------------------------------------------------------------------ */

export function openThemeModal() {
  const initial = loadLocalTheme();
  let draft = { ...initial };
  let saved = false;

  const preview = () => {
    applyTheme(draft);
  };

  const content = `
    <div class="theme-modal">
      <div class="theme-head">
        <div>
          <span class="hand-tag">MAKE IT YOURS</span>
          <h3>外观与配色</h3>
          <p>换一套喜欢的配色，或者挑一张纸当画布底色。所有页面会立刻跟着换装，登录后还会同步到你的账号。</p>
        </div>
        <span class="theme-live-badge">${icon('palette')} 实时预览中</span>
      </div>

      <section class="theme-section">
        <div class="theme-sec-head"><h4>配色方案</h4><small>点一下就能预览，棕色不再是唯一选择</small></div>
        <div class="theme-grid" data-theme-grid>
          ${THEME_PRESETS.map((p) => {
            const v = computeVars({ ...draft, preset: p.key, paper: '', accent: '' }).vars;
            return `<button type="button" class="theme-card" data-theme-preset="${p.key}" title="${esc(p.name)} · ${esc(p.note)}">
              <span class="tc-preview" style="background:${v.paper};border-color:${v.line}">
                <i style="background:${v.card};border-color:${v.ink}"></i>
                <i class="tc-card" style="background:${v.cream1};border-color:${v.ink}"></i>
                <b style="background:${v.caramel}"></b>
                <b style="background:${v.tape}"></b>
                <b style="background:${v.green}"></b>
                <b style="background:${v.pink}"></b>
                <em style="background:${v.ink}"></em>
              </span>
              <span class="tc-meta"><b>${esc(p.name)}</b><small>${esc(p.note)}</small></span>
              <span class="tc-check">${icon('check')}</span>
            </button>`;
          }).join('')}
        </div>
      </section>

      <section class="theme-section">
        <div class="theme-sec-head"><h4>底纹图案</h4><small>决定纸面上的纹理</small></div>
        <div class="theme-patterns" data-pattern-grid>
          ${PATTERNS.map(([key, label, glyph]) => `<button type="button" class="pattern-pick" data-pattern-pick="${key}"><i>${glyph}</i><span>${esc(label)}</span></button>`).join('')}
        </div>
      </section>

      <section class="theme-section theme-custom">
        <div class="theme-custom-col">
          <div class="theme-sec-head"><h4>主色 <small>按钮、强调色</small></h4></div>
          <div class="theme-swatches" data-accent-grid>
            ${ACCENT_CHOICES.map((c) => `<button type="button" class="theme-swatch-dot" style="background:${c}" data-accent-pick="${c}" aria-label="主色 ${c}"></button>`).join('')}
            <label class="theme-color-rainbow" title="自定义主色">
              <input type="color" data-accent-input value="${esc(draft.accent || baseCaramel(draft))}" aria-label="自定义主色">
              <span>自定义</span>
            </label>
          </div>
        </div>
        <div class="theme-custom-col">
          <div class="theme-sec-head"><h4>纸面底色 <small>深色会自动切换为夜间配色</small></h4></div>
          <div class="theme-swatches" data-paper-grid>
            ${PAPER_CHOICES.map((c) => `<button type="button" class="theme-paper-dot" style="background:${c}" data-paper-pick="${c}" title="${esc(PAPER_LABELS[c] || c)}" aria-label="${esc(PAPER_LABELS[c] || c)}"></button>`).join('')}
            <label class="theme-color-rainbow" title="自定义底色">
              <input type="color" data-paper-input value="${esc(draft.paper || findPreset(draft.preset).paper)}" aria-label="自定义纸面底色">
              <span>自定义</span>
            </label>
          </div>
        </div>
      </section>

      <section class="theme-sample" aria-hidden="true">
        <div class="ts-card">
          <span class="ts-tag">PREVIEW</span>
          <b>标题长这样</b>
          <p>这是一段示例文字，看看新配色读起来舒不舒服。</p>
          <div class="ts-actions"><span class="ts-btn-main">主按钮</span><span class="ts-btn-soft">次按钮</span><span class="ts-pill">标签</span></div>
        </div>
        <div class="ts-note">
          <span class="ts-dot"></span><span class="ts-dot"></span><span class="ts-dot"></span>
          <small>${state.user ? '保存后会同步到账号，换设备登录也还在' : '未登录时会先保存在这台设备上'}</small>
        </div>
      </section>

      <div class="theme-actions">
        <button class="btn btn-paper" type="button" data-theme-reset>${icon('refresh')} 恢复默认</button>
        <span class="theme-actions-gap"></span>
        <button class="btn btn-paper" type="button" data-theme-cancel>取消</button>
        <button class="btn btn-ink" type="button" data-theme-save>${icon('check')} 保存并应用</button>
      </div>
    </div>`;

  const modal = openModal({
    className: 'modal-theme',
    content,
    dismissible: true,
    onMount(body, m) {
      const syncUI = () => {
        body.querySelectorAll('[data-theme-preset]').forEach((b) => b.classList.toggle('is-active', b.dataset.themePreset === draft.preset && !draft.paper && !draft.accent));
        body.querySelectorAll('[data-pattern-pick]').forEach((b) => b.classList.toggle('is-active', b.dataset.patternPick === draft.pattern));
        body.querySelectorAll('[data-accent-pick]').forEach((b) => b.classList.toggle('is-active', b.dataset.accentPick.toLowerCase() === (draft.accent || '').toLowerCase()));
        body.querySelectorAll('[data-paper-pick]').forEach((b) => b.classList.toggle('is-active', b.dataset.paperPick.toLowerCase() === (draft.paper || '').toLowerCase()));
        const accentInput = body.querySelector('[data-accent-input]');
        if (accentInput) accentInput.value = draft.accent || baseCaramel(draft);
        const paperInput = body.querySelector('[data-paper-input]');
        if (paperInput) paperInput.value = draft.paper || findPreset(draft.preset).paper;
      };
      const update = (patch, reapply = true) => {
        draft = sanitize({ ...draft, ...patch });
        if (reapply) preview();
        syncUI();
      };
      body.querySelector('[data-theme-grid]')?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-theme-preset]');
        if (!btn) return;
        // 切换配色时保留底纹，清掉单独调过的主色/底色，让整套预设完整生效
        update({ preset: btn.dataset.themePreset, accent: '', paper: '' });
      });
      body.querySelector('[data-pattern-grid]')?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-pattern-pick]');
        if (!btn) return;
        update({ pattern: btn.dataset.patternPick });
      });
      body.querySelector('[data-accent-grid]')?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-accent-pick]');
        if (!btn) return;
        update({ accent: btn.dataset.accentPick });
      });
      body.querySelector('[data-paper-grid]')?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-paper-pick]');
        if (!btn) return;
        update({ paper: btn.dataset.paperPick });
      });
      const accentInput = body.querySelector('[data-accent-input]');
      accentInput?.addEventListener('input', () => update({ accent: accentInput.value }));
      const paperInput = body.querySelector('[data-paper-input]');
      paperInput?.addEventListener('input', () => update({ paper: paperInput.value }));

      body.querySelector('[data-theme-reset]')?.addEventListener('click', () => {
        let next = { ...DEFAULT_THEME };
        // 恢复默认配色，但保留已经选好的底纹
        update({ ...next, pattern: draft.pattern });
        // 主色/底色输入框需要跟着刷新
        syncUI();
        toast('已恢复默认配色，记得点保存', 'info', 1800);
      });
      body.querySelector('[data-theme-cancel]')?.addEventListener('click', () => m.close());
      const saveBtn = body.querySelector('[data-theme-save]');
      saveBtn?.addEventListener('click', async () => {
        saveBtn.disabled = true;
        const finalTheme = sanitize(draft);
        saveLocalTheme(finalTheme);
        if (state.user) {
          try {
            const res = await api('/me/appearance', { method: 'PUT', body: { theme: finalTheme } });
            if (res.user) state.user = { ...state.user, ...res.user };
            toast('外观已保存，并同步到你的账号', 'success');
          } catch (err) {
            toast('已应用到这台设备，但同步到账号失败：' + (err.message || '请稍后再试'), 'error', 3600);
          }
        } else {
          toast('外观已保存到这台设备，登录后可同步到账号', 'success');
        }
        saved = true;
        m.close();
      });
      syncUI();
    },
    onClose: () => {
      if (!saved) applyTheme(initial);
    },
  });
  return modal;
}

function baseCaramel(theme) {
  return findPreset(theme.preset).caramel;
}

/**
 * 豆仓页上的“一键换色”：保留底纹，切换整套配色；登录时同步到账号。
 */
export async function quickTheme(presetKey, extra = {}) {
  if (!THEME_PRESETS.some((p) => p.key === presetKey)) return null;
  const cur = loadLocalTheme();
  const next = sanitize({ ...cur, ...extra, preset: presetKey, accent: '', paper: '' });
  saveLocalTheme(next);
  applyTheme(next);
  if (state.user) {
    try {
      const res = await api('/me/appearance', { method: 'PUT', body: { theme: next } });
      if (res.user) state.user = { ...state.user, ...res.user };
    } catch (err) {
      toast('配色已应用，但同步到账号失败', 'error', 2200);
    }
  }
  return next;
}
