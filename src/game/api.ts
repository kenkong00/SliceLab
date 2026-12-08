// 游戏工坊 API 客户端
import type { GameProjectData, GameProjectMeta, GameProjectRecord } from "./types";

const BASE = "/api/game";

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${url}`, {
    ...init,
    headers: { "Content-Type": "application/json; charset=utf-8", ...(init?.headers || {}) },
  });
  if (!res.ok) {
    let msg = `请求失败 ${res.status}`;
    try {
      const err = await res.json();
      if (err.error) msg = err.error;
    } catch {}
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export const gameApi = {
  list: () => request<GameProjectMeta[]>("/projects"),

  get: (id: number) => request<GameProjectRecord>(`/projects/${id}`),

  create: (data: { name: string; description?: string; cover?: string; config: GameProjectData }) =>
    request<GameProjectRecord>("/projects", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  save: (id: number, data: { name?: string; description?: string; cover?: string; config?: GameProjectData }) =>
    request<GameProjectRecord>(`/projects/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),

  autosave: (id: number, config: GameProjectData) =>
    request<{ ok: boolean }>(`/projects/${id}/autosave`, {
      method: "PUT",
      body: JSON.stringify({ config }),
    }),

  remove: (id: number) =>
    request<{ ok: boolean }>(`/projects/${id}`, { method: "DELETE" }),

  duplicate: (id: number) =>
    request<GameProjectRecord>(`/projects/${id}/duplicate`, { method: "POST" }),

  exportUrl: (id: number) => `${BASE}/projects/${id}/export`,

  importProject: (data: { name?: string; description?: string; config: GameProjectData }) =>
    request<GameProjectRecord>("/import", {
      method: "POST",
      body: JSON.stringify(data),
    }),
};
