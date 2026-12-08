// ============================================================
// ffmpeg 封装：探测视频信息、按时间轴解码出原始 RGBA 帧、合成 GIF
//
// 为什么不用前端 <video> 抽帧？
//   1) 浏览器 seek 取帧不准（关键帧对齐/解码器插值），抽出来的帧数对不上；
//   2) 逐帧 seek 极慢，120 帧要几十秒；
//   3) 服务端一次解码就能拿到精确的时间戳序列，抽帧/变帧率都可控。
//
// ffmpeg 二进制固化在 runtime/ffmpeg/ffmpeg.exe，跟着项目走，换电脑不用装。
// ============================================================
import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "..");

/** 按优先级找 ffmpeg：环境变量 → 项目 runtime → 系统 PATH → 本机 ComfyUI 兜底 */
export function resolveFfmpeg(): string {
  const candidates = [
    process.env.SLICELAB_FFMPEG,
    resolve(PROJECT_ROOT, "runtime", "ffmpeg", "ffmpeg.exe"),
    resolve(PROJECT_ROOT, "runtime", "ffmpeg", "ffmpeg"),
    "ffmpeg",
  ].filter(Boolean) as string[];

  for (const c of candidates) {
    if (c === "ffmpeg") return c; // 交给系统 PATH，运行时若不存在会直接报错
    if (existsSync(c)) return c;
  }
  return "ffmpeg";
}

let cachedFfmpeg: string | null = null;
export function ffmpegPath(): string {
  if (!cachedFfmpeg) cachedFfmpeg = resolveFfmpeg();
  return cachedFfmpeg;
}

export function ffmpegReady(): boolean {
  const p = ffmpegPath();
  return p === "ffmpeg" ? true : existsSync(p);
}

export interface VideoInfo {
  width: number;
  height: number;
  fps: number;
  duration: number;
  /** 估算总帧数（duration * fps） */
  frames: number;
  codec: string;
  hasAudio: boolean;
}

/** 用 `ffmpeg -i` 的 stderr 解析元信息（不依赖 ffprobe，包体只带一个 exe） */
export function probeVideo(file: string): Promise<VideoInfo> {
  return new Promise((resolveP, reject) => {
    // -nostdin / 关闭 stdin：ffmpeg 会把管道 stdin 当成交互输入，进程迟迟不退出，
    // 实测一次 10 秒视频的探测会被拖到 8 秒以上；直接给 /dev/null 后 <200ms。
    const args = ["-nostdin", "-hide_banner", "-i", file];
    const p = spawn(ffmpegPath(), args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let err = "";
    p.stderr.on("data", (d) => (err += d.toString()));
    p.on("error", reject);
    p.on("close", () => {
      const durMatch = err.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
      const stream = err.split("\n").find((l) => l.includes("Stream #") && l.includes("Video:"));
      if (!durMatch || !stream) {
        reject(new Error("无法解析视频信息，可能不是有效的视频文件"));
        return;
      }
      const duration =
        Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3]);

      const sizeMatch = stream.match(/(\d{2,5})x(\d{2,5})/);
      const width = sizeMatch ? Number(sizeMatch[1]) : 0;
      const height = sizeMatch ? Number(sizeMatch[2]) : 0;

      // 帧率有三种写法：24 fps / 29.97 tbr / 30k tbn，优先取 fps
      let fps = 0;
      const fpsMatch = stream.match(/([\d.]+)\s*fps/);
      const tbrMatch = stream.match(/([\d.]+)\s*tbr/);
      if (fpsMatch) fps = Number(fpsMatch[1]);
      else if (tbrMatch) fps = Number(tbrMatch[1]);
      if (!fps || !isFinite(fps)) fps = 24;

      const codecMatch = stream.match(/Video:\s*([a-zA-Z0-9_]+)/);
      const hasAudio = /Stream #.*Audio:/.test(err);

      resolveP({
        width,
        height,
        fps: Math.round(fps * 100) / 100,
        duration: Math.round(duration * 1000) / 1000,
        frames: Math.max(1, Math.round(duration * fps)),
        codec: codecMatch ? codecMatch[1] : "unknown",
        hasAudio,
      });
    });
  });
}

export interface DecodeOptions {
  /** 起始时间（秒） */
  start: number;
  /** 结束时间（秒），<=start 表示到结尾 */
  end: number;
  /** 采样帧率（每秒取多少帧） */
  fps: number;
  /** 是否需要缩放（0/undefined 表示保持原尺寸） */
  scaleWidth?: number;
  scaleHeight?: number;
}

export interface DecodedFrame {
  index: number;
  /** 该帧在视频里的时间戳（秒） */
  time: number;
  data: Buffer; // RGBA
}

/**
 * 按 fps 采样解码出 RGBA 帧。
 * 通过 `-vf fps=N` 让 ffmpeg 精确重采样时间轴：采样点固定为 t = start + k/fps，
 * 与视频原始帧率无关，这样 24fps 的源抽 12fps 就是标准的帧步进。
 */
export async function decodeFrames(
  file: string,
  opts: DecodeOptions,
  onFrame?: (frame: DecodedFrame) => void | Promise<void>
): Promise<{ frames: DecodedFrame[]; width: number; height: number }> {
  const info = await probeVideo(file);
  const width = opts.scaleWidth || info.width;
  const height = opts.scaleHeight || info.height;
  if (!width || !height) throw new Error("视频分辨率解析失败");

  const start = Math.max(0, Math.min(opts.start, info.duration));
  const end = opts.end > start ? Math.min(opts.end, info.duration) : info.duration;
  const dur = Math.max(0.001, end - start);
  const fps = Math.max(0.5, Math.min(opts.fps, 120));

  const args = [
    "-hide_banner",
    "-loglevel", "error",
    "-ss", start.toFixed(3),
    "-i", file,
    "-t", dur.toFixed(3),
    "-an",
    "-vf", `fps=${fps},scale=${width}:${height}:flags=lanczos`,
    "-f", "rawvideo",
    "-pix_fmt", "rgba",
    "-",
  ];

  const frameSize = width * height * 4;

  return new Promise((resolveP, reject) => {
    const p = spawn(ffmpegPath(), args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const frames: DecodedFrame[] = [];
    let pending: Buffer[] = [];
    let pendingLen = 0;
    let stderr = "";
    let index = 0;

    p.stderr.on("data", (d) => {
      stderr += d.toString();
      if (stderr.length > 8000) stderr = stderr.slice(-4000);
    });
    p.on("error", (e) => reject(e));

    p.stdout.on("data", (chunk: Buffer) => {
      pending.push(chunk);
      pendingLen += chunk.length;
      while (pendingLen >= frameSize) {
        const all = pending.length === 1 ? pending[0] : Buffer.concat(pending, pendingLen);
        const data = all.subarray(0, frameSize);
        const rest = all.subarray(frameSize);
        pending = rest.length ? [Buffer.from(rest)] : [];
        pendingLen = rest.length;

        const frame: DecodedFrame = {
          index,
          time: start + index / fps,
          data: Buffer.from(data),
        };
        frames.push(frame);
        if (onFrame) {
          try {
            onFrame(frame);
          } catch { /* 回调异常不影响解码 */ }
        }
        index++;
      }
    });

    p.on("close", (code) => {
      if (code !== 0 && frames.length === 0) {
        reject(new Error(`ffmpeg 解码失败：${stderr.trim().slice(-400) || `exit ${code}`}`));
        return;
      }
      resolveP({ frames, width, height });
    });
  });
}

/**
 * 按 fps 采样，直接把帧写成 PNG 序列（内存安全版）。
 * 一次性解码 120 帧的 RGBA 会占 240MB，直接让 ffmpeg 落盘更稳，也更快。
 */
export function decodeToPngSeq(
  file: string,
  opts: DecodeOptions & { outDir: string; width: number; height: number }
): Promise<{ count: number }> {
  return new Promise((resolveP, reject) => {
    const start = Math.max(0, opts.start);
    const dur = opts.end > start ? opts.end - start : 0;
    const fps = Math.max(0.5, Math.min(opts.fps, 120));
    const args = [
      "-hide_banner",
      "-loglevel", "error",
      "-ss", start.toFixed(3),
      "-i", file,
      ...(dur > 0 ? ["-t", dur.toFixed(3)] : []),
      "-an",
      "-vf", `fps=${fps},scale=${Math.round(opts.width)}:${Math.round(opts.height)}:flags=lanczos`,
      "-pix_fmt", "rgba",
      "-start_number", "1",
      "-y",
      resolve(opts.outDir, "%04d.png"),
    ];
    const p = spawn(ffmpegPath(), args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let err = "";
    p.stderr.on("data", (d) => (err += d.toString()));
    p.on("error", reject);
    p.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`ffmpeg 抽帧失败：${err.trim().slice(-400) || `exit ${code}`}`));
        return;
      }
      resolveP({ count: 0 });
    });
  });
}

/**
 * 用 concat 清单合成 GIF（不复制帧文件）。
 * 为什么不用 `frame_%04d.png` 序列：剔除过帧之后序号不连续，序列模式读不了；
 * 复制一份连续序号的临时目录又会带来成百上千个文件的删除，既慢又容易被安全策略拦。
 */
export function encodeGifFromList(
  listFile: string,
  outFile: string,
  fps: number,
  frameCount: number,
  opts: { variable?: boolean } = {}
): Promise<void> {
  return new Promise((resolveP, reject) => {
    const filter =
      `split[a][b];[a]palettegen=reserve_transparent=1:stats_mode=diff[p];` +
      `[b][p]paletteuse=alpha_threshold=128:dither=bayer:bayer_scale=3`;
    const args = [
      "-hide_banner",
      "-loglevel", "error",
      "-f", "concat",
      "-safe", "0",
      "-i", listFile,
      "-filter_complex", filter,
    ];
    if (!opts.variable) {
      args.push("-r", String(Math.max(1, Math.min(fps, 50))));
    } else {
      args.push("-fps_mode", "vfr");
    }
    args.push("-frames:v", String(frameCount), "-loop", "0", "-y", outFile);
    const p = spawn(ffmpegPath(), args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let err = "";
    p.stderr.on("data", (d) => (err += d.toString()));
    p.on("error", reject);
    p.on("close", (code) => {
      if (code !== 0) reject(new Error(`GIF 合成失败：${err.trim().slice(-300)}`));
      else resolveP();
    });
  });
}

/**
 * 用 PNG 序列合成 GIF。alpha 走 palettegen 的透明色通道，
 * 这样角色外轮廓不会被白底吃掉（GIF 只有 1bit 透明，边缘会略硬，属于格式限制）。
 */
export function encodeGif(
  pngDir: string,
  fileNamePattern: string,
  outFile: string,
  fps: number,
  opts: { width?: number; height?: number } = {}
): Promise<void> {
  return new Promise((resolveP, reject) => {
    const inputPattern = resolve(pngDir, fileNamePattern);
    const scale = opts.width && opts.height ? `scale=${opts.width}:${opts.height}:flags=lanczos,` : "";
    const filter =
      `${scale}split[a][b];[a]palettegen=reserve_transparent=1:stats_mode=diff[p];` +
      `[b][p]paletteuse=alpha_threshold=128:dither=bayer:bayer_scale=3`;
    const args = [
      "-hide_banner",
      "-loglevel", "error",
      "-framerate", String(Math.max(1, Math.min(fps, 50))),
      "-i", inputPattern,
      "-filter_complex", filter,
      "-loop", "0",
      "-y", outFile,
    ];
    const p = spawn(ffmpegPath(), args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let err = "";
    p.stderr.on("data", (d) => (err += d.toString()));
    p.on("error", reject);
    p.on("close", (code) => {
      if (code !== 0) reject(new Error(`GIF 合成失败：${err.trim().slice(-300)}`));
      else resolveP();
    });
  });
}

/** 检查 ffmpeg 是否可用（首次调用时给前端一个明确错误） */
export function assertFfmpeg(): void {
  if (!ffmpegReady()) {
    throw new Error(
      "未找到 ffmpeg。请把 ffmpeg.exe 放到 runtime/ffmpeg/ 目录，或设置环境变量 SLICELAB_FFMPEG。"
    );
  }
}

export function ensureDir(dir: string): string {
  mkdirSync(dir, { recursive: true });
  return dir;
}
