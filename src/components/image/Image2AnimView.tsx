import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  EyeOff,
  FlipHorizontal,
  FolderOpen,
  Gauge,
  Grid3x3,
  Image as ImageIcon,
  Info,
  Layers,
  Loader2,
  Lock,
  Maximize2,
  Package,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  Unlock,
  Wand2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { saveAs } from "file-saver";
import {
  i2fApi,
  type I2FDoc,
  type I2FDocDetail,
  type I2FFrame,
  type I2FPreset,
  type I2FPresetDetail,
  type I2FRect,
  type MatteOptionsI2F,
  type SheetParams,
} from "@/lib/i2fApi";
import { libraryApi, type LibraryItem } from "@/lib/libraryApi";

const DEFAULT_MATTE: MatteOptionsI2F = {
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

function defaultParams(): SheetParams {
  return {
    mode: "auto",
    frameW: 0,
    frameH: 0,
    cols: 6,
    rows: 4,
    margin: 0,
    spacing: 0,
    start: 0,
    count: 0,
    order: "row",
    gap: 6,
    alphaThreshold: 8,
    minArea: 200,
    cropMode: "cell",
    padding: 0,
    outWidth: 0,
    outHeight: 0,
    fit: "contain",
    alignY: "bottom",
    fps: 12,
    matteEnabled: false,
    matte: { ...DEFAULT_MATTE },
  };
}

function computeGridRects(params: SheetParams, imgW: number, imgH: number): I2FRect[] {
  let cols = Math.max(0, Math.round(params.cols));
  let rows = Math.max(0, Math.round(params.rows));
  let fw = Math.max(0, Math.round(params.frameW));
  let fh = Math.max(0, Math.round(params.frameH));
  const margin = Math.max(0, Math.round(params.margin));
  const spacing = Math.max(0, Math.round(params.spacing));
  if (cols <= 0 && fw > 0) cols = Math.max(1, Math.floor((imgW - margin * 2 + spacing) / (fw + spacing)));
  if (rows <= 0 && fh > 0) rows = Math.max(1, Math.floor((imgH - margin * 2 + spacing) / (fh + spacing)));
  if (fw <= 0 && cols > 0) fw = Math.max(1, Math.floor((imgW - margin * 2 - spacing * (cols - 1)) / cols));
  if (fh <= 0 && rows > 0) fh = Math.max(1, Math.floor((imgH - margin * 2 - spacing * (rows - 1)) / rows));
  if (cols <= 0 || rows <= 0 || fw <= 0 || fh <= 0) return [];
  const out: I2FRect[] = [];
  if (params.order === "column") {
    for (let c = 0; c < cols; c++)
      for (let r = 0; r < rows; r++) {
        const x = margin + c * (fw + spacing);
        const y = margin + r * (fh + spacing);
        if (x + fw <= imgW && y + fh <= imgH) out.push({ x, y, w: fw, h: fh });
      }
  } else {
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const x = margin + c * (fw + spacing);
        const y = margin + r * (fh + spacing);
        if (x + fw <= imgW && y + fh <= imgH) out.push({ x, y, w: fw, h: fh });
      }
  }
  return out;
}

function applyStartCount(rects: I2FRect[], params: SheetParams): I2FRect[] {
  const start = Math.max(0, Math.round(params.start));
  const count = Math.max(0, Math.round(params.count));
  return rects.slice(start, count > 0 ? start + count : undefined);
}

function cutDiff(a: SheetParams, b: SheetParams): boolean {
  return (
    a.mode !== b.mode ||
    a.frameW !== b.frameW ||
    a.frameH !== b.frameH ||
    a.cols !== b.cols ||
    a.rows !== b.rows ||
    a.margin !== b.margin ||
    a.spacing !== b.spacing ||
    a.start !== b.start ||
    a.count !== b.count ||
    a.order !== b.order ||
    a.gap !== b.gap ||
    a.alphaThreshold !== b.alphaThreshold ||
    a.minArea !== b.minArea
  );
}

function matteDiff(a: SheetParams, b: SheetParams): boolean {
  return a.matteEnabled !== b.matteEnabled || JSON.stringify(a.matte) !== JSON.stringify(b.matte);
}

function outputDiff(a: SheetParams, b: SheetParams): boolean {
  return (
    a.cropMode !== b.cropMode ||
    a.padding !== b.padding ||
    a.outWidth !== b.outWidth ||
    a.outHeight !== b.outHeight ||
    a.fit !== b.fit ||
    a.alignY !== b.alignY
  );
}

interface OverlayRect extends I2FRect {
  key: string;
  label: number;
  frameId?: number;
  included?: boolean;
}

interface ConfirmState {
  title: string;
  message: string;
  danger?: boolean;
  onOk: () => void | Promise<void>;
}

interface FrameMenuState {
  x: number;
  y: number;
  frames: I2FFrame[];
}

interface PresetMenuState {
  x: number;
  y: number;
  preset: I2FPreset;
}

export default function Image2AnimView({
  initialImageId,
  initialDocId,
}: {
  initialImageId?: number;
  initialDocId?: number;
}) {
  const [docs, setDocs] = useState<I2FDoc[]>([]);
  const [doc, setDoc] = useState<I2FDocDetail | null>(null);
  const [activePresetId, setActivePresetId] = useState<number | null>(null);
  const [preset, setPreset] = useState<I2FPresetDetail | null>(null);
  const [params, setParams] = useState<SheetParams | null>(null);
  const [frames, setFrames] = useState<I2FFrame[]>([]);

  const [loading, setLoading] = useState(true);
  const [loadingPreset, setLoadingPreset] = useState(false);
  const [creating, setCreating] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [saveState, setSaveState] = useState<"saved" | "saving" | "err">("saved");
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "err" } | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [prompt, setPrompt] = useState<{
    title: string;
    label: string;
    initial: string;
    onOk: (v: string) => void;
  } | null>(null);

  const [panelTab, setPanelTab] = useState<"cut" | "matte" | "output">("cut");
  const [showSheet, setShowSheet] = useState(true);
  const [previewFrameId, setPreviewFrameId] = useState<number | null>(null);
  const [animIndex, setAnimIndex] = useState(0);
  const [animPlaying, setAnimPlaying] = useState(false);
  const [selectedFrames, setSelectedFrames] = useState<Set<number>>(new Set());
  const [dragFrameIds, setDragFrameIds] = useState<number[]>([]);
  const [dropFrameId, setDropFrameId] = useState<number | null>(null);
  const dragFrameIdsRef = useRef<number[]>([]);
  const anchorRef = useRef<number | null>(null);

  const [detected, setDetected] = useState<{ rects: I2FRect[]; total: number; suggestion: { cols: number; rows: number; frameW: number; frameH: number } } | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [showDetectedOverlay, setShowDetectedOverlay] = useState(false);
  const [focusedRect, setFocusedRect] = useState<I2FRect | null>(null);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);

  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewBg, setPreviewBg] = useState<"checker" | "dark" | "white">("checker");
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

  const [sheetZoom, setSheetZoom] = useState(1);
  const [sheetPan, setSheetPan] = useState({ x: 0, y: 0 });
  const [sheetViewport, setSheetViewport] = useState({ w: 0, h: 0 });
  const sheetViewportRef = useRef<HTMLDivElement | null>(null);
  const sheetDragRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const sheetElRef = useRef<HTMLDivElement | null>(null);
  const sheetZoomRef = useRef(sheetZoom);
  const sheetPanRef = useRef(sheetPan);
  sheetZoomRef.current = sheetZoom;
  sheetPanRef.current = sheetPan;

  const [docPickerOpen, setDocPickerOpen] = useState(false);
  const [imagePickerOpen, setImagePickerOpen] = useState(false);
  const [replaceIds, setReplaceIds] = useState<number[]>([]);
  const [presetMenu, setPresetMenu] = useState<PresetMenuState | null>(null);
  const [frameMenu, setFrameMenu] = useState<FrameMenuState | null>(null);

  const [liveFrameBusy, setLiveFrameBusy] = useState(false);
  const liveSeq = useRef(0);
  const liveSigByFrame = useRef(new Map<number, string>());
  const skipAutoSave = useRef(false);
  const handledInitialImage = useRef(false);
  const handledInitialDoc = useRef(false);

  const showToast = useCallback((text: string, tone: "ok" | "err" = "ok") => {
    setToast({ text, tone });
    window.setTimeout(() => setToast((t) => (t && t.text === text ? null : t)), 2600);
  }, []);

  const srcW = preset?.srcWidth || doc?.width || 0;
  const srcH = preset?.srcHeight || doc?.height || 0;

  const applied = preset?.appliedParams || preset?.params;
  const cutDirty = params && applied ? cutDiff(params, applied) : false;
  const matteDirty = params && applied ? matteDiff(params, applied) : false;
  const outputDirty = params && applied ? outputDiff(params, applied) : false;
  const dirty = cutDirty || matteDirty || outputDirty;
  const needFrames = frames.length === 0;

  const includedFrames = useMemo(() => frames.filter((f) => f.included), [frames]);
  const includedIdsKey = useMemo(() => includedFrames.map((f) => f.id).join(","), [includedFrames]);
  const currentAnimFrame =
    includedFrames.length > 0 ? includedFrames[Math.min(animIndex, includedFrames.length - 1)] : null;
  const previewFrame = previewFrameId ? frames.find((f) => f.id === previewFrameId) ?? null : null;
  const editFrames = useMemo(
    () =>
      selectedFrames.size > 0
        ? frames.filter((f) => selectedFrames.has(f.id))
        : previewFrame
        ? [previewFrame]
        : [],
    [frames, selectedFrames, previewFrame]
  );
  const editDurationValues = useMemo(() => new Set(editFrames.map((f) => f.durationMs)), [editFrames]);
  const lockedCount = useMemo(() => frames.filter((f) => f.locked).length, [frames]);
  const lockTargetIds = selectedFrames.size
    ? [...selectedFrames]
    : previewFrameId
    ? [previewFrameId]
    : [];
  const lockActionIsUnlock =
    lockTargetIds.length > 0 && lockTargetIds.every((id) => frames.find((f) => f.id === id)?.locked);

  const matteSignature = useMemo(
    () => (params ? `${JSON.stringify(params.matte)}|${params.matteEnabled}` : ""),
    [params?.matte, params?.matteEnabled]
  );

  const overlayRects = useMemo<OverlayRect[]>(() => {
    if (!params || !srcW || !srcH) return [];
    if (detected && params.mode === "auto" && (cutDirty || frames.length === 0 || showDetectedOverlay)) {
      return detected.rects.map((r, i) => ({
        ...r,
        key: `d${i}`,
        label: i + 1,
      }));
    }
    if (cutDirty && params.mode === "grid") {
      return applyStartCount(computeGridRects(params, srcW, srcH), params).map((r, i) => ({
        ...r,
        key: `g${i}`,
        label: i + 1,
      }));
    }
    return frames.map((f, i) => ({
      x: f.sx,
      y: f.sy,
      w: f.sw,
      h: f.sh,
      key: `f${f.id}`,
      label: i + 1,
      frameId: f.id,
      included: f.included,
    }));
  }, [params, detected, cutDirty, frames, srcW, srcH, showDetectedOverlay]);

  const sheetFit = useMemo(() => {
    if (!srcW || !srcH || !sheetViewport.w || !sheetViewport.h) return 1;
    return Math.max(0.02, Math.min((sheetViewport.w - 28) / srcW, (sheetViewport.h - 28) / srcH));
  }, [srcW, srcH, sheetViewport]);

  const sheetDispW = srcW * sheetFit;
  const sheetDispH = srcH * sheetFit;

  // ---------------- 文档 / 预设加载 ----------------
  const openDocPicker = () => {
    setDocPickerOpen(true);
    void refreshDocs();
  };

  const refreshDocs = useCallback(async () => {
    try {
      const list = await i2fApi.listDocs();
      setDocs(list);
      return list;
    } catch (e) {
      showToast(`读取文件列表失败：${(e as Error).message}`, "err");
      return [];
    }
  }, [showToast]);

  const loadPreset = useCallback(
    async (id: number, opts: { keepParams?: boolean; resetPreview?: boolean } = {}) => {
      setLoadingPreset(true);
      try {
        const p = await i2fApi.getPreset(id);
        setPreset(p);
        setFrames(p.frames);
        if (!opts.keepParams) {
          setParams(p.params);
          skipAutoSave.current = true;
          setPanelTab(p.frames.length ? "cut" : "cut");
          setPreviewZoom(1);
          setPreviewPan({ x: 0, y: 0 });
          setSheetZoom(1);
          setSheetPan({ x: 0, y: 0 });
        }
        liveSigByFrame.current.clear();
        setDetected(null);
        setDetectError(null);
        setShowDetectedOverlay(false);
        setFocusedRect(null);
        setFocusedKey(null);
        setSelectedFrames(new Set());
        const first = p.frames.find((f) => f.included) || p.frames[0];
        setPreviewFrameId(first?.id ?? null);
        setAnimIndex(0);
        if (opts.resetPreview) {
          setShowSheet(true);
          setAnimPlaying(false);
        } else if (p.frames.filter((f) => f.included).length < 2) {
          setAnimPlaying(false);
        }
      } catch (e) {
        showToast(`打开预设失败：${(e as Error).message}`, "err");
      } finally {
        setLoadingPreset(false);
      }
    },
    [showToast]
  );

  const openDocById = useCallback(
    async (id: number) => {
      setLoadingPreset(true);
      try {
        const d = await i2fApi.getDoc(id);
        setDoc(d);
        const first = d.presets[0];
        if (first) {
          setActivePresetId(first.id);
          await loadPreset(first.id, { resetPreview: true });
        } else {
          setActivePresetId(null);
          setPreset(null);
          setFrames([]);
          setParams(null);
        }
      } catch (e) {
        showToast(`打开文件失败：${(e as Error).message}`, "err");
      } finally {
        setLoadingPreset(false);
      }
    },
    [loadPreset, showToast]
  );

  const refreshDocSilent = useCallback(async () => {
    if (!doc) return null;
    try {
      const d = await i2fApi.getDoc(doc.id);
      setDoc(d);
      setDocs((prev) => prev.map((x) => (x.id === d.id ? { ...x, ...d } : x)));
      return d;
    } catch {
      return null;
    }
  }, [doc?.id]);

  useEffect(() => {
    void (async () => {
      setLoading(true);
      await refreshDocs();
      setLoading(false);
    })();
  }, [refreshDocs]);

  const createFromImage = useCallback(
    async (imageId: number, name?: string) => {
      setCreating(true);
      try {
        const { doc: d } = await i2fApi.createDoc(imageId, name);
        setDoc(d);
        await refreshDocs();
        const first = d.presets[0];
        if (first) {
          setActivePresetId(first.id);
          await loadPreset(first.id, { resetPreview: true });
          setPreset((p) =>
            p && p.status === "draft" && p.frameCount === 0
              ? { ...p, status: "running", statusText: "准备切帧…", progress: 0 }
              : p
          );
        }
        showToast("已创建图片转帧文件");
      } catch (e) {
        showToast(`创建失败：${(e as Error).message}`, "err");
      } finally {
        setCreating(false);
      }
    },
    [loadPreset, refreshDocs, showToast]
  );

  useEffect(() => {
    if (!initialImageId || handledInitialImage.current) return;
    handledInitialImage.current = true;
    void createFromImage(initialImageId);
  }, [initialImageId, createFromImage]);

  useEffect(() => {
    if (!initialDocId || handledInitialDoc.current) return;
    handledInitialDoc.current = true;
    void openDocById(initialDocId);
  }, [initialDocId, openDocById]);

  // 轮询生成状态
  useEffect(() => {
    if (!preset || !["running", "queued"].includes(preset.status)) return;
    let alive = true;
    const tick = async () => {
      try {
        const p = await i2fApi.getPreset(preset.id);
        if (!alive) return;
        // 后端的首次生成由 setTimeout 触发，可能还处于 draft：继续等，不要把 running 打回去
        if (p.status === "draft" && p.frameCount === 0) return;
        setPreset(p);
        setFrames(p.frames);
        setPreviewFrameId((prev) => {
          if (prev && p.frames.some((f) => f.id === prev)) return prev;
          return p.frames.find((f) => f.included)?.id ?? p.frames[0]?.id ?? null;
        });
        if (p.status === "ready") {
          await refreshDocSilent();
          showToast(`生成完成：${p.keptCount} 帧`);
        } else if (p.status === "error") {
          showToast(`生成失败：${p.error || "未知错误"}`, "err");
        }
      } catch {
        /* 保持轮询 */
      }
    };
    void tick();
    const t = window.setInterval(tick, 900);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [preset?.id, preset?.status, refreshDocSilent, showToast]);

  // 参数自动保存（只存工作参数，不改已应用参数）
  useEffect(() => {
    if (!preset || !params) return;
    if (skipAutoSave.current) {
      skipAutoSave.current = false;
      return;
    }
    const t = window.setTimeout(async () => {
      setSaveState("saving");
      try {
        await i2fApi.updatePreset(preset.id, { params });
        setSaveState("saved");
        setPreset((p) => (p ? { ...p, params } : p));
      } catch {
        setSaveState("err");
      }
    }, 700);
    return () => window.clearTimeout(t);
  }, [params, preset?.id]);

  // ---------------- 自动识别 ----------------
  const autoSignature = useMemo(
    () =>
      params
        ? `${params.mode}|${params.gap}|${params.alphaThreshold}|${params.minArea}|${params.start}|${params.count}`
        : "",
    [params?.mode, params?.gap, params?.alphaThreshold, params?.minArea, params?.start, params?.count]
  );

  useEffect(() => {
    if (!preset || !params) return;
    if (params.mode !== "auto") {
      setDetected(null);
      setDetectError(null);
      return;
    }
    if (!cutDirty && frames.length > 0) {
      setDetected(null);
      setDetectError(null);
      return;
    }
    if (preset.status === "running") return;
    let alive = true;
    const t = window.setTimeout(async () => {
      setDetecting(true);
      setDetectError(null);
      try {
        const r = await i2fApi.detect(preset.id, params);
        if (!alive) return;
        setDetected(r);
      } catch (e) {
        if (!alive) return;
        setDetected(null);
        setDetectError((e as Error).message);
      } finally {
        if (alive) setDetecting(false);
      }
    }, 320);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [preset?.id, preset?.status, params?.mode, autoSignature, cutDirty, frames.length]);

  // ---------------- 抠图预览 ----------------
  useEffect(() => {
    if (!preset || !params) return;
    const rect = focusedRect || (frames.length === 0 ? overlayRects[0] : undefined);
    if (!previewFrameId && !rect) {
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
      setPreviewUrl(null);
      return;
    }
    let alive = true;
    const seq = ++previewSeq.current;
    const t = window.setTimeout(async () => {
      setPreviewBusy(true);
      setPreviewError(null);
      try {
        const blob = await i2fApi.preview(preset.id, params, {
          frameId: previewFrameId ?? undefined,
          rect: !previewFrameId && rect ? { x: rect.x, y: rect.y, w: rect.w, h: rect.h } : undefined,
        });
        if (!alive || seq !== previewSeq.current) return;
        const url = URL.createObjectURL(blob);
        if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = url;
        setPreviewUrl(url);
      } catch (e) {
        if (alive && seq === previewSeq.current) {
          setPreviewError((e as Error).message);
        }
      } finally {
        if (alive && seq === previewSeq.current) setPreviewBusy(false);
      }
    }, 380);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [
    preset?.id,
    params,
    previewFrameId,
    focusedRect?.x,
    focusedRect?.y,
    focusedRect?.w,
    focusedRect?.h,
    frames.length,
    overlayRects,
  ]);

  useEffect(
    () => () => {
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    },
    []
  );

  // 选中帧 + 调抠图：立刻重算这一帧，帧缩略图和动画同步
  useEffect(() => {
    if (!preset || !params || !previewFrameId) return;
    if (preset.status === "running" || preset.status === "queued") return;
    const prevSig = liveSigByFrame.current.get(previewFrameId);
    if (!matteDirty) {
      if (prevSig === undefined || prevSig === matteSignature) return;
    } else if (prevSig === matteSignature) {
      return;
    }
    const frame = frames.find((f) => f.id === previewFrameId);
    if (!frame || frame.edited || frame.locked) return;
    const timer = window.setTimeout(async () => {
      const seq = ++liveSeq.current;
      setLiveFrameBusy(true);
      try {
        const res = await i2fApi.renderFrame(preset.id, frame.id, {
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
    }, 420);
    return () => window.clearTimeout(timer);
  }, [matteSignature, previewFrameId, preset?.id, preset?.status, matteDirty, showToast]);

  // ---------------- 缩放交互 ----------------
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
    setPreviewPan({ x: Math.round(cx - px * nextZ), y: Math.round(cy - py * nextZ) });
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

  const handleSheetWheel = useCallback((e: WheelEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const vp = sheetViewportRef.current;
    if (!vp) return;
    const oldZ = sheetZoomRef.current;
    const factor = e.deltaY < 0 ? 1.16 : 1 / 1.16;
    const nextZ = Math.max(0.6, Math.min(10, oldZ * factor));
    if (Math.abs(nextZ - oldZ) < 0.001) return;
    const rect = vp.getBoundingClientRect();
    const cx = e.clientX - rect.left - rect.width / 2;
    const cy = e.clientY - rect.top - rect.height / 2;
    const px = (cx - sheetPanRef.current.x) / oldZ;
    const py = (cy - sheetPanRef.current.y) / oldZ;
    setSheetZoom(+nextZ.toFixed(2));
    setSheetPan({ x: Math.round(cx - px * nextZ), y: Math.round(cy - py * nextZ) });
  }, []);

  const attachSheetWheel = useCallback(
    (el: HTMLDivElement | null) => {
      const prev = sheetElRef.current;
      if (prev && prev !== el) prev.removeEventListener("wheel", handleSheetWheel);
      sheetElRef.current = el;
      if (el) el.addEventListener("wheel", handleSheetWheel, { passive: false });
    },
    [handleSheetWheel]
  );

  useEffect(() => {
    if (!showSheet) return;
    const el = sheetViewportRef.current;
    if (!el) return;
    const update = () => setSheetViewport({ w: el.clientWidth, h: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [showSheet, preset?.id]);

  // 动画播放：单帧时长优先，0 表示跟随全局 fps
  useEffect(() => {
    if (!animPlaying || includedFrames.length < 2) return;
    const frame = includedFrames[Math.min(animIndex, includedFrames.length - 1)];
    const baseMs = 1000 / Math.max(1, params?.fps || 12);
    const ms = frame?.durationMs && frame.durationMs > 0 ? frame.durationMs : baseMs;
    const t = window.setTimeout(() => {
      setAnimIndex((i) => (i + 1) % includedFrames.length);
    }, Math.max(16, ms));
    return () => window.clearTimeout(t);
  }, [animPlaying, animIndex, includedFrames, params?.fps]);

  useEffect(() => {
    if (animIndex >= includedFrames.length) setAnimIndex(0);
  }, [includedFrames.length, animIndex]);

  // 帧被重建/删除后，清掉已经不存在的选中 id，避免“已选 1”但画面无选中
  useEffect(() => {
    setSelectedFrames((prev) => {
      if (!prev.size) return prev;
      const alive = new Set(frames.map((f) => f.id));
      let changed = false;
      const next = new Set<number>();
      for (const id of prev) {
        if (alive.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
    if (anchorRef.current !== null && anchorRef.current >= frames.length) anchorRef.current = null;
  }, [frames]);

  // 预览帧变化时把动画索引对齐；只在启用列表变化时执行，避免实时渲染时打断拖动预览
  useEffect(() => {
    if (!previewFrameId) return;
    const idx = includedFrames.findIndex((f) => f.id === previewFrameId);
    if (idx >= 0) setAnimIndex(idx);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewFrameId, includedIdsKey]);

  // ---------------- 参数 ----------------
  const patchParams = (patch: Partial<SheetParams>) => {
    setParams((p) => (p ? { ...p, ...patch } : p));
  };
  const patchMatte = (patch: Partial<MatteOptionsI2F>) => {
    setParams((p) => (p ? { ...p, matte: { ...p.matte, ...patch } } : p));
  };

  const fillGridFromSuggestion = () => {
    if (!params || !srcW || !srcH) return;
    const s = detected?.suggestion;
    const cols = s?.cols || params.cols || 4;
    const rows = s?.rows || params.rows || 4;
    const fw = s?.frameW || Math.max(1, Math.floor(srcW / cols));
    const fh = s?.frameH || Math.max(1, Math.floor(srcH / rows));
    patchParams({ mode: "grid", cols, rows, frameW: fw, frameH: fh });
    setShowDetectedOverlay(false);
  };

  const runDetectNow = async () => {
    if (!preset || !params) return;
    setDetecting(true);
    setDetectError(null);
    try {
      const r = await i2fApi.detect(preset.id, params);
      setDetected(r);
      setShowDetectedOverlay(true);
    } catch (e) {
      setDetected(null);
      setDetectError((e as Error).message);
    } finally {
      setDetecting(false);
    }
  };

  const distributeGrid = () => {
    if (!params || !srcW || !srcH) return;
    const cols = Math.max(1, Math.round(params.cols) || 1);
    const rows = Math.max(1, Math.round(params.rows) || 1);
    const fw = Math.max(
      1,
      Math.floor((srcW - params.margin * 2 - params.spacing * (cols - 1)) / cols)
    );
    const fh = Math.max(
      1,
      Math.floor((srcH - params.margin * 2 - params.spacing * (rows - 1)) / rows)
    );
    patchParams({ frameW: fw, frameH: fh });
  };

  // ---------------- 应用 ----------------
  const applyButtonLabel = () => {
    if (needFrames || cutDirty) return "应用切帧并生成";
    if (matteDirty) return "应用抠图并重算";
    if (outputDirty) return "应用输出并重算";
    return "应用到全部帧";
  };

  const doApply = async () => {
    if (!preset || !params) return;
    const reuseFrames = !cutDirty && frames.length > 0;
    const skipLocked = reuseFrames && lockedCount > 0;
    setActionBusy(true);
    try {
      setShowDetectedOverlay(false);
      await i2fApi.updatePreset(preset.id, {
        params,
        regenerate: true,
        reuseFrames,
        skipLocked,
      });
      skipAutoSave.current = true;
      setPreset((p) =>
        p
          ? {
              ...p,
              params,
              status: "running",
              progress: 0,
              statusText: reuseFrames
                ? `准备${skipLocked ? `重算（跳过 ${lockedCount} 个锁定帧）` : "重算"}…`
                : "准备重新切帧…",
            }
          : p
      );
      setDoc((d) =>
        d
          ? {
              ...d,
              presets: d.presets.map((p) =>
                p.id === preset.id
                  ? {
                      ...p,
                      params,
                      status: "running",
                      progress: 0,
                      statusText: reuseFrames ? "准备重算…" : "准备重新切帧…",
                    }
                  : p
              ),
            }
          : d
      );
      showToast(
        reuseFrames
          ? `正在重算全部帧${skipLocked ? `，跳过 ${lockedCount} 个锁定帧` : ""}…`
          : "正在按新参数切帧…"
      );
      await refreshDocSilent();
    } catch (e) {
      showToast(`应用失败：${(e as Error).message}`, "err");
    } finally {
      setActionBusy(false);
    }
  };

  const applyAll = () => {
    if (!preset || !params) return;
    if (cutDirty && lockedCount > 0 && frames.length > 0) {
      setConfirm({
        title: "重新切帧会重建全部帧",
        message: `当前有 ${lockedCount} 个锁定帧。改变切帧方式/网格/识别参数会重新生成所有帧，锁定状态会随新帧重建，无法保留旧画面。`,
        onOk: doApply,
      });
      return;
    }
    void doApply();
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
      | "toggleLock"
      | "flip"
      | "replace"
      | "reorder",
    ids?: number[],
    extra?: { imageId?: number; order?: number[]; flipX?: boolean; durationMs?: number }
  ) => {
    if (!preset) return;
    if (preset.status === "running" || preset.status === "queued") {
      showToast("正在生成帧，完成后再操作", "err");
      return;
    }
    const target = ids?.length
      ? ids
      : selectedFrames.size
      ? [...selectedFrames]
      : previewFrameId
      ? [previewFrameId]
      : frames.map((f) => f.id);
    if (!target.length && !["all", "invert"].includes(action)) {
      showToast("请先选择帧", "err");
      return;
    }
    setActionBusy(true);
    try {
      const p = await i2fApi.framesAction(preset.id, action, target, extra);
      setPreset(p);
      setFrames(p.frames);
      if (!["lock", "unlock", "toggleLock", "flip", "reorder"].includes(action)) {
        setSelectedFrames(new Set());
      }
      setPreviewFrameId((prev) =>
        prev && p.frames.some((f) => f.id === prev) ? prev : p.frames.find((f) => f.included)?.id ?? p.frames[0]?.id ?? null
      );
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
        flip: "已左右翻转",
        replace: "已替换",
        reorder: "已重排",
      };
      showToast(`${labels[action]} ${target.length || p.frames.length} 帧`);
      void refreshDocSilent();
    } catch (e) {
      showToast(`操作失败：${(e as Error).message}`, "err");
    } finally {
      setActionBusy(false);
    }
  };

  const updateFramesProps = async (
    targetFrames: I2FFrame[],
    patch: { flipX?: boolean; durationMs?: number },
    message?: string
  ) => {
    if (!preset || targetFrames.length === 0) return;
    if (preset.status === "running" || preset.status === "queued") {
      showToast("正在生成帧，完成后再操作", "err");
      return;
    }
    setActionBusy(true);
    try {
      const p = await i2fApi.framesAction(
        preset.id,
        "update",
        targetFrames.map((f) => f.id),
        patch
      );
      setPreset(p);
      setFrames(p.frames);
      if (message) showToast(message);
      void refreshDocSilent();
    } catch (e) {
      showToast(`修改帧失败：${(e as Error).message}`, "err");
    } finally {
      setActionBusy(false);
    }
  };

  const updateFrameProps = (frame: I2FFrame, patch: { flipX?: boolean; durationMs?: number }, message?: string) =>
    updateFramesProps([frame], patch, message);

  const confirmDeleteFrames = (ids: number[]) => {
    if (!ids.length) return;
    setConfirm({
      title: `删除 ${ids.length} 帧？`,
      message: "删除后这些帧不会出现在动画里；可以重新应用切帧恢复。",
      danger: true,
      onOk: () => frameAction("delete", ids),
    });
  };

  const selectFrame = (f: I2FFrame, fromSheet = false) => {
    setPreviewFrameId(f.id);
    setFocusedRect(null);
    setFocusedKey(null);
    setAnimPlaying(false);
    const idx = includedFrames.findIndex((x) => x.id === f.id);
    setAnimIndex(idx >= 0 ? idx : 0);
    if (!fromSheet) setShowSheet(false);
  };

  const selectFrameWithClick = (e: React.MouseEvent, f: I2FFrame, index: number) => {
    e.stopPropagation();
    if (e.shiftKey && anchorRef.current !== null) {
      const a = Math.min(anchorRef.current, index);
      const b = Math.max(anchorRef.current, index);
      const next = new Set<number>();
      for (let i = a; i <= b; i++) next.add(frames[i].id);
      setSelectedFrames(next);
    } else if (e.metaKey || e.ctrlKey) {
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
    selectFrame(f);
  };

  const openFrameMenu = (e: React.MouseEvent, f: I2FFrame, index: number) => {
    e.preventDefault();
    e.stopPropagation();
    let list: I2FFrame[];
    if (!selectedFrames.has(f.id)) {
      setSelectedFrames(new Set([f.id]));
      anchorRef.current = index;
      setPreviewFrameId(f.id);
      setShowSheet(false);
      list = [f];
    } else {
      list = frames.filter((x) => selectedFrames.has(x.id));
    }
    setFrameMenu({ x: e.clientX, y: e.clientY, frames: list });
  };

  const toggleLockSelected = () => {
    if (!lockTargetIds.length) {
      showToast("请先选择帧", "err");
      return;
    }
    void frameAction(lockActionIsUnlock ? "unlock" : "lock", lockTargetIds);
  };

  const moveSelected = async (mode: "first" | "prev" | "next" | "last") => {
    if (!preset) return;
    const ids = selectedFrames.size
      ? frames.filter((f) => selectedFrames.has(f.id)).map((f) => f.id)
      : previewFrameId
      ? [previewFrameId]
      : [];
    if (!ids.length) {
      showToast("请先选择帧", "err");
      return;
    }
    const idSet = new Set(ids);
    const remaining = frames.filter((f) => !idSet.has(f.id)).map((f) => f.id);
    const firstIdx = Math.min(...frames.map((f, i) => (idSet.has(f.id) ? i : Number.MAX_SAFE_INTEGER)));
    const lastIdx = Math.max(...frames.map((f, i) => (idSet.has(f.id) ? i : -1)));
    let insert = 0;
    if (mode === "last") insert = remaining.length;
    else if (mode === "prev") insert = Math.max(0, firstIdx - 1);
    else if (mode === "next") insert = Math.min(remaining.length, lastIdx + 2 - ids.length);
    if (mode === "first" && firstIdx === 0) return;
    if (mode === "last" && lastIdx === frames.length - 1) return;
    const order = [...remaining.slice(0, insert), ...ids, ...remaining.slice(insert)];
    await frameAction("reorder", [], { order });
  };

  // ---------------- 拖拽排序 ----------------
  const handleFrameDragStart = (e: React.DragEvent, frame: I2FFrame) => {
    if (preset?.status === "running" || preset?.status === "queued" || actionBusy) {
      e.preventDefault();
      return;
    }
    if ((e.target as HTMLElement).closest("button")) {
      e.preventDefault();
      return;
    }
    const ids = selectedFrames.has(frame.id)
      ? frames.filter((f) => selectedFrames.has(f.id)).map((f) => f.id)
      : [frame.id];
    if (!selectedFrames.has(frame.id)) {
      setSelectedFrames(new Set([frame.id]));
      anchorRef.current = frames.findIndex((f) => f.id === frame.id);
    }
    dragFrameIdsRef.current = ids;
    setDragFrameIds(ids);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", ids.join(","));
  };

  const handleFrameDrop = (e: React.DragEvent, target: I2FFrame) => {
    e.preventDefault();
    e.stopPropagation();
    const ids = dragFrameIdsRef.current;
    setDropFrameId(null);
    setDragFrameIds([]);
    dragFrameIdsRef.current = [];
    if (!preset || !ids.length) return;
    const idSet = new Set(ids);
    if (idSet.has(target.id)) return;
    const fromIdx = Math.min(...frames.map((f, i) => (idSet.has(f.id) ? i : Number.MAX_SAFE_INTEGER)));
    const targetIdx = frames.findIndex((f) => f.id === target.id);
    const moving = frames.filter((f) => idSet.has(f.id)).map((f) => f.id);
    const remaining = frames.filter((f) => !idSet.has(f.id)).map((f) => f.id);
    const targetPos = remaining.indexOf(target.id);
    if (targetPos < 0) return;
    // 往下拖放到目标之后，往上拖放到目标之前，符合网格里的直觉
    const insert = fromIdx < targetIdx ? targetPos + 1 : targetPos;
    const order = [...remaining.slice(0, insert), ...moving, ...remaining.slice(insert)];
    if (order.every((id, i) => id === frames[i]?.id)) return;
    void frameAction("reorder", frames.map((f) => f.id), { order }).then(() => {
      setSelectedFrames(new Set(moving));
    });
  };

  // ---------------- 导出 / 同步 ----------------
  const downloadDocFile = () => {
    if (!doc) return;
    const a = document.createElement("a");
    a.href = i2fApi.docFileUrl(doc.id);
    a.download = `${doc.name}.i2f.json`;
    a.click();
  };

  const downloadZip = () => {
    if (!preset) return;
    const a = document.createElement("a");
    a.href = i2fApi.exportUrl(preset.id);
    a.download = `${preset.name}.zip`;
    a.click();
  };

  const downloadGif = () => {
    if (!preset) return;
    const a = document.createElement("a");
    a.href = i2fApi.gifUrl(preset.id);
    a.download = `${preset.name}.gif`;
    a.click();
  };

  const exportSelectedFrames = async () => {
    const list = selectedFrames.size
      ? frames.filter((f) => selectedFrames.has(f.id))
      : previewFrame
      ? [previewFrame]
      : includedFrames;
    if (!list.length) {
      showToast("没有可导出的帧", "err");
      return;
    }
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      if (!f.url) continue;
      try {
        const res = await fetch(f.url);
        const blob = await res.blob();
        saveAs(blob, `frame_${String(i + 1).padStart(3, "0")}.png`);
      } catch {
        /* ignore */
      }
    }
    showToast(`已导出 ${list.length} 帧 PNG`);
  };

  const syncLibrary = async () => {
    if (!preset) return;
    setActionBusy(true);
    try {
      const r = await i2fApi.sync(preset.id);
      setPreset((p) => (p ? { ...p, ...r.preset, frames: p.frames } : p));
      showToast(`已存入素材库：${r.imageIds.length} 帧`);
      void refreshDocSilent();
    } catch (e) {
      showToast(`存入失败：${(e as Error).message}`, "err");
    } finally {
      setActionBusy(false);
    }
  };

  // ---------------- 文档/预设操作 ----------------
  const renameDoc = () => {
    if (!doc) return;
    setPrompt({
      title: "重命名文件",
      label: "文件名",
      initial: doc.name,
      onOk: async (v) => {
        try {
          await i2fApi.renameDoc(doc.id, v);
          setDoc((d) => (d ? { ...d, name: v } : d));
          await refreshDocs();
          showToast("已重命名");
        } catch (e) {
          showToast(`重命名失败：${(e as Error).message}`, "err");
        }
      },
    });
  };

  const deleteDoc = () => {
    if (!doc) return;
    setConfirm({
      title: `删除文件「${doc.name}」？`,
      message: "文件内的所有切帧预设、原始帧和成品帧都会删除，不影响素材库原图。",
      danger: true,
      onOk: async () => {
        await i2fApi.deleteDoc(doc.id);
        setDoc(null);
        setPreset(null);
        setFrames([]);
        setParams(null);
        setActivePresetId(null);
        await refreshDocs();
        showToast("文件已删除");
      },
    });
  };

  const renamePreset = (p: I2FPreset) => {
    setPrompt({
      title: "重命名预设",
      label: "预设名",
      initial: p.name,
      onOk: async (v) => {
        try {
          await i2fApi.updatePreset(p.id, { name: v });
          await refreshDocSilent();
          if (p.id === activePresetId) setPreset((x) => (x ? { ...x, name: v } : x));
          showToast("已重命名");
        } catch (e) {
          showToast(`重命名失败：${(e as Error).message}`, "err");
        }
      },
    });
  };

  const createPreset = async () => {
    if (!doc) return;
    try {
      const p = await i2fApi.createPreset(doc.id, `帧动画 ${doc.presets.length + 1}`, params || undefined);
      await refreshDocSilent();
      setActivePresetId(p.id);
      await loadPreset(p.id);
      setPreset((x) =>
        x && x.status === "draft" ? { ...x, status: "running", statusText: "准备切帧…", progress: 0 } : x
      );
      showToast("已新建预设");
    } catch (e) {
      showToast(`新建失败：${(e as Error).message}`, "err");
    }
  };

  const duplicatePreset = async (p: I2FPreset) => {
    try {
      const created = await i2fApi.duplicatePreset(p.id);
      await refreshDocSilent();
      setActivePresetId(created.id);
      await loadPreset(created.id);
      showToast(`已复制为「${created.name}」`);
    } catch (e) {
      showToast(`复制失败：${(e as Error).message}`, "err");
    }
  };

  const deletePreset = (p: I2FPreset) => {
    if (p.status === "running" || p.status === "queued") {
      showToast("正在生成帧，完成后再删除预设", "err");
      return;
    }
    setConfirm({
      title: `删除预设「${p.name}」？`,
      message: "这个预设的所有帧会一起删除，不影响文件内的其他预设。",
      danger: true,
      onOk: async () => {
        await i2fApi.deletePreset(p.id);
        const d = await refreshDocSilent();
        const next = d?.presets.find((x) => x.id !== p.id)?.id ?? null;
        if (p.id === activePresetId) {
          if (next) {
            setActivePresetId(next);
            await loadPreset(next);
          } else {
            setActivePresetId(null);
            setPreset(null);
            setFrames([]);
            setParams(null);
          }
        }
        showToast("预设已删除");
      },
    });
  };

  // ---------------- 右侧交互 ----------------
  const handleOverlayClick = (r: OverlayRect) => {
    if (r.frameId) {
      const f = frames.find((x) => x.id === r.frameId);
      if (f) {
        selectFrame(f, true);
        setFocusedKey(r.key);
      }
    } else {
      setFocusedRect({ x: r.x, y: r.y, w: r.w, h: r.h });
      setFocusedKey(r.key);
      setPreviewFrameId(null);
      setPanelTab("matte");
    }
  };

  // ============================================================
  // 无文件 → 欢迎页
  // ============================================================
  if (!doc) {
    return (
      <div className="h-full flex flex-col">
        <TopBar
          doc={null}
          saveState={saveState}
          onNew={() => setImagePickerOpen(true)}
          onOpen={openDocPicker}
          onDownload={undefined}
          onClose={undefined}
        />
        <Welcome
          loading={loading || creating}
          onCreate={() => setImagePickerOpen(true)}
          onOpen={openDocPicker}
        />
        {imagePickerOpen && (
          <ImagePicker
            title="选择素材库图片作为雪碧图"
            onClose={() => setImagePickerOpen(false)}
            onPick={(it) => {
              setImagePickerOpen(false);
              void createFromImage(it.id, it.name.replace(/\.[^.]+$/, ""));
            }}
          />
        )}
        {docPickerOpen && (
          <DocPicker
            docs={docs}
            onClose={() => setDocPickerOpen(false)}
            onOpen={(id) => {
              setDocPickerOpen(false);
              void openDocById(id);
            }}
            onNew={() => {
              setDocPickerOpen(false);
              setImagePickerOpen(true);
            }}
          />
        )}
        {creating && <CreatingOverlay />}
        {toast && <Toast text={toast.text} tone={toast.tone} />}
      </div>
    );
  }

  // ============================================================
  // 主工作区
  // ============================================================
  const title = preset?.status === "running" ? "生成中" : preset ? `${preset.keptCount}/${preset.frameCount} 帧` : "";

  return (
    <div className="h-full flex flex-col">
      <TopBar
        doc={doc}
        saveState={saveState}
        onNew={() => setImagePickerOpen(true)}
        onOpen={openDocPicker}
        onDownload={downloadDocFile}
        onClose={() => {
          setDoc(null);
          setPreset(null);
          setFrames([]);
          setParams(null);
          setActivePresetId(null);
        }}
        onRename={renameDoc}
        onDelete={deleteDoc}
        hasFrames={frames.length > 0}
        onZip={downloadZip}
        onGif={downloadGif}
        onSync={syncLibrary}
        busy={actionBusy || preset?.status === "running"}
      />

      <div className="flex-1 flex min-h-0">
        {/* 左：文件与预设 */}
        <aside className="w-[208px] shrink-0 border-r border-ink-800 bg-ink-950/50 flex flex-col min-h-0">
          <div className="p-2.5 border-b border-ink-800">
            <div className="flex items-start gap-2">
              <div className="w-16 h-16 rounded-md overflow-hidden border border-ink-700 checker-bg shrink-0">
                {doc.sourceUrl ? (
                  <img src={doc.sourceUrl} alt="" className="w-full h-full object-contain" />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-fg-dim">
                    <ImageIcon size={16} />
                  </div>
                )}
              </div>
              <div className="min-w-0">
                <div className="text-[11px] text-fg truncate" title={doc.name}>
                  {doc.name}
                </div>
                <div className="text-[9px] text-fg-dim font-mono mt-0.5">
                  {doc.width}×{doc.height}
                </div>
                <div className="text-[9px] text-fg-dim mt-0.5">
                  {doc.presetCount} 个预设
                </div>
              </div>
            </div>
          </div>

          <div className="px-2.5 py-2 border-b border-ink-800 flex items-center gap-2">
            <Layers size={12} className="text-accent" />
            <span className="text-[11px] font-medium">切帧预设</span>
            <span className="text-[9px] font-mono text-fg-dim">{doc.presets.length}</span>
            <div className="flex-1" />
            <button
              type="button"
              className="p-1 rounded hover:bg-ink-800 text-fg-dim hover:text-fg"
              title="新建预设"
              onClick={() => void createPreset()}
            >
              <Plus size={14} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto py-1">
            {doc.presets.map((p) => {
              const row =
                p.id === activePresetId && preset
                  ? {
                      ...p,
                      status: preset.status,
                      statusText: preset.statusText,
                      progress: preset.progress,
                      frameCount: preset.frameCount,
                      keptCount: preset.keptCount,
                      outWidth: preset.outWidth,
                      outHeight: preset.outHeight,
                    }
                  : p;
              return (
              <PresetRow
                key={p.id}
                preset={row}
                active={p.id === activePresetId}
                onClick={() => {
                  setActivePresetId(p.id);
                  void loadPreset(p.id);
                }}
                onDoubleClick={() => renamePreset(p)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setPresetMenu({ x: e.clientX, y: e.clientY, preset: p });
                }}
              />
              );
            })}
            {doc.presets.length === 0 && (
              <div className="text-center text-[10px] text-fg-dim py-8 leading-relaxed">
                还没有预设
                <br />
                点 + 新建一套切帧
              </div>
            )}
            <button
              type="button"
              onClick={() => void createPreset()}
              className="mx-2 mt-2 w-[calc(100%-16px)] py-1.5 rounded border border-dashed border-ink-700 text-[10px] text-fg-dim hover:text-fg hover:border-ink-600 flex items-center justify-center gap-1"
            >
              <Plus size={11} /> 新建切帧预设
            </button>
          </div>

          <div className="p-2.5 border-t border-ink-800 text-[9px] text-fg-dim leading-relaxed">
            一张雪碧图 = 一个文件 + 多套切帧预设。
            <br />
            自动识别和网格切分可并存，互不覆盖。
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
                <span className="text-[9px] font-mono text-fg-dim">{title}</span>
              </div>

              <div className="px-2 py-1.5 border-b border-ink-800 flex items-center gap-1 bg-ink-950/60">
                <PanelTab
                  active={panelTab === "cut"}
                  onClick={() => setPanelTab("cut")}
                  icon={<Grid3x3 size={11} />}
                  label="切帧"
                  dirty={cutDirty}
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
                {panelTab === "cut" && (
                  <>
                    <div className="flex items-center bg-ink-900 border border-ink-700 rounded p-0.5">
                      {(["auto", "grid"] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => patchParams({ mode: m })}
                          className={`flex-1 py-1 rounded text-[10px] ${
                            params.mode === m ? "bg-accent text-ink-950 font-medium" : "text-fg-dim hover:text-fg"
                          }`}
                        >
                          {m === "auto" ? "自动识别帧" : "网格切分"}
                        </button>
                      ))}
                    </div>

                    {params.mode === "auto" ? (
                      <>
                        <div className="text-[9px] text-fg-dim leading-relaxed">
                          自动扫描透明/纯色分隔，把一整张动作帧拆成独立帧。角色贴在一起时可以把「分隔阈值」调小。
                        </div>
                        <SliderField
                          label="分隔阈值"
                          value={params.gap}
                          min={0}
                          max={40}
                          step={1}
                          unit="px"
                          onChange={(v) => patchParams({ gap: v })}
                          hint="两帧之间至少留多宽的空白才算分开。越小越容易把贴在一起的帧拆开。"
                        />
                        <SliderField
                          label="透明阈值"
                          value={params.alphaThreshold}
                          min={0}
                          max={64}
                          step={1}
                          onChange={(v) => patchParams({ alphaThreshold: v })}
                          hint="alpha 低于此值视为背景。透明底雪碧图保持 8 即可。"
                        />
                        <SliderField
                          label="最小碎片面积"
                          value={params.minArea}
                          min={16}
                          max={2000}
                          step={16}
                          unit="px²"
                          onChange={(v) => patchParams({ minArea: v })}
                          hint="过滤灰尘、签名等小碎片，避免被当成一帧。"
                        />
                        <div className="flex items-center gap-2 text-[10px]">
                          <span className="text-fg-dim">
                            {detecting
                              ? "识别中…"
                              : detected
                              ? `检测到 ${detected.rects.length} 帧`
                              : detectError
                              ? "识别失败"
                              : !cutDirty && frames.length > 0
                              ? `已应用切帧 · ${frames.length} 帧`
                              : "等待识别"}
                          </span>
                          <div className="flex-1" />
                          <button
                            type="button"
                            className="text-fg-dim hover:text-accent disabled:opacity-40"
                            onClick={() => void runDetectNow()}
                            disabled={detecting}
                          >
                            重新识别
                          </button>
                          {detected && (
                            <button
                              type="button"
                              className="text-accent hover:underline"
                              onClick={fillGridFromSuggestion}
                              title="把识别到的行列/尺寸填进网格模式"
                            >
                              用结果填网格
                            </button>
                          )}
                        </div>
                        {detectError && <div className="text-[9px] text-red-300">{detectError}</div>}
                        {detected && detected.total > detected.rects.length && (
                          <div className="text-[9px] text-fg-dim">
                            共识别 {detected.total} 帧，当前起始帧/数量只取其中 {detected.rects.length} 帧。
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        <div className="grid grid-cols-2 gap-2">
                          <NumField
                            label="列数"
                            value={params.cols}
                            min={1}
                            max={64}
                            step={1}
                            onChange={(v) => patchParams({ cols: v })}
                          />
                          <NumField
                            label="行数"
                            value={params.rows}
                            min={1}
                            max={64}
                            step={1}
                            onChange={(v) => patchParams({ rows: v })}
                          />
                          <NumField
                            label="单帧宽（0=均分）"
                            value={params.frameW}
                            min={0}
                            max={8192}
                            step={1}
                            onChange={(v) => patchParams({ frameW: v })}
                          />
                          <NumField
                            label="单帧高（0=均分）"
                            value={params.frameH}
                            min={0}
                            max={8192}
                            step={1}
                            onChange={(v) => patchParams({ frameH: v })}
                          />
                          <NumField
                            label="外边距"
                            value={params.margin}
                            min={0}
                            max={512}
                            step={1}
                            onChange={(v) => patchParams({ margin: v })}
                          />
                          <NumField
                            label="格子间隙"
                            value={params.spacing}
                            min={0}
                            max={256}
                            step={1}
                            onChange={(v) => patchParams({ spacing: v })}
                          />
                          <NumField
                            label="起始格（0 基）"
                            value={params.start}
                            min={0}
                            max={9999}
                            step={1}
                            onChange={(v) => patchParams({ start: v })}
                          />
                          <NumField
                            label="数量（0=全部）"
                            value={params.count}
                            min={0}
                            max={9999}
                            step={1}
                            onChange={(v) => patchParams({ count: v })}
                          />
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            className="btn-ghost h-6 px-2 text-[10px] flex items-center gap-1"
                            onClick={distributeGrid}
                          >
                            <Maximize2 size={10} /> 按图片均分格子
                          </button>
                          <label className="text-[10px] text-fg-dim ml-auto flex items-center gap-1">
                            顺序
                            <select
                              value={params.order}
                              onChange={(e) => patchParams({ order: e.target.value as SheetParams["order"] })}
                              className="bg-ink-900 border border-ink-700 rounded px-1.5 py-1 text-[10px] text-fg"
                            >
                              <option value="row">按行</option>
                              <option value="column">按列</option>
                            </select>
                          </label>
                        </div>
                        <div className="text-[9px] text-fg-dim leading-relaxed">
                          每一格尺寸一致时用网格切分最稳。先填列数/行数，再点「按图片均分格子」。
                        </div>
                      </>
                    )}

                    <div className="h-px bg-ink-800" />
                    <div className="grid grid-cols-2 gap-2 text-[10px] text-fg-dim">
                      <div className="px-2 py-1.5 rounded bg-ink-900/70 border border-ink-800">
                        源图
                        <div className="text-fg font-mono mt-0.5">
                          {srcW}×{srcH}
                        </div>
                      </div>
                      <div className="px-2 py-1.5 rounded bg-ink-900/70 border border-ink-800">
                        预计帧数
                        <div className="text-fg font-mono mt-0.5">{overlayRects.length}</div>
                      </div>
                    </div>
                  </>
                )}

                {panelTab === "matte" && (
                  <>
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
                      {previewFrame?.locked && !liveFrameBusy && (
                        <span className="text-amber-300 flex items-center gap-1" title="锁定帧不会被「应用到全部帧」修改">
                          <Lock size={9} /> 已锁定，应用时跳过
                        </span>
                      )}
                      {previewBusy && !liveFrameBusy && (
                        <span className="text-accent flex items-center gap-1">
                          <Loader2 size={9} className="animate-spin-slow" /> 更新中
                        </span>
                      )}
                    </div>

                    <div className="rounded-lg overflow-hidden border border-ink-700 bg-ink-900 relative">
                      <div
                        ref={attachPreviewWheel}
                        className={`h-[clamp(220px,28vh,300px)] overflow-hidden flex items-center justify-center overscroll-contain touch-none ${previewBg} ${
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
                            <ImageIcon size={16} />
                            {previewError ? "预览失败" : previewBusy ? "计算中…" : "等待预览"}
                          </div>
                        )}
                      </div>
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
                              previewBg === bg ? "border-accent" : "border-ink-600"
                            } ${bg === "checker" ? "checker-bg" : bg === "dark" ? "bg-ink-950" : "bg-white"}`}
                            title={bg === "checker" ? "棋盘格" : bg === "dark" ? "深色" : "白色"}
                          />
                        ))}
                      </div>
                    </div>

                    <Toggle
                      label="启用抠图（去背景）"
                      checked={params.matteEnabled}
                      onChange={(v) => patchParams({ matteEnabled: v })}
                    />

                    <div className="flex items-center gap-2">
                      <div className="flex items-center bg-ink-900 border border-ink-700 rounded p-0.5 flex-1">
                        {(["basic", "quality"] as const).map((m) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => patchMatte({ engine: m })}
                            className={`flex-1 py-1 rounded text-[10px] ${
                              params.matte.engine === m
                                ? "bg-accent text-ink-950 font-medium"
                                : "text-fg-dim hover:text-fg"
                            }`}
                          >
                            {m === "basic" ? "基础（推荐）" : "精细 V2"}
                          </button>
                        ))}
                      </div>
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
                            matteEnabled: true,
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
                      >
                        <RefreshCw size={9} /> 恢复推荐
                      </button>
                    </div>

                    <SliderField
                      label="背景容差"
                      value={params.matte.bgTolerance}
                      min={4}
                      max={80}
                      step={1}
                      onChange={(v) => patchMatte({ bgTolerance: v })}
                      hint="纯净背景保持 50 左右；渐变/压缩噪点调高。"
                    />
                    <SliderField
                      label="白边清除"
                      value={params.matte.whiteKill}
                      min={0}
                      max={100}
                      step={1}
                      onChange={(v) => patchMatte({ whiteKill: v })}
                      hint="去掉背景残留的一圈白边。"
                    />
                    <SliderField
                      label="边缘收缩"
                      value={params.matte.erode}
                      min={0}
                      max={3}
                      step={1}
                      unit="px"
                      onChange={(v) => patchMatte({ erode: v })}
                      hint="向内收 1px 可以进一步去白边。"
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
                      hint="清除远离主体的孤立小点。"
                    />
                    <Toggle
                      label="只保留最大主体（会删分离手脚）"
                      checked={params.matte.keepLargest}
                      onChange={(v) => patchMatte({ keepLargest: v })}
                    />
                    <div className="text-[9px] text-fg-dim/70">
                      透明底雪碧图通常不用开启抠图；纯色背景素材开启后调「背景容差」即可。
                    </div>
                  </>
                )}

                {panelTab === "output" && (
                  <>
                    <div className="flex items-center bg-ink-900 border border-ink-700 rounded p-0.5">
                      {(["cell", "union", "perFrame"] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => patchParams({ cropMode: m })}
                          className={`flex-1 py-1 rounded text-[10px] ${
                            params.cropMode === m ? "bg-accent text-ink-950 font-medium" : "text-fg-dim hover:text-fg"
                          }`}
                        >
                          {m === "cell" ? "原始格子" : m === "union" ? "统一画布" : "逐帧紧凑"}
                        </button>
                      ))}
                    </div>
                    <div className="text-[9px] text-fg-dim leading-relaxed">
                      {params.cropMode === "cell"
                        ? "保持每格原始大小和位置，最稳，适合规则雪碧图。"
                        : params.cropMode === "union"
                        ? "裁掉所有帧共有的透明边，统一画布，适合动作范围变化大的动画。"
                        : "每帧裁到最小内容，再放进统一画布。画面更满，但相对大小会变化。"}
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <NumField
                        label="画布边距"
                        value={params.padding}
                        min={0}
                        max={128}
                        step={1}
                        onChange={(v) => patchParams({ padding: v })}
                      />
                      <NumField
                        label="帧率"
                        value={params.fps}
                        min={1}
                        max={60}
                        step={1}
                        onChange={(v) => patchParams({ fps: v })}
                      />
                      <NumField
                        label="输出宽（0=自动）"
                        value={params.outWidth}
                        min={0}
                        max={8192}
                        step={2}
                        onChange={(v) => patchParams({ outWidth: v })}
                      />
                      <NumField
                        label="输出高（0=自动）"
                        value={params.outHeight}
                        min={0}
                        max={8192}
                        step={2}
                        onChange={(v) => patchParams({ outHeight: v })}
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <label className="text-[10px] text-fg-dim">
                        缩放方式
                        <select
                          value={params.fit}
                          onChange={(e) => patchParams({ fit: e.target.value as SheetParams["fit"] })}
                          className="mt-1 w-full bg-ink-900 border border-ink-700 rounded px-1.5 py-1 text-[10px] text-fg"
                        >
                          <option value="contain">等比缩放</option>
                          <option value="stretch">拉伸填满</option>
                        </select>
                      </label>
                      <label className="text-[10px] text-fg-dim">
                        垂直对齐
                        <select
                          value={params.alignY}
                          onChange={(e) => patchParams({ alignY: e.target.value as SheetParams["alignY"] })}
                          className="mt-1 w-full bg-ink-900 border border-ink-700 rounded px-1.5 py-1 text-[10px] text-fg"
                        >
                          <option value="bottom">底部（脚底）</option>
                          <option value="center">居中</option>
                          <option value="top">顶部</option>
                        </select>
                      </label>
                    </div>

                    <div className="rounded bg-ink-900/70 border border-ink-800 p-2 text-[10px] text-fg-dim leading-relaxed">
                      <div className="flex justify-between">
                        <span>单格尺寸</span>
                        <span className="font-mono text-fg">
                          {preset.cellWidth || "—"}×{preset.cellHeight || "—"}
                        </span>
                      </div>
                      <div className="flex justify-between mt-1">
                        <span>输出尺寸</span>
                        <span className="font-mono text-fg">
                          {preset.outWidth || "自动"}×{preset.outHeight || "自动"}
                        </span>
                      </div>
                      <div className="flex justify-between mt-1">
                        <span>帧数 / 帧率</span>
                        <span className="font-mono text-fg">
                          {preset.keptCount} 帧 · {params.fps}fps
                        </span>
                      </div>
                    </div>
                  </>
                )}
              </div>

              <div className="p-2 pb-3 border-t border-ink-800 bg-ink-950/80">
                {lockedCount > 0 && !cutDirty && (
                  <div className="mb-1.5 text-[9px] text-amber-200/80 flex items-center gap-1">
                    <Lock size={9} /> 已锁定 {lockedCount} 帧，应用时会跳过
                  </div>
                )}
                <button
                  type="button"
                  className="w-full h-9 rounded-md bg-accent text-ink-950 text-xs font-medium flex items-center justify-center gap-2 disabled:opacity-40"
                  disabled={actionBusy || preset.status === "running" || !params}
                  onClick={applyAll}
                >
                  {preset.status === "running" ? (
                    <>
                      <Loader2 size={13} className="animate-spin-slow" /> {preset.statusText || "生成中…"}
                    </>
                  ) : (
                    <>
                      <Wand2 size={13} /> {applyButtonLabel()}
                    </>
                  )}
                </button>
              </div>
            </>
          )}
        </section>

        {/* 右：预览 + 帧列表 */}
        <main className="flex-1 min-w-0 flex flex-col min-h-0">
          <div className="shrink-0 border-b border-ink-800">
            <div className="h-8 px-3 flex items-center gap-2 border-b border-ink-800">
              <button
                type="button"
                onClick={() => setShowSheet(true)}
                className={`px-2.5 py-1 rounded text-[10px] flex items-center gap-1 ${
                  showSheet ? "bg-accent text-ink-950 font-medium" : "text-fg-dim hover:text-fg"
                }`}
              >
                <Grid3x3 size={11} /> 雪碧图
              </button>
              <button
                type="button"
                onClick={() => setShowSheet(false)}
                className={`px-2.5 py-1 rounded text-[10px] flex items-center gap-1 ${
                  !showSheet ? "bg-accent text-ink-950 font-medium" : "text-fg-dim hover:text-fg"
                }`}
              >
                <Play size={11} /> 帧动画
              </button>
              <div className="flex-1" />
              <span className="text-[9px] text-fg-dim font-mono">
                {srcW}×{srcH} · {overlayRects.length} 帧
              </span>
            </div>

            <div className="p-3">
              {showSheet ? (
                <div
                  ref={sheetViewportRef}
                  className="relative h-[clamp(250px,38vh,430px)] rounded-lg border border-ink-700 bg-[#0b0c10] overflow-hidden flex items-center justify-center"
                  onPointerDown={(e) => {
                    if (sheetZoom <= 1) return;
                    if ((e.target as HTMLElement).closest("button")) return;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    sheetDragRef.current = { x: e.clientX, y: e.clientY, panX: sheetPan.x, panY: sheetPan.y };
                  }}
                  onPointerMove={(e) => {
                    const d = sheetDragRef.current;
                    if (!d) return;
                    setSheetPan({ x: d.panX + e.clientX - d.x, y: d.panY + e.clientY - d.y });
                  }}
                  onPointerUp={() => {
                    sheetDragRef.current = null;
                  }}
                  onPointerCancel={() => {
                    sheetDragRef.current = null;
                  }}
                  onDoubleClick={(e) => {
                    if ((e.target as HTMLElement).closest("button")) return;
                    setSheetZoom(1);
                    setSheetPan({ x: 0, y: 0 });
                  }}
                >
                  {srcW > 0 && srcH > 0 && doc.sourceUrl ? (
                    <div
                      ref={attachSheetWheel}
                      className="relative shrink-0"
                      style={{
                        width: sheetDispW,
                        height: sheetDispH,
                        transform: `translate(${sheetPan.x}px, ${sheetPan.y}px) scale(${sheetZoom})`,
                        transition: sheetDragRef.current ? "none" : "transform 80ms linear",
                      }}
                    >
                      <img
                        src={doc.sourceUrl}
                        alt="雪碧图"
                        draggable={false}
                        className="absolute inset-0 w-full h-full select-none"
                      />
                      {overlayRects.map((r) => {
                        const active =
                          (r.frameId && previewFrameId === r.frameId) ||
                          (focusedKey !== null && focusedKey === r.key);
                        return (
                          <button
                            key={r.key}
                            type="button"
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOverlayClick(r);
                            }}
                            className={`absolute border transition-colors ${
                              active
                                ? "border-accent bg-accent/15 z-10"
                                : r.included === false
                                ? "border-amber-400/45 hover:border-amber-300"
                                : "border-white/50 hover:border-accent/90 hover:bg-accent/5"
                            }`}
                            style={{
                              left: `${(r.x / srcW) * 100}%`,
                              top: `${(r.y / srcH) * 100}%`,
                              width: `${(r.w / srcW) * 100}%`,
                              height: `${(r.h / srcH) * 100}%`,
                            }}
                            title={`#${r.label} · ${r.w}×${r.h}`}
                          >
                            <span className="absolute -top-0.5 left-0 px-1 text-[8px] leading-tight bg-ink-950/90 text-fg-muted border-r border-b border-white/20 rounded-br">
                              {r.label}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="text-[11px] text-fg-dim flex flex-col items-center gap-2">
                      <Loader2 size={18} className="animate-spin-slow text-accent" />
                      正在准备源图…
                    </div>
                  )}

                  <div className="absolute top-2 right-2 flex items-center gap-1 bg-ink-950/80 rounded border border-ink-700 px-1 py-0.5">
                    <button
                      type="button"
                      className="p-1 text-fg-dim hover:text-fg"
                      onClick={() => {
                        setSheetZoom(1);
                        setSheetPan({ x: 0, y: 0 });
                      }}
                      title="适应窗口"
                    >
                      <Maximize2 size={11} />
                    </button>
                    <button
                      type="button"
                      className="p-1 text-fg-dim hover:text-fg"
                      onClick={() => setSheetZoom((z) => Math.max(0.6, +(z - 0.25).toFixed(2)))}
                    >
                      <ZoomOut size={11} />
                    </button>
                    <span className="text-[9px] font-mono w-9 text-center">{Math.round(sheetZoom * 100)}%</span>
                    <button
                      type="button"
                      className="p-1 text-fg-dim hover:text-fg"
                      onClick={() => setSheetZoom((z) => Math.min(10, +(z + 0.25).toFixed(2)))}
                    >
                      <ZoomIn size={11} />
                    </button>
                  </div>
                  <div className="absolute bottom-2 left-2 text-[9px] text-fg-dim/70 bg-ink-950/70 px-1.5 py-0.5 rounded">
                    滚轮缩放 · 拖动平移 · 点框选帧
                  </div>
                  {detecting && (
                    <div className="absolute top-2 left-2 text-[9px] text-accent bg-ink-950/80 px-2 py-1 rounded flex items-center gap-1">
                      <Loader2 size={9} className="animate-spin-slow" /> 识别中…
                    </div>
                  )}
                </div>
              ) : (
                <div className="h-[clamp(250px,38vh,430px)] rounded-lg border border-ink-700 bg-ink-900 flex flex-col">
                  <div className="flex-1 checker-bg flex items-center justify-center overflow-hidden">
                    {currentAnimFrame?.url ? (
                      <img
                        src={currentAnimFrame.url}
                        alt=""
                        draggable={false}
                        className="max-w-full max-h-full object-contain"
                      />
                    ) : (
                      <div className="text-[11px] text-fg-dim flex flex-col items-center gap-2">
                        <Grid3x3 size={20} />
                        {preset?.status === "running" ? "正在切帧…" : "还没有可播放的帧"}
                      </div>
                    )}
                  </div>
                  <div className="h-9 px-2 border-t border-ink-800 flex items-center gap-2">
                    <button
                      type="button"
                      className="w-6 h-6 rounded bg-accent text-ink-950 flex items-center justify-center disabled:opacity-40"
                      disabled={includedFrames.length < 2}
                      onClick={() => setAnimPlaying((v) => !v)}
                    >
                      {animPlaying ? <Pause size={12} /> : <Play size={12} />}
                    </button>
                    <button
                      type="button"
                      className="text-fg-dim hover:text-fg disabled:opacity-30"
                      disabled={!includedFrames.length}
                      onClick={() =>
                        setAnimIndex((i) => (i - 1 + includedFrames.length) % Math.max(1, includedFrames.length))
                      }
                    >
                      <ChevronLeft size={15} />
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(0, includedFrames.length - 1)}
                      value={Math.min(animIndex, Math.max(0, includedFrames.length - 1))}
                      onChange={(e) => setAnimIndex(Number(e.target.value))}
                      className="flex-1 h-1 accent-[#c8f751]"
                    />
                    <button
                      type="button"
                      className="text-fg-dim hover:text-fg disabled:opacity-30"
                      disabled={!includedFrames.length}
                      onClick={() => setAnimIndex((i) => (i + 1) % Math.max(1, includedFrames.length))}
                    >
                      <ChevronRight size={15} />
                    </button>
                    <span className="text-[9px] font-mono text-fg-dim w-16 text-right">
                      {includedFrames.length ? `${Math.min(animIndex + 1, includedFrames.length)}/${includedFrames.length}` : "0/0"}
                    </span>
                    <span className="text-[9px] font-mono text-fg-dim">{params.fps}fps</span>
                    <span className="text-[9px] font-mono text-fg-dim">
                      {preset.outWidth || "auto"}×{preset.outHeight || "auto"}
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* 帧列表 */}
          <div className="flex-1 min-h-0 flex flex-col">
            <div className="px-3 py-1.5 border-b border-ink-800 flex items-center gap-2 text-[10px]">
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
            <div className="px-3 py-1 flex items-center gap-1">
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
                onClick={() => void frameAction("include")}
              >
                <Eye size={10} /> 启用
              </button>
              <button
                type="button"
                className="btn-ghost h-6 flex-1 px-1 text-[10px] justify-center whitespace-nowrap"
                disabled={!selectedFrames.size}
                onClick={() => void frameAction("exclude")}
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
                title="锁定后「应用到全部帧」会跳过这些帧"
              >
                {lockActionIsUnlock ? <Unlock size={10} /> : <Lock size={10} />}
                {lockActionIsUnlock ? "解锁" : "锁定"}
              </button>
              <button
                type="button"
                className="btn-ghost h-6 flex-1 px-1 text-[10px] justify-center whitespace-nowrap"
                disabled={!lockTargetIds.length || actionBusy}
                onClick={() => confirmDeleteFrames(lockTargetIds)}
                title="删除所选帧"
              >
                <Trash2 size={10} /> 删除
              </button>
            </div>

            <div className="px-3 pb-1 text-[9px] text-fg-dim/60">
              拖动帧可排序 · Ctrl / Shift 多选后拖动整组 · 多选可批量设时长
            </div>

            {editFrames.length > 0 && (
              <div className="mx-3 mb-1 px-2 py-1.5 rounded-md border border-ink-800 bg-ink-900/60 flex items-center gap-2 text-[9px] flex-wrap">
                <span className="text-fg-muted font-mono shrink-0">
                  {editFrames.length > 1 ? `已选 ${editFrames.length} 帧` : `当前 #${editFrames[0].idx + 1}`}
                </span>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => {
                    if (editFrames.length === 1) {
                      void updateFrameProps(
                        editFrames[0],
                        { flipX: !editFrames[0].flipX },
                        editFrames[0].flipX ? "已恢复原方向" : "已左右翻转"
                      );
                    } else {
                      void frameAction("flip", editFrames.map((f) => f.id));
                    }
                  }}
                  className={`h-6 px-1.5 rounded border flex items-center gap-1 shrink-0 ${
                    editFrames.every((f) => f.flipX)
                      ? "border-accent/60 bg-accent/10 text-accent"
                      : "border-ink-700 text-fg-dim hover:text-fg"
                  }`}
                  title="左右翻转所选帧（导出和动画都会生效）"
                >
                  <FlipHorizontal size={10} />
                  {editFrames.length === 1
                    ? editFrames[0].flipX
                      ? "已翻转 · 点击恢复"
                      : "左右翻转"
                    : editFrames.every((f) => f.flipX)
                    ? "恢复所选"
                    : "翻转所选"}
                </button>
                <span className="text-fg-dim shrink-0">时长</span>
                <input
                  key={`dur-${editFrames.map((f) => f.id).join("-")}-${[...editDurationValues].join(",")}`}
                  type="number"
                  min={0}
                  max={60000}
                  step={10}
                  defaultValue={
                    editDurationValues.size === 1
                      ? editFrames.length > 1
                        ? String(editFrames[0].durationMs)
                        : editFrames[0].durationMs || ""
                      : ""
                  }
                  placeholder={
                    editDurationValues.size > 1
                      ? "多值"
                      : String(Math.round(1000 / Math.max(1, params?.fps || 12)))
                  }
                  onBlur={(e) => {
                    const raw = e.currentTarget.value.trim();
                    if (!raw && editDurationValues.size > 1) return;
                    const v = Math.max(0, Math.min(60000, Math.round(Number(raw) || 0)));
                    const changed = editFrames.filter((f) => f.durationMs !== v);
                    if (changed.length)
                      void updateFramesProps(
                        changed,
                        { durationMs: v },
                        v > 0
                          ? `已将 ${changed.length} 帧时长设为 ${v}ms`
                          : `已将 ${changed.length} 帧恢复为跟随全局 fps`
                      );
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                    if (e.key === "Escape") {
                      e.currentTarget.value =
                        editDurationValues.size === 1 && editFrames[0].durationMs
                          ? String(editFrames[0].durationMs)
                          : "";
                      e.currentTarget.blur();
                    }
                  }}
                  className="w-14 h-6 px-1 rounded border border-ink-700 bg-ink-950 text-fg font-mono text-[9px] outline-none focus:border-accent/60"
                  title="所选帧统一显示的时长；留空或 0 表示跟随全局 fps。多选直接填一个值会批量应用。"
                />
                <span className="text-fg-dim shrink-0">ms</span>
                <span className="text-fg-dim/60 truncate">
                  {editFrames.length > 1 ? "多选统一设置" : `0 = 跟随 ${params?.fps || 12}fps`}
                </span>
                <div className="flex-1" />
                {editFrames.length === 1 && editFrames[0].durationMs > 0 && (
                  <span className="text-accent/90 font-mono shrink-0">单帧覆盖</span>
                )}
                {editFrames.length > 1 && (
                  <span className="text-sky-300/80 font-mono shrink-0">批量</span>
                )}
              </div>
            )}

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
                  <Grid3x3 size={22} />
                  <div className="text-[11px]">
                    {preset?.status === "running" ? "正在切帧，请稍候…" : "这个预设还没有帧"}
                  </div>
                  {preset?.status !== "running" && (
                    <button type="button" className="btn-primary h-7 px-3 text-[10px]" onClick={applyAll}>
                      <Wand2 size={11} /> 开始切帧
                    </button>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-[repeat(auto-fill,minmax(94px,1fr))] gap-2">
                  {frames.map((f, index) => (
                    <FrameCard
                      key={f.id}
                      frame={f}
                      selected={selectedFrames.has(f.id)}
                      previewing={previewFrameId === f.id}
                      onClick={(e) => selectFrameWithClick(e, f, index)}
                      onDoubleClick={() => {
                        setPreviewFrameId(f.id);
                        void frameAction(f.included ? "exclude" : "include", [f.id]);
                      }}
                      onContextMenu={(e) => openFrameMenu(e, f, index)}
                      onToggleLock={() => void frameAction(f.locked ? "unlock" : "lock", [f.id])}
                      dragging={dragFrameIds.includes(f.id)}
                      dropTarget={dropFrameId === f.id}
                      onDragStart={(e) => handleFrameDragStart(e, f)}
                      onDragOver={(e) => {
                        if (!dragFrameIdsRef.current.length) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = "move";
                        if (dropFrameId !== f.id) setDropFrameId(f.id);
                      }}
                      onDragLeave={() => setDropFrameId((prev) => (prev === f.id ? null : prev))}
                      onDrop={(e) => handleFrameDrop(e, f)}
                      onDragEnd={() => {
                        setDragFrameIds([]);
                        setDropFrameId(null);
                        dragFrameIdsRef.current = [];
                      }}
                    />
                  ))}
                </div>
              )}
            </div>

            {preset && (
              <div className="px-3 py-1.5 border-t border-ink-800 flex items-center gap-2 text-[9px] text-fg-dim">
                <StatusBadge status={preset.status} />
                <span className="truncate">
                  {preset.statusText && !["就绪", "完成"].includes(preset.statusText) ? preset.statusText : ""}
                </span>
                {preset.status === "running" && (
                  <div className="flex-1 max-w-[180px] h-1 bg-ink-800 rounded-full overflow-hidden">
                    <div className="h-full bg-accent" style={{ width: `${Math.round(preset.progress)}%` }} />
                  </div>
                )}
                <div className="flex-1" />
                <span>输出 {preset.outWidth || "auto"}×{preset.outHeight || "auto"}</span>
                <span>·</span>
                <span>{preset.keptCount} 帧启用</span>
              </div>
            )}
          </div>
        </main>
      </div>

      {toast && <Toast text={toast.text} tone={toast.tone} />}
      {confirm && (
        <ConfirmModal
          title={confirm.title}
          message={confirm.message}
          danger={confirm.danger}
          onCancel={() => setConfirm(null)}
          onOk={async () => {
            const fn = confirm.onOk;
            setConfirm(null);
            await fn();
          }}
        />
      )}
      {prompt && (
        <PromptDialog
          title={prompt.title}
          label={prompt.label}
          initial={prompt.initial}
          onCancel={() => setPrompt(null)}
          onOk={(v) => {
            setPrompt(null);
            prompt.onOk(v);
          }}
        />
      )}
      {docPickerOpen && (
        <DocPicker
          docs={docs}
          onClose={() => setDocPickerOpen(false)}
          onOpen={(id) => {
            setDocPickerOpen(false);
            void openDocById(id);
          }}
          onNew={() => {
            setDocPickerOpen(false);
            setImagePickerOpen(true);
          }}
        />
      )}
      {imagePickerOpen && (
        <ImagePicker
          title={replaceIds.length ? "选择素材库图片替换所选帧" : "选择素材库图片作为雪碧图"}
          onClose={() => {
            setImagePickerOpen(false);
            setReplaceIds([]);
          }}
          onPick={(it) => {
            setImagePickerOpen(false);
            if (replaceIds.length) {
              const ids = replaceIds;
              setReplaceIds([]);
              void frameAction("replace", ids, { imageId: it.id });
            } else {
              void createFromImage(it.id, it.name.replace(/\.[^.]+$/, ""));
            }
          }}
        />
      )}

      {presetMenu &&
        createPortal(
          <>
            <div
              className="fixed inset-0 z-[55]"
              onClick={() => setPresetMenu(null)}
              onContextMenu={(e) => {
                e.preventDefault();
                setPresetMenu(null);
              }}
            />
            <div
              className="fixed z-[60] w-[200px] py-1 rounded-lg border border-ink-700 bg-[#0d0f14] shadow-2xl text-xs"
              style={{
                left: Math.min(presetMenu.x, window.innerWidth - 210),
                top: Math.max(8, Math.min(presetMenu.y, window.innerHeight - 260)),
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <MenuItem
                icon={<Pencil size={11} />}
                label="重命名"
                onClick={() => {
                  const p = presetMenu.preset;
                  setPresetMenu(null);
                  renamePreset(p);
                }}
              />
              <MenuItem
                icon={<Copy size={11} />}
                label="复制预设"
                onClick={() => {
                  const p = presetMenu.preset;
                  setPresetMenu(null);
                  void duplicatePreset(p);
                }}
              />
              <MenuSep />
              <MenuItem
                icon={<Trash2 size={11} />}
                label="删除预设"
                danger
                onClick={() => {
                  const p = presetMenu.preset;
                  setPresetMenu(null);
                  deletePreset(p);
                }}
              />
            </div>
          </>,
          document.body
        )}

      {frameMenu &&
        createPortal(
          <>
            <div className="fixed inset-0 z-[55]" onClick={() => setFrameMenu(null)} />
            <FrameContextMenu
              x={frameMenu.x}
              y={frameMenu.y}
              count={frameMenu.frames.length}
              allCount={frames.length}
              onClose={() => setFrameMenu(null)}
              onPreview={() => {
                const f = frameMenu.frames[0];
                setPreviewFrameId(f.id);
                setShowSheet(false);
                const idx = includedFrames.findIndex((x) => x.id === f.id);
                if (idx >= 0) setAnimIndex(idx);
              }}
              onToggleLock={() => {
                const ids = frameMenu.frames.map((f) => f.id);
                const allLocked = frameMenu.frames.every((f) => f.locked);
                setFrameMenu(null);
                void frameAction(allLocked ? "unlock" : "lock", ids);
              }}
              onFlip={() => {
                const ids = frameMenu.frames.map((f) => f.id);
                setFrameMenu(null);
                void frameAction("flip", ids);
              }}
              onInclude={() => {
                const ids = frameMenu.frames.map((f) => f.id);
                setFrameMenu(null);
                void frameAction("include", ids);
              }}
              onExclude={() => {
                const ids = frameMenu.frames.map((f) => f.id);
                setFrameMenu(null);
                void frameAction("exclude", ids);
              }}
              onKeepOnly={() => {
                const ids = frameMenu.frames.map((f) => f.id);
                setFrameMenu(null);
                void frameAction("keepOnly", ids);
              }}
              onInvert={() => {
                setFrameMenu(null);
                void frameAction("invert");
              }}
              onAll={() => {
                setFrameMenu(null);
                void frameAction("all");
              }}
              onMoveFirst={() => {
                setFrameMenu(null);
                void moveSelected("first");
              }}
              onMovePrev={() => {
                setFrameMenu(null);
                void moveSelected("prev");
              }}
              onMoveNext={() => {
                setFrameMenu(null);
                void moveSelected("next");
              }}
              onMoveLast={() => {
                setFrameMenu(null);
                void moveSelected("last");
              }}
              onRestore={() => {
                const ids = frameMenu.frames.map((f) => f.id);
                setFrameMenu(null);
                void frameAction("restore", ids);
              }}
              onReplace={() => {
                const ids = frameMenu.frames.map((f) => f.id);
                setFrameMenu(null);
                setReplaceIds(ids);
                setImagePickerOpen(true);
              }}
              onDelete={() => {
                const ids = frameMenu.frames.map((f) => f.id);
                setFrameMenu(null);
                confirmDeleteFrames(ids);
              }}
              onExport={() => {
                setFrameMenu(null);
                void exportSelectedFrames();
              }}
            />
          </>,
          document.body
        )}

      {creating && <CreatingOverlay />}
    </div>
  );
}

// ============================================================
// 顶部栏
// ============================================================
function TopBar({
  doc,
  saveState,
  onNew,
  onOpen,
  onDownload,
  onClose,
  onRename,
  onDelete,
  hasFrames,
  onZip,
  onGif,
  onSync,
  busy,
}: {
  doc: I2FDocDetail | null;
  saveState: "saved" | "saving" | "err";
  onNew: () => void;
  onOpen: () => void;
  onDownload?: () => void;
  onClose?: () => void;
  onRename?: () => void;
  onDelete?: () => void;
  hasFrames?: boolean;
  onZip?: () => void;
  onGif?: () => void;
  onSync?: () => void;
  busy?: boolean;
}) {
  return (
    <div className="h-11 shrink-0 border-b border-ink-800 flex items-center gap-2 px-3 bg-ink-950/60">
      <Grid3x3 size={14} className="text-accent" />
      <span className="text-[12px] font-medium">图片转帧</span>
      <span className="text-[9px] px-1.5 py-0.5 rounded bg-accent/10 border border-accent/30 text-accent">
        雪碧图 → 逐帧
      </span>
      {doc && (
        <>
          <div className="w-px h-4 bg-ink-700 mx-1" />
          <button
            type="button"
            onClick={onRename}
            className="text-[12px] text-fg hover:text-accent flex items-center gap-1 max-w-[260px]"
            title="点击重命名"
          >
            <span className="truncate">{doc.name}</span>
            <Pencil size={10} className="text-fg-dim shrink-0" />
          </button>
          <span className="text-[9px] text-fg-dim flex items-center gap-1">
            {saveState === "saving" ? (
              <>
                <Loader2 size={9} className="animate-spin-slow" /> 自动保存中
              </>
            ) : saveState === "err" ? (
              <>
                <AlertTriangle size={9} className="text-red-300" /> 保存失败
              </>
            ) : (
              <>
                <Save size={9} /> 自动保存
              </>
            )}
          </span>
        </>
      )}
      <div className="flex-1" />
      {doc && hasFrames && (
        <>
          <button type="button" className="btn-ghost h-7 px-2 text-[10px]" onClick={onSync} disabled={busy}>
            <Package size={11} /> 存入素材库
          </button>
          <button type="button" className="btn-ghost h-7 px-2 text-[10px]" onClick={onZip} disabled={busy}>
            <Download size={11} /> 导出 ZIP
          </button>
          <button type="button" className="btn-ghost h-7 px-2 text-[10px]" onClick={onGif} disabled={busy}>
            <Play size={11} /> 导出 GIF
          </button>
        </>
      )}
      {doc && onDownload && (
        <button type="button" className="btn-ghost h-7 px-2 text-[10px]" onClick={onDownload}>
          <Save size={11} /> 导出 .i2f
        </button>
      )}
      <button type="button" className="btn-ghost h-7 px-2 text-[10px]" onClick={onOpen}>
        <FolderOpen size={11} /> 打开
      </button>
      <button type="button" className="btn-primary h-7 px-2 text-[10px]" onClick={onNew}>
        <Plus size={11} /> 新建
      </button>
      {doc && onClose && (
        <button
          type="button"
          className="p-1.5 text-fg-dim hover:text-fg"
          onClick={onClose}
          title="关闭文件"
        >
          <X size={15} />
        </button>
      )}
      {doc && onDelete && (
        <button
          type="button"
          className="p-1.5 text-fg-dim hover:text-red-300 disabled:opacity-30"
          onClick={onDelete}
          disabled={busy}
          title="删除文件"
        >
          <Trash2 size={14} />
        </button>
      )}
    </div>
  );
}

function Welcome({ loading, onCreate, onOpen }: { loading: boolean; onCreate: () => void; onOpen: () => void }) {
  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-5 text-fg-dim px-6">
      <div className="w-20 h-20 rounded-2xl bg-ink-900 border border-ink-800 flex items-center justify-center">
        {loading ? <Loader2 size={28} className="animate-spin-slow text-accent" /> : <Grid3x3 size={30} className="text-accent" />}
      </div>
      <div className="text-center max-w-[440px]">
        <div className="text-sm text-fg mb-1">一张雪碧图 = 一个文件 + 多套切帧预设</div>
        <div className="text-[11px] leading-relaxed">
          自动识别不规则的 AI 雪碧图，也可以按网格精确切分。
          <br />
          每帧可单独调抠图、锁定、排序；帧动画预览和独立帧列表实时联动。
        </div>
      </div>
      <div className="flex items-center gap-2">
        <button type="button" className="btn-primary h-9 px-4 text-xs" onClick={onCreate}>
          <Plus size={14} /> 从素材库图片新建
        </button>
        <button type="button" className="btn-ghost h-9 px-4 text-xs" onClick={onOpen}>
          <FolderOpen size={14} /> 打开已有 .i2f
        </button>
      </div>
      <div className="grid grid-cols-3 gap-2 mt-3 w-full max-w-[560px]">
        {[
          { t: "自动识别", d: "扫描透明/纯色分隔" },
          { t: "网格切分", d: "行列 / 单帧尺寸精确控制" },
          { t: "专业输出", d: "ZIP / GIF / plist / Godot" },
        ].map((x) => (
          <div key={x.t} className="panel p-3">
            <div className="w-1 h-3 bg-accent rounded-full mb-2" />
            <div className="text-[11px] text-fg">{x.t}</div>
            <div className="text-[9px] mt-0.5">{x.d}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ============================================================
// 子组件
// ============================================================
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
        className="mt-1 w-full accent-[#c8f751]"
      />
      {hint && <div className="mt-0.5 text-[9px] text-fg-dim/70 leading-snug">{hint}</div>}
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
    <label className="text-[10px] text-fg-dim block">
      {label}
      <input
        type="number"
        value={Number.isFinite(value) ? value : 0}
        min={min}
        max={max}
        step={step}
        onChange={(e) => onChange(Number(e.target.value))}
        className="mt-1 w-full bg-ink-900 border border-ink-700 rounded px-1.5 py-1 text-[10px] text-fg font-mono"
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
      className="w-full flex items-center gap-2 text-[10px] text-fg-dim hover:text-fg"
    >
      <span
        className={`w-7 h-4 rounded-full border transition-colors relative ${
          checked ? "bg-accent border-accent" : "bg-ink-800 border-ink-600"
        }`}
      >
        <span
          className={`absolute top-0.5 w-2.5 h-2.5 rounded-full bg-ink-950 transition-all ${
            checked ? "left-3.5" : "left-0.5"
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
  preset: I2FPreset;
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
      className={`mx-2 px-2 py-1.5 rounded-md cursor-pointer border ${
        active ? "border-accent/40 bg-accent/10" : "border-transparent hover:bg-ink-800/70"
      }`}
    >
      <div className="flex items-center gap-1.5">
        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${active ? "bg-accent" : "bg-ink-600"}`} />
        <span className="text-[11px] truncate flex-1">{preset.name}</span>
        <span className="text-[8px] font-mono text-fg-dim">{preset.keptCount}/{preset.frameCount}</span>
      </div>
      <div className="text-[8.5px] text-fg-dim font-mono mt-0.5 pl-3">
        {preset.outWidth || "auto"}×{preset.outHeight || "auto"} · {preset.params.fps}fps
      </div>
      {preset.status === "running" && (
        <div className="mt-1 h-0.5 bg-ink-800 rounded-full overflow-hidden">
          <div className="h-full bg-accent" style={{ width: `${preset.progress}%` }} />
        </div>
      )}
    </div>
  );
}

function FrameCard({
  frame,
  selected,
  previewing,
  onClick,
  onDoubleClick,
  onContextMenu,
  onToggleLock,
  dragging,
  dropTarget,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onDragEnd,
}: {
  frame: I2FFrame;
  selected: boolean;
  previewing: boolean;
  onClick: (e: React.MouseEvent) => void;
  onDoubleClick: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onToggleLock: () => void;
  dragging: boolean;
  dropTarget: boolean;
  onDragStart: (e: React.DragEvent) => void;
  onDragOver: (e: React.DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (e: React.DragEvent) => void;
  onDragEnd: () => void;
}) {
  return (
    <div
      draggable
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      className={`relative rounded-md overflow-hidden border-2 cursor-pointer group transition-[opacity,border-color] ${
        dragging ? "opacity-30" : ""
      } ${
        dropTarget
          ? "border-sky-400 ring-2 ring-sky-400/40"
          : selected
          ? "border-accent ring-1 ring-accent/30"
          : previewing
          ? "border-accent/40"
          : frame.locked
          ? "border-amber-500/50 hover:border-amber-400/80"
          : "border-ink-800 hover:border-ink-600"
      } ${frame.included ? "" : "opacity-45"}`}
      title={`#${frame.idx + 1} · 源框 ${frame.sx},${frame.sy} ${frame.sw}×${frame.sh}${
        frame.included ? "" : "（已剔除）"
      }${frame.locked ? "（已锁定）" : ""}${frame.flipX ? " · 已左右翻转" : ""}${
        frame.durationMs ? ` · ${frame.durationMs}ms` : ""
      }`}
    >
      <div className="aspect-square checker-bg flex items-center justify-center">
        {frame.url ? (
          <img src={frame.url} alt="" loading="lazy" draggable={false} className="w-full h-full object-contain" />
        ) : (
          <Loader2 size={13} className="animate-spin-slow text-fg-dim" />
        )}
      </div>
      <div className="absolute bottom-0 left-0 right-0 px-1 py-0.5 bg-ink-950/80 flex items-center justify-between">
        <span className="text-[8px] font-mono text-fg-muted">#{frame.idx + 1}</span>
        <span className="text-[8px] font-mono text-fg-dim">
          {frame.durationMs > 0 ? `${frame.durationMs}ms` : `${frame.sw}×${frame.sh}`}
        </span>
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
      <div className="absolute top-1 right-1 flex flex-col items-end gap-0.5">
        {frame.edited && (
          <span className="px-1 py-px rounded bg-accent/90 text-[7px] text-ink-950 font-medium">替换</span>
        )}
        {frame.flipX && (
          <span
            className="h-4 px-1 rounded bg-sky-500/90 text-[7px] text-ink-950 font-medium flex items-center gap-0.5"
            title="这一帧已左右翻转"
          >
            <FlipHorizontal size={8} /> 翻转
          </span>
        )}
      </div>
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
  onFlip,
  onInclude,
  onExclude,
  onKeepOnly,
  onInvert,
  onAll,
  onMoveFirst,
  onMovePrev,
  onMoveNext,
  onMoveLast,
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
  onFlip: () => void;
  onInclude: () => void;
  onExclude: () => void;
  onKeepOnly: () => void;
  onInvert: () => void;
  onAll: () => void;
  onMoveFirst: () => void;
  onMovePrev: () => void;
  onMoveNext: () => void;
  onMoveLast: () => void;
  onRestore: () => void;
  onReplace: () => void;
  onDelete: () => void;
  onExport: () => void;
}) {
  void onClose;
  return (
    <div
      className="fixed z-[60] w-[224px] py-1 rounded-lg border border-ink-700 bg-[#0d0f14] shadow-2xl text-xs"
      style={{
        left: Math.max(8, Math.min(x, window.innerWidth - 236)),
        top: Math.max(8, Math.min(y, window.innerHeight - 470)),
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="px-3 py-1 text-[9px] text-fg-dim">
        已选 {count} / {allCount} 帧
      </div>
      <MenuSep />
      <MenuItem icon={<Eye size={11} />} label="设为抠图预览帧" onClick={onPreview} />
      <MenuItem icon={<Lock size={11} />} label="锁定 / 解锁所选" onClick={onToggleLock} />
      <MenuItem icon={<FlipHorizontal size={11} />} label="左右翻转所选" onClick={onFlip} />
      <MenuItem icon={<CheckSquare size={11} />} label="启用所选" onClick={onInclude} />
      <MenuItem icon={<EyeOff size={11} />} label="剔除所选" onClick={onExclude} />
      <MenuItem icon={<Layers size={11} />} label="仅保留所选" onClick={onKeepOnly} />
      <MenuSep />
      <MenuItem icon={<ArrowLeft size={11} />} label="移到最前" onClick={onMoveFirst} />
      <MenuItem icon={<ChevronLeft size={11} />} label="前移一位" onClick={onMovePrev} />
      <MenuItem icon={<ChevronRight size={11} />} label="后移一位" onClick={onMoveNext} />
      <MenuItem icon={<ArrowRight size={11} />} label="移到最后" onClick={onMoveLast} />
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

function StatusBadge({ status }: { status: string }) {
  const cfg =
    status === "ready"
      ? { text: "就绪", cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30" }
      : status === "synced"
      ? { text: "已同步", cls: "bg-sky-500/15 text-sky-300 border-sky-500/30" }
      : status === "running"
      ? { text: "生成中", cls: "bg-amber-500/15 text-amber-300 border-amber-500/30" }
      : status === "error"
      ? { text: "失败", cls: "bg-red-500/15 text-red-300 border-red-500/30" }
      : { text: "草稿", cls: "bg-ink-800 text-fg-dim border-ink-700" };
  return <span className={`px-1.5 py-0.5 rounded border text-[8px] ${cfg.cls}`}>{cfg.text}</span>;
}

function Toast({ text, tone }: { text: string; tone: "ok" | "err" }) {
  return (
    <div
      className={`fixed bottom-5 left-1/2 -translate-x-1/2 z-[90] px-4 py-2 rounded-lg border text-xs shadow-xl ${
        tone === "err" ? "bg-red-950/95 border-red-800 text-red-100" : "bg-ink-900/95 border-ink-700 text-fg"
      }`}
    >
      {text}
    </div>
  );
}

function ConfirmModal({
  title,
  message,
  danger,
  onOk,
  onCancel,
}: {
  title: string;
  message: string;
  danger?: boolean;
  onOk: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="fixed inset-0 z-[82] bg-ink-950/80 flex items-center justify-center p-6" onClick={onCancel}>
      <div className="panel w-full max-w-sm p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 mb-2">
          {danger ? <AlertTriangle size={16} className="text-red-400" /> : <Info size={16} className="text-accent" />}
          <h3 className="text-sm font-medium">{title}</h3>
        </div>
        <p className="text-[11px] text-fg-dim leading-relaxed">{message}</p>
        <div className="flex justify-end gap-2 mt-5">
          <button type="button" className="btn-ghost h-8 px-3 text-xs" onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className={`h-8 px-3 text-xs rounded-md ${
              danger ? "bg-red-500 text-white hover:bg-red-400" : "btn-primary"
            }`}
            onClick={onOk}
          >
            确定
          </button>
        </div>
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
        <label className="text-[10px] text-fg-dim block">
          {label}
          <input
            ref={inputRef}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") submit();
              if (e.key === "Escape") onCancel();
            }}
            className="input mt-1 h-8 w-full text-xs"
          />
        </label>
        <div className="flex justify-end gap-2 mt-4">
          <button type="button" className="btn-ghost h-8 px-3 text-xs" onClick={onCancel}>
            取消
          </button>
          <button type="button" className="btn-primary h-8 px-3 text-xs" onClick={submit}>
            确定
          </button>
        </div>
      </div>
    </div>
  );
}

function DocPicker({
  docs,
  onClose,
  onOpen,
  onNew,
}: {
  docs: I2FDoc[];
  onClose: () => void;
  onOpen: (id: number) => void;
  onNew: () => void;
}) {
  const [search, setSearch] = useState("");
  const list = docs.filter((d) => !search.trim() || d.name.toLowerCase().includes(search.toLowerCase()));
  return (
    <div className="fixed inset-0 z-[78] bg-ink-950/85 flex items-center justify-center p-6" onClick={onClose}>
      <div className="panel w-full max-w-3xl max-h-[80vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="px-4 py-3 border-b border-ink-700 flex items-center gap-2">
          <FolderOpen size={15} className="text-accent" />
          <h3 className="text-sm font-medium">打开图片转帧文件</h3>
          <div className="flex-1" />
          <button type="button" className="btn-primary h-7 px-2.5 text-[10px]" onClick={onNew}>
            <Plus size={11} /> 新建
          </button>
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
              placeholder="搜索文件…"
              className="input h-8 w-full pl-7 text-xs"
            />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-3">
          {list.length === 0 ? (
            <div className="h-40 flex flex-col items-center justify-center gap-2 text-[11px] text-fg-dim">
              <Grid3x3 size={22} />
              还没有图片转帧文件
              <button type="button" className="btn-primary h-7 px-3 text-[10px]" onClick={onNew}>
                <Plus size={11} /> 从图片新建
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {list.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => onOpen(d.id)}
                  className="text-left rounded-lg border border-ink-700 bg-ink-900/40 hover:border-accent p-2 flex gap-2"
                >
                  <div className="w-14 h-14 rounded-md overflow-hidden border border-ink-800 checker-bg shrink-0">
                    {d.poster || d.thumbUrl ? (
                      <img src={d.poster || d.thumbUrl || ""} alt="" className="w-full h-full object-contain" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-fg-dim">
                        <ImageIcon size={16} />
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[11px] text-fg truncate">{d.name}</div>
                    <div className="text-[9px] text-fg-dim font-mono mt-0.5">
                      {d.width}×{d.height} · {d.presetCount} 个预设
                    </div>
                    <div className="text-[8.5px] text-fg-dim mt-1 truncate">{d.imageName}</div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function ImagePicker({
  title,
  onClose,
  onPick,
}: {
  title: string;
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
      setError(null);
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
    <div className="fixed inset-0 z-[78] bg-ink-950/85 flex items-center justify-center p-6" onClick={onClose}>
      <div className="panel w-full max-w-3xl max-h-[80vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="px-4 py-3 border-b border-ink-700 flex items-center gap-2">
          <ImageIcon size={15} className="text-accent" />
          <h3 className="text-sm font-medium">{title}</h3>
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

function CreatingOverlay() {
  return (
    <div className="fixed inset-0 z-[85] bg-ink-950/80 flex items-center justify-center">
      <div className="panel px-5 py-4 flex items-center gap-3">
        <Loader2 size={18} className="animate-spin-slow text-accent" />
        <div>
          <div className="text-xs text-fg">正在准备雪碧图…</div>
          <div className="text-[9px] text-fg-dim mt-0.5">统一转成 PNG 并创建切帧预设</div>
        </div>
      </div>
    </div>
  );
}
