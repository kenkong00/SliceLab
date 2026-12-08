// ============================================================
// 帧图像几何处理：裁切 / 缩放（预乘 alpha，避免缩放后出现暗边）/ 画布对齐 / 精灵表
// ============================================================
import { PNG } from "pngjs";
import { alphaBBox } from "./matte.js";

export function encodePNG(rgba: Buffer, w: number, h: number): Buffer {
  const png = new PNG({ width: w, height: h });
  rgba.copy(png.data, 0, 0, Math.min(rgba.length, w * h * 4));
  return PNG.sync.write(png, { colorType: 6 });
}

/** 预览用快速 PNG 编码：压缩级别 1，体积略大但快 3~5 倍 */
export function encodePNGFast(rgba: Buffer, w: number, h: number): Buffer {
  const png = new PNG({ width: w, height: h });
  rgba.copy(png.data, 0, 0, Math.min(rgba.length, w * h * 4));
  return PNG.sync.write(png, { colorType: 6, deflateLevel: 1, deflateStrategy: 1 });
}

export interface RGBAImage {
  data: Buffer;
  width: number;
  height: number;
}

export function decodePNG(buf: Buffer): RGBAImage {
  const png = PNG.sync.read(buf);
  return { data: Buffer.from(png.data), width: png.width, height: png.height };
}

/** 左右镜像（水平翻转），用于单帧的 flipX 状态；不改变尺寸 */
export function flipImageX(img: RGBAImage): RGBAImage {
  const { width: w, height: h, data: src } = img;
  const out = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const si = (y * w + (w - 1 - x)) * 4;
      const di = (y * w + x) * 4;
      out[di] = src[si];
      out[di + 1] = src[si + 1];
      out[di + 2] = src[si + 2];
      out[di + 3] = src[si + 3];
    }
  }
  return { data: out, width: w, height: h };
}

export function cropImage(img: RGBAImage, x: number, y: number, w: number, h: number): RGBAImage {  const out = Buffer.alloc(w * h * 4, 0);
  const x0 = Math.max(0, x);
  const y0 = Math.max(0, y);
  const x1 = Math.min(img.width, x + w);
  const y1 = Math.min(img.height, y + h);
  for (let sy = y0; sy < y1; sy++) {
    const srcOff = (sy * img.width + x0) * 4;
    const dstOff = ((sy - y) * w + (x0 - x)) * 4;
    img.data.copy(out, dstOff, srcOff, srcOff + (x1 - x0) * 4);
  }
  return { data: out, width: w, height: h };
}

/**
 * 高质量缩放。全程用**预乘 alpha** 计算再反预乘，
 * 否则透明像素的 RGB（通常是 0 或残留色）会被平均进来，缩小后边缘发黑/发白。
 */
export function resizeImage(img: RGBAImage, dw: number, dh: number): RGBAImage {
  const { width: sw, height: sh, data: src } = img;
  if (sw === dw && sh === dh) return img;

  // 预乘
  const pre = new Float32Array(sw * sh * 4);
  for (let i = 0; i < sw * sh; i++) {
    const a = src[i * 4 + 3] / 255;
    pre[i * 4] = src[i * 4] * a;
    pre[i * 4 + 1] = src[i * 4 + 1] * a;
    pre[i * 4 + 2] = src[i * 4 + 2] * a;
    pre[i * 4 + 3] = src[i * 4 + 3];
  }

  const out = Buffer.alloc(dw * dh * 4);
  const scaleX = sw / dw;
  const scaleY = sh / dh;

  if (scaleX >= 1.2 || scaleY >= 1.2) {
    // 缩小：面积平均（box filter），边缘最干净
    for (let dy = 0; dy < dh; dy++) {
      const fy0 = dy * scaleY;
      const fy1 = Math.min(sh, (dy + 1) * scaleY);
      const y0 = Math.floor(fy0);
      const y1 = Math.max(y0 + 1, Math.ceil(fy1));
      for (let dx = 0; dx < dw; dx++) {
        const fx0 = dx * scaleX;
        const fx1 = Math.min(sw, (dx + 1) * scaleX);
        const x0 = Math.floor(fx0);
        const x1 = Math.max(x0 + 1, Math.ceil(fx1));
        let r = 0, g = 0, b = 0, a = 0, cnt = 0;
        for (let sy = y0; sy < y1; sy++) {
          for (let sx = x0; sx < x1; sx++) {
            const k = (sy * sw + sx) * 4;
            r += pre[k];
            g += pre[k + 1];
            b += pre[k + 2];
            a += pre[k + 3];
            cnt++;
          }
        }
        const o = (dy * dw + dx) * 4;
        const aa = a / cnt;
        if (aa < 0.5) {
          out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 0;
        } else {
          const inv = 255 / aa;
          out[o] = clamp((r / cnt) * inv);
          out[o + 1] = clamp((g / cnt) * inv);
          out[o + 2] = clamp((b / cnt) * inv);
          out[o + 3] = clamp(aa);
        }
      }
    }
  } else {
    // 放大：双线性
    for (let dy = 0; dy < dh; dy++) {
      const sy = Math.min(sh - 1, (dy + 0.5) * scaleY - 0.5);
      const y0 = Math.max(0, Math.floor(sy));
      const y1 = Math.min(sh - 1, y0 + 1);
      const wy = sy - y0;
      for (let dx = 0; dx < dw; dx++) {
        const sx = Math.min(sw - 1, (dx + 0.5) * scaleX - 0.5);
        const x0 = Math.max(0, Math.floor(sx));
        const x1 = Math.min(sw - 1, x0 + 1);
        const wx = sx - x0;
        let r = 0, g = 0, b = 0, a = 0;
        for (let k = 0; k < 4; k++) {
          const p00 = pre[(y0 * sw + x0) * 4 + k];
          const p10 = pre[(y0 * sw + x1) * 4 + k];
          const p01 = pre[(y1 * sw + x0) * 4 + k];
          const p11 = pre[(y1 * sw + x1) * 4 + k];
          const v = p00 * (1 - wx) * (1 - wy) + p10 * wx * (1 - wy) + p01 * (1 - wx) * wy + p11 * wx * wy;
          if (k === 0) r = v;
          else if (k === 1) g = v;
          else if (k === 2) b = v;
          else a = v;
        }
        const o = (dy * dw + dx) * 4;
        if (a < 0.5) {
          out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 0;
        } else {
          const inv = 255 / a;
          out[o] = clamp(r * inv);
          out[o + 1] = clamp(g * inv);
          out[o + 2] = clamp(b * inv);
          out[o + 3] = clamp(a);
        }
      }
    }
  }

  return { data: out, width: dw, height: dh };
}

function clamp(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/** 把图贴到目标画布上（按对齐方式），返回固定尺寸画布 */
export function placeOnCanvas(
  img: RGBAImage,
  cw: number,
  ch: number,
  alignX: "left" | "center" | "right" = "center",
  alignY: "top" | "center" | "bottom" = "bottom"
): RGBAImage {
  const out = Buffer.alloc(cw * ch * 4, 0);
  let ox = 0;
  let oy = 0;
  if (alignX === "center") ox = Math.round((cw - img.width) / 2);
  else if (alignX === "right") ox = cw - img.width;
  if (alignY === "center") oy = Math.round((ch - img.height) / 2);
  else if (alignY === "bottom") oy = ch - img.height;

  for (let y = 0; y < img.height; y++) {
    const ty = y + oy;
    if (ty < 0 || ty >= ch) continue;
    const sx = Math.max(0, -ox);
    const ex = Math.min(img.width, cw - ox);
    if (ex <= sx) continue;
    img.data.copy(
      out,
      (ty * cw + sx + ox) * 4,
      (y * img.width + sx) * 4,
      (y * img.width + ex) * 4
    );
  }
  return { data: out, width: cw, height: ch };
}

/** 等比缩放到目标框内（contain），再居中贴到目标画布 */
export function fitInto(
  img: RGBAImage,
  tw: number,
  th: number,
  mode: "contain" | "stretch" = "contain",
  alignY: "top" | "center" | "bottom" = "bottom"
): RGBAImage {
  if (mode === "stretch") {
    return resizeImage(img, tw, th);
  }
  const s = Math.min(tw / img.width, th / img.height);
  const nw = Math.max(1, Math.round(img.width * s));
  const nh = Math.max(1, Math.round(img.height * s));
  const scaled = resizeImage(img, nw, nh);
  if (nw === tw && nh === th) return scaled;
  return placeOnCanvas(scaled, tw, th, "center", alignY);
}

export interface FrameBBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 合并多个包围盒 */
export function unionBBox(boxes: FrameBBox[], dw: number, dh: number, pad = 0): FrameBBox {
  let minX = dw;
  let minY = dh;
  let maxX = -1;
  let maxY = -1;
  for (const b of boxes) {
    if (!b) continue;
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.x + b.w > maxX) maxX = b.x + b.w;
    if (b.y + b.h > maxY) maxY = b.y + b.h;
  }
  if (maxX < 0) return { x: 0, y: 0, w: dw, h: dh };
  const x = Math.max(0, minX - pad);
  const y = Math.max(0, minY - pad);
  const w = Math.min(dw - x, maxX + pad - x);
  const h = Math.min(dh - y, maxY + pad - y);
  return { x, y, w: Math.max(1, w), h: Math.max(1, h) };
}

export function bboxOf(img: RGBAImage, threshold = 6): FrameBBox | null {
  return alphaBBox(img.data, img.width, img.height, threshold);
}

export interface SheetLayout {
  cols: number;
  rows: number;
  frameW: number;
  frameH: number;
  sheetW: number;
  sheetH: number;
}

export function layoutSheet(count: number, fw: number, fh: number, maxWidth = 4096): SheetLayout {
  const maxCols = Math.max(1, Math.floor(maxWidth / fw));
  const cols = Math.max(1, Math.min(count, maxCols));
  const rows = Math.ceil(count / cols);
  return { cols, rows, frameW: fw, frameH: fh, sheetW: cols * fw, sheetH: rows * fh };
}

/** 把等尺寸帧拼成网格精灵表（支持 1bit 透明预热，方便 Unity/Godot 直接切） */
export function buildSheet(frames: RGBAImage[], layout: SheetLayout, padding = 0): Buffer {
  const pad = Math.max(0, padding | 0);
  const fw = layout.frameW + pad * 2;
  const fh = layout.frameH + pad * 2;
  const sheetW = layout.cols * fw;
  const sheetH = layout.rows * fh;
  const out = Buffer.alloc(sheetW * sheetH * 4, 0);

  frames.forEach((img, i) => {
    const c = i % layout.cols;
    const r = Math.floor(i / layout.cols);
    const ox = c * fw + pad;
    const oy = r * fh + pad;
    for (let y = 0; y < img.height; y++) {
      const ty = oy + y;
      if (ty < 0 || ty >= sheetH) continue;
      img.data.copy(
        out,
        (ty * sheetW + ox) * 4,
        y * img.width * 4,
        (y * img.width + Math.min(img.width, layout.frameW)) * 4
      );
    }
  });

  return encodePNG(out, sheetW, sheetH);
}

/** Cocos2d 风格 plist（供 Cocos / 通用精灵表解析器读取） */
export function buildPlist(
  imageName: string,
  layout: SheetLayout,
  count: number,
  padding = 0
): string {
  const fw = layout.frameW + padding * 2;
  const fh = layout.frameH + padding * 2;
  const entries: string[] = [];
  for (let i = 0; i < count; i++) {
    const c = i % layout.cols;
    const r = Math.floor(i / layout.cols);
    const x = c * fw + padding;
    const y = r * fh + padding;
    entries.push(`    <key>frame_${String(i).padStart(3, "0")}.png</key>
    <dict>
      <key>frame</key>
      <string>{{${x},${y}},{${layout.frameW},${layout.frameH}}}</string>
      <key>offset</key>
      <string>{0,0}</string>
      <key>rotated</key>
      <false/>
      <key>sourceColorRect</key>
      <string>{{0,0},{${layout.frameW},${layout.frameH}}}</string>
      <key>sourceSize</key>
      <string>{${layout.frameW},${layout.frameH}}</string>
    </dict>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>frames</key>
  <dict>
${entries.join("\n")}
  </dict>
  <key>metadata</key>
  <dict>
    <key>format</key>
    <integer>2</integer>
    <key>realTextureFileName</key>
    <string>${imageName}</string>
    <key>size</key>
    <string>{${layout.sheetW},${layout.sheetH}}</string>
    <key>textureFileName</key>
    <string>${imageName}</string>
  </dict>
</dict>
</plist>
`;
}

/** Godot 4 AnimatedSprite2D 的 SpriteFrames 资源（引用独立的 png 帧） */
export function buildGodotTres(
  name: string,
  frameCount: number,
  fps: number,
  loop: boolean,
  frameDir = "res://frames"
): string {
  const ext = Array.from({ length: frameCount }, (_, i) => {
    const file = `frame_${String(i).padStart(3, "0")}.png`;
    return `[ext_resource type="Texture2D" path="${frameDir}/${file}" id="${i + 1}_frame"]`;
  }).join("\n");

  const frames = Array.from({ length: frameCount }, (_, i) => `{
"duration": 1.0,
"texture": ExtResource("${i + 1}_frame")
}`).join(", ");

  return `[gd_resource type="SpriteFrames" load_steps=${frameCount + 1} format=3]

${ext}

[resource]
animations = [{
"frames": [${frames}],
"loop": ${loop},
"name": &"${name}",
"speed": ${fps.toFixed(2)}
}]
`;
}
