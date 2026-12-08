// 素材库（文件夹 = 分类）前端 API
export interface FolderNode {
  id: number;
  name: string;
  parent_id: number | null;
  sort_order: number;
  dir_path: string | null;
  dirPath?: string | null;
  created_at: string;
  imageCount: number;
  videoCount: number;
  totalCount: number;
}

export interface FolderList {
  folders: FolderNode[];
  unfiled: { images: number; videos: number; total: number };
  totalFiles: number;
}

export type FileKind = "image" | "video";

export interface LibraryItem {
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

export interface FileListResult {
  items: LibraryItem[];
  total: number;
  offset: number;
  limit: number;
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
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) return res.json() as Promise<T>;
  return res.blob() as unknown as T;
}

export const libraryApi = {
  listFolders: () => json<FolderList>("/folders"),

  createFolder: (name: string, parentId: number | null) =>
    json<FolderNode>("/folders", {
      method: "POST",
      body: JSON.stringify({ name, parentId }),
    }),

  updateFolder: (id: number, patch: { name?: string; parentId?: number | null }) =>
    json<FolderNode>(`/folders/${id}`, {
      method: "PUT",
      body: JSON.stringify(patch),
    }),

  deleteFolder: (id: number) =>
    json<{ ok: boolean }>(`/folders/${id}`, { method: "DELETE" }),

  listFiles: (opts: {
    folderId?: number | null | "all";
    search?: string;
    kind?: "all" | FileKind;
    recursive?: boolean;
    limit?: number;
    offset?: number;
  } = {}) => {
    const params = new URLSearchParams();
    const f = opts.folderId;
    if (f !== undefined) params.set("folderId", f === null ? "root" : f === "all" ? "all" : String(f));
    if (opts.search) params.set("search", opts.search);
    if (opts.kind && opts.kind !== "all") params.set("kind", opts.kind);
    if (opts.recursive) params.set("recursive", "1");
    if (opts.limit) params.set("limit", String(opts.limit));
    if (opts.offset) params.set("offset", String(opts.offset));
    return json<FileListResult>(`/files?${params.toString()}`);
  },

  uploadFiles: (
    files: File[],
    folderId: number | null,
    onProgress?: (percent: number) => void
  ): Promise<{ items: LibraryItem[]; errors: string[] }> => {
    return new Promise((resolve, reject) => {
      const fd = new FormData();
      for (const f of files) fd.append("files", f);
      if (folderId !== null) fd.append("folder_id", String(folderId));
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `${BASE}/files/upload`);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100));
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            resolve(JSON.parse(xhr.responseText));
          } catch {
            reject(new Error("上传返回内容无法解析"));
          }
        } else {
          let msg = `上传失败 ${xhr.status}`;
          try {
            const e = JSON.parse(xhr.responseText);
            if (e?.error) msg = e.error;
          } catch { /* ignore */ }
          reject(new Error(msg));
        }
      };
      xhr.onerror = () => reject(new Error("上传网络错误"));
      xhr.send(fd);
    });
  },

  updateFile: (kind: FileKind, id: number, patch: { name?: string; folderId?: number | null }) =>
    json<{ ok: boolean }>(`/files/${kind}/${id}`, {
      method: "PUT",
      body: JSON.stringify(patch),
    }),

  deleteFile: (kind: FileKind, id: number) =>
    json<{ ok: boolean }>(`/files/${kind}/${id}`, { method: "DELETE" }),

  batchMove: (items: { kind: FileKind; id: number }[], folderId: number | null) =>
    json<{ ok: boolean; moved: number }>("/files/batch-move", {
      method: "POST",
      body: JSON.stringify({ items, folderId }),
    }),

  batchDelete: (items: { kind: FileKind; id: number }[]) =>
    json<{ ok: boolean; deleted: number }>("/files/batch-delete", {
      method: "POST",
      body: JSON.stringify({ items }),
    }),

  batchRename: (items: { kind: FileKind; id: number }[], prefix: string) =>
    json<{ ok: boolean; renamed: number }>("/files/batch-rename", {
      method: "POST",
      body: JSON.stringify({ items, prefix }),
    }),

  batchDownload: async (items: { kind: FileKind; id: number }[]): Promise<Blob> => {
    const res = await fetch(`${BASE}/files/batch-download`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items }),
    });
    if (!res.ok) throw new Error("批量下载失败");
    return res.blob();
  },

  copyFiles: (items: { kind: FileKind; id: number }[], folderId: number | null) =>
    json<{ items: { kind: FileKind; id: number }[] }>("/files/copy", {
      method: "POST",
      body: JSON.stringify({ items, folderId }),
    }),
};
