// 图片转帧文件（.i2f）前端 API —— 雪碧图 → 逐帧动画
export interface MatteOptionsI2F {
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

export interface SheetParams {
  mode: "auto" | "grid";
  frameW: number;
  frameH: number;
  cols: number;
  rows: number;
  margin: number;
  spacing: number;
  start: number;
  count: number;
  order: "row" | "column";
  gap: number;
  alphaThreshold: number;
  minArea: number;
  cropMode: "cell" | "union" | "perFrame";
  padding: number;
  outWidth: number;
  outHeight: number;
  fit: "contain" | "stretch";
  alignY: "top" | "center" | "bottom";
  fps: number;
  matteEnabled: boolean;
  matte: MatteOptionsI2F;
}

export interface I2FDoc {
  id: number;
  name: string;
  imageId: number | null;
  imageName: string;
  width: number;
  height: number;
  thumbUrl: string | null;
  sourceUrl: string | null;
  presetCount: number;
  poster: string | null;
  filePath: string | null;
  createdAt: string;
  updatedAt: string;
  missingImage: boolean;
}

export interface I2FPreset {
  id: number;
  docId: number;
  name: string;
  status: string;
  statusText: string | null;
  progress: number;
  error: string | null;
  frameCount: number;
  keptCount: number;
  srcWidth: number;
  srcHeight: number;
  cellWidth: number;
  cellHeight: number;
  outWidth: number;
  outHeight: number;
  box: { x: number; y: number; w: number; h: number };
  categoryId: number | null;
  params: SheetParams;
  appliedParams: SheetParams | null;
  posterUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface I2FFrame {
  id: number;
  idx: number;
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  included: boolean;
  locked: boolean;
  flipX: boolean;
  durationMs: number;
  imageId: number | null;
  edited: boolean;
  url: string | null;
  rawUrl: string | null;
}

export interface I2FPresetDetail extends I2FPreset {
  frames: I2FFrame[];
}

export interface I2FDocDetail extends I2FDoc {
  presets: I2FPreset[];
}

export interface I2FRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DetectResult {
  width: number;
  height: number;
  rects: I2FRect[];
  total: number;
  suggestion: { cols: number; rows: number; frameW: number; frameH: number };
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
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export const i2fApi = {
  listDocs: () => json<I2FDoc[]>("/i2f/docs"),

  getDoc: (id: number) => json<I2FDocDetail>(`/i2f/docs/${id}`),

  createDoc: (imageId: number, name?: string) =>
    json<{ doc: I2FDocDetail }>("/i2f/docs", {
      method: "POST",
      body: JSON.stringify({ imageId, name }),
    }),

  renameDoc: (id: number, name: string) =>
    json<I2FDoc>(`/i2f/docs/${id}`, { method: "PUT", body: JSON.stringify({ name }) }),

  deleteDoc: (id: number) => json<{ ok: boolean }>(`/i2f/docs/${id}`, { method: "DELETE" }),

  docFileUrl: (id: number) => `${BASE}/i2f/docs/${id}/file`,

  sourceUrl: (id: number, version?: string) =>
    `${BASE}/i2f/docs/${id}/source${version ? `?v=${encodeURIComponent(version)}` : ""}`,

  createPreset: (docId: number, name: string, params?: Partial<SheetParams>) =>
    json<I2FPreset>(`/i2f/docs/${docId}/presets`, {
      method: "POST",
      body: JSON.stringify({ name, params }),
    }),

  getPreset: (id: number) => json<I2FPresetDetail>(`/i2f/presets/${id}`),

  updatePreset: (
    id: number,
    patch: {
      name?: string;
      params?: Partial<SheetParams>;
      regenerate?: boolean;
      reuseFrames?: boolean;
      skipLocked?: boolean;
    }
  ) =>
    json<I2FPreset>(`/i2f/presets/${id}`, {
      method: "PUT",
      body: JSON.stringify(patch),
    }),

  deletePreset: (id: number) => json<{ ok: boolean }>(`/i2f/presets/${id}`, { method: "DELETE" }),

  duplicatePreset: (id: number) =>
    json<I2FPreset>(`/i2f/presets/${id}/duplicate`, { method: "POST", body: "{}" }),

  detect: (presetId: number, params?: Partial<SheetParams>) =>
    json<DetectResult>(`/i2f/presets/${presetId}/detect`, {
      method: "POST",
      body: JSON.stringify({ params }),
    }),

  previewUrl: (presetId: number) => `${BASE}/i2f/presets/${presetId}/preview`,

  preview: async (
    presetId: number,
    params: Partial<SheetParams>,
    extra?: { frameId?: number; rect?: I2FRect }
  ): Promise<Blob> => {
    const res = await fetch(`${BASE}/i2f/presets/${presetId}/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({ params, ...extra }),
    });
    if (!res.ok) {
      let msg = `预览失败 ${res.status}`;
      try {
        const e = await res.json();
        if (e?.error) msg = e.error;
      } catch {
        /* ignore */
      }
      throw new Error(msg);
    }
    return res.blob();
  },

  framesAction: (
    id: number,
    action: string,
    frameIds: number[],
    extra?: { imageId?: number; order?: number[]; flipX?: boolean; durationMs?: number }
  ) =>
    json<I2FPresetDetail>(`/i2f/presets/${id}/frames`, {
      method: "PATCH",
      body: JSON.stringify({ action, frameIds, ...(extra || {}) }),
    }),

  renderFrame: (presetId: number, frameId: number, params: Partial<SheetParams>) =>
    json<{ frame: I2FFrame; preset: I2FPreset }>(`/i2f/presets/${presetId}/frames/${frameId}/render`, {
      method: "POST",
      body: JSON.stringify({ params }),
    }),

  sync: (id: number) =>
    json<{ categoryId: number; imageIds: number[]; preset: I2FPreset }>(`/i2f/presets/${id}/sync`, {
      method: "POST",
      body: "{}",
    }),

  exportUrl: (id: number) => `${BASE}/i2f/presets/${id}/export`,
  gifUrl: (id: number) => `${BASE}/i2f/presets/${id}/export.gif`,
};
