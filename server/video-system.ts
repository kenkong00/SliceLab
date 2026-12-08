// ============================================================
// 视频转帧（Video → Frames）v2 —— 像 PS 一样「一个文件只开一个视频」
//
// 数据模型：
//   video_docs            视频转帧文件（一个文件 = 一个视频 + 多套抽帧预设）
//   video_presets         任务预设（同一视频可以有 A/B/C 多套互不覆盖的抽帧方案）
//   video_preset_frames   预设里的逐帧状态
//
// 文件：
//   data/v2f/<文件名字>__doc<id>.v2f.json   可下载、可携带的「视频转帧文件」
//   data/frames/preset_<id>/raw|out        原帧与成品帧
//
// 兼容：
//   旧 video_jobs / video_job_frames 会在启动时迁移成「一个视频一个文件 + 多个预设」，
//   旧任务目录 job_<id> 一并改名为 preset_<id>，不丢历史结果。
// ============================================================
import type { Express, Request, Response } from "express";
import multer from "multer";
import JSZip from "jszip";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  copyFileSync,
  renameSync,
} from "node:fs";
import { join, resolve, basename, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  db,
  createImage,
  updateImageData,
  getImageData,
  toStoredPath,
  resolveStoredPath,
  safeFileName,
  listCategories,
  createCategory,
  getVideo,
  type VideoRow,
} from "./db.js";
import { assertFfmpeg, decodeToPngSeq, encodeGifFromList, probeVideo } from "./ffmpeg.js";
import { matteFrame, DEFAULT_MATTE, type MatteOptions } from "./matte.js";
import {
  decodePNG,
  encodePNG,
  encodePNGFast,
  cropImage,
  resizeImage,
  fitInto,
  unionBBox,
  bboxOf,
  layoutSheet,
  buildSheet,
  buildPlist,
  buildGodotTres,
  type FrameBBox,
  type RGBAImage,
} from "./frame-render.js";

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const VIDEO_DIR = resolve(PROJECT_ROOT, "data", "videos");
const FRAMES_ROOT = resolve(PROJECT_ROOT, "data", "frames");
const DOCS_DIR = resolve(PROJECT_ROOT, "data", "v2f");
mkdirSync(VIDEO_DIR, { recursive: true });
mkdirSync(FRAMES_ROOT, { recursive: true });
mkdirSync(DOCS_DIR, { recursive: true });

// ============ Schema ============
db.exec(`
CREATE TABLE IF NOT EXISTS video_docs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  video_id INTEGER,
  file_path TEXT,
  note TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (video_id) REFERENCES video_sources(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS video_presets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  params TEXT NOT NULL DEFAULT '{}',
  src_width INTEGER NOT NULL DEFAULT 0,
  src_height INTEGER NOT NULL DEFAULT 0,
  out_width INTEGER NOT NULL DEFAULT 0,
  out_height INTEGER NOT NULL DEFAULT 0,
  box_x INTEGER NOT NULL DEFAULT 0,
  box_y INTEGER NOT NULL DEFAULT 0,
  box_w INTEGER NOT NULL DEFAULT 0,
  box_h INTEGER NOT NULL DEFAULT 0,
  frame_count INTEGER NOT NULL DEFAULT 0,
  kept_count INTEGER NOT NULL DEFAULT 0,
  category_id INTEGER,
  project_id INTEGER,
  clip_id TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  status_text TEXT,
  progress INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (doc_id) REFERENCES video_docs(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_vp_doc ON video_presets(doc_id, sort_order, id);

CREATE TABLE IF NOT EXISTS video_preset_frames (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  preset_id INTEGER NOT NULL,
  idx INTEGER NOT NULL,
  time REAL NOT NULL DEFAULT 0,
  file_path TEXT,
  raw_path TEXT,
  included INTEGER NOT NULL DEFAULT 1,
  image_id INTEGER,
  edited INTEGER NOT NULL DEFAULT 0,
  locked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (preset_id) REFERENCES video_presets(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_vpf_preset ON video_preset_frames(preset_id, idx);
`);

// 旧库补列
try {
  const cols = db.pragma("table_info(video_presets)") as { name: string }[];
  for (const c of ["progress", "status_text"]) {
    if (!cols.some((x) => x.name === c)) {
      db.exec(
        `ALTER TABLE video_presets ADD COLUMN ${c} ${c === "progress" ? "INTEGER NOT NULL DEFAULT 0" : "TEXT"}`
      );
    }
  }
  const frameCols = db.pragma("table_info(video_preset_frames)") as { name: string }[];
  if (!frameCols.some((x) => x.name === "locked")) {
    db.exec("ALTER TABLE video_preset_frames ADD COLUMN locked INTEGER NOT NULL DEFAULT 0");
  }
} catch { /* ignore */ }

// ============ 类型 ============
export interface PresetParams {
  start: number;
  end: number;
  fps: number;
  speed: number;
  cropMode: "union" | "perFrame";
  padding: number;
  outWidth: number;
  outHeight: number;
  fit: "contain" | "stretch";
  alignY: "top" | "center" | "bottom";
  decodeMax: number;
  matteEnabled: boolean;
  matte: MatteOptions;
}

interface DocRow {
  id: number;
  name: string;
  video_id: number | null;
  file_path: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
}

interface PresetRow {
  id: number;
  doc_id: number;
  name: string;
  params: string;
  src_width: number;
  src_height: number;
  out_width: number;
  out_height: number;
  box_x: number;
  box_y: number;
  box_w: number;
  box_h: number;
  frame_count: number;
  kept_count: number;
  category_id: number | null;
  project_id: number | null;
  clip_id: string | null;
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
  time: number;
  file_path: string | null;
  raw_path: string | null;
  included: number;
  image_id: number | null;
  edited: number;
  locked: number;
  created_at: string;
}

// ============ 基础 ============
function tableExists(name: string): boolean {
  return !!db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
    .get(name);
}

function parseParams(raw: string): PresetParams {
  try {
    const p = JSON.parse(raw || "{}");
    return {
      ...defaultParams({ fps: 24, duration: 1 }),
      ...p,
      // 兼容旧版 job 参数命名
      cropMode: p.cropMode || p.crop || "union",
      outWidth: p.outWidth ?? p.outW ?? 0,
      outHeight: p.outHeight ?? p.outH ?? 0,
      alignY: p.alignY || p.align || "bottom",
      matteEnabled: p.matteEnabled !== false,
      matte: normalizeMatte(p.matte),
    } as PresetParams;
  } catch {
    return defaultParams({ fps: 24, duration: 1 });
  }
}

/** 旧版抠图参数是 0-100 的百分比，新版边缘过渡是 0-6 像素；读取时统一归一化。 */
function normalizeMatte(raw: any): MatteOptions {
  const src = raw || {};
  const num = (v: any, fallback: number) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const bg = src.bgTolerance !== undefined ? src.bgTolerance : src.tolerance !== undefined ? src.tolerance : DEFAULT_MATTE.bgTolerance;
  const shadow = src.shadowRemoval !== undefined ? src.shadowRemoval : src.shadow !== undefined ? src.shadow : DEFAULT_MATTE.shadowRemoval;
  const rawEdge = num(src.edgeSoftness, DEFAULT_MATTE.edgeSoftness);
  return {
    engine: src.engine === "quality" ? "quality" : "basic",
    bgTolerance: clamp(num(bg, DEFAULT_MATTE.bgTolerance), 4, 120),
    // 旧版 55 表示 55%，换算到新版约 3.3px
    edgeSoftness: clamp(rawEdge > 8 ? (rawEdge / 100) * 6 : rawEdge, 0, 6),
    shadowRemoval: clamp(num(shadow, DEFAULT_MATTE.shadowRemoval), 0, 100),
    speckle: clamp(num(src.speckle, DEFAULT_MATTE.speckle), 0, 100),
    keepLargest:
      src.keepLargest !== undefined ? !!src.keepLargest : DEFAULT_MATTE.keepLargest,
    erode: clamp(num(src.erode, DEFAULT_MATTE.erode), 0, 4),
    feather: clamp(num(src.feather, DEFAULT_MATTE.feather), 0, 4),
    whiteKill: clamp(num(src.whiteKill, DEFAULT_MATTE.whiteKill), 0, 100),
    decontaminate: clamp(num(src.decontaminate, DEFAULT_MATTE.decontaminate), 0, 100),
  };
}

function defaultParams(info: { fps: number; duration: number }): PresetParams {
  return {
    start: 0,
    end: info.duration,
    fps: Math.min(12, Math.max(6, Math.round(info.fps / 2))),
    speed: 1,
    cropMode: "union",
    padding: 2,
    outWidth: 0,
    outHeight: 0,
    fit: "contain",
    alignY: "bottom",
    decodeMax: 1024,
    matteEnabled: true,
    matte: { ...DEFAULT_MATTE },
  };
}

function presetDir(id: number): string {
  const current = resolve(FRAMES_ROOT, `preset_${id}`);
  if (existsSync(current)) return current;
  // 旧任务目录（迁移前叫 job_<id>）直接复用，避免重抽
  const legacy = resolve(FRAMES_ROOT, `job_${id}`);
  if (existsSync(legacy)) return legacy;
  return current;
}
function rawDir(id: number): string {
  return resolve(presetDir(id), "raw");
}
function outDir(id: number): string {
  return resolve(presetDir(id), "out");
}

function listPngs(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith(".png"))
    .sort();
}

function readDoc(id: number): DocRow | undefined {
  return db.prepare("SELECT * FROM video_docs WHERE id = ?").get(id) as DocRow | undefined;
}
function readPreset(id: number): PresetRow | undefined {
  return db.prepare("SELECT * FROM video_presets WHERE id = ?").get(id) as PresetRow | undefined;
}
function readFrames(presetId: number): FrameRow[] {
  return db
    .prepare("SELECT * FROM video_preset_frames WHERE preset_id = ? ORDER BY idx ASC, id ASC")
    .all(presetId) as FrameRow[];
}

/** 用文件 mtime 做缓存版本：单帧重渲染后前端立刻能看到新图，不会吃浏览器旧缓存 */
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
  const v = fileVersion(outPath);
  const rv = fileVersion(rawPath);
  return {
    id: f.id,
    idx: f.idx,
    time: f.time,
    included: !!f.included,
    locked: !!f.locked,
    imageId: f.image_id,
    edited: !!f.edited,
    url: outPath && existsSync(outPath) ? `/api/v2f/presets/${presetId}/frame/${f.idx}?v=${v}` : null,
    rawUrl: rawPath && existsSync(rawPath) ? `/api/v2f/presets/${presetId}/raw/${f.idx}?v=${rv}` : null,
  };
}

function videoUrl(v: VideoRow) {
  return {
    id: v.id,
    name: v.name,
    url: `/api/video/${v.id}/file`,
    posterUrl: `/api/files/video/${v.id}/thumb`,
    width: v.width,
    height: v.height,
    fps: v.fps,
    duration: v.duration,
    frames: v.frames,
    sizeBytes: v.size_bytes,
    categoryId: v.category_id,
  };
}

function docFileTarget(doc: DocRow): string {
  return resolve(DOCS_DIR, `${safeFileName(doc.name)}__doc${doc.id}.v2f.json`);
}

/** 把「视频转帧文件」写盘（可下载、可备份，重新打开以数据库为准） */
export function writeDocFile(docId: number): string | null {
  const doc = readDoc(docId);
  if (!doc) return null;
  const video = doc.video_id ? getVideo(doc.video_id) : undefined;
  const presets = db
    .prepare("SELECT * FROM video_presets WHERE doc_id = ? ORDER BY sort_order ASC, id ASC")
    .all(docId) as PresetRow[];
  const payload = {
    format: "SliceLab.VideoToFrames",
    version: 2,
    id: doc.id,
    name: doc.name,
    note: doc.note || "",
    video: video
      ? {
          id: video.id,
          name: video.name,
          width: video.width,
          height: video.height,
          fps: video.fps,
          duration: video.duration,
        }
      : null,
    presets: presets.map((p) => ({
      id: p.id,
      name: p.name,
      params: parseParams(p.params),
      frameCount: p.frame_count,
      keptCount: p.kept_count,
      outWidth: p.out_width,
      outHeight: p.out_height,
      status: p.status,
    })),
    savedAt: new Date().toISOString(),
  };
  const target = docFileTarget(doc);
  try {
    mkdirSync(DOCS_DIR, { recursive: true });
    writeFileSync(target, JSON.stringify(payload, null, 2), "utf8");
    const stored = toStoredPath(target);
    if (doc.file_path !== stored) {
      const old = resolveStoredPath(doc.file_path);
      if (old && existsSync(old) && resolve(old) !== resolve(target)) {
        try { rmSync(old, { force: true }); } catch { /* ignore */ }
      }
      db.prepare("UPDATE video_docs SET file_path = ? WHERE id = ?").run(stored, doc.id);
    }
    return target;
  } catch (e) {
    console.error(`[v2f] save doc ${docId} failed:`, e);
    return null;
  }
}

function docSummary(doc: DocRow) {
  const video = doc.video_id ? getVideo(doc.video_id) : undefined;
  const presetCount = (
    db.prepare("SELECT COUNT(*) c FROM video_presets WHERE doc_id = ?").get(doc.id) as { c: number }
  ).c;
  const firstPreset = db
    .prepare("SELECT id FROM video_presets WHERE doc_id = ? ORDER BY sort_order ASC, id ASC LIMIT 1")
    .get(doc.id) as { id: number } | undefined;
  const poster = firstPreset
    ? (
        db
          .prepare(
            "SELECT id FROM video_preset_frames WHERE preset_id = ? AND included = 1 ORDER BY idx ASC LIMIT 1"
          )
          .get(firstPreset.id) as { id: number } | undefined
      )
    : undefined;
  return {
    id: doc.id,
    name: doc.name,
    videoId: doc.video_id,
    videoName: video?.name || "（源视频已丢失）",
    videoUrl: video ? `/api/video/${video.id}/file` : null,
    posterUrl: video ? `/api/files/video/${video.id}/thumb` : null,
    width: video?.width || 0,
    height: video?.height || 0,
    fps: video?.fps || 0,
    duration: video?.duration || 0,
    presetCount,
    poster: poster ? `/api/v2f/presets/${firstPreset!.id}/frame/0?v=${encodeURIComponent(doc.updated_at)}` : null,
    filePath: doc.file_path,
    createdAt: doc.created_at,
    updatedAt: doc.updated_at,
    missingVideo: !video,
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
    outWidth: p.out_width,
    outHeight: p.out_height,
    box: { x: p.box_x, y: p.box_y, w: p.box_w, h: p.box_h },
    srcWidth: p.src_width,
    srcHeight: p.src_height,
    categoryId: p.category_id,
    projectId: p.project_id,
    clipId: p.clip_id,
    params: parseParams(p.params),
    posterUrl: first ? frameJson(p.id, first).url : null,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
  };
}

function setProgress(
  presetId: number,
  phase: string,
  current: number,
  total: number,
  text: string,
  percent: number
) {
  db.prepare(
    "UPDATE video_presets SET status_text = ?, progress = ?, status = 'running', updated_at = CURRENT_TIMESTAMP WHERE id = ?"
  ).run(`${phase}:${text}`, Math.max(0, Math.min(100, percent)), presetId);
  void current;
  void total;
}

// ============ 旧任务迁移 ============
function migrateOldJobs(): void {
  if (!tableExists("video_jobs")) return;
  const done = (db.prepare("SELECT COUNT(*) c FROM video_presets").get() as { c: number }).c;
  if (done > 0) return;
  const jobs = db.prepare("SELECT * FROM video_jobs ORDER BY id ASC").all() as any[];
  if (!jobs.length) return;
  const docByVideo = new Map<string, number>();
  let migratedPresets = 0;
  let migratedFrames = 0;
  const touchDocs = new Set<number>();

  for (const job of jobs) {
    const video = job.video_id ? getVideo(job.video_id) : undefined;
    const key = job.video_id ? `v${job.video_id}` : `j${job.id}`;
    let docId = docByVideo.get(key);
    if (!docId) {
      const docName = (video?.name || job.name || "未命名视频").replace(/\.[^.]+$/, "");
      docId = Number(
        db
          .prepare("INSERT INTO video_docs (name, video_id) VALUES (?, ?)")
          .run(docName, job.video_id ?? null).lastInsertRowid
      );
      docByVideo.set(key, docId);
    }
    const exists = db.prepare("SELECT id FROM video_presets WHERE id = ?").get(job.id);
    if (exists) continue;
    const params = job.params || JSON.stringify(defaultParams({ fps: video?.fps || 24, duration: video?.duration || 1 }));
    db.prepare(
      `INSERT INTO video_presets
       (id, doc_id, name, params, src_width, src_height, out_width, out_height,
        box_x, box_y, box_w, box_h, frame_count, kept_count, category_id, project_id, clip_id,
        status, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      job.id,
      docId,
      job.name || "预设 1",
      params,
      job.src_width || 0,
      job.src_height || 0,
      job.out_width || 0,
      job.out_height || 0,
      job.box_x || 0,
      job.box_y || 0,
      job.box_w || 0,
      job.box_h || 0,
      job.frame_count || 0,
      job.kept_count || 0,
      job.category_id ?? null,
      job.project_id ?? null,
      job.clip_id ?? null,
      job.status || "ready",
      job.id,
      job.created_at || new Date().toISOString(),
      job.updated_at || new Date().toISOString()
    );
    const frames = db
      .prepare("SELECT * FROM video_job_frames WHERE job_id = ? ORDER BY idx ASC")
      .all(job.id) as any[];
    const ins = db.prepare(
      `INSERT INTO video_preset_frames
       (id, preset_id, idx, time, file_path, raw_path, included, image_id, edited, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const f of frames) {
      ins.run(
        f.id,
        job.id,
        f.idx,
        f.time,
        f.file_path,
        f.raw_path,
        f.included,
        f.image_id,
        f.edited,
        f.created_at || new Date().toISOString()
      );
      migratedFrames++;
    }
    // 旧任务目录改名，复用已抽好的 raw/out
    const oldDir = resolve(FRAMES_ROOT, `job_${job.id}`);
    const newDir = presetDir(job.id);
    if (existsSync(oldDir) && !existsSync(newDir)) {
      try {
        renameSync(oldDir, newDir);
      } catch (e) {
        console.error(`[v2f] rename dir ${oldDir} failed:`, e);
      }
    }
    migratedPresets++;
    touchDocs.add(docId);
  }
  for (const id of touchDocs) writeDocFile(id);
  if (migratedPresets) {
    console.log(`[v2f] 已迁移 ${migratedPresets} 个旧任务为预设、${migratedFrames} 帧。`);
  }
}
migrateOldJobs();

// ============ 执行抽帧 ============
const running = new Set<number>();
const runQueue: number[] = [];

async function runPreset(
  presetId: number,
  reuseRaw = false,
  opts: { skipLocked?: boolean } = {}
): Promise<void> {
  if (running.has(presetId)) return;
  running.add(presetId);
  const preset = readPreset(presetId);
  if (!preset) {
    running.delete(presetId);
    throw new Error("预设不存在");
  }
  const doc = readDoc(preset.doc_id);
  const video = doc?.video_id ? getVideo(doc.video_id) : undefined;
  const videoFile = video ? resolveStoredPath(video.file_path) : null;
  const params = parseParams(preset.params);
  if (!videoFile || !existsSync(videoFile)) {
    db.prepare(
      "UPDATE video_presets SET status = 'error', error = '源视频文件已丢失', status_text = '源视频丢失', updated_at = CURRENT_TIMESTAMP WHERE id = ?"
    ).run(presetId);
    running.delete(presetId);
    throw new Error("源视频文件已丢失，无法重新生成");
  }
  assertFfmpeg();
  const raw = rawDir(presetId);
  const out = outDir(presetId);
  const matteTmp = resolve(presetDir(presetId), ".matte");
  const srcW = video!.width;
  const srcH = video!.height;
  let decW = srcW;
  let decH = srcH;
  if (params.decodeMax > 0) {
    const s = Math.min(1, params.decodeMax / Math.max(srcW, srcH));
    decW = Math.max(16, Math.round(srcW * s));
    decH = Math.max(16, Math.round(srcH * s));
  }

  try {
    db.prepare(
      "UPDATE video_presets SET status = 'running', error = NULL, progress = 1, status_text = 'decode:准备解码', updated_at = CURRENT_TIMESTAMP WHERE id = ?"
    ).run(presetId);
    mkdirSync(raw, { recursive: true });
    mkdirSync(out, { recursive: true });

    const needDecode = !reuseRaw || !existsSync(resolve(raw, "manifest.json"));
    if (needDecode) {
      const tmpRaw = resolve(presetDir(presetId), `raw_new_${Date.now()}`);
      rmSync(tmpRaw, { recursive: true, force: true });
      mkdirSync(tmpRaw, { recursive: true });
      setProgress(presetId, "decode", 0, 1, "正在解码视频…", 4);
      await decodeToPngSeq(videoFile, {
        start: params.start,
        end: params.end,
        fps: params.fps,
        width: decW,
        height: decH,
        outDir: tmpRaw,
      });
      const fresh = listPngs(tmpRaw);
      if (!fresh.length) throw new Error("没有解出任何帧，请检查时间区间/帧率");
      writeFileSync(resolve(tmpRaw, "manifest.json"), JSON.stringify({ files: fresh }), "utf8");
      // 原子换目录：旧 raw 先挪走，新的顶上
      const oldTrash = resolve(presetDir(presetId), `raw_old_${Date.now()}`);
      if (existsSync(raw)) {
        try { renameSync(raw, oldTrash); } catch { /* ignore */ }
      }
      renameSync(tmpRaw, raw);
      setTimeout(() => {
        try { rmSync(oldTrash, { recursive: true, force: true }); } catch { /* ignore */ }
      }, 500);
    }

    let rawFiles: string[] = [];
    try {
      rawFiles = JSON.parse(readFileSync(resolve(raw, "manifest.json"), "utf8")).files || [];
    } catch {
      rawFiles = listPngs(raw);
    }
    rawFiles = rawFiles.filter((f) => existsSync(resolve(raw, f)));
    if (!rawFiles.length) throw new Error("没有可用原帧");

    // ---- 第一遍：抠像 + 记录包围盒 ----
    rmSync(matteTmp, { recursive: true, force: true });
    mkdirSync(matteTmp, { recursive: true });
    const boxes: (FrameBBox | null)[] = [];
    const times: number[] = [];
    for (let i = 0; i < rawFiles.length; i++) {
      const img = decodePNG(readFileSync(resolve(raw, rawFiles[i])));
      const matted: RGBAImage = params.matteEnabled
        ? (() => {
            const r = matteFrame(img.data, img.width, img.height, params.matte);
            return { data: r.rgba, width: r.width, height: r.height };
          })()
        : { data: img.data, width: img.width, height: img.height };
      boxes.push(bboxOf(matted));
      times.push(+(params.start + i / Math.max(0.01, params.fps)).toFixed(4));
      writeFileSync(resolve(matteTmp, `${String(i).padStart(4, "0")}.png`), encodePNGFast(matted.data, matted.width, matted.height));
      if (i % 3 === 0 || i === rawFiles.length - 1) {
        setProgress(
          presetId,
          "matte",
          i + 1,
          rawFiles.length,
          `抠图 ${i + 1}/${rawFiles.length}`,
          8 + Math.round(((i + 1) / rawFiles.length) * 62)
        );
      }
      // 让出事件循环，保证前端进度/预览接口不被长时间计算阻塞
      await new Promise((r) => setImmediate(r));
    }

    const validBoxes = boxes.filter((b): b is FrameBBox => !!b);
    const union = unionBBox(validBoxes, decW, decH, params.padding);
    let boxW = params.cropMode === "union" ? union.w : Math.max(1, ...validBoxes.map((b) => b.w));
    let boxH = params.cropMode === "union" ? union.h : Math.max(1, ...validBoxes.map((b) => b.h));
    boxW = Math.max(1, Math.round(boxW));
    boxH = Math.max(1, Math.round(boxH));
    const outW = params.outWidth > 0 ? Math.round(params.outWidth) : boxW;
    const outH = params.outHeight > 0 ? Math.round(params.outHeight) : boxH;

    // 旧帧状态（锁定 / 启用 / 替换）按索引继承
    const old = readFrames(presetId);
    const oldByIndex = new Map<number, FrameRow>();
    for (const f of old) oldByIndex.set(f.idx, f);

    // ---- 第二遍：裁切 + 对齐画布 ----
    for (let i = 0; i < rawFiles.length; i++) {
      const prev = oldByIndex.get(i);
      // 「应用到全部帧」时锁定帧保持原画面，不重写输出文件
      if (opts.skipLocked && prev?.locked) {
        if (i % 6 === 0 || i === rawFiles.length - 1) {
          setProgress(
            presetId,
            "compose",
            i + 1,
            rawFiles.length,
            `跳过锁定帧 ${i + 1}/${rawFiles.length}`,
            72 + Math.round(((i + 1) / rawFiles.length) * 26)
          );
        }
        await new Promise((r) => setImmediate(r));
        continue;
      }
      const img = decodePNG(readFileSync(resolve(matteTmp, `${String(i).padStart(4, "0")}.png`)));
      const box =
        params.cropMode === "union" ? union : boxes[i] ?? { x: 0, y: 0, w: img.width, h: img.height };
      const cropped = cropImage(img, box.x, box.y, Math.max(1, box.w), Math.max(1, box.h));
      const placed = fitInto(cropped, outW, outH, params.fit, params.alignY);
      writeFileSync(
        resolve(out, `${String(i + 1).padStart(4, "0")}.png`),
        encodePNG(placed.data, placed.width, placed.height)
      );
      if (i % 6 === 0 || i === rawFiles.length - 1) {
        setProgress(
          presetId,
          "compose",
          i + 1,
          rawFiles.length,
          `合成 ${i + 1}/${rawFiles.length}`,
          72 + Math.round(((i + 1) / rawFiles.length) * 26)
        );
      }
      await new Promise((r) => setImmediate(r));
    }

    // ---- 落库 ----
    const tx = db.transaction(() => {
      db.prepare("DELETE FROM video_preset_frames WHERE preset_id = ?").run(presetId);
      const ins = db.prepare(
        `INSERT INTO video_preset_frames
         (preset_id, idx, time, file_path, raw_path, included, image_id, edited, locked)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const target = (i: number) => resolve(out, `${String(i + 1).padStart(4, "0")}.png`);
      for (let i = 0; i < rawFiles.length; i++) {
        const prev = oldByIndex.get(i);
        const skipped = opts.skipLocked && prev?.locked;
        ins.run(
          presetId,
          i,
          times[i],
          skipped && prev?.file_path
            ? prev.file_path
            : toStoredPath(target(i)),
          toStoredPath(resolve(raw, rawFiles[i])),
          prev ? prev.included : 1,
          prev ? prev.image_id : null,
          prev ? prev.edited : 0,
          prev ? prev.locked : 0
        );
      }
      const kept = (
        db
          .prepare("SELECT COUNT(*) c FROM video_preset_frames WHERE preset_id = ? AND included = 1")
          .get(presetId) as { c: number }
      ).c;
      db.prepare(
        `UPDATE video_presets SET status = 'ready', error = NULL, progress = 100, status_text = '完成',
         src_width = ?, src_height = ?, out_width = ?, out_height = ?,
         box_x = ?, box_y = ?, box_w = ?, box_h = ?,
         frame_count = ?, kept_count = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
      ).run(decW, decH, outW, outH, union.x, union.y, union.w, union.h, rawFiles.length, kept, presetId);
    });
    tx();
    writeDocFile(preset.doc_id);
    rmSync(matteTmp, { recursive: true, force: true });
  } catch (e) {
    const msg = ((e as Error).message || String(e)).slice(0, 500);
    db.prepare(
      "UPDATE video_presets SET status = 'error', error = ?, status_text = ?, progress = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
    ).run(msg, `失败：${msg}`, presetId);
    throw e;
  } finally {
    running.delete(presetId);
  }
}

// ============ 分类：视频帧动画 / <文件> / <预设> ============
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

// ============ 同步到素材库 ============
function syncToLibrary(p: PresetRow): { categoryId: number; imageIds: number[] } {
  const doc = readDoc(p.doc_id);
  const frames = readFrames(p.id).filter((f) => f.included);
  if (!frames.length) throw new Error("没有启用的帧");
  const categoryId = ensureCategoryPath(["视频帧动画", doc?.name || "未命名视频", p.name]);
  const params = parseParams(p.params);
  const safe = safeFileName(p.name);
  const imageIds: number[] = [];
  const updImage = db.prepare("UPDATE video_preset_frames SET image_id = ? WHERE id = ?");

  frames.forEach((f, i) => {
    const fp = resolveStoredPath(f.file_path);
    if (!fp || !existsSync(fp)) return;
    const buf = readFileSync(fp);
    const png = decodePNG(buf);
    const name = `${safe}_${String(i + 1).padStart(3, "0")}.png`;
    const meta = {
      kind: "video-frame",
      docId: p.doc_id,
      docName: doc?.name,
      presetId: p.id,
      presetName: p.name,
      frameIndex: i,
      sourceTime: f.time,
      fps: +(params.fps * params.speed).toFixed(3),
    };
    if (f.image_id && getImageData(f.image_id)) {
      // 手动替换成素材库已有图片：只引用，不覆盖原图
      if (f.edited) {
        imageIds.push(f.image_id);
        return;
      }
      updateImageData(f.image_id, { data: buf, width: png.width, height: png.height });
      db.prepare("UPDATE images SET metadata = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(
        JSON.stringify(meta),
        f.image_id
      );
      imageIds.push(f.image_id);
    } else {
      const id = createImage({
        name,
        category_id: categoryId,
        width: png.width,
        height: png.height,
        pixel_count: png.width * png.height,
        data: buf,
        source_file: `${doc?.name || "视频"} · ${p.name}#${i + 1}`,
        metadata: meta,
      });
      updImage.run(id, f.id);
      imageIds.push(id);
    }
  });

  db.prepare(
    "UPDATE video_presets SET category_id = ?, status = 'synced', updated_at = CURRENT_TIMESTAMP WHERE id = ?"
  ).run(categoryId, p.id);
  return { categoryId, imageIds };
}

// ============ 写入游戏项目剪辑 ============
function writeClip(
  p: PresetRow,
  projectId: number,
  opts: { category?: string; loop?: boolean }
): { clipId: string; replaced: boolean } {
  const row = db.prepare("SELECT config FROM game_projects WHERE id = ?").get(projectId) as
    | { config: string }
    | undefined;
  if (!row) throw new Error("游戏项目不存在");
  const cfg = JSON.parse(row.config || "{}");
  cfg.clips = Array.isArray(cfg.clips) ? cfg.clips : [];
  const params = parseParams(p.params);
  const frames = readFrames(p.id).filter((f) => f.included && f.image_id);
  if (!frames.length) throw new Error("帧还没有同步到素材库（先点「存入素材库」）");
  const clipId =
    p.clip_id && cfg.clips.some((c: any) => c.id === p.clip_id)
      ? p.clip_id
      : `clip_${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
  const clip = {
    id: clipId,
    name: p.name,
    category: opts.category || "player",
    fps: +(params.fps * params.speed).toFixed(3),
    loop: opts.loop !== false,
    pivotX: 0.5,
    pivotY: 1,
    scale: 1,
    frames: frames.map((f) => ({
      imageId: f.image_id as number,
      x: 0,
      y: 0,
      w: p.out_width,
      h: p.out_height,
      duration: 0,
      offsetX: 0,
      offsetY: 0,
      scale: 1,
      rotation: 0,
    })),
    events: [],
    createdAt: new Date().toISOString(),
  };
  const idx = cfg.clips.findIndex((c: any) => c.id === clipId);
  const replaced = idx >= 0;
  if (replaced) cfg.clips[idx] = clip;
  else cfg.clips.push(clip);
  db.prepare(
    "UPDATE game_projects SET config = ?, version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
  ).run(JSON.stringify(cfg), projectId);
  db.prepare(
    "UPDATE video_presets SET project_id = ?, clip_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
  ).run(projectId, clipId, p.id);
  return { clipId, replaced };
}

// ============ 单帧重渲染 / 恢复 ============
function renderSingleFrame(p: PresetRow, frame: FrameRow, paramsOverride?: PresetParams): boolean {
  const rawPath = resolveStoredPath(frame.raw_path);
  if (!rawPath || !existsSync(rawPath)) return false;
  const params = paramsOverride || parseParams(p.params);
  const img = decodePNG(readFileSync(rawPath));
  const res = params.matteEnabled
    ? matteFrame(img.data, img.width, img.height, params.matte)
    : { rgba: img.data, width: img.width, height: img.height };
  const matted: RGBAImage = { data: res.rgba, width: res.width, height: res.height };
  const savedBox = { x: p.box_x, y: p.box_y, w: p.box_w, h: p.box_h };
  const box =
    params.cropMode === "union" && savedBox.w > 0
      ? savedBox
      : bboxOf(matted) ?? { x: 0, y: 0, w: matted.width, h: matted.height };
  const cropped = cropImage(matted, box.x, box.y, Math.max(1, box.w), Math.max(1, box.h));
  const outW = p.out_width > 0 ? p.out_width : cropped.width;
  const outH = p.out_height > 0 ? p.out_height : cropped.height;
  const placed = fitInto(cropped, outW, outH, params.fit, params.alignY);
  const target =
    resolveStoredPath(frame.file_path) ||
    resolve(outDir(p.id), `${String(frame.idx + 1).padStart(4, "0")}.png`);
  writeFileSync(target, encodePNG(placed.data, placed.width, placed.height));
  db.prepare("UPDATE video_preset_frames SET edited = 0, image_id = NULL WHERE id = ?").run(frame.id);
  return true;
}

function purgeDir(dir: string): void {
  if (!existsSync(dir)) return;
  const trash = `${dir}__del_${Date.now()}`;
  try {
    renameSync(dir, trash);
  } catch {
    return;
  }
  setTimeout(() => {
    try { rmSync(trash, { recursive: true, force: true }); } catch { /* ignore */ }
  }, 200);
}

// ============ 预览缓存 ============
const previewCache = new Map<string, { mtime: number; img: RGBAImage }>();
const previewScaledCache = new Map<string, { mtime: number; img: RGBAImage }>();
function cachePreview(key: string, path: string): RGBAImage | null {
  if (!existsSync(path)) return null;
  const mtime = statSync(path).mtimeMs;
  const hit = previewCache.get(key);
  if (hit && hit.mtime === mtime) return hit.img;
  try {
    const img = decodePNG(readFileSync(path));
    if (previewCache.size > 10) {
      previewCache.clear();
      previewScaledCache.clear();
    }
    previewCache.set(key, { mtime, img });
    return img;
  } catch {
    return null;
  }
}

function scaledPreview(key: string, img: RGBAImage, mtime: number, maxSide: number): RGBAImage {
  const cacheKey = `${key}:${maxSide}`;
  const hit = previewScaledCache.get(cacheKey);
  if (hit && hit.mtime === mtime) return hit.img;
  const s = maxSide / Math.max(img.width, img.height);
  const scaled = resizeImage(img, Math.max(1, Math.round(img.width * s)), Math.max(1, Math.round(img.height * s)));
  if (previewScaledCache.size > 10) previewScaledCache.clear();
  previewScaledCache.set(cacheKey, { mtime, img: scaled });
  return scaled;
}

async function extractPreviewSource(presetId: number, time: number, params: PresetParams): Promise<string | null> {
  const video = (() => {
    const p = readPreset(presetId);
    const doc = p ? readDoc(p.doc_id) : undefined;
    return doc?.video_id ? getVideo(doc.video_id) : undefined;
  })();
  const abs = video ? resolveStoredPath(video.file_path) : null;
  if (!video || !abs || !existsSync(abs)) return null;
  const target = resolve(presetDir(presetId), `preview_src_${Math.round(time * 1000)}.png`);
  if (existsSync(target)) return target;
  const tmp = resolve(presetDir(presetId), `preview_tmp_${Date.now()}`);
  mkdirSync(tmp, { recursive: true });
  const scale = Math.min(1, 900 / Math.max(1, video.width));
  await decodeToPngSeq(abs, {
    start: time,
    end: time + 0.06,
    fps: 10,
    width: Math.max(16, Math.round(video.width * scale)),
    height: Math.max(16, Math.round(video.height * scale)),
    outDir: tmp,
  });
  const files = listPngs(tmp);
  if (!files.length) return null;
  copyFileSync(resolve(tmp, files[0]), target);
  rmSync(tmp, { recursive: true, force: true });
  return target;
}

// ============ 导出 ============
function contentDisposition(name: string, ext: string): string {
  const ascii = (name + ext).replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name + ext)}`;
}

function includedFramePaths(p: PresetRow): { path: string; time: number }[] {
  return readFrames(p.id)
    .filter((f) => f.included)
    .map((f) => ({ path: resolveStoredPath(f.file_path) || "", time: f.time }))
    .filter((f) => f.path && existsSync(f.path));
}

async function renderGif(
  p: PresetRow,
  frames: { path: string; time: number }[],
  fps: number
): Promise<string> {
  const listPath = resolve(presetDir(p.id), "gif_concat.txt");
  const dur = (1 / fps).toFixed(5);
  const lines = ["ffconcat version 1.0"];
  for (const f of frames) {
    const fp = f.path.split("\\").join("/").replace(/'/g, "'\\''");
    lines.push(`file '${fp}'`);
    lines.push(`duration ${dur}`);
  }
  const last = frames[frames.length - 1].path.split("\\").join("/").replace(/'/g, "'\\''");
  lines.push(`file '${last}'`);
  writeFileSync(listPath, lines.join("\n"), "utf8");
  const gifPath = resolve(presetDir(p.id), `${safeFileName(p.name)}.gif`);
  await encodeGifFromList(listPath, gifPath, fps, frames.length);
  return gifPath;
}

const IMPORT_GUIDE = `SliceLab 视频转帧动画 · 导出说明
================================

目录结构
  frames/                 逐帧 PNG（统一尺寸、透明背景，推荐优先用这个）
  spritesheet.png         横向/网格精灵表（等大帧，可直接切）
  spritesheet.plist       Cocos2d 格式的帧矩形描述
  anim.json               动画参数（帧数/单帧宽高/FPS/枢轴/帧时间）
  godot_spriteframes.tres Godot 4 的 SpriteFrames 资源
  preview.gif             动图预览

Unity
  1. 把 frames/ 整个拖进工程，选中全部 → Texture Type = Sprite (2D and UI)，Pivot = Bottom，Apply。
  2. 打开 Window > Animation > Animation，新建 Clip，把 frames 按顺序拖进时间轴，
     采样率设为 anim.json 里的 fps。
  3. 或者用 spritesheet.png：Sprite Mode = Multiple，Sprite Editor 里 Slice = Grid By Cell Size，
     填 anim.json 的 frameWidth / frameHeight，再拖进 Animation 时间轴。

Cocos Creator
  1. 把 frames/ 拖进资源管理器，选中全部 → 右键创建 Animation Clip。
  2. 或用 spritesheet.png + spritesheet.plist：新建 SpriteAtlas，把 plist 拖进去即可得到全部帧。
  3. Animation Clip 的 Sample 设为 anim.json 的 fps，Wrap Mode 选 Loop。

Godot 4
  1. 新建 AnimatedSprite2D，把 frames/ 里所有 PNG 拖进 SpriteFrames，
     或在 SpriteFrames 面板点「从文件添加帧」批量选中。
  2. 也可以用 godot_spriteframes.tres：把它和 frames/ 一起放在 res:// 下，
     给 AnimatedSprite2D 的 Sprite Frames 赋值即可（tres 里引用的是 res://frames/xxx.png）。
  3. 帧率在 SpriteFrames 里改成 anim.json 的 fps。

要点
  - 所有帧尺寸完全一致、脚底对齐（pivotY=1），直接播放不会抖。
  - 透明通道已做「去白边」处理，可以安全叠在深色背景上。
  - 需要改速度：调动画播放 speed，或回到 SliceLab 调整「播放倍速」重新导出。
`;

async function buildZip(p: PresetRow): Promise<Buffer> {
  const frames = includedFramePaths(p);
  if (!frames.length) throw new Error("没有启用的帧");
  const params = parseParams(p.params);
  const fps = Math.max(1, Math.min(50, params.fps * params.speed));
  const zip = new JSZip();
  const first = decodePNG(readFileSync(frames[0].path));
  const fw = first.width;
  const fh = first.height;
  const frameFolder = zip.folder("frames")!;
  frames.forEach((f, i) => {
    frameFolder.file(`frame_${String(i).padStart(3, "0")}.png`, readFileSync(f.path));
  });
  const layout = layoutSheet(frames.length, fw, fh, 4096);
  const imgs = frames.map((f) => decodePNG(readFileSync(f.path)));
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
        fps,
        loop: true,
        pivot: { x: 0.5, y: 1 },
        source: {
          docId: p.doc_id,
          presetId: p.id,
          start: params.start,
          end: params.end,
          sampleFps: params.fps,
          speed: params.speed,
          matte: params.matte,
        },
        sheet: {
          image: "spritesheet.png",
          cols: layout.cols,
          rows: layout.rows,
          frameWidth: layout.frameW,
          frameHeight: layout.frameH,
        },
        frames: frames.map((f, i) => ({ index: i, file: `frames/frame_${String(i).padStart(3, "0")}.png`, time: f.time })),
      },
      null,
      2
    )
  );
  zip.file("godot_spriteframes.tres", buildGodotTres(safeFileName(p.name), frames.length, fps, true));
  zip.file("导入说明.txt", IMPORT_GUIDE);
  try {
    const gifPath = await renderGif(p, frames, fps);
    if (existsSync(gifPath)) zip.file("preview.gif", readFileSync(gifPath));
  } catch (e) {
    zip.file("preview-gif-error.txt", `GIF 生成失败：${(e as Error).message}`);
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
}

// ============ 路由 ============
export function mountVideoSystem(app: Express) {
  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, VIDEO_DIR),
      filename: (_req, file, cb) => {
        const raw = Buffer.from(file.originalname, "latin1").toString("utf8");
        const name = /[\u4e00-\u9fa5]/.test(raw) ? raw : file.originalname;
        cb(null, `${Date.now()}_${safeFileName(name)}${extname(name) || ".mp4"}`);
      },
    }),
    limits: { fileSize: 2 * 1024 * 1024 * 1024 },
  });

  // ---- 健康检查 ----
  app.get("/api/video/health", (_req, res) => {
    try {
      assertFfmpeg();
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ ok: false, error: (e as Error).message });
    }
  });

  // ---- 视频源（兼容旧入口） ----
  app.get("/api/video/list", (_req, res) => {
    const rows = db.prepare("SELECT * FROM video_sources ORDER BY id DESC").all() as VideoRow[];
    res.json(rows.map(videoUrl));
  });

  app.post("/api/video/upload", upload.single("file"), async (req: Request, res: Response) => {
    try {
      if (!req.file) return res.status(400).json({ error: "未上传文件" });
      const abs = resolve(req.file.path);
      const info = await probeVideo(abs);
      const displayName = (req.body.name as string) || basename(req.file.originalname);
      const stat = statSync(abs);
      const { createVideo } = await import("./db.js");
      const id = createVideo({
        name: displayName.replace(/\.[^.]+$/, ""),
        sourcePath: abs,
        categoryId: null,
        width: info.width,
        height: info.height,
        fps: info.fps,
        duration: info.duration,
        frames: info.frames,
        sizeBytes: stat.size,
      });
      res.status(201).json(videoUrl(getVideo(id)!));
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  app.get("/api/video/:id/file", (req, res) => {
    const row = getVideo(Number(req.params.id));
    const p = row ? resolveStoredPath(row.file_path) : null;
    if (!p || !existsSync(p)) return res.status(404).end();
    const size = statSync(p).size;
    res.setHeader("Content-Type", "video/mp4");
    res.setHeader("Accept-Ranges", "bytes");
    const range = req.headers.range;
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      const start = m && m[1] ? Number(m[1]) : 0;
      const end = m && m[2] ? Number(m[2]) : size - 1;
      const buf = readFileSync(p).subarray(start, end + 1);
      res.status(206);
      res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
      res.setHeader("Content-Length", buf.length);
      return res.end(buf);
    }
    res.setHeader("Content-Length", size);
    res.end(readFileSync(p));
  });

  app.get("/api/video/:id/poster", (req, res) => {
    res.redirect(`/api/files/video/${Number(req.params.id)}/thumb`);
  });

  // ---- 视频转帧文件（doc） ----
  app.get("/api/v2f/docs", (_req, res) => {
    const rows = db.prepare("SELECT * FROM video_docs ORDER BY updated_at DESC, id DESC").all() as DocRow[];
    res.json(rows.map(docSummary));
  });

  app.post("/api/v2f/docs", (req, res) => {
    try {
      const { name, videoId, run } = req.body as { name?: string; videoId?: number; run?: boolean };
      const video = videoId ? getVideo(Number(videoId)) : undefined;
      if (!video) return res.status(404).json({ error: "视频不存在" });
      const docName =
        (name || "").trim() || `${video.name.replace(/\.[^.]+$/, "")} 转帧`;
      const docId = Number(
        db
          .prepare("INSERT INTO video_docs (name, video_id) VALUES (?, ?)")
          .run(docName, video.id).lastInsertRowid
      );
      const p = defaultParams(video);
      const presetId = Number(
        db
          .prepare(
            "INSERT INTO video_presets (doc_id, name, params, status, sort_order) VALUES (?, ?, ?, 'draft', 1)"
          )
          .run(docId, "预设 1", JSON.stringify(p)).lastInsertRowid
      );
      writeDocFile(docId);
      const doc = readDoc(docId)!;
      const preset = readPreset(presetId)!;
      res.status(201).json({ doc: docSummary(doc), preset: presetSummary(preset) });
      if (run !== false) {
        setTimeout(() => runPreset(presetId).catch((e) => console.error("[v2f] initial run:", e.message)), 20);
      }
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  app.get("/api/v2f/docs/:id", (req, res) => {
    const doc = readDoc(Number(req.params.id));
    if (!doc) return res.status(404).json({ error: "文件不存在" });
    const presets = db
      .prepare("SELECT * FROM video_presets WHERE doc_id = ? ORDER BY sort_order ASC, id ASC")
      .all(doc.id) as PresetRow[];
    res.json({ ...docSummary(doc), presets: presets.map(presetSummary) });
  });

  app.put("/api/v2f/docs/:id", (req, res) => {
    try {
      const id = Number(req.params.id);
      const doc = readDoc(id);
      if (!doc) return res.status(404).json({ error: "文件不存在" });
      const name = String((req.body as { name?: string }).name || "").trim();
      if (!name) return res.status(400).json({ error: "文件名不能为空" });
      db.prepare("UPDATE video_docs SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(name, id);
      writeDocFile(id);
      res.json(docSummary(readDoc(id)!));
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  app.delete("/api/v2f/docs/:id", (req, res) => {
    const id = Number(req.params.id);
    const doc = readDoc(id);
    if (!doc) return res.status(404).json({ error: "文件不存在" });
    const presets = db.prepare("SELECT id FROM video_presets WHERE doc_id = ?").all(id) as { id: number }[];
    for (const p of presets) purgeDir(presetDir(p.id));
    const fp = resolveStoredPath(doc.file_path);
    if (fp && existsSync(fp)) {
      try { rmSync(fp, { force: true }); } catch { /* ignore */ }
    }
    db.prepare("DELETE FROM video_docs WHERE id = ?").run(id);
    res.json({ ok: true });
  });

  app.get("/api/v2f/docs/:id/file", (req, res) => {
    const doc = readDoc(Number(req.params.id));
    if (!doc) return res.status(404).end();
    const target = writeDocFile(doc.id) || resolveStoredPath(doc.file_path);
    if (!target || !existsSync(target)) return res.status(404).end();
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Disposition", contentDisposition(doc.name, ".v2f.json"));
    res.end(readFileSync(target));
  });

  // ---- 预设 ----
  app.post("/api/v2f/docs/:id/presets", (req, res) => {
    try {
      const doc = readDoc(Number(req.params.id));
      if (!doc) return res.status(404).json({ error: "文件不存在" });
      const video = doc.video_id ? getVideo(doc.video_id) : undefined;
      const body = req.body as { name?: string; params?: Partial<PresetParams>; run?: boolean };
      const p: PresetParams = {
        ...defaultParams(video || { fps: 24, duration: 1 }),
        ...(body.params || {}),
        matte: { ...DEFAULT_MATTE, ...(body.params?.matte || {}) },
      };
      const count = (
        db.prepare("SELECT COUNT(*) c FROM video_presets WHERE doc_id = ?").get(doc.id) as { c: number }
      ).c;
      const name = (body.name || "").trim() || `预设 ${count + 1}`;
      const presetId = Number(
        db
          .prepare("INSERT INTO video_presets (doc_id, name, params, status, sort_order) VALUES (?, ?, ?, 'draft', ?)")
          .run(doc.id, name, JSON.stringify(p), count + 1).lastInsertRowid
      );
      db.prepare("UPDATE video_docs SET updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(doc.id);
      writeDocFile(doc.id);
      res.status(201).json(presetSummary(readPreset(presetId)!));
      if (body.run !== false) {
        setTimeout(() => runPreset(presetId).catch((e) => console.error("[v2f] preset run:", e.message)), 20);
      }
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  app.get("/api/v2f/presets/:id", (req, res) => {
    const p = readPreset(Number(req.params.id));
    if (!p) return res.status(404).json({ error: "预设不存在" });
    const frames = readFrames(p.id).map((f) => frameJson(p.id, f));
    res.json({ ...presetSummary(p), frames });
  });

  app.put("/api/v2f/presets/:id", (req, res) => {
    try {
      const p = readPreset(Number(req.params.id));
      if (!p) return res.status(404).json({ error: "预设不存在" });
      const body = req.body as {
        name?: string;
        params?: Partial<PresetParams>;
        regenerate?: boolean;
        reuseRaw?: boolean;
        skipLocked?: boolean;
      };
      if (body.name !== undefined) {
        const name = body.name.trim();
        if (!name) return res.status(400).json({ error: "预设名不能为空" });
        db.prepare("UPDATE video_presets SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(name, p.id);
      }
      if (body.params) {
        const merged: PresetParams = {
          ...parseParams(p.params),
          ...body.params,
          matte: { ...DEFAULT_MATTE, ...(body.params.matte || {}) },
        };
        db.prepare("UPDATE video_presets SET params = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(
          JSON.stringify(merged),
          p.id
        );
      }
      writeDocFile(p.doc_id);
      if (body.regenerate) {
        setTimeout(
          () =>
            runPreset(p.id, !!body.reuseRaw, { skipLocked: !!body.skipLocked }).catch((e) =>
              console.error("[v2f] regenerate:", e.message)
            ),
          10
        );
      }
      res.json(presetSummary(readPreset(p.id)!));
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  app.delete("/api/v2f/presets/:id", (req, res) => {
    const p = readPreset(Number(req.params.id));
    if (!p) return res.status(404).json({ error: "预设不存在" });
    purgeDir(presetDir(p.id));
    db.prepare("DELETE FROM video_presets WHERE id = ?").run(p.id);
    writeDocFile(p.doc_id);
    res.json({ ok: true });
  });

  app.post("/api/v2f/presets/:id/duplicate", (req, res) => {
    const p = readPreset(Number(req.params.id));
    if (!p) return res.status(404).json({ error: "预设不存在" });
    const count = (
      db.prepare("SELECT COUNT(*) c FROM video_presets WHERE doc_id = ?").get(p.doc_id) as { c: number }
    ).c;
    const name = String((req.body as { name?: string }).name || `${p.name} 副本`);
    const id = Number(
      db
        .prepare("INSERT INTO video_presets (doc_id, name, params, status, sort_order) VALUES (?, ?, ?, 'draft', ?)")
        .run(p.doc_id, name, p.params, count + 1).lastInsertRowid
    );
    writeDocFile(p.doc_id);
    res.status(201).json(presetSummary(readPreset(id)!));
  });

  app.post("/api/v2f/presets/:id/regenerate", (req, res) => {
    const p = readPreset(Number(req.params.id));
    if (!p) return res.status(404).json({ error: "预设不存在" });
    const body = req.body as { reuseRaw?: boolean; skipLocked?: boolean };
    res.status(202).json({ ok: true, status: "running" });
    setTimeout(
      () =>
        runPreset(p.id, !!body.reuseRaw, { skipLocked: !!body.skipLocked }).catch((e) =>
          console.error("[v2f] regenerate:", e.message)
        ),
      10
    );
  });

  // ---- 实时抠像预览（拖动参数就调用，只处理一帧） ----
  app.post("/api/v2f/presets/:id/preview", async (req, res) => {
    const started = Date.now();
    try {
      const p = readPreset(Number(req.params.id));
      if (!p) return res.status(404).json({ error: "预设不存在" });
      const body = req.body as {
        params?: Partial<PresetParams>;
        frameId?: number;
        time?: number;
        /** fit=整图缩略；edge=主体左边缘 1:1 放大，专门检查白边 */
        view?: "fit" | "edge";
      };
      const params = {
        ...parseParams(p.params),
        ...(body.params || {}),
        matte: { ...DEFAULT_MATTE, ...(body.params?.matte || {}) },
      } as PresetParams;
      const frames = readFrames(p.id);
      let sourcePath: string | null = null;
      let cacheKey = "";
      if (body.frameId) {
        const f = frames.find((x) => x.id === Number(body.frameId));
        if (f?.raw_path) {
          sourcePath = resolveStoredPath(f.raw_path);
          cacheKey = `f${p.id}:${f.id}`;
        }
      }
      if (!sourcePath && frames.length) {
        for (const f of frames) {
          const rp = resolveStoredPath(f.raw_path);
          if (rp && existsSync(rp)) {
            sourcePath = rp;
            cacheKey = `f${p.id}:${f.id}`;
            break;
          }
        }
      }
      if (!sourcePath) {
        const t = Math.max(0, Number(body.time ?? params.start) || 0);
        sourcePath = await extractPreviewSource(p.id, t, params);
        cacheKey = `t${p.id}:${t.toFixed(2)}`;
      }
      if (!sourcePath || !existsSync(sourcePath)) {
        return res.status(404).json({ error: "没有可用原帧，请先生成一次或检查视频" });
      }
      const img = cachePreview(cacheKey, sourcePath);
      if (!img) return res.status(500).json({ error: "原帧解码失败" });
      // 抠图必须先用全分辨率原帧算，再把带 alpha 的结果缩到 560px。
      // 如果先把不透明原帧缩小，边缘会混出白边，预览就会“越看越脏”。
      const maxSide = Math.max(img.width, img.height);
      const work = maxSide > 560 ? scaledPreview(cacheKey, img, statSync(sourcePath).mtimeMs, 560) : img;
      if (params.matteEnabled === false) {
        const ms = Date.now() - started;
        res.setHeader("Content-Type", "image/png");
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-Matte-Ms", String(ms));
        res.setHeader(
          "X-Matte-Stats",
          JSON.stringify({ bgRatio: 0, edgePixels: 0, whitePixels: 0, bbox: null, disabled: true })
        );
        res.setHeader("X-Matte-Disabled", "1");
        res.end(encodePNGFast(work.data, work.width, work.height));
        return;
      }
      const result = matteFrame(Buffer.from(img.data), img.width, img.height, params.matte);
      const ms = Date.now() - started;
      res.setHeader("Content-Type", "image/png");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Matte-Ms", String(ms));
      res.setHeader("X-Matte-Stats", JSON.stringify(result.stats));
      if (body.view === "edge" && result.stats.bbox) {
        // 优先裁到白边像素最集中的位置；没有检出白边时退回主体左缘。
        const size = Math.min(196, result.width, result.height);
        const b = result.stats.bbox;
        // 固定锚在主体左缘、上方 22% 处：同一帧拖参数时裁切不会跳，
        // 又能把头发/肩膀/手臂外侧的白边放在画面里。
        const x = Math.round(
          Math.max(0, Math.min(result.width - size, b.x + Math.min(18, b.w * 0.06) - size / 2))
        );
        const y = Math.round(
          Math.max(0, Math.min(result.height - size, b.y + b.h * 0.22 - size / 2))
        );
        const crop = cropImage({ width: result.width, height: result.height, data: result.rgba }, x, y, size, size);
        res.end(encodePNGFast(crop.data, crop.width, crop.height));
      } else {
        const out =
          result.width > 560
            ? resizeImage(
                { width: result.width, height: result.height, data: result.rgba },
                Math.round((result.width * 560) / Math.max(result.width, result.height)),
                Math.round((result.height * 560) / Math.max(result.width, result.height))
              )
            : { width: result.width, height: result.height, data: result.rgba };
        res.end(encodePNGFast(out.data, out.width, out.height));
      }
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });

  // ---- 帧批量操作 ----
  app.patch("/api/v2f/presets/:id/frames", (req, res) => {
    try {
      const p = readPreset(Number(req.params.id));
      if (!p) return res.status(404).json({ error: "预设不存在" });
      const body = req.body as {
        frameIds?: number[];
        action?: string;
        included?: boolean;
        imageId?: number;
      };
      const ids = Array.isArray(body.frameIds) ? body.frameIds.map(Number).filter(Number.isInteger) : [];
      const action = body.action || (body.included === false ? "exclude" : "include");
      if (!ids.length && !["invert", "all"].includes(action)) {
        return res.status(400).json({ error: "未选择帧" });
      }
      const frames = readFrames(p.id);
      const setIncluded = db.prepare("UPDATE video_preset_frames SET included = ? WHERE id = ?");
      const setLocked = db.prepare("UPDATE video_preset_frames SET locked = ? WHERE id = ?");
      const tx = db.transaction(() => {
        if (action === "keepOnly") {
          db.prepare("UPDATE video_preset_frames SET included = 0 WHERE preset_id = ?").run(p.id);
          for (const id of ids) setIncluded.run(1, id);
        } else if (action === "invert") {
          db.prepare("UPDATE video_preset_frames SET included = CASE included WHEN 1 THEN 0 ELSE 1 END WHERE preset_id = ?").run(p.id);
        } else if (action === "all") {
          db.prepare("UPDATE video_preset_frames SET included = 1 WHERE preset_id = ?").run(p.id);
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
            const next = action === "lock" ? 1 : action === "unlock" ? 0 : f.locked ? 0 : 1;
            setLocked.run(next, id);
          }
        } else if (action === "delete") {
          const del = db.prepare("DELETE FROM video_preset_frames WHERE id = ?");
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
            writeFileSync(target, buf);
            db.prepare("UPDATE video_preset_frames SET image_id = ?, edited = 1 WHERE id = ?").run(imageId, id);
          }
        }
      });
      tx();
      const kept = (
        db
          .prepare("SELECT COUNT(*) c FROM video_preset_frames WHERE preset_id = ? AND included = 1")
          .get(p.id) as { c: number }
      ).c;
      const count = (
        db.prepare("SELECT COUNT(*) c FROM video_preset_frames WHERE preset_id = ?").get(p.id) as { c: number }
      ).c;
      db.prepare(
        "UPDATE video_presets SET kept_count = ?, frame_count = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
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

  // ---- 单帧实时渲染：选中帧 + 调抠图参数时立即同步画面 ----
  app.post("/api/v2f/presets/:id/frames/:frameId/render", (req, res) => {
    try {
      const p = readPreset(Number(req.params.id));
      if (!p) return res.status(404).json({ error: "预设不存在" });
      const f = readFrames(p.id).find((x) => x.id === Number(req.params.frameId));
      if (!f) return res.status(404).json({ error: "帧不存在" });
      if (f.edited) return res.status(409).json({ error: "这帧已被素材图替换，先「恢复原帧」再调参数" });
      const body = req.body as { params?: Partial<PresetParams> };
      const params: PresetParams = {
        ...parseParams(p.params),
        ...(body.params || {}),
        matte: { ...DEFAULT_MATTE, ...(body.params?.matte || {}) },
      };
      const ok = renderSingleFrame(p, f, params);
      if (!ok) return res.status(400).json({ error: "原帧文件缺失，无法重算" });
      db.prepare("UPDATE video_presets SET updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(p.id);
      const fresh = readFrames(p.id).find((x) => x.id === f.id)!;
      res.json({ frame: frameJson(p.id, fresh), preset: presetSummary(readPreset(p.id)!) });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  // ---- 帧文件 ----
  app.get("/api/v2f/presets/:id/frame/:idx", (req, res) => {
    const p = readPreset(Number(req.params.id));
    if (!p) return res.status(404).end();
    const idx = Number(req.params.idx);
    const f = readFrames(p.id).find((x) => x.idx === idx);
    const fp = f ? resolveStoredPath(f.file_path) : null;
    if (!fp || !existsSync(fp)) return res.status(404).end();
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "no-store");
    res.end(readFileSync(fp));
  });

  app.get("/api/v2f/presets/:id/raw/:idx", (req, res) => {
    const p = readPreset(Number(req.params.id));
    if (!p) return res.status(404).end();
    const idx = Number(req.params.idx);
    const f = readFrames(p.id).find((x) => x.idx === idx);
    const fp = f ? resolveStoredPath(f.raw_path) : null;
    if (!fp || !existsSync(fp)) return res.status(404).end();
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "no-store");
    res.end(readFileSync(fp));
  });

  // ---- 入库 / 导出 / 写进项目 ----
  app.post("/api/v2f/presets/:id/sync", (req, res) => {
    try {
      const p = readPreset(Number(req.params.id));
      if (!p) return res.status(404).json({ error: "预设不存在" });
      const result = syncToLibrary(p);
      res.json({ ...result, preset: presetSummary(readPreset(p.id)!) });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  app.post("/api/v2f/presets/:id/to-clip", (req, res) => {
    try {
      const p = readPreset(Number(req.params.id));
      if (!p) return res.status(404).json({ error: "预设不存在" });
      const { projectId, category, loop } = req.body as {
        projectId: number;
        category?: string;
        loop?: boolean;
      };
      const result = writeClip(p, Number(projectId), { category, loop });
      res.json({ ...result, preset: presetSummary(readPreset(p.id)!) });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  app.get("/api/v2f/presets/:id/export", async (req, res) => {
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

  app.get("/api/v2f/presets/:id/export.gif", async (req, res) => {
    try {
      const p = readPreset(Number(req.params.id));
      if (!p) return res.status(404).json({ error: "预设不存在" });
      const frames = includedFramePaths(p);
      if (!frames.length) return res.status(400).json({ error: "没有启用的帧" });
      const params = parseParams(p.params);
      const fps = Math.max(1, Math.min(50, params.fps * params.speed));
      const gif = await renderGif(p, frames, fps);
      res.setHeader("Content-Type", "image/gif");
      res.setHeader("Content-Disposition", contentDisposition(p.name, ".gif"));
      res.end(readFileSync(gif));
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });

  app.get("/api/v2f/presets/:id/export.plist", (req, res) => {
    const p = readPreset(Number(req.params.id));
    if (!p) return res.status(404).json({ error: "预设不存在" });
    const frames = includedFramePaths(p);
    if (!frames.length) return res.status(400).json({ error: "没有启用的帧" });
    const first = decodePNG(readFileSync(frames[0].path));
    const layout = layoutSheet(frames.length, first.width, first.height, 4096);
    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    res.setHeader("Content-Disposition", contentDisposition(p.name, ".plist"));
    res.end(buildPlist("spritesheet.png", layout, frames.length));
  });

  app.get("/api/v2f/presets/:id/export.tres", (req, res) => {
    const p = readPreset(Number(req.params.id));
    if (!p) return res.status(404).json({ error: "预设不存在" });
    const params = parseParams(p.params);
    const fps = Math.max(1, Math.min(50, params.fps * params.speed));
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Content-Disposition", contentDisposition(p.name, ".tres"));
    res.end(buildGodotTres(safeFileName(p.name), p.kept_count || p.frame_count, fps, true));
  });

  app.post("/api/v2f/presets/:id/purge-raw", (req, res) => {
    const p = readPreset(Number(req.params.id));
    if (!p) return res.status(404).json({ error: "预设不存在" });
    purgeDir(rawDir(p.id));
    res.json({ ok: true });
  });

  // ---- 兼容旧任务接口（外部旧链接仍可打开帧） ----
  app.get("/api/video/jobs/:id/frame/:idx", (req, res) => {
    res.redirect(`/api/v2f/presets/${Number(req.params.id)}/frame/${Number(req.params.idx)}`);
  });
}
