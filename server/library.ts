// ============================================================
// 素材库（资源管理器）——文件夹 = 分类
//
// 设计对齐「Windows 资源管理器」：
//   · 左侧文件夹树就是分类树，支持新建/改名/移动/删除；
//   · 所有图片、视频都真实落在 data/library/<文件夹路径>/ 里；
//   · 列表混排图片与视频，支持 Ctrl/Shift 多选、拖到文件夹、右键菜单、预览。
//
// 旧的 /api/images、/api/categories 仍然保留（其他模块在用），
// 这里新增 /api/folders、/api/files 供素材库使用。
// ============================================================
import type { Express, Request, Response } from "express";
import multer from "multer";
import JSZip from "jszip";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
  copyFileSync,
} from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  db,
  categoryDirRel,
  categoryStats,
  createCategory,
  createImage,
  createVideo,
  deleteCategory,
  deleteImage,
  deleteVideo,
  getCategory,
  getImageData,
  getImageMeta,
  getVideo,
  listCategories,
  listImages,
  moveImage,
  moveVideo,
  readImagePng,
  readImageThumb,
  renameImage,
  renameVideo,
  resolveStoredPath,
  safeFileName,
  toStoredPath,
  updateCategoryFolder,
  videoPosterPath,
  type CategoryRow,
  type ImageMeta,
  type VideoRow,
} from "./db.js";
import { assertFfmpeg, decodeToPngSeq, probeVideo } from "./ffmpeg.js";
import { probeImageSize } from "./image-size.js";

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TMP_DIR = resolve(PROJECT_ROOT, "data", "videos", ".uploads");
mkdirSync(TMP_DIR, { recursive: true });

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"]);
const VIDEO_EXT = new Set([".mp4", ".mov", ".webm", ".m4v"]);

type FileKind = "image" | "video";

interface FileItem {
  kind: FileKind;
  id: number;
  name: string;
  folderId: number | null;
  folderPath: string;
  width: number;
  height: number;
  sizeBytes: number;
  duration?: number;
  fps?: number;
  createdAt: string;
  updatedAt: string;
  thumbUrl: string;
  fileUrl: string;
}

function imageToItem(row: ImageMeta): FileItem {
  return {
    kind: "image",
    id: row.id,
    name: row.name,
    folderId: row.category_id,
    folderPath: row.category_id ? categoryDirRel(row.category_id) : "",
    width: row.width,
    height: row.height,
    sizeBytes: 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    thumbUrl: `/api/files/image/${row.id}/thumb?v=${encodeURIComponent(row.updated_at)}`,
    fileUrl: `/api/files/image/${row.id}/file?v=${encodeURIComponent(row.updated_at)}`,
  };
}

function videoToItem(row: VideoRow): FileItem {
  return {
    kind: "video",
    id: row.id,
    name: row.name,
    folderId: row.category_id,
    folderPath: row.category_id ? categoryDirRel(row.category_id) : "",
    width: row.width,
    height: row.height,
    sizeBytes: row.size_bytes,
    duration: row.duration,
    fps: row.fps,
    createdAt: row.created_at,
    updatedAt: row.updated_at || row.created_at,
    thumbUrl: `/api/files/video/${row.id}/thumb?v=${encodeURIComponent(row.updated_at || row.created_at)}`,
    fileUrl: `/api/files/video/${row.id}/file?v=${encodeURIComponent(row.updated_at || row.created_at)}`,
  };
}

/** 文件实际占用（图片表没存 size，读盘一次；只用于列表排序/展示，失败返回 0） */
function imageSizes(): Map<number, number> {
  const map = new Map<number, number>();
  const rows = db.prepare("SELECT id, file_path FROM images").all() as {
    id: number;
    file_path: string | null;
  }[];
  for (const r of rows) {
    const p = resolveStoredPath(r.file_path);
    if (p && existsSync(p)) {
      try {
        map.set(r.id, statSync(p).size);
      } catch { /* ignore */ }
    }
  }
  return map;
}

function descendantsOf(rootId: number): number[] {
  const all = listCategories();
  const children = new Map<number | null, number[]>();
  for (const c of all) {
    const key = c.parent_id ?? null;
    const arr = children.get(key) || [];
    arr.push(c.id);
    children.set(key, arr);
  }
  const out: number[] = [];
  const walk = (id: number) => {
    out.push(id);
    for (const c of children.get(id) || []) walk(c);
  };
  walk(rootId);
  return out;
}

function subtreeCounts(): Map<number, number> {
  const cats = listCategories();
  const stats = categoryStats();
  const children = new Map<number | null, number[]>();
  for (const c of cats) {
    const key = c.parent_id ?? null;
    const arr = children.get(key) || [];
    arr.push(c.id);
    children.set(key, arr);
  }
  const memo = new Map<number, number>();
  const walk = (id: number): number => {
    if (memo.has(id)) return memo.get(id)!;
    const direct = stats.get(id);
    let n = (direct?.images ?? 0) + (direct?.videos ?? 0);
    for (const c of children.get(id) || []) n += walk(c);
    memo.set(id, n);
    return n;
  };
  for (const c of cats) walk(c.id);
  return memo;
}

function mimeOf(name: string, fallback = "application/octet-stream"): string {
  const ext = extname(name).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  if (ext === ".gif") return "image/gif";
  if (ext === ".bmp") return "image/bmp";
  if (ext === ".mp4" || ext === ".m4v") return "video/mp4";
  if (ext === ".mov") return "video/quicktime";
  if (ext === ".webm") return "video/webm";
  return fallback;
}

function sniffImageMime(buf: Buffer): string {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return "image/png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8) return "image/jpeg";
  if (buf.length >= 6 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return "image/gif";
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    return "image/webp";
  }
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) return "image/bmp";
  return "application/octet-stream";
}

function streamVideo(req: Request, res: Response, absPath: string, mime: string): void {
  const size = statSync(absPath).size;
  res.setHeader("Content-Type", mime || "video/mp4");
  res.setHeader("Accept-Ranges", "bytes");
  const range = req.headers.range;
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    const start = m && m[1] ? Number(m[1]) : 0;
    const end = m && m[2] ? Number(m[2]) : size - 1;
    const safeEnd = Math.max(start, Math.min(end, size - 1));
    const buf = readFileSync(absPath).subarray(start, safeEnd + 1);
    res.status(206);
    res.setHeader("Content-Range", `bytes ${start}-${safeEnd}/${size}`);
    res.setHeader("Content-Length", buf.length);
    res.end(buf);
    return;
  }
  res.setHeader("Content-Length", size);
  res.end(readFileSync(absPath));
}

/** 生成视频封面（PNG，缓存到 .thumbs/video_<id>.png） */
async function ensureVideoPoster(row: VideoRow): Promise<string | null> {
  const cached = resolveStoredPath(row.poster_path);
  if (cached && existsSync(cached)) return cached;
  const abs = resolveStoredPath(row.file_path);
  if (!abs || !existsSync(abs)) return null;
  const target = videoPosterPath(row.id);
  try {
    assertFfmpeg();
    const tmp = resolve(TMP_DIR, `poster_${row.id}_${Date.now()}`);
    mkdirSync(tmp, { recursive: true });
    const at = Math.min(Math.max(0.05, row.duration * 0.05), 1);
    await decodeToPngSeq(abs, {
      start: at,
      end: Math.min(row.duration || at + 0.2, at + 0.15),
      fps: 8,
      width: 360,
      height: Math.max(16, Math.round((360 * (row.height || 9)) / (row.width || 16))),
      outDir: tmp,
    });
    const files = readdirSync(tmp).filter((f) => f.toLowerCase().endsWith(".png")).sort();
    if (files.length) {
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(resolve(tmp, files[0]), target);
      db.prepare("UPDATE video_sources SET poster_path = ? WHERE id = ?").run(toStoredPath(target), row.id);
    }
    rmSync(tmp, { recursive: true, force: true });
    return existsSync(target) ? target : null;
  } catch (e) {
    console.error(`[library] poster ${row.id} failed:`, (e as Error).message);
    return null;
  }
}

// ============ 路由 ============
export function mountLibrarySystem(app: Express) {
  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, TMP_DIR),
      filename: (_req, file, cb) => {
        const raw = Buffer.from(file.originalname, "latin1").toString("utf8");
        const ext = extname(raw) || extname(file.originalname) || "";
        cb(null, `${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);
      },
    }),
    limits: { fileSize: 2 * 1024 * 1024 * 1024, files: 100 },
  });

  // ---------------- 文件夹树 ----------------
  app.get("/api/folders", (_req, res) => {
    try {
      const cats = listCategories();
      const stats = categoryStats();
      const totals = subtreeCounts();
      const unfiledImages = (
        db.prepare("SELECT COUNT(*) c FROM images WHERE category_id IS NULL").get() as { c: number }
      ).c;
      const unfiledVideos = (
        db.prepare("SELECT COUNT(*) c FROM video_sources WHERE category_id IS NULL").get() as { c: number }
      ).c;
      res.json({
        folders: cats.map((c: CategoryRow) => ({
          ...c,
          dirPath: c.dir_path,
          imageCount: stats.get(c.id)?.images ?? 0,
          videoCount: stats.get(c.id)?.videos ?? 0,
          totalCount: totals.get(c.id) ?? 0,
        })),
        unfiled: { images: unfiledImages, videos: unfiledVideos, total: unfiledImages + unfiledVideos },
        totalFiles:
          (db.prepare("SELECT COUNT(*) c FROM images").get() as { c: number }).c +
          (db.prepare("SELECT COUNT(*) c FROM video_sources").get() as { c: number }).c,
      });
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });

  app.post("/api/folders", (req, res) => {
    try {
      const { name, parentId, parent_id } = req.body as {
        name?: string;
        parentId?: number | null;
        parent_id?: number | null;
      };
      if (!name || !name.trim()) return res.status(400).json({ error: "文件夹名称不能为空" });
      const pid = parentId !== undefined ? parentId : parent_id ?? null;
      const row = createCategory(name.trim(), pid === null ? null : Number(pid));
      res.status(201).json(row);
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  app.put("/api/folders/:id", (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return res.status(400).json({ error: "无效的文件夹 id" });
      const { name, parentId, parent_id } = req.body as {
        name?: string;
        parentId?: number | null;
        parent_id?: number | null;
      };
      const patch: { name?: string; parentId?: number | null } = {};
      if (name !== undefined) patch.name = name;
      if (parentId !== undefined) patch.parentId = parentId;
      else if (parent_id !== undefined) patch.parentId = parent_id;
      const row = updateCategoryFolder(id, patch);
      res.json(row);
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  app.delete("/api/folders/:id", (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return res.status(400).json({ error: "无效的文件夹 id" });
      deleteCategory(id);
      res.json({ ok: true });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  // ---------------- 文件列表 ----------------
  app.get("/api/files", (req, res) => {
    try {
      const folderRaw = req.query.folderId as string | undefined;
      let folderId: number | null | undefined;
      if (folderRaw === "root" || folderRaw === "null") folderId = null;
      else if (folderRaw !== undefined && folderRaw !== "all" && folderRaw !== "") {
        const n = Number(folderRaw);
        if (!Number.isInteger(n)) return res.status(400).json({ error: "无效的 folderId" });
        folderId = n;
      }
      const recursive = req.query.recursive === "1" || req.query.recursive === "true";
      const kindRaw = String(req.query.kind || "all");
      const searchRaw = (req.query.search as string | undefined) || "";
      const search = searchRaw ? searchRaw.replace(/([%_\\])/g, "\\$1") : "";
      const limit = Math.min(Math.max(Number(req.query.limit) || 120, 1), 500);
      const offset = Math.max(Number(req.query.offset) || 0, 0);

      let folderIds: number[] | undefined;
      if (folderId !== undefined && folderId !== null) {
        folderIds = recursive ? descendantsOf(folderId) : [folderId];
      }

      const wantImages = kindRaw !== "video";
      const wantVideos = kindRaw !== "image";
      const items: FileItem[] = [];

      if (wantImages) {
        if (folderIds) {
          for (const fid of folderIds) {
            const r = listImages({ categoryId: fid, search, limit: 5000, offset: 0 });
            for (const it of r.items) items.push(imageToItem(it));
          }
        } else if (folderId === null) {
          const r = listImages({ categoryId: null, search, limit: 5000, offset: 0 });
          for (const it of r.items) items.push(imageToItem(it));
        } else {
          const r = listImages({ categoryId: undefined, search, limit: 5000, offset: 0 });
          for (const it of r.items) items.push(imageToItem(it));
        }
      }
      if (wantVideos) {
        const rows = db.prepare("SELECT * FROM video_sources").all() as VideoRow[];
        for (const v of rows) {
          if (folderId === null && v.category_id !== null) continue;
          if (folderIds && (v.category_id === null || !folderIds.includes(v.category_id))) continue;
          if (search && !v.name.toLowerCase().includes(searchRaw.toLowerCase())) continue;
          items.push(videoToItem(v));
        }
      }

      items.sort((a, b) => {
        const ta = Date.parse(a.createdAt) || 0;
        const tb = Date.parse(b.createdAt) || 0;
        if (ta !== tb) return tb - ta;
        return b.id - a.id;
      });
      const total = items.length;
      const pageItems = items.slice(offset, offset + limit);
      res.json({ items: pageItems, total, offset, limit });
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });

  // ---------------- 上传 ----------------
  app.post("/api/files/upload", upload.array("files", 100), async (req: Request, res: Response) => {
    try {
      const files = (req.files as Express.Multer.File[] | undefined) || [];
      if (!files.length) return res.status(400).json({ error: "未上传文件" });
      const folderRaw = req.body.folder_id as string | undefined;
      const folderId =
        folderRaw === undefined || folderRaw === "" || folderRaw === "null" ? null : Number(folderRaw);
      if (folderId !== null && !Number.isInteger(folderId)) {
        return res.status(400).json({ error: "无效的 folder_id" });
      }
      const created: FileItem[] = [];
      const errors: string[] = [];
      for (const f of files) {
        const rawName = Buffer.from(f.originalname, "latin1").toString("utf8");
        const name = rawName || f.originalname;
        const ext = extname(name).toLowerCase();
        try {
          if (VIDEO_EXT.has(ext) || f.mimetype.startsWith("video/")) {
            const info = await probeVideo(f.path);
            const stat = statSync(f.path);
            const id = createVideo({
              name: name.replace(/\.[^.]+$/, "") || basename(name),
              sourcePath: f.path,
              categoryId: folderId,
              width: info.width,
              height: info.height,
              fps: info.fps,
              duration: info.duration,
              frames: info.frames,
              sizeBytes: stat.size,
            });
            const row = getVideo(id)!;
            created.push(videoToItem(row));
          } else if (IMAGE_EXT.has(ext) || f.mimetype.startsWith("image/")) {
            const buf = readFileSync(f.path);
            const dims = probeImageSize(buf);
            if (!dims) {
              errors.push(`${name}：无法识别图片尺寸`);
              continue;
            }
            const id = createImage({
              name,
              category_id: folderId,
              width: dims.width,
              height: dims.height,
              pixel_count: dims.width * dims.height,
              data: buf,
              source_file: name,
            });
            const meta = getImageMeta(id)!;
            created.push({ ...imageToItem(meta), sizeBytes: f.size });
          } else {
            errors.push(`${name}：不支持的格式`);
          }
        } catch (e) {
          errors.push(`${name}：${(e as Error).message}`);
        } finally {
          try {
            if (existsSync(f.path)) unlinkSync(f.path);
          } catch { /* ignore */ }
        }
      }
      res.status(201).json({ items: created, errors });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  // ---------------- 单文件读取 ----------------
  app.get("/api/files/image/:id/file", (req, res) => {
    const id = Number(req.params.id);
    const row = getImageData(id);
    if (!row) return res.status(404).json({ error: "图片不存在" });
    const buf = readImagePng(id);
    if (!buf) return res.status(404).json({ error: "图片文件不存在" });
    res.setHeader("Content-Type", sniffImageMime(buf));
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.end(buf);
  });

  app.get("/api/files/image/:id/thumb", (req, res) => {
    const id = Number(req.params.id);
    const row = getImageData(id);
    if (!row) return res.status(404).end();
    const buf = readImageThumb(id);
    if (!buf) return res.status(404).end();
    res.setHeader("Content-Type", sniffImageMime(buf));
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.end(buf);
  });

  app.get("/api/files/video/:id/file", (req, res) => {
    const row = getVideo(Number(req.params.id));
    const abs = row ? resolveStoredPath(row.file_path) : null;
    if (!abs || !existsSync(abs)) return res.status(404).end();
    streamVideo(req, res, abs, mimeOf(abs, "video/mp4"));
  });

  app.get("/api/files/video/:id/thumb", async (req, res) => {
    const row = getVideo(Number(req.params.id));
    if (!row) return res.status(404).end();
    const poster = await ensureVideoPoster(row);
    if (!poster) return res.status(404).end();
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.end(readFileSync(poster));
  });

  // ---------------- 单文件修改 / 删除 ----------------
  app.put("/api/files/:kind/:id", (req, res) => {
    try {
      const kind = req.params.kind as FileKind;
      const id = Number(req.params.id);
      const { name, folderId, folder_id } = req.body as {
        name?: string;
        folderId?: number | null;
        folder_id?: number | null;
      };
      const targetFolder = folderId !== undefined ? folderId : folder_id;
      if (kind === "image") {
        if (name !== undefined) {
          if (!name.trim()) return res.status(400).json({ error: "名称不能为空" });
          renameImage(id, name.trim());
        }
        if (targetFolder !== undefined) {
          moveImage(id, targetFolder);
        }
      } else if (kind === "video") {
        if (name !== undefined) {
          if (!name.trim()) return res.status(400).json({ error: "名称不能为空" });
          renameVideo(id, name.trim());
        }
        if (targetFolder !== undefined) {
          moveVideo(id, targetFolder);
        }
      } else {
        return res.status(400).json({ error: "未知文件类型" });
      }
      res.json({ ok: true });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  app.delete("/api/files/:kind/:id", (req, res) => {
    try {
      const kind = req.params.kind as FileKind;
      const id = Number(req.params.id);
      if (kind === "image") deleteImage(id);
      else if (kind === "video") deleteVideo(id);
      else return res.status(400).json({ error: "未知文件类型" });
      res.json({ ok: true });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  // ---------------- 批量操作 ----------------
  app.post("/api/files/batch-move", (req, res) => {
    try {
      const { items, folderId } = req.body as {
        items: { kind: FileKind; id: number }[];
        folderId: number | null;
      };
      if (!Array.isArray(items)) return res.status(400).json({ error: "items 必须为数组" });
      for (const it of items) {
        if (it.kind === "image") moveImage(it.id, folderId);
        else if (it.kind === "video") moveVideo(it.id, folderId);
      }
      res.json({ ok: true, moved: items.length });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  app.post("/api/files/batch-delete", (req, res) => {
    try {
      const { items } = req.body as { items: { kind: FileKind; id: number }[] };
      if (!Array.isArray(items)) return res.status(400).json({ error: "items 必须为数组" });
      for (const it of items) {
        if (it.kind === "image") deleteImage(it.id);
        else if (it.kind === "video") deleteVideo(it.id);
      }
      res.json({ ok: true, deleted: items.length });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  app.post("/api/files/batch-rename", (req, res) => {
    try {
      const { items, prefix } = req.body as {
        items: { kind: FileKind; id: number }[];
        prefix: string;
      };
      if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: "items 不能为空" });
      if (!prefix || !prefix.trim()) return res.status(400).json({ error: "prefix 不能为空" });
      items.forEach((it, i) => {
        const name = `${prefix.trim()}${i + 1}`;
        if (it.kind === "image") renameImage(it.id, name);
        else if (it.kind === "video") renameVideo(it.id, name);
      });
      res.json({ ok: true, renamed: items.length });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });

  app.post("/api/files/batch-download", async (req, res) => {
    try {
      const { items } = req.body as { items: { kind: FileKind; id: number }[] };
      if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: "items 不能为空" });
      const zip = new JSZip();
      const used = new Map<string, number>();
      const unique = (name: string) => {
        const n = used.get(name) ?? 0;
        used.set(name, n + 1);
        if (!n) return name;
        const ext = extname(name);
        return `${name.slice(0, name.length - ext.length)}_${n}${ext}`;
      };
      for (const it of items) {
        if (it.kind === "image") {
          const meta = getImageMeta(it.id);
          const buf = readImagePng(it.id);
          if (meta && buf) zip.file(unique(meta.name.endsWith(".png") ? meta.name : `${meta.name}.png`), buf);
        } else {
          const row = getVideo(it.id);
          const abs = row ? resolveStoredPath(row.file_path) : null;
          if (row && abs && existsSync(abs)) {
            zip.file(unique(row.name + extname(abs)), readFileSync(abs));
          }
        }
      }
      const buffer = await zip.generateAsync({
        type: "nodebuffer",
        compression: "DEFLATE",
        compressionOptions: { level: 6 },
      });
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", 'attachment; filename="library.zip"');
      res.end(buffer);
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });

  // 复制（粘贴用）：把选中文件复制一份到目标文件夹
  app.post("/api/files/copy", async (req, res) => {
    try {
      const { items, folderId } = req.body as {
        items: { kind: FileKind; id: number }[];
        folderId: number | null;
      };
      if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: "items 不能为空" });
      const created: { kind: FileKind; id: number }[] = [];
      for (const it of items) {
        if (it.kind === "image") {
          const meta = getImageMeta(it.id);
          const buf = readImagePng(it.id);
          if (!meta || !buf) continue;
          const png = probeImageSize(buf);
          if (!png) continue;
          const id = createImage({
            name: `${meta.name.replace(/\.[^.]+$/, "")} 副本`,
            category_id: folderId,
            width: png.width,
            height: png.height,
            pixel_count: png.width * png.height,
            data: buf,
            source_file: meta.source_file,
            metadata: meta.metadata,
          });
          created.push({ kind: "image", id });
        } else {
          const row = getVideo(it.id);
          const abs = row ? resolveStoredPath(row.file_path) : null;
          if (!row || !abs || !existsSync(abs)) continue;
          const ext = extname(abs);
          const tmp = join(TMP_DIR, `copy_${Date.now()}_${it.id}${ext}`);
          copyFileSync(abs, tmp);
          const id = createVideo({
            name: `${row.name} 副本`,
            sourcePath: tmp,
            categoryId: folderId,
            width: row.width,
            height: row.height,
            fps: row.fps,
            duration: row.duration,
            frames: row.frames,
            sizeBytes: statSync(tmp).size,
          });
          created.push({ kind: "video", id });
        }
      }
      res.status(201).json({ items: created });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });
}
