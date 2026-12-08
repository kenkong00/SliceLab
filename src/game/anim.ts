// 动画剪辑播放与素材加载
import type { AnimClip, AnimFrame } from "./types";

// ============ 素材图片缓存 ============
const images = new Map<number, HTMLImageElement>();
const loading = new Map<number, Promise<HTMLImageElement | null>>();

export function assetFileUrl(imageId: number): string {
  return `/api/images/${imageId}/file`;
}

export function getImage(imageId: number): HTMLImageElement | null {
  return images.get(imageId) ?? null;
}

export function loadImage(imageId: number): Promise<HTMLImageElement | null> {
  if (!imageId) return Promise.resolve(null);
  const cached = images.get(imageId);
  if (cached && cached.complete && cached.naturalWidth > 0) return Promise.resolve(cached);
  const pending = loading.get(imageId);
  if (pending) return pending;
  const p = new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      images.set(imageId, img);
      loading.delete(imageId);
      resolve(img);
    };
    img.onerror = () => {
      loading.delete(imageId);
      resolve(null);
    };
    img.src = `${assetFileUrl(imageId)}?v=1`;
  });
  loading.set(imageId, p);
  return p;
}

export async function preloadImages(ids: number[]): Promise<void> {
  const unique = Array.from(new Set(ids.filter((id) => Number.isFinite(id) && id > 0)));
  await Promise.all(unique.map((id) => loadImage(id)));
}

export function collectClipImageIds(clips: AnimClip[]): number[] {
  const ids: number[] = [];
  for (const c of clips) for (const f of c.frames) if (f.imageId) ids.push(f.imageId);
  return ids;
}

// ============ 帧采样 ============
export function frameDuration(clip: AnimClip, frame: AnimFrame): number {
  if (frame.duration > 0) return frame.duration;
  return 1 / Math.max(1, clip.fps);
}

export function clipDuration(clip: AnimClip): number {
  return clip.frames.reduce((sum, f) => sum + frameDuration(clip, f), 0);
}

export interface SampleResult {
  frame: AnimFrame | null;
  index: number;
  localTime: number;
  /** 是否刚刚跨帧（用于触发事件） */
  frameChanged: boolean;
}

export class ClipPlayer {
  clip: AnimClip | null = null;
  time = 0;
  index = 0;
  finished = false;
  private lastIndex = 0;

  setClip(clip: AnimClip | null) {
    if (this.clip === clip) return;
    this.clip = clip;
    this.time = 0;
    this.index = 0;
    this.lastIndex = -1;
    this.finished = false;
  }

  reset() {
    this.time = 0;
    this.index = 0;
    this.lastIndex = -1;
    this.finished = false;
  }

  update(dt: number): SampleResult {
    const clip = this.clip;
    if (!clip || clip.frames.length === 0) {
      return { frame: null, index: 0, localTime: 0, frameChanged: false };
    }
    this.lastIndex = this.index;
    if (!this.finished) this.time += Math.max(0, dt);

    const total = clipDuration(clip);
    if (total <= 0) {
      return { frame: clip.frames[0], index: 0, localTime: 0, frameChanged: false };
    }
    if (clip.loop) {
      this.time = this.time % total;
    } else if (this.time >= total) {
      this.time = total;
      this.finished = true;
    }

    let acc = 0;
    let idx = clip.frames.length - 1;
    for (let i = 0; i < clip.frames.length; i++) {
      const d = frameDuration(clip, clip.frames[i]);
      if (this.time < acc + d || i === clip.frames.length - 1) {
        idx = i;
        acc = this.time - acc;
        break;
      }
      acc += d;
    }
    this.index = idx;
    return {
      frame: clip.frames[idx],
      index: idx,
      localTime: Math.max(0, this.time - (this.time - acc)),
      frameChanged: idx !== this.lastIndex,
    };
  }

  /** 取出从上一次采样到当前跨过的所有事件 */
  eventsSince(clip: AnimClip | null): { type: string; value: string }[] {
    if (!clip) return [];
    const from = this.lastIndex;
    const to = this.index;
    if (from === to) return [];
    const out: { type: string; value: string }[] = [];
    const count = clip.frames.length;
    if (from < 0) return out;
    for (let i = from + 1; i <= to + (to < from ? count : 0); i++) {
      const idx = ((i % count) + count) % count;
      for (const ev of clip.events) {
        if (ev.frame === idx) out.push({ type: ev.type, value: ev.value });
      }
    }
    return out;
  }
}

// ============ 绘制 ============
export interface DrawClipOptions {
  /** 锚点（一般是角色脚底中心） */
  anchorX: number;
  anchorY: number;
  facing: number;
  scale?: number;
  offsetX?: number;
  offsetY?: number;
  alpha?: number;
  /** 覆盖枢轴 */
  pivotX?: number;
  pivotY?: number;
  rotation?: number;
}

export function drawClipFrame(
  ctx: CanvasRenderingContext2D,
  clip: AnimClip,
  frame: AnimFrame,
  opts: DrawClipOptions
) {
  const img = getImage(frame.imageId);
  if (!img || !img.complete || img.naturalWidth <= 0) return;
  const s = (clip.scale || 1) * (opts.scale ?? 1) * (frame.scale || 1);
  const w = Math.max(1, frame.w * s);
  const h = Math.max(1, frame.h * s);
  const px = (opts.pivotX ?? clip.pivotX ?? 0.5) * w;
  const py = (opts.pivotY ?? clip.pivotY ?? 1) * h;
  const ox = (opts.offsetX ?? 0) + frame.offsetX * s;
  const oy = (opts.offsetY ?? 0) + frame.offsetY * s;
  const flip = opts.facing < 0;

  ctx.save();
  ctx.globalAlpha = opts.alpha ?? 1;
  ctx.translate(opts.anchorX, opts.anchorY);
  if (opts.rotation) ctx.rotate(opts.rotation);
  if (flip) ctx.scale(-1, 1);
  ctx.rotate((frame.rotation * Math.PI) / 180);
  ctx.drawImage(
    img,
    frame.x,
    frame.y,
    frame.w,
    frame.h,
    -px + ox,
    -py + oy,
    w,
    h
  );
  ctx.restore();
}

export function drawClipAt(
  ctx: CanvasRenderingContext2D,
  clip: AnimClip,
  time: number,
  opts: DrawClipOptions
) {
  if (!clip || clip.frames.length === 0) return;
  const total = clipDuration(clip);
  let t = Math.max(0, time);
  if (clip.loop) t = total > 0 ? t % total : 0;
  else t = Math.min(t, Math.max(0, total - 0.00001));
  let acc = 0;
  let frame = clip.frames[0];
  for (const f of clip.frames) {
    const d = frameDuration(clip, f);
    if (t < acc + d) {
      frame = f;
      break;
    }
    acc += d;
    frame = f;
  }
  drawClipFrame(ctx, clip, frame, opts);
}
