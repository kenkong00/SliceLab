import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Download,
  Film,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Grid3x3,
  HardDrive,
  Image as ImageIcon,
  Info,
  Link2,
  Loader2,
  Pencil,
  Play,
  RefreshCw,
  Scissors,
  Search,
  Trash2,
  Upload,
  X,
  Check,
  ChevronLeft,
} from "lucide-react";
import { saveAs } from "file-saver";
import ConfirmDialog from "./ConfirmDialog";
import ImageEditor from "./ImageEditor";
import { api, type ImageMeta } from "@/lib/api";
import {
  libraryApi,
  type FileKind,
  type FolderNode,
  type LibraryItem,
} from "@/lib/libraryApi";

const PAGE_SIZE = 60;
const keyOf = (it: { kind: FileKind; id: number }) => `${it.kind}-${it.id}`;

interface Props {
  onOpenVideoDoc?: (videoId: number) => void;
  onOpenImageDoc?: (imageId: number) => void;
  onOpenVideoEditor?: (videoId: number) => void;
}

export default function LibraryView({ onOpenVideoDoc, onOpenImageDoc, onOpenVideoEditor }: Props) {
  // ---------- 文件夹 ----------
  const [folders, setFolders] = useState<FolderNode[]>([]);
  const [unfiled, setUnfiled] = useState({ images: 0, videos: 0, total: 0 });
  const [totalFiles, setTotalFiles] = useState(0);
  const [folderId, setFolderId] = useState<number | null | undefined>(undefined);
  const [expanded, setExpanded] = useState<Set<number>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem("slicelab.folders.expanded") || "[]"));
    } catch {
      return new Set();
    }
  });

  // ---------- 文件 ----------
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<"all" | FileKind>("all");
  const [recursive, setRecursive] = useState(true);
  const [loading, setLoading] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  // ---------- 选择 ----------
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const lastIndexRef = useRef(-1);

  // ---------- 弹层 ----------
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [editingImage, setEditingImage] = useState<ImageMeta | null>(null);
  const [context, setContext] = useState<{
    x: number;
    y: number;
    items: LibraryItem[];
    folder?: FolderNode;
    blank?: boolean;
  } | null>(null);
  const [prompt, setPrompt] = useState<{
    title: string;
    label: string;
    initial: string;
    onOk: (value: string) => void | Promise<void>;
  } | null>(null);
  const [confirm, setConfirm] = useState<{
    title: string;
    message: string;
    danger?: boolean;
    onOk: () => void | Promise<void>;
  } | null>(null);
  const [moveDialog, setMoveDialog] = useState<{
    title: string;
    excludeIds?: number[];
    onPick: (folderId: number | null) => void | Promise<void>;
  } | null>(null);

  // ---------- 剪贴板 / 拖拽 / 上传 / Toast ----------
  const [clipboard, setClipboard] = useState<{ mode: "copy" | "cut"; items: LibraryItem[] } | null>(null);
  const dragItemsRef = useRef<LibraryItem[]>([]);
  const [dragOverFolder, setDragOverFolder] = useState<number | "root" | null>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const [upload, setUpload] = useState<{ percent: number; count: number } | null>(null);
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "err" } | null>(null);

  const showToast = useCallback((text: string, tone: "ok" | "err" = "ok") => {
    setToast({ text, tone });
    window.setTimeout(() => setToast(null), 2800);
  }, []);

  const folderMap = useMemo(() => new Map(folders.map((f) => [f.id, f])), [folders]);

  const childrenMap = useMemo(() => {
    const map = new Map<number | null, FolderNode[]>();
    for (const f of folders) {
      const arr = map.get(f.parent_id) || [];
      arr.push(f);
      map.set(f.parent_id, arr);
    }
    for (const arr of map.values()) arr.sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
    return map;
  }, [folders]);

  const currentFolder = folderId !== undefined && folderId !== null ? folderMap.get(folderId) : undefined;
  const currentPath = currentFolder?.dir_path || (folderId === null ? "未分类" : "");

  const breadcrumb = useMemo(() => {
    if (folderId === undefined) return [{ id: -1, name: "全部文件" }];
    if (folderId === null) return [{ id: -2, name: "未分类" }];
    const chain: FolderNode[] = [];
    let cur = folderMap.get(folderId);
    let guard = 0;
    while (cur && guard++ < 50) {
      chain.unshift(cur);
      cur = cur.parent_id !== null ? folderMap.get(cur.parent_id) : undefined;
    }
    return chain;
  }, [folderId, folderMap]);

  // ---------- 加载 ----------
  const loadFolders = useCallback(async () => {
    try {
      const res = await libraryApi.listFolders();
      setFolders(res.folders);
      setUnfiled(res.unfiled);
      setTotalFiles(res.totalFiles);
    } catch (e) {
      showToast(`读取文件夹失败：${(e as Error).message}`, "err");
    }
  }, [showToast]);

  const loadFiles = useCallback(async () => {
    setLoading(true);
    setSelected(new Set());
    lastIndexRef.current = -1;
    try {
      const res = await libraryApi.listFiles({
        folderId,
        search: query || undefined,
        kind,
        recursive,
        limit: PAGE_SIZE,
        offset: (page - 1) * PAGE_SIZE,
      });
      setItems(res.items);
      setTotal(res.total);
    } catch (e) {
      showToast(`读取文件失败：${(e as Error).message}`, "err");
    } finally {
      setLoading(false);
    }
  }, [folderId, query, kind, recursive, page, showToast]);

  useEffect(() => {
    void loadFolders();
  }, [loadFolders]);

  useEffect(() => {
    void loadFiles();
  }, [loadFiles, refreshKey]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setQuery(search.trim());
      setPage(1);
    }, 280);
    return () => window.clearTimeout(t);
  }, [search]);

  useEffect(() => {
    setPage(1);
  }, [folderId, kind, recursive]);

  useEffect(() => {
    localStorage.setItem("slicelab.folders.expanded", JSON.stringify([...expanded]));
  }, [expanded]);

  const refreshAll = useCallback(() => {
    void loadFolders();
    setRefreshKey((k) => k + 1);
  }, [loadFolders]);

  // ---------- 选择逻辑 ----------
  const selectOnly = useCallback((key: string) => {
    setSelected(new Set([key]));
  }, []);

  const handleItemClick = (e: React.MouseEvent, index: number) => {
    const key = keyOf(items[index]);
    const isCtrl = e.ctrlKey || e.metaKey;
    if (e.shiftKey && lastIndexRef.current >= 0) {
      const a = Math.min(lastIndexRef.current, index);
      const b = Math.max(lastIndexRef.current, index);
      const range = items.slice(a, b + 1).map(keyOf);
      setSelected((prev) => {
        if (!isCtrl) return new Set(range);
        const next = new Set(prev);
        for (const k of range) next.add(k);
        return next;
      });
      lastIndexRef.current = index;
    } else if (isCtrl) {
      setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
      lastIndexRef.current = index;
    } else {
      setSelected(new Set([key]));
      lastIndexRef.current = index;
    }
  };

  const selectedItems = useMemo(
    () => items.filter((it) => selected.has(keyOf(it))),
    [items, selected]
  );

  const selectedOrder = useMemo(() => {
    const map = new Map<string, number>();
    let i = 0;
    for (const it of items) {
      if (selected.has(keyOf(it))) map.set(keyOf(it), ++i);
    }
    return map;
  }, [items, selected]);

  // ---------- 文件夹操作 ----------
  const toggleExpanded = (id: number) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const createFolder = (parentId: number | null) => {
    setPrompt({
      title: parentId !== null ? `在「${folderMap.get(parentId)?.name || ""}」里新建文件夹` : "新建文件夹",
      label: "文件夹名称",
      initial: "",
      onOk: async (name) => {
        const created = await libraryApi.createFolder(name, parentId);
        if (parentId !== null) setExpanded((p) => new Set(p).add(parentId));
        await loadFolders();
        showToast(`已创建文件夹「${created.name}」`);
      },
    });
  };

  const renameFolder = (folder: FolderNode) => {
    setPrompt({
      title: "重命名文件夹",
      label: "文件夹名称",
      initial: folder.name,
      onOk: async (name) => {
        await libraryApi.updateFolder(folder.id, { name });
        await loadFolders();
        setRefreshKey((k) => k + 1);
        showToast("文件夹已改名");
      },
    });
  };

  const deleteFolder = (folder: FolderNode) => {
    setConfirm({
      title: `删除文件夹「${folder.name}」？`,
      message: "文件夹里的图片、视频和子文件夹会全部上移到上一级，不会删除素材。",
      danger: true,
      onOk: async () => {
        await libraryApi.deleteFolder(folder.id);
        if (folderId === folder.id) setFolderId(folder.parent_id);
        await loadFolders();
        setRefreshKey((k) => k + 1);
        showToast("文件夹已删除，内容已上移");
      },
    });
  };

  const moveFolder = (folder: FolderNode) => {
    const exclude: number[] = [];
    const collect = (id: number) => {
      exclude.push(id);
      for (const c of childrenMap.get(id) || []) collect(c.id);
    };
    collect(folder.id);
    setMoveDialog({
      title: `移动文件夹「${folder.name}」到…`,
      excludeIds: exclude,
      onPick: async (target) => {
        await libraryApi.updateFolder(folder.id, { parentId: target });
        await loadFolders();
        setRefreshKey((k) => k + 1);
        showToast("文件夹已移动");
      },
    });
  };

  // ---------- 文件操作 ----------
  const toImageMeta = (it: LibraryItem): ImageMeta => ({
    id: it.id,
    name: it.name,
    category_id: it.folderId,
    width: it.width,
    height: it.height,
    pixel_count: it.width * it.height,
    source_file: null,
    metadata: null,
    created_at: it.createdAt,
    updated_at: it.updatedAt,
  });

  const openItem = (index: number) => {
    setViewerIndex(index);
  };

  const renameItem = (it: LibraryItem) => {
    setPrompt({
      title: `重命名${it.kind === "image" ? "图片" : "视频"}`,
      label: "名称",
      initial: it.name.replace(/\.[^.]+$/, ""),
      onOk: async (name) => {
        await libraryApi.updateFile(it.kind, it.id, { name });
        setRefreshKey((k) => k + 1);
        showToast("已重命名");
      },
    });
  };

  const moveItems = (list: LibraryItem[]) => {
    if (!list.length) return;
    setMoveDialog({
      title: `移动 ${list.length} 个文件到…`,
      onPick: async (target) => {
        await libraryApi.batchMove(list.map(({ kind, id }) => ({ kind, id })), target);
        setSelected(new Set());
        refreshAll();
        showToast(`已移动 ${list.length} 个文件`);
      },
    });
  };

  const batchRenameItems = (list: LibraryItem[]) => {
    if (!list.length) return;
    setPrompt({
      title: `批量重命名 ${list.length} 个文件`,
      label: "新名称前缀（会自动加序号）",
      initial: "",
      onOk: async (prefix) => {
        await libraryApi.batchRename(
          list.map(({ kind, id }) => ({ kind, id })),
          prefix
        );
        setSelected(new Set());
        refreshAll();
        showToast(`已重命名 ${list.length} 个文件`);
      },
    });
  };

  const deleteItems = (list: LibraryItem[]) => {    if (!list.length) return;
    setConfirm({
      title: `删除 ${list.length} 个文件？`,
      message: "文件会从硬盘和素材库中一起删除，无法恢复。",
      danger: true,
      onOk: async () => {
        await libraryApi.batchDelete(list.map(({ kind, id }) => ({ kind, id })));
        setSelected(new Set());
        refreshAll();
        showToast(`已删除 ${list.length} 个文件`);
      },
    });
  };

  const downloadItems = async (list: LibraryItem[]) => {
    if (!list.length) return;
    try {
      if (list.length === 1) {
        const it = list[0];
        const a = document.createElement("a");
        a.href = it.fileUrl;
        const hasExt = /\.[a-z0-9]+$/i.test(it.name);
        a.download = hasExt ? it.name : `${it.name}${it.kind === "image" ? ".png" : ".mp4"}`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      } else {
        const blob = await libraryApi.batchDownload(list.map(({ kind, id }) => ({ kind, id })));
        saveAs(blob, `素材库_${new Date().toISOString().slice(0, 10)}.zip`);
      }
      showToast("开始下载");
    } catch (e) {
      showToast(`下载失败：${(e as Error).message}`, "err");
    }
  };

  const copyToClipboard = (itemsToCopy: LibraryItem[], cut = false) => {
    if (!itemsToCopy.length) return;
    setClipboard({ mode: cut ? "cut" : "copy", items: itemsToCopy });
    showToast(cut ? `已剪切 ${itemsToCopy.length} 项，右键文件夹粘贴` : `已复制 ${itemsToCopy.length} 项`);
  };

  const pasteInto = async (target: number | null) => {
    if (!clipboard) return;
    try {
      if (clipboard.mode === "copy") {
        await libraryApi.copyFiles(
          clipboard.items.map(({ kind, id }) => ({ kind, id })),
          target
        );
        showToast(`已粘贴 ${clipboard.items.length} 项`);
      } else {
        await libraryApi.batchMove(
          clipboard.items.map(({ kind, id }) => ({ kind, id })),
          target
        );
        setClipboard(null);
        showToast("已移动到目标文件夹");
      }
      setSelected(new Set());
      refreshAll();
    } catch (e) {
      showToast(`粘贴失败：${(e as Error).message}`, "err");
    }
  };

  const uploadFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (!list.length) return;
    const target = folderId === undefined || folderId === null ? null : folderId;
    setUpload({ percent: 0, count: list.length });
    try {
      const res = await libraryApi.uploadFiles(list, target, (percent) =>
        setUpload({ percent, count: list.length })
      );
      const ok = res.items.length;
      const err = res.errors?.length || 0;
      showToast(
        err ? `上传完成 ${ok} 个，失败 ${err} 个：${res.errors[0]}` : `已上传 ${ok} 个文件`,
        err ? "err" : "ok"
      );
      refreshAll();
    } catch (e) {
      showToast(`上传失败：${(e as Error).message}`, "err");
    } finally {
      setUpload(null);
      if (uploadRef.current) uploadRef.current.value = "";
    }
  };

  // ---------- 键盘 ----------
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing =
        el &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          el.tagName === "SELECT" ||
          el.isContentEditable);
      if (typing) return;
      if (e.key === "Escape") {
        setContext(null);
        setSelected(new Set());
        return;
      }
      if (viewerIndex !== null) {
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          setViewerIndex((i) => (i === null ? i : Math.max(0, i - 1)));
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          setViewerIndex((i) => (i === null ? i : Math.min(items.length - 1, i + 1)));
        } else if (e.key === "Escape") {
          setViewerIndex(null);
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setSelected(new Set(items.map(keyOf)));
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c" && selectedItems.length) {
        e.preventDefault();
        copyToClipboard(selectedItems, false);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "x" && selectedItems.length) {
        e.preventDefault();
        copyToClipboard(selectedItems, true);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v" && clipboard) {
        e.preventDefault();
        void pasteInto(folderId === undefined || folderId === null ? null : folderId);
        return;
      }
      if (e.key === "Delete" && selectedItems.length) {
        e.preventDefault();
        deleteItems(selectedItems);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, selectedItems, clipboard, folderId, viewerIndex]);

  // ---------- 右键 ----------
  const openItemMenu = (e: React.MouseEvent, it: LibraryItem, index: number) => {
    e.preventDefault();
    e.stopPropagation();
    const key = keyOf(it);
    let list: LibraryItem[];
    if (!selected.has(key)) {
      selectOnly(key);
      lastIndexRef.current = index;
      list = [it];
    } else {
      list = selectedItems.length ? selectedItems : [it];
    }
    setContext({ x: e.clientX, y: e.clientY, items: list });
  };

  const openBlankMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    setContext({ x: e.clientX, y: e.clientY, items: [], blank: true });
  };

  const openFolderMenu = (e: React.MouseEvent, folder: FolderNode) => {
    e.preventDefault();
    e.stopPropagation();
    setContext({ x: e.clientX, y: e.clientY, items: [], folder });
  };

  // ---------- 渲染 ----------
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const viewerItem = viewerIndex !== null ? items[viewerIndex] : null;

  return (
    <div className="h-full flex bg-ink-950 text-fg overflow-hidden">
      {/* 左侧文件夹树 */}
      <aside className="w-[248px] shrink-0 border-r border-ink-800 bg-ink-950/70 flex flex-col min-h-0">
        <div className="px-3 py-2.5 border-b border-ink-800 flex items-center gap-2">
          <HardDrive size={14} className="text-accent" />
          <span className="text-xs font-medium">文件夹 · 分类</span>
          <div className="flex-1" />
          <button
            type="button"
            title="新建文件夹"
            className="p-1 rounded hover:bg-ink-800 text-fg-dim hover:text-fg"
            onClick={() => createFolder(currentFolder?.id ?? null)}
          >
            <FolderPlus size={14} />
          </button>
          <button
            type="button"
            title="刷新"
            className="p-1 rounded hover:bg-ink-800 text-fg-dim hover:text-fg"
            onClick={refreshAll}
          >
            <RefreshCw size={13} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto py-1.5 select-none">
          <TreeRow
            icon={<HardDrive size={14} />}
            label="全部文件"
            count={totalFiles}
            active={folderId === undefined}
            onClick={() => setFolderId(undefined)}
          />
          <TreeRow
            icon={<Folder size={14} />}
            label="未分类"
            count={unfiled.total}
            active={folderId === null}
            onClick={() => setFolderId(null)}
            onDrop={() => {
              const list = dragItemsRef.current;
              if (!list.length) return;
              void libraryApi
                .batchMove(list.map(({ kind, id }) => ({ kind, id })), null)
                .then(() => {
                  setSelected(new Set());
                  refreshAll();
                  showToast(`已移动 ${list.length} 个文件到「未分类」`);
                });
            }}
            dragOver={dragOverFolder === "root"}
            onDragEnter={() => setDragOverFolder("root")}
            onDragLeave={() => setDragOverFolder(null)}
          />

          <div className="h-px bg-ink-800 mx-3 my-1.5" />

          {(childrenMap.get(null) || []).map((node) => (
            <FolderTreeNode
              key={node.id}
              node={node}
              depth={0}
              childrenMap={childrenMap}
              expanded={expanded}
              onToggle={toggleExpanded}
              selectedId={folderId}
              onSelect={setFolderId}
              onContextMenu={openFolderMenu}
              dragOverFolder={dragOverFolder}
              setDragOverFolder={setDragOverFolder}
              onDropFiles={(target) => {
                const list = dragItemsRef.current;
                if (!list.length) return;
                void libraryApi
                  .batchMove(list.map(({ kind, id }) => ({ kind, id })), target)
                  .then(() => {
                    setSelected(new Set());
                    refreshAll();
                    showToast(`已移动 ${list.length} 个文件`);
                  });
              }}
            />
          ))}
          {(childrenMap.get(null) || []).length === 0 && (
            <div className="px-4 py-6 text-[11px] text-fg-dim text-center leading-relaxed">
              还没有文件夹
              <br />
              点上方 + 新建一个分类
            </div>
          )}
        </div>

        <div className="px-3 py-2 border-t border-ink-800 text-[10px] text-fg-dim font-mono leading-relaxed">
          <div>数据目录：data/library/</div>
          <div className="truncate" title={currentPath || "（根目录）"}>
            当前：{currentPath || "根目录"}
          </div>
        </div>
      </aside>

      {/* 右侧文件区 */}
      <main className="flex-1 min-w-0 flex flex-col">
        {/* 工具栏 */}
        <div className="px-4 py-2.5 border-b border-ink-800 flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1 text-xs min-w-0">
            <button
              type="button"
              onClick={() => setFolderId(undefined)}
              className="text-fg-dim hover:text-fg shrink-0"
            >
              素材库
            </button>
            {breadcrumb.map((b, i) => (
              <React.Fragment key={`${b.id}-${i}`}>
                <ChevronRight size={11} className="text-ink-600 shrink-0" />
                <button
                  type="button"
                  onClick={() => {
                    if (i === breadcrumb.length - 1) return;
                    if (b.id === -1) setFolderId(undefined);
                    else if (b.id === -2) setFolderId(null);
                    else setFolderId(b.id);
                  }}
                  className={`truncate max-w-[180px] ${
                    i === breadcrumb.length - 1 ? "text-fg font-medium" : "text-fg-dim hover:text-fg"
                  }`}
                >
                  {b.name}
                </button>
              </React.Fragment>
            ))}
          </div>
          <div className="flex-1" />

          <div className="relative">
            <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-dim" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索当前文件夹…"
              className="input h-8 w-[190px] pl-7 text-xs"
            />
          </div>

          <div className="flex items-center bg-ink-900 border border-ink-700 rounded-md p-0.5">
            {(["all", "image", "video"] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setKind(k)}
                className={`px-2 py-1 rounded text-[11px] ${
                  kind === k ? "bg-accent text-ink-950 font-medium" : "text-fg-dim hover:text-fg"
                }`}
              >
                {k === "all" ? "全部" : k === "image" ? "图片" : "视频"}
              </button>
            ))}
          </div>

          <label className="flex items-center gap-1.5 text-[11px] text-fg-dim cursor-pointer">
            <input
              type="checkbox"
              checked={recursive}
              onChange={(e) => setRecursive(e.target.checked)}
              className="accent-accent"
            />
            含子文件夹
          </label>

          <button
            type="button"
            onClick={() => createFolder(currentFolder?.id ?? null)}
            className="btn-ghost h-8 px-2.5 text-[11px]"
          >
            <FolderPlus size={13} />
            新建
          </button>
          <button
            type="button"
            onClick={() => uploadRef.current?.click()}
            className="btn-primary h-8 px-3 text-[11px]"
          >
            <Upload size={13} />
            上传
          </button>
          <input
            ref={uploadRef}
            type="file"
            multiple
            accept="image/*,video/*,.mp4,.mov,.webm"
            className="hidden"
            onChange={(e) => {
              if (e.target.files) void uploadFiles(e.target.files);
            }}
          />
        </div>

        {/* 文件网格 */}
        <div
          className="flex-1 min-h-0 overflow-y-auto"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setSelected(new Set());
              setContext(null);
            }
          }}
          onContextMenu={openBlankMenu}
        >
          {loading ? (
            <div className="h-full flex items-center justify-center">
              <Loader2 size={22} className="animate-spin-slow text-accent" />
            </div>
          ) : items.length === 0 ? (
            <EmptyState
              hasSearch={!!query}
              onUpload={() => uploadRef.current?.click()}
              onNewFolder={() => createFolder(currentFolder?.id ?? null)}
            />
          ) : (
            <div className="p-3 grid grid-cols-[repeat(auto-fill,minmax(124px,1fr))] gap-2.5">
              {items.map((it, index) => (
                <FileCard
                  key={keyOf(it)}
                  item={it}
                  selected={selected.has(keyOf(it))}
                  order={selectedOrder.get(keyOf(it))}
                  onClick={(e) => handleItemClick(e, index)}
                  onDoubleClick={() => openItem(index)}
                  onContextMenu={(e) => openItemMenu(e, it, index)}
                  onDragStart={(e) => {
                    const keys = selected.has(keyOf(it)) ? selected : new Set([keyOf(it)]);
                    dragItemsRef.current = items.filter((x) => keys.has(keyOf(x)));
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", it.name);
                  }}
                  onDragEnd={() => {
                    dragItemsRef.current = [];
                    setDragOverFolder(null);
                  }}
                />
              ))}
            </div>
          )}
        </div>

        {/* 底部状态栏 */}
        <div className="px-4 py-1 border-t border-ink-800 flex flex-col gap-0.5 text-[11px] text-fg-dim">
          <div className="flex items-center gap-3 min-w-0">
            <span className="font-mono whitespace-nowrap">
              共 {total} 项
              {selected.size > 0 && <span className="text-accent"> · 已选 {selected.size} 项</span>}
            </span>
            {selected.size > 0 && (
              <div className="flex items-center gap-1 shrink-0">
                <button type="button" className="btn-ghost h-6 px-2 text-[10px] whitespace-nowrap" onClick={() => moveItems(selectedItems)}>
                  <FolderInput size={11} /> 移动
                </button>
                <button type="button" className="btn-ghost h-6 px-2 text-[10px] whitespace-nowrap" onClick={() => downloadItems(selectedItems)}>
                  <Download size={11} /> 下载
                </button>
                <button
                  type="button"
                  className="btn-ghost h-6 px-2 text-[10px] text-red-300 hover:text-red-200 whitespace-nowrap"
                  onClick={() => deleteItems(selectedItems)}
                >
                  <Trash2 size={11} /> 删除
                </button>
                <button type="button" className="btn-ghost h-6 px-2 text-[10px] whitespace-nowrap" onClick={() => setSelected(new Set())}>
                  取消选择
                </button>
              </div>
            )}
            <div className="flex-1" />
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="btn-ghost h-6 px-2 text-[10px] disabled:opacity-30 whitespace-nowrap"
              >
                上一页
              </button>
              <span className="font-mono min-w-[52px] text-center whitespace-nowrap">
                {page} / {totalPages}
              </span>
              <button
                type="button"
                disabled={page >= totalPages || loading}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="btn-ghost h-6 px-2 text-[10px] disabled:opacity-30 whitespace-nowrap"
              >
                下一页
              </button>
            </div>
          </div>
          <div className="flex items-center justify-between gap-2 text-[10px] text-fg-dim/70">
            <span className="truncate">Ctrl 加选 · Shift 连选 · 右键批量操作 · 拖到左侧文件夹移动</span>
            {selected.size > 0 && <span className="shrink-0">Esc 取消选择</span>}
          </div>
        </div>
      </main>

      {/* 上传进度 */}
      {upload && (
        <div className="fixed bottom-6 right-6 z-50 panel px-4 py-3 w-[280px]">
          <div className="flex items-center gap-2 text-xs mb-2">
            <Loader2 size={13} className="animate-spin-slow text-accent" />
            正在上传 {upload.count} 个文件… {upload.percent}%
          </div>
          <div className="h-1.5 rounded-full bg-ink-800 overflow-hidden">
            <div className="h-full bg-accent transition-all" style={{ width: `${upload.percent}%` }} />
          </div>
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div
          className={`fixed bottom-6 left-1/2 -translate-x-1/2 z-[80] px-4 py-2 rounded-lg border text-xs shadow-xl ${
            toast.tone === "err"
              ? "bg-red-950/90 border-red-800 text-red-100"
              : "bg-ink-900/95 border-ink-700 text-fg"
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* 右键菜单 */}
      {context && createPortal(
        <>
          <div
            className="fixed inset-0 z-[55]"
            onClick={() => setContext(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setContext(null);
            }}
          />
          <ContextMenu
            x={context.x}
            y={context.y}
            items={context.items}
            folder={context.folder}
            blank={context.blank}
            clipboard={clipboard}
            onClose={() => setContext(null)}
            onOpen={() => {
              const idx = items.findIndex((x) => keyOf(x) === keyOf(context.items[0]));
              if (idx >= 0) setViewerIndex(idx);
            }}
            onEditImage={() => {
              const it = context.items[0];
              if (it?.kind === "image") setEditingImage(toImageMeta(it));
            }}
            onOpenVideoDoc={() => {
              const it = context.items[0];
              if (it?.kind === "video") onOpenVideoDoc?.(it.id);
              else showToast("请选择视频文件", "err");
            }}
            onOpenImageDoc={() => {
              const it = context.items[0];
              if (it?.kind === "image") onOpenImageDoc?.(it.id);
              else showToast("请选择图片文件", "err");
            }}
            onOpenVideoEditor={() => {
              const it = context.items[0];
              if (it?.kind === "video") onOpenVideoEditor?.(it.id);
              else showToast("请选择视频文件", "err");
            }}
            onRename={() => renameItem(context.items[0])}
            onBatchRename={() => batchRenameItems(context.items)}
            onMove={() => moveItems(context.items)}
            onCopy={() => copyToClipboard(context.items, false)}
            onCut={() => copyToClipboard(context.items, true)}
            onPaste={() => void pasteInto(context.folder?.id ?? (folderId === undefined || folderId === null ? null : folderId))}
            onDownload={() => void downloadItems(context.items)}
            onDelete={() => deleteItems(context.items)}
            onNewFolder={() => createFolder(context.folder?.id ?? (currentFolder?.id ?? null))}
            onRenameFolder={() => context.folder && renameFolder(context.folder)}
            onDeleteFolder={() => context.folder && deleteFolder(context.folder)}
            onMoveFolder={() => context.folder && moveFolder(context.folder)}
            onSelectAll={() => setSelected(new Set(items.map(keyOf)))}
            onRefresh={refreshAll}
            onUpload={() => uploadRef.current?.click()}
            onCopyPath={() => {
              const it = context.items[0];
              if (!it) return;
              const path = `data/library/${it.folderPath ? `${it.folderPath}/` : ""}${it.name}`;
              void navigator.clipboard?.writeText(path);
              showToast("路径已复制");
            }}
            hasSelection={selected.size > 0}
          />
        </>,
        document.body
      )}

      {/* 图片 / 视频查看器 */}
      {viewerItem && viewerIndex !== null && (
        <ViewerModal
          item={viewerItem}
          index={viewerIndex}
          total={items.length}
          onPrev={() => setViewerIndex((i) => (i === null ? i : Math.max(0, i - 1)))}
          onNext={() => setViewerIndex((i) => (i === null ? i : Math.min(items.length - 1, i + 1)))}
          onClose={() => setViewerIndex(null)}
          onEdit={
            viewerItem.kind === "image"
              ? () => {
                  setViewerIndex(null);
                  setEditingImage(toImageMeta(viewerItem));
                }
              : undefined
          }
          onVideoDoc={
            viewerItem.kind === "video" ? () => onOpenVideoDoc?.(viewerItem.id) : undefined
          }
          onDownload={() => void downloadItems([viewerItem])}
        />
      )}

      {/* 图片编辑器 */}
      {editingImage && (
        <ImageEditor
          image={editingImage}
          onClose={() => setEditingImage(null)}
          onSaved={() => {
            setEditingImage(null);
            refreshAll();
          }}
        />
      )}

      {/* 文本输入 */}
      {prompt && (
        <PromptDialog
          title={prompt.title}
          label={prompt.label}
          initial={prompt.initial}
          onCancel={() => setPrompt(null)}
          onOk={async (v) => {
            const fn = prompt.onOk;
            setPrompt(null);
            try {
              await fn(v);
            } catch (e) {
              showToast((e as Error).message, "err");
            }
          }}
        />
      )}

      {/* 确认 */}
      <ConfirmDialog
        open={!!confirm}
        title={confirm?.title || ""}
        message={confirm?.message || ""}
        confirmText={confirm?.danger ? "删除" : "确定"}
        danger={confirm?.danger}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          const fn = confirm?.onOk;
          setConfirm(null);
          if (fn) {
            Promise.resolve(fn()).catch((e) => showToast((e as Error).message, "err"));
          }
        }}
      />

      {/* 移动目标 */}
      {moveDialog && (
        <MoveDialog
          title={moveDialog.title}
          folders={folders}
          excludeIds={moveDialog.excludeIds}
          onCancel={() => setMoveDialog(null)}
          onPick={async (id) => {
            const fn = moveDialog.onPick;
            setMoveDialog(null);
            try {
              await fn(id);
            } catch (e) {
              showToast((e as Error).message, "err");
            }
          }}
        />
      )}
    </div>
  );
}

// ============ 文件夹树 ============
function TreeRow({
  icon,
  label,
  count,
  active,
  depth = 0,
  hasChildren,
  open,
  onClick,
  onToggle,
  onContextMenu,
  onDragEnter,
  onDragLeave,
  onDrop,
  dragOver,
}: {
  icon: React.ReactNode;
  label: string;
  count: number;
  active: boolean;
  depth?: number;
  hasChildren?: boolean;
  open?: boolean;
  onClick: () => void;
  onToggle?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  onDragEnter?: () => void;
  onDragLeave?: () => void;
  onDrop?: () => void;
  dragOver?: boolean;
}) {
  return (
    <div
      className={`group flex items-center gap-1.5 pr-2 py-1.5 cursor-pointer text-xs border-l-2 ${
        active
          ? "bg-accent/10 border-accent text-fg"
          : dragOver
          ? "bg-accent/20 border-accent text-fg"
          : "border-transparent text-fg-muted hover:bg-ink-800/70 hover:text-fg"
      }`}
      style={{ paddingLeft: 8 + depth * 14 }}
      onClick={onClick}
      onContextMenu={onContextMenu}
      onDragOver={(e) => {
        if (!onDrop) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        onDragEnter?.();
      }}
      onDragEnter={(e) => {
        if (!onDrop) return;
        e.preventDefault();
        onDragEnter?.();
      }}
      onDragLeave={onDragLeave}
      onDrop={(e) => {
        if (!onDrop) return;
        e.preventDefault();
        e.stopPropagation();
        onDrop();
        onDragLeave?.();
      }}
      title={label}
    >
      {hasChildren ? (
        <button
          type="button"
          className="p-0.5 -ml-0.5 text-fg-dim hover:text-fg"
          onClick={(e) => {
            e.stopPropagation();
            onToggle?.();
          }}
        >
          {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
        </button>
      ) : (
        <span className="w-[15px]" />
      )}
      <span className={active ? "text-accent" : "text-fg-dim"}>{icon}</span>
      <span className="truncate flex-1">{label}</span>
      <span className="text-[10px] font-mono text-fg-dim opacity-70">{count}</span>
    </div>
  );
}

function FolderTreeNode({
  node,
  depth,
  childrenMap,
  expanded,
  onToggle,
  selectedId,
  onSelect,
  onContextMenu,
  dragOverFolder,
  setDragOverFolder,
  onDropFiles,
}: {
  node: FolderNode;
  depth: number;
  childrenMap: Map<number | null, FolderNode[]>;
  expanded: Set<number>;
  onToggle: (id: number) => void;
  selectedId: number | null | undefined;
  onSelect: (id: number) => void;
  onContextMenu: (e: React.MouseEvent, node: FolderNode) => void;
  dragOverFolder: number | "root" | null;
  setDragOverFolder: (v: number | "root" | null) => void;
  onDropFiles: (folderId: number) => void;
}) {
  const children = childrenMap.get(node.id) || [];
  const open = expanded.has(node.id);
  return (
    <>
      <TreeRow
        icon={open ? <FolderOpen size={14} /> : <Folder size={14} />}
        label={node.name}
        count={node.totalCount}
        depth={depth}
        active={selectedId === node.id}
        hasChildren={children.length > 0}
        open={open}
        onClick={() => onSelect(node.id)}
        onToggle={() => onToggle(node.id)}
        onContextMenu={(e) => onContextMenu(e, node)}
        dragOver={dragOverFolder === node.id}
        onDragEnter={() => setDragOverFolder(node.id)}
        onDragLeave={() => setDragOverFolder(null)}
        onDrop={() => onDropFiles(node.id)}
      />
      {open &&
        children.map((child) => (
          <FolderTreeNode
            key={child.id}
            node={child}
            depth={depth + 1}
            childrenMap={childrenMap}
            expanded={expanded}
            onToggle={onToggle}
            selectedId={selectedId}
            onSelect={onSelect}
            onContextMenu={onContextMenu}
            dragOverFolder={dragOverFolder}
            setDragOverFolder={setDragOverFolder}
            onDropFiles={onDropFiles}
          />
        ))}
    </>
  );
}

// ============ 文件卡片 ============
function FileCard({
  item,
  selected,
  order,
  onClick,
  onDoubleClick,
  onContextMenu,
  onDragStart,
  onDragEnd,
}: {
  item: LibraryItem;
  selected: boolean;
  order?: number;
  onClick: (e: React.MouseEvent) => void;
  onDoubleClick: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onDragStart: (e: React.DragEvent) => void;
  onDragEnd: () => void;
}) {
  const isVideo = item.kind === "video";
  return (
    <div
      draggable
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      className={`group relative rounded-xl border-2 overflow-hidden cursor-pointer select-none transition-all ${
        selected
          ? "border-accent bg-accent/10 shadow-[0_0_0_1px_rgba(255,196,0,0.25)]"
          : "border-ink-800 bg-ink-900/40 hover:border-ink-600 hover:bg-ink-900"
      }`}
      title={`${item.name}\n${item.width}×${item.height}${isVideo ? ` · ${item.fps ?? 0}fps · ${formatDuration(item.duration || 0)}` : ""}`}
    >
      <div className="relative aspect-square checker-bg flex items-center justify-center overflow-hidden">
        <img
          src={item.thumbUrl}
          alt={item.name}
          loading="lazy"
          draggable={false}
          className="w-full h-full object-contain p-1.5"
          onError={(e) => {
            (e.currentTarget as HTMLImageElement).style.display = "none";
          }}
        />
        {isVideo && (
          <>
            <div className="absolute inset-0 bg-gradient-to-t from-black/55 via-transparent to-transparent pointer-events-none" />
            <div className="absolute inset-0 flex items-center justify-center">
              <span className="w-9 h-9 rounded-full bg-ink-950/70 border border-white/25 flex items-center justify-center backdrop-blur-sm group-hover:scale-110 transition-transform">
                <Play size={14} className="text-white ml-0.5" fill="currentColor" />
              </span>
            </div>
            <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-ink-950/80 text-[9px] font-mono text-white/90">
              {formatDuration(item.duration || 0)}
            </span>
            <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-ink-950/70 text-[9px] text-accent border border-accent/30 flex items-center gap-0.5">
              <Film size={8} /> 视频
            </span>
          </>
        )}
        {selected && (
          <span className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-accent text-ink-950 flex items-center justify-center text-[10px] font-bold border border-ink-950 z-10">
            {order ?? <Check size={11} />}
          </span>
        )}
      </div>
      <div className="px-2 py-1.5 border-t border-ink-800/70">
        <div className="text-[11px] text-fg truncate leading-tight">{item.name}</div>
        <div className="text-[9px] text-fg-dim font-mono mt-0.5">
          {item.width}×{item.height}
          {!isVideo && item.sizeBytes > 0 ? ` · ${formatBytes(item.sizeBytes)}` : ""}
        </div>
      </div>
    </div>
  );
}

// ============ 右键菜单 ============
function ContextMenu({
  x,
  y,
  items,
  folder,
  blank,
  clipboard,
  onClose,
  onOpen,
  onEditImage,
  onOpenVideoDoc,
  onOpenImageDoc,
  onOpenVideoEditor,
  onRename,
  onBatchRename,
  onMove,
  onCopy,
  onCut,
  onPaste,
  onDownload,
  onDelete,
  onNewFolder,
  onRenameFolder,
  onDeleteFolder,
  onMoveFolder,
  onSelectAll,
  onRefresh,
  onUpload,
  onCopyPath,
  hasSelection,
}: {
  x: number;
  y: number;
  items: LibraryItem[];
  folder?: FolderNode;
  blank?: boolean;
  clipboard: { mode: "copy" | "cut"; items: LibraryItem[] } | null;
  onClose: () => void;
  onOpen: () => void;
  onEditImage: () => void;
  onOpenVideoDoc: () => void;
  onOpenImageDoc: () => void;
  onOpenVideoEditor: () => void;
  onRename: () => void;
  onBatchRename: () => void;
  onMove: () => void;
  onCopy: () => void;
  onCut: () => void;
  onPaste: () => void;
  onDownload: () => void;
  onDelete: () => void;
  onNewFolder: () => void;
  onRenameFolder: () => void;
  onDeleteFolder: () => void;
  onMoveFolder: () => void;
  onSelectAll: () => void;
  onRefresh: () => void;
  onUpload: () => void;
  onCopyPath: () => void;
  hasSelection: boolean;
}) {
  const left = Math.min(x, window.innerWidth - 220);
  const top = Math.max(8, Math.min(y, window.innerHeight - 430));
  const single = items[0];
  const one = items.length === 1;
  const run = (fn: () => void) => {
    fn();
    onClose();
  };
  return (
    <div
      className="fixed z-[60] w-[208px] py-1 rounded-lg border border-ink-700 bg-[#0d0f14] shadow-2xl text-xs"
      style={{ left, top }}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {folder ? (
        <>
          <MenuItem icon={<FolderPlus size={12} />} label="新建子文件夹" onClick={() => run(onNewFolder)} />
          <MenuItem icon={<Pencil size={12} />} label="重命名文件夹" onClick={() => run(onRenameFolder)} />
          <MenuItem icon={<FolderInput size={12} />} label="移动文件夹到…" onClick={() => run(onMoveFolder)} />
          <MenuSep />
          <MenuItem
            icon={<Trash2 size={12} />}
            label="删除文件夹（内容上移）"
            danger
            onClick={() => run(onDeleteFolder)}
          />
        </>
      ) : blank ? (
        <>
          <MenuItem icon={<Upload size={12} />} label="上传文件…" onClick={() => run(onUpload)} />
          <MenuItem icon={<FolderPlus size={12} />} label="新建文件夹" onClick={() => run(onNewFolder)} />
          <MenuItem
            icon={<ClipboardPaste size={12} />}
            label={clipboard ? `粘贴（${clipboard.items.length} 项）` : "粘贴"}
            disabled={!clipboard}
            onClick={() => run(onPaste)}
          />
          <MenuSep />
          <MenuItem icon={<Check size={12} />} label="全选本页" onClick={() => run(onSelectAll)} />
          <MenuItem icon={<RefreshCw size={12} />} label="刷新" onClick={() => run(onRefresh)} />
        </>
      ) : (
        <>
          <MenuItem icon={<ImageIcon size={12} />} label={single?.kind === "video" ? "播放视频" : "预览图片"} onClick={() => run(onOpen)} />
          {single?.kind === "image" && (
            <MenuItem icon={<Scissors size={12} />} label="用图片编辑器打开" onClick={() => run(onEditImage)} />
          )}
          {single?.kind === "video" && (
            <MenuItem icon={<Film size={12} />} label="用「视频转帧」打开" onClick={() => run(onOpenVideoDoc)} />
          )}
          {single?.kind === "video" && (
            <MenuItem icon={<Link2 size={12} />} label="用「视频剪辑」打开" onClick={() => run(onOpenVideoEditor)} />
          )}
          {single?.kind === "image" && (
            <MenuItem icon={<Grid3x3 size={12} />} label="用「图片转帧」打开" onClick={() => run(onOpenImageDoc)} />
          )}
          <MenuSep />
          {one && <MenuItem icon={<Pencil size={12} />} label="重命名" onClick={() => run(onRename)} />}
          {!one && (
            <MenuItem
              icon={<Pencil size={12} />}
              label={`批量重命名（${items.length} 项）`}
              onClick={() => run(onBatchRename)}
            />
          )}
          <MenuItem
            icon={<FolderInput size={12} />}
            label={`移动到…${items.length > 1 ? `（${items.length} 项）` : ""}`}
            onClick={() => run(onMove)}
          />
          <MenuItem icon={<Copy size={12} />} label={`复制${items.length > 1 ? `（${items.length} 项）` : ""}`} onClick={() => run(onCopy)} />
          <MenuItem icon={<Scissors size={12} />} label={`剪切${items.length > 1 ? `（${items.length} 项）` : ""}`} onClick={() => run(onCut)} />
          <MenuItem
            icon={<ClipboardPaste size={12} />}
            label={clipboard ? `粘贴到当前文件夹` : "粘贴"}
            disabled={!clipboard}
            onClick={() => run(onPaste)}
          />
          <MenuSep />
          <MenuItem icon={<Download size={12} />} label={`下载${items.length > 1 ? `（${items.length} 项）` : ""}`} onClick={() => run(onDownload)} />
          {one && <MenuItem icon={<Copy size={12} />} label="复制文件路径" onClick={() => run(onCopyPath)} />}
          <MenuSep />
          <MenuItem
            icon={<Trash2 size={12} />}
            label={`删除${items.length > 1 ? `（${items.length} 项）` : ""}`}
            danger
            onClick={() => run(onDelete)}
          />
          {hasSelection && <div className="px-3 pt-1 pb-0.5 text-[9px] text-fg-dim">Esc 取消选择</div>}
        </>
      )}
    </div>
  );
}

function MenuItem({
  icon,
  label,
  onClick,
  disabled,
  danger,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`w-full px-3 py-1.5 flex items-center gap-2 text-left transition-colors ${
        disabled
          ? "text-fg-dim/40 cursor-not-allowed"
          : danger
          ? "text-red-300 hover:bg-red-950/60"
          : "text-fg-muted hover:bg-ink-800 hover:text-fg"
      }`}
    >
      <span className="w-3.5 flex items-center justify-center">{icon}</span>
      <span className="truncate">{label}</span>
    </button>
  );
}

function MenuSep() {
  return <div className="my-1 h-px bg-ink-800" />;
}

// ============ 查看器 ============
function ViewerModal({
  item,
  index,
  total,
  onPrev,
  onNext,
  onClose,
  onEdit,
  onVideoDoc,
  onDownload,
}: {
  item: LibraryItem;
  index: number;
  total: number;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  onEdit?: () => void;
  onVideoDoc?: () => void;
  onDownload: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        onPrev();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        onNext();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, onPrev, onNext]);

  return (
    <div className="fixed inset-0 z-[70] bg-ink-950/90 backdrop-blur-sm flex flex-col" onClick={onClose}>
      <div className="px-5 py-3 flex items-center gap-3 border-b border-ink-800" onClick={(e) => e.stopPropagation()}>
        <span className="text-xs text-fg truncate max-w-[40vw]">{item.name}</span>
        <span className="text-[10px] font-mono text-fg-dim">
          {item.width}×{item.height}
          {item.kind === "video" ? ` · ${item.fps ?? 0}fps · ${formatDuration(item.duration || 0)}` : ""}
        </span>
        <div className="flex-1" />
        <span className="text-[10px] text-fg-dim font-mono">
          {index + 1} / {total}
        </span>
        <button type="button" className="btn-ghost h-7 px-2 text-[11px]" onClick={onDownload}>
          <Download size={12} /> 下载
        </button>
        {onEdit && (
          <button type="button" className="btn-ghost h-7 px-2 text-[11px]" onClick={onEdit}>
            <Scissors size={12} /> 编辑
          </button>
        )}
        {onVideoDoc && (
          <button type="button" className="btn-primary h-7 px-2.5 text-[11px]" onClick={onVideoDoc}>
            <Film size={12} /> 视频转帧
          </button>
        )}
        <button type="button" className="text-fg-dim hover:text-fg p-1" onClick={onClose}>
          <X size={18} />
        </button>
      </div>
      <div className="flex-1 min-h-0 flex items-center justify-center p-6 relative" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          onClick={onPrev}
          disabled={index <= 0}
          className="absolute left-4 w-10 h-10 rounded-full bg-ink-900/80 border border-ink-700 flex items-center justify-center text-fg hover:bg-ink-800 disabled:opacity-25"
        >
          <ChevronLeft size={20} />
        </button>
        {item.kind === "video" ? (
          <video
            key={item.id}
            src={item.fileUrl}
            poster={item.thumbUrl}
            controls
            autoPlay
            className="max-w-full max-h-full rounded-lg bg-black shadow-2xl"
          />
        ) : (
          <img
            src={item.fileUrl}
            alt={item.name}
            className="max-w-full max-h-full object-contain rounded-lg checker-bg shadow-2xl"
          />
        )}
        <button
          type="button"
          onClick={onNext}
          disabled={index >= total - 1}
          className="absolute right-4 w-10 h-10 rounded-full bg-ink-900/80 border border-ink-700 flex items-center justify-center text-fg hover:bg-ink-800 disabled:opacity-25"
        >
          <ChevronRight size={20} />
        </button>
      </div>
      <div className="text-center pb-3 text-[10px] text-fg-dim">
        ← → 切换 · Esc 关闭 · 双击素材可快速打开
      </div>
    </div>
  );
}

// ============ 输入框弹窗 ============
function PromptDialog({
  title,
  label,
  initial,
  onOk,
  onCancel,
}: {
  title: string;
  label: string;
  initial: string;
  onOk: (v: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);
  const submit = () => {
    if (!value.trim()) return;
    onOk(value.trim());
  };
  return (
    <div className="fixed inset-0 z-[75] bg-ink-950/70 flex items-center justify-center p-6" onClick={onCancel}>
      <div className="panel w-full max-w-sm p-5" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-sm font-medium mb-3">{title}</h3>
        <label className="text-[11px] text-fg-dim">{label}</label>
        <input
          ref={inputRef}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") submit();
            if (e.key === "Escape") onCancel();
          }}
          className="input h-9 w-full mt-1.5 text-sm"
        />
        <div className="flex justify-end gap-2 mt-4">
          <button type="button" className="btn-ghost h-8 px-3 text-xs" onClick={onCancel}>
            取消
          </button>
          <button type="button" className="btn-primary h-8 px-4 text-xs" onClick={submit} disabled={!value.trim()}>
            确定
          </button>
        </div>
      </div>
    </div>
  );
}

// ============ 移动目标弹窗 ============
function MoveDialog({
  title,
  folders,
  excludeIds = [],
  onPick,
  onCancel,
}: {
  title: string;
  folders: FolderNode[];
  excludeIds?: number[];
  onPick: (folderId: number | null) => void;
  onCancel: () => void;
}) {
  const [target, setTarget] = useState<number | null>(null);
  const children = useMemo(() => {
    const map = new Map<number | null, FolderNode[]>();
    for (const f of folders) {
      if (excludeIds.includes(f.id)) continue;
      const arr = map.get(f.parent_id) || [];
      arr.push(f);
      map.set(f.parent_id, arr);
    }
    return map;
  }, [folders, excludeIds]);

  const render = (parent: number | null, depth: number): React.ReactNode =>
    (children.get(parent) || []).map((f) => (
      <React.Fragment key={f.id}>
        <button
          type="button"
          onClick={() => setTarget(f.id)}
          className={`w-full text-left px-3 py-1.5 rounded text-xs flex items-center gap-2 ${
            target === f.id ? "bg-accent/15 text-accent" : "text-fg-muted hover:bg-ink-800 hover:text-fg"
          }`}
          style={{ paddingLeft: 12 + depth * 16 }}
        >
          <Folder size={13} />
          <span className="truncate">{f.name}</span>
        </button>
        {render(f.id, depth + 1)}
      </React.Fragment>
    ));

  return (
    <div className="fixed inset-0 z-[75] bg-ink-950/70 flex items-center justify-center p-6" onClick={onCancel}>
      <div className="panel w-full max-w-md flex flex-col max-h-[75vh]" onClick={(e) => e.stopPropagation()}>
        <div className="px-4 py-3 border-b border-ink-700 flex items-center gap-2">
          <FolderInput size={14} className="text-accent" />
          <h3 className="text-sm font-medium">{title}</h3>
          <div className="flex-1" />
          <button type="button" className="text-fg-dim hover:text-fg" onClick={onCancel}>
            <X size={16} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-2">
          <button
            type="button"
            onClick={() => setTarget(null)}
            className={`w-full text-left px-3 py-1.5 rounded text-xs flex items-center gap-2 ${
              target === null ? "bg-accent/15 text-accent" : "text-fg-muted hover:bg-ink-800 hover:text-fg"
            }`}
          >
            <Folder size={13} />
            未分类（根目录）
          </button>
          {render(null, 0)}
          {folders.length === 0 && <div className="text-center py-8 text-[11px] text-fg-dim">还没有文件夹</div>}
        </div>
        <div className="px-4 py-3 border-t border-ink-700 flex justify-end gap-2">
          <button type="button" className="btn-ghost h-8 px-3 text-xs" onClick={onCancel}>
            取消
          </button>
          <button type="button" className="btn-primary h-8 px-4 text-xs" onClick={() => onPick(target)}>
            移动到这里
          </button>
        </div>
      </div>
    </div>
  );
}

function EmptyState({
  hasSearch,
  onUpload,
  onNewFolder,
}: {
  hasSearch: boolean;
  onUpload: () => void;
  onNewFolder: () => void;
}) {
  return (
    <div className="h-full flex flex-col items-center justify-center gap-3 text-fg-dim">
      <div className="w-14 h-14 rounded-2xl bg-ink-900 border border-ink-800 flex items-center justify-center">
        {hasSearch ? <Search size={22} /> : <ImageIcon size={22} />}
      </div>
      <div className="text-xs">{hasSearch ? "没有找到匹配的文件" : "这个文件夹还是空的"}</div>
      {!hasSearch && (
        <div className="flex items-center gap-2">
          <button type="button" className="btn-primary h-8 px-3 text-[11px]" onClick={onUpload}>
            <Upload size={12} /> 上传图片 / 视频
          </button>
          <button type="button" className="btn-ghost h-8 px-3 text-[11px]" onClick={onNewFolder}>
            <FolderPlus size={12} /> 新建文件夹
          </button>
        </div>
      )}
    </div>
  );
}

// ============ 小工具 ============
function formatBytes(n: number): string {
  if (!n) return "0 B";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function formatDuration(sec: number): string {
  if (!sec || !Number.isFinite(sec)) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}
