// 视频转帧动画：前端 API 客户端
const BASE = "/api/video";

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json; charset=utf-8", ...(init?.headers || {}) },
  });
  if (!res.ok) {
    let msg = `请求失败 ${res.status}`;
    try {
      const j = await res.json();
      if (j.error) msg = j.error;
    } catch { /* ignore */ }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export interface VideoSource {
  id: number;
  name: string;
  width: number;
  height: number;
  fps: number;
  duration: number;
  frames: number;
  sizeBytes: number;
  createdAt: string;
  url: string;
  previewUrl: string;
}

export interface MatteOptions {
  mode: "auto" | "color" | "none";
  bgColor?: [number, number, number];
  tolerance: number;
  edgeSoftness: number;
  shadow: number;
  speckle: number;
  keepLargest: boolean;
  erode: number;
  feather: number;
}

export interface JobParams {
  start: number;
  end: number;
  fps: number;
  speed: number;
  cropMode: "union" | "perFrame";
  padding: number;
  outWidth: number;
  outHeight: number;
  fit: "contain" | "stretch";
  alignY: "bottom" | "center";
  decodeMax: number;
  matte: MatteOptions;
}

export interface FrameItem {
  id: number;
  idx: number;
  time: number;
  included: boolean;
  imageId: number | null;
  edited: boolean;
  url: string;
  rawUrl: string;
}

export interface JobSummary {
  id: number;
  name: string;
  videoId: number | null;
  status: "queued" | "running" | "ready" | "error" | "synced";
  error: string | null;
  frameCount: number;
  keptCount: number;
  outWidth: number;
  outHeight: number;
  categoryId: number | null;
  projectId: number | null;
  clipId: string | null;
  createdAt: string;
  updatedAt: string;
  posterUrl: string | null;
  params: JobParams;
  progress: { phase: string; current: number; total: number; text: string } | null;
}

export interface JobDetail extends JobSummary {
  frames: FrameItem[];
}

export const videoApi = {
  health: () => req<{ ok: boolean; error?: string }>("/api/video/health").catch((e) => ({ ok: false, error: e.message })),

  listVideos: () => req<VideoSource[]>(`${BASE}/list`),

  uploadVideo: async (file: File, name?: string) => {
    const fd = new FormData();
    fd.append("file", file);
    if (name) fd.append("name", name);
    const res = await fetch(`${BASE}/upload`, { method: "POST", body: fd });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw new Error(j.error || `上传失败 ${res.status}`);
    }
    return (await res.json()) as VideoSource;
  },

  deleteVideo: (id: number) => req<{ ok: boolean }>(`${BASE}/${id}`, { method: "DELETE" }),

  listJobs: () => req<JobSummary[]>(`${BASE}/jobs`),
  getJob: (id: number) => req<JobDetail>(`${BASE}/jobs/${id}`),

  createJob: (videoId: number, name: string, params?: Partial<JobParams>) =>
    req<JobSummary>(`${BASE}/jobs`, {
      method: "POST",
      body: JSON.stringify({ videoId, name, params }),
    }),

  updateJob: (
    id: number,
    body: { name?: string; params?: Partial<JobParams>; regenerate?: boolean }
  ) =>
    req<{ ok: boolean; job: JobSummary }>(`${BASE}/jobs/${id}`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),

  regenerate: (id: number, reuseRaw = true) =>
    req<{ ok: boolean }>(`${BASE}/jobs/${id}/regenerate`, {
      method: "POST",
      body: JSON.stringify({ reuseRaw }),
    }),

  patchFrames: (id: number, body: { frameId?: number; included?: boolean; order?: number[] }) =>
    req<{ ok: boolean; keptCount: number }>(`${BASE}/jobs/${id}/frames`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),

  replaceFrame: async (id: number, frameId: number, file: File) => {
    // 先传到素材库，再引用它替换该帧（方便以后在素材库里找回）
    const fd = new FormData();
    fd.append("file", file);
    fd.append("name", file.name);
    const up = await fetch("/api/images/upload", { method: "POST", body: fd });
    if (!up.ok) throw new Error("图片上传失败");
    const { id: imageId } = (await up.json()) as { id: number };
    return req<{ ok: boolean }>(`${BASE}/jobs/${id}/replace`, {
      method: "POST",
      body: JSON.stringify({ frameId, imageId }),
    });
  },

  restoreFrame: (id: number, frameId: number) =>
    req<{ ok: boolean }>(`${BASE}/jobs/${id}/restore`, {
      method: "POST",
      body: JSON.stringify({ frameId }),
    }),

  sync: (id: number) =>
    req<{ categoryId: number; imageIds: number[] }>(`${BASE}/jobs/${id}/sync`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  toClip: (id: number, projectId: number, category = "player", loop = true) =>
    req<{ clipId: string; replaced: boolean }>(`${BASE}/jobs/${id}/to-clip`, {
      method: "POST",
      body: JSON.stringify({ projectId, category, loop }),
    }),

  exportUrl: (id: number, format: "gif" | "sheet" | "zip" | "png") =>
    `${BASE}/jobs/${id}/export?format=${format}`,

  deleteJob: (id: number) => req<{ ok: boolean }>(`${BASE}/jobs/${id}`, { method: "DELETE" }),
  purgeRaw: (id: number) => req<{ ok: boolean }>(`${BASE}/jobs/${id}/purge-raw`, { method: "POST" }),
};
