// ============================================================
// 视频剪辑台：精准分割 / 多段拼接 / 异步导出
//
// 设计要点：
//  - 项目 + 片段：分割项目一个源视频切成多段；拼接项目多个源视频按顺序排列。
//  - 所有裁剪时间都以「源视频绝对时间」保存，导出时再 re-encode，避免关键帧误差。
//  - 导出任务落库，后台排队执行，前端轮询进度；服务重启会把未完成任务标为中断。
// ============================================================
import type { Express, Request, Response } from "express";
import { spawn, type ChildProcess } from "node:child_process";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import {
  db,
  getVideo,
  resolveStoredPath,
  type VideoRow,
} from "./db.js";
import { assertFfmpeg, ffmpegPath, probeVideo, type VideoInfo } from "./ffmpeg.js";

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const VE_DIR = resolve(PROJECT_ROOT, "data", "ve");
const JOBS_DIR = resolve(VE_DIR, "jobs");
mkdirSync(JOBS_DIR, { recursive: true });

// ============ Schema ============
db.exec(`
CREATE TABLE IF NOT EXISTS ve_projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'split',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ve_clips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  source_video_id INTEGER,
  source_path TEXT NOT NULL,
  source_name TEXT,
  source_duration REAL NOT NULL DEFAULT 0,
  name TEXT NOT NULL,
  in_time REAL NOT NULL DEFAULT 0,
  out_time REAL NOT NULL DEFAULT 0,
  duration REAL NOT NULL DEFAULT 0,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  fps REAL NOT NULL DEFAULT 24,
  has_audio INTEGER NOT NULL DEFAULT -1,
  enabled INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ve_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER,
  target TEXT NOT NULL DEFAULT 'separate',
  params TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  progress INTEGER NOT NULL DEFAULT 0,
  status_text TEXT,
  error TEXT,
  output_dir TEXT,
  files TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_ve_clips_project ON ve_clips(project_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_ve_jobs_project ON ve_jobs(project_id, id);
`);

// ============ 类型 ============
interface ProjectRow {
  id: number;
  name: string;
  mode: "split" | "merge";
  created_at: string;
  updated_at: string;
}

interface ClipRow {
  id: number;
  project_id: number;
  source_video_id: number | null;
  source_path: string;
  source_name: string | null;
  source_duration: number;
  name: string;
  in_time: number;
  out_time: number;
  duration: number;
  width: number;
  height: number;
  fps: number;
  has_audio: number;
  enabled: number;
  sort_order: number;
}

interface JobRow {
  id: number;
  project_id: number | null;
  target: "separate" | "merge";
  params: string | null;
  status: string;
  progress: number;
  status_text: string | null;
  error: string | null;
  output_dir: string | null;
  files: string | null;
  created_at: string;
  updated_at: string;
}

interface ClipOut {
  id: number;
  projectId: number;
  sourceVideoId: number | null;
  sourceName: string;
  sourcePathOk: boolean;
  sourceDuration: number;
  name: string;
  inTime: number;
  outTime: number;
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean | null;
  enabled: boolean;
  sortOrder: number;
  fileUrl: string | null;
  thumbUrl: string | null;
  missing: boolean;
}

interface OutputSpec {
  width: number;
  height: number;
  fps: number;
}

interface ExportParams {
  clipIds?: number[];
  target: "separate" | "merge";
  codec: "h264" | "copy";
  crf: number;
  preset: string;
  width: number;
  height: number;
  fps: number;
  keepAudio: boolean;
  filename: string;
}

interface JobFile {
  index: number;
  name: string;
  relPath: string;
  size: number;
  duration: number;
}

// ============ 基础工具 ============
const round3 = (n: number) => Math.round(n * 1000) / 1000;
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

function parseId(raw: unknown): number | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
}

function readId(req: Request, res: Response): number | null {
  const id = parseId(req.params.id);
  if (id === null) {
    res.status(400).json({ error: "无效的 id" });
    return null;
  }
  return id;
}

/** 文件名安全化（保留中文，去掉 Windows 非法字符） */
function cleanName(raw: string, fallback = "视频"): string {
  const s = String(raw || "")
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return s || fallback;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function touchProject(projectId: number) {
  db.prepare("UPDATE ve_projects SET updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(projectId);
}

function getProjectRow(id: number): ProjectRow | undefined {
  return db.prepare("SELECT * FROM ve_projects WHERE id = ?").get(id) as ProjectRow | undefined;
}

function getClipRow(id: number): ClipRow | undefined {
  return db.prepare("SELECT * FROM ve_clips WHERE id = ?").get(id) as ClipRow | undefined;
}

function listClipRows(projectId: number): ClipRow[] {
  return db
    .prepare("SELECT * FROM ve_clips WHERE project_id = ? ORDER BY sort_order, id")
    .all(projectId) as ClipRow[];
}

function listProjects(): ProjectRow[] {
  return db
    .prepare("SELECT * FROM ve_projects ORDER BY datetime(updated_at) DESC, id DESC")
    .all() as ProjectRow[];
}

/** 源视频路径：优先读素材库最新路径，素材被删后回退到片段快照路径 */
function clipSourcePath(c: ClipRow): string | null {
  const v = c.source_video_id ? getVideo(c.source_video_id) : undefined;
  return resolveStoredPath(v?.file_path || c.source_path);
}

function clipSourceVideo(c: ClipRow): VideoRow | undefined {
  return c.source_video_id ? getVideo(c.source_video_id) : undefined;
}

function clipOut(c: ClipRow): ClipOut {
  const v = clipSourceVideo(c);
  const abs = clipSourcePath(c);
  const ok = !!abs && existsSync(abs);
  const width = v?.width || c.width || 0;
  const height = v?.height || c.height || 0;
  const fps = v?.fps || c.fps || 24;
  const sourceDuration = v?.duration || c.source_duration || 0;
  return {
    id: c.id,
    projectId: c.project_id,
    sourceVideoId: v?.id ?? c.source_video_id ?? null,
    sourceName: v?.name || c.source_name || "未知源",
    sourcePathOk: ok,
    sourceDuration,
    name: c.name,
    inTime: round3(c.in_time),
    outTime: round3(c.out_time),
    duration: round3(c.duration),
    width,
    height,
    fps,
    hasAudio: c.has_audio < 0 ? null : !!c.has_audio,
    enabled: !!c.enabled,
    sortOrder: c.sort_order,
    fileUrl: ok
      ? v
        ? `/api/files/video/${v.id}/file`
        : `/api/ve/clips/${c.id}/source`
      : null,
    thumbUrl: v ? `/api/files/video/${v.id}/thumb` : null,
    missing: !ok,
  };
}

function projectOut(p: ProjectRow, withClips: boolean) {
  const clips = listClipRows(p.id);
  const enabled = clips.filter((c) => c.enabled);
  const totalDuration = round3(clips.reduce((s, c) => s + (c.duration || 0), 0));
  const outputDuration = round3(enabled.reduce((s, c) => s + (c.duration || 0), 0));
  const first = enabled[0] || clips[0];
  const base = {
    id: p.id,
    name: p.name,
    mode: p.mode,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
    clipCount: clips.length,
    enabledCount: enabled.length,
    totalDuration,
    outputDuration,
    width: first?.width || 0,
    height: first?.height || 0,
    fps: first?.fps || 0,
    missingCount: clips.filter((c) => !clipSourcePath(c) || !existsSync(clipSourcePath(c) || "")).length,
    coverUrl: clips[0] ? clipOut(clips[0]).thumbUrl : null,
  };
  if (!withClips) return base;
  return { ...base, clips: clips.map(clipOut) };
}

function jobOut(row: JobRow, projectName?: string) {
  let files: JobFile[] = [];
  try {
    files = row.files ? (JSON.parse(row.files) as JobFile[]) : [];
  } catch {
    files = [];
  }
  return {
    id: row.id,
    projectId: row.project_id,
    projectName: projectName || "",
    target: row.target,
    status: row.status,
    progress: row.progress,
    statusText: row.status_text || "",
    error: row.error || "",
    files,
    zipUrl: files.length ? `/api/ve/jobs/${row.id}/zip` : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function getJobRow(id: number): JobRow | undefined {
  return db.prepare("SELECT * FROM ve_jobs WHERE id = ?").get(id) as JobRow | undefined;
}

// ============ 源信息探测 ============
const infoCache = new Map<string, VideoInfo>();

async function ensureSourceInfo(clip: ClipRow): Promise<{ abs: string; info: VideoInfo }> {
  const abs = clipSourcePath(clip);
  if (!abs || !existsSync(abs)) throw new Error(`源文件不存在：${clip.name}`);
  const cached = infoCache.get(abs);
  if (cached) return { abs, info: cached };
  const info = await probeVideo(abs);
  infoCache.set(abs, info);
  return { abs, info };
}

/** 添加片段前补齐素材库元信息（历史视频 duration 可能为 0） */
async function ensureVideoMeta(v: VideoRow): Promise<{ abs: string; info: VideoInfo }> {
  const abs = resolveStoredPath(v.file_path);
  if (!abs || !existsSync(abs)) throw new Error("视频文件不存在");
  const cached = infoCache.get(abs);
  if (cached) return { abs, info: cached };
  // 素材库已有完整元信息时不再启动 ffmpeg。Windows 上首个 ffmpeg 进程会被安全软件
  // 扫描可执行文件和视频头，实测能卡 7–14 秒；添加片段只是编辑，没必要为 hasAudio 付这个代价。
  // hasAudio 仅作占位，真正导出前 export 分支会重新 probe 一次。
  if (v.duration > 0 && v.width > 0 && v.height > 0) {
    const info: VideoInfo = {
      width: v.width,
      height: v.height,
      fps: v.fps || 24,
      duration: v.duration,
      frames: Math.max(1, Math.round(v.duration * (v.fps || 24))),
      codec: "h264",
      hasAudio: true,
    };
    infoCache.set(abs, info);
    return { abs, info };
  }
  // 历史视频缺元信息时才探测一次
  const info = await probeVideo(abs);
  infoCache.set(abs, info);
  if (
    !v.duration ||
    !v.width ||
    !v.height ||
    Math.abs(v.duration - info.duration) > 0.05 ||
    Math.abs((v.fps || 0) - info.fps) > 0.05
  ) {
    db.prepare(
      "UPDATE video_sources SET width=?, height=?, fps=?, duration=?, frames=?, updated_at=CURRENT_TIMESTAMP WHERE id=?"
    ).run(
      info.width,
      info.height,
      info.fps,
      info.duration,
      Math.max(1, Math.round(info.duration * info.fps)),
      v.id
    );
  }
  return { abs, info };
}

// ============ 任务状态 ============
const cancelledJobs = new Set<number>();
const activeProcs = new Map<number, ChildProcess>();
const jobQueue: number[] = [];
let activeCount = 0;
const MAX_ACTIVE = 2;

function setJob(
  id: number,
  patch: Partial<Pick<JobRow, "status" | "progress" | "status_text" | "error" | "files">>
) {
  const fields: string[] = [];
  const values: any[] = [];
  if (patch.status !== undefined) {
    fields.push("status=?");
    values.push(patch.status);
  }
  if (patch.progress !== undefined) {
    fields.push("progress=?");
    values.push(clamp(Math.round(patch.progress), 0, 100));
  }
  if (patch.status_text !== undefined) {
    fields.push("status_text=?");
    values.push(patch.status_text);
  }
  if (patch.error !== undefined) {
    fields.push("error=?");
    values.push(patch.error);
  }
  if (patch.files !== undefined) {
    fields.push("files=?");
    values.push(patch.files);
  }
  if (!fields.length) return;
  fields.push("updated_at=CURRENT_TIMESTAMP");
  values.push(id);
  db.prepare(`UPDATE ve_jobs SET ${fields.join(", ")} WHERE id=?`).run(...values);
}

function enqueueJob(id: number) {
  jobQueue.push(id);
  pumpQueue();
}

function pumpQueue() {
  while (activeCount < MAX_ACTIVE && jobQueue.length > 0) {
    const id = jobQueue.shift()!;
    if (cancelledJobs.has(id)) {
      cancelledJobs.delete(id);
      setJob(id, { status: "error", progress: 0, status_text: "已取消", error: "已取消" });
      continue;
    }
    activeCount++;
    void runJob(id)
      .catch((e) => {
        const msg = cancelledJobs.has(id) ? "已取消" : (e as Error).message || "导出失败";
        setJob(id, {
          status: "error",
          status_text: cancelledJobs.has(id) ? "已取消" : "导出失败",
          error: msg.slice(0, 800),
        });
      })
      .finally(() => {
        activeCount--;
        cancelledJobs.delete(id);
        pumpQueue();
      });
  }
}

function cancelJob(id: number): boolean {
  const row = getJobRow(id);
  if (!row) return false;
  if (row.status === "ready" || row.status === "error") return true;
  cancelledJobs.add(id);
  const idx = jobQueue.indexOf(id);
  if (idx >= 0) jobQueue.splice(idx, 1);
  const proc = activeProcs.get(id);
  if (proc) {
    try {
      proc.kill();
    } catch {
      /* ignore */
    }
  }
  setJob(id, { status: "error", status_text: "已取消", error: "已取消" });
  return true;
}

// ============ ffmpeg 执行 ============
function runFfmpeg(
  jobId: number,
  args: string[],
  onProgress?: (p: number) => void
): Promise<void> {
  return new Promise((resolveP, reject) => {
    if (cancelledJobs.has(jobId)) {
      reject(new Error("任务已取消"));
      return;
    }
    const proc = spawn(
      ffmpegPath(),
      ["-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-progress", "pipe:1", "-nostats", ...args],
      { windowsHide: true }
    );
    activeProcs.set(jobId, proc);
    let err = "";
    let outBuf = "";
    proc.stderr.on("data", (d) => {
      err += d.toString();
      if (err.length > 12000) err = err.slice(-12000);
    });
    proc.stdout.on("data", (d) => {
      if (!onProgress) return;
      outBuf += d.toString();
      const lines = outBuf.split(/\r?\n/);
      outBuf = lines.pop() || "";
      for (const line of lines) {
        const m = line.match(/^out_time_us=(\d+)/);
        if (m) {
          const sec = Number(m[1]) / 1_000_000;
          if (Number.isFinite(sec)) onProgress(sec);
        }
      }
    });
    proc.on("error", (e) => {
      activeProcs.delete(jobId);
      reject(e);
    });
    proc.on("close", (code) => {
      activeProcs.delete(jobId);
      if (cancelledJobs.has(jobId)) {
        reject(new Error("任务已取消"));
        return;
      }
      if (code === 0) resolveP();
      else reject(new Error(err.trim().slice(-900) || `ffmpeg 退出码 ${code}`));
    });
  });
}

function buildVideoFilter(spec: OutputSpec): string {
  const w = spec.width;
  const h = spec.height;
  return [
    `fps=${spec.fps}`,
    `scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=lanczos`,
    `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black`,
    "setsar=1",
    "format=yuv420p",
  ].join(",");
}

async function encodeClip(
  jobId: number,
  source: string,
  inTime: number,
  outTime: number,
  outPath: string,
  spec: OutputSpec,
  opt: { codec: "h264" | "copy"; crf: number; preset: string; keepAudio: boolean },
  hasAudio: boolean,
  onProgress?: (p: number) => void
): Promise<void> {
  const duration = Math.max(0.01, outTime - inTime);
  if (opt.codec === "copy") {
    const args: string[] = [
      "-ss",
      inTime.toFixed(3),
      "-i",
      source,
      "-t",
      duration.toFixed(3),
      "-map",
      "0:v:0",
    ];
    if (opt.keepAudio) args.push("-map", "0:a:0?");
    else args.push("-an");
    args.push(
      "-c",
      "copy",
      "-avoid_negative_ts",
      "make_zero",
      "-movflags",
      "+faststart",
      outPath
    );
    await runFfmpeg(jobId, args, (sec) => onProgress?.(clamp(sec / duration, 0, 1)));
    return;
  }

  const args: string[] = ["-ss", inTime.toFixed(3), "-i", source];
  const silentAudio = opt.keepAudio && !hasAudio;
  if (silentAudio) {
    args.push("-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=48000");
  }
  args.push("-t", duration.toFixed(3), "-map", "0:v:0");
  if (opt.keepAudio) {
    args.push("-map", hasAudio ? "0:a:0" : "1:a:0");
  } else {
    args.push("-an");
  }
  args.push(
    "-vf",
    buildVideoFilter(spec),
    "-c:v",
    "libx264",
    "-preset",
    opt.preset,
    "-crf",
    String(opt.crf),
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-ar",
    "48000",
    "-ac",
    "2",
    "-movflags",
    "+faststart"
  );
  if (silentAudio) args.push("-shortest");
  args.push(outPath);
  await runFfmpeg(jobId, args, (sec) => onProgress?.(clamp(sec / duration, 0, 1)));
}

function chooseSpec(clips: ClipOut[], params: ExportParams): OutputSpec {
  const first = clips.find((c) => c.width > 0 && c.height > 0);
  let width = Number(params.width) || first?.width || 1280;
  let height = Number(params.height) || first?.height || 720;
  // 只填了一边时按首个源比例补齐
  if (params.width && !params.height && first) {
    height = Math.round((params.width * first.height) / first.width);
  }
  if (params.height && !params.width && first) {
    width = Math.round((params.height * first.width) / first.height);
  }
  width = clamp(Math.round(width / 2) * 2, 16, 7680);
  height = clamp(Math.round(height / 2) * 2, 16, 4320);
  const fps = clamp(Number(params.fps) || first?.fps || 30, 1, 120);
  return { width, height, fps: Math.round(fps * 1000) / 1000 };
}

function fileMime(abs: string): string {
  const ext = extname(abs).toLowerCase();
  if (ext === ".webm") return "video/webm";
  if (ext === ".mov") return "video/quicktime";
  if (ext === ".mkv") return "video/x-matroska";
  if (ext === ".avi") return "video/x-msvideo";
  if (ext === ".m4v") return "video/x-m4v";
  return "video/mp4";
}

function contentDisposition(name: string, inline = false): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "video.mp4";
  return `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(
    name
  )}`;
}

/** 支持 Range 的本地文件流（预览/下载共用） */
function streamFile(req: Request, res: Response, abs: string, name: string, inline = false) {
  if (!existsSync(abs)) return res.status(404).end();
  const stat = statSync(abs);
  const total = stat.size;
  const range = req.headers.range;
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Content-Type", fileMime(abs));
  res.setHeader("Content-Disposition", contentDisposition(name, inline));
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    if (m) {
      const start = m[1] ? Number(m[1]) : 0;
      const end = m[2] ? Number(m[2]) : total - 1;
      if (start >= total || end < start) {
        res.status(416).setHeader("Content-Range", `bytes */${total}`).end();
        return;
      }
      const safeEnd = Math.min(end, total - 1);
      res.status(206);
      res.setHeader("Content-Range", `bytes ${start}-${safeEnd}/${total}`);
      res.setHeader("Content-Length", safeEnd - start + 1);
      createReadStream(abs, { start, end: safeEnd }).pipe(res);
      return;
    }
  }
  res.setHeader("Content-Length", total);
  createReadStream(abs).pipe(res);
}

// ============ 导出任务执行 ============
async function runJob(jobId: number): Promise<void> {
  assertFfmpeg();
  const job = getJobRow(jobId);
  if (!job) throw new Error("任务不存在");
  if (!job.project_id) throw new Error("任务缺少项目");
  const project = getProjectRow(job.project_id);
  if (!project) throw new Error("项目已被删除");
  const params = JSON.parse(job.params || "{}") as ExportParams;
  const target = (job.target || params.target || "separate") as "separate" | "merge";

  const allClips = listClipRows(project.id);
  const wanted = Array.isArray(params.clipIds) && params.clipIds.length
    ? new Set(params.clipIds)
    : null;
  const rows = allClips.filter((c) => (wanted ? wanted.has(c.id) : !!c.enabled));
  if (!rows.length) throw new Error("没有可导出的片段");
  const clips = rows.map(clipOut);

  const outDir = job.output_dir ? resolveStoredPath(job.output_dir) : null;
  if (!outDir) throw new Error("任务输出目录缺失");
  mkdirSync(outDir, { recursive: true });

  setJob(jobId, { status: "running", progress: 1, status_text: "正在读取源视频…" });
  const spec = chooseSpec(clips, params);
  const cache = new Map<string, VideoInfo>();
  const getInfo = async (c: ClipRow) => {
    const abs = clipSourcePath(c);
    if (!abs || !existsSync(abs)) throw new Error(`源文件不存在：${c.name}`);
    if (cache.has(abs)) return cache.get(abs)!;
    const info = await probeVideo(abs);
    cache.set(abs, info);
    return info;
  };

  const totalDuration = clips.reduce((s, c) => s + Math.max(0.01, c.duration), 0);
  const base = cleanName(params.filename || project.name, project.mode === "split" ? "分割视频" : "拼接视频");

  if (target === "separate") {
    const files: JobFile[] = [];
    let done = 0;
    for (let i = 0; i < rows.length; i++) {
      const c = rows[i];
      const out = clips[i];
      if (cancelledJobs.has(jobId)) throw new Error("任务已取消");
      const src = clipSourcePath(c);
      if (!src) throw new Error(`源文件不存在：${c.name}`);
      const info = await getInfo(c);
      const dur = round3(c.duration);
      const suffix = rows.length > 1 ? `_${pad2(i + 1)}` : "";
      const filename = `${base}${suffix}.mp4`;
      setJob(jobId, {
        status: "running",
        progress: clamp((done / totalDuration) * 100, 1, 99),
        status_text: `正在导出 ${i + 1}/${rows.length}：${out.name}`,
      });
      await encodeClip(
        jobId,
        src,
        c.in_time,
        c.out_time,
        join(outDir, filename),
        spec,
        {
          codec: params.codec,
          crf: params.crf,
          preset: params.preset,
          keepAudio: params.keepAudio,
        },
        info.hasAudio,
        (p) => {
          const cur = done + dur * p;
          setJob(jobId, {
            progress: clamp((cur / totalDuration) * 100, 1, 99),
            status_text: `正在导出 ${i + 1}/${rows.length}：${out.name} ${Math.round(p * 100)}%`,
          });
        }
      );
      done += dur;
      const absOut = join(outDir, filename);
      files.push({
        index: i + 1,
        name: filename,
        relPath: `${job.output_dir}/${filename}`.replace(/\\/g, "/"),
        size: existsSync(absOut) ? statSync(absOut).size : 0,
        duration: dur,
      });
    }
    setJob(jobId, {
      status: "ready",
      progress: 100,
      status_text: `完成，共 ${files.length} 个文件`,
      files: JSON.stringify(files),
      error: "",
    });
    return;
  }

  // ---------- 拼接：先统一编码每一段，再 concat 无损封装 ----------
  const segDir = join(outDir, "_segments");
  mkdirSync(segDir, { recursive: true });
  const segPaths: string[] = [];
  let done = 0;
  for (let i = 0; i < rows.length; i++) {
    const c = rows[i];
    const out = clips[i];
    if (cancelledJobs.has(jobId)) throw new Error("任务已取消");
    const src = clipSourcePath(c);
    if (!src) throw new Error(`源文件不存在：${c.name}`);
    const info = await getInfo(c);
    const dur = round3(c.duration);
    setJob(jobId, {
      status: "running",
      progress: clamp((done / totalDuration) * 88, 1, 88),
      status_text: `正在处理第 ${i + 1}/${rows.length} 段：${out.name}`,
    });
    const seg = join(segDir, `seg_${String(i + 1).padStart(4, "0")}.mp4`);
    await encodeClip(
      jobId,
      src,
      c.in_time,
      c.out_time,
      seg,
      spec,
      {
        codec: "h264",
        crf: params.crf,
        preset: params.preset,
        keepAudio: params.keepAudio,
      },
      info.hasAudio,
      (p) => {
        const cur = done + dur * p;
        setJob(jobId, {
          progress: clamp((cur / totalDuration) * 88, 1, 90),
          status_text: `正在处理第 ${i + 1}/${rows.length} 段：${out.name} ${Math.round(p * 100)}%`,
        });
      }
    );
    segPaths.push(seg);
    done += dur;
  }

  setJob(jobId, { progress: 92, status_text: "正在拼接…" });
  const listPath = join(segDir, "concat.txt");
  writeFileSync(
    listPath,
    segPaths
      .map((p) => `file '${p.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`)
      .join("\n"),
    "utf8"
  );
  const finalName = `${base}_合并.mp4`;
  const finalPath = join(outDir, finalName);
  const concatArgs = ["-f", "concat", "-safe", "0", "-i", listPath];
  if (!params.keepAudio) concatArgs.push("-an");
  concatArgs.push("-c", "copy", "-movflags", "+faststart", finalPath);
  try {
    await runFfmpeg(jobId, concatArgs);
  } catch (e) {
    if (cancelledJobs.has(jobId)) throw e;
    // 极少情况下不同源的 SPS/PPS 仍不一致，退化为重新编码拼接
    const fallback = ["-f", "concat", "-safe", "0", "-i", listPath];
    if (!params.keepAudio) fallback.push("-an");
    fallback.push(
      "-vf",
      buildVideoFilter(spec),
      "-c:v",
      "libx264",
      "-preset",
      params.preset,
      "-crf",
      String(params.crf),
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-movflags",
      "+faststart",
      finalPath
    );
    await runFfmpeg(jobId, fallback);
  }
  try {
    rmSync(segDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
  const files: JobFile[] = [
    {
      index: 1,
      name: finalName,
      relPath: `${job.output_dir}/${finalName}`.replace(/\\/g, "/"),
      size: existsSync(finalPath) ? statSync(finalPath).size : 0,
      duration: round3(done),
    },
  ];
  setJob(jobId, {
    status: "ready",
    progress: 100,
    status_text: "拼接完成",
    files: JSON.stringify(files),
    error: "",
  });
}

// ============ 路由 ============
export function mountVeSystem(app: Express) {
  // 启动时清理上次异常退出留下的 running/queued 任务
  const stale = db
    .prepare("SELECT id FROM ve_jobs WHERE status IN ('queued','running')")
    .all() as { id: number }[];
  for (const s of stale) {
    setJob(s.id, {
      status: "error",
      status_text: "服务重启，任务已中断",
      error: "服务重启，任务已中断",
    });
  }

  // 后台预热 ffmpeg：Windows 安全软件会扫描首次启动的 ffmpeg.exe，冷启动可达数秒。
  // 不阻塞服务启动，只让第一次导出少等一会儿。
  try {
    const warm = spawn(ffmpegPath(), ["-version"], {
      windowsHide: true,
      stdio: "ignore",
    });
    warm.on("error", () => {});
    warm.unref();
  } catch {
    /* 预热失败不影响功能，真正导出时会给出明确错误 */
  }

  // ---------- 素材库视频列表（选择器用） ----------
  app.get("/api/ve/sources", (_req, res) => {
    const rows = db
      .prepare(
        `SELECT v.*, c.name AS category_name
         FROM video_sources v LEFT JOIN categories c ON c.id = v.category_id
         ORDER BY v.id DESC`
      )
      .all() as (VideoRow & { category_name?: string })[];
    res.json(
      rows.map((v) => {
        const abs = resolveStoredPath(v.file_path);
        return {
          id: v.id,
          name: v.name,
          categoryName: v.category_name || "未分类",
          width: v.width,
          height: v.height,
          fps: v.fps,
          duration: v.duration,
          sizeBytes: v.size_bytes,
          fileUrl: `/api/files/video/${v.id}/file`,
          thumbUrl: `/api/files/video/${v.id}/thumb`,
          missing: !abs || !existsSync(abs),
        };
      })
    );
  });

  // ---------- 项目 ----------
  app.get("/api/ve/projects", (_req, res) => {
    res.json(listProjects().map((p) => projectOut(p, false)));
  });

  app.post("/api/ve/projects", (req, res) => {
    const body = req.body as { name?: string; mode?: string };
    const mode = body.mode === "merge" ? "merge" : "split";
    const name = cleanName(body.name || "", mode === "split" ? "未命名分割" : "未命名拼接");
    const info = db.prepare("INSERT INTO ve_projects (name, mode) VALUES (?, ?)").run(name, mode);
    const id = Number(info.lastInsertRowid);
    res.status(201).json(projectOut(getProjectRow(id)!, true));
  });

  app.get("/api/ve/projects/:id", (req, res) => {
    const id = readId(req, res);
    if (id === null) return;
    const p = getProjectRow(id);
    if (!p) return res.status(404).json({ error: "项目不存在" });
    res.json(projectOut(p, true));
  });

  app.patch("/api/ve/projects/:id", (req, res) => {
    const id = readId(req, res);
    if (id === null) return;
    const p = getProjectRow(id);
    if (!p) return res.status(404).json({ error: "项目不存在" });
    const { name } = req.body as { name?: string };
    if (name !== undefined) {
      const n = cleanName(name.trim(), p.name);
      if (!n) return res.status(400).json({ error: "名称不能为空" });
      db.prepare("UPDATE ve_projects SET name=?, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(n, id);
    }
    res.json(projectOut(getProjectRow(id)!, true));
  });

  app.delete("/api/ve/projects/:id", (req, res) => {
    const id = readId(req, res);
    if (id === null) return;
    const p = getProjectRow(id);
    if (!p) return res.status(404).json({ error: "项目不存在" });
    const jobs = db.prepare("SELECT * FROM ve_jobs WHERE project_id=?").all(id) as JobRow[];
    for (const j of jobs) {
      cancelJob(j.id);
      if (j.output_dir) {
        const abs = resolveStoredPath(j.output_dir);
        if (abs && existsSync(abs)) {
          try {
            rmSync(abs, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
        }
      }
    }
    db.prepare("DELETE FROM ve_jobs WHERE project_id=?").run(id);
    db.prepare("DELETE FROM ve_clips WHERE project_id=?").run(id);
    db.prepare("DELETE FROM ve_projects WHERE id=?").run(id);
    res.json({ ok: true });
  });

  // ---------- 片段 ----------
  app.post("/api/ve/projects/:id/clips", async (req, res, next) => {
    try {
      const id = readId(req, res);
      if (id === null) return;
      const p = getProjectRow(id);
      if (!p) return res.status(404).json({ error: "项目不存在" });
      const body = req.body as {
        sourceVideoId?: number;
        inTime?: number;
        outTime?: number;
        name?: string;
      };
      const videoId = parseId(body.sourceVideoId);
      if (videoId === null) return res.status(400).json({ error: "缺少 sourceVideoId" });
      const v = getVideo(videoId);
      if (!v) return res.status(404).json({ error: "视频不存在" });
      const { info } = await ensureVideoMeta(v);
      const duration = info.duration || v.duration;
      if (!(duration > 0)) return res.status(400).json({ error: "视频时长无效" });

      if (p.mode === "split") {
        const existing = listClipRows(id)[0];
        if (existing && existing.source_video_id && existing.source_video_id !== v.id) {
          return res.status(400).json({ error: "分割项目只能包含一个源视频，请新建项目" });
        }
      }

      const inT = round3(clamp(Number(body.inTime) || 0, 0, Math.max(0, duration - 0.05)));
      const rawOut = body.outTime === undefined ? duration : Number(body.outTime);
      const outT = round3(clamp(rawOut, inT + 0.03, duration));
      if (!(outT - inT >= 0.03)) {
        return res.status(400).json({ error: "片段长度至少 0.03 秒" });
      }
      const count = listClipRows(id).length;
      const fallbackName =
        p.mode === "split" ? `片段 ${pad2(count + 1)}` : cleanName(v.name, "片段");
      const name = cleanName(body.name || fallbackName, fallbackName);

      db.prepare(
        `INSERT INTO ve_clips
         (project_id, source_video_id, source_path, source_name, source_duration, name, in_time, out_time, duration, width, height, fps, has_audio, enabled, sort_order)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,?)`
      ).run(
        id,
        v.id,
        v.file_path,
        v.name,
        duration,
        name,
        inT,
        outT,
        round3(outT - inT),
        info.width || v.width,
        info.height || v.height,
        info.fps || v.fps || 24,
        info.hasAudio ? 1 : 0,
        count
      );
      touchProject(id);
      res.status(201).json(projectOut(getProjectRow(id)!, true));
    } catch (e) {
      next(e);
    }
  });

  app.patch("/api/ve/clips/:id", (req, res) => {
    const id = readId(req, res);
    if (id === null) return;
    const c = getClipRow(id);
    if (!c) return res.status(404).json({ error: "片段不存在" });
    const body = req.body as {
      name?: string;
      inTime?: number;
      outTime?: number;
      enabled?: boolean;
    };
    const srcDur = c.source_duration || 0;
    let inT = c.in_time;
    let outT = c.out_time;
    if (body.inTime !== undefined) inT = round3(clamp(Number(body.inTime), 0, Math.max(0, srcDur - 0.03)));
    if (body.outTime !== undefined) outT = round3(clamp(Number(body.outTime), 0, srcDur || Number.MAX_SAFE_INTEGER));
    if (!Number.isFinite(inT) || !Number.isFinite(outT) || outT - inT < 0.03) {
      return res.status(400).json({ error: "入点/出点无效，片段至少 0.03 秒" });
    }
    if (srcDur > 0 && outT > srcDur + 0.001) {
      return res.status(400).json({ error: "出点超出源视频时长" });
    }
    const name = body.name !== undefined ? cleanName(body.name, c.name) : c.name;
    const enabled = body.enabled !== undefined ? (body.enabled ? 1 : 0) : c.enabled;
    db.prepare(
      "UPDATE ve_clips SET name=?, in_time=?, out_time=?, duration=?, enabled=?, updated_at=CURRENT_TIMESTAMP WHERE id=?"
    ).run(name, inT, outT, round3(outT - inT), enabled, id);
    touchProject(c.project_id);
    res.json(projectOut(getProjectRow(c.project_id)!, true));
  });

  app.delete("/api/ve/clips/:id", (req, res) => {
    const id = readId(req, res);
    if (id === null) return;
    const c = getClipRow(id);
    if (!c) return res.status(404).json({ error: "片段不存在" });
    db.prepare("DELETE FROM ve_clips WHERE id=?").run(id);
    const rest = listClipRows(c.project_id);
    const tx = db.transaction((rows: ClipRow[]) => {
      rows.forEach((r, idx) =>
        db.prepare("UPDATE ve_clips SET sort_order=? WHERE id=?").run(idx, r.id)
      );
    });
    tx(rest);
    touchProject(c.project_id);
    res.json(projectOut(getProjectRow(c.project_id)!, true));
  });

  app.post("/api/ve/projects/:id/reorder", (req, res) => {
    const id = readId(req, res);
    if (id === null) return;
    const p = getProjectRow(id);
    if (!p) return res.status(404).json({ error: "项目不存在" });
    const body = req.body as { ids?: number[] };
    if (!Array.isArray(body.ids)) return res.status(400).json({ error: "ids 必须为数组" });
    const rows = listClipRows(id);
    const existing = new Set(rows.map((r) => r.id));
    const ids = body.ids.map((x) => Number(x)).filter((x) => Number.isInteger(x));
    if (ids.length !== rows.length || !ids.every((x) => existing.has(x))) {
      return res.status(400).json({ error: "排序列表必须包含项目的全部片段" });
    }
    const tx = db.transaction(() => {
      ids.forEach((clipId, idx) =>
        db.prepare("UPDATE ve_clips SET sort_order=?, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(idx, clipId)
      );
    });
    tx();
    touchProject(id);
    res.json(projectOut(getProjectRow(id)!, true));
  });

  app.post("/api/ve/projects/:id/auto-split", async (req, res, next) => {
    try {
      const id = readId(req, res);
      if (id === null) return;
      const p = getProjectRow(id);
      if (!p) return res.status(404).json({ error: "项目不存在" });
      if (p.mode !== "split") return res.status(400).json({ error: "只有分割项目可以自动分段" });
      const body = req.body as {
        sourceVideoId?: number;
        mode?: "count" | "duration";
        value?: number;
      };
      const existing = listClipRows(id)[0];
      const videoId = parseId(body.sourceVideoId) || existing?.source_video_id || null;
      if (!videoId) return res.status(400).json({ error: "请先选择源视频" });
      const v = getVideo(videoId);
      if (!v) return res.status(404).json({ error: "视频不存在" });
      const { info } = await ensureVideoMeta(v);
      const duration = info.duration || v.duration;
      if (!(duration > 0.1)) return res.status(400).json({ error: "视频时长不足以分割" });

      const mode = body.mode === "duration" ? "duration" : "count";
      let boundaries: number[] = [0];
      if (mode === "count") {
        const n = clamp(Math.round(Number(body.value) || 2), 2, 300);
        for (let i = 1; i <= n; i++) boundaries.push((duration * i) / n);
      } else {
        const seg = clamp(Number(body.value) || 1, 0.05, 3600);
        const n = Math.ceil(duration / seg - 1e-6);
        if (n > 500) return res.status(400).json({ error: "分段超过 500 个，请增大每段时长" });
        for (let i = 1; i <= n; i++) boundaries.push(Math.min(duration, i * seg));
      }
      boundaries[boundaries.length - 1] = duration;
      // 末尾过短的段并入上一段，避免无意义的 0.01 秒片段
      while (boundaries.length > 2 && duration - boundaries[boundaries.length - 2] < 0.05) {
        boundaries.splice(boundaries.length - 2, 1);
      }
      const clips: { in: number; out: number }[] = [];
      for (let i = 0; i < boundaries.length - 1; i++) {
        const a = round3(boundaries[i]);
        const b = round3(boundaries[i + 1]);
        if (b - a >= 0.03) clips.push({ in: a, out: b });
      }
      if (!clips.length) return res.status(400).json({ error: "没有产生有效片段" });

      const tx = db.transaction(() => {
        db.prepare("DELETE FROM ve_clips WHERE project_id=?").run(id);
        clips.forEach((seg, idx) => {
          const cn = `片段 ${pad2(idx + 1)}`;
          db.prepare(
            `INSERT INTO ve_clips
             (project_id, source_video_id, source_path, source_name, source_duration, name, in_time, out_time, duration, width, height, fps, has_audio, enabled, sort_order)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,?)`
          ).run(
            id,
            v.id,
            v.file_path,
            v.name,
            duration,
            cn,
            seg.in,
            seg.out,
            round3(seg.out - seg.in),
            info.width || v.width,
            info.height || v.height,
            info.fps || v.fps || 24,
            info.hasAudio ? 1 : 0,
            idx
          );
        });
      });
      tx();
      touchProject(id);
      res.json(projectOut(getProjectRow(id)!, true));
    } catch (e) {
      next(e);
    }
  });

  app.post("/api/ve/projects/:id/split-clip", (req, res) => {
    const id = readId(req, res);
    if (id === null) return;
    const p = getProjectRow(id);
    if (!p) return res.status(404).json({ error: "项目不存在" });
    if (p.mode !== "split") return res.status(400).json({ error: "只有分割项目支持在时间轴切段" });
    const body = req.body as { clipId?: number; time?: number };
    const clipId = parseId(body.clipId);
    if (clipId === null) return res.status(400).json({ error: "缺少 clipId" });
    const c = getClipRow(clipId);
    if (!c || c.project_id !== id) return res.status(404).json({ error: "片段不存在" });
    const time = round3(Number(body.time));
    if (!Number.isFinite(time) || time <= c.in_time + 0.03 || time >= c.out_time - 0.03) {
      return res.status(400).json({ error: "切点必须距离片段两端至少 0.03 秒" });
    }
    const oldOut = c.out_time;
    const tx = db.transaction(() => {
      db.prepare("UPDATE ve_clips SET out_time=?, duration=?, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(
        time,
        round3(time - c.in_time),
        c.id
      );
      db.prepare("UPDATE ve_clips SET sort_order=sort_order+1 WHERE project_id=? AND sort_order>?").run(
        id,
        c.sort_order
      );
      db.prepare(
        `INSERT INTO ve_clips
         (project_id, source_video_id, source_path, source_name, source_duration, name, in_time, out_time, duration, width, height, fps, has_audio, enabled, sort_order)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).run(
        id,
        c.source_video_id,
        c.source_path,
        c.source_name,
        c.source_duration,
        `${c.name} B`,
        time,
        oldOut,
        round3(oldOut - time),
        c.width,
        c.height,
        c.fps,
        c.has_audio,
        c.enabled,
        c.sort_order + 1
      );
    });
    tx();
    touchProject(id);
    res.json(projectOut(getProjectRow(id)!, true));
  });

  // ---------- 源文件 / 缩略图 ----------
  app.get("/api/ve/clips/:id/source", (req, res) => {
    const id = readId(req, res);
    if (id === null) return;
    const c = getClipRow(id);
    if (!c) return res.status(404).end();
    const abs = clipSourcePath(c);
    if (!abs) return res.status(404).end();
    streamFile(req, res, abs, basename(abs), true);
  });

  app.get("/api/ve/clips/:id/thumb", (req, res) => {
    const id = readId(req, res);
    if (id === null) return;
    const c = getClipRow(id);
    if (!c) return res.status(404).end();
    const v = clipSourceVideo(c);
    if (v) return res.redirect(`/api/files/video/${v.id}/thumb`);
    res.status(404).end();
  });

  // ---------- 导出 ----------
  app.post("/api/ve/projects/:id/export", (req, res) => {
    const id = readId(req, res);
    if (id === null) return;
    const p = getProjectRow(id);
    if (!p) return res.status(404).json({ error: "项目不存在" });
    const body = req.body as Partial<ExportParams> & { clipIds?: number[] };
    const target = body.target === "merge" ? "merge" : "separate";
    const codec = body.codec === "copy" ? "copy" : "h264";
    if (target === "merge" && codec === "copy") {
      return res.status(400).json({ error: "拼接模式需要使用精确重编码" });
    }
    const rows = listClipRows(id);
    const ids = Array.isArray(body.clipIds)
      ? body.clipIds.map((x) => Number(x)).filter((x) => Number.isInteger(x))
      : [];
    const chosen =
      ids.length > 0
        ? rows.filter((c) => ids.includes(c.id))
        : rows.filter((c) => !!c.enabled);
    if (!chosen.length) return res.status(400).json({ error: "没有可导出的片段" });
    if (chosen.some((c) => !clipSourcePath(c))) {
      return res.status(400).json({ error: "有片段的源文件已丢失，请先移除或替换" });
    }
    const params: ExportParams = {
      clipIds: chosen.map((c) => c.id),
      target,
      codec,
      crf: clamp(Math.round(Number(body.crf) || 20), 14, 32),
      preset: ["ultrafast", "veryfast", "fast", "medium", "slow"].includes(String(body.preset))
        ? String(body.preset)
        : "medium",
      width: clamp(Math.round(Number(body.width) || 0), 0, 7680),
      height: clamp(Math.round(Number(body.height) || 0), 0, 4320),
      fps: clamp(Number(body.fps) || 0, 0, 120),
      keepAudio: body.keepAudio !== false,
      filename: cleanName(body.filename || p.name, p.mode === "split" ? "分割视频" : "拼接视频"),
    };
    const info = db
      .prepare("INSERT INTO ve_jobs (project_id, target, params, status, progress, status_text) VALUES (?,?,?,?,?,?)")
      .run(id, target, JSON.stringify(params), "queued", 0, "排队中");
    const jobId = Number(info.lastInsertRowid);
    const relDir = `data/ve/jobs/job_${jobId}`;
    const absDir = resolve(PROJECT_ROOT, relDir);
    mkdirSync(absDir, { recursive: true });
    db.prepare("UPDATE ve_jobs SET output_dir=?, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(relDir, jobId);
    enqueueJob(jobId);
    res.status(202).json({ job: jobOut(getJobRow(jobId)!, p.name) });
  });

  app.get("/api/ve/projects/:id/jobs", (req, res) => {
    const id = readId(req, res);
    if (id === null) return;
    const p = getProjectRow(id);
    if (!p) return res.status(404).json({ error: "项目不存在" });
    const rows = db
      .prepare("SELECT * FROM ve_jobs WHERE project_id=? ORDER BY id DESC LIMIT 30")
      .all(id) as JobRow[];
    res.json(rows.map((j) => jobOut(j, p.name)));
  });

  app.get("/api/ve/jobs/:id", (req, res) => {
    const id = readId(req, res);
    if (id === null) return;
    const j = getJobRow(id);
    if (!j) return res.status(404).json({ error: "任务不存在" });
    const p = j.project_id ? getProjectRow(j.project_id) : undefined;
    res.json(jobOut(j, p?.name));
  });

  app.post("/api/ve/jobs/:id/cancel", (req, res) => {
    const id = readId(req, res);
    if (id === null) return;
    if (!cancelJob(id)) return res.status(404).json({ error: "任务不存在" });
    res.json({ ok: true });
  });

  app.delete("/api/ve/jobs/:id", (req, res) => {
    const id = readId(req, res);
    if (id === null) return;
    const j = getJobRow(id);
    if (!j) return res.status(404).json({ error: "任务不存在" });
    if (j.status === "running" || j.status === "queued") {
      return res.status(400).json({ error: "任务正在执行，请先取消" });
    }
    if (j.output_dir) {
      const abs = resolveStoredPath(j.output_dir);
      if (abs && existsSync(abs)) {
        try {
          rmSync(abs, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }
    db.prepare("DELETE FROM ve_jobs WHERE id=?").run(id);
    res.json({ ok: true });
  });

  app.get("/api/ve/jobs/:id/file/:index", (req, res) => {
    const id = readId(req, res);
    if (id === null) return;
    const j = getJobRow(id);
    if (!j) return res.status(404).json({ error: "任务不存在" });
    let files: JobFile[] = [];
    try {
      files = j.files ? (JSON.parse(j.files) as JobFile[]) : [];
    } catch {
      files = [];
    }
    const idx = Number(req.params.index);
    const f = files[idx - 1];
    if (!f) return res.status(404).json({ error: "文件不存在" });
    const abs = resolveStoredPath(f.relPath);
    if (!abs) return res.status(404).json({ error: "文件不存在" });
    const inline = req.query.inline === "1" || req.query.inline === "true";
    streamFile(req, res, abs, f.name, inline);
  });

  app.get("/api/ve/jobs/:id/zip", async (req, res, next) => {
    try {
      const id = readId(req, res);
      if (id === null) return;
      const j = getJobRow(id);
      if (!j) return res.status(404).json({ error: "任务不存在" });
      let files: JobFile[] = [];
      try {
        files = j.files ? (JSON.parse(j.files) as JobFile[]) : [];
      } catch {
        files = [];
      }
      if (!files.length) return res.status(400).json({ error: "没有可打包的文件" });
      const p = j.project_id ? getProjectRow(j.project_id) : undefined;
      const zip = new JSZip();
      for (const f of files) {
        const abs = resolveStoredPath(f.relPath);
        if (abs && existsSync(abs)) zip.file(f.name, createReadStream(abs));
      }
      const zipName = `${cleanName(p?.name || "视频导出")}_导出.zip`;
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", contentDisposition(zipName));
      zip
        .generateNodeStream({ type: "nodebuffer", streamFiles: true })
        .on("error", (e) => next(e))
        .pipe(res);
    } catch (e) {
      next(e);
    }
  });
}
