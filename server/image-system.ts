// ============================================================
// 图片转帧（Sprite Sheet → Frames）—— 雪碧图动作帧专业切帧工具
//
// 与视频转帧同一套「文件 → 多预设 → 帧列表」模型：
//   image_docs            图片转帧文件（一张雪碧图 + 多套切帧预设）
//   image_presets         切帧预设（网格 / 自动识别、抠图、输出参数）
//   image_preset_frames   逐帧状态（源矩形 / 原帧 / 成品帧 / 锁定）
//
// 文件：
//   data/i2f/<文件名>__doc<id>.i2f.json
//   data/i2f/doc_<id>/source.png            统一转成 8bit RGBA 的源图
//   data/frames/imgpreset_<id>/raw|out      标准化单格原帧 / 成品帧
// ============================================================
import type { Express } from "express";
import JSZip from "jszip";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  renameSync,
  statSync,
  copyFileSync,
} from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

import {
  db,
  createImage,
  updateImageData,
  getImageData,
  getImageMeta,
  toStoredPath,
  resolveStoredPath,
  safeFileName,
  listCategories,
  createCategory,
} from "./db.js";
import { ffmpegPath, encodeGifFromList } from "./ffmpeg.js";
import { matteFrame, estimateBgColor, DEFAULT_MATTE, type MatteOptions } from "./matte.js";
import {
  decodePNG,
  encodePNG,
  encodePNGFast,
  cropImage,
  flipImageX,
  fitInto,
  placeOnCanvas,
  bboxOf,
  unionBBox,
  layoutSheet,
  buildSheet,
  buildPlist,
  buildGodotTres,
  type RGBAImage,
  type FrameBBox,
} from "./frame-render.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "..");
const I2F_ROOT = resolve(PROJECT_ROOT, "data", "i2f");
const FRAMES_ROOT = resolve(PROJECT_ROOT, "data", "frames");
const DOCS_DIR = I2F_ROOT;

// ============================================================
// 参数
// ============================================================
export interface SheetParams {
  mode: "auto" | "grid";
  /** 网格模式：单帧尺寸；0 = 按行列均分 */
  frameW: number;
  frameH: number;
  cols: number;
  rows: number;
  margin: number;
  spacing: number;
  /** 从第几个格子/识别结果开始；0 基 */
  start: number;
  /** 0 = 剩下的全部 */
  count: number;
  order: "row" | "column";
  /** 自动识别：多宽的空隙算分隔 */
  gap: number;
  /** 自动识别：alpha 低于此值视为背景 */
  alphaThreshold: number;
  /** 自动识别：小于此面积（像素）的碎片忽略 */
  minArea: number;
  cropMode: "cell" | "union" | "perFrame";
  padding: number;
  outWidth: number;
  outHeight: number;
  fit: "contain" | "stretch";
  alignY: "top" | "center" | "bottom";
  fps: number;
  matteEnabled: boolean;
  matte: MatteOptions;
}

export function defaultSheetParams(): SheetParams {
  return {
    mode: "auto",
    frameW: 0,
    frameH: 0,
    cols: 6,
    rows: 4,
    margin: 0,
    spacing: 0,
    start: 0,
    count: 0,
    order: "row",
    gap: 6,
    alphaThreshold: 8,
    minArea: 200,
    cropMode: "cell",
    padding: 0,
    outWidth: 0,
    outHeight: 0,
    fit: "contain",
    alignY: "bottom",
    fps: 12,
    matteEnabled: false,
    matte: { ...DEFAULT_MATTE },
  };
}

function parseParams(raw: string | null | undefined): SheetParams {
  const base = defaultSheetParams();
  try {
    const p = JSON.parse(raw || "{}");
    return {
      ...base,
      ...p,
      matte: { ...DEFAULT_MATTE, ...(p.matte || {}) },
    };
  } catch {
    return base;
  }
}

// ============================================================
// 数据表
// ============================================================
db.exec(`
CREATE TABLE IF NOT EXISTS image_docs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  image_id INTEGER,
  source_path TEXT,
  note TEXT,
  file_path TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS image_presets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  params TEXT NOT NULL,
  applied_params TEXT,
  src_width INTEGER NOT NULL DEFAULT 0,
  src_height INTEGER NOT NULL DEFAULT 0,
  cell_width INTEGER NOT NULL DEFAULT 0,
  cell_height INTEGER NOT NULL DEFAULT 0,
  out_width INTEGER NOT NULL DEFAULT 0,
  out_height INTEGER NOT NULL DEFAULT 0,
  box_x INTEGER NOT NULL DEFAULT 0,
  box_y INTEGER NOT NULL DEFAULT 0,
  box_w INTEGER NOT NULL DEFAULT 0,
  box_h INTEGER NOT NULL DEFAULT 0,
  frame_count INTEGER NOT NULL DEFAULT 0,
  kept_count INTEGER NOT NULL DEFAULT 0,
  category_id INTEGER,
  status TEXT NOT NULL DEFAULT 'draft',
  status_text TEXT,
  progress INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (doc_id) REFERENCES image_docs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS image_preset_frames (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  preset_id INTEGER NOT NULL,
  idx INTEGER NOT NULL,
  sx INTEGER NOT NULL DEFAULT 0,
  sy INTEGER NOT NULL DEFAULT 0,
  sw INTEGER NOT NULL DEFAULT 1,
  sh INTEGER NOT NULL DEFAULT 1,
  file_path TEXT,
  raw_path TEXT,
  included INTEGER NOT NULL DEFAULT 1,
  locked INTEGER NOT NULL DEFAULT 0,
  flip_x INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  image_id INTEGER,
  synced_image_id INTEGER,
  edited INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (preset_id) REFERENCES image_presets(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_ipf_preset ON image_preset_frames(preset_id, idx);
`);

// 兼容老库：synced_image_id 用来记录「这个帧同步到素材库后的图片 id」，
// 与 image_id（替换帧时使用的源素材 id）分开，避免同步覆盖用户原图。
try {
  db.exec("ALTER TABLE image_preset_frames ADD COLUMN synced_image_id INTEGER");
} catch {
  /* 已存在 */
}

// 兼容老库：逐帧独立属性。duration_ms=0 表示跟随预设 fps。
try {
  db.exec("ALTER TABLE image_preset_frames ADD COLUMN flip_x INTEGER NOT NULL DEFAULT 0");
} catch {
  /* 已存在 */
}
try {
  db.exec("ALTER TABLE image_preset_frames ADD COLUMN duration_ms INTEGER NOT NULL DEFAULT 0");
} catch {
  /* 已存在 */
}

// ============================================================
// 行类型
// ============================================================
interface DocRow {
  id: number;
  name: string;
  image_id: number | null;
  source_path: string | null;
  note: string | null;
  file_path: string | null;
  created_at: string;
  updated_at: string;
}

interface PresetRow {
  id: number;
  doc_id: number;
  name: string;
  params: string;
  applied_params: string | null;
  src_width: number;
  src_height: number;
  cell_width: number;
  cell_height: number;
  out_width: number;
  out_height: number;
  box_x: number;
  box_y: number;
  box_w: number;
  box_h: number;
  frame_count: number;
  kept_count: number;
  category_id: number | null;
  status: string;
  status_text: string | null;
  progress: number;
  error: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

interface FrameRow {
  id: number;
  preset_id: number;
  idx: number;
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  file_path: string | null;
  raw_path: string | null;
  included: number;
  locked: number;
  flip_x: number;
  duration_ms: number;
  image_id: number | null;
  synced_image_id: number | null;
  edited: number;
  created_at: string;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function readDoc(id: number): DocRow | undefined {
  return db.prepare("SELECT * FROM image_docs WHERE id = ?").get(id) as DocRow | undefined;
}

function readPreset(id: number): PresetRow | undefined {
  return db.prepare("SELECT * FROM image_presets WHERE id = ?").get(id) as PresetRow | undefined;
}

function readFrames(presetId: number): FrameRow[] {
  return db
    .prepare("SELECT * FROM image_preset_frames WHERE preset_id = ? ORDER BY idx ASC, id ASC")
    .all(presetId) as FrameRow[];
}

function fileVersion(p: string | null): string {
  if (!p) return "0";
  try {
    return String(Math.round(statSync(p).mtimeMs));
  } catch {
    return "0";
  }
}

function frameJson(presetId: number, f: FrameRow) {
  const outPath = resolveStoredPath(f.file_path);
  const rawPath = resolveStoredPath(f.raw_path);
  return {
    id: f.id,
    idx: f.idx,
    sx: f.sx,
    sy: f.sy,
    sw: f.sw,
    sh: f.sh,
    included: !!f.included,
    locked: !!f.locked,
    flipX: !!f.flip_x,
    durationMs: f.duration_ms || 0,
    imageId: f.image_id,
    edited: !!f.edited,
    url:
      outPath && existsSync(outPath)
        ? `/api/i2f/presets/${presetId}/frame/${f.idx}?v=${fileVersion(outPath)}`
        : null,
    rawUrl:
      rawPath && existsSync(rawPath)
        ? `/api/i2f/presets/${presetId}/raw/${f.idx}?v=${fileVersion(rawPath)}`
        : null,
  };
}

function presetDir(id: number): string {
  return resolve(FRAMES_ROOT, `imgpreset_${id}`);
}

function rawDir(id: number): string {
  return resolve(presetDir(id), "raw");
}

function outDir(id: number): string {
  return resolve(presetDir(id), "out");
}

function docSourceDir(id: number): string {
  return resolve(I2F_ROOT, `doc_${id}`);
}

async function purgeDir(dir: string): Promise<void> {
  if (!existsSync(dir)) return;
  // Windows 上缩略图/杀毒可能短暂占用目录里的某张图，直接递归删除并退避重试，
  // 比先 rename 整个目录更稳（rename 只要有一个文件被占用就会失败）。
  try {
    await removeDirWithRetry(dir, 20);
  } catch (e) {
    console.warn(`[i2f] purge failed: ${dir}`, (e as Error).message);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

/**
 * Windows 上刚写完的目录/图片可能被杀毒或浏览器缩略图短暂占用，
 * rename 会瞬时 EPERM/EBUSY。这里做短退避重试，避免整次切帧白跑。
 */
async function renameWithRetry(src: string, dst: string, tries = 8): Promise<void> {
  let last: unknown = null;
  for (let i = 0; i < tries; i++) {
    try {
      renameSync(src, dst);
      return;
    } catch (e) {
      last = e;
      const code = (e as NodeJS.ErrnoException).code || "";
      if (!["EPERM", "EBUSY", "EACCES"].includes(code)) throw e;
      await sleep(80 * (i + 1));
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

async function removeDirWithRetry(dir: string, tries = 8): Promise<void> {
  for (let i = 0; i < tries; i++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code || "";
      if (i === tries - 1 || !["EPERM", "EBUSY", "EACCES"].includes(code)) throw e;
      await sleep(80 * (i + 1));
    }
  }
}

async function replaceDirWithRetry(tmp: string, target: string): Promise<void> {
  if (existsSync(target)) {
    const trash = `${target}_old_${Date.now()}`;
    try {
      await renameWithRetry(target, trash);
      setTimeout(() => {
        void removeDirWithRetry(trash).catch(() => {});
      }, 300);
    } catch {
      // 旧目录移不走（文件被占用）时，只能等占用释放后清空它
      await removeDirWithRetry(target);
    }
  }
  await renameWithRetry(tmp, target);
}

// ============================================================
// 文档 / 预设摘要
// ============================================================
function docSummary(doc: DocRow) {
  const image = doc.image_id ? getImageMeta(doc.image_id) : undefined;
  const presetCount = (
    db.prepare("SELECT COUNT(*) c FROM image_presets WHERE doc_id = ?").get(doc.id) as { c: number }
  ).c;
  const firstPreset = db
    .prepare("SELECT id FROM image_presets WHERE doc_id = ? ORDER BY sort_order ASC, id ASC LIMIT 1")
    .get(doc.id) as { id: number } | undefined;
  const poster = firstPreset
    ? (db
        .prepare(
          "SELECT * FROM image_preset_frames WHERE preset_id = ? AND included = 1 ORDER BY idx ASC LIMIT 1"
        )
        .get(firstPreset.id) as FrameRow | undefined)
    : undefined;
  const source = resolveStoredPath(doc.source_path);
  return {
    id: doc.id,
    name: doc.name,
    imageId: doc.image_id,
    imageName: image?.name || "（源图已丢失）",
    width: image?.width || 0,
    height: image?.height || 0,
    thumbUrl: image ? `/api/images/${image.id}/thumb` : null,
    sourceUrl: source && existsSync(source) ? `/api/i2f/docs/${doc.id}/source?v=${fileVersion(source)}` : null,
    presetCount,
    poster: poster ? frameJson(firstPreset!.id, poster).url : null,
    filePath: doc.file_path,
    createdAt: doc.created_at,
    updatedAt: doc.updated_at,
    missingImage: !image || !source || !existsSync(source),
  };
}

function presetSummary(p: PresetRow) {
  const frames = readFrames(p.id);
  const first = frames.find((f) => f.included) || frames[0];
  return {
    id: p.id,
    docId: p.doc_id,
    name: p.name,
    status: p.status,
    statusText: p.status_text,
    progress: p.progress,
    error: p.error,
    frameCount: p.frame_count,
    keptCount: p.kept_count,
    srcWidth: p.src_width,
    srcHeight: p.src_height,
    cellWidth: p.cell_width,
    cellHeight: p.cell_height,
    outWidth: p.out_width,
    outHeight: p.out_height,
    box: { x: p.box_x, y: p.box_y, w: p.box_w, h: p.box_h },
    categoryId: p.category_id,
    params: parseParams(p.params),
    appliedParams: p.applied_params ? parseParams(p.applied_params) : null,
    posterUrl: first ? frameJson(p.id, first).url : null,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
  };
}

function writeDocFile(docId: number): string | null {
  const doc = readDoc(docId);
  if (!doc) return null;
  const presets = db
    .prepare("SELECT * FROM image_presets WHERE doc_id = ? ORDER BY sort_order ASC, id ASC")
    .all(docId) as PresetRow[];
  const payload = {
    format: "SliceLab.SpriteSheetToFrames",
    version: 1,
    id: doc.id,
    name: doc.name,
    note: doc.note || "",
    image: doc.image_id
      ? {
          id: doc.image_id,
          name: getImageMeta(doc.image_id)?.name || "",
        }
      : null,
    presets: presets.map((p) => ({
      id: p.id,
      name: p.name,
      params: parseParams(p.params),
      appliedParams: p.applied_params ? parseParams(p.applied_params) : null,
      frameCount: p.frame_count,
      keptCount: p.kept_count,
      outWidth: p.out_width,
      outHeight: p.out_height,
      status: p.status,
    })),
    savedAt: new Date().toISOString(),
  };
  const target = resolve(DOCS_DIR, `${safeFileName(doc.name)}__doc${doc.id}.i2f.json`);
  try {
    mkdirSync(DOCS_DIR, { recursive: true });
    writeFileSync(target, JSON.stringify(payload, null, 2), "utf8");
    const stored = toStoredPath(target);
    if (doc.file_path !== stored) {
      db.prepare("UPDATE image_docs SET file_path = ? WHERE id = ?").run(stored, doc.id);
    }
    return target;
  } catch (e) {
    console.error(`[i2f] save doc ${docId} failed:`, e);
    return null;
  }
}

function setProgress(presetId: number, text: string, percent: number) {
  db.prepare(
    "UPDATE image_presets SET status = 'running', status_text = ?, progress = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
  ).run(text, Math.max(0, Math.min(100, Math.round(percent))), presetId);
}

// ============================================================
// 源图：统一转成 8bit RGBA PNG
// ============================================================
function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolveP, reject) => {
    const p = spawn(ffmpegPath(), ["-hide_banner", "-y", ...args], { windowsHide: true });
    let err = "";
    p.stderr.on("data", (d) => (err += d.toString()));
    p.on("error", reject);
    p.on("close", (code) => {
      if (code === 0) resolveP();
      else reject(new Error(`图片解码失败：${err.split("\n").slice(-3).join(" ").slice(0, 240)}`));
    });
  });
}

async function ensureSourcePng(doc: DocRow): Promise<string> {
  const existing = resolveStoredPath(doc.source_path);
  if (existing && existsSync(existing)) {
    try {
      decodePNG(readFileSync(existing));
      return existing;
    } catch {
      /* 重新生成 */
    }
  }
  if (!doc.image_id) throw new Error("源图已丢失");
  const image = getImageData(doc.image_id);
  const src = image ? resolveStoredPath(image.file_path) : null;
  if (!image || !src || !existsSync(src)) throw new Error("素材库源图不存在");
  const dir = docSourceDir(doc.id);
  mkdirSync(dir, { recursive: true });
  const target = resolve(dir, "source.png");
  const ext = src.toLowerCase().split(".").pop() || "";
  if (ext === "png") {
    // 源图本来就是 PNG：能解码就直接复制，避免 ffmpeg 重新压缩 2048 图耗时
    try {
      decodePNG(readFileSync(src));
      copyFileSync(src, target);
      db.prepare("UPDATE image_docs SET source_path = ? WHERE id = ?").run(toStoredPath(target), doc.id);
      db.prepare("UPDATE image_docs SET updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(doc.id);
      return target;
    } catch {
      /* 不是标准 PNG，走 ffmpeg */
    }
  }
  await runFfmpeg(["-i", src, "-frames:v", "1", "-pix_fmt", "rgba", "-compression_level", "1", target]);
  decodePNG(readFileSync(target));
  db.prepare("UPDATE image_docs SET source_path = ? WHERE id = ?").run(toStoredPath(target), doc.id);
  db.prepare("UPDATE image_docs SET updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(doc.id);
  return target;
}

// ============================================================
// 切帧：网格 / 自动识别
// ============================================================
function gridRects(params: SheetParams, imgW: number, imgH: number): Rect[] {
  let cols = Math.max(0, Math.round(params.cols));
  let rows = Math.max(0, Math.round(params.rows));
  let fw = Math.max(0, Math.round(params.frameW));
  let fh = Math.max(0, Math.round(params.frameH));
  const margin = Math.max(0, Math.round(params.margin));
  const spacing = Math.max(0, Math.round(params.spacing));

  if (cols <= 0 && fw > 0) cols = Math.max(1, Math.floor((imgW - margin * 2 + spacing) / (fw + spacing)));
  if (rows <= 0 && fh > 0) rows = Math.max(1, Math.floor((imgH - margin * 2 + spacing) / (fh + spacing)));
  if (fw <= 0 && cols > 0) fw = Math.max(1, Math.floor((imgW - margin * 2 - spacing * (cols - 1)) / cols));
  if (fh <= 0 && rows > 0) fh = Math.max(1, Math.floor((imgH - margin * 2 - spacing * (rows - 1)) / rows));
  if (cols <= 0 || rows <= 0 || fw <= 0 || fh <= 0) return [];

  const out: Rect[] = [];
  if (params.order === "column") {
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        const x = margin + c * (fw + spacing);
        const y = margin + r * (fh + spacing);
        if (x + fw <= imgW && y + fh <= imgH) out.push({ x, y, w: fw, h: fh });
      }
    }
  } else {
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = margin + c * (fw + spacing);
        const y = margin + r * (fh + spacing);
        if (x + fw <= imgW && y + fh <= imgH) out.push({ x, y, w: fw, h: fh });
      }
    }
  }
  return out;
}

function runRanges(counts: Uint32Array, minGap: number, minLen: number): [number, number][] {
  const raw: [number, number][] = [];
  let s = -1;
  for (let i = 0; i < counts.length; i++) {
    if (counts[i] > 0) {
      if (s < 0) s = i;
    } else if (s >= 0) {
      raw.push([s, i - 1]);
      s = -1;
    }
  }
  if (s >= 0) raw.push([s, counts.length - 1]);
  const merged: [number, number][] = [];
  for (const r of raw) {
    const last = merged[merged.length - 1];
    if (last && r[0] - last[1] - 1 <= minGap) last[1] = r[1];
    else merged.push([r[0], r[1]]);
  }
  return merged.filter((r) => r[1] - r[0] + 1 >= minLen);
}

/** 自动识别：先按行投影找行带，再在每个行带里按列投影找单帧 */
export function detectRects(img: RGBAImage, params: SheetParams): Rect[] {
  const { data, width, height } = img;
  const total = width * height;
  let transparent = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 250) transparent++;
  const useAlpha = transparent > total * 0.005;

  const mask = new Uint8Array(total);
  if (useAlpha) {
    const th = Math.max(0, Math.min(255, params.alphaThreshold));
    for (let i = 0; i < total; i++) mask[i] = data[i * 4 + 3] > th ? 1 : 0;
  } else {
    const [br, bg, bb] = estimateBgColor(data, width, height);
    const tol = Math.max(10, Math.min(80, params.alphaThreshold * 3));
    for (let i = 0; i < total; i++) {
      const r = data[i * 4];
      const g = data[i * 4 + 1];
      const b = data[i * 4 + 2];
      const a = data[i * 4 + 3];
      const diff = Math.max(Math.abs(r - br), Math.abs(g - bg), Math.abs(b - bb));
      mask[i] = a > 8 && diff > tol ? 1 : 0;
    }
  }

  const gap = Math.max(0, Math.round(params.gap));
  const minArea = Math.max(16, Math.round(params.minArea));
  const rowCount = new Uint32Array(height);
  for (let y = 0; y < height; y++) {
    let c = 0;
    const off = y * width;
    for (let x = 0; x < width; x++) c += mask[off + x];
    rowCount[y] = c;
  }
  const bands = runRanges(rowCount, gap, 8);
  const rects: Rect[] = [];
  for (const [y0, y1] of bands) {
    const colCount = new Uint32Array(width);
    let area = 0;
    for (let y = y0; y <= y1; y++) {
      const off = y * width;
      for (let x = 0; x < width; x++) {
        if (mask[off + x]) {
          colCount[x]++;
          area++;
        }
      }
    }
    if (area < minArea) continue;
    const cols = runRanges(colCount, gap, 8);
    for (const [x0, x1] of cols) {
      let a = 0;
      for (let x = x0; x <= x1; x++) a += colCount[x];
      if (a >= minArea) rects.push({ x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 });
    }
  }
  return splitOutliers(rects);
}

/**
 * 自动识别兜底：整排角色贴在一起时，投影会得到一条「超宽帧」。
 * 用同图中位数尺寸把它等分成多帧，避免一张 3 合 1 的长条把所有帧的画布撑大。
 */
function splitOutliers(rects: Rect[]): Rect[] {
  if (rects.length < 3) return rects;
  const widths = rects.map((r) => r.w).sort((a, b) => a - b);
  const heights = rects.map((r) => r.h).sort((a, b) => a - b);
  const mw = widths[Math.floor(widths.length / 2)] || 1;
  const mh = heights[Math.floor(heights.length / 2)] || 1;
  const out: Rect[] = [];
  for (const r of rects) {
    const nx = r.w > mw * 1.9 ? Math.max(2, Math.round(r.w / mw)) : 1;
    const ny = r.h > mh * 1.9 ? Math.max(2, Math.round(r.h / mh)) : 1;
    if (nx === 1 && ny === 1) {
      out.push(r);
      continue;
    }
    const baseW = Math.floor(r.w / nx);
    const baseH = Math.floor(r.h / ny);
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        const x = r.x + ix * baseW;
        const y = r.y + iy * baseH;
        const w = ix === nx - 1 ? r.x + r.w - x : baseW;
        const h = iy === ny - 1 ? r.y + r.h - y : baseH;
        out.push({ x, y, w, h });
      }
    }
  }
  // 重新按行优先排序
  out.sort((a, b) => (Math.abs(a.y - b.y) > 8 ? a.y - b.y : a.x - b.x));
  return out;
}

function applyStartCount(rects: Rect[], params: SheetParams): Rect[] {
  const start = Math.max(0, Math.round(params.start));
  const count = Math.max(0, Math.round(params.count));
  const sliced = rects.slice(start, count > 0 ? start + count : undefined);
  return sliced;
}

function suggestGrid(rects: Rect[]) {
  if (!rects.length) return { cols: 0, rows: 0, frameW: 0, frameH: 0 };
  const widths = rects.map((r) => r.w).sort((a, b) => a - b);
  const heights = rects.map((r) => r.h).sort((a, b) => a - b);
  const median = (arr: number[]) => arr[Math.floor(arr.length / 2)] || 0;
  const rowsY = new Map<number, number>();
  for (const r of rects) rowsY.set(r.y, (rowsY.get(r.y) || 0) + 1);
  return {
    cols: Math.max(...rowsY.values()),
    rows: rowsY.size,
    frameW: median(widths),
    frameH: median(heights),
  };
}

// ============================================================
// 生成
// ============================================================
const running = new Set<number>();

async function runPreset(
  presetId: number,
  opts: { reuseFrames?: boolean; skipLocked?: boolean } = {}
): Promise<void> {
  if (running.has(presetId)) return;
  running.add(presetId);
  const preset = readPreset(presetId);
  try {
    if (!preset) throw new Error("预设不存在");
    const doc = readDoc(preset.doc_id);
    if (!doc) throw new Error("文件不存在");
    const sourcePath = await ensureSourcePng(doc);
    const source = decodePNG(readFileSync(sourcePath));
    const params = parseParams(preset.params);
    const srcW = source.width;
    const srcH = source.height;

    db.prepare(
      "UPDATE image_presets SET status = 'running', error = NULL, progress = 1, status_text = '准备切帧', updated_at = CURRENT_TIMESTAMP WHERE id = ?"
    ).run(presetId);

    let rawCells: { rect: Rect; img: RGBAImage }[] = [];
    let newRects: Rect[] = [];
    if (opts.reuseFrames) {
      const old = readFrames(presetId);
      if (!old.length) throw new Error("还没有可复用的帧，请先应用切帧");
      for (const f of old) {
        const rp = resolveStoredPath(f.raw_path);
        if (!rp || !existsSync(rp)) continue;
        rawCells.push({
          rect: { x: f.sx, y: f.sy, w: f.sw, h: f.sh },
          img: decodePNG(readFileSync(rp)),
        });
      }
      if (!rawCells.length) throw new Error("原帧文件缺失，请重新切帧");
    } else {
      const detected =
        params.mode === "auto" ? detectRects(source, params) : gridRects(params, srcW, srcH);
      newRects = applyStartCount(detected, params);
      if (!newRects.length) {
        throw new Error(
          params.mode === "auto"
            ? "没有识别到独立帧：试试降低「分隔阈值」或改用网格切分"
            : "网格没有切出任何帧：检查列数/行数/单帧尺寸是否超出图片"
        );
      }
      const cellW = Math.max(1, ...newRects.map((r) => r.w));
      const cellH = Math.max(1, ...newRects.map((r) => r.h));
      setProgress(presetId, `标准化 ${newRects.length} 个格子`, 6);
      for (let i = 0; i < newRects.length; i++) {
        const r = newRects[i];
        const cropped = cropImage(source, r.x, r.y, r.w, r.h);
        // 不同尺寸的自动识别框统一放到最大格子里，底部居中，保证动画不抖
        const normalized =
          cropped.width === cellW && cropped.height === cellH
            ? cropped
            : placeOnCanvas(cropped, cellW, cellH, "center", "bottom");
        rawCells.push({ rect: r, img: normalized });
        if (i % 4 === 0) {
          setProgress(presetId, `标准化 ${i + 1}/${newRects.length}`, 6 + (i / newRects.length) * 10);
          await new Promise((r2) => setImmediate(r2));
        }
      }
    }

    const cellW = Math.max(1, ...rawCells.map((c) => c.img.width));
    const cellH = Math.max(1, ...rawCells.map((c) => c.img.height));
    const pad = Math.max(0, Math.round(params.padding));

    // 第一遍：抠图 + 包围盒
    const matted: RGBAImage[] = [];
    const boxes: (FrameBBox | null)[] = [];
    for (let i = 0; i < rawCells.length; i++) {
      const raw = rawCells[i].img;
      const res = params.matteEnabled
        ? matteFrame(raw.data, raw.width, raw.height, params.matte)
        : { rgba: raw.data, width: raw.width, height: raw.height };
      const img: RGBAImage = { data: res.rgba, width: res.width, height: res.height };
      matted.push(img);
      boxes.push(bboxOf(img));
      if (i % 3 === 0 || i === rawCells.length - 1) {
        setProgress(presetId, `抠图 ${i + 1}/${rawCells.length}`, 16 + ((i + 1) / rawCells.length) * 48);
        await new Promise((r) => setImmediate(r));
      }
    }

    // 输出几何
    let box: FrameBBox = { x: 0, y: 0, w: cellW, h: cellH };
    let outW = params.outWidth > 0 ? Math.round(params.outWidth) : 0;
    let outH = params.outHeight > 0 ? Math.round(params.outHeight) : 0;
    let perFrameBoxes: (FrameBBox | null)[] = [];
    if (params.cropMode === "union") {
      const valid = boxes.filter((b): b is FrameBBox => !!b);
      const u = unionBBox(valid, cellW, cellH, pad);
      box = u;
      if (!outW) outW = u.w;
      if (!outH) outH = u.h;
    } else if (params.cropMode === "perFrame") {
      perFrameBoxes = boxes.map((b) =>
        b
          ? {
              x: Math.max(0, b.x - pad),
              y: Math.max(0, b.y - pad),
              w: Math.min(cellW - Math.max(0, b.x - pad), b.w + pad * 2),
              h: Math.min(cellH - Math.max(0, b.y - pad), b.h + pad * 2),
            }
          : null
      );
      const valid = perFrameBoxes.filter((b): b is FrameBBox => !!b);
      const maxW = Math.max(1, ...valid.map((b) => b.w));
      const maxH = Math.max(1, ...valid.map((b) => b.h));
      box = { x: 0, y: 0, w: maxW, h: maxH };
      if (!outW) outW = maxW;
      if (!outH) outH = maxH;
    } else {
      if (!outW) outW = cellW + pad * 2;
      if (!outH) outH = cellH + pad * 2;
    }
    outW = Math.max(1, Math.round(outW));
    outH = Math.max(1, Math.round(outH));

    // 原子换目录
    const raw = rawDir(presetId);
    const out = outDir(presetId);
    const tmpRaw = resolve(presetDir(presetId), `raw_new_${Date.now()}`);
    const tmpOut = resolve(presetDir(presetId), `out_new_${Date.now()}`);
    rmSync(tmpRaw, { recursive: true, force: true });
    rmSync(tmpOut, { recursive: true, force: true });
    mkdirSync(tmpRaw, { recursive: true });
    mkdirSync(tmpOut, { recursive: true });

    const oldFrames = readFrames(presetId);
    const oldByIndex = new Map<number, FrameRow>();
    for (const f of oldFrames) oldByIndex.set(f.idx, f);

    // 第二遍：写原帧 + 合成成品
    const times: number[] = [];
    for (let i = 0; i < rawCells.length; i++) {
      const prev = oldByIndex.get(i);
      const rawName = `${String(i + 1).padStart(4, "0")}.png`;
      const rawTarget = resolve(tmpRaw, rawName);
      writeFileSync(rawTarget, encodePNG(rawCells[i].img.data, rawCells[i].img.width, rawCells[i].img.height));
      times.push(+(i / Math.max(1, params.fps)).toFixed(4));

      if (opts.skipLocked && prev?.locked) {
        // 锁定帧：沿用旧成品文件
        const oldPath = resolveStoredPath(prev.file_path);
        if (oldPath && existsSync(oldPath)) {
          copyFileSync(oldPath, resolve(tmpOut, rawName));
        } else {
          const img = matted[i];
          const fallback0 = fitInto(img, outW, outH, params.fit, params.alignY);
          const fallback = prev?.flip_x ? flipImageX(fallback0) : fallback0;
          writeFileSync(resolve(tmpOut, rawName), encodePNG(fallback.data, fallback.width, fallback.height));
        }
      } else {
        const img = matted[i];
        const useBox =
          params.cropMode === "union"
            ? box
            : params.cropMode === "perFrame"
            ? perFrameBoxes[i] ?? { x: 0, y: 0, w: cellW, h: cellH }
            : { x: 0, y: 0, w: cellW, h: cellH };
        const cropped0 = cropImage(img, useBox.x, useBox.y, Math.max(1, useBox.w), Math.max(1, useBox.h));
        const cropped = prev?.flip_x ? flipImageX(cropped0) : cropped0;
        let placed: RGBAImage;
        if (params.cropMode === "cell") {
          const padded = placeOnCanvas(cropped, cellW + pad * 2, cellH + pad * 2, "center", "center");
          placed =
            outW === cellW + pad * 2 && outH === cellH + pad * 2
              ? padded
              : fitInto(padded, outW, outH, params.fit, params.alignY);
        } else if (params.cropMode === "perFrame") {
          placed =
            cropped.width === outW && cropped.height === outH
              ? cropped
              : placeOnCanvas(cropped, outW, outH, "center", params.alignY);
          if (cropped.width > outW || cropped.height > outH) {
            placed = fitInto(cropped, outW, outH, "contain", params.alignY);
          }
        } else {
          placed =
            cropped.width === outW && cropped.height === outH
              ? cropped
              : fitInto(cropped, outW, outH, params.fit, params.alignY);
        }
        writeFileSync(resolve(tmpOut, rawName), encodePNG(placed.data, placed.width, placed.height));
      }
      if (i % 3 === 0 || i === rawCells.length - 1) {
        setProgress(presetId, `合成 ${i + 1}/${rawCells.length}`, 66 + ((i + 1) / rawCells.length) * 32);
        await new Promise((r) => setImmediate(r));
      }
    }

    // 换目录（Windows 上文件可能被杀毒/预览短暂占用，内部带重试）
    await replaceDirWithRetry(tmpRaw, raw);
    await replaceDirWithRetry(tmpOut, out);

    // 落库
    const preserveIds =
      !!opts.reuseFrames &&
      oldFrames.length === rawCells.length &&
      rawCells.every((_, i) => oldByIndex.has(i));
    const tx = db.transaction(() => {
      if (!preserveIds) db.prepare("DELETE FROM image_preset_frames WHERE preset_id = ?").run(presetId);
      const ins = db.prepare(
        `INSERT INTO image_preset_frames
         (preset_id, idx, sx, sy, sw, sh, file_path, raw_path, included, locked, flip_x, duration_ms, image_id, synced_image_id, edited)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const upd = db.prepare(
        `UPDATE image_preset_frames SET idx = ?, sx = ?, sy = ?, sw = ?, sh = ?,
         file_path = ?, raw_path = ?, included = ?, locked = ?, flip_x = ?, duration_ms = ?,
         image_id = ?, synced_image_id = ?, edited = ?
         WHERE id = ?`
      );
      for (let i = 0; i < rawCells.length; i++) {
        const prev = oldByIndex.get(i);
        const rect = rawCells[i].rect;
        const rawName = `${String(i + 1).padStart(4, "0")}.png`;
        const values = [
          i,
          rect.x,
          rect.y,
          rect.w,
          rect.h,
          toStoredPath(resolve(out, rawName)),
          toStoredPath(resolve(raw, rawName)),
          prev ? prev.included : 1,
          prev ? prev.locked : 0,
          prev ? prev.flip_x : 0,
          prev ? prev.duration_ms : 0,
          prev ? prev.image_id : null,
          prev ? prev.synced_image_id : null,
          prev ? prev.edited : 0,
        ] as const;
        if (preserveIds && prev) upd.run(...values, prev.id);
        else ins.run(presetId, ...values);
      }
      const kept = (
        db
          .prepare("SELECT COUNT(*) c FROM image_preset_frames WHERE preset_id = ? AND included = 1")
          .get(presetId) as { c: number }
      ).c;
      db.prepare(
        `UPDATE image_presets SET status = 'ready', error = NULL, progress = 100, status_text = '完成',
         applied_params = ?, src_width = ?, src_height = ?, cell_width = ?, cell_height = ?,
         out_width = ?, out_height = ?, box_x = ?, box_y = ?, box_w = ?, box_h = ?,
         frame_count = ?, kept_count = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
      ).run(
        preset.params,
        srcW,
        srcH,
        cellW,
        cellH,
        outW,
        outH,
        box.x,
        box.y,
        box.w,
        box.h,
        rawCells.length,
        kept,
        presetId
      );
    });
    tx();
    writeDocFile(preset.doc_id);
  } catch (e) {
    const msg = ((e as Error).message || String(e)).slice(0, 500);
    db.prepare(
      "UPDATE image_presets SET status = 'error', error = ?, status_text = ?, progress = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
    ).run(msg, `失败：${msg}`, presetId);
    throw e;
  } finally {
    running.delete(presetId);
  }
}

// ============================================================
// 单帧渲染 / 预览
// ============================================================
function composeFrame(
  p: PresetRow,
  raw: RGBAImage,
  params: SheetParams,
  opts: { keepGeometry?: boolean } = {}
): RGBAImage {
  const res = params.matteEnabled
    ? matteFrame(raw.data, raw.width, raw.height, params.matte)
    : { rgba: raw.data, width: raw.width, height: raw.height };
  const matted: RGBAImage = { data: res.rgba, width: res.width, height: res.height };
  const box = opts.keepGeometry !== false
    ? params.cropMode === "union"
      ? { x: p.box_x, y: p.box_y, w: p.box_w, h: p.box_h }
      : params.cropMode === "perFrame"
      ? bboxOf(matted) ?? { x: 0, y: 0, w: matted.width, h: matted.height }
      : { x: 0, y: 0, w: matted.width, h: matted.height }
    : params.cropMode === "union"
    ? unionBBox([bboxOf(matted)].filter((b): b is FrameBBox => !!b), matted.width, matted.height, params.padding)
    : bboxOf(matted) ?? { x: 0, y: 0, w: matted.width, h: matted.height };

  const cropped = cropImage(matted, box.x, box.y, Math.max(1, box.w), Math.max(1, box.h));
  const cellW = p.cell_width || matted.width;
  const cellH = p.cell_height || matted.height;
  const pad = Math.max(0, Math.round(params.padding));
  const outW = p.out_width || (params.cropMode === "cell" ? cellW + pad * 2 : cropped.width);
  const outH = p.out_height || (params.cropMode === "cell" ? cellH + pad * 2 : cropped.height);

  if (params.cropMode === "cell") {
    const padded = placeOnCanvas(cropped, cellW + pad * 2, cellH + pad * 2, "center", "center");
    return outW === cellW + pad * 2 && outH === cellH + pad * 2
      ? padded
      : fitInto(padded, outW, outH, params.fit, params.alignY);
  }
  if (params.cropMode === "perFrame") {
    if (cropped.width > outW || cropped.height > outH) {
      return fitInto(cropped, outW, outH, "contain", params.alignY);
    }
    return placeOnCanvas(cropped, outW, outH, "center", params.alignY);
  }
  return cropped.width === outW && cropped.height === outH
    ? cropped
    : fitInto(cropped, outW, outH, params.fit, params.alignY);
}

function flipStoredFrame(p: PresetRow, f: FrameRow): boolean {
  const target =
    resolveStoredPath(f.file_path) || resolve(outDir(p.id), `${String(f.idx + 1).padStart(4, "0")}.png`);
  if (!existsSync(target)) return false;
  const img = decodePNG(readFileSync(target));
  const flipped = flipImageX(img);
  writeFileSync(target, encodePNG(flipped.data, flipped.width, flipped.height));
  return true;
}

function renderSingleFrame(
  p: PresetRow,
  frame: FrameRow,
  paramsOverride?: SheetParams
): boolean {
  const rawPath = resolveStoredPath(frame.raw_path);
  if (!rawPath || !existsSync(rawPath)) return false;
  const params = paramsOverride || parseParams(p.params);
  const raw = decodePNG(readFileSync(rawPath));
  const composed = composeFrame(p, raw, params, { keepGeometry: true });
  const placed = frame.flip_x ? flipImageX(composed) : composed;
  const target =
    resolveStoredPath(frame.file_path) || resolve(outDir(p.id), `${String(frame.idx + 1).padStart(4, "0")}.png`);
  writeFileSync(target, encodePNG(placed.data, placed.width, placed.height));
  db.prepare("UPDATE image_preset_frames SET edited = 0, image_id = NULL WHERE id = ?").run(frame.id);
  return true;
}

function previewFromImage(img: RGBAImage, params: SheetParams, rect?: Rect): RGBAImage {
  const cropped = rect
    ? cropImage(img, rect.x, rect.y, Math.max(1, rect.w), Math.max(1, rect.h))
    : img;
  const res = params.matteEnabled
    ? matteFrame(cropped.data, cropped.width, cropped.height, params.matte)
    : { rgba: cropped.data, width: cropped.width, height: cropped.height };
  const matted: RGBAImage = { data: res.rgba, width: res.width, height: res.height };
  const box = bboxOf(matted);
  const trimmed = box
    ? cropImage(matted, box.x, box.y, Math.max(1, box.w), Math.max(1, box.h))
    : matted;
  const max = 760;
  if (trimmed.width <= max && trimmed.height <= max) return trimmed;
  const s = Math.min(max / trimmed.width, max / trimmed.height);
  return resizeForPreview(trimmed, Math.max(1, Math.round(trimmed.width * s)), Math.max(1, Math.round(trimmed.height * s)));
}

function resizeForPreview(img: RGBAImage, w: number, h: number): RGBAImage {
  const out = Buffer.alloc(w * h * 4, 0);
  const sx = img.width / w;
  const sy = img.height / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.min(img.height - 1, Math.floor(y * sy));
    for (let x = 0; x < w; x++) {
      const x0 = Math.min(img.width - 1, Math.floor(x * sx));
      const si = (y0 * img.width + x0) * 4;
      const di = (y * w + x) * 4;
      out[di] = img.data[si];
      out[di + 1] = img.data[si + 1];
      out[di + 2] = img.data[si + 2];
      out[di + 3] = img.data[si + 3];
    }
  }
  return { data: out, width: w, height: h };
}

// ============================================================
// 素材库同步
// ============================================================
function ensureCategoryPath(parts: string[]): number {
  let parent: number | null = null;
  for (const raw of parts) {
    const name = String(raw || "").trim() || "未命名";
    const cats = listCategories();
    let node = cats.find((c) => (c.parent_id ?? null) === parent && c.name === name);
    if (!node) node = createCategory(name, parent);
    parent = node.id;
  }
  return parent as number;
}

function syncToLibrary(p: PresetRow) {
  const doc = readDoc(p.doc_id);
  const categoryId = ensureCategoryPath(["图片帧动画", doc?.name || "未命名图片", p.name]);
  const params = parseParams(p.params);
  const safe = safeFileName(p.name);
  const imageIds: number[] = [];
  const frames = readFrames(p.id).filter((f) => f.included);
  const updImage = db.prepare("UPDATE image_preset_frames SET synced_image_id = ? WHERE id = ?");
  frames.forEach((f, i) => {
    const fp = resolveStoredPath(f.file_path);
    if (!fp || !existsSync(fp)) return;
    const buf = readFileSync(fp);
    const png = decodePNG(buf);
    const name = `${safe}_${String(i + 1).padStart(3, "0")}.png`;
    const meta = {
      kind: "sprite-frame",
      docId: p.doc_id,
      docName: doc?.name,
      presetId: p.id,
      presetName: p.name,
      frameIndex: i,
      sourceRect: { x: f.sx, y: f.sy, w: f.sw, h: f.sh },
      fps: params.fps,
      durationMs: f.duration_ms || 0,
      flipX: !!f.flip_x,
    };
    if (f.synced_image_id && getImageData(f.synced_image_id)) {
      updateImageData(f.synced_image_id, { data: buf, width: png.width, height: png.height });
      db.prepare("UPDATE images SET metadata = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(
        JSON.stringify(meta),
        f.synced_image_id
      );
      imageIds.push(f.synced_image_id);
    } else {
      const id = createImage({
        name,
        category_id: categoryId,
        width: png.width,
        height: png.height,
        pixel_count: png.width * png.height,
        data: buf,
        source_file: `${doc?.name || "图片"} · ${p.name}#${i + 1}`,
        metadata: meta,
      });
      updImage.run(id, f.id);
      imageIds.push(id);
    }
  });
  db.prepare(
    "UPDATE image_presets SET category_id = ?, status = 'synced', updated_at = CURRENT_TIMESTAMP WHERE id = ?"
  ).run(categoryId, p.id);
  return { categoryId, imageIds };
}

// ============================================================
// 导出
// ============================================================
function contentDisposition(name: string, ext: string): string {
  const ascii = (name + ext).replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name + ext)}`;
}

function includedFramePaths(p: PresetRow): { path: string; idx: number; durationMs: number }[] {
  return readFrames(p.id)
    .filter((f) => f.included)
    .map((f) => ({
      path: resolveStoredPath(f.file_path) || "",
      idx: f.idx,
      durationMs: f.duration_ms || 0,
    }))
    .filter((f) => f.path && existsSync(f.path));
}

async function renderGif(
  p: PresetRow,
  frames: { path: string; idx: number; durationMs: number }[],
  fps: number
): Promise<string> {
  const listPath = resolve(presetDir(p.id), "gif_concat.txt");
  const base = 1 / Math.max(1, Math.min(60, fps));
  const lines = ["ffconcat version 1.0"];
  for (const f of frames) {
    const fp = f.path.split("\\").join("/").replace(/'/g, "'\\''");
    const dur = Math.max(0.02, Math.min(10, f.durationMs > 0 ? f.durationMs / 1000 : base));
    lines.push(`file '${fp}'`);
    lines.push(`duration ${dur.toFixed(5)}`);
  }
  const last = frames[frames.length - 1].path.split("\\").join("/").replace(/'/g, "'\\''");
  lines.push(`file '${last}'`);
  writeFileSync(listPath, lines.join("\n"), "utf8");
  const gifPath = resolve(presetDir(p.id), `${safeFileName(p.name)}.gif`);
  await encodeGifFromList(listPath, gifPath, fps, frames.length, { variable: true });
  return gifPath;
}

async function buildZip(p: PresetRow): Promise<Buffer> {
  const frames = includedFramePaths(p);
  if (!frames.length) throw new Error("没有启用的帧");
  const params = parseParams(p.params);
  const fps = Math.max(1, Math.min(60, params.fps));
  const zip = new JSZip();
  const first = decodePNG(readFileSync(frames[0].path));
  const fw = first.width;
  const fh = first.height;
  const frameMs = (f: { durationMs: number }) => (f.durationMs > 0 ? f.durationMs : 1000 / fps);
  const totalMs = frames.reduce((s, f) => s + frameMs(f), 0);
  const effectiveFps = totalMs > 0 ? +(frames.length / (totalMs / 1000)).toFixed(3) : fps;
  const folder = zip.folder("frames")!;
  frames.forEach((f, i) => {
    folder.file(`frame_${String(i).padStart(3, "0")}.png`, readFileSync(f.path));
  });
  const imgs = frames.map((f) => decodePNG(readFileSync(f.path)));
  const layout = layoutSheet(frames.length, fw, fh, 4096);
  zip.file("spritesheet.png", buildSheet(imgs, layout));
  zip.file("spritesheet.plist", buildPlist("spritesheet.png", layout, frames.length));
  zip.file(
    "anim.json",
    JSON.stringify(
      {
        name: p.name,
        frameCount: frames.length,
        frameWidth: fw,
        frameHeight: fh,
        fps: effectiveFps,
        loop: true,
        pivot: { x: 0.5, y: 1 },
        frameDurations: frames.map((f) => frameMs(f)),
        source: {
          docId: p.doc_id,
          presetId: p.id,
          sheet: { width: p.src_width, height: p.src_height },
          cropMode: params.cropMode,
          cell: { width: p.cell_width, height: p.cell_height },
          box: { x: p.box_x, y: p.box_y, w: p.box_w, h: p.box_h },
        },
        frames: frames.map((f, i) => ({
          index: i,
          file: `frames/frame_${String(i).padStart(3, "0")}.png`,
          durationMs: frameMs(f),
          sourceRect: (() => {
            const row = readFrames(p.id).find((x) => x.idx === f.idx);
            return row ? { x: row.sx, y: row.sy, w: row.sw, h: row.sh } : null;
          })(),
        })),
      },
      null,
      2
    )
  );
  zip.file("godot_spriteframes.tres", buildGodotTres(safeFileName(p.name), frames.length, effectiveFps, true));
  zip.file("README.txt", `SliceLab 图片转帧 · 导出说明
================================

frames/                 逐帧 PNG（统一尺寸、透明背景）
spritesheet.png         重新拼好的网格精灵表
spritesheet.plist       Cocos2d 帧矩形
anim.json               帧数 / 单帧尺寸 / FPS / 单帧时长 / 源图切割信息
godot_spriteframes.tres Godot 4 SpriteFrames 资源

提示：所有帧尺寸一致、底部对齐，直接导入引擎播放不会抖。
`);
  const gif = await renderGif(p, frames, fps);
  zip.file("preview.gif", readFileSync(gif));
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
}

// ============================================================
// 路由
// ============================================================
export function mountImageSystem(app: Express) {
  // ---- 文件 ----
  app.get("/api/i2f/docs", (_req, res) => {
    const docs = db
      .prepare("SELECT * FROM image_docs ORDER BY updated_at DESC, id DESC")
      .all() as DocRow[];
    res.json(docs.map(docSummary));
  });

  app.post("/api/i2f/docs", async (req, res) => {
    try {
      const { imageId, name } = req.body as { imageId?: number; name?: string };
      const img = Number(imageId);
      const meta = getImageMeta(img);
      if (!img || !meta) return res.status(400).json({ error: "请选择素材库图片" });
      const docName = (name || meta.name || "雪碧图").replace(/\.[^.]+$/, "");
      const id = Number(
        db.prepare("INSERT INTO image_docs (name, image_id) VALUES (?, ?)").run(docName, img).lastInsertRowid
      );
      const doc = readDoc(id)!;
      // 先落源图，后续切帧都基于这份统一 PNG
      await ensureSourcePng(doc);
      const params = defaultSheetParams();
      const presetId = Number(
        db
          .prepare("INSERT INTO image_presets (doc_id, name, params, sort_order) VALUES (?, ?, ?, 1)")
          .run(id, "帧动画 1", JSON.stringify(params)).lastInsertRowid
      );
      writeDocFile(id);
      res.json({ doc: { ...docSummary(readDoc(id)!), presets: [presetSummary(readPreset(presetId)!)] } });
      setTimeout(() => {
        runPreset(presetId, { reuseFrames: false }).catch((e) => console.error("[i2f] first run:", e.message));
      }, 10);
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  app.get("/api/i2f/docs/:id", (req, res) => {
    const doc = readDoc(Number(req.params.id));
    if (!doc) return res.status(404).json({ error: "文件不存在" });
    const presets = db
      .prepare("SELECT * FROM image_presets WHERE doc_id = ? ORDER BY sort_order ASC, id ASC")
      .all(doc.id) as PresetRow[];
    res.json({ ...docSummary(doc), presets: presets.map(presetSummary) });
  });

  app.put("/api/i2f/docs/:id", (req, res) => {
    const doc = readDoc(Number(req.params.id));
    if (!doc) return res.status(404).json({ error: "文件不存在" });
    const body = req.body as { name?: string; note?: string };
    if (body.name !== undefined) {
      const name = body.name.trim();
      if (!name) return res.status(400).json({ error: "文件名不能为空" });
      db.prepare("UPDATE image_docs SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(name, doc.id);
    }
    if (body.note !== undefined) {
      db.prepare("UPDATE image_docs SET note = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(body.note, doc.id);
    }
    writeDocFile(doc.id);
    res.json(docSummary(readDoc(doc.id)!));
  });

  app.delete("/api/i2f/docs/:id", async (req, res) => {
    const doc = readDoc(Number(req.params.id));
    if (!doc) return res.status(404).json({ error: "文件不存在" });
    const presets = db.prepare("SELECT id FROM image_presets WHERE doc_id = ?").all(doc.id) as { id: number }[];
    for (const p of presets) await purgeDir(presetDir(p.id));
    await purgeDir(docSourceDir(doc.id));
    const docFile = resolveStoredPath(doc.file_path);
    if (docFile) {
      try {
        rmSync(docFile, { force: true });
      } catch (e) {
        console.warn("[i2f] remove doc file failed:", (e as Error).message);
      }
    }
    db.prepare("DELETE FROM image_docs WHERE id = ?").run(doc.id);
    res.json({ ok: true });
  });

  app.get("/api/i2f/docs/:id/file", (req, res) => {
    const doc = readDoc(Number(req.params.id));
    if (!doc) return res.status(404).end();
    const fp = resolveStoredPath(doc.file_path);
    if (!fp || !existsSync(fp)) return res.status(404).end();
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Disposition", contentDisposition(doc.name, ".i2f.json"));
    res.end(readFileSync(fp));
  });

  app.get("/api/i2f/docs/:id/source", (req, res) => {
    const doc = readDoc(Number(req.params.id));
    if (!doc) return res.status(404).end();
    const fp = resolveStoredPath(doc.source_path);
    if (!fp || !existsSync(fp)) return res.status(404).end();
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "no-store");
    res.end(readFileSync(fp));
  });

  // ---- 预设 ----
  app.post("/api/i2f/docs/:id/presets", (req, res) => {
    try {
      const doc = readDoc(Number(req.params.id));
      if (!doc) return res.status(404).json({ error: "文件不存在" });
      const body = req.body as { name?: string; params?: Partial<SheetParams> };
      const count = (
        db.prepare("SELECT COUNT(*) c FROM image_presets WHERE doc_id = ?").get(doc.id) as { c: number }
      ).c;
      const params: SheetParams = {
        ...defaultSheetParams(),
        ...(body.params || {}),
        matte: { ...DEFAULT_MATTE, ...(body.params?.matte || {}) },
      };
      const name = String(body.name || `帧动画 ${count + 1}`).trim() || `帧动画 ${count + 1}`;
      const id = Number(
        db
          .prepare("INSERT INTO image_presets (doc_id, name, params, sort_order) VALUES (?, ?, ?, ?)")
          .run(doc.id, name, JSON.stringify(params), count + 1).lastInsertRowid
      );
      writeDocFile(doc.id);
      res.json(presetSummary(readPreset(id)!));
      setTimeout(() => {
        runPreset(id, { reuseFrames: false }).catch((e) => console.error("[i2f] run:", e.message));
      }, 10);
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  app.get("/api/i2f/presets/:id", (req, res) => {
    const p = readPreset(Number(req.params.id));
    if (!p) return res.status(404).json({ error: "预设不存在" });
    res.json({ ...presetSummary(p), frames: readFrames(p.id).map((f) => frameJson(p.id, f)) });
  });

  app.put("/api/i2f/presets/:id", (req, res) => {
    try {
      const p = readPreset(Number(req.params.id));
      if (!p) return res.status(404).json({ error: "预设不存在" });
      const body = req.body as {
        name?: string;
        params?: Partial<SheetParams>;
        regenerate?: boolean;
        reuseFrames?: boolean;
        skipLocked?: boolean;
      };
      if (body.name !== undefined) {
        const name = body.name.trim();
        if (!name) return res.status(400).json({ error: "预设名不能为空" });
        db.prepare("UPDATE image_presets SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(name, p.id);
      }
      if (body.params) {
        const merged: SheetParams = {
          ...parseParams(p.params),
          ...body.params,
          matte: { ...DEFAULT_MATTE, ...(body.params.matte || {}) },
        };
        db.prepare("UPDATE image_presets SET params = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(
          JSON.stringify(merged),
          p.id
        );
      }
      writeDocFile(p.doc_id);
      if (body.regenerate) {
        setTimeout(() => {
          runPreset(p.id, {
            reuseFrames: !!body.reuseFrames,
            skipLocked: !!body.skipLocked,
          }).catch((e) => console.error("[i2f] regenerate:", e.message));
        }, 10);
      }
      res.json(presetSummary(readPreset(p.id)!));
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  app.delete("/api/i2f/presets/:id", async (req, res) => {
    const p = readPreset(Number(req.params.id));
    if (!p) return res.status(404).json({ error: "预设不存在" });
    await purgeDir(presetDir(p.id));
    db.prepare("DELETE FROM image_presets WHERE id = ?").run(p.id);
    writeDocFile(p.doc_id);
    res.json({ ok: true });
  });

  app.post("/api/i2f/presets/:id/duplicate", (req, res) => {
    const p = readPreset(Number(req.params.id));
    if (!p) return res.status(404).json({ error: "预设不存在" });
    const count = (
      db.prepare("SELECT COUNT(*) c FROM image_presets WHERE doc_id = ?").get(p.doc_id) as { c: number }
    ).c;
    const name = String((req.body as { name?: string }).name || `${p.name} 副本`);
    const id = Number(
      db
        .prepare("INSERT INTO image_presets (doc_id, name, params, sort_order) VALUES (?, ?, ?, ?)")
        .run(p.doc_id, name, p.params, count + 1).lastInsertRowid
    );
    writeDocFile(p.doc_id);
    res.json(presetSummary(readPreset(id)!));
  });

  // ---- 识别预览（不写库） ----
  app.post("/api/i2f/presets/:id/detect", async (req, res) => {
    try {
      const p = readPreset(Number(req.params.id));
      if (!p) return res.status(404).json({ error: "预设不存在" });
      const doc = readDoc(p.doc_id);
      if (!doc) return res.status(404).json({ error: "文件不存在" });
      const params: SheetParams = {
        ...parseParams(p.params),
        ...(req.body as { params?: Partial<SheetParams> }).params,
      };
      const sourcePath = await ensureSourcePng(doc);
      const img = decodePNG(readFileSync(sourcePath));
      const all =
        params.mode === "auto" ? detectRects(img, params) : gridRects(params, img.width, img.height);
      const rects = applyStartCount(all, params);
      res.json({
        width: img.width,
        height: img.height,
        rects,
        total: all.length,
        suggestion: suggestGrid(rects.length ? rects : all),
      });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  // ---- 抠图预览 ----
  app.post("/api/i2f/presets/:id/preview", async (req, res) => {
    try {
      const p = readPreset(Number(req.params.id));
      if (!p) return res.status(404).end();
      const body = req.body as {
        params?: Partial<SheetParams>;
        frameId?: number;
        rect?: Rect;
      };
      const params: SheetParams = {
        ...parseParams(p.params),
        ...(body.params || {}),
        matte: { ...DEFAULT_MATTE, ...(body.params?.matte || {}) },
      };
      let img: RGBAImage | null = null;
      let rect: Rect | undefined = body.rect;
      if (body.frameId) {
        const f = readFrames(p.id).find((x) => x.id === Number(body.frameId));
        const rp = f ? resolveStoredPath(f.raw_path) : null;
        if (rp && existsSync(rp)) {
          img = decodePNG(readFileSync(rp));
          rect = undefined;
        }
      }
      if (!img) {
        const doc = readDoc(p.doc_id);
        if (!doc) return res.status(404).end();
        const sourcePath = await ensureSourcePng(doc);
        img = decodePNG(readFileSync(sourcePath));
      }
      const out = previewFromImage(img, params, rect);
      const buf = encodePNGFast(out.data, out.width, out.height);
      res.setHeader("Content-Type", "image/png");
      res.setHeader("Cache-Control", "no-store");
      res.end(buf);
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  // ---- 帧批量操作 ----
  app.patch("/api/i2f/presets/:id/frames", (req, res) => {
    try {
      const p = readPreset(Number(req.params.id));
      if (!p) return res.status(404).json({ error: "预设不存在" });
      const body = req.body as {
        frameIds?: number[];
        action?: string;
        included?: boolean;
        imageId?: number;
        order?: number[];
        flipX?: boolean;
        durationMs?: number;
      };
      const ids = Array.isArray(body.frameIds) ? body.frameIds.map(Number).filter(Number.isInteger) : [];
      const action = body.action || "include";
      const frames = readFrames(p.id);
      const setIncluded = db.prepare("UPDATE image_preset_frames SET included = ? WHERE id = ?");
      const setLocked = db.prepare("UPDATE image_preset_frames SET locked = ? WHERE id = ?");
      const tx = db.transaction(() => {
        if (action === "keepOnly") {
          db.prepare("UPDATE image_preset_frames SET included = 0 WHERE preset_id = ?").run(p.id);
          for (const id of ids) setIncluded.run(1, id);
        } else if (action === "invert") {
          db.prepare(
            "UPDATE image_preset_frames SET included = CASE included WHEN 1 THEN 0 ELSE 1 END WHERE preset_id = ?"
          ).run(p.id);
        } else if (action === "all") {
          db.prepare("UPDATE image_preset_frames SET included = 1 WHERE preset_id = ?").run(p.id);
        } else if (action === "include") {
          for (const id of ids) setIncluded.run(1, id);
        } else if (action === "exclude") {
          for (const id of ids) setIncluded.run(0, id);
        } else if (action === "toggle") {
          for (const id of ids) {
            const f = frames.find((x) => x.id === id);
            if (f) setIncluded.run(f.included ? 0 : 1, id);
          }
        } else if (action === "lock" || action === "unlock" || action === "toggleLock") {
          for (const id of ids) {
            const f = frames.find((x) => x.id === id);
            if (!f) continue;
            setLocked.run(action === "lock" ? 1 : action === "unlock" ? 0 : f.locked ? 0 : 1, id);
          }
        } else if (action === "update" || action === "flip") {
          for (const id of ids) {
            const f = frames.find((x) => x.id === id);
            if (!f) continue;
            if (action === "flip" || (typeof body.flipX === "boolean" && body.flipX !== !!f.flip_x)) {
              const next = action === "flip" ? (f.flip_x ? 0 : 1) : body.flipX ? 1 : 0;
              if (next !== f.flip_x) flipStoredFrame(p, f);
              db.prepare("UPDATE image_preset_frames SET flip_x = ? WHERE id = ?").run(next, id);
            }
            if (action === "update" && typeof body.durationMs === "number" && Number.isFinite(body.durationMs)) {
              const ms = Math.max(0, Math.min(60000, Math.round(body.durationMs)));
              db.prepare("UPDATE image_preset_frames SET duration_ms = ? WHERE id = ?").run(ms, id);
            }
          }
        } else if (action === "delete") {
          const del = db.prepare("DELETE FROM image_preset_frames WHERE id = ?");
          for (const id of ids) del.run(id);
        } else if (action === "restore") {
          for (const id of ids) {
            const f = frames.find((x) => x.id === id);
            if (f) renderSingleFrame(p, f);
          }
        } else if (action === "replace") {
          const imageId = Number(body.imageId);
          const image = getImageData(imageId);
          const src = image ? resolveStoredPath(image.file_path) : null;
          if (!image || !src || !existsSync(src)) throw new Error("素材图片不存在");
          const buf = readFileSync(src);
          for (const id of ids) {
            const f = frames.find((x) => x.id === id);
            const target = f ? resolveStoredPath(f.file_path) : null;
            if (!f || !target) continue;
            if (f.flip_x) {
              const img = decodePNG(buf);
              const flipped = flipImageX(img);
              writeFileSync(target, encodePNG(flipped.data, flipped.width, flipped.height));
            } else {
              writeFileSync(target, buf);
            }
            db.prepare("UPDATE image_preset_frames SET image_id = ?, edited = 1 WHERE id = ?").run(imageId, id);
          }
        } else if (action === "reorder") {
          const order = Array.isArray(body.order) ? body.order.map(Number) : [];
          if (!order.length) throw new Error("缺少新的帧顺序");
          const seen = new Set(order);
          const full = [...order, ...frames.filter((f) => !seen.has(f.id)).map((f) => f.id)];
          // 先把 idx 挪到负数，避免交换时撞号
          for (const f of frames) db.prepare("UPDATE image_preset_frames SET idx = ? WHERE id = ?").run(-f.id, f.id);
          full.forEach((id, i) => {
            if (!frames.some((f) => f.id === id)) return;
            db.prepare("UPDATE image_preset_frames SET idx = ? WHERE id = ?").run(i, id);
          });
        }
      });
      tx();
      const kept = (
        db
          .prepare("SELECT COUNT(*) c FROM image_preset_frames WHERE preset_id = ? AND included = 1")
          .get(p.id) as { c: number }
      ).c;
      const count = (
        db.prepare("SELECT COUNT(*) c FROM image_preset_frames WHERE preset_id = ?").get(p.id) as { c: number }
      ).c;
      db.prepare(
        "UPDATE image_presets SET kept_count = ?, frame_count = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
      ).run(kept, count, p.id);
      writeDocFile(p.doc_id);
      res.json({
        ...presetSummary(readPreset(p.id)!),
        frames: readFrames(p.id).map((f) => frameJson(p.id, f)),
      });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  // ---- 单帧实时渲染 ----
  app.post("/api/i2f/presets/:id/frames/:frameId/render", (req, res) => {
    try {
      const p = readPreset(Number(req.params.id));
      if (!p) return res.status(404).json({ error: "预设不存在" });
      const f = readFrames(p.id).find((x) => x.id === Number(req.params.frameId));
      if (!f) return res.status(404).json({ error: "帧不存在" });
      if (f.edited) return res.status(409).json({ error: "这帧已被素材图替换，先「恢复原帧」再调参数" });
      const body = req.body as { params?: Partial<SheetParams> };
      const params: SheetParams = {
        ...parseParams(p.params),
        ...(body.params || {}),
        matte: { ...DEFAULT_MATTE, ...(body.params?.matte || {}) },
      };
      const ok = renderSingleFrame(p, f, params);
      if (!ok) return res.status(400).json({ error: "原帧文件缺失，无法重算" });
      db.prepare("UPDATE image_presets SET updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(p.id);
      const fresh = readFrames(p.id).find((x) => x.id === f.id)!;
      res.json({ frame: frameJson(p.id, fresh), preset: presetSummary(readPreset(p.id)!) });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  // ---- 帧文件 ----
  app.get("/api/i2f/presets/:id/frame/:idx", (req, res) => {
    const p = readPreset(Number(req.params.id));
    if (!p) return res.status(404).end();
    const f = readFrames(p.id).find((x) => x.idx === Number(req.params.idx));
    const fp = f ? resolveStoredPath(f.file_path) : null;
    if (!fp || !existsSync(fp)) return res.status(404).end();
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "no-store");
    res.end(readFileSync(fp));
  });

  app.get("/api/i2f/presets/:id/raw/:idx", (req, res) => {
    const p = readPreset(Number(req.params.id));
    if (!p) return res.status(404).end();
    const f = readFrames(p.id).find((x) => x.idx === Number(req.params.idx));
    const fp = f ? resolveStoredPath(f.raw_path) : null;
    if (!fp || !existsSync(fp)) return res.status(404).end();
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "no-store");
    res.end(readFileSync(fp));
  });

  // ---- 同步 / 导出 ----
  app.post("/api/i2f/presets/:id/sync", (req, res) => {
    try {
      const p = readPreset(Number(req.params.id));
      if (!p) return res.status(404).json({ error: "预设不存在" });
      const result = syncToLibrary(p);
      res.json({ ...result, preset: presetSummary(readPreset(p.id)!) });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  app.get("/api/i2f/presets/:id/export", async (req, res) => {
    try {
      const p = readPreset(Number(req.params.id));
      if (!p) return res.status(404).json({ error: "预设不存在" });
      const buf = await buildZip(p);
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", contentDisposition(p.name, ".zip"));
      res.end(buf);
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });

  app.get("/api/i2f/presets/:id/export.gif", async (req, res) => {
    try {
      const p = readPreset(Number(req.params.id));
      if (!p) return res.status(404).json({ error: "预设不存在" });
      const frames = includedFramePaths(p);
      if (!frames.length) return res.status(400).json({ error: "没有启用的帧" });
      const params = parseParams(p.params);
      const gif = await renderGif(p, frames, Math.max(1, Math.min(60, params.fps)));
      res.setHeader("Content-Type", "image/gif");
      res.setHeader("Content-Disposition", contentDisposition(p.name, ".gif"));
      res.end(readFileSync(gif));
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });
}
