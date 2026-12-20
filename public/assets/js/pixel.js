/**
 * 拼豆像素引擎：色卡工具、图纸绘制、照片转图纸、导出。
 */

export const SERIES = {
  A: '奶油黄',
  B: '森系绿',
  C: '晴空蓝',
  D: '葡萄紫',
  E: '樱花粉',
  F: '莓果红',
  G: '焦糖棕',
  H: '云朵白',
  M: '莫兰迪',
  P: '糖果色',
  R: '复古色',
};

export const BOARD = 29;
const INK = '#3F2A1D';
const PAPER_BG = '#F5ECE0';
const CARD_BG = '#FFFBF3';

/* ------------------------------------------------------------------ */
/* 颜色与统计                                                           */
/* ------------------------------------------------------------------ */

export function hexToRgb(hex) {
  const h = String(hex || '#000000').replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.padEnd(6, '0');
  return [parseInt(full.slice(0, 2), 16) || 0, parseInt(full.slice(2, 4), 16) || 0, parseInt(full.slice(4, 6), 16) || 0];
}

export function rgbToHex(r, g, b) {
  const to = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`;
}

export function luminance(r, g, b) {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

export function inkFor(hex) {
  const [r, g, b] = hexToRgb(hex);
  return luminance(r, g, b) > 168 ? '#3F2A1D' : '#FFFBF3';
}

// 色号文字用紧凑的粗体无衬线字体，三位色号（如 H12）也能塞进小格子
const CODE_FONT = '"Bahnschrift", "DIN Alternate", "Arial Narrow", "Helvetica Neue", Arial, sans-serif';

function relativeLum(hex) {
  const [r, g, b] = hexToRgb(hex);
  const f = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** 色块上的色号用哪种墨色：按相对亮度在深墨与奶白里选对比度更高的那个 */
export function codeInkFor(hex) {
  const L = relativeLum(hex);
  const dark = (L + 0.05) / (0.027 + 0.05);
  const light = (0.94 + 0.05) / (L + 0.05);
  return dark >= light ? '#3F2A1D' : '#FFFBF3';
}

/** 让色号自动缩到格子宽度以内；返回字号（px） */
function fitCodeFont(g, code, cell, ratio = 0.86, weight = 700) {
  let font = Math.max(5, cell * 0.36);
  g.font = `${weight} ${font}px ${CODE_FONT}`;
  const maxW = cell * ratio;
  const tw = g.measureText(code).width;
  if (tw > maxW && tw > 0) font = Math.max(4.5, (font * maxW) / tw);
  g.font = `${weight} ${font}px ${CODE_FONT}`;
  return font;
}

export function shadeHex(hex, amount) {
  const [r, g, b] = hexToRgb(hex);
  if (amount >= 0) {
    return rgbToHex(r + (255 - r) * amount, g + (255 - g) * amount, b + (255 - b) * amount);
  }
  const t = Math.abs(amount);
  return rgbToHex(r * (1 - t) + 24 * t, g * (1 - t) + 15 * t, b * (1 - t) + 10 * t);
}

function rgbaOf(hex, alpha) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function boardsCount(w, h) {
  return Math.ceil(w / BOARD) * Math.ceil(h / BOARD);
}

export function estimateMinutes(beads) {
  // 新手速度按每小时约 480 颗估算，另加 15 分钟熨烫与收尾
  return Math.max(5, Math.round((beads / 480) * 60 + 15));
}

export function formatDuration(minutes) {
  const m = Math.max(1, Math.round(minutes));
  if (m < 60) return `约 ${m} 分钟`;
  const h = m / 60;
  return `约 ${h >= 10 ? Math.round(h) : h.toFixed(1).replace(/\.0$/, '')} 小时`;
}

/**
 * 统计每个色号用了多少颗；返回按数量从多到少排序的数组。
 */
export function countsFromCells(cells, palette) {
  const counts = new Map();
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i];
    if (c >= 0) counts.set(c, (counts.get(c) || 0) + 1);
  }
  const out = [];
  counts.forEach((count, index) => {
    const col = palette[index];
    if (!col) return;
    out.push({ index, count, code: col.code, hex: col.hex, series: col.series, series_name: col.series_name });
  });
  out.sort((a, b) => b.count - a.count || a.index - b.index);
  return out;
}

export function statsFromCells(cells) {
  let beads = 0;
  const set = new Set();
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i];
    if (c >= 0) {
      beads++;
      set.add(c);
    }
  }
  return { beads, colors: set.size };
}

export function defaultColorIndex(cells, palette) {
  const counts = countsFromCells(cells, palette);
  if (counts.length) return counts[0].index;
  // 空白图纸：选一个温柔的焦糖棕
  const idx = palette.findIndex((c) => c.code === 'G9');
  return idx >= 0 ? idx : 0;
}

/* ------------------------------------------------------------------ */
/* 画布绘制工具                                                         */
/* ------------------------------------------------------------------ */

function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/**
 * 可选豆子/格子样式：图纸生成后仍可随时切换。
 */
export const CELL_STYLES = [
  { key: 'bead', name: '经典拼豆', note: '圆豆 + 穿线孔' },
  { key: 'flat', name: '像素方格', note: '纯色方格，干净利落' },
  { key: 'dot', name: '圆圆豆', note: '实心圆点，温柔可爱' },
  { key: 'ring', name: '甜甜圈', note: '空心圆环，轻盈透气' },
  { key: 'square', name: '圆角方块', note: '软乎乎的糖方块' },
  { key: 'diamond', name: '复菱格', note: '菱形豆子，复古拼贴' },
  { key: 'hex', name: '蜂巢格', note: '六边形蜂窝，新鲜感' },
  { key: 'cross', name: '十字绣', note: '十字针脚，布艺手作感' },
];

export function normalizeCellStyle(style) {
  const s = String(style || '').toLowerCase();
  return CELL_STYLES.some((x) => x.key === s) ? s : 'bead';
}

function drawPolygon(g, pts) {
  g.beginPath();
  for (let i = 0; i < pts.length; i += 2) {
    if (i === 0) g.moveTo(pts[i], pts[i + 1]);
    else g.lineTo(pts[i], pts[i + 1]);
  }
  g.closePath();
}

/**
 * 色号图纸：整格铺满色块，并在格子正中间印上色号（如 B14）。
 * 格子太小时（格宽约 17px 以下，字号不足约 6px）色号会自动省略，只保留色块；放大后重新出现。
 * showCode=false 时只铺色块。返回是否画出了色号文字。
 */
export function drawChartCell(g, x, y, cell, col, showCode = true) {
  const base = col.base || '#CCCCCC';
  g.fillStyle = base;
  // 多铺 0.4px，避免相邻格子之间因为抗锯齿露出底纸细缝
  g.fillRect(x, y, cell + 0.4, cell + 0.4);
  const code = col.code;
  if (!showCode || !code || cell < 9) return false;
  g.save();
  const font = fitCodeFont(g, code, cell, 0.86);
  if (font < 6.1) {
    g.restore();
    return false;
  }
  g.fillStyle = codeInkFor(base);
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(code, x + cell / 2, y + cell / 2 + Math.max(0.4, font * 0.04));
  g.restore();
  return true;
}

/** 两色按比例混合：t=1 全取 a，t=0 全取 b */
function mixHex(a, b, t) {
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  return rgbToHex(ar * t + br * (1 - t), ag * t + bg * (1 - t), ab * t + bb * (1 - t));
}

export const GUIDE_ALPHA = 0.34;

/**
 * 云拼豆「图纸引导格」：还没填色的格子显示成半透明目标色块，
 * 色号压在格子底部（不是正中），像数字油画/填色本的底稿。
 * 填完色后该格改用 drawPatternCell 画成实心豆子，色号随之消失。
 * 返回是否画出了色号文字。
 */
export function drawGuideCell(g, x, y, cell, col, showCode = true, codeText = null, washAlpha = 0) {
  const base = col.base || '#CCCCCC';
  // 半透明色块：透出下面的奶油底板，形成“还没拼、只是图纸”的底稿感
  g.fillStyle = rgbaOf(base, GUIDE_ALPHA);
  g.fillRect(x, y, cell + 0.35, cell + 0.35);
  if (cell >= 7) {
    // 极淡的内描边，让每格底稿有一点纸面边界
    g.save();
    g.strokeStyle = rgbaOf(base, 0.55);
    g.lineWidth = Math.max(0.6, Math.min(1.2, cell * 0.03));
    g.strokeRect(x + g.lineWidth / 2, y + g.lineWidth / 2, cell - g.lineWidth, cell - g.lineWidth);
    g.restore();
  }
  // codeText 可传入「按色编号」的序号（1、2、3…），替换掉原本的色号文字
  const code = codeText !== null && codeText !== undefined && codeText !== '' ? String(codeText) : col.code;
  if (!showCode || !code || cell < 9) return false;
  // 色号贴在格子底部：先按宽度求最大字号，再限制在格子高度的约 30% 以内
  g.save();
  const widthFont = fitCodeFont(g, code, cell, 0.84);
  const font = Math.min(widthFont, cell * 0.3);
  if (font < 5.9) {
    g.restore();
    return false;
  }
  // 半透明块叠在奶油底板上的实际颜色，用来挑对比度更高的墨色
  const blend = mixHex(base, '#F9F2E6', totalWashAlpha(washAlpha));
  g.font = `700 ${font.toFixed(2)}px ${CODE_FONT}`;
  g.fillStyle = codeInkFor(blend);
  g.globalAlpha = 0.96;
  g.textAlign = 'center';
  g.textBaseline = 'alphabetic';
  g.fillText(code, x + cell / 2, y + cell - Math.max(1.1, cell * 0.075));
  g.restore();
  return true;
}

/* ---- 高亮框选（当前选中颜色的格子点亮 + 描外框） ---------------------- */

/** 高亮模式下垫在图纸格下面的额外底色透明度（叠上 GUIDE_ALPHA 后底稿明显变浓） */
export const HIGHLIGHT_WASH_ALPHA = 0.42;

/** 底色实际叠加透明度：wash 在底、图纸色块在上，两层半透明合成 */
function totalWashAlpha(washAlpha) {
  const w = Number(washAlpha) > 0 ? Math.min(0.95, Number(washAlpha)) : 0;
  return 1 - (1 - w) * (1 - GUIDE_ALPHA);
}

/**
 * 高亮框选：给选中颜色的未填色格子先铺一层更浓的同色底（在 drawGuideCell 之前调用），
 * 让淡底稿上的色号、色序数字一眼就能看见。
 */
export function drawHighlightWash(g, x, y, cell, col) {
  const base = col.base || '#CCCCCC';
  g.save();
  g.fillStyle = rgbaOf(base, HIGHLIGHT_WASH_ALPHA);
  g.fillRect(x, y, cell + 0.35, cell + 0.35);
  g.restore();
}

/**
 * 高亮框选：沿高亮格集合的外轮廓画一圈「浅色光晕 + 深墨线」的框，
 * 相邻的高亮格合并成一块，看起来就是被框选出来的一片。
 * isHl(ix, iy) 判断某格是否高亮（只应返回 true 给可见区域内实际画了底稿的格子）。
 */
export function drawHighlightOutline(g, ox, oy, cell, W, H, ix0, ix1, iy0, iy1, isHl) {
  if (cell < 5) return;
  const segs = [];
  for (let iy = iy0; iy <= iy1; iy++) {
    for (let ix = ix0; ix <= ix1; ix++) {
      if (!isHl(ix, iy)) continue;
      const x0 = ox + ix * cell;
      const y0 = oy + iy * cell;
      const x1 = x0 + cell;
      const y1 = y0 + cell;
      if (!isHl(ix, iy - 1)) segs.push(x0, y0, x1, y0);
      if (!isHl(ix, iy + 1)) segs.push(x0, y1, x1, y1);
      if (!isHl(ix - 1, iy)) segs.push(x0, y0, x0, y1);
      if (!isHl(ix + 1, iy)) segs.push(x1, y0, x1, y1);
    }
  }
  if (!segs.length) return;
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';
  const baseW = Math.max(1.8, Math.min(3.2, cell * 0.1));
  const haloW = baseW + Math.max(1.8, cell * 0.08);
  for (let pass = 0; pass < 2; pass++) {
    g.strokeStyle = pass === 0 ? 'rgba(255, 253, 248, 0.95)' : 'rgba(63, 42, 29, 0.92)';
    g.lineWidth = pass === 0 ? haloW : baseW;
    g.beginPath();
    for (let k = 0; k < segs.length; k += 4) {
      g.moveTo(segs[k], segs[k + 1]);
      g.lineTo(segs[k + 2], segs[k + 3]);
    }
    g.stroke();
  }
  g.restore();
}

/* ---- 立体拼豆（近景）绘制与离屏缓存 ---------------------------------- */

const BEAD_SPRITES = new Map();
const BEAD_SPRITE_LIMIT = 2400;

/**
 * 近景立体融合豆：接触阴影 + 径向渐变豆身 + 外沿描边 + 左上高光/弧形亮边 +
 * 穿线孔（孔壁背光、孔底纸色、内壁受光、孔内阴影）。只在 cell >= 11 时使用。
 */
function paintRichBead(g, cell, cx, cy, col) {
  const base = col.base || '#CCCCCC';
  const rim = col.rim || shadeHex(base, -0.3);
  const [lr, lg, lb] = hexToRgb(base);
  const lum = luminance(lr, lg, lb);
  const R = cell * 0.46;
  const hlAmt = lum < 70 ? 0.24 : 0.42;
  const holeR = R * 0.4;
  const holeIn = holeR * 0.6;
  const holePaper = '#F8EFE1';

  // 1) 落在底板上的接触阴影（略向右下偏移，范围不超出格子）
  g.fillStyle = 'rgba(50, 32, 16, 0.18)';
  g.beginPath();
  g.ellipse(cx + R * 0.03, cy + R * 0.12, R * 0.97, R * 0.93, 0, 0, Math.PI * 2);
  g.fill();

  // 2) 豆身：左上亮、右下暗的径向渐变，模拟塑料圆台的体积感
  const body = g.createRadialGradient(cx - R * 0.36, cy - R * 0.4, R * 0.06, cx, cy, R * 1.03);
  body.addColorStop(0, shadeHex(base, hlAmt));
  body.addColorStop(0.5, base);
  body.addColorStop(0.86, shadeHex(base, -0.1));
  body.addColorStop(1, rim);
  g.fillStyle = body;
  g.beginPath();
  g.arc(cx, cy, R, 0, Math.PI * 2);
  g.fill();

  // 3) 外沿描边：让浅色豆在奶油底上也有轮廓
  g.lineWidth = Math.max(0.8, R * 0.055);
  g.strokeStyle = rgbaOf(rim, 0.8);
  g.beginPath();
  g.arc(cx, cy, R - g.lineWidth * 0.5, 0, Math.PI * 2);
  g.stroke();

  // 4) 左上高光：柔和反光片 + 沿外沿的弧形亮边 + 小白点
  g.save();
  g.fillStyle = shadeHex(base, Math.min(0.72, hlAmt + 0.3));
  g.globalAlpha = lum < 70 ? 0.5 : 0.82;
  g.beginPath();
  g.ellipse(cx - R * 0.33, cy - R * 0.37, R * 0.36, R * 0.2, -0.62, 0, Math.PI * 2);
  g.fill();
  g.restore();
  g.save();
  g.lineWidth = Math.max(1, R * 0.075);
  g.lineCap = 'round';
  g.strokeStyle = lum < 70 ? 'rgba(255, 255, 255, 0.3)' : 'rgba(255, 255, 255, 0.45)';
  g.beginPath();
  g.arc(cx, cy, R * 0.82, Math.PI * 1.08, Math.PI * 1.46);
  g.stroke();
  g.restore();
  g.fillStyle = 'rgba(255, 255, 255, 0.6)';
  g.beginPath();
  g.arc(cx - R * 0.47, cy - R * 0.5, Math.max(0.7, R * 0.075), 0, Math.PI * 2);
  g.fill();

  // 5) 穿线孔：孔壁背光深色环 + 透出的底纸 + 右下受光内壁 + 孔底左上阴影
  g.fillStyle = shadeHex(base, lum < 70 ? -0.5 : -0.34);
  g.beginPath();
  g.arc(cx, cy, holeR, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = holePaper;
  g.beginPath();
  g.arc(cx, cy, holeIn, 0, Math.PI * 2);
  g.fill();
  g.save();
  g.beginPath();
  g.arc(cx, cy, holeR, 0, Math.PI * 2);
  g.clip();
  g.lineWidth = Math.max(1, (holeR - holeIn) * 0.95);
  g.strokeStyle = rgbaOf(shadeHex(base, 0.42), 0.55);
  g.beginPath();
  g.arc(cx, cy, (holeR + holeIn) / 2, Math.PI * 0.12, Math.PI * 0.88);
  g.stroke();
  g.restore();
  g.save();
  g.beginPath();
  g.arc(cx, cy, holeIn, 0, Math.PI * 2);
  g.clip();
  g.lineWidth = Math.max(1, holeIn * 0.55);
  g.strokeStyle = 'rgba(63, 42, 29, 0.22)';
  g.beginPath();
  g.arc(cx, cy, holeIn * 1.04, Math.PI * 1.05, Math.PI * 1.95);
  g.stroke();
  g.restore();
}

/** 取（或生成）某颜色在指定格子尺寸下的立体豆子精灵；0.5px 量化后缓存，平移缩放不卡顿 */
function richBeadSprite(col, cell) {
  if (typeof document === 'undefined') return null;
  const q = Math.max(11, Math.round(cell * 2) / 2);
  const key = `${col.base}|${col.rim}|${q}`;
  let sprite = BEAD_SPRITES.get(key);
  if (!sprite) {
    const px = Math.ceil(q * 2); // 以 2× 绘制：高分屏清晰，普通屏缩小后也平滑
    sprite = document.createElement('canvas');
    sprite.width = px;
    sprite.height = px;
    const sg = sprite.getContext('2d');
    sg.setTransform(px / q, 0, 0, px / q, 0, 0);
    paintRichBead(sg, q, q / 2, q / 2, col);
    if (BEAD_SPRITES.size >= BEAD_SPRITE_LIMIT) BEAD_SPRITES.clear();
    BEAD_SPRITES.set(key, sprite);
  }
  return { canvas: sprite, size: q };
}

/**
 * 画一颗豆子/一个格子。x、y 为格子左上角，cell 为格子边长。
 * col: { base, rim, light, dark, code }
 */
export function drawPatternCell(g, x, y, cell, col, style = 'bead', showCode = false) {
  const cx = x + cell / 2;
  const cy = y + cell / 2;
  const base = col.base || '#CCCCCC';
  const rim = col.rim || shadeHex(base, -0.3);
  const light = col.light || shadeHex(base, 0.36);
  const dark = col.dark || shadeHex(base, -0.48);

  if (cell < 4.5) {
    g.fillStyle = base;
    g.fillRect(x, y, cell + 0.35, cell + 0.35);
    return;
  }

  const drawCode = () => {
    if (!showCode || !col.code) return;
    g.save();
    const font = fitCodeFont(g, col.code, cell, 0.82);
    g.fillStyle = codeInkFor(base);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(col.code, cx, cy + Math.max(0.5, font * 0.05));
    g.restore();
  };

  if (style === 'flat') {
    if (showCode) {
      drawChartCell(g, x, y, cell, col, true);
      return;
    }
    g.fillStyle = base;
    g.fillRect(x, y, cell, cell);
    if (cell >= 9) {
      g.fillStyle = 'rgba(255,255,255,0.14)';
      g.fillRect(x, y, cell, Math.max(1, cell * 0.1));
      g.fillStyle = 'rgba(0,0,0,0.08)';
      g.fillRect(x, y + cell - Math.max(1, cell * 0.08), cell, Math.max(1, cell * 0.08));
    }
    drawCode();
    return;
  }

  if (style === 'dot') {
    const r = cell * 0.42;
    if (showCode) {
      g.fillStyle = base;
      g.beginPath();
      g.arc(cx, cy, r, 0, Math.PI * 2);
      g.fill();
      drawCode();
      return;
    }
    g.fillStyle = base;
    g.beginPath();
    g.arc(cx, cy, r, 0, Math.PI * 2);
    g.fill();
    if (cell >= 9) {
      g.fillStyle = light;
      g.beginPath();
      g.ellipse(cx - r * 0.28, cy - r * 0.3, r * 0.34, r * 0.2, -0.5, 0, Math.PI * 2);
      g.fill();
    }
    return;
  }

  if (style === 'ring') {
    const r = cell * 0.34;
    if (showCode) {
      g.fillStyle = base;
      g.beginPath();
      g.arc(cx, cy, cell * 0.42, 0, Math.PI * 2);
      g.fill();
      drawCode();
      return;
    }
    g.lineWidth = Math.max(1.4, cell * 0.17);
    g.strokeStyle = base;
    g.beginPath();
    g.arc(cx, cy, r, 0, Math.PI * 2);
    g.stroke();
    if (cell >= 12) {
      g.lineWidth = Math.max(0.8, cell * 0.05);
      g.strokeStyle = light;
      g.beginPath();
      g.arc(cx, cy, r - cell * 0.09, Math.PI * 1.05, Math.PI * 1.6);
      g.stroke();
    }
    return;
  }

  if (style === 'square') {
    const s = cell * 0.84;
    const rx = Math.max(1, cell * 0.2);
    const px = cx - s / 2;
    const py = cy - s / 2;
    g.fillStyle = base;
    roundRectPath(g, px, py, s, s, rx);
    g.fill();
    if (!showCode && cell >= 10) {
      g.lineWidth = Math.max(1, cell * 0.06);
      g.strokeStyle = rim;
      roundRectPath(g, px, py, s, s, rx);
      g.stroke();
      g.fillStyle = light;
      roundRectPath(g, px + s * 0.14, py + s * 0.12, s * 0.42, s * 0.16, s * 0.08);
      g.fill();
    } else if (showCode) {
      g.lineWidth = Math.max(0.8, cell * 0.04);
      g.strokeStyle = dark;
      roundRectPath(g, px, py, s, s, rx);
      g.stroke();
    }
    drawCode();
    return;
  }

  if (style === 'diamond') {
    const r = cell * 0.46;
    const pts = [cx, cy - r, cx + r, cy, cx, cy + r, cx - r, cy];
    g.fillStyle = base;
    drawPolygon(g, pts);
    g.fill();
    if (showCode) {
      g.lineWidth = Math.max(0.8, cell * 0.04);
      g.strokeStyle = dark;
      drawPolygon(g, pts);
      g.stroke();
      drawCode();
      return;
    }
    if (cell >= 10) {
      g.lineWidth = Math.max(1, cell * 0.055);
      g.strokeStyle = rim;
      drawPolygon(g, pts);
      g.stroke();
      g.fillStyle = light;
      const ri = r * 0.42;
      drawPolygon(g, [cx, cy - ri, cx + ri, cy, cx, cy + ri, cx - ri, cy]);
      g.fill();
    }
    return;
  }

  if (style === 'hex') {
    const r = cell * 0.47;
    const pts = [];
    for (let k = 0; k < 6; k++) {
      const ang = (Math.PI / 3) * k - Math.PI / 2;
      pts.push(cx + Math.cos(ang) * r, cy + Math.sin(ang) * r);
    }
    g.fillStyle = base;
    drawPolygon(g, pts);
    g.fill();
    if (showCode) {
      g.lineWidth = Math.max(0.8, cell * 0.04);
      g.strokeStyle = dark;
      drawPolygon(g, pts);
      g.stroke();
      drawCode();
      return;
    }
    if (cell >= 10) {
      g.lineWidth = Math.max(1, cell * 0.055);
      g.strokeStyle = rim;
      drawPolygon(g, pts);
      g.stroke();
      g.fillStyle = light;
      g.beginPath();
      g.ellipse(cx - r * 0.24, cy - r * 0.28, r * 0.34, r * 0.2, -0.5, 0, Math.PI * 2);
      g.fill();
    }
    return;
  }

  if (style === 'cross') {
    if (showCode) {
      g.fillStyle = base;
      roundRectPath(g, x + cell * 0.08, y + cell * 0.08, cell * 0.84, cell * 0.84, cell * 0.16);
      g.fill();
      drawCode();
      return;
    }
    g.lineCap = 'round';
    g.lineWidth = Math.max(1.3, cell * 0.16);
    g.strokeStyle = base;
    g.beginPath();
    g.moveTo(cx - cell * 0.3, cy - cell * 0.3);
    g.lineTo(cx + cell * 0.3, cy + cell * 0.3);
    g.moveTo(cx + cell * 0.3, cy - cell * 0.3);
    g.lineTo(cx - cell * 0.3, cy + cell * 0.3);
    g.stroke();
    if (cell >= 12) {
      g.lineWidth = Math.max(0.8, cell * 0.055);
      g.strokeStyle = light;
      g.beginPath();
      g.moveTo(cx - cell * 0.26, cy - cell * 0.26);
      g.lineTo(cx + cell * 0.06, cy + cell * 0.06);
      g.stroke();
    }
    return;
  }

  // 默认：经典拼豆（立体圆豆 + 高光 + 穿线孔）
  const R = cell * 0.46;
  if (showCode) {
    g.fillStyle = rim;
    g.beginPath();
    g.arc(cx, cy, R, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = base;
    g.beginPath();
    g.arc(cx, cy, Math.max(1, R - Math.max(1, cell * 0.05)), 0, Math.PI * 2);
    g.fill();
    drawCode();
    return;
  }
  if (cell < 6.5) {
    // 极小格（PRO 大图纸预览、小尺寸导出）：铺满豆子本色，不做描边，避免整张被压暗发灰
    g.fillStyle = base;
    g.beginPath();
    g.arc(cx, cy, cell * 0.5, 0, Math.PI * 2);
    g.fill();
    return;
  }
  const holeR = R * 0.4;
  const holeIn = holeR * 0.6;
  if (cell < 11) {
    // 中景小豆：轻量画法，保留一颗颗圆豆的颗粒感与穿线孔
    g.fillStyle = 'rgba(50, 32, 16, 0.16)';
    g.beginPath();
    g.ellipse(cx + R * 0.02, cy + R * 0.1, R * 0.97, R * 0.93, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = base;
    g.beginPath();
    g.arc(cx, cy, R, 0, Math.PI * 2);
    g.fill();
    if (cell >= 8) {
      g.fillStyle = light;
      g.beginPath();
      g.ellipse(cx - R * 0.3, cy - R * 0.34, R * 0.36, R * 0.22, -0.55, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = rgbaOf(rim, 0.55);
      g.lineWidth = Math.max(0.7, R * 0.07);
      g.beginPath();
      g.arc(cx, cy, R - g.lineWidth * 0.5, 0, Math.PI * 2);
      g.stroke();
    }
    g.fillStyle = rim;
    g.beginPath();
    g.arc(cx, cy, holeR, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#F8EFE1';
    g.beginPath();
    g.arc(cx, cy, holeIn, 0, Math.PI * 2);
    g.fill();
    return;
  }
  // 近景（放大看或导出高清图）：立体渲染走离屏精灵缓存，快且细
  const sprite = richBeadSprite(col, cell);
  if (sprite) {
    const off = (cell - sprite.size) / 2;
    g.drawImage(sprite.canvas, x + off, y + off, sprite.size, sprite.size);
    return;
  }
  paintRichBead(g, cell, cx, cy, col);
}

/**
 * 标数：给每颗豆子算出「同色连块序号」。
 * 上下左右相邻且颜色索引相同的格子属于同一块，块内按从左上到右下（行优先）编号 1、2、3…
 * 返回 Int32Array，0 表示空格 / 不编号。
 */
export function numberLabels(width, height, cells) {
  const total = width * height;
  const labels = new Int32Array(total);
  if (!cells || !(total > 0)) return labels;
  const queue = new Int32Array(total);
  for (let start = 0; start < total; start++) {
    const color = cells[start];
    if (color === undefined || color === null || color < 0 || labels[start]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    labels[start] = 1; // 先占位表示已访问
    const members = [];
    const push = (j) => {
      if (!labels[j] && cells[j] === color) {
        labels[j] = 1;
        queue[tail++] = j;
      }
    };
    while (head < tail) {
      const i = queue[head++];
      members.push(i);
      const x = i % width;
      const y = (i / width) | 0;
      if (x > 0) push(i - 1);
      if (x < width - 1) push(i + 1);
      if (y > 0) push(i - width);
      if (y < height - 1) push(i + width);
    }
    members.sort((a, b) => a - b);
    for (let k = 0; k < members.length; k++) labels[members[k]] = k + 1;
  }
  return labels;
}

/**
 * 在一颗豆子正中写序号：奶白描边 + 深墨 / 奶白字，深浅豆子上都能看清。
 * cell < 7 像素时不画（太小会糊成点）。返回是否画出了数字。
 */
export function drawBeadNumber(g, x, y, cell, label, baseHex) {
  if (!label || cell < 7) return false;
  const text = String(label);
  const base = baseHex || '#CCCCCC';
  const cx = x + cell / 2;
  const cy = y + cell / 2;
  g.save();
  let font = Math.max(5, cell * 0.44);
  const maxW = cell * 0.8;
  g.font = `800 ${font}px ${CODE_FONT}`;
  const tw = g.measureText(text).width;
  if (tw > maxW && tw > 0) font = Math.max(4, (font * maxW) / tw);
  g.font = `800 ${font}px ${CODE_FONT}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const ink = codeInkFor(base);
  const halo = ink === '#3F2A1D' ? 'rgba(255, 251, 243, 0.94)' : 'rgba(46, 30, 16, 0.88)';
  g.lineJoin = 'round';
  g.lineWidth = Math.max(1.2, font * 0.32);
  g.strokeStyle = halo;
  const ty = cy + Math.max(0.4, font * 0.04);
  g.strokeText(text, cx, ty);
  g.fillStyle = ink;
  g.fillText(text, cx, ty);
  g.restore();
  return true;
}

/**
 * 把图纸画成拼豆图（用于详情、预览、导出）。
 * options: { size, cellSize, background, showCodes, style, grid, chart, numbers }
 * chart=true 时按“色号图纸”绘制：整格色块 + 格线压在色块上，showCodes 控制是否印色号；
 * 其余情况按 style 对应的豆子样式绘制（默认经典拼豆）。
 * numbers=true 时在每颗豆子上叠加同色连块序号（不影响底下的豆子样式）。
 */
export function renderPatternArt(canvas, pattern, options = {}) {
  const { width: w, height: h, cells } = pattern;
  const palette = options.palette || [];
  const background = options.background !== false;
  const showCodes = !!options.showCodes;
  const chart = options.chart === true || options.style === 'chart';
  const style = normalizeCellStyle(options.style || pattern.cell_style || 'bead');
  const maxDim = Math.max(w, h);
  const target = options.size || 640;
  let cell = options.cellSize || Math.max(3, Math.floor((target - 28) / maxDim));
  cell = Math.max(2, Math.floor(cell));
  const pad = background ? 28 : 4;
  const gw = w * cell;
  const gh = h * cell;
  const cw = gw + pad * 2;
  const ch = gh + pad * 2;
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, cw, ch);

  if (background) {
    ctx.fillStyle = PAPER_BG;
    ctx.fillRect(0, 0, cw, ch);
    ctx.fillStyle = 'rgba(160, 126, 92, 0.18)';
    for (let y = 11; y < ch; y += 18) {
      const shift = (Math.floor((y - 11) / 18) % 2) * 9;
      for (let x = 11 + shift; x < cw; x += 18) {
        if (x < 20 || y < 20 || x > cw - 20 || y > ch - 20) {
          ctx.beginPath();
          ctx.arc(x, y, 1.1, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    // 卡片投影与边框
    ctx.fillStyle = 'rgba(63, 42, 29, 0.16)';
    roundRectPath(ctx, 12, 14, cw - 20, ch - 20, 20);
    ctx.fill();
    ctx.fillStyle = INK;
    roundRectPath(ctx, 9, 9, cw - 18, ch - 18, 20);
    ctx.fill();
    ctx.fillStyle = CARD_BG;
    roundRectPath(ctx, 12, 12, cw - 24, ch - 24, 17);
    ctx.fill();
    // 和纸胶带 + 小星星
    ctx.save();
    ctx.translate(42, 16);
    ctx.rotate(-0.04);
    ctx.fillStyle = 'rgba(226, 190, 128, 0.72)';
    ctx.fillRect(-24, -7, 62, 16);
    ctx.fillStyle = 'rgba(137, 94, 62, 0.35)';
    ctx.fillRect(-24, 7, 62, 1.6);
    ctx.restore();
    drawStar(ctx, cw - 26, 24, 7, INK);
    drawStar(ctx, cw - 38, 36, 2.6, INK);
  }

  const ox = pad;
  const oy = pad + (background ? 2 : 0);

  // 网格底纹（options.grid === false 时连底纹也不画，得到纯透明的豆子画面，供全息闪卡使用）
  const grid = background || options.grid !== false;
  if (grid) {
    ctx.fillStyle = chart ? '#FFFDF8' : 'rgba(255, 250, 242, 0.55)';
    ctx.fillRect(ox, oy, gw, gh);
  }

  // 网格线：豆子模式画在豆子底下；图纸模式（flat）压在色块上，另外加每 5 格计数线与外框
  const drawGridLines = (over) => {
    if (!grid || cell < 5) return;
    ctx.lineWidth = 1;
    ctx.strokeStyle = over ? 'rgba(63, 42, 29, 0.13)' : 'rgba(63, 42, 29, 0.09)';
    ctx.beginPath();
    for (let x = 0; x <= w; x++) {
      if (over && x % BOARD === 0) continue;
      ctx.moveTo(ox + x * cell + 0.5, oy);
      ctx.lineTo(ox + x * cell + 0.5, oy + gh);
    }
    for (let y = 0; y <= h; y++) {
      if (over && y % BOARD === 0) continue;
      ctx.moveTo(ox, oy + y * cell + 0.5);
      ctx.lineTo(ox + gw, oy + y * cell + 0.5);
    }
    ctx.stroke();
    if (over) {
      // 每 5 格一条稍深的计数线，方便数格子
      ctx.strokeStyle = 'rgba(63, 42, 29, 0.28)';
      ctx.beginPath();
      for (let x = 5; x < w; x += 5) {
        if (x % BOARD === 0) continue;
        ctx.moveTo(ox + x * cell + 0.5, oy);
        ctx.lineTo(ox + x * cell + 0.5, oy + gh);
      }
      for (let y = 5; y < h; y += 5) {
        if (y % BOARD === 0) continue;
        ctx.moveTo(ox, oy + y * cell + 0.5);
        ctx.lineTo(ox + gw, oy + y * cell + 0.5);
      }
      ctx.stroke();
    }
    // 每 29 格的分板线
    ctx.strokeStyle = over ? 'rgba(63, 42, 29, 0.55)' : 'rgba(63, 42, 29, 0.3)';
    ctx.lineWidth = over ? 1.6 : 1.4;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    for (let x = BOARD; x < w; x += BOARD) {
      ctx.moveTo(ox + x * cell + 0.5, oy);
      ctx.lineTo(ox + x * cell + 0.5, oy + gh);
    }
    for (let y = BOARD; y < h; y += BOARD) {
      ctx.moveTo(ox, oy + y * cell + 0.5);
      ctx.lineTo(ox + gw, oy + y * cell + 0.5);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    if (over) {
      ctx.strokeStyle = 'rgba(63, 42, 29, 0.62)';
      ctx.lineWidth = 1.6;
      ctx.strokeRect(ox + 0.8, oy + 0.8, gw - 1.6, gh - 1.6);
    }
  };

  if (!chart) drawGridLines(false);

  const colors = new Map();
  const colorOf = (idx) => {
    if (!colors.has(idx)) {
      const hex = palette[idx]?.hex || '#CCCCCC';
      colors.set(idx, { base: hex, rim: shadeHex(hex, -0.3), light: shadeHex(hex, 0.36), dark: shadeHex(hex, -0.5), code: palette[idx]?.code || '' });
    }
    return colors.get(idx);
  };

  // 进度模式（options.placed）：只把已经放上去的格子画成豆子，还没拼的设计格保留半透明图纸底稿
  // （图纸模式 chart 不参与进度，始终按完整设计出图）
  const placed = !chart && options.placed && options.placed.length >= w * h ? options.placed : null;
  const progressGuide = !placed || options.guide !== false;
  const guideCodes = placed && progressGuide && options.guideCodes === true;

  for (let iy = 0; iy < h; iy++) {
    for (let ix = 0; ix < w; ix++) {
      const i = iy * w + ix;
      const idx = cells[i];
      if (placed && !placed[i]) {
        // 还没拼的设计格：默认按半透明图纸底稿画（可选标色号）；options.guide === false 时留空只保留已拼豆子
        if (!progressGuide) continue;
        if (idx !== undefined && idx >= 0) {
          drawGuideCell(ctx, ox + ix * cell, oy + iy * cell, cell, colorOf(idx), guideCodes, null, 0);
        } else if (grid && cell >= 6) {
          ctx.fillStyle = 'rgba(63, 42, 29, 0.1)';
          ctx.beginPath();
          ctx.arc(ox + ix * cell + cell / 2, oy + iy * cell + cell / 2, Math.max(0.8, cell * 0.055), 0, Math.PI * 2);
          ctx.fill();
        }
        continue;
      }
      if (idx === undefined || idx < 0) {
        if (!chart && grid && cell >= 6) {
          ctx.fillStyle = 'rgba(63, 42, 29, 0.1)';
          ctx.beginPath();
          ctx.arc(ox + ix * cell + cell / 2, oy + iy * cell + cell / 2, Math.max(0.8, cell * 0.055), 0, Math.PI * 2);
          ctx.fill();
        }
        continue;
      }
      if (chart) drawChartCell(ctx, ox + ix * cell, oy + iy * cell, cell, colorOf(idx), showCodes);
      else drawPatternCell(ctx, ox + ix * cell, oy + iy * cell, cell, colorOf(idx), style, showCodes);
    }
  }

  if (options.numbers && !chart) {
    const labels = numberLabels(w, h, cells);
    for (let iy = 0; iy < h; iy++) {
      for (let ix = 0; ix < w; ix++) {
        const i = iy * w + ix;
        if (placed && !placed[i]) continue;
        const idx = cells[i];
        const label = labels[i];
        if (idx === undefined || idx < 0 || !label) continue;
        drawBeadNumber(ctx, ox + ix * cell, oy + iy * cell, cell, label, colorOf(idx).base);
      }
    }
  }

  if (chart) drawGridLines(true);

  return { cellSize: cell, width: cw, height: ch, originX: ox, originY: oy };
}

function drawStar(ctx, cx, cy, r, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const ang = (i * Math.PI) / 4;
    const rad = i % 2 === 0 ? r : Math.max(1, r * 0.28);
    const x = cx + Math.cos(ang) * rad;
    const y = cy + Math.sin(ang) * rad;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();
}

/* ------------------------------------------------------------------ */
/* 下载与导出                                                           */
/* ------------------------------------------------------------------ */

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function safeFileName(name) {
  return String(name || '拼豆图纸').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40) || '拼豆图纸';
}

export function exportPatternJson(pattern, palette) {
  const counts = countsFromCells(pattern.cells, palette);
  const data = {
    app: 'pindou-paper',
    version: 1,
    title: pattern.title || '拼豆图纸',
    description: pattern.description || '',
    width: pattern.width,
    height: pattern.height,
    palette: 'pindou-272',
    cell_style: normalizeCellStyle(pattern.cell_style || 'bead'),
    cells: Array.from(pattern.cells),
    counts: Object.fromEntries(counts.map((c) => [c.code, c.count])),
    exported_at: new Date().toISOString(),
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
  downloadBlob(blob, `${safeFileName(pattern.title)}.pindou.json`);
}

/** 导出 PNG 时每格的像素大小：随倍率放大，同时限制单边不超过约 3800px，避免画布过大 */
export function exportCellSize(width, height, scale = 1) {
  const maxDim = Math.max(1, Number(width) || 1, Number(height) || 1);
  const base = Math.max(9, Math.min(26, Math.floor(1860 / maxDim)));
  const s = Math.max(1, Math.min(3, Math.round(Number(scale) || 1)));
  const maxCell = Math.max(9, Math.floor(3800 / maxDim));
  return Math.max(9, Math.min(maxCell, base * s));
}

/**
 * 导出 PNG。
 * options: palette、scale(1/2/3 倍率)、showCodes(色号图纸是否印色号)、
 * withFrame(是否带标题/统计/纸张底纹)、style(豆子样式，或 'chart')、chart(单独指定色号图纸版式)
 * 两种版式：豆子效果（按 style 的豆子样式，像成品图） / 色号图纸（整格色块 + 色号，打印对照拼用）。
 */
export function exportPatternPng(pattern, options = {}) {
  const palette = options.palette || [];
  const w = pattern.width;
  const h = pattern.height;
  const maxDim = Math.max(w, h);
  const scale = Math.max(1, Math.min(3, Math.round(Number(options.scale) || 1)));
  const cellSize = exportCellSize(w, h, scale);
  const chart = options.chart === true || options.style === 'chart';
  const showCodes = chart && options.showCodes !== false;
  const withFrame = options.withFrame !== false;
  const style = normalizeCellStyle(options.style === 'chart' ? 'bead' : options.style || pattern.cell_style || 'bead');
  // 导出内容：progress = 只导出已经拼好的豆子（未拼的格子保留半透明图纸底稿）；默认完整成品
  const placed = !chart && options.placed && options.placed.length >= w * h ? options.placed : null;
  const progressMode = !!placed && options.content === 'progress';
  const progressGuide = progressMode && options.guide !== false;
  const guideCodes = progressGuide && options.guideCodes !== false;
  const tmp = document.createElement('canvas');
  renderPatternArt(tmp, pattern, {
    cellSize,
    palette,
    background: withFrame,
    showCodes,
    style,
    chart,
    placed: progressMode ? placed : null,
    guide: progressGuide,
    guideCodes,
  });
  const baseName = `${safeFileName(pattern.title || '拼豆图纸')}_${w}x${h}${scale > 1 ? `_${scale}x` : ''}`;
  if (!withFrame) {
    const suffix = progressMode ? '纯进度' : chart ? '纯图纸' : '纯豆子效果';
    tmp.toBlob((blob) => {
      if (blob) downloadBlob(blob, `${baseName}_${suffix}.png`);
    }, 'image/png');
    return;
  }
  const margin = 46;
  const headerH = 98;
  const footerH = 64;
  const final = document.createElement('canvas');
  final.width = tmp.width + margin * 2;
  final.height = tmp.height + headerH + footerH + margin;
  const ctx = final.getContext('2d');
  ctx.fillStyle = PAPER_BG;
  ctx.fillRect(0, 0, final.width, final.height);
  // 顶部标题
  ctx.fillStyle = INK;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = '700 34px "LXGW WenKai", "KaiTi", "Microsoft YaHei", sans-serif';
  const title = pattern.title || '拼豆图纸';
  ctx.fillText(title.slice(0, 28), margin, margin + 28);
  ctx.font = '500 20px "LXGW WenKai", "Microsoft YaHei", sans-serif';
  ctx.fillStyle = 'rgba(63, 42, 29, 0.72)';
  const stats = statsFromCells(pattern.cells);
  let info;
  if (progressMode) {
    let placedCount = 0;
    let totalBeads = 0;
    for (let i = 0; i < w * h; i++) {
      const c = pattern.cells[i];
      if (c === undefined || c < 0) continue;
      totalBeads++;
      if (placed[i]) placedCount++;
    }
    const pct = totalBeads > 0 ? Math.round((placedCount / totalBeads) * 100) : 0;
    info = `${w}×${h} 格 · 已拼 ${placedCount} / ${totalBeads} 颗（${pct}%） · ${stats.colors} 个颜色 · ${boardsCount(w, h)} 块小板`;
  } else {
    info = `${w}×${h} 格 · ${stats.beads} 颗豆子 · ${stats.colors} 个颜色 · ${boardsCount(w, h)} 块小板`;
  }
  ctx.fillText(info, margin, margin + 66);
  ctx.textAlign = 'right';
  ctx.font = '700 24px "LXGW WenKai", "Microsoft YaHei", sans-serif';
  ctx.fillStyle = '#8C5A3C';
  ctx.fillText(
    progressMode ? '豆纸铺 · 当前拼豆进度' : chart ? '豆纸铺 · 拼豆色号图纸' : '豆纸铺 · 拼豆效果图',
    final.width - margin,
    margin + 34
  );
  ctx.font = '500 17px "LXGW WenKai", "Microsoft YaHei", sans-serif';
  ctx.fillStyle = 'rgba(63, 42, 29, 0.6)';
  const subline = progressMode
    ? !progressGuide
      ? '只画已经拼好的豆子，还没拼的格子留空'
      : guideCodes
        ? '半透明格子是还没拼的图纸格，底部色号方便接着对照拼'
        : '半透明格子是还没拼的图纸格，已拼好的按实际颜色显示'
    : chart
      ? showCodes
        ? '按格取豆，拼好后盖烘焙纸中温熨烫'
        : '按颜色取豆，拼好后盖烘焙纸中温熨烫'
      : '成品观感 · 与豆仓、闪卡使用同一套豆子样式';
  ctx.fillText(subline, final.width - margin, margin + 64);

  ctx.drawImage(tmp, margin, margin + headerH);

  // 底部说明
  ctx.textAlign = 'left';
  ctx.font = '500 17px "LXGW WenKai", "Microsoft YaHei", sans-serif';
  ctx.fillStyle = 'rgba(63, 42, 29, 0.6)';
  const footnote = progressMode
    ? !progressGuide
      ? '虚线为 29×29 小板分界；这是当前拼豆进度图，只包含已经拼好的豆子（还没拼的格子留空）。'
      : '虚线为 29×29 小板分界；这是当前拼豆进度图，未拼的格子保留半透明图纸底稿。'
    : chart
      ? showCodes
        ? '虚线为 29×29 小板分界；每个格子里的字母数字就是豆子的色号。'
        : '虚线为 29×29 小板分界；本图未标注色号，可对照豆仓里的用色清单。'
      : '虚线为 29×29 小板分界；这是豆子效果版式，要带色号的对照图纸请在导出时另选「色号图纸」。';
  ctx.fillText(footnote, margin, final.height - margin - 12);

  final.toBlob((blob) => {
    if (blob) {
      const suffix = progressMode ? '进度' : chart ? '图纸' : '豆子效果';
      downloadBlob(blob, `${baseName}_${suffix}.png`);
    }
  }, 'image/png');
}

export function parsePatternFile(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error('这不是有效的图纸文件（JSON 解析失败）');
  }
  if (!data || typeof data !== 'object') throw new Error('图纸文件内容为空');
  const width = Number(data.width);
  const height = Number(data.height);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 8 || height < 8 || width > 128 || height > 128) {
    throw new Error('图纸尺寸需要在 8–128 格之间');
  }
  if (!Array.isArray(data.cells) || data.cells.length !== width * height) {
    throw new Error('图纸格子数量与尺寸对不上');
  }
  const cells = data.cells.map((v) => Number(v));
  if (cells.some((v) => !Number.isInteger(v) || v < -1 || v > 271)) {
    throw new Error('图纸里出现了不认识的色号');
  }
  return {
    title: String(data.title || '导入的图纸').slice(0, 60),
    description: String(data.description || '').slice(0, 300),
    tags: Array.isArray(data.tags) ? data.tags.join(',') : String(data.tags || ''),
    cell_style: normalizeCellStyle(data.cell_style || 'bead'),
    width,
    height,
    cells,
  };
}

/* ------------------------------------------------------------------ */
/* 照片 → 拼豆图纸                                                      */
/* ------------------------------------------------------------------ */

let _palCache = null;
function paletteArrays(palette) {
  if (_palCache && _palCache.ref === palette) return _palCache;
  const n = palette.length;
  const R = new Uint8Array(n);
  const G = new Uint8Array(n);
  const B = new Uint8Array(n);
  const LR = new Float32Array(n);
  const LA = new Float32Array(n);
  const LB = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const [r, g, b] = hexToRgb(palette[i].hex);
    R[i] = r;
    G[i] = g;
    B[i] = b;
    const lab = rgbToLab(r, g, b);
    LR[i] = lab[0];
    LA[i] = lab[1];
    LB[i] = lab[2];
  }
  _palCache = { ref: palette, n, R, G, B, LR, LA, LB };
  return _palCache;
}

// sRGB → CIELAB（D65），用于“感知色差”匹配
function rgbToLab(r, g, b) {
  const lin = (v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const R = lin(r);
  const G = lin(g);
  const B = lin(b);
  let x = (R * 0.4124564 + G * 0.3575761 + B * 0.1804375) / 0.95047;
  let y = R * 0.2126729 + G * 0.7151522 + B * 0.072175;
  let z = (R * 0.0193339 + G * 0.119192 + B * 0.9503041) / 1.08883;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  x = f(x);
  y = f(y);
  z = f(z);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

function nearestIndex(r, g, b, candidates, pal, perceptual = false) {
  let best = candidates[0];
  let bestD = Infinity;
  if (perceptual) {
    const [l0, a0, b0] = rgbToLab(r, g, b);
    const { LR, LA, LB } = pal;
    for (let k = 0; k < candidates.length; k++) {
      const i = candidates[k];
      const dl = l0 - LR[i];
      const da = a0 - LA[i];
      const db = b0 - LB[i];
      // 人眼对明度更敏感，稍微加权明度分量
      const d = dl * dl * 1.6 + da * da + db * db;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }
  const { R, G, B } = pal;
  for (let k = 0; k < candidates.length; k++) {
    const i = candidates[k];
    const dr = r - R[i];
    const dg = g - G[i];
    const db = b - B[i];
    const d = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

function clamp255(v) {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

/**
 * 把原图裁剪区域高质量缩小到目标画布：大倍率缩小时逐级减半，配合高质量插值避免丢线与摩尔纹。
 */
function drawImageHighQuality(ctx, image, sx, sy, sw, sh, dx, dy, dw, dh) {
  const baseScale = Math.min(1, 1600 / Math.max(sw, sh, 1));
  let cur = document.createElement('canvas');
  cur.width = Math.max(1, Math.round(sw * baseScale));
  cur.height = Math.max(1, Math.round(sh * baseScale));
  let cctx = cur.getContext('2d');
  cctx.imageSmoothingEnabled = true;
  cctx.imageSmoothingQuality = 'high';
  cctx.drawImage(image, sx, sy, sw, sh, 0, 0, cur.width, cur.height);
  while (cur.width >= dw * 2 && cur.height >= dh * 2 && cur.width > 2 && cur.height > 2) {
    const nw = Math.max(dw, Math.round(cur.width / 2));
    const nh = Math.max(dh, Math.round(cur.height / 2));
    const next = document.createElement('canvas');
    next.width = nw;
    next.height = nh;
    const nctx = next.getContext('2d');
    nctx.imageSmoothingEnabled = true;
    nctx.imageSmoothingQuality = 'high';
    nctx.drawImage(cur, 0, 0, cur.width, cur.height, 0, 0, nw, nh);
    cur = next;
    cctx = nctx;
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(cur, 0, 0, cur.width, cur.height, dx, dy, dw, dh);
}

/**
 * 把图片转成拼豆图纸。
 * @param {HTMLImageElement|HTMLCanvasElement|ImageBitmap} image
 * @param {object} opts width, height, palette, removeBg, tolerance, brightness, contrast, saturation, limitColors, dither, clarity, perceptual
 *   clarity: 0 柔和 / 1 标准 / 2 清晰 / 3 极致清晰 PRO（2× 超采样，最接近原图）；perceptual: 是否使用 CIELAB 感知色差匹配
 */
export function photoToPattern(image, opts) {
  const { palette, width: w, height: h } = opts;
  if (!palette || !palette.length) throw new Error('色卡还没有加载好，请刷新页面重试');
  const N = w * h;
  const pal = paletteArrays(palette);

  const iw = image.naturalWidth || image.videoWidth || image.width;
  const ih = image.naturalHeight || image.videoHeight || image.height;
  if (!iw || !ih) throw new Error('图片尺寸读取失败，换一张图片试试');
  const scale = Math.max(w / iw, h / ih);
  const sw = Math.min(iw, w / scale);
  const sh = Math.min(ih, h / scale);
  const sx = (iw - sw) / 2;
  const sy = (ih - sh) / 2;

  const r = new Float32Array(N);
  const g = new Float32Array(N);
  const b = new Float32Array(N);
  const removed = new Uint8Array(N);

  // 高精度降采样：先逐级减半把原图缩到工作画布（每格 K×K 像素），
  // 再对每格做真正的面积平均；大幅缩小也不会丢细线、锯齿或整张发糊。
  // 极致清晰 PRO 会由 create.js 传入约 2 倍格数，并用更高采样率（每格最多 12×12 采样点）让成图更贴近原图。
  const proMode = (opts.clarity === undefined ? 1 : Number(opts.clarity) || 0) >= 3;
  const K = Math.max(2, Math.min(proMode ? 12 : 10, Math.ceil((proMode ? 1600 : 720) / Math.max(w, h))));
  const ww = w * K;
  const wh = h * K;
  const work = document.createElement('canvas');
  work.width = ww;
  work.height = wh;
  const wctx = work.getContext('2d', { willReadFrequently: true });
  wctx.imageSmoothingEnabled = true;
  wctx.imageSmoothingQuality = 'high';
  wctx.fillStyle = '#FFFFFF';
  wctx.fillRect(0, 0, ww, wh);
  drawImageHighQuality(wctx, image, sx, sy, sw, sh, 0, 0, ww, wh);
  const data = wctx.getImageData(0, 0, ww, wh).data;
  const block = K * K;

  for (let iy = 0; iy < h; iy++) {
    for (let ix = 0; ix < w; ix++) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      for (let ky = 0; ky < K; ky++) {
        let p = ((iy * K + ky) * ww + ix * K) * 4;
        for (let kx = 0; kx < K; kx++) {
          sr += data[p];
          sg += data[p + 1];
          sb += data[p + 2];
          p += 4;
        }
      }
      const i = iy * w + ix;
      r[i] = sr / block;
      g[i] = sg / block;
      b[i] = sb / block;
    }
  }

  // 取边缘平均色，用于纯色背景去除
  let bgR = 0;
  let bgG = 0;
  let bgB = 0;
  let edgeN = 0;
  if (opts.removeBg) {
    const sampleEdge = (x, y) => {
      const i = y * w + x;
      bgR += r[i];
      bgG += g[i];
      bgB += b[i];
      edgeN++;
    };
    for (let x = 0; x < w; x++) {
      sampleEdge(x, 0);
      sampleEdge(x, h - 1);
    }
    for (let y = 1; y < h - 1; y++) {
      sampleEdge(0, y);
      sampleEdge(w - 1, y);
    }
    if (edgeN > 0) {
      bgR /= edgeN;
      bgG /= edgeN;
      bgB /= edgeN;
    }
  }

  const bright = (Number(opts.brightness) || 0) * 1.5;
  const contrast = (Number(opts.contrast) || 0) * 1.7;
  const cf = (259 * (contrast + 255)) / (255 * (259 - contrast));
  const satF = Math.max(0, 1 + (Number(opts.saturation) || 0) / 50);

  for (let i = 0; i < N; i++) {
    let rr = r[i] + bright;
    let gg = g[i] + bright;
    let bb = b[i] + bright;
    rr = (rr - 128) * cf + 128;
    gg = (gg - 128) * cf + 128;
    bb = (bb - 128) * cf + 128;
    const lum = 0.299 * rr + 0.587 * gg + 0.114 * bb;
    r[i] = clamp255(lum + (rr - lum) * satF);
    g[i] = clamp255(lum + (gg - lum) * satF);
    b[i] = clamp255(lum + (bb - lum) * satF);
  }

  if (opts.removeBg) {
    const tol = Math.max(0, Number(opts.tolerance) || 0) * 2.6;
    const tol2 = tol * tol;
    const queue = new Int32Array(N);
    let qh = 0;
    let qt = 0;
    const tryPush = (i) => {
      if (removed[i]) return;
      const dr = r[i] - bgR;
      const dg = g[i] - bgG;
      const db = b[i] - bgB;
      if (dr * dr + dg * dg + db * db <= tol2) {
        removed[i] = 1;
        queue[qt++] = i;
      }
    };
    for (let x = 0; x < w; x++) {
      tryPush(x);
      tryPush((h - 1) * w + x);
    }
    for (let y = 1; y < h - 1; y++) {
      tryPush(y * w);
      tryPush(y * w + w - 1);
    }
    while (qh < qt) {
      const i = queue[qh++];
      const x = i % w;
      const y = (i - x) / w;
      if (x > 0) tryPush(i - 1);
      if (x < w - 1) tryPush(i + 1);
      if (y > 0) tryPush(i - w);
      if (y < h - 1) tryPush(i + w);
    }
  }

  // 清晰度：前几档按格做反锐化（0 柔和 / 1 标准 / 2 清晰）；3 为 PRO 极致清晰，靠 2× 超采样还原原图，
  // 这里只留极轻的保边锐化，避免把线条勾成生硬轮廓。clarity>=3 时不再叠加高锐化。
  const clarity = opts.clarity === undefined ? 1 : Number(opts.clarity) || 0;
  const sharp = clarity >= 3 ? 0.38 : clarity >= 2 ? 1.15 : clarity <= 0 ? -0.25 : 0.55;
  if (Math.abs(sharp) > 0.01) {
    const sr = r.slice();
    const sg = g.slice();
    const sb = b.slice();
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (removed[i]) continue;
        let ar = 0;
        let ag = 0;
        let ab = 0;
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const j = yy * w + xx;
            if (removed[j]) continue;
            const wt = dx === 0 && dy === 0 ? 4 : dx === 0 || dy === 0 ? 2 : 1;
            ar += sr[j] * wt;
            ag += sg[j] * wt;
            ab += sb[j] * wt;
            n += wt;
          }
        }
        if (!n) continue;
        r[i] = clamp255(sr[i] + sharp * (sr[i] - ar / n));
        g[i] = clamp255(sg[i] + sharp * (sg[i] - ag / n));
        b[i] = clamp255(sb[i] + sharp * (sb[i] - ab / n));
      }
    }
  }

  const perceptual = !!opts.perceptual;
  const allCandidates = Array.from({ length: pal.n }, (_, i) => i);
  let candidates = allCandidates;
  const limit = Number(opts.limitColors) || 0;
  if (limit > 0 && limit < pal.n) {
    // 先看整张图最喜欢用哪些颜色，再保留前 N 名进行二次匹配
    const freq = new Uint32Array(pal.n);
    const cache = new Map();
    for (let i = 0; i < N; i++) {
      if (removed[i]) continue;
      const rr = Math.round(r[i]);
      const gg = Math.round(g[i]);
      const bb = Math.round(b[i]);
      const key = (rr << 16) | (gg << 8) | bb;
      let idx = cache.get(key);
      if (idx === undefined) {
        idx = nearestIndex(rr, gg, bb, allCandidates, pal, perceptual);
        cache.set(key, idx);
      }
      freq[idx]++;
    }
    const chosen = allCandidates
      .filter((i) => freq[i] > 0)
      .sort((a, b2) => freq[b2] - freq[a])
      .slice(0, limit);
    if (chosen.length) candidates = chosen;
  }

  const cells = new Array(N).fill(-1);
  if (opts.dither) {
    // Floyd–Steinberg 误差扩散（蛇形扫描）
    const er = new Float32Array(N);
    const eg = new Float32Array(N);
    const eb = new Float32Array(N);
    for (let y = 0; y < h; y++) {
      const ltr = y % 2 === 0;
      for (let k = 0; k < w; k++) {
        const x = ltr ? k : w - 1 - k;
        const i = y * w + x;
        if (removed[i]) continue;
        const rr = clamp255(r[i] + er[i]);
        const gg = clamp255(g[i] + eg[i]);
        const bb = clamp255(b[i] + eb[i]);
        const best = nearestIndex(rr, gg, bb, candidates, pal, perceptual);
        cells[i] = best;
        const dr = rr - pal.R[best];
        const dg = gg - pal.G[best];
        const db = bb - pal.B[best];
        const dir = ltr ? 1 : -1;
        const x1 = x + dir;
        if (x1 >= 0 && x1 < w) {
          const j = i + dir;
          if (!removed[j]) {
            er[j] += (dr * 7) / 16;
            eg[j] += (dg * 7) / 16;
            eb[j] += (db * 7) / 16;
          }
        }
        if (y + 1 < h) {
          const xa = x - dir;
          if (xa >= 0 && xa < w) {
            const j = i + w - dir;
            if (!removed[j]) {
              er[j] += (dr * 3) / 16;
              eg[j] += (dg * 3) / 16;
              eb[j] += (db * 3) / 16;
            }
          }
          const j = i + w;
          if (!removed[j]) {
            er[j] += (dr * 5) / 16;
            eg[j] += (dg * 5) / 16;
            eb[j] += (db * 5) / 16;
          }
          if (x1 >= 0 && x1 < w) {
            const j2 = i + w + dir;
            if (!removed[j2]) {
              er[j2] += (dr * 1) / 16;
              eg[j2] += (dg * 1) / 16;
              eb[j2] += (db * 1) / 16;
            }
          }
        }
      }
    }
  } else {
    const cache = new Map();
    for (let i = 0; i < N; i++) {
      if (removed[i]) continue;
      const rr = Math.round(r[i]);
      const gg = Math.round(g[i]);
      const bb = Math.round(b[i]);
      const key = (rr << 16) | (gg << 8) | bb;
      let idx = cache.get(key);
      if (idx === undefined) {
        idx = nearestIndex(rr, gg, bb, candidates, pal, perceptual);
        cache.set(key, idx);
      }
      cells[i] = idx;
    }
  }

  const stats = statsFromCells(cells);
  return {
    cells,
    beads: stats.beads,
    colors: stats.colors,
    used: countsFromCells(cells, palette),
    candidates: candidates.length,
  };
}

/**
 * 给编辑器和预览用的颜色缓存（按索引直接取 shade 变体）。
 */
export function makeColorBook(palette) {
  const book = new Map();
  return (idx) => {
    if (!book.has(idx)) {
      const hex = palette[idx]?.hex || '#CCCCCC';
      book.set(idx, {
        base: hex,
        rim: shadeHex(hex, -0.3),
        light: shadeHex(hex, 0.36),
        dark: shadeHex(hex, -0.48),
        code: palette[idx]?.code || '',
        r: hexToRgb(hex),
      });
    }
    return book.get(idx);
  };
}
