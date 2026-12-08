// 视频转帧文件（.v2f）前端 API
export interface MatteOptionsV2 {
  engine: "basic" | "quality" | "fast";
  bgTolerance: number;
  edgeSoftness: number;
  shadowRemoval: number;
  speckle: number;
  keepLargest: boolean;
  erode: number;
  feather: number;
  whiteKill: number;
  decontaminate: number;
}

export interface PresetParams {
  start: number;
  end: number;
  fps: number;
  speed: number;
  cropMode: "union" | "perFrame";
  padding: number;
  outWidth: number;
  outHeight: number;
  fit: "contain" | "stretch";
  alignY: "top" | "center" | "bottom";
  decodeMax: number;
  matteEnabled: boolean;
  matte: MatteOptionsV2;
}

export interface V2FDoc {
  id: number;
  name: string;
  videoId: number | null;
  videoName: string;
  videoUrl: string | null;
  posterUrl: string | null;
  width: number;
  height: number;
  fps: number;
  duration: number;
  presetCount: number;
  poster: string | null;
  filePath: string | null;
  createdAt: string;
  updatedAt: string;
  missingVideo: boolean;
}

export interface V2FPreset {
  id: number;
  docId: number;
  name: string;
  status: string;
  statusText: string | null;
  progress: number;
  error: string | null;
  frameCount: number;
  keptCount: number;
  outWidth: number;
  outHeight: number;
  box: { x: number; y: number; w: number; h: number };
  srcWidth: number;
  srcHeight: number;
  categoryId: number | null;
  projectId: number | null;
  clipId: string | null;
  params: PresetParams;
  posterUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface V2FFrame {
  id: number;
  idx: number;
  time: number;
  included: boolean;
  locked: boolean;
  imageId: number | null;
  edited: boolean;
  url: string | null;
  rawUrl: string | null;
}

export interface V2FPresetDetail extends V2FPreset {
  frames: V2FFrame[];
}

export interface V2FDocDetail extends V2FDoc {
  presets: V2FPreset[];
}

export interface MatteStats {
  bgRatio: number;
  edgePixels: number;
  whitePixels: number;
  bbox: { x: number; y: number; w: number; h: number } | null;
  whiteBBox?: { x: number; y: number; w: number; h: number } | null;
  whitePoint?: { x: number; y: number } | null;
  whiteDetected?: number;
}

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
    } catch { /* ignore */ }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export const v2fApi = {
  listDocs: () => json<V2FDoc[]>("/v2f/docs"),

  getDoc: (id: number) => json<V2FDocDetail>(`/v2f/docs/${id}`),

  createDoc: (videoId: number, name?: string, run = true) =>
    json<{ doc: V2FDoc; preset: V2FPreset }>("/v2f/docs", {
      method: "POST",
      body: JSON.stringify({ videoId, name, run }),
    }),

  renameDoc: (id: number, name: string) =>
    json<V2FDoc>(`/v2f/docs/${id}`, { method: "PUT", body: JSON.stringify({ name }) }),

  deleteDoc: (id: number) =>
    json<{ ok: boolean }>(`/v2f/docs/${id}`, { method: "DELETE" }),

  docFileUrl: (id: number) => `${BASE}/v2f/docs/${id}/file`,

  createPreset: (docId: number, name: string, params?: Partial<PresetParams>, run = true) =>
    json<V2FPreset>(`/v2f/docs/${docId}/presets`, {
      method: "POST",
      body: JSON.stringify({ name, params, run }),
    }),

  getPreset: (id: number) => json<V2FPresetDetail>(`/v2f/presets/${id}`),

  updatePreset: (
    id: number,
    patch: {
      name?: string;
      params?: Partial<PresetParams>;
      regenerate?: boolean;
      reuseRaw?: boolean;
      skipLocked?: boolean;
    }
  ) =>
    json<V2FPreset>(`/v2f/presets/${id}`, {
      method: "PUT",
      body: JSON.stringify(patch),
    }),

  deletePreset: (id: number) =>
    json<{ ok: boolean }>(`/v2f/presets/${id}`, { method: "DELETE" }),

  duplicatePreset: (id: number, name?: string) =>
    json<V2FPreset>(`/v2f/presets/${id}/duplicate`, {
      method: "POST",
      body: JSON.stringify({ name }),
    }),

  regenerate: (id: number, reuseRaw = false) =>
    json<{ ok: boolean }>(`/v2f/presets/${id}/regenerate`, {
      method: "POST",
      body: JSON.stringify({ reuseRaw }),
    }),

  framesAction: (
    id: number,
    action: string,
    frameIds: number[],
    imageId?: number
  ) =>
    json<V2FPresetDetail & { frames: V2FFrame[] }>(`/v2f/presets/${id}/frames`, {
      method: "PATCH",
      body: JSON.stringify({ action, frameIds, imageId }),
    }),

  /** 单帧实时重渲染：选中帧调抠图参数时立刻写回该帧 */
  renderFrame: (presetId: number, frameId: number, params: Partial<PresetParams>) =>
    json<{ frame: V2FFrame; preset: V2FPreset }>(`/v2f/presets/${presetId}/frames/${frameId}/render`, {
      method: "POST",
      body: JSON.stringify({ params }),
    }),

  /** 实时抠像预览：只处理一帧，返回 Blob + 统计 */
  previewMatte: async (
    presetId: number,
    params: Partial<PresetParams>,
    frameId?: number,
    time?: number,
    view: "fit" | "edge" = "fit"
  ): Promise<{ blob: Blob; stats: MatteStats | null; ms: number }> => {
    const res = await fetch(`${BASE}/v2f/presets/${presetId}/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ params, frameId, time, view }),
    });
    if (!res.ok) {
      let msg = `预览失败 ${res.status}`;
      try {
        const e = await res.json();
        if (e?.error) msg = e.error;
      } catch { /* ignore */ }
      throw new Error(msg);
    }
    const statsRaw = res.headers.get("X-Matte-Stats");
    let stats: MatteStats | null = null;
    try {
      stats = statsRaw ? (JSON.parse(statsRaw) as MatteStats) : null;
    } catch { /* ignore */ }
    return { blob: await res.blob(), stats, ms: Number(res.headers.get("X-Matte-Ms") || 0) };
  },

  sync: (id: number) =>
    json<{ categoryId: number; imageIds: number[]; preset: V2FPreset }>(
      `/v2f/presets/${id}/sync`,
      { method: "POST" }
    ),

  toClip: (id: number, projectId: number, category?: string, loop?: boolean) =>
    json<{ clipId: string; replaced: boolean }>(`/v2f/presets/${id}/to-clip`, {
      method: "POST",
      body: JSON.stringify({ projectId, category, loop }),
    }),

  exportZipUrl: (id: number) => `${BASE}/v2f/presets/${id}/export`,
  exportGifUrl: (id: number) => `${BASE}/v2f/presets/${id}/export.gif`,
};
