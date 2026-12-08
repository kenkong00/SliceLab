import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Download,
  Eye,
  EyeOff,
  Film,
  FolderOpen,
  Gauge,
  Image as ImageIcon,
  Info,
  Layers,
  Loader2,
  Lock,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  Scissors,
  Search,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  Unlock,
  Wand2,
  X,
} from "lucide-react";
import JSZip from "jszip";
import { saveAs } from "file-saver";
import ConfirmDialog from "../ConfirmDialog";
import {
  v2fApi,
  type MatteOptionsV2,
  type MatteStats,
  type PresetParams,
  type V2FDoc,
  type V2FDocDetail,
  type V2FFrame,
  type V2FPreset,
  type V2FPresetDetail,
} from "@/lib/v2fApi";
import { libraryApi, type LibraryItem } from "@/lib/libraryApi";

const DEFAULT_MATTE: MatteOptionsV2 = {
  engine: "basic",
  bgTolerance: 55,
  edgeSoftness: 1.2,
  shadowRemoval: 0,
  speckle: 0,
  keepLargest: false,
  erode: 1,
  feather: 0,
  whiteKill: 75,
  decontaminate: 100,
};

function defaultParams(doc: V2FDocDetail | null): PresetParams {
  const duration = doc?.duration || 6;
  const end = Math.min(duration, 2.4);
  return {
    start: 0,
    end,
    fps: 24,
    speed: 1,
    decodeMax: 768,
    cropMode: "union",
    outWidth: 0,
    outHeight: 0,
    padding: 12,
    fit: "contain",
    alignY: "bottom",
    matteEnabled: true,
    matte: { ...DEFAULT_MATTE },
  };
}

const fmtTime = (t: number) => {
  if (!Number.isFinite(t)) return "0:00.00";
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  const cs = Math.floor((t % 1) * 100);
  return `${m}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
};

const fmtBytes = (n: number) => {
  if (!n) return "0 B";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
};

interface Props {
  initialVideoId?: number;
  initialDocId?: number;
}

export default function Video2AnimView({ initialVideoId, initialDocId }: Props) {
  const [doc, setDoc] = useState<V2FDocDetail | null>(null);
  const [docName, setDocName] = useState("");
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [activePresetId, setActivePresetId] = useState<number | null>(null);
  const [preset, setPreset] = useState<V2FPresetDetail | null>(null);
  const [params, setParams] = useState<PresetParams | null>(null);
  const [frames, setFrames] = useState<V2FFrame[]>([]);
  const [loadingDoc, setLoadingDoc] = useState(false);
  const [loadingPreset, setLoadingPreset] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);

  // 帧选择
  const [selectedFrames, setSelectedFrames] = useState<Set<number>>(new Set());
  const anchorRef = useRef(-1);
  const [previewFrameId, setPreviewFrameId] = useState<number | null>(null);

  // 抠图预览
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewStats, setPreviewStats] = useState<MatteStats | null>(null);
  const [previewMs, setPreviewMs] = useState<number | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewBg, setPreviewBg] = useState<"checker" | "dark" | "white">("checker");
  const [previewStage, setPreviewStage] = useState<"basic" | "fast" | "quality" | null>(null);
  const [previewZoom, setPreviewZoom] = useState(1);
  const [previewPan, setPreviewPan] = useState({ x: 0, y: 0 });
  const previewDragRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const previewSeq = useRef(0);
  const previewUrlRef = useRef<string | null>(null);
  const previewElRef = useRef<HTMLDivElement | null>(null);
  const zoomRef = useRef(previewZoom);
  const panRef = useRef(previewPan);
  zoomRef.current = previewZoom;
  panRef.current = previewPan;

  // 参数面板分页：范围 / 抠图 / 输出分开，避免一屏信息过载
  const [panelTab, setPanelTab] = useState<"range" | "matte" | "output">("range");
  const [liveFrameBusy, setLiveFrameBusy] = useState(false);
  const liveSeq = useRef(0);
  const liveSigByFrame = useRef(new Map<number, string>());

  // 播放
  const [showSource, setShowSource] = useState(true);
  const [videoTime, setVideoTime] = useState(0);
  const [videoDuration, setVideoDuration] = useState(0);
  const [videoPlaying, setVideoPlaying] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [animIndex, setAnimIndex] = useState(0);
  const [animPlaying, setAnimPlaying] = useState(false);

  // 弹层
  const [docPickerOpen, setDocPickerOpen] = useState(false);
  const [videoPickerOpen, setVideoPickerOpen] = useState(false);
  const [imagePickerOpen, setImagePickerOpen] = useState(false);
  const [prompt, setPrompt] = useState<{
    title: string;
    label: string;
    initial: string;
    onOk: (v: string) => void | Promise<void>;
  } | null>(null);
  const [confirm, setConfirm] = useState<{
    title: string;
    message: string;
    danger?: boolean;
    onOk: () => void | Promise<void>;
  } | null>(null);
  const [presetMenu, setPresetMenu] = useState<{
    x: number;
    y: number;
    preset: V2FPreset;
  } | null>(null);
  const [frameMenu, setFrameMenu] = useState<{
    x: number;
    y: number;
    frames: V2FFrame[];
  } | null>(null);
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "err" } | null>(null);
  const toastTimer = useRef<number | null>(null);

  const showToast = useCallback((text: string, tone: "ok" | "err" = "ok") => {
    setToast({ text, tone });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3000);
  }, []);

  const activeSummary = useMemo(
    () => doc?.presets.find((p) => p.id === activePresetId) || null,
    [doc, activePresetId]
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setFrameMenu(null);
        setPresetMenu(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const includedFrames = useMemo(() => frames.filter((f) => f.included), [frames]);
  const selectedList = useMemo(
    () => frames.filter((f) => selectedFrames.has(f.id)),
    [frames, selectedFrames]
  );
  const dirty = useMemo(() => {
    if (!params || !preset) return false;
    return JSON.stringify(params) !== JSON.stringify(preset.params);
  }, [params, preset]);

  const matteDirty = useMemo(() => {
    if (!params || !preset) return false;
    return JSON.stringify(params.matte) !== JSON.stringify(preset.params.matte);
  }, [params, preset]);

  const rangeDirty = useMemo(() => {
    if (!params || !preset) return false;
    return (
      params.start !== preset.params.start ||
      params.end !== preset.params.end ||
      params.fps !== preset.params.fps ||
      params.decodeMax !== preset.params.decodeMax
    );
  }, [params, preset]);

  const outputDirty = useMemo(() => {
    if (!params || !preset) return false;
    return (
      params.cropMode !== preset.params.cropMode ||
      params.padding !== preset.params.padding ||
      params.outWidth !== preset.params.outWidth ||
      params.outHeight !== preset.params.outHeight ||
      params.fit !== preset.params.fit ||
      params.alignY !== preset.params.alignY
    );
  }, [params, preset]);

  const lockedCount = useMemo(() => frames.filter((f) => f.locked).length, [frames]);
  const lockTargetIds = selectedFrames.size
    ? [...selectedFrames]
    : previewFrameId
    ? [previewFrameId]
    : [];
  const lockActionIsUnlock =
    lockTargetIds.length > 0 &&
    lockTargetIds.every((id) => frames.find((f) => f.id === id)?.locked);
  const matteSignature = useMemo(
    () => (params ? `${JSON.stringify(params.matte)}|${params.matteEnabled !== false}` : ""),
    [params?.matte, params?.matteEnabled]
  );

  const resetPreviewUrl = useCallback(() => {
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    previewUrlRef.current = null;
    setPreviewUrl(null);
  }, []);

  // ---------------- 文档 ----------------
  const loadDoc = useCallback(
    async (id: number, opts: { silent?: boolean } = {}) => {
      if (!opts.silent) setLoadingDoc(true);
      try {
        const d = await v2fApi.getDoc(id);
        setDoc(d);
        setDocName(d.name);
        setSaveState("saved");
        localStorage.setItem("slicelab.v2f.lastDoc", String(d.id));
        setActivePresetId((prev) => {
          if (prev && d.presets.some((p) => p.id === prev)) return prev;
          return d.presets[0]?.id ?? null;
        });
        return d;
      } catch (e) {
        showToast(`打开文件失败：${(e as Error).message}`, "err");
        return null;
      } finally {
        if (!opts.silent) setLoadingDoc(false);
      }
    },
    [showToast]
  );

  const openDocById = useCallback(
    async (id: number) => {
      setPreset(null);
      setFrames([]);
      setSelectedFrames(new Set());
      resetPreviewUrl();
      await loadDoc(id);
    },
    [loadDoc, resetPreviewUrl]
  );

  const createDocFromVideo = useCallback(
    async (videoId: number, name?: string, preferExisting = true) => {
      setLoadingDoc(true);
      try {
        if (preferExisting) {
          const docs = await v2fApi.listDocs();
          const existing = docs.find((d) => d.videoId === videoId);
          if (existing) {
            await loadDoc(existing.id);
            showToast("已打开这个视频的现有转帧文件");
            return;
          }
        }
        const created = await v2fApi.createDoc(videoId, name);
        await loadDoc(created.doc.id);
        showToast("已新建「视频转帧」文件，并生成第一个预设");
      } catch (e) {
        showToast(`新建失败：${(e as Error).message}`, "err");
      } finally {
        setLoadingDoc(false);
      }
    },
    [loadDoc, showToast]
  );

  // 首次挂载 / 外部请求
  const handledTarget = useRef<string>("");
  useEffect(() => {
    const target = initialDocId ? `doc:${initialDocId}` : initialVideoId ? `video:${initialVideoId}` : "";
    if (target && handledTarget.current !== target) {
      handledTarget.current = target;
      if (initialDocId) void openDocById(initialDocId);
      else if (initialVideoId) void createDocFromVideo(initialVideoId);
      return;
    }
    if (handledTarget.current) return;
    handledTarget.current = "auto";
    const last = Number(localStorage.getItem("slicelab.v2f.lastDoc") || 0);
    if (last) {
      void loadDoc(last).catch(() => localStorage.removeItem("slicelab.v2f.lastDoc"));
    }
  }, [initialDocId, initialVideoId, openDocById, createDocFromVideo, loadDoc]);

  const saveDocName = async () => {
    if (!doc) return;
    const name = docName.trim();
    if (!name || name === doc.name) {
      setDocName(doc.name);
      return;
    }
    setSaveState("saving");
    try {
      await v2fApi.renameDoc(doc.id, name);
      setDoc((d) => (d ? { ...d, name } : d));
      setSaveState("saved");
      showToast("文件名已保存");
    } catch (e) {
      setDocName(doc.name);
      showToast(`改名失败：${(e as Error).message}`, "err");
    }
  };

  const closeDoc = () => {
    setDoc(null);
    setPreset(null);
    setFrames([]);
    setActivePresetId(null);
    resetPreviewUrl();
    localStorage.removeItem("slicelab.v2f.lastDoc");
  };

  // ---------------- 预设 ----------------
  const loadPreset = useCallback(
    async (id: number, opts: { keepParams?: boolean } = {}) => {
      setLoadingPreset(true);
      try {
        const p = await v2fApi.getPreset(id);
        setPreset(p);
        setFrames(p.frames);
        setSelectedFrames(new Set());
        anchorRef.current = -1;
        if (!opts.keepParams) {
          setParams(p.params);
          setPreviewZoom(1);
          setPreviewPan({ x: 0, y: 0 });
        }
        liveSigByFrame.current.clear();
        const first = p.frames.find((f) => f.included) || p.frames[0];
        setPreviewFrameId(first?.id ?? null);
        setAnimIndex(0);
      } catch (e) {
        showToast(`读取预设失败：${(e as Error).message}`, "err");
      } finally {
        setLoadingPreset(false);
      }
    },
    [showToast]
  );

  useEffect(() => {
    if (activePresetId) void loadPreset(activePresetId);
    else {
      setPreset(null);
      setFrames([]);
      setParams(null);
    }
  }, [activePresetId, loadPreset]);

  // 自动保存参数（防抖）
  const skipAutoSave = useRef(true);
  useEffect(() => {
    if (!preset || !params) return;
    if (skipAutoSave.current) {
      skipAutoSave.current = false;
      return;
    }
    const timer = setTimeout(async () => {
      // 范围类参数不自动写回：否则为了新建 B 预设而改范围时，会把现有 A 预设悄悄覆盖。
      // 只有点“应用范围并重新抽帧”才提交范围。
      if (rangeDirty) {
        setSaveState("idle");
        return;
      }
      setSaveState("saving");
      try {
        await v2fApi.updatePreset(preset.id, { params });
        setSaveState("saved");
      } catch {
        setSaveState("idle");
      }
    }, 650);
    return () => clearTimeout(timer);
  }, [params, preset?.id]);

  // 实时抠图预览：默认直接跑基础算法；只有主动选精细 v2 时才先基础后精细。
  useEffect(() => {
    if (!preset || !params) return;
    const seq = ++previewSeq.current;
    let stageToken = 0;
    const run = async (engine: "basic" | "fast" | "quality") => {
      const token = ++stageToken;
      setPreviewBusy(true);
      setPreviewStage(engine);
      setPreviewError(null);
      try {
        const res = await v2fApi.previewMatte(
          preset.id,
          { matte: { ...params.matte, engine }, matteEnabled: params.matteEnabled },
          previewFrameId ?? undefined,
          videoTime,
          "fit"
        );
        if (seq !== previewSeq.current || token !== stageToken) return;
        const url = URL.createObjectURL(res.blob);
        if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = url;
        setPreviewUrl(url);
        setPreviewStats(res.stats);
        setPreviewMs(res.ms);
      } catch (e) {
        if (seq === previewSeq.current && token === stageToken) {
          setPreviewError((e as Error).message);
        }
      } finally {
        if (seq === previewSeq.current && token === stageToken) setPreviewBusy(false);
      }
    };
    const quickEngine = params.matte.engine === "quality" ? "basic" : params.matte.engine;
    const fastTimer = setTimeout(() => void run(quickEngine), 25);
    const qualityTimer =
      params.matte.engine === "quality" && params.matteEnabled !== false
        ? setTimeout(() => void run("quality"), 520)
        : null;
    return () => {
      clearTimeout(fastTimer);
      if (qualityTimer) clearTimeout(qualityTimer);
    };
  }, [preset?.id, preset?.docId, params?.matte, params?.matteEnabled, previewFrameId]);

  // 原生 wheel 监听：React 的 onWheel 在根节点上是 passive，preventDefault 无效，
  // 滚轮会同时带动外层参数面板。这里显式 passive:false，并做以鼠标为锚点的缩放。
  const handlePreviewWheel = useCallback((e: WheelEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const el = previewElRef.current;
    if (!el) return;
    const oldZ = zoomRef.current;
    const factor = e.deltaY < 0 ? 1.14 : 1 / 1.14;
    const nextZ = Math.max(0.5, Math.min(8, oldZ * factor));
    if (Math.abs(nextZ - oldZ) < 0.001) return;
    const rect = el.getBoundingClientRect();
    const cx = e.clientX - rect.left - rect.width / 2;
    const cy = e.clientY - rect.top - rect.height / 2;
    const px = (cx - panRef.current.x) / oldZ;
    const py = (cy - panRef.current.y) / oldZ;
    setPreviewZoom(+nextZ.toFixed(2));
    setPreviewPan({
      x: Math.round(cx - px * nextZ),
      y: Math.round(cy - py * nextZ),
    });
  }, []);

  const attachPreviewWheel = useCallback(
    (el: HTMLDivElement | null) => {
      const prev = previewElRef.current;
      if (prev && prev !== el) prev.removeEventListener("wheel", handlePreviewWheel);
      previewElRef.current = el;
      if (el) el.addEventListener("wheel", handlePreviewWheel, { passive: false });
    },
    [handlePreviewWheel]
  );

  // 选中帧 + 调抠图参数：只重算这一帧，帧列表缩略图和上方动画预览立刻更新。
  // 不写回 preset 参数（参数仍由防抖自动保存），所以用 liveSig 防止重复触发。
  useEffect(() => {
    if (!preset || !params || !previewFrameId) return;
    if (preset.status === "running" || preset.status === "queued") return;
    const prevSig = liveSigByFrame.current.get(previewFrameId);
    if (!matteDirty) {
      // 参数已撤回与预设一致：如果这帧之前被实时改过，重新按预设基线还原
      if (prevSig === undefined || prevSig === matteSignature) return;
    } else if (prevSig === matteSignature) {
      return;
    }
    const frame = frames.find((f) => f.id === previewFrameId);
    if (!frame || frame.edited) return;
    const timer = setTimeout(async () => {
      const seq = ++liveSeq.current;
      setLiveFrameBusy(true);
      try {
        const res = await v2fApi.renderFrame(preset.id, frame.id, {
          matte: params.matte,
          matteEnabled: params.matteEnabled,
        });
        if (seq !== liveSeq.current) return;
        liveSigByFrame.current.set(frame.id, matteSignature);
        setFrames((prev) => prev.map((f) => (f.id === res.frame.id ? res.frame : f)));
      } catch (e) {
        if (seq === liveSeq.current) showToast(`当前帧同步失败：${(e as Error).message}`, "err");
      } finally {
        if (seq === liveSeq.current) setLiveFrameBusy(false);
      }
    }, 380);
    return () => clearTimeout(timer);
  }, [matteSignature, previewFrameId, preset?.id, preset?.status, matteDirty, showToast]);

  const patchParams = (patch: Partial<PresetParams>) => {
    setParams((p) => (p ? { ...p, ...patch } : p));
  };
  const patchMatte = (patch: Partial<MatteOptionsV2>) => {
    setParams((p) => (p ? { ...p, matte: { ...p.matte, ...patch } } : p));
  };

  const applyAll = async (reuseRawOverride?: boolean) => {
    if (!preset || !params) return;
    if (params.end <= params.start) {
      showToast("结束帧需要大于起始帧", "err");
      return;
    }
    const reuseRaw =
      reuseRawOverride ??
      (params.start === preset.params.start &&
        params.end === preset.params.end &&
        params.fps === preset.params.fps &&
        params.decodeMax === preset.params.decodeMax);
    const skipLocked = !rangeDirty && lockedCount > 0;
    if (rangeDirty && lockedCount > 0) {
      setConfirm({
        title: "重新抽帧会重建全部帧",
        message: `当前有 ${lockedCount} 个锁定帧。改变抽帧范围/帧率后会按新范围重新生成，锁定状态也会随新帧重建，无法再保留旧画面。`,
        danger: false,
        onOk: () => doApplyAll(reuseRaw, false),
      });
      return;
    }
    await doApplyAll(reuseRaw, skipLocked);
  };

  const doApplyAll = async (reuseRaw: boolean, skipLocked: boolean) => {
    if (!preset || !params) return;
    setActionBusy(true);
    try {
      await v2fApi.updatePreset(preset.id, {
        params,
        regenerate: true,
        reuseRaw,
        skipLocked,
      });
      skipAutoSave.current = true;
      setPreset((p) => (p ? { ...p, params } : p));
      setSaveState("saved");
      const skipped = skipLocked && lockedCount > 0 ? `，跳过 ${lockedCount} 个锁定帧` : "";
      showToast(
        (reuseRaw ? `正在按新抠图参数重算全部帧${skipped}…` : "正在按新范围重新抽帧…")
      );
      await refreshDocSilent();
      await loadPreset(preset.id, { keepParams: true });
      // PUT 返回时后台任务可能刚排队，先让 UI 进入 running，轮询才会接上进度
      setPreset((p) =>
        p ? { ...p, status: "running", progress: 0, statusText: reuseRaw ? "准备重算…" : "准备重新抽帧…" } : p
      );
      setDoc((d) =>
        d
          ? {
              ...d,
              presets: d.presets.map((p) =>
                p.id === preset.id
                  ? { ...p, status: "running", progress: 0, statusText: reuseRaw ? "准备重算…" : "准备重新抽帧…" }
                  : p
              ),
            }
          : d
      );
    } catch (e) {
      showToast(`应用失败：${(e as Error).message}`, "err");
    } finally {
      setActionBusy(false);
    }
  };

  const refreshDocSilent = useCallback(async (): Promise<V2FDocDetail | null> => {
    if (!doc) return null;
    try {
      const d = await v2fApi.getDoc(doc.id);
      setDoc(d);
      return d;
    } catch {
      return null;
    }
  }, [doc?.id]);

  // 轮询进度
  const running =
    !!doc?.presets.some((p) => p.status === "running" || p.status === "queued") ||
    preset?.status === "running" ||
    preset?.status === "queued";
  useEffect(() => {
    if (!running || !doc) return;
    const timer = setInterval(async () => {
      try {
        const d = await v2fApi.getDoc(doc.id);
        setDoc(d);
        if (activePresetId) {
          const p = await v2fApi.getPreset(activePresetId);
          setPreset(p);
          setFrames(p.frames);
          if (p.status !== "running" && p.status !== "queued") {
            const first = p.frames.find((f) => f.included) || p.frames[0];
            setPreviewFrameId((prev) => (prev && p.frames.some((f) => f.id === prev) ? prev : first?.id ?? null));
          }
        }
      } catch {
        // ignore
      }
    }, 1200);
    return () => clearInterval(timer);
  }, [running, doc?.id, activePresetId]);

  const createPreset = () => {
    if (!doc || !params) return;
    setPrompt({
      title: "新建抽帧预设",
      label: "预设名称（例如：A 抽帧 1–10）",
      initial: `预设 ${doc.presets.length + 1}`,
      onOk: async (name) => {
        const p = await v2fApi.createPreset(doc.id, name, params, true);
        await refreshDocSilent();
        setActivePresetId(p.id);
        showToast(`已新建预设「${name}」，正在抽帧`);
      },
    });
  };

  const renamePreset = (p: V2FPreset) => {
    setPrompt({
      title: "重命名预设",
      label: "预设名称",
      initial: p.name,
      onOk: async (name) => {
        await v2fApi.updatePreset(p.id, { name });
        await refreshDocSilent();
        showToast("预设已改名");
      },
    });
  };

  const duplicatePreset = async (p: V2FPreset) => {
    try {
      const created = await v2fApi.duplicatePreset(p.id);
      await refreshDocSilent();
      setActivePresetId(created.id);
      showToast(`已复制为「${created.name}」`);
    } catch (e) {
      showToast(`复制失败：${(e as Error).message}`, "err");
    }
  };

  const deletePreset = (p: V2FPreset) => {
    setConfirm({
      title: `删除预设「${p.name}」？`,
      message: "这个预设的所有抽帧记录会一起删除，不影响其他预设。",
      danger: true,
      onOk: async () => {
        await v2fApi.deletePreset(p.id);
        const d = await refreshDocSilent();
        setActivePresetId((prev) => (prev === p.id ? d?.presets[0]?.id ?? null : prev));
        showToast("预设已删除");
      },
    });
  };

  const regeneratePreset = async (p: V2FPreset, reuseRaw: boolean) => {
    try {
      await v2fApi.updatePreset(p.id, { regenerate: true, reuseRaw, skipLocked: reuseRaw });
      showToast(reuseRaw ? "正在用当前参数重算帧…" : "正在重新抽帧…");
      await refreshDocSilent();
      if (p.id === activePresetId) await loadPreset(p.id, { keepParams: true });
    } catch (e) {
      showToast(`重抽失败：${(e as Error).message}`, "err");
    }
  };

  // ---------------- 帧操作 ----------------
  const frameAction = async (
    action:
      | "include"
      | "exclude"
      | "toggle"
      | "keepOnly"
      | "invert"
      | "all"
      | "delete"
      | "restore"
      | "lock"
      | "unlock"
      | "toggleLock",
    ids?: number[]
  ) => {
    if (!preset) return;
    const target = ids?.length ? ids : selectedFrames.size ? [...selectedFrames] : frames.map((f) => f.id);
    if (!target.length) {
      showToast("请先选择帧", "err");
      return;
    }
    setActionBusy(true);
    try {
      const p = await v2fApi.framesAction(preset.id, action, target);
      setPreset(p);
      setFrames(p.frames);
      if (action !== "lock" && action !== "unlock" && action !== "toggleLock") {
        setSelectedFrames(new Set());
      }
      const first = p.frames.find((f) => f.included) || p.frames[0];
      setPreviewFrameId((prev) => (prev && p.frames.some((f) => f.id === prev) ? prev : first?.id ?? null));
      const labels: Record<string, string> = {
        include: "已启用",
        exclude: "已剔除",
        toggle: "已切换",
        keepOnly: "已仅保留所选",
        invert: "已反选",
        all: "已全选",
        delete: "已删除",
        restore: "已恢复原帧",
        lock: "已锁定",
        unlock: "已解锁",
        toggleLock: "已切换锁定",
      };
      showToast(`${labels[action]} ${target.length} 帧`);
    } catch (e) {
      showToast(`操作失败：${(e as Error).message}`, "err");
    } finally {
      setActionBusy(false);
    }
  };

  const toggleLockSelected = () => {
    const target = selectedFrames.size
      ? [...selectedFrames]
      : previewFrameId
      ? [previewFrameId]
      : [];
    if (!target.length) {
      showToast("请先选择帧", "err");
      return;
    }
    const allLocked = target.every((id) => frames.find((f) => f.id === id)?.locked);
    void frameAction(allLocked ? "unlock" : "lock", target);
  };

  const replaceFrames = async (imageId: number) => {
    if (!preset) return;
    const ids = selectedFrames.size ? [...selectedFrames] : previewFrameId ? [previewFrameId] : [];
    if (!ids.length) {
      showToast("请先选择要替换的帧", "err");
      return;
    }
    setActionBusy(true);
    try {
      const p = await v2fApi.framesAction(preset.id, "replace", ids, imageId);
      setPreset(p);
      setFrames(p.frames);
      setImagePickerOpen(false);
      showToast(`已用素材图片替换 ${ids.length} 帧`);
    } catch (e) {
      showToast(`替换失败：${(e as Error).message}`, "err");
    } finally {
      setActionBusy(false);
    }
  };

  const exportSelectedFrames = async () => {
    const list = selectedFrames.size ? selectedList : includedFrames;
    if (!list.length) {
      showToast("没有可导出的帧", "err");
      return;
    }
    try {
      const zip = new JSZip();
      await Promise.all(
        list.map(async (f) => {
          const res = await fetch(f.url);
          const blob = await res.blob();
          zip.file(`frame_${String(f.idx + 1).padStart(4, "0")}.png`, blob);
        })
      );
      const blob = await zip.generateAsync({ type: "blob" });
      saveAs(blob, `${preset?.name || "frames"}_${list.length}帧.zip`);
      showToast(`已导出 ${list.length} 帧`);
    } catch (e) {
      showToast(`导出失败：${(e as Error).message}`, "err");
    }
  };

  const selectFrame = (e: React.MouseEvent, index: number) => {
    const f = frames[index];
    if (!f) return;
    const isCtrl = e.ctrlKey || e.metaKey;
    if (e.shiftKey && anchorRef.current >= 0) {
      const a = Math.min(anchorRef.current, index);
      const b = Math.max(anchorRef.current, index);
      const range = frames.slice(a, b + 1).map((x) => x.id);
      setSelectedFrames((prev) => {
        if (!isCtrl) return new Set(range);
        const next = new Set(prev);
        range.forEach((id) => next.add(id));
        return next;
      });
    } else if (isCtrl) {
      setSelectedFrames((prev) => {
        const next = new Set(prev);
        if (next.has(f.id)) next.delete(f.id);
        else next.add(f.id);
        return next;
      });
      anchorRef.current = index;
    } else {
      setSelectedFrames(new Set([f.id]));
      anchorRef.current = index;
    }
    setPreviewFrameId(f.id);
    setAnimPlaying(false);
    const incIdx = includedFrames.findIndex((x) => x.id === f.id);
    setAnimIndex(incIdx >= 0 ? incIdx : 0);
    // 从帧列表点选时自动切到「帧动画」，保证上方预览立刻显示这一帧
    setShowSource(false);
  };

  const openFrameMenu = (e: React.MouseEvent, f: V2FFrame, index: number) => {
    e.preventDefault();
    e.stopPropagation();
    let list: V2FFrame[];
    if (!selectedFrames.has(f.id)) {
      setSelectedFrames(new Set([f.id]));
      anchorRef.current = index;
      setPreviewFrameId(f.id);
      setShowSource(false);
      list = [f];
    } else {
      list = frames.filter((x) => selectedFrames.has(x.id));
    }
    setFrameMenu({ x: e.clientX, y: e.clientY, frames: list });
  };

  // 播放
  useEffect(() => {
    if (!animPlaying || includedFrames.length < 2) return;
    const fps = preset?.params.fps || 12;
    const timer = setInterval(() => {
      setAnimIndex((i) => (i + 1) % includedFrames.length);
    }, Math.max(40, 1000 / fps));
    return () => clearInterval(timer);
  }, [animPlaying, includedFrames.length, preset?.params.fps]);

  const seekVideo = (t: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = Math.max(0, Math.min(v.duration || 0, t));
    setVideoTime(v.currentTime);
  };

  const toggleVideo = async () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      await v.play();
      setVideoPlaying(true);
    } else {
      v.pause();
      setVideoPlaying(false);
    }
  };

  const stepVideo = (dir: number) => {
    const fps = doc?.fps || 24;
    seekVideo((videoRef.current?.currentTime || 0) + dir / fps);
  };

  // 文件选择
  const handlePickVideo = async (video: LibraryItem) => {
    setVideoPickerOpen(false);
    await createDocFromVideo(video.id, undefined, false);
  };

  // ---------------- 渲染 ----------------
  const currentAnimFrame = includedFrames[Math.min(animIndex, Math.max(0, includedFrames.length - 1))];
  const videoFps = doc?.fps || 24;
  const maxFrame = Math.max(
    1,
    Math.floor((doc?.duration || 0) * (params?.fps || 24)) + 1
  );
  const frameFrom = params ? Math.max(1, Math.round(params.start * params.fps) + 1) : 1;
  const frameTo = params ? Math.max(frameFrom, Math.round(params.end * params.fps)) : 1;

  return (
    <div className="h-full flex flex-col bg-ink-950 text-fg overflow-hidden">
      {/* 顶栏 */}
      <div className="h-11 shrink-0 px-3 flex items-center gap-2 border-b border-ink-800 bg-ink-950/95">
        <Film size={15} className="text-accent" />
        <span className="text-xs font-medium">视频转帧</span>
        <span className="text-[9px] text-fg-dim border border-ink-700 rounded px-1 py-px">.v2f</span>
        {doc ? (
          <>
            <div className="w-px h-4 bg-ink-800 mx-1" />
            <input
              value={docName}
              onChange={(e) => setDocName(e.target.value)}
              onBlur={() => void saveDocName()}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                if (e.key === "Escape") setDocName(doc.name);
              }}
              className="bg-transparent border border-transparent hover:border-ink-700 focus:border-accent rounded px-2 py-1 text-xs w-[260px] outline-none"
              title="文件名称（可自定义）"
            />
            <span className="text-[9px] text-fg-dim flex items-center gap-1">
              {saveState === "saving" ? (
                <>
                  <Loader2 size={9} className="animate-spin-slow" /> 保存中
                </>
              ) : rangeDirty ? (
                <>
                  <Clock size={9} /> 范围待应用
                </>
              ) : (
                <>
                  <Save size={9} /> 自动保存
                </>
              )}
            </span>
          </>
        ) : (
          <span className="text-[10px] text-fg-dim ml-2">未打开文件</span>
        )}
        <div className="flex-1" />
        {doc && (
          <button
            type="button"
            className="btn-ghost h-7 px-2 text-[11px]"
            onClick={() => saveAs(v2fApi.docFileUrl(doc.id), `${doc.name}.v2f`)}
            title="下载 .v2f 文件到本地"
          >
            <Download size={12} /> 导出 .v2f
          </button>
        )}
        <button type="button" className="btn-ghost h-7 px-2 text-[11px]" onClick={() => setDocPickerOpen(true)}>
          <FolderOpen size={12} /> 打开
        </button>
        <button type="button" className="btn-primary h-7 px-2.5 text-[11px]" onClick={() => setVideoPickerOpen(true)}>
          <Plus size={12} /> 新建
        </button>
        {doc && (
          <button type="button" className="btn-ghost h-7 px-2 text-[11px] text-fg-dim" onClick={closeDoc} title="关闭当前文件">
            <X size={12} />
          </button>
        )}
      </div>

      {!doc ? (
        <Welcome
          loading={loadingDoc}
          onOpen={() => setDocPickerOpen(true)}
          onNew={() => setVideoPickerOpen(true)}
        />
      ) : (
        <div className="flex-1 min-h-0 flex">
          {/* 左：文档 / 预设 */}
          <aside className="w-[236px] shrink-0 border-r border-ink-800 flex flex-col min-h-0 bg-ink-950/70">
            <div className="p-2.5 border-b border-ink-800">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[10px] text-fg-dim flex items-center gap-1">
                  <Film size={10} /> 文件视频
                </span>
                <span className="text-[9px] font-mono text-fg-dim">1 个视频</span>
              </div>
              <div className="flex gap-2">
                <div className="w-14 h-14 rounded-md overflow-hidden bg-ink-900 border border-ink-800 shrink-0">
                  <img src={doc.posterUrl} alt="" className="w-full h-full object-cover" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] truncate" title={doc.videoName}>
                    {doc.videoName}
                  </div>
                  <div className="text-[9px] text-fg-dim font-mono mt-1">
                    {doc.width}×{doc.height}
                    <br />
                    {videoFps}fps · {fmtTime(doc.duration || 0)}
                  </div>
                </div>
              </div>
            </div>

            <div className="px-2.5 py-2 border-b border-ink-800 flex items-center gap-2">
              <Layers size={12} className="text-accent" />
              <span className="text-[11px] font-medium">任务预设</span>
              <span className="text-[9px] font-mono text-fg-dim">{doc.presets.length}</span>
              <div className="flex-1" />
              <button
                type="button"
                className="p-1 rounded hover:bg-ink-800 text-fg-dim hover:text-fg"
                title="新建预设"
                onClick={createPreset}
              >
                <Plus size={14} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto py-1">
              {doc.presets.map((p) => (
                <PresetRow
                  key={p.id}
                  preset={p}
                  active={p.id === activePresetId}
                  onClick={() => setActivePresetId(p.id)}
                  onDoubleClick={() => renamePreset(p)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setPresetMenu({ x: e.clientX, y: e.clientY, preset: p });
                  }}
                />
              ))}
              {doc.presets.length === 0 && (
                <div className="text-center text-[10px] text-fg-dim py-8 leading-relaxed">
                  还没有预设
                  <br />
                  点 + 新建一套抽帧
                </div>
              )}
              <button
                type="button"
                onClick={createPreset}
                className="mx-2 mt-2 w-[calc(100%-16px)] py-1.5 rounded border border-dashed border-ink-700 text-[10px] text-fg-dim hover:text-fg hover:border-ink-600 flex items-center justify-center gap-1"
              >
                <Plus size={11} /> 新建抽帧预设
              </button>
            </div>

            <div className="p-2.5 border-t border-ink-800 text-[9px] text-fg-dim leading-relaxed">
              每个预设独立保存自己的帧段与参数。
              <br />
              A(1–10) 与 B(5–20) 可并存，互不覆盖。
            </div>
          </aside>

          {/* 中：参数 */}
          <section
            className="shrink-0 border-r border-ink-800 flex flex-col min-h-0 bg-ink-950/40"
            style={{ width: "clamp(360px, 27vw, 470px)" }}
          >
            {!preset || !params ? (
              <div className="flex-1 flex items-center justify-center text-fg-dim">
                {loadingPreset ? <Loader2 size={20} className="animate-spin-slow" /> : <span className="text-xs">选择或新建一个预设</span>}
              </div>
            ) : (
              <>
                <div className="px-3 py-2 border-b border-ink-800 flex items-center gap-2">
                  <Settings2 size={13} className="text-accent" />
                  <span className="text-[11px] font-medium truncate">{preset.name}</span>
                  <div className="flex-1" />
                  <span className="text-[9px] font-mono text-fg-dim">
                    {preset.keptCount}/{preset.frameCount} 帧
                  </span>
                </div>

                <div className="px-2 py-1.5 border-b border-ink-800 flex items-center gap-1 bg-ink-950/60">
                  <PanelTab
                    active={panelTab === "range"}
                    onClick={() => setPanelTab("range")}
                    icon={<Scissors size={11} />}
                    label="抽帧范围"
                    dirty={rangeDirty}
                  />
                  <PanelTab
                    active={panelTab === "matte"}
                    onClick={() => setPanelTab("matte")}
                    icon={<Wand2 size={11} />}
                    label="抠图"
                    dirty={matteDirty}
                  />
                  <PanelTab
                    active={panelTab === "output"}
                    onClick={() => setPanelTab("output")}
                    icon={<Gauge size={11} />}
                    label="输出"
                    dirty={outputDirty}
                  />
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto custom-scroll px-3 py-3 space-y-4">
                  {panelTab === "range" && (
                  <>
                  {/* 抽帧范围 */}
                  <Section title="抽帧范围" icon={<Scissors size={11} />}>
                    <div className="grid grid-cols-2 gap-2">
                      <NumField
                        label="开始（秒）"
                        value={params.start}
                        min={0}
                        max={Math.max(0, (doc.duration || 1) - 0.05)}
                        step={0.05}
                        onChange={(v) => patchParams({ start: Math.min(v, params.end - 0.02) })}
                      />
                      <NumField
                        label="结束（秒）"
                        value={params.end}
                        min={0.05}
                        max={doc.duration || 10}
                        step={0.05}
                        onChange={(v) => patchParams({ end: Math.max(v, params.start + 0.02) })}
                      />
                    </div>
                    <SliderField
                      label="抽帧帧率"
                      value={params.fps}
                      min={1}
                      max={60}
                      step={1}
                      unit="fps"
                      onChange={(v) => patchParams({ fps: v })}
                      hint="从视频里每秒取几张。动画常用 12–24。"
                    />
                    <div className="grid grid-cols-2 gap-2 mt-1">
                      <NumField
                        label="起始帧"
                        value={frameFrom}
                        min={1}
                        max={maxFrame}
                        step={1}
                        onChange={(v) => {
                          const f = Math.max(1, Math.min(maxFrame, Math.round(v)));
                          patchParams({ start: (f - 1) / params.fps });
                        }}
                      />
                      <NumField
                        label="结束帧"
                        value={frameTo}
                        min={1}
                        max={maxFrame}
                        step={1}
                        onChange={(v) => {
                          const f = Math.max(1, Math.min(maxFrame, Math.round(v)));
                          patchParams({ end: f / params.fps });
                        }}
                      />
                    </div>
                    {frameTo <= frameFrom && (
                      <div className="text-[9px] text-red-300">结束帧需要大于起始帧</div>
                    )}
                    <div className="flex items-center justify-between text-[10px] text-fg-dim">
                      <span>帧号按当前 {params.fps}fps 换算</span>
                      <span>共 {maxFrame} 帧</span>
                    </div>
                    <div className="flex items-center justify-between text-[10px] text-fg-dim">
                      <span>
                        预计 {Math.max(1, Math.round((params.end - params.start) * params.fps))} 帧
                      </span>
                      <button
                        type="button"
                        className="text-accent hover:underline"
                        onClick={() =>
                          patchParams({
                            start: 0,
                            end: Math.min(doc.duration || 1, 3),
                            fps: 24,
                          })
                        }
                      >
                        取前 3 秒
                      </button>
                    </div>
                    <label className="flex items-center justify-between text-[10px] text-fg-dim">
                      <span>解码上限</span>
                      <select
                        value={params.decodeMax}
                        onChange={(e) => patchParams({ decodeMax: Number(e.target.value) })}
                        className="bg-ink-900 border border-ink-700 rounded px-1.5 py-1 text-[10px] text-fg"
                      >
                        <option value={512}>512 px（快）</option>
                        <option value={768}>768 px</option>
                        <option value={1024}>1024 px</option>
                        <option value={1280}>1280 px（精）</option>
                      </select>
                    </label>
                  </Section>
                  </>
                  )}

                  {panelTab === "matte" && (
                  <>
                  {/* 抠图实时预览 */}
                  <Section
                    title="抠图去背景"
                    icon={<Wand2 size={11} />}
                    right={
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          className="text-[9px] text-accent hover:underline flex items-center gap-1"
                          onClick={() =>
                            patchParams({
                              matte: {
                                ...params.matte,
                                whiteKill: 85,
                                decontaminate: 100,
                                erode: Math.max(1, params.matte.erode),
                                feather: 0,
                              },
                            })
                          }
                          title="一键去白边：白边清除 85、颜色反污染 100、向内收 1px"
                        >
                          <Wand2 size={9} /> 强去白边
                        </button>
                        <button
                          type="button"
                          className="text-[9px] text-fg-dim hover:text-fg flex items-center gap-1"
                          onClick={() => {
                            patchParams({ matte: { ...DEFAULT_MATTE }, matteEnabled: true });
                            setPreviewBg("checker");
                            setPreviewZoom(1);
                            setPreviewPan({ x: 0, y: 0 });
                          }}
                          title="恢复推荐参数：基础算法、背景容差 55、白边清除 75、边缘收缩 1px"
                        >
                          <RefreshCw size={9} /> 恢复推荐
                        </button>
                      </div>
                    }
                  >
                    <div className="flex items-center gap-1 text-[9px] text-fg-dim">
                      <span className="text-fg-dim/70">预览</span>
                      <button
                        type="button"
                        className="btn-ghost h-5 px-1.5 text-[9px]"
                        onClick={() => {
                          setPreviewZoom(1);
                          setPreviewPan({ x: 0, y: 0 });
                        }}
                      >
                        适应
                      </button>
                      <button
                        type="button"
                        className="btn-ghost h-5 w-5 px-0 text-[10px] justify-center"
                        onClick={() =>
                          setPreviewZoom((z) => {
                            const next = Math.max(0.5, +(z - 0.25).toFixed(2));
                            if (next <= 1) setPreviewPan({ x: 0, y: 0 });
                            return next;
                          })
                        }
                      >
                        −
                      </button>
                      <span className="font-mono w-8 text-center">{Math.round(previewZoom * 100)}%</span>
                      <button
                        type="button"
                        className="btn-ghost h-5 w-5 px-0 text-[10px] justify-center"
                        onClick={() => setPreviewZoom((z) => Math.min(8, +(z + 0.25).toFixed(2)))}
                      >
                        +
                      </button>
                      <span className="ml-1 text-fg-dim/60">滚轮缩放 · 拖动平移</span>
                      <div className="flex-1" />
                      {liveFrameBusy && (
                        <span className="text-amber-300 flex items-center gap-1">
                          <Loader2 size={9} className="animate-spin-slow" /> 同步当前帧
                        </span>
                      )}
                      <span className={previewStage === "quality" ? "text-sky-300" : "text-emerald-300"}>
                        {params.matteEnabled === false
                          ? "未抠图"
                          : previewBusy
                          ? previewStage === "quality"
                            ? "精细确认中"
                            : previewStage === "fast"
                            ? "快速出图中"
                            : "基础出图中"
                          : previewStage === "quality"
                          ? "精细结果"
                          : previewStage === "fast"
                          ? "快速预览"
                          : previewStage === "basic"
                          ? "基础结果"
                          : ""}
                      </span>
                    </div>
                    <div className="rounded-lg overflow-hidden border border-ink-700 bg-ink-900 relative">
                      <div
                        ref={attachPreviewWheel}
                        className={`h-[clamp(230px,30vh,320px)] overflow-hidden flex items-center justify-center overscroll-contain touch-none ${previewBg} ${
                          previewZoom > 1 ? "cursor-grab active:cursor-grabbing" : ""
                        }`}
                        title="滚轮缩放（以鼠标位置为中心），拖动平移，双击复位"
                        onPointerDown={(e) => {
                          if (previewZoom <= 1) return;
                          e.currentTarget.setPointerCapture(e.pointerId);
                          previewDragRef.current = {
                            x: e.clientX,
                            y: e.clientY,
                            panX: previewPan.x,
                            panY: previewPan.y,
                          };
                        }}
                        onPointerMove={(e) => {
                          const d = previewDragRef.current;
                          if (!d) return;
                          setPreviewPan({ x: d.panX + e.clientX - d.x, y: d.panY + e.clientY - d.y });
                        }}
                        onPointerUp={() => {
                          previewDragRef.current = null;
                        }}
                        onPointerCancel={() => {
                          previewDragRef.current = null;
                        }}
                        onDoubleClick={() => {
                          setPreviewZoom(1);
                          setPreviewPan({ x: 0, y: 0 });
                        }}
                      >
                        {previewUrl ? (
                          <img
                            src={previewUrl}
                            alt="抠图预览"
                            draggable={false}
                            className="max-w-full max-h-full object-contain select-none"
                            style={{
                              transform: `translate(${previewPan.x}px, ${previewPan.y}px) scale(${previewZoom})`,
                              transition: previewDragRef.current ? "none" : "transform 80ms linear",
                            }}
                          />
                        ) : (
                          <div className="text-[10px] text-fg-dim flex flex-col items-center gap-1">
                            {previewBusy ? <Loader2 size={16} className="animate-spin-slow" /> : <ImageIcon size={16} />}
                            {previewError ? "预览失败" : previewBusy ? "计算中…" : "等待预览"}
                          </div>
                        )}
                      </div>
                      {previewBusy && previewUrl && (
                        <div className="absolute top-2 right-2 px-1.5 py-0.5 rounded bg-ink-950/80 text-[9px] text-accent flex items-center gap-1">
                          <Loader2 size={9} className="animate-spin-slow" /> 更新中
                        </div>
                      )}
                      {params.matteEnabled === false && (
                        <div className="absolute top-2 left-2 right-2 px-2 py-1 rounded bg-amber-500/15 border border-amber-400/40 text-[9px] text-amber-200">
                          当前未启用抠图：预览和输出都会保留原背景
                        </div>
                      )}
                      <div className="absolute bottom-1.5 left-1.5 flex items-center gap-1">
                        <span className="text-[8px] text-fg-dim px-1">预览底色</span>
                        {(["checker", "dark", "white"] as const).map((bg) => (
                          <button
                            key={bg}
                            type="button"
                            onClick={() => setPreviewBg(bg)}
                            className={`w-4 h-4 rounded border ${
                              bg === "checker"
                                ? "checker-bg border-ink-500"
                                : bg === "dark"
                                ? "bg-[#181a20] border-ink-500"
                                : "bg-white border-ink-500"
                            } ${previewBg === bg ? "ring-1 ring-accent" : ""}`}
                            title={bg === "checker" ? "透明棋盘格" : bg === "dark" ? "深色背景查白边" : "白底"}
                          />
                        ))}
                      </div>
                      {previewStats && (
                        <div className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-ink-950/85 text-[8px] font-mono text-fg-dim flex items-center gap-1.5">
                          <span>背景 {Math.round(previewStats.bgRatio * 100)}%</span>
                          <span>软边 {previewStats.edgePixels}</span>
                          <span className={previewStats.whitePixels > 40 ? "text-red-300" : "text-emerald-300"}>
                            白边残留 {previewStats.whitePixels}
                          </span>
                          <span>{previewMs ?? 0}ms</span>
                        </div>
                      )}
                    </div>
                    <div className="text-[9px] text-fg-dim leading-relaxed">
                      预览底色只影响查看，不会写进输出。滚轮缩放、按住拖动；双击复位。基础算法直接出结果；选精细 v2 时才先出基础版再覆盖。
                    </div>

                    <div className="flex items-center gap-2 text-[9px] text-fg-dim">
                      <span>抠图算法</span>
                      <div className="flex items-center bg-ink-900 border border-ink-700 rounded p-0.5">
                        {(["basic", "quality"] as const).map((engine) => (
                          <button
                            key={engine}
                            type="button"
                            onClick={() => patchMatte({ engine })}
                            className={`px-1.5 py-0.5 rounded ${
                              params.matte.engine === engine
                                ? "bg-accent text-ink-950 font-medium"
                                : "hover:text-fg"
                            }`}
                          >
                            {engine === "basic" ? "基础（推荐）" : "精细 v2（实验）"}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="text-[9px] text-fg-dim/80 leading-relaxed">
                      {params.matte.engine === "basic"
                        ? "基础：颜色阈值 + 连通去背景 + 白边清理，不删分离的手/脚，调起来简单。"
                        : "精细 v2：颜色线 + 引导滤波，边缘更细，但细肢体可能被误判成背景。"}
                    </div>

                    <SliderField
                      label="背景容差"
                      value={params.matte.bgTolerance}
                      min={4}
                      max={80}
                      step={1}
                      onChange={(v) => patchMatte({ bgTolerance: v })}
                      hint="默认 55。背景没去干净就加 2–3；手脚边缘开始变少就往下减。基础算法不删分离部件。"
                    />
                    <SliderField
                      label="白边清除"
                      value={params.matte.whiteKill}
                      min={0}
                      max={100}
                      step={1}
                      onChange={(v) => patchMatte({ whiteKill: v })}
                      hint="只处理贴着背景的一圈白边。75 左右通常够；不要为了白边把角色白色衣服也削掉。"
                    />
                    <SliderField
                      label="边缘收缩"
                      value={params.matte.erode}
                      min={0}
                      max={3}
                      step={1}
                      unit="px"
                      onChange={(v) => patchMatte({ erode: v })}
                      hint="0=不动；1=推荐，向内收 1px 去掉最后一条白线；最多 2，再大容易伤细手脚。"
                    />
                    <Toggle
                      label="柔化边缘（抗锯齿）"
                      checked={params.matte.edgeSoftness > 0}
                      onChange={(v) => patchMatte({ edgeSoftness: v ? 1.2 : 0 })}
                    />
                    <Toggle
                      label="启用抠图（去背景）"
                      checked={params.matteEnabled !== false}
                      onChange={(v) => patchParams({ matteEnabled: v })}
                    />

                    {params.matte.engine === "quality" && (
                      <details className="pt-1">
                        <summary className="text-[9px] text-fg-dim cursor-pointer hover:text-fg">
                          精细 v2 高级参数（一般不用动）
                        </summary>
                        <div className="mt-2 space-y-2">
                          <SliderField
                            label="边缘过渡"
                            value={params.matte.edgeSoftness}
                            min={0}
                            max={6}
                            step={0.1}
                            onChange={(v) => patchMatte({ edgeSoftness: v })}
                            hint="控制 alpha 过渡带的软硬。头发/纱边调软，硬边图标调小。"
                          />
                          <SliderField
                            label="颜色反污染"
                            value={params.matte.decontaminate}
                            min={0}
                            max={100}
                            step={1}
                            onChange={(v) => patchMatte({ decontaminate: v })}
                            hint="去掉半透明边缘混入的背景色，消除彩色描边。"
                          />
                          <SliderField
                            label="去地面阴影"
                            value={params.matte.shadowRemoval}
                            min={0}
                            max={100}
                            step={1}
                            onChange={(v) => patchMatte({ shadowRemoval: v })}
                            hint="把地面投影一起判为背景。角色脚下有灰影时调大。"
                          />
                          <SliderField
                            label="羽化"
                            value={params.matte.feather}
                            min={0}
                            max={4}
                            step={0.1}
                            onChange={(v) => patchMatte({ feather: v })}
                            hint="收缩后柔化边缘，避免锯齿。"
                          />
                          <SliderField
                            label="去碎块"
                            value={params.matte.speckle}
                            min={0}
                            max={100}
                            step={1}
                            onChange={(v) => patchMatte({ speckle: v })}
                            hint="清除远离主体的孤立小点。数值越大，越可能连小部件一起清掉。"
                          />
                          <Toggle
                            label="只保留最大主体（会删分离手脚）"
                            checked={params.matte.keepLargest}
                            onChange={(v) => patchMatte({ keepLargest: v })}
                          />
                        </div>
                      </details>
                    )}
                    <div className="text-[9px] text-fg-dim/70">
                      本地算法，无模型文件；不占显存，单帧预览主要吃 CPU。
                    </div>
                  </Section>
                  </>
                  )}

                  {panelTab === "output" && (
                  <>
                  {/* 输出 */}
                  <Section title="输出与裁切" icon={<Gauge size={11} />}>
                    <div className="flex items-center bg-ink-900 border border-ink-700 rounded p-0.5">
                      {(["union", "perFrame"] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => patchParams({ cropMode: m })}
                          className={`flex-1 py-1 rounded text-[10px] ${
                            params.cropMode === m ? "bg-accent text-ink-950 font-medium" : "text-fg-dim hover:text-fg"
                          }`}
                        >
                          {m === "union" ? "统一包围盒" : "逐帧裁切"}
                        </button>
                      ))}
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <NumField
                        label="输出宽（0=自动）"
                        value={params.outWidth}
                        min={0}
                        max={4096}
                        step={16}
                        onChange={(v) => patchParams({ outWidth: Math.max(0, v) })}
                      />
                      <NumField
                        label="输出高（0=自动）"
                        value={params.outHeight}
                        min={0}
                        max={4096}
                        step={16}
                        onChange={(v) => patchParams({ outHeight: Math.max(0, v) })}
                      />
                    </div>
                    <SliderField
                      label="边距"
                      value={params.padding}
                      min={0}
                      max={48}
                      step={1}
                      unit="px"
                      onChange={(v) => patchParams({ padding: v })}
                      hint="统一包围盒外留的透明边。"
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <label className="text-[10px] text-fg-dim">
                        缩放方式
                        <select
                          value={params.fit}
                          onChange={(e) => patchParams({ fit: e.target.value as PresetParams["fit"] })}
                          className="mt-1 w-full bg-ink-900 border border-ink-700 rounded px-1.5 py-1 text-[10px] text-fg"
                        >
                          <option value="contain">完整显示</option>
                          <option value="stretch">拉伸填满</option>
                        </select>
                      </label>
                      <label className="text-[10px] text-fg-dim">
                        对齐
                        <select
                          value={params.alignY}
                          onChange={(e) => patchParams({ alignY: e.target.value as PresetParams["alignY"] })}
                          className="mt-1 w-full bg-ink-900 border border-ink-700 rounded px-1.5 py-1 text-[10px] text-fg"
                        >
                          <option value="center">居中</option>
                          <option value="bottom">底部</option>
                          <option value="top">顶部</option>
                        </select>
                      </label>
                    </div>
                  </Section>
                  </>
                  )}
                </div>

                <div className="p-2 pb-3 border-t border-ink-800 bg-ink-950/80">
                  {lockedCount > 0 && !rangeDirty && (
                    <div className="mb-1.5 text-[9px] text-amber-200/80 flex items-center gap-1">
                      <Lock size={9} /> 已锁定 {lockedCount} 帧，应用时会跳过
                    </div>
                  )}
                  <button
                    type="button"
                    className="btn-primary w-full h-8 text-xs justify-center"
                    disabled={actionBusy || preset.status === "running"}
                    onClick={() => void applyAll()}
                    title={
                      rangeDirty
                        ? "范围有改动：会按当前起始帧/结束帧重新抽帧，并应用当前抠图参数"
                        : matteDirty
                        ? "只改抠图参数时不会重新解码视频，几秒完成"
                        : "帧列表还是旧算法结果、能看到白边时，点此用新版 v2 重算"
                    }
                  >
                    {actionBusy || preset.status === "running" ? (
                      <>
                        <Loader2 size={13} className="animate-spin-slow" /> 正在处理…
                      </>
                    ) : (
                      <>
                        <Wand2 size={13} /> {rangeDirty ? (matteDirty ? "应用范围+抠图并重算" : "应用范围并重新抽帧") : matteDirty ? "应用抠图并重算" : "应用到全部帧"}
                        {(dirty || matteDirty) && <span className="w-1.5 h-1.5 rounded-full bg-ink-950" />}
                      </>
                    )}
                  </button>
                </div>
              </>
            )}
          </section>

          {/* 右：播放器 + 帧列表 */}
          <main className="flex-1 min-w-0 flex flex-col">
            <div className="h-9 shrink-0 px-3 flex items-center gap-2 border-b border-ink-800">
              <div className="flex items-center bg-ink-900 border border-ink-700 rounded p-0.5">
                <button
                  type="button"
                  onClick={() => setShowSource(true)}
                  className={`px-2.5 py-1 rounded text-[10px] ${showSource ? "bg-accent text-ink-950 font-medium" : "text-fg-dim"}`}
                >
                  源视频
                </button>
                <button
                  type="button"
                  onClick={() => setShowSource(false)}
                  className={`px-2.5 py-1 rounded text-[10px] ${!showSource ? "bg-accent text-ink-950 font-medium" : "text-fg-dim"}`}
                >
                  帧动画
                </button>
              </div>
              <span className="text-[9px] text-fg-dim font-mono">
                {showSource ? `${videoFps}fps 源` : `${preset?.params.fps || 0}fps · ${includedFrames.length} 帧`}
              </span>
              <div className="flex-1" />
              <button
                type="button"
                className="btn-ghost h-6 px-2 text-[10px]"
                onClick={() => void exportSelectedFrames()}
                disabled={!frames.length}
              >
                <Download size={10} /> 导出{selectedFrames.size ? "所选" : "全部"}
              </button>
            </div>

            <div className="h-[286px] shrink-0 bg-ink-950 border-b border-ink-800 flex flex-col relative">
              {showSource ? (
                <>
                  <div
                    className="flex-1 min-h-0 flex items-center justify-center cursor-pointer"
                    onClick={() => void toggleVideo()}
                  >
                    <video
                      ref={videoRef}
                      src={doc.videoUrl || undefined}
                      poster={doc.posterUrl}
                      className="max-w-full max-h-full object-contain"
                      onTimeUpdate={(e) => setVideoTime((e.target as HTMLVideoElement).currentTime)}
                      onLoadedMetadata={(e) => {
                        const v = e.target as HTMLVideoElement;
                        setVideoDuration(v.duration);
                        setVideoTime(v.currentTime);
                      }}
                      onPlay={() => setVideoPlaying(true)}
                      onPause={() => setVideoPlaying(false)}
                      onEnded={() => setVideoPlaying(false)}
                    />
                  </div>
                  <div className="h-11 px-3 flex items-center gap-2 bg-ink-950/95 border-t border-ink-800">
                    <button
                      type="button"
                      onClick={() => void toggleVideo()}
                      className="w-8 h-8 rounded-full bg-accent text-ink-950 flex items-center justify-center shrink-0 hover:brightness-110"
                      title="播放 / 暂停"
                    >
                      {videoPlaying ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" className="ml-0.5" />}
                    </button>
                    <button type="button" className="text-fg-dim hover:text-fg p-1" onClick={() => stepVideo(-1)} title="上一帧">
                      <ChevronLeft size={15} />
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={videoDuration || doc.duration || 1}
                      step={0.01}
                      value={Math.min(videoTime, videoDuration || doc.duration || 1)}
                      onChange={(e) => seekVideo(Number(e.target.value))}
                      className="flex-1 accent-accent h-1"
                    />
                    <button type="button" className="text-fg-dim hover:text-fg p-1" onClick={() => stepVideo(1)} title="下一帧">
                      <ChevronRight size={15} />
                    </button>
                    <span className="text-[10px] font-mono text-fg-muted shrink-0 w-[104px] text-right">
                      {fmtTime(videoTime)} / {fmtTime(videoDuration || doc.duration || 0)}
                    </span>
                  </div>
                </>
              ) : (
                <>
                  <div className="flex-1 min-h-0 flex items-center justify-center checker-bg">
                    {currentAnimFrame ? (
                      <img
                        src={currentAnimFrame.url}
                        alt=""
                        className="max-w-full max-h-full object-contain"
                        style={{ imageRendering: "auto" }}
                      />
                    ) : (
                      <div className="text-[10px] text-fg-dim">当前预设没有启用的帧</div>
                    )}
                  </div>
                  <div className="h-11 px-3 flex items-center gap-2 bg-ink-950/95 border-t border-ink-800">
                    <button
                      type="button"
                      onClick={() => setAnimPlaying((p) => !p)}
                      className="w-8 h-8 rounded-full bg-accent text-ink-950 flex items-center justify-center shrink-0 hover:brightness-110"
                      title="播放 / 暂停"
                    >
                      {animPlaying ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" className="ml-0.5" />}
                    </button>
                    <button
                      type="button"
                      className="text-fg-dim hover:text-fg p-1"
                      onClick={() => setAnimIndex((i) => Math.max(0, i - 1))}
                    >
                      <ChevronLeft size={15} />
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(0, includedFrames.length - 1)}
                      step={1}
                      value={Math.min(animIndex, Math.max(0, includedFrames.length - 1))}
                      onChange={(e) => {
                        setAnimPlaying(false);
                        setAnimIndex(Number(e.target.value));
                      }}
                      className="flex-1 accent-accent h-1"
                      disabled={includedFrames.length < 2}
                    />
                    <button
                      type="button"
                      className="text-fg-dim hover:text-fg p-1"
                      onClick={() => setAnimIndex((i) => Math.min(includedFrames.length - 1, i + 1))}
                    >
                      <ChevronRight size={15} />
                    </button>
                    <span className="text-[10px] font-mono text-fg-muted shrink-0 w-[80px] text-right">
                      {includedFrames.length ? Math.min(animIndex + 1, includedFrames.length) : 0} / {includedFrames.length}
                    </span>
                  </div>
                </>
              )}
            </div>

            {/* 帧列表 */}
            <div className="flex-1 min-h-0 flex flex-col">
              <div className="px-3 py-1.5 border-b border-ink-800 space-y-1">
                <div className="flex items-center gap-2 text-[10px]">
                  <span className="text-fg-muted">帧列表</span>
                  <span className="font-mono text-fg-dim">{frames.length} 帧</span>
                  {selectedFrames.size > 0 && (
                    <span className="text-accent font-mono">已选 {selectedFrames.size}</span>
                  )}
                  {lockedCount > 0 && (
                    <span className="text-amber-300/90 font-mono flex items-center gap-0.5">
                      <Lock size={9} /> {lockedCount}
                    </span>
                  )}
                  <div className="flex-1" />
                  <span className="text-fg-dim/60 text-[9px] whitespace-nowrap">Shift 连选 · Ctrl 加减</span>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    className="btn-ghost h-6 flex-1 px-1 text-[10px] justify-center whitespace-nowrap"
                    onClick={() => setSelectedFrames(new Set(frames.map((f) => f.id)))}
                  >
                    <CheckSquare size={10} /> 全选
                  </button>
                  <button
                    type="button"
                    className="btn-ghost h-6 flex-1 px-1 text-[10px] justify-center whitespace-nowrap"
                    onClick={() =>
                      setSelectedFrames((prev) => {
                        const next = new Set<number>();
                        for (const f of frames) if (!prev.has(f.id)) next.add(f.id);
                        return next;
                      })
                    }
                  >
                    <RefreshCw size={10} /> 反选
                  </button>
                  <button
                    type="button"
                    className="btn-ghost h-6 flex-1 px-1 text-[10px] justify-center whitespace-nowrap"
                    disabled={!selectedFrames.size}
                    onClick={() => frameAction("include")}
                  >
                    <Eye size={10} /> 启用
                  </button>
                  <button
                    type="button"
                    className="btn-ghost h-6 flex-1 px-1 text-[10px] justify-center whitespace-nowrap"
                    disabled={!selectedFrames.size}
                    onClick={() => frameAction("exclude")}
                  >
                    <EyeOff size={10} /> 剔除
                  </button>
                  <button
                    type="button"
                    className={`btn-ghost h-6 flex-1 px-1 text-[10px] justify-center whitespace-nowrap ${
                      lockActionIsUnlock ? "text-amber-300" : lockedCount > 0 ? "text-amber-200/80" : ""
                    }`}
                    disabled={!lockTargetIds.length || actionBusy}
                    onClick={toggleLockSelected}
                    title="锁定后，「应用到全部帧 / 重算」会跳过这些帧。可多选后批量锁定。"
                  >
                    {lockActionIsUnlock ? <Unlock size={10} /> : <Lock size={10} />}
                    {lockActionIsUnlock ? "解锁" : "锁定"}
                  </button>
                  <button
                    type="button"
                    className="btn-ghost h-6 flex-1 px-1 text-[10px] justify-center whitespace-nowrap"
                    disabled={actionBusy || preset?.status === "running" || !frames.length}
                    onClick={() => void applyAll(true)}
                    title="用当前抠图参数重算全部帧（复用原帧，不重新解码；跳过锁定帧）"
                  >
                    <Wand2 size={10} /> 重算
                  </button>
                </div>
              </div>

              <div
                className="flex-1 min-h-0 overflow-y-auto custom-scroll p-3"
                onClick={(e) => {
                  if (e.target === e.currentTarget) setSelectedFrames(new Set());
                }}
              >
                {loadingPreset ? (
                  <div className="h-full flex items-center justify-center">
                    <Loader2 size={20} className="animate-spin-slow text-accent" />
                  </div>
                ) : frames.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center gap-2 text-fg-dim">
                    <Film size={22} />
                    <div className="text-[11px]">
                      {preset?.status === "running" ? "正在抽帧，请稍候…" : "这个预设还没有帧"}
                    </div>
                    {preset?.status !== "running" && (
                      <button type="button" className="btn-primary h-7 px-3 text-[10px]" onClick={() => void applyAll(false)}>
                        <Wand2 size={11} /> 开始抽帧
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-2">
                    {frames.map((f, index) => (
                      <FrameCard
                        key={f.id}
                        frame={f}
                        selected={selectedFrames.has(f.id)}
                        previewing={previewFrameId === f.id}
                        onClick={(e) => selectFrame(e, index)}
                        onDoubleClick={() => {
                          setPreviewFrameId(f.id);
                          frameAction(f.included ? "exclude" : "include", [f.id]);
                        }}
                        onContextMenu={(e) => openFrameMenu(e, f, index)}
                        onToggleLock={() => frameAction(f.locked ? "unlock" : "lock", [f.id])}
                      />
                    ))}
                  </div>
                )}
              </div>

              {activeSummary && (
                <div className="px-3 py-1.5 border-t border-ink-800 flex items-center gap-2 text-[9px] text-fg-dim">
                  <StatusBadge status={activeSummary.status} />
                  <span className="truncate">
                    {activeSummary.statusText &&
                    !["就绪", "完成"].includes(activeSummary.statusText)
                      ? activeSummary.statusText
                      : ""}
                  </span>
                  {activeSummary.status === "running" && (
                    <div className="flex-1 max-w-[180px] h-1 bg-ink-800 rounded-full overflow-hidden">
                      <div className="h-full bg-accent" style={{ width: `${Math.round(activeSummary.progress)}%` }} />
                    </div>
                  )}
                  <div className="flex-1" />
                  <span>输出 {activeSummary.outWidth || "auto"}×{activeSummary.outHeight || "auto"}</span>
                  <span>·</span>
                  <span>{activeSummary.keptCount} 帧启用</span>
                </div>
              )}
            </div>
          </main>
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div
          className={`fixed bottom-5 left-1/2 -translate-x-1/2 z-[90] px-4 py-2 rounded-lg border text-xs shadow-xl ${
            toast.tone === "err"
              ? "bg-red-950/95 border-red-800 text-red-100"
              : "bg-ink-900/95 border-ink-700 text-fg"
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* 预设右键 */}
      {presetMenu && createPortal(
        <>
          <div className="fixed inset-0 z-[55]" onClick={() => setPresetMenu(null)} onContextMenu={(e) => { e.preventDefault(); setPresetMenu(null); }} />
          <div
            className="fixed z-[60] w-[190px] py-1 rounded-lg border border-ink-700 bg-[#0d0f14] shadow-2xl text-xs"
            style={{ left: Math.min(presetMenu.x, window.innerWidth - 200), top: Math.min(presetMenu.y, window.innerHeight - 280) }}
            onClick={(e) => e.stopPropagation()}
          >
            <MenuItem icon={<Pencil size={11} />} label="重命名" onClick={() => { const p = presetMenu.preset; setPresetMenu(null); renamePreset(p); }} />
            <MenuItem icon={<Copy size={11} />} label="复制预设" onClick={() => { const p = presetMenu.preset; setPresetMenu(null); void duplicatePreset(p); }} />
            <MenuSep />
            <MenuItem icon={<RefreshCw size={11} />} label="重算抠图（复用原帧）" onClick={() => { const p = presetMenu.preset; setPresetMenu(null); void regeneratePreset(p, true); }} />
            <MenuItem icon={<Wand2 size={11} />} label="重新抽帧（重新解码）" onClick={() => { const p = presetMenu.preset; setPresetMenu(null); void regeneratePreset(p, false); }} />
            <MenuSep />
            <MenuItem icon={<Trash2 size={11} />} label="删除预设" danger onClick={() => { const p = presetMenu.preset; setPresetMenu(null); deletePreset(p); }} />
          </div>
        </>,
        document.body
      )}

      {/* 帧右键 */}
      {frameMenu && createPortal(
        <>
          <div className="fixed inset-0 z-[55]" onClick={() => setFrameMenu(null)} onContextMenu={(e) => { e.preventDefault(); setFrameMenu(null); }} />
          <FrameContextMenu
            x={frameMenu.x}
            y={frameMenu.y}
            count={frameMenu.frames.length}
            allCount={frames.length}
            onClose={() => setFrameMenu(null)}
            onPreview={() => {
              const f = frameMenu.frames[0];
              setPreviewFrameId(f.id);
              setShowSource(false);
              const idx = includedFrames.findIndex((x) => x.id === f.id);
              if (idx >= 0) setAnimIndex(idx);
            }}
            onToggleLock={() => {
              const ids = frameMenu.frames.map((f) => f.id);
              const allLocked = frameMenu.frames.every((f) => f.locked);
              setFrameMenu(null);
              void frameAction(allLocked ? "unlock" : "lock", ids);
            }}
            onInclude={() => { const ids = frameMenu.frames.map((f) => f.id); setFrameMenu(null); void frameAction("include", ids); }}
            onExclude={() => { const ids = frameMenu.frames.map((f) => f.id); setFrameMenu(null); void frameAction("exclude", ids); }}
            onKeepOnly={() => { const ids = frameMenu.frames.map((f) => f.id); setFrameMenu(null); void frameAction("keepOnly", ids); }}
            onInvert={() => { setFrameMenu(null); void frameAction("invert"); }}
            onAll={() => { setFrameMenu(null); void frameAction("all"); }}
            onRestore={() => { const ids = frameMenu.frames.map((f) => f.id); setFrameMenu(null); void frameAction("restore", ids); }}
            onReplace={() => { setFrameMenu(null); setImagePickerOpen(true); }}
            onDelete={() => { const ids = frameMenu.frames.map((f) => f.id); setFrameMenu(null); void frameAction("delete", ids); }}
            onExport={() => { setFrameMenu(null); void exportSelectedFrames(); }}
          />
        </>,
        document.body
      )}

      {/* 文件选择 */}
      {docPickerOpen && (
        <DocPicker
          onClose={() => setDocPickerOpen(false)}
          onOpen={(id) => {
            setDocPickerOpen(false);
            void openDocById(id);
          }}
          onNew={() => {
            setDocPickerOpen(false);
            setVideoPickerOpen(true);
          }}
        />
      )}
      {videoPickerOpen && (
        <VideoPicker
          onClose={() => setVideoPickerOpen(false)}
          onPick={(v) => void handlePickVideo(v)}
        />
      )}
      {imagePickerOpen && (
        <ImagePicker
          onClose={() => setImagePickerOpen(false)}
          onPick={(it) => void replaceFrames(it.id)}
        />
      )}

      {/* 输入 / 确认 */}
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
      <ConfirmDialog
        open={!!confirm}
        title={confirm?.title || ""}
        message={confirm?.message || ""}
        confirmText="删除"
        danger={confirm?.danger}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          const fn = confirm?.onOk;
          setConfirm(null);
          if (fn) Promise.resolve(fn()).catch((e) => showToast((e as Error).message, "err"));
        }}
      />
    </div>
  );
}

// ================= 子组件 =================

function PanelTab({
  active,
  onClick,
  icon,
  label,
  dirty,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  dirty?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex-1 h-7 rounded flex items-center justify-center gap-1.5 text-[10px] transition-colors relative ${
        active
          ? "bg-accent/15 text-accent border border-accent/30"
          : "text-fg-dim hover:text-fg hover:bg-ink-800/60 border border-transparent"
      }`}
    >
      {icon}
      {label}
      {dirty && (
        <span
          className="w-1.5 h-1.5 rounded-full bg-amber-400 shadow-[0_0_4px_rgba(251,191,36,0.8)]"
          title="有未应用的修改"
        />
      )}
    </button>
  );
}

function Section({
  title,
  icon,
  right,
  children,
}: {
  title: string;
  icon: React.ReactNode;
  right?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5 text-[11px] text-fg-muted font-medium">
        <span className="text-accent">{icon}</span>
        {title}
        <div className="flex-1" />
        {right}
      </div>
      {children}
    </div>
  );
}

function SliderField({
  label,
  value,
  min,
  max,
  step,
  unit,
  onChange,
  hint,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  onChange: (v: number) => void;
  hint?: string;
}) {
  return (
    <div className="pt-0.5">
      <div className="flex items-center gap-2">
        <span className="text-[10px] text-fg-dim flex-1">{label}</span>
        <input
          type="number"
          value={Number.isFinite(value) ? Number(value.toFixed(2)) : 0}
          min={min}
          max={max}
          step={step}
          onChange={(e) => onChange(Number(e.target.value))}
          className="w-12 bg-ink-900 border border-ink-700 rounded px-1 py-0.5 text-[10px] text-right font-mono text-fg"
        />
        {unit && <span className="text-[9px] text-fg-dim w-5">{unit}</span>}
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-accent h-1 mt-1"
      />
      {hint && <div className="text-[8.5px] text-fg-dim/80 leading-snug mt-0.5">{hint}</div>}
    </div>
  );
}

function NumField({
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="text-[10px] text-fg-dim">
      {label}
      <input
        type="number"
        value={Number.isFinite(value) ? Number(value.toFixed(2)) : 0}
        min={min}
        max={max}
        step={step}
        onChange={(e) => onChange(Number(e.target.value))}
        className="mt-1 w-full bg-ink-900 border border-ink-700 rounded px-1.5 py-1 text-[10px] font-mono text-fg"
      />
    </label>
  );
}

function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      className="flex items-center gap-1.5 text-[10px] text-fg-dim hover:text-fg"
    >
      <span
        className={`w-6 h-3.5 rounded-full relative transition-colors ${checked ? "bg-accent" : "bg-ink-700"}`}
      >
        <span
          className={`absolute top-0.5 w-2.5 h-2.5 rounded-full bg-ink-950 transition-all ${
            checked ? "left-3" : "left-0.5"
          }`}
        />
      </span>
      {label}
    </button>
  );
}

function PresetRow({
  preset,
  active,
  onClick,
  onDoubleClick,
  onContextMenu,
}: {
  preset: V2FPreset;
  active: boolean;
  onClick: () => void;
  onDoubleClick: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
}) {
  return (
    <div
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      className={`px-2.5 py-2 cursor-pointer border-l-2 transition-colors ${
        active ? "bg-accent/10 border-accent" : "border-transparent hover:bg-ink-800/60"
      }`}
      title={`${preset.name}\n双击重命名 · 右键更多`}
    >
      <div className="flex items-center gap-1.5">
        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusColor(preset.status)}`} />
        <span className={`text-[11px] truncate flex-1 ${active ? "text-fg" : "text-fg-muted"}`}>
          {preset.name}
        </span>
        <span className="text-[9px] font-mono text-fg-dim">
          {preset.keptCount}/{preset.frameCount}
        </span>
      </div>
      <div className="flex items-center gap-1.5 mt-1 pl-3">
        <span className="text-[8.5px] text-fg-dim font-mono">
          {preset.params.start.toFixed(1)}–{preset.params.end.toFixed(1)}s · {preset.params.fps}fps
        </span>
        <div className="flex-1" />
        {preset.status === "running" && (
          <span className="text-[8px] text-accent font-mono">{Math.round(preset.progress)}%</span>
        )}
        {preset.status === "error" && <AlertTriangle size={9} className="text-red-400" />}
      </div>
      {preset.status === "running" && (
        <div className="h-0.5 bg-ink-800 rounded mt-1 ml-3 overflow-hidden">
          <div className="h-full bg-accent transition-all" style={{ width: `${Math.round(preset.progress)}%` }} />
        </div>
      )}
    </div>
  );
}

function statusColor(status: string) {
  if (status === "running") return "bg-accent animate-pulse";
  if (status === "error") return "bg-red-500";
  if (status === "queued") return "bg-yellow-500";
  return "bg-emerald-500";
}

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, [string, string]> = {
    running: ["处理中", "text-accent border-accent/40 bg-accent/10"],
    queued: ["排队中", "text-yellow-300 border-yellow-700 bg-yellow-900/20"],
    error: ["失败", "text-red-300 border-red-800 bg-red-950/40"],
    ready: ["就绪", "text-emerald-300 border-emerald-800 bg-emerald-950/30"],
  };
  const [label, cls] = map[status] || ["就绪", "text-fg-dim border-ink-700 bg-ink-900"];
  return <span className={`px-1.5 py-px rounded border text-[8px] ${cls}`}>{label}</span>;
}

function FrameCard({
  frame,
  selected,
  previewing,
  onClick,
  onDoubleClick,
  onContextMenu,
  onToggleLock,
}: {
  frame: V2FFrame;
  selected: boolean;
  previewing: boolean;
  onClick: (e: React.MouseEvent) => void;
  onDoubleClick: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onToggleLock: () => void;
}) {
  return (
    <div
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      className={`relative rounded-md overflow-hidden border-2 cursor-pointer group ${
        selected
          ? "border-accent ring-1 ring-accent/30"
          : previewing
          ? "border-accent/40"
          : frame.locked
          ? "border-amber-500/50 hover:border-amber-400/80"
          : "border-ink-800 hover:border-ink-600"
      } ${frame.included ? "" : "opacity-45"}`}
      title={`#${frame.idx + 1} · ${frame.time.toFixed(3)}s${frame.included ? "" : "（已剔除）"}${
        frame.locked ? "（已锁定，应用时跳过）" : ""
      }`}
    >
      <div className="aspect-square checker-bg flex items-center justify-center">
        <img src={frame.url} alt="" loading="lazy" draggable={false} className="w-full h-full object-contain" />
      </div>
      <div className="absolute bottom-0 left-0 right-0 px-1 py-0.5 bg-ink-950/80 flex items-center justify-between">
        <span className="text-[8px] font-mono text-fg-muted">#{frame.idx + 1}</span>
        <span className="text-[8px] font-mono text-fg-dim">{frame.time.toFixed(2)}s</span>
      </div>
      <div className="absolute top-1 left-1 flex flex-col items-start gap-1">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleLock();
          }}
          className={`h-4 px-1 rounded border flex items-center gap-0.5 text-[7px] transition-colors ${
            frame.locked
              ? "bg-amber-400/90 border-amber-300 text-ink-950 font-medium"
              : "bg-ink-950/85 border-ink-700 text-fg-dim opacity-0 group-hover:opacity-100 hover:text-amber-200"
          }`}
          title={frame.locked ? "解锁这一帧" : "锁定这一帧"}
        >
          {frame.locked ? <Lock size={8} /> : <Unlock size={8} />}
          {frame.locked ? "锁定" : ""}
        </button>
        {!frame.included && (
          <span className="px-1 py-px rounded bg-ink-950/85 text-[7px] text-fg-dim border border-ink-700">
            剔除
          </span>
        )}
      </div>
      {frame.edited && (
        <span className="absolute top-1 right-1 px-1 py-px rounded bg-accent/90 text-[7px] text-ink-950 font-medium">
          替换
        </span>
      )}
      {selected && (
        <span className="absolute bottom-1 right-1 w-3 h-3 rounded-full bg-accent text-ink-950 flex items-center justify-center">
          <CheckSquare size={8} />
        </span>
      )}
    </div>
  );
}

function FrameContextMenu({
  x,
  y,
  count,
  allCount,
  onClose,
  onPreview,
  onToggleLock,
  onInclude,
  onExclude,
  onKeepOnly,
  onInvert,
  onAll,
  onRestore,
  onReplace,
  onDelete,
  onExport,
}: {
  x: number;
  y: number;
  count: number;
  allCount: number;
  onClose: () => void;
  onPreview: () => void;
  onToggleLock: () => void;
  onInclude: () => void;
  onExclude: () => void;
  onKeepOnly: () => void;
  onInvert: () => void;
  onAll: () => void;
  onRestore: () => void;
  onReplace: () => void;
  onDelete: () => void;
  onExport: () => void;
}) {
  return (
    <div
      className="fixed z-[60] w-[218px] py-1 rounded-lg border border-ink-700 bg-[#0d0f14] shadow-2xl text-xs"
      style={{ left: Math.min(x, window.innerWidth - 230), top: Math.min(y, window.innerHeight - 380) }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="px-3 py-1 text-[9px] text-fg-dim">已选 {count} / {allCount} 帧</div>
      <MenuSep />
      <MenuItem icon={<Eye size={11} />} label="设为抠图预览帧" onClick={onPreview} />
      <MenuItem icon={<Lock size={11} />} label="锁定 / 解锁所选" onClick={onToggleLock} />
      <MenuItem icon={<CheckSquare size={11} />} label="启用所选" onClick={onInclude} />
      <MenuItem icon={<EyeOff size={11} />} label="剔除所选" onClick={onExclude} />
      <MenuItem icon={<Layers size={11} />} label="仅保留所选" onClick={onKeepOnly} />
      <MenuSep />
      <MenuItem icon={<RefreshCw size={11} />} label="启用状态反选" onClick={onInvert} />
      <MenuItem icon={<Square size={11} />} label="全部启用" onClick={onAll} />
      <MenuItem icon={<ImageIcon size={11} />} label="用素材图片替换所选…" onClick={onReplace} />
      <MenuItem icon={<Sparkles size={11} />} label="恢复所选为原帧" onClick={onRestore} />
      <MenuSep />
      <MenuItem icon={<Download size={11} />} label={`导出${count > 1 ? `所选 ${count} 帧` : "此帧"}`} onClick={onExport} />
      <MenuItem icon={<Trash2 size={11} />} label={`删除${count > 1 ? `所选 ${count} 帧` : "此帧"}`} danger onClick={onDelete} />
    </div>
  );
}

function MenuItem({
  icon,
  label,
  onClick,
  danger,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`w-full px-3 py-1.5 flex items-center gap-2 text-left ${
        danger ? "text-red-300 hover:bg-red-950/60" : "text-fg-muted hover:bg-ink-800 hover:text-fg"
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

function Welcome({
  loading,
  onOpen,
  onNew,
}: {
  loading: boolean;
  onOpen: () => void;
  onNew: () => void;
}) {
  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-5 text-fg-dim">
      <div className="w-20 h-20 rounded-2xl bg-ink-900 border border-ink-800 flex items-center justify-center">
        {loading ? <Loader2 size={28} className="animate-spin-slow text-accent" /> : <Film size={30} className="text-accent" />}
      </div>
      <div className="text-center">
        <div className="text-sm text-fg mb-1">一个文件 = 一个视频 + 多套抽帧预设</div>
        <div className="text-[11px] leading-relaxed">
          每个预设保存自己的帧段（例如 A 取 1–10 帧、B 取 5–20 帧），互不覆盖。
          <br />
          文件自动保存，可随时从「打开」继续编辑。
        </div>
      </div>
      <div className="flex items-center gap-2">
        <button type="button" className="btn-primary h-9 px-4 text-xs" onClick={onNew}>
          <Plus size={14} /> 从素材库视频新建
        </button>
        <button type="button" className="btn-ghost h-9 px-4 text-xs" onClick={onOpen}>
          <FolderOpen size={14} /> 打开已有 .v2f
        </button>
      </div>
    </div>
  );
}

function DocPicker({
  onClose,
  onOpen,
  onNew,
}: {
  onClose: () => void;
  onOpen: (id: number) => void;
  onNew: () => void;
}) {
  const [docs, setDocs] = useState<V2FDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<V2FDoc | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await v2fApi.listDocs();
      setDocs(res);
    } catch (e) {
      setToast((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = docs.filter((d) => d.name.toLowerCase().includes(search.trim().toLowerCase()));

  return (
    <div className="fixed inset-0 z-[75] bg-ink-950/80 backdrop-blur-sm flex items-center justify-center p-6" onClick={onClose}>
      <div className="panel w-full max-w-3xl max-h-[80vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="px-4 py-3 border-b border-ink-700 flex items-center gap-2">
          <FolderOpen size={15} className="text-accent" />
          <h3 className="text-sm font-medium">打开「视频转帧」文件</h3>
          <div className="flex-1" />
          <button type="button" className="btn-primary h-7 px-3 text-[11px]" onClick={onNew}>
            <Plus size={12} /> 新建
          </button>
          <button type="button" className="text-fg-dim hover:text-fg p-1" onClick={onClose}>
            <X size={17} />
          </button>
        </div>
        <div className="px-4 py-2 border-b border-ink-800 flex items-center gap-2">
          <div className="relative flex-1">
            <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-dim" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索文件…"
              className="input h-8 w-full pl-7 text-xs"
            />
          </div>
          <button type="button" className="btn-ghost h-8 px-2 text-[11px]" onClick={() => void load()}>
            <RefreshCw size={11} /> 刷新
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-3">
          {loading ? (
            <div className="h-40 flex items-center justify-center">
              <Loader2 size={20} className="animate-spin-slow text-accent" />
            </div>
          ) : filtered.length === 0 ? (
            <div className="h-40 flex flex-col items-center justify-center gap-2 text-[11px] text-fg-dim">
              <Film size={22} />
              还没有「视频转帧」文件
              <button type="button" className="btn-primary h-7 px-3 text-[10px]" onClick={onNew}>
                <Plus size={11} /> 从视频新建
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2.5">
              {filtered.map((d) => (
                <div
                  key={d.id}
                  className="rounded-lg border border-ink-800 bg-ink-900/40 hover:border-accent/60 cursor-pointer overflow-hidden group"
                  onClick={() => onOpen(d.id)}
                >
                  <div className="flex gap-2.5 p-2.5">
                    <div className="w-16 h-16 rounded bg-ink-950 overflow-hidden shrink-0 border border-ink-800">
                      <img src={d.posterUrl} alt="" className="w-full h-full object-cover" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-[11px] text-fg truncate">{d.name}</div>
                      <div className="text-[9px] text-fg-dim mt-1 font-mono truncate">{d.videoName}</div>
                      <div className="text-[9px] text-fg-dim mt-1">
                        {d.presetCount} 个预设 · {d.width}×{d.height}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="self-start p-1 text-fg-dim hover:text-red-300 opacity-0 group-hover:opacity-100"
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirm(d);
                      }}
                      title="删除文件"
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
        {toast && <div className="px-4 py-2 text-[10px] text-red-300">{toast}</div>}
      </div>

      <ConfirmDialog
        open={!!confirm}
        title={`删除「${confirm?.name || ""}」？`}
        message="这个文件里的所有抽帧预设和帧都会被删除，源视频不受影响。"
        confirmText="删除"
        danger
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          const d = confirm;
          setConfirm(null);
          if (!d) return;
          void v2fApi
            .deleteDoc(d.id)
            .then(() => void load())
            .catch((e) => setToast((e as Error).message));
        }}
      />
    </div>
  );
}

function VideoPicker({
  onClose,
  onPick,
}: {
  onClose: () => void;
  onPick: (v: LibraryItem) => void;
}) {
  const [videos, setVideos] = useState<LibraryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await libraryApi.listFiles({
          kind: "video",
          folderId: "all",
          search: search.trim() || undefined,
          limit: 200,
        });
        setVideos(res.items);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoading(false);
      }
    }, 250);
    return () => clearTimeout(t);
  }, [search]);

  return (
    <div className="fixed inset-0 z-[75] bg-ink-950/80 backdrop-blur-sm flex items-center justify-center p-6" onClick={onClose}>
      <div className="panel w-full max-w-3xl max-h-[80vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="px-4 py-3 border-b border-ink-700 flex items-center gap-2">
          <Film size={15} className="text-accent" />
          <h3 className="text-sm font-medium">选择素材库视频，新建「视频转帧」文件</h3>
          <div className="flex-1" />
          <button type="button" className="text-fg-dim hover:text-fg p-1" onClick={onClose}>
            <X size={17} />
          </button>
        </div>
        <div className="px-4 py-2 border-b border-ink-800">
          <div className="relative">
            <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-dim" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索视频…"
              className="input h-8 w-full pl-7 text-xs"
            />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-3">
          {loading ? (
            <div className="h-40 flex items-center justify-center">
              <Loader2 size={20} className="animate-spin-slow text-accent" />
            </div>
          ) : videos.length === 0 ? (
            <div className="h-40 flex flex-col items-center justify-center gap-2 text-[11px] text-fg-dim">
              <Film size={22} />
              素材库里没有视频
              <span className="text-[10px]">先到「素材库」上传视频</span>
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-2.5">
              {videos.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => onPick(v)}
                  className="rounded-lg border border-ink-800 bg-ink-900/40 hover:border-accent text-left overflow-hidden"
                >
                  <div className="aspect-video bg-ink-950 relative">
                    <img src={v.thumbUrl} alt="" className="w-full h-full object-cover" />
                    <span className="absolute inset-0 flex items-center justify-center">
                      <span className="w-7 h-7 rounded-full bg-ink-950/70 border border-white/25 flex items-center justify-center">
                        <Play size={11} className="text-white ml-0.5" fill="currentColor" />
                      </span>
                    </span>
                  </div>
                  <div className="p-1.5">
                    <div className="text-[10px] truncate">{v.name}</div>
                    <div className="text-[8.5px] text-fg-dim font-mono mt-0.5">
                      {v.width}×{v.height} · {fmtTime(v.duration || 0)}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
        {error && <div className="px-4 py-2 text-[10px] text-red-300">{error}</div>}
      </div>
    </div>
  );
}

function ImagePicker({
  onClose,
  onPick,
}: {
  onClose: () => void;
  onPick: (it: LibraryItem) => void;
}) {
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await libraryApi.listFiles({
          kind: "image",
          folderId: "all",
          search: search.trim() || undefined,
          limit: 200,
        });
        setItems(res.items);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoading(false);
      }
    }, 250);
    return () => clearTimeout(t);
  }, [search]);

  return (
    <div className="fixed inset-0 z-[78] bg-ink-950/80 backdrop-blur-sm flex items-center justify-center p-6" onClick={onClose}>
      <div className="panel w-full max-w-3xl max-h-[80vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="px-4 py-3 border-b border-ink-700 flex items-center gap-2">
          <ImageIcon size={15} className="text-accent" />
          <h3 className="text-sm font-medium">选择素材库图片替换所选帧</h3>
          <div className="flex-1" />
          <button type="button" className="text-fg-dim hover:text-fg p-1" onClick={onClose}>
            <X size={17} />
          </button>
        </div>
        <div className="px-4 py-2 border-b border-ink-800">
          <div className="relative">
            <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-dim" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索图片…"
              className="input h-8 w-full pl-7 text-xs"
            />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-3">
          {loading ? (
            <div className="h-40 flex items-center justify-center">
              <Loader2 size={20} className="animate-spin-slow text-accent" />
            </div>
          ) : items.length === 0 ? (
            <div className="h-40 flex items-center justify-center text-[11px] text-fg-dim">没有找到图片</div>
          ) : (
            <div className="grid grid-cols-5 gap-2">
              {items.map((it) => (
                <button
                  key={it.id}
                  type="button"
                  onClick={() => onPick(it)}
                  className="rounded-md border border-ink-800 bg-ink-900/40 hover:border-accent overflow-hidden checker-bg"
                  title={`${it.name}\n${it.width}×${it.height}`}
                >
                  <img src={it.thumbUrl} alt="" className="w-full aspect-square object-contain" />
                  <div className="px-1 py-0.5 text-[8.5px] text-fg-dim truncate bg-ink-950/80">{it.name}</div>
                </button>
              ))}
            </div>
          )}
        </div>
        {error && <div className="px-4 py-2 text-[10px] text-red-300">{error}</div>}
      </div>
    </div>
  );
}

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
    <div className="fixed inset-0 z-[80] bg-ink-950/75 flex items-center justify-center p-6" onClick={onCancel}>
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
