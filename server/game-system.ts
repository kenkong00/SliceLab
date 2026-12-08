// 游戏工坊后端：游戏项目（game_projects）
// 一个项目的完整数据（设置 / 角色 / 动画剪辑 / 关卡）以 JSON 存在 config 字段，
// 素材仍然复用素材库 images 表（assetId = images.id），保证与现有拆图流程无缝衔接。
import type { Express } from "express";
import { db } from "./db.js";

db.exec(`
CREATE TABLE IF NOT EXISTS game_projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  cover TEXT DEFAULT '',
  config TEXT NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
`);

interface ProjectRow {
  id: number;
  name: string;
  description: string;
  cover: string;
  config: string;
  version: number;
  created_at: string;
  updated_at: string;
}

function parseConfig(raw: string): any {
  try {
    return JSON.parse(raw || "{}");
  } catch {
    return {};
  }
}

function projectMeta(row: ProjectRow) {
  const cfg = parseConfig(row.config);
  const levels = Array.isArray(cfg.levels) ? cfg.levels : [];
  const actors = Array.isArray(cfg.actors) ? cfg.actors : [];
  const clips = Array.isArray(cfg.clips) ? cfg.clips : [];
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    cover: row.cover,
    version: row.version,
    created_at: row.created_at,
    updated_at: row.updated_at,
    stats: {
      levels: levels.length,
      actors: actors.length,
      clips: clips.length,
      weapons: Array.isArray(cfg.weapons) ? cfg.weapons.length : 0,
      magics: Array.isArray(cfg.magics) ? cfg.magics.length : 0,
      biomes: Array.isArray(cfg.biomes) ? cfg.biomes.length : 0,
    },
  };
}

function readProject(id: number): ProjectRow | undefined {
  return db.prepare("SELECT * FROM game_projects WHERE id = ?").get(id) as
    | ProjectRow
    | undefined;
}

export function mountGameSystem(app: Express) {
  // ====== 项目列表（不含大 JSON） ======
  app.get("/api/game/projects", (_req, res) => {
    try {
      const rows = db
        .prepare("SELECT * FROM game_projects ORDER BY updated_at DESC")
        .all() as ProjectRow[];
      res.json(rows.map(projectMeta));
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });

  // ====== 项目详情（含 config） ======
  app.get("/api/game/projects/:id", (req, res) => {
    try {
      const row = readProject(Number(req.params.id));
      if (!row) return res.status(404).json({ error: "项目不存在" });
      res.json({ ...projectMeta(row), config: parseConfig(row.config) });
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });

  // ====== 新建项目 ======
  app.post("/api/game/projects", (req, res) => {
    try {
      const { name, description = "", cover = "", config = {} } = req.body as any;
      if (!name || !String(name).trim()) {
        return res.status(400).json({ error: "项目名称不能为空" });
      }
      const json = JSON.stringify(config ?? {});
      const info = db
        .prepare(
          "INSERT INTO game_projects (name, description, cover, config, version) VALUES (?, ?, ?, ?, 1)"
        )
        .run(String(name).trim(), description || "", cover || "", json);
      const row = readProject(Number(info.lastInsertRowid))!;
      res.status(201).json({ ...projectMeta(row), config: parseConfig(row.config) });
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });

  // ====== 保存项目（config 整体覆盖，version 递增） ======
  app.put("/api/game/projects/:id", (req, res) => {
    try {
      const id = Number(req.params.id);
      const existing = readProject(id);
      if (!existing) return res.status(404).json({ error: "项目不存在" });
      const { name, description, cover, config } = req.body as any;
      const nextName = name !== undefined ? String(name).trim() : existing.name;
      if (!nextName) return res.status(400).json({ error: "项目名称不能为空" });
      const nextDesc = description !== undefined ? description : existing.description;
      const nextCover = cover !== undefined ? cover : existing.cover;
      const nextConfig =
        config !== undefined
          ? typeof config === "string"
            ? config
            : JSON.stringify(config)
          : existing.config;
      const nextVersion = (existing.version || 0) + 1;
      db.prepare(
        `UPDATE game_projects
         SET name = ?, description = ?, cover = ?, config = ?, version = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      ).run(nextName, nextDesc, nextCover, nextConfig, nextVersion, id);
      const row = readProject(id)!;
      res.json({ ...projectMeta(row), config: parseConfig(row.config) });
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });

  // ====== 自动保存（不递增 version） ======
  app.put("/api/game/projects/:id/autosave", (req, res) => {
    try {
      const id = Number(req.params.id);
      const existing = readProject(id);
      if (!existing) return res.status(404).json({ error: "项目不存在" });
      const { config } = req.body as any;
      if (config === undefined) return res.status(400).json({ error: "config 不能为空" });
      const json = typeof config === "string" ? config : JSON.stringify(config);
      db.prepare(
        `UPDATE game_projects SET config = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
      ).run(json, id);
      const row = readProject(id)!;
      res.json({ ok: true, ...projectMeta(row) });
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });

  // ====== 删除项目 ======
  app.delete("/api/game/projects/:id", (req, res) => {
    try {
      db.prepare("DELETE FROM game_projects WHERE id = ?").run(Number(req.params.id));
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });

  // ====== 复制项目 ======
  app.post("/api/game/projects/:id/duplicate", (req, res) => {
    try {
      const row = readProject(Number(req.params.id));
      if (!row) return res.status(404).json({ error: "项目不存在" });
      const info = db
        .prepare(
          "INSERT INTO game_projects (name, description, cover, config, version) VALUES (?, ?, ?, ?, 1)"
        )
        .run(`${row.name} 副本`, row.description, row.cover, row.config);
      const created = readProject(Number(info.lastInsertRowid))!;
      res.status(201).json({ ...projectMeta(created), config: parseConfig(created.config) });
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });

  // ====== 导出项目 JSON（浏览器直接下载） ======
  app.get("/api/game/projects/:id/export", (req, res) => {
    try {
      const row = readProject(Number(req.params.id));
      if (!row) return res.status(404).json({ error: "项目不存在" });
      const payload = {
        format: "slicelab-game-project",
        version: 1,
        name: row.name,
        description: row.description,
        exportedAt: new Date().toISOString(),
        config: parseConfig(row.config),
      };
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${encodeURIComponent(row.name)}.game.json"`
      );
      res.send(JSON.stringify(payload, null, 2));
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });

  // ====== 导入项目 JSON ======
  app.post("/api/game/import", (req, res) => {
    try {
      const { name, description = "", config } = req.body as any;
      if (!config || typeof config !== "object") {
        return res.status(400).json({ error: "无效的项目文件" });
      }
      const projectName =
        name || (config.settings && config.settings.title) || "导入的游戏";
      const info = db
        .prepare(
          "INSERT INTO game_projects (name, description, cover, config, version) VALUES (?, ?, '', ?, 1)"
        )
        .run(String(projectName), description, JSON.stringify(config));
      const row = readProject(Number(info.lastInsertRowid))!;
      res.status(201).json({ ...projectMeta(row), config: parseConfig(row.config) });
    } catch (e) {
      res.status(500).json({ error: (e as Error).message });
    }
  });
}
