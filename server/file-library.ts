// 文件库：把所有工具保存的工程文件汇总成一个可浏览的列表。
// 关键点：这里只读数据库、只管理工具文件本身；素材库里的源图片/源视频是引用关系，
// 源文件被删除后，工具文件仍然保留，只是标记「源素材已丢失」。
import type { Express } from "express";
import { db } from "./db.js";

type Kind = "i2f" | "v2f" | "ve" | "game" | "ui";

interface FileItem {
  kind: Kind;
  tool: string;
  id: number;
  name: string;
  cover: string | null;
  sourceName: string | null;
  sourceMissing: boolean;
  meta: string;
  createdAt: string;
  updatedAt: string;
  renameUrl: string;
  renameMethod: "PUT" | "PATCH";
  deleteUrl: string;
}

function v(url: string, updatedAt: string) {
  return `${url}${url.includes("?") ? "&" : "?"}v=${encodeURIComponent(updatedAt || "0")}`;
}

function imageItems(): FileItem[] {
  const docs = db
    .prepare("SELECT * FROM image_docs ORDER BY updated_at DESC, id DESC")
    .all() as any[];
  return docs.map((d) => {
    const image = d.image_id
      ? (db.prepare("SELECT id, name FROM images WHERE id = ?").get(Number(d.image_id)) as
          | { id: number; name: string }
          | undefined)
      : undefined;
    const presets = db
      .prepare("SELECT id, frame_count, kept_count FROM image_presets WHERE doc_id = ? ORDER BY sort_order ASC, id ASC")
      .all(d.id) as { id: number; frame_count: number; kept_count: number }[];
    const first = presets[0];
    const frame = first
      ? (db
          .prepare("SELECT idx FROM image_preset_frames WHERE preset_id = ? AND included = 1 ORDER BY idx ASC LIMIT 1")
          .get(first.id) as { idx: number } | undefined)
      : undefined;
    const frameCount = presets.reduce((n, p) => n + (p.kept_count || p.frame_count || 0), 0);
    const sourceMissing = !image && !d.source_path;
    const cover = frame && first
      ? v(`/api/i2f/presets/${first.id}/frame/${frame.idx}`, d.updated_at)
      : image
      ? v(`/api/images/${image.id}/thumb`, d.updated_at)
      : d.source_path
      ? v(`/api/i2f/docs/${d.id}/source`, d.updated_at)
      : null;
    return {
      kind: "i2f" as const,
      tool: "图片转帧",
      id: d.id,
      name: d.name,
      cover,
      sourceName: image?.name || (d.source_path ? "源图文件仍在" : null),
      sourceMissing,
      meta: `${presets.length} 个预设 · ${frameCount} 帧`,
      createdAt: d.created_at,
      updatedAt: d.updated_at,
      renameUrl: `/api/i2f/docs/${d.id}`,
      renameMethod: "PUT" as const,
      deleteUrl: `/api/i2f/docs/${d.id}`,
    };
  });
}

function videoItems(): FileItem[] {
  const docs = db
    .prepare("SELECT * FROM video_docs ORDER BY updated_at DESC, id DESC")
    .all() as any[];
  return docs.map((d) => {
    const video = d.video_id
      ? (db.prepare("SELECT id, name FROM video_sources WHERE id = ?").get(Number(d.video_id)) as
          | { id: number; name: string }
          | undefined)
      : undefined;
    const presets = db
      .prepare("SELECT id, frame_count, kept_count FROM video_presets WHERE doc_id = ? ORDER BY sort_order ASC, id ASC")
      .all(d.id) as { id: number; frame_count: number; kept_count: number }[];
    const first = presets[0];
    const frame = first
      ? (db
          .prepare("SELECT idx FROM video_preset_frames WHERE preset_id = ? AND included = 1 ORDER BY idx ASC LIMIT 1")
          .get(first.id) as { idx: number } | undefined)
      : undefined;
    const frameCount = presets.reduce((n, p) => n + (p.kept_count || p.frame_count || 0), 0);
    const cover = frame && first
      ? v(`/api/v2f/presets/${first.id}/frame/${frame.idx}`, d.updated_at)
      : video
      ? v(`/api/files/video/${video.id}/thumb`, d.updated_at)
      : null;
    return {
      kind: "v2f" as const,
      tool: "视频转帧",
      id: d.id,
      name: d.name,
      cover,
      sourceName: video?.name || null,
      sourceMissing: !video,
      meta: `${presets.length} 个预设 · ${frameCount} 帧`,
      createdAt: d.created_at,
      updatedAt: d.updated_at,
      renameUrl: `/api/v2f/docs/${d.id}`,
      renameMethod: "PUT" as const,
      deleteUrl: `/api/v2f/docs/${d.id}`,
    };
  });
}

function veItems(): FileItem[] {
  const rows = db
    .prepare(
      `SELECT p.*,
        (SELECT COUNT(*) FROM ve_clips c WHERE c.project_id = p.id) AS clip_count,
        (SELECT c.source_video_id FROM ve_clips c WHERE c.project_id = p.id ORDER BY c.sort_order ASC, c.id ASC LIMIT 1) AS first_video_id,
        (SELECT c.source_name FROM ve_clips c WHERE c.project_id = p.id ORDER BY c.sort_order ASC, c.id ASC LIMIT 1) AS first_source_name
       FROM ve_projects p ORDER BY p.updated_at DESC, p.id DESC`
    )
    .all() as any[];
  return rows.map((p) => ({
    kind: "ve" as const,
    tool: "视频剪辑",
    id: p.id,
    name: p.name,
    cover: p.first_video_id ? `/api/files/video/${p.first_video_id}/thumb` : null,
    sourceName: p.first_source_name || null,
    sourceMissing: false,
    meta: `${p.clip_count || 0} 段素材 · ${p.mode === "merge" ? "拼接" : "分割"}`,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
    renameUrl: `/api/ve/projects/${p.id}`,
    renameMethod: "PATCH" as const,
    deleteUrl: `/api/ve/projects/${p.id}`,
  }));
}

function gameItems(): FileItem[] {
  const rows = db
    .prepare("SELECT * FROM game_projects ORDER BY updated_at DESC, id DESC")
    .all() as any[];
  return rows.map((g) => {
    let stats: any = {};
    try {
      const cfg = JSON.parse(g.config || "{}");
      stats = {
        levels: Array.isArray(cfg.levels) ? cfg.levels.length : 0,
        actors: Array.isArray(cfg.actors) ? cfg.actors.length : 0,
      };
    } catch {
      /* ignore */
    }
    return {
      kind: "game" as const,
      tool: "游戏工坊",
      id: g.id,
      name: g.name,
      cover: g.cover || null,
      sourceName: g.description || null,
      sourceMissing: false,
      meta: `${stats.levels || 0} 关 · ${stats.actors || 0} 角色`,
      createdAt: g.created_at,
      updatedAt: g.updated_at,
      renameUrl: `/api/game/projects/${g.id}`,
      renameMethod: "PUT" as const,
      deleteUrl: `/api/game/projects/${g.id}`,
    };
  });
}

function uiItems(): FileItem[] {
  const rows = db
    .prepare("SELECT * FROM ui_schemes ORDER BY updated_at DESC, id DESC")
    .all() as any[];
  return rows.map((s) => ({
    kind: "ui" as const,
    tool: "UI拼装",
    id: s.id,
    name: s.name,
    cover: null,
    sourceName: s.description || null,
    sourceMissing: false,
    meta: `${s.canvas_width}×${s.canvas_height}`,
    createdAt: s.created_at,
    updatedAt: s.updated_at,
    renameUrl: `/api/ui/schemes/${s.id}`,
    renameMethod: "PUT" as const,
    deleteUrl: `/api/ui/schemes/${s.id}`,
  }));
}

export function mountFileLibrarySystem(app: Express) {
  app.get("/api/file-library/items", (req, res) => {
    try {
      const kind = String(req.query.kind || "all");
      let items: FileItem[] = [];
      if (kind === "all" || kind === "i2f") items.push(...imageItems());
      if (kind === "all" || kind === "v2f") items.push(...videoItems());
      if (kind === "all" || kind === "ve") items.push(...veItems());
      if (kind === "all" || kind === "game") items.push(...gameItems());
      if (kind === "all" || kind === "ui") items.push(...uiItems());
      items.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
      res.json({ items });
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });
}
