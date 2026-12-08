import Database from "better-sqlite3";
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  unlinkSync,
  existsSync,
  renameSync,
  rmSync,
  statSync,
  readdirSync,
} from "node:fs";
import { dirname, resolve, join, extname, isAbsolute, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
/**
 * 项目根目录。这个项目放在移动硬盘上，插到不同电脑上盘符会变（F: / I: / J: …），
 * 所以数据库里绝不能存绝对路径 —— 盘符一变所有图片都会读不出来。
 * 统一以「相对项目根目录」的形式存库，运行时再按当前的 PROJECT_ROOT 解析。
 */
const PROJECT_ROOT = resolve(__dirname, "..");
const DATA_DIR = resolve(PROJECT_ROOT, "data");
mkdirSync(DATA_DIR, { recursive: true });

// 素材文件存储目录：data/library/，缩略图目录：data/library/.thumbs/
export const STORAGE_DIR = resolve(DATA_DIR, "library");
export const THUMBS_DIR = resolve(STORAGE_DIR, ".thumbs");
mkdirSync(STORAGE_DIR, { recursive: true });
mkdirSync(THUMBS_DIR, { recursive: true });

const DB_PATH = resolve(DATA_DIR, "slicelab.db");

/** 缩略图最长边（px）。素材库网格展示用，兼顾清晰度与体积。 */
export const THUMB_MAX = 320;

export const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

// ============ Schema ============
db.exec(`
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  parent_id INTEGER,
  sort_order INTEGER DEFAULT 0,
  dir_path TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (parent_id) REFERENCES categories(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS images (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  category_id INTEGER,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  pixel_count INTEGER DEFAULT 0,
  data BLOB,
  thumbnail BLOB,
  file_path TEXT,
  thumb_path TEXT,
  source_file TEXT,
  metadata TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_images_category ON images(category_id);
CREATE INDEX IF NOT EXISTS idx_images_name ON images(name);

-- 视频素材：和图片共用一套「文件夹 = 分类」，直接出现在素材库里
CREATE TABLE IF NOT EXISTS video_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  file_path TEXT NOT NULL,
  category_id INTEGER,
  poster_path TEXT,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  fps REAL NOT NULL DEFAULT 24,
  duration REAL NOT NULL DEFAULT 0,
  frames INTEGER NOT NULL DEFAULT 0,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL
);
`);

// ============ Schema 迁移：为旧库添加新列 ============
try {
  const cols = db.pragma("table_info(images)") as { name: string; notnull: number }[];
  const hasFilePath = cols.some((c) => c.name === "file_path");
  const hasThumbPath = cols.some((c) => c.name === "thumb_path");
  if (!hasFilePath) db.exec("ALTER TABLE images ADD COLUMN file_path TEXT");
  if (!hasThumbPath) db.exec("ALTER TABLE images ADD COLUMN thumb_path TEXT");

  // 旧库的 data/thumbnail 列可能是 NOT NULL，导致迁移时无法置 NULL。
  // 通过重建表把这两列改为可空（SQLite 不支持 ALTER COLUMN）。
  const dataCol = cols.find((c) => c.name === "data");
  const thumbCol = cols.find((c) => c.name === "thumbnail");
  if ((dataCol && dataCol.notnull === 1) || (thumbCol && thumbCol.notnull === 1)) {
    console.log("[db] rebuilding images table to relax NOT NULL on data/thumbnail...");
    db.exec(`
CREATE TABLE images_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  category_id INTEGER,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  pixel_count INTEGER DEFAULT 0,
  data BLOB,
  thumbnail BLOB,
  file_path TEXT,
  thumb_path TEXT,
  source_file TEXT,
  metadata TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL
);
INSERT INTO images_new (id, name, category_id, width, height, pixel_count, data, thumbnail, file_path, thumb_path, source_file, metadata, created_at, updated_at)
SELECT id, name, category_id, width, height, pixel_count, data, thumbnail, file_path, thumb_path, source_file, metadata, created_at, updated_at FROM images;
DROP TABLE images;
ALTER TABLE images_new RENAME TO images;
CREATE INDEX IF NOT EXISTS idx_images_category ON images(category_id);
CREATE INDEX IF NOT EXISTS idx_images_name ON images(name);
`);
    console.log("[db] images table rebuilt.");
  }
} catch (e) {
  console.error("[db] schema migration failed:", e);
}

// ============ 文件夹化迁移（2026-12-04） ============
// 从这一版开始，分类 = 硬盘上的真实文件夹：data/library/<分类路径>/。
// 旧库的图片平铺在 data/library 根目录，启动时搬进各自分类目录。
try {
  const catCols = db.pragma("table_info(categories)") as { name: string }[];
  if (!catCols.some((c) => c.name === "dir_path")) {
    db.exec("ALTER TABLE categories ADD COLUMN dir_path TEXT");
  }
  const vidCols = db.pragma("table_info(video_sources)") as { name: string }[];
  for (const col of ["category_id", "poster_path", "updated_at"]) {
    if (!vidCols.some((c) => c.name === col)) {
      const type = col === "category_id" ? "INTEGER" : "TEXT";
      db.exec(`ALTER TABLE video_sources ADD COLUMN ${col} ${type}`);
    }
  }
  db.exec("CREATE INDEX IF NOT EXISTS idx_videos_category ON video_sources(category_id)");
} catch (e) {
  console.error("[db] folder schema migration failed:", e);
}

// ============ 文件存储辅助函数 ============
/** 将任意名称转为安全的文件名片段（去掉路径分隔符等危险字符） */
export function safeFileName(name: string): string {
  // 去掉扩展名（统一存 png），去掉路径分隔符和控制字符
  const base = name.replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").trim();
  return base || "image";
}

/** 文件夹名：保留扩展点名（文件夹一般不带扩展名，但用户可能输入 a.b） */
export function safeFolderName(name: string): string {
  const base = String(name || "")
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, "_")
    .replace(/^\.+$/, "_")
    .trim();
  return base || "新建文件夹";
}

// ============ 文件夹（分类）路径 ============
/**
 * 分类 = 真实文件夹：
 *   categories.dir_path 存相对 data/library 的 POSIX 路径（如 "角色/主角"）。
 *   图片/视频文件直接落在这个目录里。
 */
const folderPathCache = new Map<number, string>();

export function invalidateFolderCache(): void {
  folderPathCache.clear();
}

/** 分类对应的相对目录（"" 表示 library 根） */
export function categoryDirRel(categoryId: number | null | undefined): string {
  if (categoryId === null || categoryId === undefined) return "";
  const cached = folderPathCache.get(categoryId);
  if (cached !== undefined) return cached;
  const row = db.prepare("SELECT dir_path FROM categories WHERE id = ?").get(categoryId) as
    | { dir_path: string | null }
    | undefined;
  const rel = String(row?.dir_path || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  folderPathCache.set(categoryId, rel);
  return rel;
}

/** 分类对应的绝对目录 */
export function categoryDirAbs(categoryId: number | null | undefined): string {
  const rel = categoryDirRel(categoryId);
  return rel ? resolve(STORAGE_DIR, rel) : STORAGE_DIR;
}

/** 生成素材原图的硬盘路径：data/library/<分类目录>/<safeName>__<id>.png */
export function imageFilePath(id: number, name: string, categoryId: number | null = null): string {
  return join(categoryDirAbs(categoryId), `${safeFileName(name)}__${id}.png`);
}

/** 生成素材缩略图的硬盘路径：data/library/.thumbs/<id>.png */
export function imageThumbPath(id: number): string {
  return join(THUMBS_DIR, `${id}.png`);
}

/** 生成视频文件的硬盘路径：data/library/<分类目录>/<safeName>__v<id>.<ext> */
export function videoFilePath(id: number, name: string, categoryId: number | null, ext = ".mp4"): string {
  const e = ext.startsWith(".") ? ext : `.${ext}`;
  return join(categoryDirAbs(categoryId), `${safeFileName(name)}__v${id}${e}`);
}

/** 给目标目录里的文件挑一个不冲突的名字 */
function uniqueFilePath(dir: string, filename: string): string {
  const ext = extname(filename);
  const base = filename.slice(0, filename.length - ext.length);
  let candidate = join(dir, filename);
  let i = 2;
  while (existsSync(candidate)) {
    candidate = join(dir, `${base}_${i}${ext}`);
    i++;
  }
  return candidate;
}

/** 重算并写入全部分类的 dir_path（父子层级 → 物理路径） */
export function refreshCategoryDirPaths(): Map<number, string> {
  const rows = db
    .prepare("SELECT id, name, parent_id FROM categories ORDER BY sort_order ASC, id ASC")
    .all() as { id: number; name: string; parent_id: number | null }[];
  const byParent = new Map<number | null, typeof rows>();
  for (const r of rows) {
    const key = r.parent_id ?? null;
    const list = byParent.get(key) || [];
    list.push(r);
    byParent.set(key, list);
  }
  const result = new Map<number, string>();
  const walk = (parentId: number | null, parentPath: string) => {
    const used = new Set<string>();
    for (const node of byParent.get(parentId) || []) {
      let base = safeFolderName(node.name);
      let candidate = parentPath ? `${parentPath}/${base}` : base;
      let i = 2;
      while (used.has(candidate.toLowerCase())) {
        candidate = parentPath ? `${parentPath}/${base}_${i}` : `${base}_${i}`;
        i++;
      }
      used.add(candidate.toLowerCase());
      result.set(node.id, candidate);
      walk(node.id, candidate);
    }
  };
  walk(null, "");
  const upd = db.prepare("UPDATE categories SET dir_path = ? WHERE id = ? AND (dir_path IS NULL OR dir_path <> ?)");
  const tx = db.transaction(() => {
    for (const [id, rel] of result) upd.run(rel, id, rel);
  });
  tx();
  invalidateFolderCache();
  return result;
}

/** 确保每个分类目录都真实存在 */
export function ensureCategoryDirs(): number {
  let made = 0;
  const rows = db
    .prepare("SELECT id, dir_path FROM categories WHERE dir_path IS NOT NULL")
    .all() as { id: number; dir_path: string }[];
  for (const r of rows) {
    const abs = resolve(STORAGE_DIR, r.dir_path);
    if (!existsSync(abs)) {
      try {
        mkdirSync(abs, { recursive: true });
        made++;
      } catch (e) {
        console.error(`[folder] mkdir failed ${r.dir_path}:`, e);
      }
    }
  }
  return made;
}

/**
 * 旧数据迁移：把平铺在 data/library 根目录的图片/视频搬进各自分类目录。
 * 只在路径确实变化时执行 rename，重复启动无副作用。
 */
export function migrateLibraryFiles(): { images: number; videos: number } {
  refreshCategoryDirPaths();
  ensureCategoryDirs();
  let images = 0;
  let videos = 0;

  const imgRows = db
    .prepare("SELECT id, name, category_id, file_path FROM images WHERE file_path IS NOT NULL")
    .all() as { id: number; name: string; category_id: number | null; file_path: string }[];
  for (const r of imgRows) {
    const cur = resolveStoredPath(r.file_path);
    if (!cur || !existsSync(cur)) continue;
    const dir = categoryDirAbs(r.category_id);
    const target = join(dir, `${safeFileName(r.name)}__${r.id}.png`);
    if (resolve(cur) === resolve(target)) continue;
    try {
      mkdirSync(dir, { recursive: true });
      const finalPath = existsSync(target) ? uniqueFilePath(dir, `${safeFileName(r.name)}__${r.id}.png`) : target;
      renameSync(cur, finalPath);
      db.prepare("UPDATE images SET file_path = ? WHERE id = ?").run(toStoredPath(finalPath), r.id);
      images++;
    } catch (e) {
      console.error(`[folder] move image ${r.id} failed:`, e);
    }
  }

  const vidRows = db
    .prepare("SELECT id, name, category_id, file_path FROM video_sources WHERE file_path IS NOT NULL")
    .all() as { id: number; name: string; category_id: number | null; file_path: string }[];
  for (const r of vidRows) {
    const cur = resolveStoredPath(r.file_path);
    if (!cur || !existsSync(cur)) continue;
    const ext = extname(cur) || ".mp4";
    const dir = categoryDirAbs(r.category_id);
    const target = join(dir, `${safeFileName(r.name)}__v${r.id}${ext}`);
    if (resolve(cur) === resolve(target)) continue;
    try {
      mkdirSync(dir, { recursive: true });
      const finalPath = existsSync(target) ? uniqueFilePath(dir, `${safeFileName(r.name)}__v${r.id}${ext}`) : target;
      renameSync(cur, finalPath);
      db.prepare("UPDATE video_sources SET file_path = ? WHERE id = ?").run(toStoredPath(finalPath), r.id);
      videos++;
    } catch (e) {
      console.error(`[folder] move video ${r.id} failed:`, e);
    }
  }
  if (images || videos) {
    console.log(`[folder] 已将 ${images} 张图片、${videos} 个视频归入文件夹。`);
  }
  return { images, videos };
}

// ============ 可移植路径：入库存相对路径，读取时按当前项目根解析 ============
/** 素材库在项目中固定位置的相对前缀，用于从任意盘符的绝对路径里还原相对路径 */
const LIBRARY_MARKER = "data/library/";

function toPosix(p: string): string {
  return p.split("\\").join("/");
}

/** 磁盘绝对路径 -> 入库形式（相对项目根，统一 / 分隔）。跨盘符也能正确还原。 */
export function toStoredPath(abs: string): string {
  const norm = toPosix(abs);
  const idx = norm.toLowerCase().lastIndexOf(LIBRARY_MARKER);
  if (idx >= 0) return norm.slice(idx);
  return toPosix(relative(PROJECT_ROOT, abs));
}

/**
 * 入库路径 -> 当前机器上的真实绝对路径。
 * 兼容三种历史数据：
 *   ① 相对路径（新格式，与盘符无关）
 *   ② 当前盘符的绝对路径
 *   ③ 旧盘符的绝对路径（如 F:\...，换电脑/换盘符后最常见的情况）
 */
export function resolveStoredPath(stored: string | null | undefined): string | null {
  if (!stored) return null;
  if (isAbsolute(stored)) {
    if (existsSync(stored)) return stored; // ②
    // ③ 盘符已变：取 data/library/ 之后的部分，重新挂到当前项目根
    const norm = toPosix(stored);
    const idx = norm.toLowerCase().lastIndexOf(LIBRARY_MARKER);
    if (idx >= 0) return resolve(PROJECT_ROOT, norm.slice(idx));
    return stored;
  }
  return resolve(PROJECT_ROOT, stored); // ①
}

/**
 * 启动时把库里残留的绝对路径一次性改写为相对路径。
 * 跑过一次后就永久与盘符无关，下次换电脑不再需要修。
 */
export function normalizeStoredPaths(): number {
  let changed = 0;
  try {
    // 只挑出仍是绝对路径的行（Windows 绝对路径第 2 个字符是冒号），避免全表改写
    const rows = db
      .prepare(
        `SELECT id, file_path, thumb_path FROM images
         WHERE (file_path IS NOT NULL AND substr(file_path, 2, 1) = ':')
            OR (thumb_path IS NOT NULL AND substr(thumb_path, 2, 1) = ':')`
      )
      .all() as { id: number; file_path: string | null; thumb_path: string | null }[];
    const upd = db.prepare(`UPDATE images SET file_path = ?, thumb_path = ? WHERE id = ?`);
    const tx = db.transaction((items: typeof rows) => {
      for (const r of items) {
        const fp =
          r.file_path && isAbsolute(r.file_path) ? toStoredPath(r.file_path) : r.file_path;
        const tp =
          r.thumb_path && isAbsolute(r.thumb_path) ? toStoredPath(r.thumb_path) : r.thumb_path;
        if (fp !== r.file_path || tp !== r.thumb_path) {
          upd.run(fp, tp, r.id);
          changed++;
        }
      }
    });
    tx(rows);
    if (changed > 0) {
      console.log(
        `[db] 已将 ${changed} 条记录的绝对路径改为相对路径（此后换电脑/换盘符不再失效）。`
      );
    }
  } catch (e) {
    console.error("[db] 路径归一化失败:", e);
  }
  return changed;
}

/** 启动时迁移：把已有 BLOB 写到硬盘，更新 file_path/thumb_path，清空 BLOB */
export function migrateBlobsToDisk(): { migrated: number } {
  const rows = db
    .prepare(
      `SELECT id, name, category_id, data, thumbnail FROM images WHERE file_path IS NULL AND data IS NOT NULL`
    )
    .all() as {
    id: number;
    name: string;
    category_id: number | null;
    data: Buffer;
    thumbnail: Buffer | null;
  }[];
  let migrated = 0;
  for (const r of rows) {
    try {
      const fp = imageFilePath(r.id, r.name, r.category_id);
      writeFileSync(fp, r.data);
      let tp: string | null = null;
      if (r.thumbnail && r.thumbnail.length > 0) {
        tp = imageThumbPath(r.id);
        writeFileSync(tp, r.thumbnail);
      }
      db.prepare(
        `UPDATE images SET file_path = ?, thumb_path = ?, data = NULL, thumbnail = NULL WHERE id = ?`
      ).run(toStoredPath(fp), tp ? toStoredPath(tp) : null, r.id);
      migrated++;
    } catch (e) {
      console.error(`[migrate] image ${r.id} failed:`, e);
    }
  }
  if (migrated > 0) {
    console.log(`[db] migrated ${migrated} BLOB(s) to disk storage.`);
    // 回收 BLOB 清空后遗留的空闲页，并截断 WAL
    try {
      db.pragma("wal_checkpoint(TRUNCATE)");
      db.exec("VACUUM");
      console.log("[db] VACUUM completed to reclaim disk space.");
    } catch (e) {
      console.error("[db] VACUUM failed:", e);
    }
  }
  return { migrated };
}

// ============ Types ============
export interface CategoryRow {
  id: number;
  name: string;
  parent_id: number | null;
  sort_order: number;
  dir_path: string | null;
  created_at: string;
}

export interface ImageRow {
  id: number;
  name: string;
  category_id: number | null;
  width: number;
  height: number;
  pixel_count: number;
  data: Buffer | null;
  thumbnail: Buffer | null;
  file_path: string | null;
  thumb_path: string | null;
  source_file: string | null;
  metadata: string | null;
  created_at: string;
  updated_at: string;
}

export interface ImageMeta {
  id: number;
  name: string;
  category_id: number | null;
  width: number;
  height: number;
  pixel_count: number;
  source_file: string | null;
  metadata: any;
  created_at: string;
  updated_at: string;
}

/** 安全解析 metadata：历史脏数据（非法 JSON）不应让整个列表接口 500 */
function safeParseMeta(raw: string | null): any {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// ============ Categories ============
export function listCategories(): CategoryRow[] {
  return db
    .prepare(`SELECT * FROM categories ORDER BY sort_order ASC, id ASC`)
    .all() as CategoryRow[];
}

/** 在指定父目录下挑一个不冲突的相对目录（同时避开已存在的物理目录） */
function pickUniqueCategoryPath(
  parentId: number | null,
  name: string,
  excludeId: number | null = null
): string {
  const parentRel = parentId ? categoryDirRel(parentId) : "";
  const base = safeFolderName(name);
  const taken = new Set<string>();
  const rows = db
    .prepare("SELECT id, dir_path FROM categories WHERE id <> ?")
    .all(excludeId ?? -1) as { id: number; dir_path: string | null }[];
  for (const r of rows) {
    if (r.dir_path) taken.add(r.dir_path.toLowerCase());
  }
  let candidate = parentRel ? `${parentRel}/${base}` : base;
  let i = 2;
  while (
    taken.has(candidate.toLowerCase()) ||
    existsSync(resolve(STORAGE_DIR, candidate))
  ) {
    candidate = parentRel ? `${parentRel}/${base}_${i}` : `${base}_${i}`;
    i++;
  }
  return candidate;
}

export function createCategory(name: string, parentId: number | null): CategoryRow {
  const parent = parentId !== null ? getCategory(parentId) : undefined;
  if (parentId !== null && !parent) throw new Error("父文件夹不存在");
  const rel = pickUniqueCategoryPath(parentId, name);
  const info = db
    .prepare(`INSERT INTO categories (name, parent_id, dir_path) VALUES (?, ?, ?)`)
    .run(name.trim(), parentId, rel);
  const id = info.lastInsertRowid as number;
  try {
    mkdirSync(resolve(STORAGE_DIR, rel), { recursive: true });
  } catch (e) {
    console.error(`[folder] create dir failed ${rel}:`, e);
  }
  invalidateFolderCache();
  return getCategory(id)!;
}

export function getCategory(id: number): CategoryRow | undefined {
  return db
    .prepare(`SELECT * FROM categories WHERE id = ?`)
    .get(id) as CategoryRow | undefined;
}

/** 批量改写 images/videos 的 file_path 前缀（目录改名/移动后调用） */
function rewriteStoredPathPrefix(oldRel: string, newRel: string): void {
  if (!oldRel || oldRel === newRel) return;
  const oldPrefix = `data/library/${oldRel}/`.toLowerCase();
  const newPrefix = `data/library/${newRel}/`;
  const tx = db.transaction(() => {
    const upd = db.prepare("UPDATE images SET file_path = ? WHERE id = ?");
    const rows = db
      .prepare("SELECT id, file_path FROM images WHERE file_path IS NOT NULL")
      .all() as { id: number; file_path: string }[];
    for (const r of rows) {
      if (r.file_path.toLowerCase().startsWith(oldPrefix)) {
        upd.run(newPrefix + r.file_path.slice(`data/library/${oldRel}/`.length), r.id);
      }
    }
    const updV = db.prepare("UPDATE video_sources SET file_path = ? WHERE id = ?");
    const vrows = db
      .prepare("SELECT id, file_path FROM video_sources WHERE file_path IS NOT NULL")
      .all() as { id: number; file_path: string }[];
    for (const r of vrows) {
      if (r.file_path.toLowerCase().startsWith(oldPrefix)) {
        updV.run(newPrefix + r.file_path.slice(`data/library/${oldRel}/`.length), r.id);
      }
    }
  });
  tx();
}

/**
 * 更新文件夹：改名 / 移动（可同时）。
 * 物理目录一起搬家，子文件夹与其中所有图片/视频路径同步更新。
 */
export function updateCategoryFolder(
  id: number,
  patch: { name?: string; parentId?: number | null }
): CategoryRow {
  const cur = getCategory(id);
  if (!cur) throw new Error("文件夹不存在");
  const newParent = patch.parentId !== undefined ? patch.parentId : cur.parent_id;
  if (newParent !== null) {
    if (newParent === id) throw new Error("不能把文件夹移动到自身下");
    let walk: number | null = newParent;
    while (walk !== null) {
      const row = getCategory(walk);
      if (!row) break;
      if (row.parent_id === id || walk === id) throw new Error("不能把文件夹移动到它的子文件夹下");
      walk = row.parent_id;
    }
  }
  const newName = (patch.name ?? cur.name).trim();
  if (!newName) throw new Error("文件夹名称不能为空");

  // 旧库可能还没算过 dir_path：先补一次
  if (!cur.dir_path) refreshCategoryDirPaths();
  const fresh = getCategory(id)!;
  const oldRel = fresh.dir_path || "";
  const newRel = pickUniqueCategoryPath(newParent, newName, id);

  if (oldRel && newRel && oldRel !== newRel) {
    const oldAbs = resolve(STORAGE_DIR, oldRel);
    const newAbs = resolve(STORAGE_DIR, newRel);
    try {
      if (existsSync(oldAbs) && !existsSync(newAbs)) {
        mkdirSync(dirname(newAbs), { recursive: true });
        renameSync(oldAbs, newAbs);
      }
    } catch (e) {
      console.error(`[folder] rename dir ${oldRel} -> ${newRel} failed:`, e);
      throw new Error("文件夹改名失败（可能被占用），请关闭占用该目录的程序后重试");
    }
  }

  const tx = db.transaction(() => {
    // 节点自身
    db.prepare("UPDATE categories SET name = ?, parent_id = ?, dir_path = ? WHERE id = ?").run(
      newName,
      newParent,
      newRel,
      id
    );
    // 所有后代：前缀替换
    if (oldRel) {
      const childRows = db
        .prepare("SELECT id, dir_path FROM categories WHERE dir_path LIKE ?")
        .all(`${oldRel}/%`) as { id: number; dir_path: string }[];
      const upd = db.prepare("UPDATE categories SET dir_path = ? WHERE id = ?");
      for (const c of childRows) {
        upd.run(newRel + c.dir_path.slice(oldRel.length), c.id);
      }
    }
  });
  tx();
  rewriteStoredPathPrefix(oldRel, newRel);
  invalidateFolderCache();
  try {
    mkdirSync(resolve(STORAGE_DIR, newRel), { recursive: true });
  } catch { /* ignore */ }
  return getCategory(id)!;
}

export function renameCategory(id: number, name: string): void {
  updateCategoryFolder(id, { name });
}

export function moveCategory(id: number, parentId: number | null): void {
  updateCategoryFolder(id, { parentId });
}

/**
 * 删除文件夹：内容和子文件夹全部上移到上一级，再删掉空目录。
 * 这样不会误删素材，也符合「删除分类但保留文件」的预期。
 */
export function deleteCategory(id: number): void {
  const cur = getCategory(id);
  if (!cur) return;
  const parentId = cur.parent_id;
  const parentAbs = categoryDirAbs(parentId);
  const oldRel = cur.dir_path || "";
  const oldAbs = oldRel ? resolve(STORAGE_DIR, oldRel) : "";

  // 1) 直属图片 / 视频搬到父目录
  const imgIds = (
    db.prepare("SELECT id FROM images WHERE category_id = ?").all(id) as { id: number }[]
  ).map((r) => r.id);
  for (const imgId of imgIds) moveImage(imgId, parentId);
  const vidIds = (
    db.prepare("SELECT id FROM video_sources WHERE category_id = ?").all(id) as { id: number }[]
  ).map((r) => r.id);
  for (const vidId of vidIds) moveVideo(vidId, parentId);

  // 2) 子文件夹上移
  const children = db
    .prepare("SELECT id FROM categories WHERE parent_id = ?")
    .all(id) as { id: number }[];
  for (const c of children) updateCategoryFolder(c.id, { parentId });

  // 3) 目录里可能还有没入库的散文件：一并搬到父目录
  if (oldAbs && existsSync(oldAbs)) {
    try {
      mkdirSync(parentAbs, { recursive: true });
      for (const name of readdirSync(oldAbs)) {
        const src = join(oldAbs, name);
        try {
          const st = statSync(src);
          if (st.isDirectory()) continue;
          renameSync(src, uniqueFilePath(parentAbs, name));
        } catch { /* ignore */ }
      }
      try {
        rmSync(oldAbs, { recursive: true, force: true });
      } catch { /* ignore */ }
    } catch (e) {
      console.error(`[folder] cleanup ${oldRel} failed:`, e);
    }
  }

  db.prepare("DELETE FROM categories WHERE id = ?").run(id);
  invalidateFolderCache();
}

// ============ Images ============
export function listImages(opts: {
  categoryId?: number | null;
  search?: string;
  limit?: number;
  offset?: number;
}): { items: ImageMeta[]; total: number } {
  const where: string[] = [];
  const params: any[] = [];
  if (opts.categoryId !== undefined) {
    where.push(`category_id ${opts.categoryId === null ? "IS NULL" : "= ?"}`);
    if (opts.categoryId !== null) params.push(opts.categoryId);
  }
  if (opts.search) {
    // 配合调用方对 % _ \ 的转义
    where.push(`name LIKE ? ESCAPE '\\'`);
    params.push(`%${opts.search}%`);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  // 钳制分页参数，避免超大 limit / 负数 offset 拖垮服务
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? 100) || 100, 1), 5000);
  const offset = Math.max(Math.floor(opts.offset ?? 0) || 0, 0);

  const total = (
    db.prepare(`SELECT COUNT(*) as c FROM images ${whereSql}`).get(...params) as {
      c: number;
    }
  ).c;

  const rows = db
    .prepare(
      `SELECT id, name, category_id, width, height, pixel_count, source_file, metadata, created_at, updated_at
       FROM images ${whereSql}
       ORDER BY created_at DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset) as any[];

  const items: ImageMeta[] = rows.map((r) => ({
    ...r,
    metadata: safeParseMeta(r.metadata),
  }));
  return { items, total };
}

export function listImagesByIds(ids: number[]): ImageMeta[] {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => "?").join(",");
  const rows = db
    .prepare(
      `SELECT id, name, category_id, width, height, pixel_count, source_file, metadata, created_at, updated_at
       FROM images WHERE id IN (${placeholders})`
    )
    .all(...ids) as any[];
  return rows.map((r) => ({
    ...r,
    metadata: safeParseMeta(r.metadata),
  }));
}

export function getImageMeta(id: number): ImageMeta | undefined {
  const row = db
    .prepare(
      `SELECT id, name, category_id, width, height, pixel_count, source_file, metadata, created_at, updated_at
       FROM images WHERE id = ?`
    )
    .get(id) as any;
  if (!row) return undefined;
  return { ...row, metadata: safeParseMeta(row.metadata) };
}

/**
 * 读取图片 PNG bytes：优先从硬盘 file_path 读取，回退读 BLOB（兼容未迁移的数据）
 */
export function getImageData(id: number): ImageRow | undefined {
  return db.prepare(`SELECT * FROM images WHERE id = ?`).get(id) as
    | ImageRow
    | undefined;
}

/** 读取图片 PNG bytes（从硬盘或 BLOB） */
export function readImagePng(id: number): Buffer | null {
  const row = getImageData(id);
  if (!row) return null;
  const fp = resolveStoredPath(row.file_path);
  if (fp && existsSync(fp)) {
    return readFileSync(fp);
  }
  return row.data ?? null;
}

// ============ 缩略图 ============
/**
 * 区域平均降采样（比最近邻更平滑，避免缩略图出现摩尔纹/锯齿）。
 * 输入输出均为 PNG bytes；非 PNG 或解码失败时返回 null。
 */
function downscalePng(buf: Buffer, maxSize: number): Buffer | null {
  try {
    const png = PNG.sync.read(buf);
    const { width, height } = png;
    if (width === 0 || height === 0) return null;
    const scale = Math.min(1, maxSize / Math.max(width, height));
    const tw = Math.max(1, Math.round(width * scale));
    const th = Math.max(1, Math.round(height * scale));
    const out = new PNG({ width: tw, height: th });
    const xRatio = width / tw;
    const yRatio = height / th;
    for (let y = 0; y < th; y++) {
      const sy0 = Math.floor(y * yRatio);
      const sy1 = Math.min(height, Math.max(sy0 + 1, Math.floor((y + 1) * yRatio)));
      for (let x = 0; x < tw; x++) {
        const sx0 = Math.floor(x * xRatio);
        const sx1 = Math.min(width, Math.max(sx0 + 1, Math.floor((x + 1) * xRatio)));
        let r = 0, g = 0, b = 0, a = 0, n = 0;
        for (let sy = sy0; sy < sy1; sy++) {
          for (let sx = sx0; sx < sx1; sx++) {
            const si = (sy * width + sx) * 4;
            const alpha = png.data[si + 3];
            // 预乘 alpha 后平均，避免透明像素污染 RGB
            r += png.data[si] * alpha;
            g += png.data[si + 1] * alpha;
            b += png.data[si + 2] * alpha;
            a += alpha;
            n++;
          }
        }
        if (n === 0) continue;
        const di = (y * tw + x) * 4;
        if (a > 0) {
          out.data[di] = Math.round(r / a);
          out.data[di + 1] = Math.round(g / a);
          out.data[di + 2] = Math.round(b / a);
          out.data[di + 3] = Math.round(a / n);
        } else {
          out.data[di] = 0;
          out.data[di + 1] = 0;
          out.data[di + 2] = 0;
          out.data[di + 3] = 0;
        }
      }
    }
    return PNG.sync.write(out, { deflateLevel: 6 });
  } catch {
    // 非 PNG（例如历史上传的 JPEG 被保存成 .png）会在此失败，交给调用方回退
    return null;
  }
}

/** 生成失败过的 id，避免每次请求都重跑昂贵的解码 */
const thumbFailed = new Set<number>();

/**
 * 确保缩略图存在：缺失则即时生成、写盘并把路径回写数据库。
 * 返回缩略图 bytes；无法生成时返回 null（调用方应回退到原图）。
 */
export function ensureThumbnail(id: number): Buffer | null {
  const row = getImageData(id);
  if (!row) return null;

  // 1) 已生成且文件仍在
  const tp0 = resolveStoredPath(row.thumb_path);
  if (tp0 && existsSync(tp0)) {
    try {
      return readFileSync(tp0);
    } catch {
      /* 文件损坏则继续走重新生成 */
    }
  }
  if (thumbFailed.has(id)) return null;

  // 2) 用原图生成
  const fp0 = resolveStoredPath(row.file_path);
  const src = fp0 && existsSync(fp0) ? readFileSync(fp0) : row.data;
  if (!src || src.length === 0) return null;
  const thumb = downscalePng(src, THUMB_MAX);
  if (!thumb) {
    thumbFailed.add(id);
    return null;
  }

  // 3) 落盘并回写路径
  const tp = imageThumbPath(id);
  try {
    writeFileSync(tp, thumb);
    db.prepare(`UPDATE images SET thumb_path = ? WHERE id = ?`).run(toStoredPath(tp), id);
  } catch (e) {
    console.error(`[thumb] persist failed for image ${id}:`, e);
  }
  return thumb;
}

/** 列出缩略图缺失（或文件已丢失）的图片 id */
export function listImageIdsMissingThumb(): number[] {
  const rows = db
    .prepare(`SELECT id, thumb_path, file_path FROM images ORDER BY id DESC`)
    .all() as { id: number; thumb_path: string | null; file_path: string | null }[];
  return rows
    .filter((r) => {
      if (thumbFailed.has(r.id)) return false;
      const tp = resolveStoredPath(r.thumb_path);
      const fp = resolveStoredPath(r.file_path);
      return (!tp || !existsSync(tp)) && (fp ? existsSync(fp) : true);
    })
    .map((r) => r.id);
}

/**
 * 为单张图补齐缩略图（供启动后的后台预热调用，逐张让出事件循环）。
 */
export function buildThumbnail(id: number): boolean {
  try {
    return ensureThumbnail(id) !== null;
  } catch (e) {
    console.error(`[thumb] build failed for image ${id}:`, e);
    thumbFailed.add(id);
    return false;
  }
}

/** 读取缩略图 PNG bytes：缺失时即时生成并缓存，实在生成不了才回退原图 */
export function readImageThumb(id: number): Buffer | null {
  try {
    const t = ensureThumbnail(id);
    if (t) return t;
  } catch (e) {
    console.error(`[thumb] ensure failed for image ${id}:`, e);
  }
  return readImagePng(id);
}

/**
 * 落盘原图 + 缩略图，返回磁盘路径。
 * 缩略图未显式提供时自动用原图生成，保证新导入的素材立即有缩略图可用。
 */
function writeImageFiles(
  id: number,
  name: string,
  data: Buffer,
  thumbnail?: Buffer | null,
  categoryId: number | null = null
): { fp: string; tp: string | null } {
  const fp = imageFilePath(id, name, categoryId);
  mkdirSync(dirname(fp), { recursive: true });
  writeFileSync(fp, data);

  let thumbBuf = thumbnail && thumbnail.length > 0 ? thumbnail : downscalePng(data, THUMB_MAX);
  if (!thumbBuf) {
    thumbFailed.add(id);
    return { fp, tp: null };
  }
  const tp = imageThumbPath(id);
  try {
    writeFileSync(tp, thumbBuf);
  } catch (e) {
    console.error(`[thumb] write failed for image ${id}:`, e);
    thumbFailed.add(id);
    return { fp, tp: null };
  }
  return { fp, tp };
}

export interface CreateImageInput {
  name: string;
  category_id?: number | null;
  width: number;
  height: number;
  pixel_count?: number;
  data: Buffer; // PNG bytes
  thumbnail?: Buffer | null;
  source_file?: string | null;
  metadata?: any;
}

export function createImage(input: CreateImageInput): number {
  // 先插入得到 id，再写盘，再更新路径
  const stmt = db.prepare(
    `INSERT INTO images (name, category_id, width, height, pixel_count, data, thumbnail, source_file, metadata)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const info = stmt.run(
    input.name,
    input.category_id ?? null,
    input.width,
    input.height,
    input.pixel_count ?? 0,
    input.data,
    input.thumbnail ?? null,
    input.source_file ?? null,
    input.metadata ? JSON.stringify(input.metadata) : null
  );
  const id = info.lastInsertRowid as number;
  // 写入硬盘（原图 + 缩略图），并清空 BLOB
  const { fp, tp } = writeImageFiles(id, input.name, input.data, input.thumbnail, input.category_id ?? null);
  db.prepare(
    `UPDATE images SET file_path = ?, thumb_path = ?, data = NULL, thumbnail = NULL WHERE id = ?`
  ).run(toStoredPath(fp), tp ? toStoredPath(tp) : null, id);
  return id;
}

export function createImagesBatch(inputs: CreateImageInput[]): number[] {
  const insertStmt = db.prepare(
    `INSERT INTO images (name, category_id, width, height, pixel_count, data, thumbnail, source_file, metadata)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const updateStmt = db.prepare(
    `UPDATE images SET file_path = ?, thumb_path = ?, data = NULL, thumbnail = NULL WHERE id = ?`
  );
  const ids: number[] = [];
  const tx = db.transaction((items: CreateImageInput[]) => {
    for (const input of items) {
      const info = insertStmt.run(
        input.name,
        input.category_id ?? null,
        input.width,
        input.height,
        input.pixel_count ?? 0,
        input.data,
        input.thumbnail ?? null,
        input.source_file ?? null,
        input.metadata ? JSON.stringify(input.metadata) : null
      );
      const id = info.lastInsertRowid as number;
      ids.push(id);
    }
  });
  tx(inputs);
  // 事务提交后写盘（避免事务过大）
  for (let i = 0; i < inputs.length; i++) {
    const id = ids[i];
    const input = inputs[i];
    const { fp, tp } = writeImageFiles(id, input.name, input.data, input.thumbnail, input.category_id ?? null);
    updateStmt.run(toStoredPath(fp), tp ? toStoredPath(tp) : null, id);
  }
  return ids;
}

export function renameImage(id: number, name: string): void {
  // 同步重命名硬盘文件（留在原文件夹里）
  const row = getImageData(id);
  const fp = resolveStoredPath(row?.file_path);
  if (fp && existsSync(fp)) {
    const newFp = imageFilePath(id, name, row?.category_id ?? null);
    if (resolve(newFp) !== resolve(fp)) {
      try {
        mkdirSync(dirname(newFp), { recursive: true });
        renameSync(fp, newFp);
      } catch (e) {
        console.error(`[rename] image ${id} file rename failed:`, e);
      }
      db.prepare(
        `UPDATE images SET name = ?, file_path = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
      ).run(name, toStoredPath(newFp), id);
      return;
    }
  }
  db.prepare(
    `UPDATE images SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
  ).run(name, id);
}

/**
 * 批量改名：按 ids 顺序依次命名为 <prefix><index>（index 从 1 开始）
 */
export function batchRenameImages(ids: number[], prefix: string): void {
  const stmt = db.prepare(
    `UPDATE images SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
  );
  const tx = db.transaction(() => {
    ids.forEach((id, idx) => {
      const newName = `${prefix}${idx + 1}`;
      // 同步重命名硬盘文件
      const row = getImageData(id);
      const fp = resolveStoredPath(row?.file_path);
      if (fp && existsSync(fp)) {
        const newFp = imageFilePath(id, newName, row?.category_id ?? null);
        if (resolve(newFp) !== resolve(fp)) {
          try {
            mkdirSync(dirname(newFp), { recursive: true });
            renameSync(fp, newFp);
            stmt.run(newName, id);
            db.prepare(
              `UPDATE images SET file_path = ? WHERE id = ?`
            ).run(toStoredPath(newFp), id);
            return;
          } catch (e) {
            console.error(`[batch-rename] image ${id} file rename failed:`, e);
          }
        }
      }
      stmt.run(newName, id);
    });
  });
  tx();
}

/** 替换图片数据（PNG bytes）、尺寸、缩略图 */
export function updateImageData(
  id: number,
  input: { data: Buffer; width: number; height: number; thumbnail?: Buffer | null }
): void {
  // 写入硬盘
  const row = getImageData(id);
  const storedFp = resolveStoredPath(row?.file_path);
  const fp = storedFp && existsSync(storedFp)
    ? storedFp
    : imageFilePath(id, row?.name ?? `image_${id}`, row?.category_id ?? null);
  mkdirSync(dirname(fp), { recursive: true });
  writeFileSync(fp, input.data);
  // 未显式提供缩略图时用新原图自动生成（图片被替换后缩略图必须同步更新）
  const thumbBuf = input.thumbnail && input.thumbnail.length > 0 ? input.thumbnail : downscalePng(input.data, THUMB_MAX);
  let tp: string | null = null;
  if (thumbBuf) {
    tp = imageThumbPath(id);
    try {
      writeFileSync(tp, thumbBuf);
      thumbFailed.delete(id);
    } catch (e) {
      console.error(`[thumb] write failed for image ${id}:`, e);
      tp = null;
    }
  } else {
    thumbFailed.add(id);
  }
  db.prepare(
    `UPDATE images SET data = NULL, thumbnail = NULL, file_path = ?, thumb_path = ?, width = ?, height = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
  ).run(toStoredPath(fp), tp ? toStoredPath(tp) : null, input.width, input.height, id);
}

/** 把图片移动到目标文件夹（物理文件一起搬） */
export function moveImage(id: number, categoryId: number | null): void {
  const row = getImageData(id);
  if (!row) return;
  const cur = resolveStoredPath(row.file_path);
  const targetDir = categoryDirAbs(categoryId);
  const target = join(targetDir, `${safeFileName(row.name)}__${id}.png`);
  let finalPath = target;
  if (cur && existsSync(cur) && resolve(cur) !== resolve(target)) {
    try {
      mkdirSync(targetDir, { recursive: true });
      finalPath = existsSync(target) ? uniqueFilePath(targetDir, `${safeFileName(row.name)}__${id}.png`) : target;
      renameSync(cur, finalPath);
    } catch (e) {
      console.error(`[move] image ${id} file move failed:`, e);
      finalPath = cur;
    }
  }
  db.prepare(
    `UPDATE images SET category_id = ?, file_path = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
  ).run(categoryId, toStoredPath(finalPath), id);
}

export function batchMoveImages(ids: number[], categoryId: number | null): void {
  for (const id of ids) {
    try {
      moveImage(id, categoryId);
    } catch (e) {
      console.error(`[batch-move] image ${id} failed:`, e);
    }
  }
}

// ============ Videos（素材库视频） ============
export interface VideoRow {
  id: number;
  name: string;
  file_path: string;
  category_id: number | null;
  poster_path: string | null;
  width: number;
  height: number;
  fps: number;
  duration: number;
  frames: number;
  size_bytes: number;
  created_at: string;
  updated_at: string;
}

export function listVideos(categoryId?: number | null, search?: string): VideoRow[] {
  const where: string[] = [];
  const params: any[] = [];
  if (categoryId !== undefined) {
    where.push(`category_id ${categoryId === null ? "IS NULL" : "= ?"}`);
    if (categoryId !== null) params.push(categoryId);
  }
  if (search) {
    where.push(`name LIKE ? ESCAPE '\\'`);
    params.push(`%${search}%`);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  return db
    .prepare(`SELECT * FROM video_sources ${whereSql} ORDER BY id DESC`)
    .all(...params) as VideoRow[];
}

export function getVideo(id: number): VideoRow | undefined {
  return db.prepare("SELECT * FROM video_sources WHERE id = ?").get(id) as VideoRow | undefined;
}

export function createVideo(input: {
  name: string;
  sourcePath: string;
  categoryId: number | null;
  width: number;
  height: number;
  fps: number;
  duration: number;
  frames: number;
  sizeBytes: number;
}): number {
  // 先插入拿 id，再按「文件夹 + id」搬到最终位置
  const info = db
    .prepare(
      `INSERT INTO video_sources (name, file_path, category_id, width, height, fps, duration, frames, size_bytes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.name,
      toStoredPath(input.sourcePath),
      input.categoryId,
      input.width,
      input.height,
      input.fps,
      input.duration,
      input.frames,
      input.sizeBytes
    );
  const id = info.lastInsertRowid as number;
  try {
    const ext = extname(input.sourcePath) || ".mp4";
    const target = videoFilePath(id, input.name, input.categoryId, ext);
    mkdirSync(dirname(target), { recursive: true });
    if (resolve(target) !== resolve(input.sourcePath)) {
      renameSync(input.sourcePath, target);
    }
    db.prepare("UPDATE video_sources SET file_path = ? WHERE id = ?").run(toStoredPath(target), id);
  } catch (e) {
    console.error(`[video] move into folder failed for ${id}:`, e);
  }
  return id;
}

export function videoPosterPath(id: number): string {
  return join(THUMBS_DIR, `video_${id}.png`);
}

export function moveVideo(id: number, categoryId: number | null): void {
  const row = getVideo(id);
  if (!row) return;
  const cur = resolveStoredPath(row.file_path);
  const ext = cur ? extname(cur) : ".mp4";
  const targetDir = categoryDirAbs(categoryId);
  const target = join(targetDir, `${safeFileName(row.name)}__v${id}${ext}`);
  let finalPath = target;
  if (cur && existsSync(cur) && resolve(cur) !== resolve(target)) {
    try {
      mkdirSync(targetDir, { recursive: true });
      finalPath = existsSync(target) ? uniqueFilePath(targetDir, `${safeFileName(row.name)}__v${id}${ext}`) : target;
      renameSync(cur, finalPath);
    } catch (e) {
      console.error(`[move] video ${id} file move failed:`, e);
      finalPath = cur;
    }
  }
  db.prepare(
    `UPDATE video_sources SET category_id = ?, file_path = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
  ).run(categoryId, toStoredPath(finalPath), id);
}

export function renameVideo(id: number, name: string): void {
  const row = getVideo(id);
  if (!row) return;
  const cur = resolveStoredPath(row.file_path);
  if (cur && existsSync(cur)) {
    const ext = extname(cur);
    const target = join(categoryDirAbs(row.category_id), `${safeFileName(name)}__v${id}${ext}`);
    try {
      if (resolve(target) !== resolve(cur)) renameSync(cur, target);
      db.prepare(
        "UPDATE video_sources SET name = ?, file_path = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
      ).run(name, toStoredPath(target), id);
      return;
    } catch (e) {
      console.error(`[rename] video ${id} failed:`, e);
    }
  }
  db.prepare("UPDATE video_sources SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(name, id);
}

export function deleteVideo(id: number): void {
  const row = getVideo(id);
  if (!row) return;
  const fp = resolveStoredPath(row.file_path);
  if (fp && existsSync(fp)) {
    try { unlinkSync(fp); } catch { /* ignore */ }
  }
  const poster = resolveStoredPath(row.poster_path);
  if (poster && existsSync(poster)) {
    try { unlinkSync(poster); } catch { /* ignore */ }
  }
  db.prepare("DELETE FROM video_sources WHERE id = ?").run(id);
}

/** 文件夹树 + 每个节点的文件数（图片 + 视频，不含子文件夹） */
export function categoryStats(): Map<number, { images: number; videos: number }> {
  const map = new Map<number, { images: number; videos: number }>();
  const ensure = (id: number) => {
    let v = map.get(id);
    if (!v) {
      v = { images: 0, videos: 0 };
      map.set(id, v);
    }
    return v;
  };
  const imgs = db
    .prepare("SELECT category_id, COUNT(*) c FROM images GROUP BY category_id")
    .all() as { category_id: number | null; c: number }[];
  for (const r of imgs) if (r.category_id !== null) ensure(r.category_id).images = r.c;
  const vids = db
    .prepare("SELECT category_id, COUNT(*) c FROM video_sources GROUP BY category_id")
    .all() as { category_id: number | null; c: number }[];
  for (const r of vids) if (r.category_id !== null) ensure(r.category_id).videos = r.c;
  return map;
}

function deleteImageFiles(id: number): void {
  const row = getImageData(id);
  if (!row) return;
  const fp = resolveStoredPath(row.file_path);
  const tp = resolveStoredPath(row.thumb_path);
  if (fp && existsSync(fp)) {
    try { unlinkSync(fp); } catch { /* ignore */ }
  }
  if (tp && existsSync(tp)) {
    try { unlinkSync(tp); } catch { /* ignore */ }
  }
}

export function deleteImage(id: number): void {
  deleteImageFiles(id);
  db.prepare(`DELETE FROM images WHERE id = ?`).run(id);
}

export function batchDeleteImages(ids: number[]): void {
  const stmt = db.prepare(`DELETE FROM images WHERE id = ?`);
  const tx = db.transaction(() => {
    for (const id of ids) {
      deleteImageFiles(id);
      stmt.run(id);
    }
  });
  tx();
}

export function getImagesByIds(ids: number[]): ImageRow[] {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => "?").join(",");
  return db
    .prepare(`SELECT * FROM images WHERE id IN (${placeholders})`)
    .all(...ids) as ImageRow[];
}

// ============ 模块加载即执行 ============
/**
 * 把历史遗留的绝对路径（带盘符，如 F:\...）改写为相对路径。
 * 只要成功跑一次，此后无论移动硬盘挂到哪个盘符，图片都不会再丢失。
 */
normalizeStoredPaths();
