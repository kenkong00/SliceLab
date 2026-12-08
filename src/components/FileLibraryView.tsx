import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Boxes,
  Film,
  FolderOpen,
  Gamepad2,
  Image as ImageIcon,
  LayoutGrid,
  LayoutTemplate,
  Link2,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import ConfirmDialog from "@/components/ConfirmDialog";

export type FileLibraryKind = "i2f" | "v2f" | "ve" | "game" | "ui";

export interface FileLibraryItem {
  kind: FileLibraryKind;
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

const KIND_META: Record<
  FileLibraryKind,
  { label: string; icon: typeof ImageIcon; color: string; bg: string }
> = {
  i2f: { label: "图片转帧", icon: LayoutGrid, color: "text-accent", bg: "from-accent/20 via-ink-900 to-ink-950" },
  v2f: { label: "视频转帧", icon: Film, color: "text-sky-300", bg: "from-sky-500/20 via-ink-900 to-ink-950" },
  ve: { label: "视频剪辑", icon: Link2, color: "text-violet-300", bg: "from-violet-500/20 via-ink-900 to-ink-950" },
  game: { label: "游戏工坊", icon: Gamepad2, color: "text-amber-300", bg: "from-amber-500/20 via-ink-900 to-ink-950" },
  ui: { label: "UI拼装", icon: LayoutTemplate, color: "text-emerald-300", bg: "from-emerald-500/20 via-ink-900 to-ink-950" },
};

const FILTERS: { key: "all" | FileLibraryKind; label: string }[] = [
  { key: "all", label: "全部文件" },
  { key: "i2f", label: "图片转帧" },
  { key: "v2f", label: "视频转帧" },
  { key: "ve", label: "视频剪辑" },
  { key: "game", label: "游戏工坊" },
  { key: "ui", label: "UI拼装" },
];

function timeText(s: string) {
  if (!s) return "";
  return s.replace("T", " ").slice(0, 16);
}

export default function FileLibraryView({
  onOpen,
}: {
  onOpen: (item: FileLibraryItem) => void;
}) {
  const [items, setItems] = useState<FileLibraryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<"all" | FileLibraryKind>("all");
  const [search, setSearch] = useState("");
  const [broken, setBroken] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<FileLibraryItem | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<FileLibraryItem | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/file-library/items");
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
      const data = (await res.json()) as { items: FileLibraryItem[] };
      setItems(data.items || []);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const it of items) m.set(it.kind, (m.get(it.kind) || 0) + 1);
    return m;
  }, [items]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((it) => {
      if (filter !== "all" && it.kind !== filter) return false;
      if (!q) return true;
      return (
        it.name.toLowerCase().includes(q) ||
        it.tool.toLowerCase().includes(q) ||
        (it.sourceName || "").toLowerCase().includes(q)
      );
    });
  }, [items, filter, search]);

  const keyOf = (it: FileLibraryItem) => `${it.kind}:${it.id}`;

  const doRename = async () => {
    if (!renameTarget) return;
    const name = renameValue.trim();
    if (!name) return;
    setBusyId(keyOf(renameTarget));
    try {
      const res = await fetch(renameTarget.renameUrl, {
        method: renameTarget.renameMethod,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
      setRenameTarget(null);
      await load();
    } catch (e) {
      setError(`重命名失败：${(e as Error).message}`);
    } finally {
      setBusyId(null);
    }
  };

  const doDelete = async () => {
    if (!deleteTarget) return;
    setBusyId(keyOf(deleteTarget));
    try {
      const res = await fetch(deleteTarget.deleteUrl, { method: "DELETE" });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
      setDeleteTarget(null);
      await load();
    } catch (e) {
      setError(`删除失败：${(e as Error).message}`);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="h-full flex flex-col">
      <div className="px-5 py-4 border-b border-ink-800 flex items-center gap-3 flex-wrap">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-accent/10 border border-accent/30 flex items-center justify-center">
            <FolderOpen size={15} className="text-accent" />
          </div>
          <div>
            <h2 className="text-sm font-medium text-fg">文件库</h2>
            <p className="text-[10px] text-fg-dim">
              各工具保存的工程文件 · 只引用素材，不复制源文件
            </p>
          </div>
        </div>
        <div className="flex-1" />
        <div className="relative">
          <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-fg-dim" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索文件 / 源素材…"
            className="input h-8 w-56 pl-7 text-xs"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-fg-dim hover:text-fg"
            >
              <X size={11} />
            </button>
          )}
        </div>
        <button type="button" onClick={() => void load()} className="btn-ghost h-8 px-2.5" title="刷新">
          <RefreshCw size={13} className={loading ? "animate-spin-slow" : ""} />
        </button>
      </div>

      <div className="px-5 py-2 border-b border-ink-800 flex items-center gap-1.5 flex-wrap">
        {FILTERS.map((f) => {
          const n = f.key === "all" ? items.length : counts.get(f.key) || 0;
          return (
            <button
              key={f.key}
              type="button"
              onClick={() => setFilter(f.key)}
              className={`h-7 px-2.5 rounded-md text-[11px] flex items-center gap-1.5 border transition-colors ${
                filter === f.key
                  ? "bg-accent/15 border-accent/40 text-accent"
                  : "bg-ink-900 border-ink-800 text-fg-muted hover:text-fg hover:border-ink-600"
              }`}
            >
              {f.label}
              <span className="font-mono text-[9px] opacity-70">{n}</span>
            </button>
          );
        })}
        <div className="flex-1" />
        <span className="text-[10px] text-fg-dim font-mono">{visible.length} 个文件</span>
      </div>

      {error && (
        <div className="mx-5 mt-3 px-3 py-2 rounded-md border border-red-500/30 bg-red-500/10 text-[11px] text-red-300 flex items-center gap-2">
          <span className="flex-1">{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-red-300/70 hover:text-red-200">
            <X size={12} />
          </button>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto custom-scroll p-5">
        {loading && items.length === 0 ? (
          <div className="h-full flex items-center justify-center">
            <Loader2 size={22} className="animate-spin-slow text-accent" />
          </div>
        ) : visible.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center gap-2 text-fg-dim">
            <Boxes size={26} />
            <div className="text-xs">{search ? "没有找到匹配的文件" : "这个分类下还没有工具文件"}</div>
            <div className="text-[10px] text-fg-dim/70">
              在「图片转帧」「视频转帧」等工具里保存工程后，会出现在这里
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3.5">
            {visible.map((it) => {
              const meta = KIND_META[it.kind];
              const Icon = meta.icon;
              const k = keyOf(it);
              const coverBroken = broken.has(k);
              const busy = busyId === k;
              return (
                <div
                  key={k}
                  className="group rounded-lg border border-ink-800 bg-ink-900/55 overflow-hidden hover:border-ink-600 transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => onOpen(it)}
                    className={`relative w-full aspect-[16/10] overflow-hidden bg-gradient-to-br ${meta.bg} flex items-center justify-center`}
                    title={`打开「${it.name}」`}
                  >
                    {it.cover && !coverBroken ? (
                      <img
                        src={it.cover}
                        alt=""
                        loading="lazy"
                        draggable={false}
                        onError={() => setBroken((prev) => new Set(prev).add(k))}
                        className="w-full h-full object-contain p-2"
                      />
                    ) : (
                      <Icon size={34} className={meta.color} strokeWidth={1.4} />
                    )}
                    <span
                      className={`absolute top-2 left-2 h-5 px-1.5 rounded bg-ink-950/85 border border-ink-700 text-[9px] flex items-center gap-1 ${meta.color}`}
                    >
                      <Icon size={9} />
                      {meta.label}
                    </span>
                    <span className="absolute inset-0 bg-ink-950/0 group-hover:bg-ink-950/10 transition-colors" />
                    <span className="absolute bottom-2 right-2 h-6 px-2 rounded bg-ink-950/85 border border-ink-700 text-[10px] text-fg opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1">
                      <FolderOpen size={10} /> 打开
                    </span>
                  </button>
                  <div className="p-2.5">
                    <div className="text-[12px] text-fg font-medium truncate" title={it.name}>
                      {it.name}
                    </div>
                    <div className="mt-1 flex items-center gap-1.5 text-[9px] text-fg-dim">
                      <span className="font-mono">{it.meta}</span>
                      <span>·</span>
                      <span className="truncate">{timeText(it.updatedAt)}</span>
                    </div>
                    <div className="mt-1.5 flex items-center gap-2 min-w-0">
                      <span
                        className={`text-[9px] truncate ${
                          it.sourceMissing ? "text-red-300/90" : "text-fg-dim/80"
                        }`}
                        title={it.sourceName || ""}
                      >
                        {it.sourceMissing
                          ? "源素材已丢失 · 文件仍保留"
                          : it.sourceName
                          ? `源：${it.sourceName}`
                          : "无源素材引用"}
                      </span>
                      <div className="flex-1" />
                      <button
                        type="button"
                        onClick={() => {
                          setRenameTarget(it);
                          setRenameValue(it.name);
                        }}
                        className="text-fg-dim hover:text-fg opacity-0 group-hover:opacity-100 transition-opacity"
                        title="重命名"
                      >
                        <Pencil size={11} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(it)}
                        className="text-fg-dim hover:text-red-300 opacity-0 group-hover:opacity-100 transition-opacity"
                        title="删除工具文件（不删除素材源文件）"
                      >
                        <Trash2 size={11} />
                      </button>
                      {busy && <Loader2 size={11} className="animate-spin-slow text-accent" />}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {renameTarget && (
        <div className="fixed inset-0 z-50 bg-ink-950/70 flex items-center justify-center p-6" onClick={() => setRenameTarget(null)}>
          <div className="panel w-full max-w-sm p-4" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-sm font-medium text-fg mb-3">重命名工具文件</h3>
            <input
              autoFocus
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void doRename();
                if (e.key === "Escape") setRenameTarget(null);
              }}
              className="input h-9 w-full text-xs"
            />
            <div className="mt-3 flex justify-end gap-2">
              <button type="button" onClick={() => setRenameTarget(null)} className="btn-ghost h-8 px-3 text-xs">
                取消
              </button>
              <button
                type="button"
                onClick={() => void doRename()}
                disabled={!renameValue.trim() || busyId !== null}
                className="btn-primary h-8 px-3 text-xs disabled:opacity-40"
              >
                保存
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={!!deleteTarget}
        title={`删除工具文件「${deleteTarget?.name || ""}」？`}
        message="只会删除这个工具工程及其导出的帧文件，不会删除素材库里的源图片/源视频。删除后无法恢复。"
        confirmText="删除工具文件"
        danger
        onConfirm={() => void doDelete()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
