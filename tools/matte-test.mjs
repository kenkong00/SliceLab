/**
 * 抠图质量自测：抽一帧真实视频，跑 matte，输出对比图与白边指标。
 * 用法: node tools/matte-test.mjs "视频文件" [时间秒]
 */
import { spawn } from "node:child_process";
import { PNG } from "pngjs";
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FF = resolve(ROOT, "runtime/ffmpeg/ffmpeg.exe");

const file = process.argv[2];
const at = Number(process.argv[3] || 2);
if (!file) {
  console.error("用法: node tools/matte-test.mjs <视频> [秒]");
  process.exit(1);
}

function probe(f) {
  return new Promise((res, rej) => {
    const p = spawn(FF, ["-hide_banner", "-i", f]);
    let err = "";
    p.stderr.on("data", (d) => (err += d.toString()));
    p.on("close", () => {
      const s = err.split("\n").find((l) => l.includes("Stream #") && l.includes("Video:"));
      const m = s.match(/(\d{2,5})x(\d{2,5})/);
      res({ w: Number(m[1]), h: Number(m[2]) });
    });
    p.on("error", rej);
  });
}

function grab(f, t, w, h) {
  return new Promise((res, rej) => {
    const p = spawn(FF, [
      "-hide_banner", "-loglevel", "error",
      "-ss", String(t), "-i", f, "-frames:v", "1",
      "-f", "rawvideo", "-pix_fmt", "rgba", "-",
    ]);
    const chunks = [];
    p.stdout.on("data", (c) => chunks.push(c));
    p.on("close", () => res(Buffer.concat(chunks).subarray(0, w * h * 4)));
    p.on("error", rej);
  });
}

/**
 * 白边指标：
 *  a) 半透明边缘像素里，颜色仍接近背景色的比例 → 残留背景污染（白边的本质）
 *  b) 紧贴透明区、且不透明、且很亮的像素 → 硬边残留（角色本身的白色衣料也会命中，仅作参考）
 */
function whiteFringe(rgba, w, h, bg) {
  let soft = 0;
  let contaminated = 0;
  let hardBright = 0;
  for (let i = 0; i < w * h; i++) {
    const a = rgba[i * 4 + 3];
    if (a === 0) continue;
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
    if (a < 245) {
      soft++;
      const d = Math.hypot(r - bg[0], g - bg[1], b - bg[2]);
      if (d < 18) contaminated++; // 反解失败会留在这里
    }
    const x = i % w, y = (i - x) / w;
    const edge =
      (x > 0 && rgba[(i - 1) * 4 + 3] === 0) ||
      (x < w - 1 && rgba[(i + 1) * 4 + 3] === 0) ||
      (y > 0 && rgba[(i - w) * 4 + 3] === 0) ||
      (y < h - 1 && rgba[(i + w) * 4 + 3] === 0);
    if (edge && a >= 245) {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum > 195) hardBright++;
    }
  }
  return {
    softPixels: soft,
    contaminated,
    contaminRatio: soft ? +(contaminated / soft * 100).toFixed(1) : 0,
    hardBright,
  };
}

/** 对照：常见工具的"硬阈值抠图"（alpha 只有 0/255）——白边的来源 */
function naiveKey(rgba, w, h, bg, tol = 40) {
  const out = Buffer.from(rgba);
  for (let i = 0; i < w * h; i++) {
    const k = i * 4;
    const d = Math.hypot(rgba[k] - bg[0], rgba[k + 1] - bg[1], rgba[k + 2] - bg[2]);
    out[k + 3] = d < tol ? 0 : 255;
  }
  return out;
}

function writePNG(path, rgba, w, h) {
  const png = new PNG({ width: w, height: h });
  rgba.copy(png.data, 0, 0, w * h * 4);
  writeFileSync(path, PNG.sync.write(png));
}

function writeComposite(path, rgba, w, h, bgColor) {
  const png = new PNG({ width: w, height: h });
  for (let i = 0; i < w * h; i++) {
    const k = i * 4;
    const a = rgba[k + 3] / 255;
    png.data[k] = Math.round(rgba[k] * a + bgColor[0] * (1 - a));
    png.data[k + 1] = Math.round(rgba[k + 1] * a + bgColor[1] * (1 - a));
    png.data[k + 2] = Math.round(rgba[k + 2] * a + bgColor[2] * (1 - a));
    png.data[k + 3] = 255;
  }
  writeFileSync(path, PNG.sync.write(png));
}

const { w, h } = await probe(file);
const raw = await grab(file, at, w, h);
const { matteFrame, estimateBgColor } = await import("../server/matte.ts");

const bg = estimateBgColor(raw, w, h);
const t0 = performance.now();
const result = matteFrame({ data: raw, width: w, height: h }, { mode: "auto" });
const ms = performance.now() - t0;

const naive = naiveKey(raw, w, h, bg);
const fMatte = whiteFringe(result.data, w, h, result.stats.bgColor);
const fNaive = whiteFringe(naive, w, h, result.stats.bgColor);

const outDir = resolve(ROOT, "..", ".tmp_frames");
mkdirSync(outDir, { recursive: true });
writePNG(resolve(outDir, "matte_raw.png"), raw, w, h);
writePNG(resolve(outDir, "matte_keyed.png"), result.data, w, h);
writeComposite(resolve(outDir, "matte_on_dark.png"), result.data, w, h, [16, 18, 24]);
writeComposite(resolve(outDir, "matte_on_magenta.png"), result.data, w, h, [255, 0, 255]);
writeComposite(resolve(outDir, "naive_on_dark.png"), naive, w, h, [16, 18, 24]);

console.log(JSON.stringify({
  file, at, size: `${w}x${h}`,
  bg: result.stats.bgColor,
  bgRatio: +(result.stats.bgRatio * 100).toFixed(1) + "%",
  softPixels: result.stats.softPixels,
  components: result.stats.components,
  ms: +ms.toFixed(1),
  matte_fringe: fMatte,
  naive_fringe: fNaive,
}, null, 2));
