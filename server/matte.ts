// ============================================================
// 抠像（Matte）v2 —— 面向游戏 Sprite 的视频抽帧
//
// 相比旧版（只按「颜色距离 → alpha」）做了四件事：
//   1. 颜色线模型（Color Line / 局部前景-背景对）估算半透明边缘的 alpha；
//   2. 引导滤波（Guided Filter）把 alpha 边缘吸附到真实轮廓上；
//   3. 颜色反污染（Decontaminate）：用 F=(C-(1-a)B)/a 还原前景真实色；
//   4. 白边清除（White Kill）：专门处理浅色背景下残留的一圈白边/灰边。
//
// 这些是 GitHub 上 closed-form matting / KNN matting / guided filter
// 一类算法里最适合「纯色或虚化背景、角色动画」的轻量组合，不依赖任何
// 需要 GPU 或大模型的运行时，单帧 720p 约 60~150ms。
// ============================================================

export type MatteEngine = "basic" | "fast" | "quality";

export interface MatteOptions {
  /** 输出算法：basic=原来的基础阈值算法（推荐）；quality=v2 精细；fast=旧快速预览 */
  engine?: MatteEngine;
  /** 背景识别容差（颜色距离，0-120）。越大越容易把接近背景的颜色判成背景 */
  bgTolerance: number;
  /** 边缘过渡宽度（像素），alpha 在这个宽度内从 0 渐变到 1 */
  edgeSoftness: number;
  /** 去地面阴影强度 0-100：把与背景同色系但更暗的地面残留判为背景 */
  shadowRemoval: number;
  /** 去碎块 0-100：过滤远离主体的孤立小块 */
  speckle: number;
  /** 只保留最大主体；基础算法默认关闭，避免把分离的手/脚/武器删掉 */
  keepLargest: boolean;
  /** 边缘收缩（像素）：把 alpha 往里收，常用于去掉描边外的杂色 */
  erode: number;
  /** 羽化（像素）：收缩后重新柔化边缘 */
  feather: number;
  /** 白边清除 0-100：针对浅色背景留下的白边/灰边，收 alpha + 去白 */
  whiteKill: number;
  /** 色彩反污染 0-100：用前景色替换边缘像素里的背景色 */
  decontaminate: number;
}

export const DEFAULT_MATTE: MatteOptions = {
  engine: "basic",
  bgTolerance: 55,
  edgeSoftness: 1.2,
  shadowRemoval: 0,
  speckle: 0,
  keepLargest: false,
  erode: 1,
  feather: 0,
  whiteKill: 75,
  decontaminate: 100,
};

export interface MatteStats {
  bgRatio: number;
  edgePixels: number;
  whitePixels: number;
  bbox: { x: number; y: number; w: number; h: number } | null;
  /** 白边像素的包围盒，用来把预览裁到真正有白边的位置 */
  whiteBBox?: { x: number; y: number; w: number; h: number } | null;
  /** 白边最明显的一个像素，预览以它为中心 1:1 裁切 */
  whitePoint?: { x: number; y: number } | null;
  /** 检测到的白边候选数（不代表处理后还看得见） */
  whiteDetected?: number;
}

export interface MatteResult {
  width: number;
  height: number;
  rgba: Buffer;
  stats: MatteStats;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** 从四边取中位数作为背景色 */
export function estimateBgColor(rgba: Buffer, width: number, height: number): [number, number, number] {
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  const step = Math.max(1, Math.floor(Math.min(width, height) / 180));
  const push = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    if (rgba[i + 3] < 8) return;
    rs.push(rgba[i]);
    gs.push(rgba[i + 1]);
    bs.push(rgba[i + 2]);
  };
  for (let x = 0; x < width; x += step) {
    push(x, 0);
    push(x, height - 1);
  }
  for (let y = 0; y < height; y += step) {
    push(0, y);
    push(width - 1, y);
  }
  const med = (arr: number[]) => {
    if (!arr.length) return 0;
    arr.sort((a, b) => a - b);
    return arr[Math.floor(arr.length / 2)];
  };
  return [med(rs), med(gs), med(bs)];
}

/**
 * 背景掩码：从四边向内区域生长，同时处理地面阴影。
 * 返回 Uint8Array，255 = 背景。
 */
function buildBgMask(
  rgba: Buffer,
  width: number,
  height: number,
  bg: [number, number, number],
  opts: MatteOptions
): Uint8Array {
  const n = width * height;
  const mask = new Uint8Array(n);
  const visited = new Uint8Array(n);
  const tol = clamp(opts.bgTolerance, 0, 160);
  const tol2 = tol * tol * 3;
  const shadow = clamp(opts.shadowRemoval, 0, 100) / 100;
  const [br, bgc, bb] = bg;
  const bgLum = 0.299 * br + 0.587 * bgc + 0.114 * bb;

  const isBgColor = (r: number, g: number, b: number): boolean => {
    const dr = r - br;
    const dg = g - bgc;
    const db = b - bb;
    if (dr * dr + dg * dg + db * db <= tol2) return true;
    if (shadow <= 0) return false;
    // 地面阴影：色相接近背景，但整体更暗。只对中低亮度背景生效。
    if (bgLum < 60) return false;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const ratio = lum / Math.max(1, bgLum);
    if (ratio > 0.92 || ratio < 0.25) return false;
    const cr = r / Math.max(1, lum);
    const cg = g / Math.max(1, lum);
    const cb = b / Math.max(1, lum);
    const nr = br / Math.max(1, bgLum);
    const ng = bgc / Math.max(1, bgLum);
    const nb = bb / Math.max(1, bgLum);
    const chromaDist = Math.abs(cr - nr) + Math.abs(cg - ng) + Math.abs(cb - nb);
    return chromaDist * 255 < 34 + shadow * 42;
  };

  const queue = new Int32Array(n);
  let qh = 0;
  let qt = 0;
  const tryPush = (idx: number) => {
    if (visited[idx]) return;
    const i = idx * 4;
    if (rgba[i + 3] < 8) {
      visited[idx] = 1;
      mask[idx] = 255;
      queue[qt++] = idx;
      return;
    }
    if (isBgColor(rgba[i], rgba[i + 1], rgba[i + 2])) {
      visited[idx] = 1;
      mask[idx] = 255;
      queue[qt++] = idx;
    }
  };

  for (let x = 0; x < width; x++) {
    tryPush(x);
    tryPush((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    tryPush(y * width);
    tryPush(y * width + width - 1);
  }

  while (qh < qt) {
    const idx = queue[qh++];
    const x = idx % width;
    const y = (idx - x) / width;
    if (x > 0) tryPush(idx - 1);
    if (x < width - 1) tryPush(idx + 1);
    if (y > 0) tryPush(idx - width);
    if (y < height - 1) tryPush(idx + width);
  }
  // 透明像素也算背景
  for (let idx = 0; idx < n; idx++) {
    if (rgba[idx * 4 + 3] < 8) mask[idx] = 255;
  }
  return mask;
}

/** 多源 BFS：把最近的前景/背景颜色扩散到未知区域（颜色用 Uint8 存，省内存） */
function nearestColorField(
  rgba: Buffer,
  width: number,
  height: number,
  sources: Uint32Array,
  maxDepth: number
): { r: Uint8Array; g: Uint8Array; b: Uint8Array; has: Uint8Array; dist: Uint8Array } {
  const n = width * height;
  const r = new Uint8Array(n);
  const g = new Uint8Array(n);
  const b = new Uint8Array(n);
  const has = new Uint8Array(n);
  const dist = new Uint8Array(n).fill(255);
  const queue = new Int32Array(n);
  let qh = 0;
  let qt = 0;
  for (let s = 0; s < sources.length; s++) {
    const idx = sources[s];
    r[idx] = rgba[idx * 4];
    g[idx] = rgba[idx * 4 + 1];
    b[idx] = rgba[idx * 4 + 2];
    has[idx] = 1;
    dist[idx] = 0;
    queue[qt++] = idx;
  }
  while (qh < qt) {
    const idx = queue[qh++];
    const d = dist[idx];
    if (d >= maxDepth) continue;
    const x = idx % width;
    const y = (idx - x) / width;
    const spread = (ni: number) => {
      if (has[ni]) return;
      has[ni] = 1;
      dist[ni] = d + 1;
      r[ni] = r[idx];
      g[ni] = g[idx];
      b[ni] = b[idx];
      queue[qt++] = ni;
    };
    if (x > 0) spread(idx - 1);
    if (x < width - 1) spread(idx + 1);
    if (y > 0) spread(idx - width);
    if (y < height - 1) spread(idx + width);
  }
  return { r, g, b, has, dist };
}

/**
 * 背景色 + 到背景的距离：只从「背景边界」向外 BFS，
 * 不遍历整片背景，速度比「所有背景像素入队」快 5 倍以上。
 */
function bgFieldAndDistance(
  rgba: Buffer,
  width: number,
  height: number,
  mask: Uint8Array,
  maxDepth: number
): { r: Uint8Array; g: Uint8Array; b: Uint8Array; has: Uint8Array; dist: Uint8Array } {
  const n = width * height;
  const r = new Uint8Array(n);
  const g = new Uint8Array(n);
  const b = new Uint8Array(n);
  const has = new Uint8Array(n);
  const dist = new Uint8Array(n).fill(255);
  const queue = new Int32Array(n);
  let qh = 0;
  let qt = 0;
  const isBg = (idx: number) => mask[idx] === 255;
  for (let idx = 0; idx < n; idx++) {
    if (!isBg(idx)) continue;
    const x = idx % width;
    const y = (idx - x) / width;
    const boundary =
      (x > 0 && !isBg(idx - 1)) ||
      (x < width - 1 && !isBg(idx + 1)) ||
      (y > 0 && !isBg(idx - width)) ||
      (y < height - 1 && !isBg(idx + width));
    if (!boundary) continue;
    has[idx] = 1;
    dist[idx] = 0;
    r[idx] = rgba[idx * 4];
    g[idx] = rgba[idx * 4 + 1];
    b[idx] = rgba[idx * 4 + 2];
    queue[qt++] = idx;
  }
  while (qh < qt) {
    const idx = queue[qh++];
    const d = dist[idx];
    if (d >= maxDepth) continue;
    const x = idx % width;
    const y = (idx - x) / width;
    const spread = (ni: number) => {
      if (isBg(ni) || has[ni]) return;
      has[ni] = 1;
      dist[ni] = d + 1;
      r[ni] = r[idx];
      g[ni] = g[idx];
      b[ni] = b[idx];
      queue[qt++] = ni;
    };
    if (x > 0) spread(idx - 1);
    if (x < width - 1) spread(idx + 1);
    if (y > 0) spread(idx - width);
    if (y < height - 1) spread(idx + width);
  }
  return { r, g, b, has, dist };
}

/** 前景色场：只在前景与背景之间的过渡带里扩散，不扫整张前景 */
function fgBandField(
  rgba: Buffer,
  width: number,
  height: number,
  bgDist: Uint8Array,
  maxDepth: number
): { r: Uint8Array; g: Uint8Array; b: Uint8Array; has: Uint8Array } {
  const n = width * height;
  const r = new Uint8Array(n);
  const g = new Uint8Array(n);
  const b = new Uint8Array(n);
  const has = new Uint8Array(n);
  const d2 = new Uint8Array(n).fill(255);
  const queue = new Int32Array(n);
  let qh = 0;
  let qt = 0;
  const inBand = (idx: number) => bgDist[idx] > 0 && bgDist[idx] <= 8;
  const solid = (idx: number) => bgDist[idx] > 8;
  for (let idx = 0; idx < n; idx++) {
    if (!solid(idx)) continue;
    const x = idx % width;
    const y = (idx - x) / width;
    const border =
      (x > 0 && inBand(idx - 1)) ||
      (x < width - 1 && inBand(idx + 1)) ||
      (y > 0 && inBand(idx - width)) ||
      (y < height - 1 && inBand(idx + width));
    if (!border) continue;
    has[idx] = 1;
    d2[idx] = 0;
    r[idx] = rgba[idx * 4];
    g[idx] = rgba[idx * 4 + 1];
    b[idx] = rgba[idx * 4 + 2];
    queue[qt++] = idx;
  }
  while (qh < qt) {
    const idx = queue[qh++];
    const d = d2[idx];
    if (d >= maxDepth) continue;
    const x = idx % width;
    const y = (idx - x) / width;
    const spread = (ni: number) => {
      if (!inBand(ni) || has[ni]) return;
      has[ni] = 1;
      d2[ni] = d + 1;
      r[ni] = r[idx];
      g[ni] = g[idx];
      b[ni] = b[idx];
      queue[qt++] = ni;
    };
    if (x > 0) spread(idx - 1);
    if (x < width - 1) spread(idx + 1);
    if (y > 0) spread(idx - width);
    if (y < height - 1) spread(idx + width);
  }
  return { r, g, b, has };
}

/** 可分离盒式均值（先横后竖），O(N) */
function boxMean(src: Float32Array, width: number, height: number, radius: number): Float32Array {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const r = Math.max(0, Math.round(radius));
  for (let y = 0; y < height; y++) {
    let sum = 0;
    let cnt = 0;
    let left = 0;
    for (let x = 0; x < width; x++) {
      const add = x + r;
      if (add < width) {
        sum += src[y * width + add];
        cnt++;
      }
      const sub = x - r - 1;
      if (sub >= 0) {
        sum -= src[y * width + sub];
        cnt--;
      }
      tmp[y * width + x] = cnt ? sum / cnt : 0;
      void left;
    }
  }
  for (let x = 0; x < width; x++) {
    let sum = 0;
    let cnt = 0;
    for (let y = 0; y < height; y++) {
      const add = y + r;
      if (add < height) {
        sum += tmp[add * width + x];
        cnt++;
      }
      const sub = y - r - 1;
      if (sub >= 0) {
        sum -= tmp[sub * width + x];
        cnt--;
      }
      out[y * width + x] = cnt ? sum / cnt : 0;
    }
  }
  return out;
}

/** 引导滤波（灰度引导），O(N) 可分离盒式均值实现 */
function guidedFilterAlpha(
  alpha: Float32Array,
  gray: Float32Array,
  width: number,
  height: number,
  radius: number,
  eps: number
): Float32Array {
  const n = width * height;
  const meanI = boxMean(gray, width, height, radius);
  const meanP = boxMean(alpha, width, height, radius);
  const ii = new Float32Array(n);
  const ip = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    ii[i] = gray[i] * gray[i];
    ip[i] = gray[i] * alpha[i];
  }
  const meanII = boxMean(ii, width, height, radius);
  const meanIP = boxMean(ip, width, height, radius);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const varI = Math.max(0, meanII[i] - meanI[i] * meanI[i]);
    const covIP = meanIP[i] - meanI[i] * meanP[i];
    const gain = covIP / (varI + eps);
    out[i] = gain * gray[i] + (meanP[i] - gain * meanI[i]);
  }
  return out;
}

/** alpha 腐蚀（px 圈）：可分离最小值滤波，O(N) */
function erodeAlpha(alpha: Float32Array, width: number, height: number, px: number): void {
  if (px <= 0) return;
  const r = Math.max(1, Math.round(px));
  const tmp = new Float32Array(alpha.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let m = 1;
      for (let dx = -r; dx <= r; dx++) {
        const xx = x + dx;
        if (xx < 0 || xx >= width) continue;
        const v = alpha[y * width + xx];
        if (v < m) m = v;
      }
      tmp[y * width + x] = m;
    }
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let m = 1;
      for (let dy = -r; dy <= r; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        const v = tmp[yy * width + x];
        if (v < m) m = v;
      }
      alpha[y * width + x] = m;
    }
  }
}

/** alpha 羽化（盒式模糊，px 圈）：可分离，O(N) */
function featherAlpha(alpha: Float32Array, width: number, height: number, px: number): void {
  if (px <= 0) return;
  const out = boxMean(alpha, width, height, px);
  alpha.set(out);
}

/** 求出 alpha 的包围盒 */
export function alphaBBox(
  rgba: Buffer,
  width: number,
  height: number,
  threshold = 4
): { x: number; y: number; w: number; h: number } | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (rgba[(y * width + x) * 4 + 3] <= threshold) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < minX) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

/** 把 RGBA 合成到指定底色（用于预览/导出前自检） */
export function compositeOn(rgba: Buffer, bg: [number, number, number]): Buffer {
  const out = Buffer.from(rgba);
  for (let i = 0; i < out.length; i += 4) {
    const a = out[i + 3] / 255;
    out[i] = Math.round(out[i] * a + bg[0] * (1 - a));
    out[i + 1] = Math.round(out[i + 1] * a + bg[1] * (1 - a));
    out[i + 2] = Math.round(out[i + 2] * a + bg[2] * (1 - a));
    out[i + 3] = 255;
  }
  return out;
}

/**
 * 单帧抠像主入口。
 * 输入/输出均为 RGBA Buffer，输出是带 alpha 的 PNG 原始像素。
 */
export function matteFrame(
  rgba: Buffer,
  width: number,
  height: number,
  options?: Partial<MatteOptions>
): MatteResult {
  const opts: MatteOptions = { ...DEFAULT_MATTE, ...(options || {}) };
  if (opts.engine === "basic") return matteFrameBasic(rgba, width, height, opts);
  if (opts.engine === "fast") return matteFrameFast(rgba, width, height, opts);
  // 不要原地修改调用方/缓存里的 RGBA，否则预览缓存第二次就会拿“已经抠过”的图算，
  // 表现为拖动参数没反应、白边统计永远是第一次的结果。
  rgba = Buffer.from(rgba);
  const n = width * height;
  const debug = process.env.MATTE_DEBUG === "1";
  let tMark = performance.now();
  const marks: [string, number][] = [];
  const mark = (name: string) => {
    if (!debug) return;
    const now = performance.now();
    marks.push([name, +(now - tMark).toFixed(1)]);
    tMark = now;
  };
  const bg = estimateBgColor(rgba, width, height);
  if (rgba.length < n * 4) {
    throw new Error("matteFrame: RGBA buffer 长度不足");
  }
  const mask = buildBgMask(rgba, width, height, bg, opts);
  mark("bgMask");

  // 到背景的距离 + 最近的背景色（一次 BFS 完成）
  const bgField = bgFieldAndDistance(rgba, width, height, mask, 24);
  const bgDist = bgField.dist;
  mark("bgField");

  // 前景色场只算过渡带
  const fgField = fgBandField(rgba, width, height, bgDist, 12);
  mark("fgField");

  const alpha = new Float32Array(n);
  const gray = new Float32Array(n);
  const band = Math.max(2, Math.round(opts.edgeSoftness + 2));
  const soft0 = Math.max(0.5, opts.edgeSoftness * 0.6);
  const soft1 = soft0 + Math.max(1, opts.edgeSoftness);
  const whiteKill = clamp(opts.whiteKill, 0, 100) / 100;
  const decon = clamp(opts.decontaminate, 0, 100) / 100;

  for (let idx = 0; idx < n; idx++) {
    gray[idx] = 0.299 * rgba[idx * 4] + 0.587 * rgba[idx * 4 + 1] + 0.114 * rgba[idx * 4 + 2];
    if (mask[idx] === 255) {
      alpha[idx] = 0;
      continue;
    }
    const d = bgDist[idx];
    if (d > band + 8) {
      alpha[idx] = 1;
      continue;
    }
    const i = idx * 4;
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    // 背景距离做兜底 alpha
    const dr = r - bgField.r[idx];
    const dg = g - bgField.g[idx];
    const db = b - bgField.b[idx];
    const dist = Math.sqrt(dr * dr + dg * dg + db * db);
    let a = smoothstep(soft0, soft1, dist);

    // 颜色线模型：C 在 F-B 线上的投影
    if (fgField.has[idx]) {
      const fr = fgField.r[idx] - bgField.r[idx];
      const fg = fgField.g[idx] - bgField.g[idx];
      const fb = fgField.b[idx] - bgField.b[idx];
      const den = fr * fr + fg * fg + fb * fb;
      if (den > 120) {
        const t = ((r - bgField.r[idx]) * fr + (g - bgField.g[idx]) * fg + (b - bgField.b[idx]) * fb) / den;
        const at = clamp(t, 0, 1);
        // 残差太大说明颜色不在线上（发丝、半透明），退回距离 alpha
        const pr = at * fr + bgField.r[idx];
        const pg = at * fg + bgField.g[idx];
        const pb = at * fb + bgField.b[idx];
        const residual = Math.abs(r - pr) + Math.abs(g - pg) + Math.abs(b - pb);
        if (residual < 90) {
          a = a * 0.35 + at * 0.65;
        }
      }
    }
    alpha[idx] = clamp(a, 0, 1);
  }
  mark("alpha");

  // 引导滤波：让 alpha 贴合原图边缘
  if (opts.edgeSoftness > 0) {
    const filtered = guidedFilterAlpha(alpha, gray, width, height, 2, 26);
    for (let idx = 0; idx < n; idx++) {
      alpha[idx] = clamp(filtered[idx], 0, 1);
    }
  }
  mark("guided");

  // 颜色反污染 + 白边清除 + 写回 alpha
  let edgePixels = 0;
  let whitePixels = 0;
  let whiteDetected = 0;
  let wx0 = width, wy0 = height, wx1 = -1, wy1 = -1;
  let whiteBest = 0;
  let whiteBestX = -1, whiteBestY = -1;
  const bgLight = 0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2] > 165;
  for (let idx = 0; idx < n; idx++) {
    const i = idx * 4;
    let a = alpha[idx];
    if (mask[idx] === 255) a = 0;
    // 贴着背景的 1~3 圈像素，即使 alpha 已经=1，也还要做反污染/去白边
    const nearBg = bgDist[idx] > 0 && bgDist[idx] <= 3;
    if (a <= 0.002 && !nearBg) {
      rgba[i + 3] = 0;
      alpha[idx] = 0;
      continue;
    }
    if (a >= 0.998 && !nearBg) {
      rgba[i + 3] = 255;
      alpha[idx] = 1;
      continue;
    }
    if (a > 0.002) edgePixels++;
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const br = bgField.r[idx];
    const bgc = bgField.g[idx];
    const bb = bgField.b[idx];
    // 反污染：去掉混进来的背景色
    let fr = r;
    let fg = g;
    let fb = b;
    if (decon > 0 && a > 0.03) {
      const ur = (r - (1 - a) * br) / a;
      const ug = (g - (1 - a) * bgc) / a;
      const ub = (b - (1 - a) * bb) / a;
      // 反解可能过界：超界时向最近前景色靠
      const clamp255 = (v: number) => clamp(v, 0, 255);
      const urc = clamp255(ur);
      const ugc = clamp255(ug);
      const ubc = clamp255(ub);
      fr = r + (urc - r) * decon;
      fg = g + (ugc - g) * decon;
      fb = b + (ubc - b) * decon;
    }
    // 白边清除：浅色背景下，边缘的白色像素既收 alpha 又去白
    if (whiteKill > 0 && bgLight && (a < 0.96 || nearBg)) {
      const lum = 0.299 * fr + 0.587 * fg + 0.114 * fb;
      const maxc = Math.max(fr, fg, fb);
      const minc = Math.min(fr, fg, fb);
      const sat = maxc - minc;
      const whiteScore = clamp((lum - 198) / 57, 0, 1) * clamp((20 - sat) / 20, 0, 1);
      if (whiteScore > 0.02) {
        whiteDetected++;
        const px = idx % width;
        const py = (idx / width) | 0;
        if (px < wx0) wx0 = px;
        if (py < wy0) wy0 = py;
        if (px > wx1) wx1 = px;
        if (py > wy1) wy1 = py;
        if (whiteScore > whiteBest) {
          whiteBest = whiteScore;
          whiteBestX = px;
          whiteBestY = py;
        }
        const k = whiteKill * whiteScore;
        if (nearBg && whiteKill >= 0.95 && whiteScore > 0.12) {
          // 用户把“白边清除”拉到 100 时，贴着背景的白圈直接判为背景，避免留 1px 灰线
          a = 0;
        } else if (a >= 0.96) {
          // 已经不透明白边：别直接抠成半透明，先减一点 alpha 再整体去白
          a = clamp(a - k * 0.7, 0, 1);
        } else {
          a = clamp(a * (1 - k * 0.85), 0, 1);
        }
        // 只有贴着背景、处理完仍然明显的白边才计入“残留”；主体内部的白色衣服不算
        if (nearBg && whiteScore > 0.12 && a > 0.12 && whiteScore * (1 - k) > 0.03) whitePixels++;
        if (fgField.has[idx]) {
          const mix = Math.min(1, k * 1.1);
          fr = fr + (fgField.r[idx] - fr) * mix;
          fg = fg + (fgField.g[idx] - fg) * mix;
          fb = fb + (fgField.b[idx] - fb) * mix;
        }
      }
    }
    rgba[i] = clamp(Math.round(fr), 0, 255);
    rgba[i + 1] = clamp(Math.round(fg), 0, 255);
    rgba[i + 2] = clamp(Math.round(fb), 0, 255);
    rgba[i + 3] = Math.round(clamp(a, 0, 1) * 255);
    alpha[idx] = clamp(a, 0, 1);
  }

  // 收缩 / 羽化
  if (opts.erode > 0) erodeAlpha(alpha, width, height, opts.erode);
  if (opts.feather > 0) featherAlpha(alpha, width, height, opts.feather);
  for (let idx = 0; idx < n; idx++) {
    rgba[idx * 4 + 3] = Math.round(clamp(alpha[idx], 0, 1) * 255);
  }
  mark("erodeFeather");

  // 去碎块：保留与最大连通块同量级的块
  if (opts.speckle > 0 || opts.keepLargest) {
    removeSpecks(rgba, width, height, opts.speckle / 100, opts.keepLargest);
  }
  mark("specks");

  const bbox = alphaBBox(rgba, width, height);
  let bgCount = 0;
  for (let idx = 0; idx < n; idx++) if (mask[idx] === 255) bgCount++;
  mark("bbox");
  if (debug) console.log("[matte]", width, height, marks.map(([k, v]) => `${k}=${v}`).join(" "));
  return {
    width,
    height,
    rgba,
    stats: {
      bgRatio: n ? bgCount / n : 0,
      edgePixels,
      whitePixels,
      whiteDetected,
      bbox,
      whiteBBox: wx1 >= wx0 && wy1 >= wy0 ? { x: wx0, y: wy0, w: wx1 - wx0 + 1, h: wy1 - wy0 + 1 } : null,
      whitePoint: whiteBestX >= 0 ? { x: whiteBestX, y: whiteBestY } : null,
    },
  };
}

/** 去碎块：按连通块大小过滤，可选只保留最大块 */
function removeSpecks(
  rgba: Buffer,
  width: number,
  height: number,
  speckle: number,
  keepLargest: boolean
): void {
  const n = width * height;
  const labels = new Int32Array(n).fill(-1);
  const sizes: number[] = [];
  const queue = new Int32Array(n);
  for (let start = 0; start < n; start++) {
    if (labels[start] !== -1 || rgba[start * 4 + 3] < 40) continue;
    const label = sizes.length;
    let qh = 0;
    let qt = 0;
    queue[qt++] = start;
    labels[start] = label;
    let size = 0;
    while (qh < qt) {
      const idx = queue[qh++];
      size++;
      const x = idx % width;
      const y = (idx - x) / width;
      const visit = (ni: number) => {
        if (labels[ni] !== -1) return;
        if (rgba[ni * 4 + 3] < 40) return;
        labels[ni] = label;
        queue[qt++] = ni;
      };
      if (x > 0) visit(idx - 1);
      if (x < width - 1) visit(idx + 1);
      if (y > 0) visit(idx - width);
      if (y < height - 1) visit(idx + width);
    }
    sizes.push(size);
  }
  if (!sizes.length) return;
  let maxSize = 0;
  let maxLabel = -1;
  for (let i = 0; i < sizes.length; i++) {
    if (sizes[i] > maxSize) {
      maxSize = sizes[i];
      maxLabel = i;
    }
  }
  const minKeep = Math.max(8, maxSize * speckle * 0.05);
  for (let idx = 0; idx < n; idx++) {
    const label = labels[idx];
    if (label === -1) continue;
    if (keepLargest && label !== maxLabel && sizes[label] < maxSize * 0.35) {
      rgba[idx * 4 + 3] = 0;
      continue;
    }
    if (speckle > 0 && sizes[label] < minKeep) {
      rgba[idx * 4 + 3] = 0;
    }
  }
}

/**
 * 基础算法：回到最早工作台那一套「背景色 + 颜色容差 + 连通去背景」。
 * 只做四件事：
 *   1. 从四边开始的洪水填充，只去掉与画布边缘连通的背景；
 *   2. 过渡带按颜色距离做半透明；
 *   3. 半透明边缘做颜色反解，去掉混进来的背景色；
 *   4. 贴着背景的亮边做轻量白边压制 + 可选 1px 收缩。
 *
 * 它不建背景场、不做引导滤波、不按最大连通块删除小部件，
 * 所以不会因为颜色线判断错误把一只手/脚判成背景。
 */
function matteFrameBasic(
  rgba: Buffer,
  width: number,
  height: number,
  opts: MatteOptions
): MatteResult {
  const data = Buffer.from(rgba);
  const n = width * height;
  const bg = estimateBgColor(data, width, height);
  const threshold = clamp(opts.bgTolerance, 2, 120);
  const antiAlias = opts.edgeSoftness > 0;
  const whiteKill = clamp(opts.whiteKill, 0, 100) / 100;
  const decon = clamp(opts.decontaminate, 0, 100) / 100;
  const bgLum = 0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2];
  const bgLight = bgLum > 165;

  // ---- 1. 四边种子洪水填充：只移除与画布边缘连通的背景 ----
  const mask = new Uint8Array(n); // 255 = 背景
  const queue = new Int32Array(n);
  let qh = 0;
  let qt = 0;
  const isBg = (idx: number): boolean => {
    const i = idx * 4;
    if (data[i + 3] < 8) return true;
    const dr = data[i] - bg[0];
    const dg = data[i + 1] - bg[1];
    const db = data[i + 2] - bg[2];
    return dr * dr + dg * dg + db * db <= threshold * threshold;
  };
  const push = (idx: number) => {
    if (mask[idx]) return;
    if (!isBg(idx)) return;
    mask[idx] = 255;
    queue[qt++] = idx;
  };
  for (let x = 0; x < width; x++) {
    push(x);
    push((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    push(y * width);
    push(y * width + width - 1);
  }
  while (qh < qt) {
    const idx = queue[qh++];
    const x = idx % width;
    const y = (idx - x) / width;
    if (x > 0) push(idx - 1);
    if (x < width - 1) push(idx + 1);
    if (y > 0) push(idx - width);
    if (y < height - 1) push(idx + width);
  }

  // ---- 2. 只对贴着背景的一圈做过渡，内部白色（眼白/衣领）保留 ----
  const alpha = new Float32Array(n).fill(1);
  let edgePixels = 0;
  const touchesBg = (idx: number): boolean => {
    const x = idx % width;
    const y = (idx - x) / width;
    if (x > 0 && mask[idx - 1]) return true;
    if (x < width - 1 && mask[idx + 1]) return true;
    if (y > 0 && mask[idx - width]) return true;
    if (y < height - 1 && mask[idx + width]) return true;
    return false;
  };

  for (let idx = 0; idx < n; idx++) {
    if (mask[idx]) {
      alpha[idx] = 0;
      continue;
    }
    const i = idx * 4;
    const dr = data[i] - bg[0];
    const dg = data[i + 1] - bg[1];
    const db = data[i + 2] - bg[2];
    const dist = Math.sqrt(dr * dr + dg * dg + db * db);
    if (antiAlias && dist <= threshold * 1.4 && touchesBg(idx)) {
      const t = clamp((dist - threshold) / Math.max(1, threshold * 0.4), 0, 1);
      alpha[idx] = t;
      if (t < 0.998) edgePixels++;
    }
  }

  // ---- 3. 颜色反解 + 白边压制 ----
  let whitePixels = 0;
  let whiteDetected = 0;
  const whiteBBox = { x0: width, y0: height, x1: -1, y1: -1 };
  for (let idx = 0; idx < n; idx++) {
    if (mask[idx]) {
      data[idx * 4 + 3] = 0;
      continue;
    }
    let a = alpha[idx];
    if (a <= 0) {
      data[idx * 4 + 3] = 0;
      continue;
    }
    const i = idx * 4;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const nearBg = touchesBg(idx);
    const bgDist = Math.hypot(r - bg[0], g - bg[1], b - bg[2]);

    // 贴着背景、alpha 又很低的一圈，本质是背景和主体之间的过渡灰边，
    // 不是主体细节。直接清掉，避免在深色底上看到一圈白/灰描边。
    if (nearBg && a < 0.6 && bgDist < threshold * 1.8) {
      a = 0;
    }

    // 半透明边缘反解：F = (C - (1-a)B) / a
    if (decon > 0 && a < 0.998) {
      const ur = clamp((r - (1 - a) * bg[0]) / a, 0, 255);
      const ug = clamp((g - (1 - a) * bg[1]) / a, 0, 255);
      const ub = clamp((b - (1 - a) * bg[2]) / a, 0, 255);
      const rr = Math.round(r + (ur - r) * decon);
      const gg = Math.round(g + (ug - g) * decon);
      const bb = Math.round(b + (ub - b) * decon);
      data[i] = clamp(rr, 0, 255);
      data[i + 1] = clamp(gg, 0, 255);
      data[i + 2] = clamp(bb, 0, 255);
    }

    // 白边清除：只处理贴着背景的一圈，避免把角色内部白衣服/高光挖空
    if (whiteKill > 0 && bgLight && nearBg) {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      const score = clamp((lum - 195) / 60, 0, 1) * clamp((24 - sat) / 24, 0, 1);
      if (score > 0.02) {
        whiteDetected++;
        const k = whiteKill * score;
        if (a < 0.995) {
          a = clamp(a * (1 - k), 0, 1);
        } else {
          // 不透明白边只压一点，不直接判死；剩下的交给 1px 收缩
          a = clamp(a - k * 0.35, 0, 1);
        }
        if (a > 0.12) {
          whitePixels++;
          const x = idx % width;
          const y = (idx - x) / width;
          if (x < whiteBBox.x0) whiteBBox.x0 = x;
          if (y < whiteBBox.y0) whiteBBox.y0 = y;
          if (x > whiteBBox.x1) whiteBBox.x1 = x;
          if (y > whiteBBox.y1) whiteBBox.y1 = y;
        }
      }
    }
    data[i + 3] = Math.round(clamp(a, 0, 1) * 255);
    alpha[idx] = clamp(a, 0, 1);
  }

  // ---- 4. 可选收缩 / 羽化 / 去碎块 ----
  cutSoftFringe(alpha, width, height, 0.55);
  if (opts.erode > 0) applyBasicAlphaErode(alpha, width, height, opts.erode);
  cutSoftFringe(alpha, width, height, 0.6);
  cutOpaqueWhiteFringe(alpha, data, width, height);
  if (opts.feather > 0) featherAlpha(alpha, width, height, opts.feather);
  let bgCount = 0;
  for (let idx = 0; idx < n; idx++) {
    if (mask[idx]) bgCount++;
    data[idx * 4 + 3] = Math.round(clamp(alpha[idx], 0, 1) * 255);
  }
  // 基础算法不做“只保留最大主体/去碎块”，避免把分离的手、脚、武器删掉。
  const bbox = alphaBBox(data, width, height);
  return {
    width,
    height,
    rgba: data,
    stats: {
      bgRatio: n ? bgCount / n : 0,
      edgePixels,
      whitePixels,
      whiteDetected,
      bbox,
      whiteBBox:
        whiteBBox.x1 >= whiteBBox.x0 && whiteBBox.y1 >= whiteBBox.y0
          ? { x: whiteBBox.x0, y: whiteBBox.y0, w: whiteBBox.x1 - whiteBBox.x0 + 1, h: whiteBBox.y1 - whiteBBox.y0 + 1 }
          : null,
      whitePoint: null,
    },
  };
}

/**
 * 把紧贴透明区的低 alpha 灰边直接切掉。
 * 这圈像素在浅色背景上几乎就是背景色，留着会在深色底上显示成白描边；
 * 只切 alpha 低于阈值的一圈，不继续往主体内部扩散。
 */
function cutSoftFringe(alpha: Float32Array, width: number, height: number, threshold: number): void {
  const n = width * height;
  const next = new Float32Array(alpha);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const p = y * width + x;
      const a = alpha[p];
      if (a <= 0 || a >= threshold) continue;
      if (
        alpha[p - 1] === 0 ||
        alpha[p + 1] === 0 ||
        alpha[p - width] === 0 ||
        alpha[p + width] === 0
      ) {
        next[p] = 0;
      }
    }
  }
  alpha.set(next.subarray(0, n));
}

/**
 * 去掉贴着透明区的最后一圈「不透明白边」。
 * 基础算法把 alpha 收成 255 后，背景里没被洪水填充吃掉的极浅像素会变成硬边；
 * 只处理紧贴透明区、亮度高且饱和度低的一圈，不向内扩散。
 */
function cutOpaqueWhiteFringe(
  alpha: Float32Array,
  rgba: Buffer,
  width: number,
  height: number
): void {
  const next = new Float32Array(alpha);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const p = y * width + x;
      const a = alpha[p];
      if (a < 0.6) continue;
      if (
        alpha[p - 1] !== 0 &&
        alpha[p + 1] !== 0 &&
        alpha[p - width] !== 0 &&
        alpha[p + width] !== 0
      ) {
        continue;
      }
      const i = p * 4;
      const r = rgba[i];
      const g = rgba[i + 1];
      const b = rgba[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      if (lum > 195 && sat < 24) next[p] = 0;
    }
  }
  alpha.set(next.subarray(0, width * height));
}

/**
 * 基础算法的 alpha 收缩：与早期工作台一致——
 * 每次把「紧贴透明区的不透明边缘」alpha 减半，不直接删除，
 * 所以 1px 的手/脚细线不会因为一次收缩就整个消失。
 */
function applyBasicAlphaErode(alpha: Float32Array, width: number, height: number, px: number): void {
  const iterations = Math.max(0, Math.round(px));
  const n = width * height;
  let current = new Float32Array(alpha);
  for (let iter = 0; iter < iterations; iter++) {
    const next = new Float32Array(current);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = y * width + x;
        const a = current[p];
        if (a <= 0) continue;
        const left = x > 0 ? current[p - 1] : a;
        const right = x < width - 1 ? current[p + 1] : a;
        const up = y > 0 ? current[p - width] : a;
        const down = y < height - 1 ? current[p + width] : a;
        if (left === 0 || right === 0 || up === 0 || down === 0) {
          next[p] = a * 0.5;
        }
      }
    }
    current = next;
  }
  alpha.set(current.subarray(0, n));
}


function matteFrameFast(
  rgba: Buffer,
  width: number,
  height: number,
  opts: MatteOptions
): MatteResult {
  const data = Buffer.from(rgba);
  const n = width * height;
  const bg = estimateBgColor(data, width, height);
  const tol = clamp(opts.bgTolerance, 4, 120);
  const hi = tol * 1.55 + Math.max(1, opts.edgeSoftness) * 4;
  const bgLum = 0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2];
  const bgLight = bgLum > 165;
  const shadow = clamp(opts.shadowRemoval, 0, 100) / 100;
  const whiteKill = clamp(opts.whiteKill, 0, 100) / 100;
  const alpha = new Float32Array(n);
  let edgePixels = 0;
  let whitePixels = 0;
  let whiteDetected = 0;
  const whiteBBox = { x0: width, y0: height, x1: -1, y1: -1 };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const i = idx * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const dr = r - bg[0];
      const dg = g - bg[1];
      const db = b - bg[2];
      const dist = Math.sqrt(dr * dr + dg * dg + db * db);
      let a: number;
      if (dist <= tol) {
        a = 0;
      } else if (dist >= hi) {
        a = 1;
      } else {
        a = smoothstep(tol, hi, dist);
        edgePixels++;
      }

      // 地面阴影：偏暗、低饱和的像素，按强度压到背景
      if (a > 0 && shadow > 0 && y > height * 0.45) {
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const sat = Math.max(r, g, b) - Math.min(r, g, b);
        if (lum < bgLum - 6 && sat < 28) {
          a *= 1 - shadow * 0.8;
        }
      }

      // 白边：浅色背景下，半透明边缘的白色像素降 alpha
      if (a > 0 && whiteKill > 0 && bgLight) {
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const sat = Math.max(r, g, b) - Math.min(r, g, b);
        const score = clamp((lum - 200) / 55, 0, 1) * clamp((20 - sat) / 20, 0, 1);
        if (score > 0.03) {
          whiteDetected++;
          a *= 1 - whiteKill * score;
          // 快速算法没有颜色线模型，白边清除拉满时直接把贴着背景的亮边判掉
          if (whiteKill >= 0.95 && score > 0.12 && dist < hi * 1.2) a = 0;
          if (a > 0.12 && dist < hi * 1.3) {
            whitePixels++;
            if (x < whiteBBox.x0) whiteBBox.x0 = x;
            if (y < whiteBBox.y0) whiteBBox.y0 = y;
            if (x > whiteBBox.x1) whiteBBox.x1 = x;
            if (y > whiteBBox.y1) whiteBBox.y1 = y;
          }
        }
      }
      alpha[idx] = clamp(a, 0, 1);
    }
  }

  if (opts.erode > 0) erodeAlpha(alpha, width, height, opts.erode);
  if (opts.feather > 0) featherAlpha(alpha, width, height, opts.feather);
  let bgCount = 0;
  for (let idx = 0; idx < n; idx++) {
    if (alpha[idx] < 0.02) bgCount++;
    data[idx * 4 + 3] = Math.round(clamp(alpha[idx], 0, 1) * 255);
  }
  if (opts.speckle > 0 || opts.keepLargest) {
    removeSpecks(data, width, height, opts.speckle / 100, opts.keepLargest);
  }
  const bbox = alphaBBox(data, width, height);
  return {
    width,
    height,
    rgba: data,
    stats: {
      bgRatio: n ? bgCount / n : 0,
      edgePixels,
      whitePixels,
      whiteDetected,
      bbox,
      whiteBBox:
        whiteBBox.x1 >= whiteBBox.x0 && whiteBBox.y1 >= whiteBBox.y0
          ? { x: whiteBBox.x0, y: whiteBBox.y0, w: whiteBBox.x1 - whiteBBox.x0 + 1, h: whiteBBox.y1 - whiteBBox.y0 + 1 }
          : null,
      whitePoint: null,
    },
  };
}
