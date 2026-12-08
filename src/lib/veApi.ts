// 视频剪辑台（分割 / 拼接）前端 API
const BASE = "/api";

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${url}`, {
    ...init,
    headers: { "Content-Type": "application/json; charset=utf-8", ...(init?.headers || {}) },
  });
  if (!res.ok) {
    let msg = `请求失败 ${res.status}`;
    try {
      const e = await res.json();
      if (e?.error) msg = e.error;
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export interface VeSource {
  id: number;
  name: string;
  categoryName: string;
  width: number;
  height: number;
  fps: number;
  duration: number;
  sizeBytes: number;
  fileUrl: string;
  thumbUrl: string;
  missing: boolean;
}

export interface VeClip {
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

export interface VeProjectSummary {
  id: number;
  name: string;
  mode: "split" | "merge";
  createdAt: string;
  updatedAt: string;
  clipCount: number;
  enabledCount: number;
  totalDuration: number;
  outputDuration: number;
  width: number;
  height: number;
  fps: number;
  missingCount: number;
  coverUrl: string | null;
}

export interface VeProject extends VeProjectSummary {
  clips: VeClip[];
}

export interface VeJobFile {
  index: number;
  name: string;
  relPath: string;
  size: number;
  duration: number;
}

export interface VeJob {
  id: number;
  projectId: number | null;
  projectName: string;
  target: "separate" | "merge";
  status: "queued" | "running" | "ready" | "error";
  progress: number;
  statusText: string;
  error: string;
  files: VeJobFile[];
  zipUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VeExportOptions {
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

export const veApi = {
  listSources: () => json<VeSource[]>("/ve/sources"),

  listProjects: () => json<VeProjectSummary[]>("/ve/projects"),

  getProject: (id: number) => json<VeProject>(`/ve/projects/${id}`),

  createProject: (mode: "split" | "merge", name?: string) =>
    json<VeProject>("/ve/projects", {
      method: "POST",
      body: JSON.stringify({ mode, name }),
    }),

  renameProject: (id: number, name: string) =>
    json<VeProject>(`/ve/projects/${id}`, { method: "PATCH", body: JSON.stringify({ name }) }),

  deleteProject: (id: number) =>
    json<{ ok: boolean }>(`/ve/projects/${id}`, { method: "DELETE" }),

  addClip: (projectId: number, sourceVideoId: number, name?: string) =>
    json<VeProject>(`/ve/projects/${projectId}/clips`, {
      method: "POST",
      body: JSON.stringify({ sourceVideoId, name }),
    }),

  autoSplit: (projectId: number, mode: "count" | "duration", value: number, sourceVideoId?: number) =>
    json<VeProject>(`/ve/projects/${projectId}/auto-split`, {
      method: "POST",
      body: JSON.stringify({ mode, value, sourceVideoId }),
    }),

  splitClip: (projectId: number, clipId: number, time: number) =>
    json<VeProject>(`/ve/projects/${projectId}/split-clip`, {
      method: "POST",
      body: JSON.stringify({ clipId, time }),
    }),

  updateClip: (
    clipId: number,
    patch: { name?: string; inTime?: number; outTime?: number; enabled?: boolean }
  ) =>
    json<VeProject>(`/ve/clips/${clipId}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  deleteClip: (clipId: number) =>
    json<VeProject>(`/ve/clips/${clipId}`, { method: "DELETE" }),

  reorderClips: (projectId: number, ids: number[]) =>
    json<VeProject>(`/ve/projects/${projectId}/reorder`, {
      method: "POST",
      body: JSON.stringify({ ids }),
    }),

  exportProject: (projectId: number, options: VeExportOptions) =>
    json<{ job: VeJob }>(`/ve/projects/${projectId}/export`, {
      method: "POST",
      body: JSON.stringify(options),
    }),

  listJobs: (projectId: number) => json<VeJob[]>(`/ve/projects/${projectId}/jobs`),

  getJob: (jobId: number) => json<VeJob>(`/ve/jobs/${jobId}`),

  cancelJob: (jobId: number) =>
    json<{ ok: boolean }>(`/ve/jobs/${jobId}/cancel`, { method: "POST" }),

  deleteJob: (jobId: number) =>
    json<{ ok: boolean }>(`/ve/jobs/${jobId}`, { method: "DELETE" }),

  jobFileUrl: (jobId: number, index: number, inline = false) =>
    `${BASE}/ve/jobs/${jobId}/file/${index}${inline ? "?inline=1" : ""}`,

  zipUrl: (jobId: number) => `${BASE}/ve/jobs/${jobId}/zip`,
};
