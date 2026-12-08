import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Download,
  Film,
  GripVertical,
  Layers,
  Link2,
  Loader2,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  Scissors,
  Search,
  Settings2,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import ConfirmDialog from "@/components/ConfirmDialog";
import { libraryApi } from "@/lib/libraryApi";
import {
  veApi,
  type VeClip,
  type VeJob,
  type VeProject,
  type VeProjectSummary,
  type VeSource,
} from "@/lib/veApi";

// ============ 小工具 ============
const round3 = (n: number) => Math.round(n * 1000) / 1000;
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const ms = Math.floor((sec - Math.floor(sec)) * 1000);
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  if (s >= 10) return `${m}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
}

function timecode(sec: number, fps = 24): string {
  const safe = Math.max(0, sec || 0);
  const f = Math.max(1, Math.round(fps || 24));
  const totalFrames = Math.round(safe * f);
  const ff = totalFrames % f;
  const totalSec = Math.floor(totalFrames / f);
  const hh = Math.floor(totalSec / 3600);
  const mm = Math.floor((totalSec % 3600) / 60);
  const ss = totalSec % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}:${String(ff).padStart(2, "0")}`;
}

function formatBytes(n: number): string {
  if (!n) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

function clipStarts(clips: VeClip[]): Map<number, number> {
  const map = new Map<number, number>();
  let acc = 0;
  for (const c of clips) {
    map.set(c.id, acc);
    acc += Math.max(0, c.duration);
  }
  return map;
}

function useToast() {
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "err" } | null>(null);
  const timer = useRef<number | null>(null);
  const show = useCallback((text: string, tone: "ok" | "err" = "ok") => {
    setToast({ text, tone });
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToast(null), 2600);
  }, []);
  useEffect(() => () => {
    if (timer.current) window.clearTimeout(timer.current);
  }, []);
  return { toast, show };
}

interface ConfirmState {
  title: string;
  message?: string;
  danger?: boolean;
  onOk: () => void | Promise<void>;
}

interface PickerState {
  mode: "split" | "merge";
  addToProject?: boolean;
  initial?: number[];
}

interface ClipMenuState {
  clip: VeClip;
  x: number;
  y: number;
}

// ============ 主组件 ============
export default function VideoCutMergeView({
  initialVideoId,
  initialProjectId,
  onInitialHandled,
}: {
  initialVideoId?: number;
  initialProjectId?: number;
  onInitialHandled?: () => void;
}) {
  const [projects, setProjects] = useState<VeProjectSummary[]>([]);
  const [project, setProject] = useState<VeProject | null>(null);
  const [sources, setSources] = useState<VeSource[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [busyText, setBusyText] = useState("");
  const [jobs, setJobs] = useState<VeJob[]>([]);
  const [selectedClipId, setSelectedClipId] = useState<number | null>(null);
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [rate, setRate] = useState(1);
  const [localTime, setLocalTime] = useState(0);
  const [picker, setPicker] = useState<PickerState | null>(null);
  const [clipMenu, setClipMenu] = useState<ClipMenuState | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const { toast, show: showToast } = useToast();

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const pendingSeek = useRef<number | null>(null);
  const localRef = useRef(0);
  const initRef = useRef(false);
  const initProjectRef = useRef(false);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const toastRef = useRef(showToast);
  toastRef.current = showToast;

  // 导出设置
  const [target, setTarget] = useState<"separate" | "merge">("separate");
  const [codec, setCodec] = useState<"h264" | "copy">("h264");
  const [crf, setCrf] = useState(20);
  const [preset, setPreset] = useState("medium");
  const [outW, setOutW] = useState(0);
  const [outH, setOutH] = useState(0);
  const [outFps, setOutFps] = useState(0);
  const [keepAudio, setKeepAudio] = useState(true);
  const [exportName, setExportName] = useState("");
  const [exportScope, setExportScope] = useState<"enabled" | "selected">("enabled");

  // 自动分段
  const [autoMode, setAutoMode] = useState<"count" | "duration">("count");
  const [autoValue, setAutoValue] = useState(4);

  const enabledClips = useMemo(
    () => (project ? project.clips.filter((c) => c.enabled) : []),
    [project]
  );
  const starts = useMemo(() => clipStarts(enabledClips), [enabledClips]);
  const projectDuration = useMemo(
    () => enabledClips.reduce((s, c) => s + Math.max(0, c.duration), 0),
    [enabledClips]
  );
  const activeClip = useMemo(() => {
    if (!project) return null;
    const selected = project.clips.find((c) => c.id === selectedClipId);
    if (selected?.enabled) return selected;
    return enabledClips[0] || project.clips[0] || null;
  }, [project, selectedClipId, enabledClips]);
  const activeIndex = activeClip ? enabledClips.findIndex((c) => c.id === activeClip.id) : -1;
  const activeStart = activeClip ? starts.get(activeClip.id) ?? 0 : 0;
  const activeSource = activeClip ? sources.find((s) => s.id === activeClip.sourceVideoId) : undefined;
  const menuClip = clipMenu && project ? project.clips.find((c) => c.id === clipMenu.clip.id) ?? null : null;
  const menuStart = menuClip ? starts.get(menuClip.id) ?? 0 : 0;
  const menuCanSplit =
    !!menuClip?.enabled &&
    playhead > menuStart + 0.03 &&
    playhead < menuStart + menuClip.duration - 0.03;

  // ============ 初始加载 ============
  const refreshProjects = useCallback(async () => {
    try {
      setProjects(await veApi.listProjects());
    } catch {
      /* ignore */
    }
  }, []);

  const refreshSources = useCallback(async () => {
    try {
      const list = await veApi.listSources();
      setSources(list);
      return list;
    } catch {
      return [];
    }
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [ps, ss] = await Promise.all([veApi.listProjects(), veApi.listSources()]);
        if (!alive) return;
        setProjects(ps);
        setSources(ss);
      } catch (e) {
        if (alive) toastRef.current((e as Error).message || "加载失败", "err");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // ============ 项目操作 ============
  const applyProject = useCallback(
    (p: VeProject) => {
      setProject(p);
      setSelectedClipId((prev) => {
        const hit = prev ? p.clips.find((c) => c.id === prev) : undefined;
        if (hit?.enabled) return prev;
        return p.clips.find((c) => c.enabled)?.id ?? p.clips[0]?.id ?? null;
      });
      void refreshProjects();
    },
    [refreshProjects]
  );

  const createProject = useCallback(
    async (mode: "split" | "merge", videoIds: number[], name?: string) => {
      if (!videoIds.length) return;
      setBusy(true);
      setBusyText("正在创建项目…");
      try {
        const created = await veApi.createProject(mode, name);
        let cur = created;
        for (let i = 0; i < videoIds.length; i++) {
          setBusyText(`正在导入源视频 ${i + 1}/${videoIds.length}…`);
          cur = await veApi.addClip(created.id, videoIds[i]);
        }
        setProject(cur);
        setSelectedClipId(cur.clips.find((c) => c.enabled)?.id ?? cur.clips[0]?.id ?? null);
        setPlayhead(0);
        setJobs(await veApi.listJobs(cur.id));
        await refreshProjects();
        showToast(mode === "split" ? "分割项目已创建" : "拼接项目已创建");
      } catch (e) {
        showToast((e as Error).message || "创建失败", "err");
      } finally {
        setBusy(false);
        setBusyText("");
      }
    },
    [refreshProjects, showToast]
  );

  const openProject = useCallback(
    async (id: number) => {
      if (project?.id === id) return;
      setBusy(true);
      setBusyText("正在打开项目…");
      try {
        const p = await veApi.getProject(id);
        setProject(p);
        setSelectedClipId(p.clips.find((c) => c.enabled)?.id ?? p.clips[0]?.id ?? null);
        setPlayhead(0);
        setJobs(await veApi.listJobs(id));
      } catch (e) {
        showToast((e as Error).message || "打开失败", "err");
      } finally {
        setBusy(false);
        setBusyText("");
      }
    },
    [project?.id, showToast]
  );

  const closeProject = () => {
    setPlaying(false);
    setProject(null);
    setSelectedClipId(null);
    setJobs([]);
    setPlayhead(0);
    void refreshProjects();
  };

  const deleteProject = () => {
    if (!project) return;
    setConfirm({
      title: "删除整个项目？",
      message: `「${project.name}」及其全部片段、导出记录都会被删除，源视频素材不受影响。`,
      danger: true,
      onOk: async () => {
        setBusy(true);
        try {
          await veApi.deleteProject(project.id);
          showToast("项目已删除");
          setProject(null);
          setSelectedClipId(null);
          setJobs([]);
          await refreshProjects();
        } catch (e) {
          showToast((e as Error).message || "删除失败", "err");
        } finally {
          setBusy(false);
        }
      },
    });
  };

  const renameProject = async (name: string) => {
    if (!project) return;
    const n = name.trim();
    if (!n || n === project.name) return;
    try {
      applyProject(await veApi.renameProject(project.id, n));
      showToast("项目已重命名");
    } catch (e) {
      showToast((e as Error).message || "重命名失败", "err");
    }
  };

  // ============ 初始视频（素材库右键进入） ============
  useEffect(() => {
    if (!initialVideoId || loading || initRef.current) return;
    initRef.current = true;
    const src = sources.find((s) => s.id === initialVideoId);
    if (!src) {
      showToast("找不到该视频素材", "err");
      onInitialHandled?.();
      return;
    }
    void (async () => {
      await createProject("split", [src.id], `分割 - ${src.name}`);
      onInitialHandled?.();
    })();
  }, [initialVideoId, loading, sources, createProject, onInitialHandled, showToast]);

  // ============ 初始项目（文件库打开） ============
  useEffect(() => {
    if (!initialProjectId || initProjectRef.current) return;
    if (!projects.some((p) => p.id === initialProjectId)) return;
    initProjectRef.current = true;
    void openProject(initialProjectId);
  }, [initialProjectId, projects, openProject]);

  // ============ 项目载入后的默认值 ============
  useEffect(() => {
    if (!project) return;
    setTarget(project.mode === "merge" ? "merge" : "separate");
    setCodec("h264");
    setOutW(0);
    setOutH(0);
    setOutFps(0);
    setExportName(project.name);
    setExportScope("enabled");
    setPlaying(false);
    pendingSeek.current = project.clips.find((c) => c.enabled)?.inTime ?? 0;
    setPlayhead(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id]);

  useEffect(() => {
    if (target === "merge" && codec === "copy") setCodec("h264");
  }, [target, codec]);

  // ============ 任务轮询 ============
  useEffect(() => {
    if (!project) return;
    let alive = true;
    const tick = async () => {
      try {
        const list = await veApi.listJobs(project.id);
        if (alive) setJobs(list);
      } catch {
        /* ignore */
      }
    };
    void tick();
    const timer = window.setInterval(tick, 1500);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [project?.id]);

  // ============ 预览播放 ============
  const applyVideoSeek = useCallback(
    (absoluteTime: number) => {
      const v = videoRef.current;
      if (!v || !activeClip) return;
      const t = clamp(absoluteTime, activeClip.inTime, Math.max(activeClip.inTime, activeClip.outTime - 0.001));
      try {
        v.currentTime = t;
      } catch {
        /* ignore */
      }
      const local = clamp(t - activeClip.inTime, 0, Math.max(0, activeClip.duration));
      localRef.current = local;
      setLocalTime(local);
      setPlayhead(activeStart + local);
    },
    [activeClip, activeStart]
  );

  const onLoadedMetadata = () => {
    if (!activeClip) return;
    const v = videoRef.current;
    if (!v) return;
    const targetTime = pendingSeek.current ?? activeClip.inTime;
    pendingSeek.current = null;
    applyVideoSeek(targetTime);
    if (playing) void v.play().catch(() => setPlaying(false));
  };

  // 同一个源视频的相邻片段现在共用同一个 <video>，切片段时不会重新挂载。
  // 这里补一次 pending seek，保证跳到下一段（或时间轴跨片段拖动）时画面落点正确。
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !activeClip || v.readyState < 1) return;
    const targetTime = pendingSeek.current;
    if (targetTime == null) return;
    pendingSeek.current = null;
    applyVideoSeek(targetTime);
  }, [activeClip?.id, activeClip, applyVideoSeek]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.playbackRate = rate;
    v.muted = muted;
  }, [rate, muted, activeClip?.id]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    if (playing) void v.play().catch(() => setPlaying(false));
    else v.pause();
  }, [playing, activeClip?.id]);

  const onTimeUpdate = () => {
    const v = videoRef.current;
    if (!v || !activeClip) return;
    const local = clamp(v.currentTime - activeClip.inTime, 0, Math.max(0, activeClip.duration));
    localRef.current = local;
    setLocalTime(local);
    setPlayhead(activeStart + local);
    if (v.currentTime >= activeClip.outTime - 0.035) {
      if (!playing) return;
      if (activeIndex >= 0 && activeIndex < enabledClips.length - 1) {
        const next = enabledClips[activeIndex + 1];
        pendingSeek.current = next.inTime;
        setSelectedClipId(next.id);
        setPlayhead(starts.get(next.id) ?? 0);
        setLocalTime(0);
      } else {
        setPlaying(false);
        v.pause();
        try {
          v.currentTime = Math.max(activeClip.inTime, activeClip.outTime - 0.02);
        } catch {
          /* ignore */
        }
      }
    }
  };

  const togglePlay = () => {
    if (!activeClip) return;
    if (playing) {
      setPlaying(false);
      return;
    }
    const v = videoRef.current;
    if (v && v.currentTime >= activeClip.outTime - 0.05) {
      if (activeIndex >= 0 && activeIndex < enabledClips.length - 1) {
        const next = enabledClips[activeIndex + 1];
        pendingSeek.current = next.inTime;
        setSelectedClipId(next.id);
        setPlayhead(starts.get(next.id) ?? 0);
      } else {
        const first = enabledClips[0];
        if (first) {
          pendingSeek.current = first.inTime;
          setSelectedClipId(first.id);
          setPlayhead(starts.get(first.id) ?? 0);
        }
      }
    }
    setPlaying(true);
  };

  const stepFrames = (frames: number) => {
    if (!activeClip) return;
    setPlaying(false);
    const v = videoRef.current;
    if (!v) return;
    const fps = activeClip.fps || 24;
    const t = clamp(
      v.currentTime + frames / fps,
      activeClip.inTime,
      Math.max(activeClip.inTime, activeClip.outTime - 0.001)
    );
    applyVideoSeek(t);
  };

  const seekGlobal = (time: number) => {
    if (!enabledClips.length) return;
    const t = clamp(time, 0, Math.max(0, projectDuration - 0.001));
    let idx = enabledClips.findIndex((c) => {
      const s = starts.get(c.id) ?? 0;
      return t >= s && t < s + c.duration;
    });
    if (idx < 0) idx = enabledClips.length - 1;
    const clip = enabledClips[idx];
    const offset = clamp(t - (starts.get(clip.id) ?? 0), 0, Math.max(0, clip.duration - 0.001));
    setPlayhead(t);
    if (clip.id === activeClip?.id) {
      pendingSeek.current = null;
      applyVideoSeek(clip.inTime + offset);
    } else {
      pendingSeek.current = clip.inTime + offset;
      setSelectedClipId(clip.id);
      setLocalTime(offset);
    }
  };

  // 拖动时间轴时只移动白线，不等视频解码；Timeline 会按节流再调用 seekGlobal。
  const scrubGlobal = (time: number) => {
    if (!enabledClips.length) return;
    setPlayhead(clamp(time, 0, Math.max(0, projectDuration - 0.001)));
  };

  const selectClip = (clip: VeClip) => {
    if (!clip) return;
    pendingSeek.current = clip.inTime;
    setSelectedClipId(clip.id);
    setPlayhead(starts.get(clip.id) ?? 0);
    setLocalTime(0);
    setPlaying(false);
    if (clip.id === activeClip?.id) applyVideoSeek(clip.inTime);
  };

  // ============ 片段编辑 ============
  const patchClip = async (
    clipId: number,
    patch: { name?: string; inTime?: number; outTime?: number; enabled?: boolean }
  ) => {
    if (!project) return;
    try {
      const p = await veApi.updateClip(clipId, patch);
      applyProject(p);
    } catch (e) {
      showToast((e as Error).message || "保存失败", "err");
    }
  };

  const currentSourceTime = () => {
    const v = videoRef.current;
    if (!v || !activeClip) return activeClip?.inTime ?? 0;
    return v.currentTime;
  };

  const setInpoint = () => {
    if (!activeClip) return;
    const t = clamp(currentSourceTime(), activeClip.inTime, activeClip.outTime - 0.03);
    void patchClip(activeClip.id, { inTime: round3(t) });
    applyVideoSeek(t);
    showToast(`入点 ${t.toFixed(3)}s`);
  };

  const setOutpoint = () => {
    if (!activeClip) return;
    const t = clamp(currentSourceTime(), activeClip.inTime + 0.03, activeClip.outTime);
    void patchClip(activeClip.id, { outTime: round3(t) });
    showToast(`出点 ${t.toFixed(3)}s`);
  };

  const splitClipAt = async (clip: VeClip, sourceTime: number) => {
    if (!project) return;
    if (!clip.enabled) {
      showToast("该片段已停用，请先启用", "err");
      return;
    }
    const t = round3(sourceTime);
    if (t <= clip.inTime + 0.03 || t >= clip.outTime - 0.03) {
      showToast("切点离片段两端太近", "err");
      return;
    }
    setBusy(true);
    try {
      const p = await veApi.splitClip(project.id, clip.id, t);
      applyProject(p);
      const next = p.clips.find((c) => c.id !== clip.id && Math.abs(c.inTime - t) < 0.02);
      if (next) {
        const nextStarts = clipStarts(p.clips.filter((c) => c.enabled));
        setSelectedClipId(next.id);
        setPlayhead(nextStarts.get(next.id) ?? 0);
        setLocalTime(0);
        pendingSeek.current = next.inTime;
      }
      showToast("已切段");
    } catch (e) {
      showToast((e as Error).message || "切段失败", "err");
    } finally {
      setBusy(false);
    }
  };

  const splitHere = () => {
    if (!activeClip) return;
    const v = videoRef.current;
    void splitClipAt(activeClip, v ? v.currentTime : activeClip.inTime);
  };

  const exportClip = async (clip: VeClip) => {
    if (!project) return;
    if (clip.missing) {
      showToast("源文件已丢失，不能导出", "err");
      return;
    }
    setBusy(true);
    setBusyText(`正在创建「${clip.name}」导出任务…`);
    try {
      const { job } = await veApi.exportProject(project.id, {
        clipIds: [clip.id],
        target: "separate",
        codec: "h264",
        crf,
        preset,
        width: outW,
        height: outH,
        fps: outFps,
        keepAudio,
        filename: clip.name,
      });
      setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
      showToast(`已开始导出「${clip.name}」，完成后在左侧导出任务下载`);
    } catch (e) {
      showToast((e as Error).message || "导出失败", "err");
    } finally {
      setBusy(false);
      setBusyText("");
    }
  };

  const openClipMenu = (e: React.MouseEvent, clip: VeClip) => {
    e.preventDefault();
    e.stopPropagation();
    const rect = rootRef.current?.getBoundingClientRect();
    const x = rect ? e.clientX - rect.left : e.clientX;
    const y = rect ? e.clientY - rect.top : e.clientY;
    setClipMenu({
      clip,
      x: Math.max(8, Math.min(x, (rect?.width ?? window.innerWidth) - 218)),
      y: Math.max(8, Math.min(y, (rect?.height ?? window.innerHeight) - 193)),
    });
  };

  const deleteClip = (clip: VeClip) => {
    if (!project) return;
    setConfirm({
      title: "删除片段？",
      message: `「${clip.name}」会从项目中移除，源视频文件不受影响。`,
      danger: true,
      onOk: async () => {
        try {
          applyProject(await veApi.deleteClip(clip.id));
          showToast("片段已删除");
        } catch (e) {
          showToast((e as Error).message || "删除失败", "err");
        }
      },
    });
  };

  const reorder = async (ids: number[]) => {
    if (!project) return;
    try {
      applyProject(await veApi.reorderClips(project.id, ids));
    } catch (e) {
      showToast((e as Error).message || "排序失败", "err");
    }
  };

  const moveClip = (clip: VeClip, dir: -1 | 1) => {
    if (!project) return;
    const list = [...project.clips];
    const idx = list.findIndex((c) => c.id === clip.id);
    const next = idx + dir;
    if (idx < 0 || next < 0 || next >= list.length) return;
    [list[idx], list[next]] = [list[next], list[idx]];
    void reorder(list.map((c) => c.id));
  };

  const dropClip = (fromId: number, toId: number) => {
    if (!project || fromId === toId) return;
    const list = [...project.clips];
    const from = list.findIndex((c) => c.id === fromId);
    const to = list.findIndex((c) => c.id === toId);
    if (from < 0 || to < 0) return;
    const [item] = list.splice(from, 1);
    list.splice(to, 0, item);
    void reorder(list.map((c) => c.id));
  };

  // 时间轴拖拽裁剪
  const dragRef = useRef<{
    clipId: number;
    side: "in" | "out";
    startX: number;
    baseIn: number;
    baseOut: number;
    trackWidth: number;
    total: number;
    sourceDuration: number;
    moved: boolean;
  } | null>(null);
  const dragFinal = useRef<{ inTime: number; outTime: number } | null>(null);

  const startTrim = (e: React.PointerEvent, clip: VeClip, side: "in" | "out") => {
    e.stopPropagation();
    e.preventDefault();
    if (!trackRef.current) return;
    dragRef.current = {
      clipId: clip.id,
      side,
      startX: e.clientX,
      baseIn: clip.inTime,
      baseOut: clip.outTime,
      trackWidth: trackRef.current.getBoundingClientRect().width,
      total: Math.max(0.01, projectDuration),
      sourceDuration: clip.sourceDuration || clip.outTime,
      moved: false,
    };
    dragFinal.current = { inTime: clip.inTime, outTime: clip.outTime };
  };

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d || !project) return;
      const delta = ((e.clientX - d.startX) / Math.max(1, d.trackWidth)) * d.total;
      let inT = d.baseIn;
      let outT = d.baseOut;
      if (d.side === "in") inT = clamp(d.baseIn + delta, 0, d.baseOut - 0.03);
      else outT = clamp(d.baseOut + delta, d.baseIn + 0.03, d.sourceDuration || d.baseOut + 9999);
      inT = round3(inT);
      outT = round3(outT);
      if (Math.abs(inT - d.baseIn) > 0.001 || Math.abs(outT - d.baseOut) > 0.001) d.moved = true;
      dragFinal.current = { inTime: inT, outTime: outT };
      setProject((prev) =>
        prev
          ? {
              ...prev,
              clips: prev.clips.map((c) =>
                c.id === d.clipId
                  ? { ...c, inTime: inT, outTime: outT, duration: round3(outT - inT) }
                  : c
              ),
            }
          : prev
      );
    };
    const onUp = () => {
      const d = dragRef.current;
      if (!d) return;
      dragRef.current = null;
      const final = dragFinal.current;
      dragFinal.current = null;
      if (d.moved && final) {
        void (async () => {
          try {
            applyProject(await veApi.updateClip(d.clipId, final));
          } catch (e) {
            showToast((e as Error).message || "裁剪保存失败", "err");
            if (project) applyProject(await veApi.getProject(project.id));
          }
        })();
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [project?.id, projectDuration, applyProject, showToast]);

  // 键盘快捷键
  useEffect(() => {
    if (!project) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "Space") {
        e.preventDefault();
        togglePlay();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        stepFrames(e.shiftKey ? -10 : -1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        stepFrames(e.shiftKey ? 10 : 1);
      } else if (e.key.toLowerCase() === "i") {
        e.preventDefault();
        setInpoint();
      } else if (e.key.toLowerCase() === "o") {
        e.preventDefault();
        setOutpoint();
      } else if (e.key.toLowerCase() === "s") {
        e.preventDefault();
        void splitHere();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // ============ 导出 ============
  const startExport = async () => {
    if (!project) return;
    if (!enabledClips.length) {
      showToast("没有启用的片段", "err");
      return;
    }
    if (exportScope === "selected" && !selectedClipId) {
      showToast("请先选中一个片段", "err");
      return;
    }
    setBusy(true);
    try {
      const { job } = await veApi.exportProject(project.id, {
        clipIds: exportScope === "selected" && selectedClipId ? [selectedClipId] : undefined,
        target,
        codec: target === "merge" ? "h264" : codec,
        crf,
        preset,
        width: outW,
        height: outH,
        fps: outFps,
        keepAudio,
        filename: exportName.trim() || project.name,
      });
      setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
      showToast("已开始导出，可继续剪辑");
    } catch (e) {
      showToast((e as Error).message || "导出失败", "err");
    } finally {
      setBusy(false);
    }
  };

  const cancelJob = async (job: VeJob) => {
    try {
      await veApi.cancelJob(job.id);
      setJobs((prev) => prev.map((j) => (j.id === job.id ? { ...j, status: "error", statusText: "已取消", error: "已取消" } : j)));
      showToast("已取消");
    } catch (e) {
      showToast((e as Error).message || "取消失败", "err");
    }
  };

  const deleteJob = async (job: VeJob) => {
    if (job.status === "running" || job.status === "queued") {
      showToast("任务执行中，请先取消", "err");
      return;
    }
    try {
      await veApi.deleteJob(job.id);
      setJobs((prev) => prev.filter((j) => j.id !== job.id));
    } catch (e) {
      showToast((e as Error).message || "删除失败", "err");
    }
  };

  // ============ 素材库导入 ============
  const addSourceToProject = async (src: VeSource) => {
    if (!project) return;
    if (project.mode === "split") {
      if (project.clips[0]?.sourceVideoId === src.id) return;
      setConfirm({
        title: "新建分割项目？",
        message: "分割项目只能包含一个源视频。当前项目已有片段，换源会新建一个分割项目。",
        onOk: async () => {
          await createProject("split", [src.id], `分割 - ${src.name}`);
        },
      });
      return;
    }
    setBusy(true);
    setBusyText("正在添加片段…");
    try {
      applyProject(await veApi.addClip(project.id, src.id));
      showToast("已添加片段");
    } catch (e) {
      showToast((e as Error).message || "添加失败", "err");
    } finally {
      setBusy(false);
      setBusyText("");
    }
  };

  const handlePickerConfirm = async (ids: number[]) => {
    if (!picker || !ids.length) return;
    if (picker.addToProject && project) {
      setBusy(true);
      setBusyText("正在添加片段…");
      try {
        let cur = project;
        for (const id of ids) cur = await veApi.addClip(project.id, id);
        applyProject(cur);
        showToast(`已添加 ${ids.length} 个片段`);
      } catch (e) {
        showToast((e as Error).message || "添加失败", "err");
      } finally {
        setBusy(false);
        setBusyText("");
      }
      setPicker(null);
      return;
    }
    const first = sources.find((s) => s.id === ids[0]);
    const defaultName =
      picker.mode === "split"
        ? `分割 - ${first?.name || "视频"}`
        : `拼接 - ${ids.length} 段`;
    setPicker(null);
    await createProject(picker.mode, ids, defaultName);
  };

  // ============ 自动分段 ============
  const doAutoSplit = async () => {
    if (!project) return;
    const sourceId = project.clips[0]?.sourceVideoId || sources[0]?.id;
    if (!sourceId) {
      showToast("请先选择源视频", "err");
      return;
    }
    setBusy(true);
    try {
      const p = await veApi.autoSplit(project.id, autoMode, autoValue, sourceId);
      applyProject(p);
      setSelectedClipId(p.clips[0]?.id ?? null);
      setPlayhead(0);
      showToast(autoMode === "count" ? `已切成 ${p.clips.length} 段` : "已按每段时长切分");
    } catch (e) {
      showToast((e as Error).message || "自动分段失败", "err");
    } finally {
      setBusy(false);
    }
  };

  const askAutoSplit = () => {
    if (!project) return;
    if (project.clips.length > 1) {
      setConfirm({
        title: "重新自动分段？",
        message: `当前 ${project.clips.length} 个片段会被删除并重新生成，已做的逐段微调会丢失。`,
        danger: true,
        onOk: doAutoSplit,
      });
    } else {
      void doAutoSplit();
    }
  };

  // ============ 渲染 ============
  if (loading) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-3 text-fg-dim">
        <Loader2 size={26} className="animate-spin-slow text-accent" />
        <span className="text-[11px]">正在加载剪辑台…</span>
      </div>
    );
  }

  if (!project) {
    return (
      <div className="h-full flex flex-col">
        <TopBar
          project={null}
          busy={busy}
          onNewSplit={() => setPicker({ mode: "split" })}
          onNewMerge={() => setPicker({ mode: "merge" })}
          onOpen={() => {}}
          onDelete={() => {}}
          onExport={() => {}}
          onClose={() => {}}
        />
        <Welcome
          projects={projects}
          onSplit={() => setPicker({ mode: "split" })}
          onMerge={() => setPicker({ mode: "merge" })}
          onOpen={(id) => void openProject(id)}
        />
        {picker && (
          <SourcePicker
            mode={picker.mode}
            sources={sources}
            initial={picker.initial}
            onClose={() => setPicker(null)}
            onConfirm={(ids) => void handlePickerConfirm(ids)}
            onRefreshSources={refreshSources}
            onToast={showToast}
          />
        )}
        {busy && <BusyOverlay text={busyText} />}
        {toast && <Toast text={toast.text} tone={toast.tone} />}
        {confirm && (
          <ConfirmDialog
            open
            title={confirm.title}
            message={confirm.message}
            danger={confirm.danger}
            confirmText={confirm.danger ? "删除" : "确定"}
            onCancel={() => setConfirm(null)}
            onConfirm={() => {
              const fn = confirm.onOk;
              setConfirm(null);
              void fn();
            }}
          />
        )}
      </div>
    );
  }

  const selectedClip = activeClip;

  return (
    <div ref={rootRef} className="relative h-full flex flex-col">
      <TopBar
        project={project}
        busy={busy}
        onNewSplit={() => setPicker({ mode: "split" })}
        onNewMerge={() => setPicker({ mode: "merge" })}
        onOpen={() => setPicker({ mode: project.mode === "merge" ? "merge" : "split", addToProject: project.mode === "merge" })}
        onDelete={deleteProject}
        onExport={() => void startExport()}
        onClose={closeProject}
        onRename={renameProject}
      />

      <div className="flex-1 flex min-h-0">
        {/* 左：项目 + 素材 */}
        <aside className="w-[204px] shrink-0 border-r border-ink-800 bg-ink-950/50 flex flex-col min-h-0">
          <div className="h-8 px-2.5 border-b border-ink-800 flex items-center gap-2 shrink-0">
            <Layers size={12} className="text-accent" />
            <span className="text-[11px] font-medium">项目</span>
            <span className="text-[9px] font-mono text-fg-dim">{projects.length}</span>
            <div className="flex-1" />
            <button
              type="button"
              title="新建分割"
              className="p-1 rounded hover:bg-ink-800 text-fg-dim hover:text-fg"
              onClick={() => setPicker({ mode: "split" })}
            >
              <Plus size={13} />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto py-1 min-h-0">
            {projects.map((p) => (
              <ProjectRow
                key={p.id}
                project={p}
                active={p.id === project.id}
                onClick={() => void openProject(p.id)}
                onDelete={() => {
                  if (p.id !== project.id) {
                    setConfirm({
                      title: "删除项目？",
                      message: `「${p.name}」及其片段、导出记录会被删除。`,
                      danger: true,
                      onOk: async () => {
                        try {
                          await veApi.deleteProject(p.id);
                          await refreshProjects();
                          if (project.id === p.id) closeProject();
                        } catch (e) {
                          showToast((e as Error).message || "删除失败", "err");
                        }
                      },
                    });
                  } else {
                    deleteProject();
                  }
                }}
              />
            ))}
            {projects.length === 0 && (
              <div className="px-3 py-8 text-center text-[10px] text-fg-dim leading-relaxed">
                还没有项目
                <br />
                用上方 + 新建
              </div>
            )}
          </div>

          <div className="border-t border-ink-800 p-2 grid grid-cols-2 gap-1 shrink-0">
            <button
              type="button"
              className="btn-ghost h-7 px-1 text-[10px]"
              onClick={() => setPicker({ mode: "split" })}
            >
              <Scissors size={11} /> 分割
            </button>
            <button
              type="button"
              className="btn-ghost h-7 px-1 text-[10px]"
              onClick={() => setPicker({ mode: "merge" })}
            >
              <Link2 size={11} /> 拼接
            </button>
          </div>

          <div className="border-t border-ink-800 flex flex-col min-h-0" style={{ maxHeight: "40%" }}>
            <div className="h-8 px-2.5 flex items-center gap-2 shrink-0">
              <Film size={12} className="text-accent" />
              <span className="text-[11px] font-medium">素材库视频</span>
              <span className="text-[9px] font-mono text-fg-dim">{sources.length}</span>
              <div className="flex-1" />
              <button
                type="button"
                className="p-1 rounded hover:bg-ink-800 text-fg-dim hover:text-fg"
                title="刷新素材"
                onClick={() => void refreshSources()}
              >
                <RefreshCw size={12} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-1.5 pb-1.5 min-h-0">
              {sources.slice(0, 40).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  disabled={s.missing}
                  onClick={() => void addSourceToProject(s)}
                  className="w-full flex items-center gap-2 p-1 rounded hover:bg-ink-800/70 text-left disabled:opacity-40 group"
                  title={s.missing ? "源文件丢失" : `添加到当前${project.mode === "split" ? "分割" : "拼接"}项目`}
                >
                  <div className="w-9 h-6 rounded overflow-hidden bg-ink-900 shrink-0 border border-ink-800">
                    {s.thumbUrl ? (
                      <img src={s.thumbUrl} alt="" className="w-full h-full object-cover" loading="lazy" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-fg-dim">
                        <Film size={10} />
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[10px] text-fg truncate">{s.name}</div>
                    <div className="text-[8px] text-fg-dim font-mono">{formatDuration(s.duration)}</div>
                  </div>
                  <Plus size={11} className="text-fg-dim opacity-0 group-hover:opacity-100 shrink-0" />
                </button>
              ))}
              {sources.length === 0 && (
                <div className="text-center text-[9px] text-fg-dim py-4">素材库暂无视频</div>
              )}
            </div>
          </div>
        </aside>

        {/* 中：参数 */}
        <section className="w-[304px] shrink-0 border-r border-ink-800 bg-ink-950/30 flex flex-col min-h-0">
          <div className="flex-1 overflow-y-auto p-2.5 space-y-2.5">
            {project.mode === "split" ? (
              <SplitPanel
                project={project}
                activeClip={selectedClip}
                autoMode={autoMode}
                autoValue={autoValue}
                onAutoMode={setAutoMode}
                onAutoValue={setAutoValue}
                onAutoSplit={askAutoSplit}
                onSplitHere={() => void splitHere()}
                onNewSource={() => setPicker({ mode: "split" })}
                onPickSource={() => setPicker({ mode: "split" })}
              />
            ) : (
              <MergePanel
                project={project}
                onAdd={() => setPicker({ mode: "merge", addToProject: true })}
              />
            )}

            <ExportPanel
              project={project}
              target={target}
              setTarget={setTarget}
              codec={codec}
              setCodec={setCodec}
              crf={crf}
              setCrf={setCrf}
              preset={preset}
              setPreset={setPreset}
              outW={outW}
              setOutW={setOutW}
              outH={outH}
              setOutH={setOutH}
              outFps={outFps}
              setOutFps={setOutFps}
              keepAudio={keepAudio}
              setKeepAudio={setKeepAudio}
              exportName={exportName}
              setExportName={setExportName}
              exportScope={exportScope}
              setExportScope={setExportScope}
              selectedClip={selectedClip}
              busy={busy}
              onExport={() => void startExport()}
            />

            <JobsPanel
              jobs={jobs}
              onCancel={(j) => void cancelJob(j)}
              onDelete={(j) => void deleteJob(j)}
            />
          </div>
        </section>

        {/* 右：预览 + 时间轴 + 片段 */}
        <main className="flex-1 flex flex-col min-w-0 bg-ink-950/20">
          <div className="flex-1 min-h-0 flex flex-col">
            <div className="flex-1 min-h-[210px] flex flex-col bg-black/40">
              <div className="h-8 shrink-0 px-3 border-b border-ink-800/80 flex items-center gap-2 bg-ink-950/60">
                <Film size={12} className="text-accent shrink-0" />
                <span className="text-[11px] text-fg truncate max-w-[240px]">
                  {selectedClip?.name || "未选择片段"}
                </span>
                {selectedClip?.sourceName && (
                  <span className="text-[9px] text-fg-dim truncate max-w-[200px]">
                    源：{selectedClip.sourceName}
                  </span>
                )}
                <div className="flex-1" />
                <span className="text-[9px] text-fg-dim font-mono">
                  {selectedClip ? `${selectedClip.width}×${selectedClip.height} · ${selectedClip.fps}fps` : ""}
                </span>
              </div>

              <div className="flex-1 min-h-0 relative flex items-center justify-center overflow-hidden group">
                {selectedClip?.fileUrl ? (
                  <video
                    key={selectedClip.fileUrl || selectedClip.id}
                    ref={videoRef}
                    src={selectedClip.fileUrl}
                    poster={selectedClip.thumbUrl || undefined}
                    className="max-w-full max-h-full outline-none"
                    playsInline
                    preload="auto"
                    muted={muted}
                    onLoadedMetadata={onLoadedMetadata}
                    onTimeUpdate={onTimeUpdate}
                    onEnded={() => {
                      if (playing && activeIndex >= 0 && activeIndex < enabledClips.length - 1) {
                        const next = enabledClips[activeIndex + 1];
                        pendingSeek.current = next.inTime;
                        setSelectedClipId(next.id);
                      } else {
                        setPlaying(false);
                      }
                    }}
                    onClick={togglePlay}
                  />
                ) : (
                  <div className="text-[11px] text-fg-dim flex flex-col items-center gap-2">
                    <Film size={26} />
                    {selectedClip?.missing ? "源文件丢失，请从素材库重新添加" : "选择一个片段开始预览"}
                  </div>
                )}
                {!playing && selectedClip?.fileUrl && (
                  <button
                    type="button"
                    onClick={togglePlay}
                    className="absolute inset-0 flex items-center justify-center bg-black/0 hover:bg-black/20 transition-colors"
                    title="播放"
                  >
                    <span className="w-12 h-12 rounded-full bg-black/55 border border-white/15 flex items-center justify-center text-white/90 backdrop-blur-sm">
                      <Play size={20} className="ml-0.5" />
                    </span>
                  </button>
                )}
                <div className="absolute left-2 top-2 px-2 py-1 rounded bg-black/55 border border-white/10 text-[10px] font-mono text-white/85 backdrop-blur-sm pointer-events-none">
                  {timecode(selectedClip ? selectedClip.inTime + localTime : 0, selectedClip?.fps)}
                </div>
                <div className="absolute right-2 top-2 px-2 py-1 rounded bg-black/55 border border-white/10 text-[9px] font-mono text-white/65 backdrop-blur-sm pointer-events-none">
                  帧 {selectedClip ? Math.round((selectedClip.inTime + localTime) * (selectedClip.fps || 24)) : 0}
                </div>
              </div>

              <div className="h-9 shrink-0 px-3 border-t border-ink-800/80 flex items-center gap-1.5 bg-ink-950/70">
                <button type="button" className="p-1 rounded hover:bg-ink-800 text-fg-muted" onClick={() => stepFrames(-1)} title="上一帧">
                  <ChevronLeft size={14} />
                </button>
                <button type="button" className="p-1 rounded hover:bg-ink-800 text-fg" onClick={togglePlay} title="播放/暂停（空格）">
                  {playing ? <Pause size={15} /> : <Play size={15} />}
                </button>
                <button type="button" className="p-1 rounded hover:bg-ink-800 text-fg-muted" onClick={() => stepFrames(1)} title="下一帧">
                  <ChevronRight size={14} />
                </button>
                {project.mode === "split" && (
                  <button
                    type="button"
                    className="ml-1 flex items-center gap-1 h-6 px-1.5 rounded border border-accent/40 bg-accent/5 text-accent text-[9px] hover:bg-accent/15 shrink-0"
                    onClick={splitHere}
                    title="在播放头把当前片段切一刀（S）"
                  >
                    <Scissors size={11} /> 切一刀
                  </button>
                )}
                <span className="ml-1 text-[10px] font-mono text-fg-muted tabular-nums">
                  {formatDuration(selectedClip ? selectedClip.inTime + localTime : 0)}
                  <span className="text-fg-dim"> / {formatDuration(selectedClip?.outTime || 0)}</span>
                </span>
                <div className="flex-1" />
                <button
                  type="button"
                  className="p-1 rounded hover:bg-ink-800 text-fg-dim"
                  onClick={() => setMuted((v) => !v)}
                  title={muted ? "取消静音" : "静音"}
                >
                  {muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
                </button>
                <select
                  value={rate}
                  onChange={(e) => setRate(Number(e.target.value))}
                  className="bg-ink-900 border border-ink-700 rounded px-1 py-0.5 text-[9px] text-fg-muted outline-none"
                  title="播放速度"
                >
                  {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => (
                    <option key={r} value={r}>
                      {r}x
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {selectedClip && (
              <ClipInspector
                clip={selectedClip}
                localTime={localTime}
                onSelect={() => selectClip(selectedClip)}
                onRename={(name) => void patchClip(selectedClip.id, { name })}
                onIn={(v) => void patchClip(selectedClip.id, { inTime: v })}
                onOut={(v) => void patchClip(selectedClip.id, { outTime: v })}
                onSetIn={setInpoint}
                onSetOut={setOutpoint}
                onSplit={() => void splitHere()}
                onExport={() => void exportClip(selectedClip)}
                onDelete={() => deleteClip(selectedClip)}
                splitEnabled={project.mode === "split"}
              />
            )}

            <Timeline
              clips={enabledClips}
              allCount={project.clips.length}
              duration={projectDuration}
              selectedClipId={selectedClip?.id ?? null}
              playhead={playhead}
              trackRef={trackRef}
              onScrub={scrubGlobal}
              onScrubStart={() => setPlaying(false)}
              onSeek={seekGlobal}
              onTrimStart={startTrim}
              onContextMenu={(e, c) => openClipMenu(e, c)}
              splitEnabled={project.mode === "split"}
              onSplitHere={() => void splitHere()}
            />

            <ClipList
              project={project}
              selectedClipId={selectedClip?.id ?? null}
              onSelect={(c) => selectClip(c)}
              onContextMenu={(e, c) => openClipMenu(e, c)}
              onToggle={(c) => void patchClip(c.id, { enabled: !c.enabled })}
              onDelete={deleteClip}
              onMove={moveClip}
              onDrop={dropClip}
              onSplit={(c) => {
                selectClip(c);
                setConfirm({
                  title: "在当前播放头切段？",
                  message: "会从选中片段的当前预览位置切成两段。",
                  onOk: async () => {
                    const t = currentSourceTime();
                    if (c.id !== selectedClip?.id) {
                      showToast("请先选中要切的片段", "err");
                      return;
                    }
                    if (t <= c.inTime + 0.03 || t >= c.outTime - 0.03) {
                      showToast("播放头离片段两端太近", "err");
                      return;
                    }
                    try {
                      applyProject(await veApi.splitClip(project.id, c.id, round3(t)));
                      showToast("已切段");
                    } catch (e) {
                      showToast((e as Error).message || "切段失败", "err");
                    }
                  },
                });
              }}
              splitMode={project.mode === "split"}
              onAdd={() =>
                setPicker({ mode: project.mode === "merge" ? "merge" : "split", addToProject: project.mode === "merge" })
              }
            />
          </div>
        </main>
      </div>

      {clipMenu && menuClip && (
        <ClipContextMenu
          clip={menuClip}
          x={clipMenu.x}
          y={clipMenu.y}
          canSplit={menuCanSplit}
          onClose={() => setClipMenu(null)}
          onExport={() => {
            setClipMenu(null);
            void exportClip(menuClip);
          }}
          onSplit={() => {
            setClipMenu(null);
            const t = menuClip.inTime + Math.max(0, playhead - menuStart);
            void splitClipAt(menuClip, t);
          }}
          onToggle={() => {
            setClipMenu(null);
            void patchClip(menuClip.id, { enabled: !menuClip.enabled });
          }}
          onDelete={() => {
            setClipMenu(null);
            deleteClip(menuClip);
          }}
        />
      )}
      {picker && (
        <SourcePicker
          mode={picker.mode}
          sources={sources}
          initial={picker.initial}
          onClose={() => setPicker(null)}
          onConfirm={(ids) => void handlePickerConfirm(ids)}
          onRefreshSources={refreshSources}
          onToast={showToast}
        />
      )}
      {busy && <BusyOverlay text={busyText} />}
      {toast && <Toast text={toast.text} tone={toast.tone} />}
      {confirm && (
        <ConfirmDialog
          open
          title={confirm.title}
          message={confirm.message}
          danger={confirm.danger}
          confirmText={confirm.danger ? "删除" : "确定"}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            const fn = confirm.onOk;
            setConfirm(null);
            void fn();
          }}
        />
      )}
    </div>
  );
}

// ============ 顶栏 ============
function TopBar({
  project,
  busy,
  onNewSplit,
  onNewMerge,
  onOpen,
  onDelete,
  onExport,
  onClose,
  onRename,
}: {
  project: VeProject | null;
  busy: boolean;
  onNewSplit: () => void;
  onNewMerge: () => void;
  onOpen: () => void;
  onDelete: () => void;
  onExport: () => void;
  onClose: () => void;
  onRename?: (name: string) => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(project?.name || "");
  useEffect(() => {
    setDraft(project?.name || "");
    setRenaming(false);
  }, [project?.id, project?.name]);

  return (
    <div className="h-11 shrink-0 border-b border-ink-800 flex items-center gap-2 px-3 bg-ink-950/60 relative z-20">
      <Scissors size={14} className="text-accent shrink-0" />
      <span className="text-[12px] font-medium whitespace-nowrap">视频剪辑</span>
      <span className="text-[9px] px-1.5 py-0.5 rounded bg-accent/10 border border-accent/30 text-accent whitespace-nowrap">
        精准分割 / 拼接
      </span>
      {project && (
        <>
          <div className="w-px h-4 bg-ink-700 mx-1" />
          {renaming && onRename ? (
            <input
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={() => {
                setRenaming(false);
                if (draft.trim() && draft !== project.name) onRename(draft);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                if (e.key === "Escape") {
                  setDraft(project.name);
                  setRenaming(false);
                }
              }}
              className="h-6 w-[220px] px-1.5 rounded border border-accent/50 bg-ink-950 text-[11px] text-fg outline-none"
            />
          ) : (
            <button
              type="button"
              onClick={() => setRenaming(true)}
              className="text-[12px] text-fg hover:text-accent flex items-center gap-1 max-w-[260px]"
              title="点击重命名"
            >
              <span className="truncate">{project.name}</span>
              <Pencil size={10} className="text-fg-dim shrink-0" />
            </button>
          )}
          <span
            className={`text-[9px] px-1.5 py-0.5 rounded border whitespace-nowrap ${
              project.mode === "split"
                ? "bg-accent/10 border-accent/30 text-accent"
                : "bg-cyan-400/10 border-cyan-400/30 text-cyan-200"
            }`}
          >
            {project.mode === "split" ? "分割" : "拼接"}
          </span>
          <span className="text-[9px] text-fg-dim flex items-center gap-1 whitespace-nowrap">
            <Save size={9} /> 自动保存
          </span>
        </>
      )}
      <div className="flex-1 min-w-2" />
      {project && (
        <>
          {project.mode === "merge" && (
            <button type="button" className="btn-ghost h-7 px-2 text-[10px]" onClick={onOpen} disabled={busy}>
              <Plus size={11} /> 添加视频
            </button>
          )}
          <button
            type="button"
            className="btn-ghost h-7 px-2 text-[10px] text-accent border-accent/40 hover:border-accent"
            onClick={onExport}
            disabled={busy || project.enabledCount === 0}
          >
            <Download size={11} /> 导出
          </button>
        </>
      )}
      <button type="button" className="btn-ghost h-7 px-2 text-[10px] whitespace-nowrap" onClick={onNewSplit}>
        <Scissors size={11} /> 新建分割
      </button>
      <button type="button" className="btn-ghost h-7 px-2 text-[10px] whitespace-nowrap" onClick={onNewMerge}>
        <Link2 size={11} /> 新建拼接
      </button>
      {project && (
        <>
          <button
            type="button"
            className="p-1.5 text-fg-dim hover:text-fg"
            onClick={onClose}
            title="关闭项目"
          >
            <X size={15} />
          </button>
          <button
            type="button"
            className="p-1.5 text-fg-dim hover:text-red-300 disabled:opacity-30"
            onClick={onDelete}
            disabled={busy}
            title="删除项目"
          >
            <Trash2 size={14} />
          </button>
        </>
      )}
    </div>
  );
}

// ============ 欢迎页 ============
function Welcome({
  projects,
  onSplit,
  onMerge,
  onOpen,
}: {
  projects: VeProjectSummary[];
  onSplit: () => void;
  onMerge: () => void;
  onOpen: (id: number) => void;
}) {
  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-[820px] mx-auto px-6 py-10">
        <div className="flex items-start gap-3 mb-6">
          <div className="w-11 h-11 rounded-lg bg-accent/10 border border-accent/30 flex items-center justify-center shrink-0">
            <Scissors size={20} className="text-accent" />
          </div>
          <div>
            <div className="text-lg text-fg font-medium">视频剪辑台</div>
            <div className="text-[11px] text-fg-dim mt-1 leading-relaxed max-w-[540px]">
              按时间精准切段，或把多个视频片段按顺序拼成一条成片。所有切点以源视频时间为准，
              导出时重新编码，避免关键帧误差。
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <ModeCard
            icon={<Scissors size={19} />}
            title="分割视频"
            subtitle="一个源视频 → 多段"
            lines={["完整时间轴预览", "按段数 / 每段时长自动分段", "手动在播放头切一刀"]}
            onClick={onSplit}
          />
          <ModeCard
            icon={<Link2 size={19} />}
            title="拼接视频"
            subtitle="多段素材 → 一条成片"
            lines={["从素材库添加多个视频", "逐段裁剪、排序、启用/剔除", "统一分辨率与帧率后合并"]}
            onClick={onMerge}
          />
        </div>

        <div className="mt-8">
          <div className="flex items-center gap-2 mb-2">
            <Clock size={12} className="text-accent" />
            <span className="text-[11px] font-medium">最近项目</span>
            <span className="text-[9px] font-mono text-fg-dim">{projects.length}</span>
          </div>
          {projects.length === 0 ? (
            <div className="border border-dashed border-ink-700 rounded-lg px-4 py-8 text-center text-[10px] text-fg-dim">
              还没有剪辑项目。选择上面的模式，从素材库挑一个视频开始。
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {projects.slice(0, 8).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => onOpen(p.id)}
                  className="flex items-center gap-2.5 rounded-lg border border-ink-700 bg-ink-900/60 hover:border-ink-600 hover:bg-ink-800/70 px-2.5 py-2 text-left transition-colors"
                >
                  <div className="w-14 h-9 rounded overflow-hidden bg-ink-950 border border-ink-800 shrink-0">
                    {p.coverUrl ? (
                      <img src={p.coverUrl} alt="" className="w-full h-full object-cover" loading="lazy" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-fg-dim">
                        <Film size={12} />
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[11px] text-fg truncate">{p.name}</div>
                    <div className="text-[9px] text-fg-dim font-mono mt-0.5">
                      {p.mode === "split" ? "分割" : "拼接"} ·{" "}
                      {p.enabledCount === p.clipCount ? `${p.clipCount}` : `${p.enabledCount}/${p.clipCount}`} 段 ·{" "}
                      {formatDuration(p.outputDuration)}
                    </div>
                  </div>
                  <ArrowRight size={12} className="text-fg-dim shrink-0" />
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="mt-8 text-[9px] text-fg-dim leading-relaxed">
          小提示：分割/拼接都是非破坏性项目，源视频仍在素材库中；删除项目不会删除源文件。
        </div>
      </div>
    </div>
  );
}

function ModeCard({
  icon,
  title,
  subtitle,
  lines,
  onClick,
}: {
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  lines: string[];
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group text-left rounded-xl border border-ink-700 bg-ink-900/70 hover:border-accent/50 hover:bg-ink-900 p-4 transition-colors"
    >
      <div className="flex items-center gap-2.5">
        <span className="w-9 h-9 rounded-lg bg-accent/10 border border-accent/25 flex items-center justify-center text-accent">
          {icon}
        </span>
        <div>
          <div className="text-[13px] text-fg font-medium">{title}</div>
          <div className="text-[9px] text-fg-dim mt-0.5">{subtitle}</div>
        </div>
        <ArrowRight size={14} className="ml-auto text-fg-dim group-hover:text-accent" />
      </div>
      <ul className="mt-3 space-y-1">
        {lines.map((l) => (
          <li key={l} className="text-[10px] text-fg-muted flex items-center gap-1.5">
            <span className="w-1 h-1 rounded-full bg-accent/70" /> {l}
          </li>
        ))}
      </ul>
    </button>
  );
}

// ============ 左栏项目行 ============
function ProjectRow({
  project,
  active,
  onClick,
  onDelete,
}: {
  project: VeProjectSummary;
  active: boolean;
  onClick: () => void;
  onDelete: () => void;
}) {
  return (
    <div
      className={`group relative mx-1.5 px-1.5 py-1.5 rounded-md flex items-center gap-2 cursor-pointer border ${
        active
          ? "bg-accent/10 border-accent/30 text-fg"
          : "border-transparent hover:bg-ink-800/70 text-fg-muted"
      }`}
      onClick={onClick}
    >
      <div className="w-9 h-7 rounded overflow-hidden bg-ink-950 border border-ink-800 shrink-0">
        {project.coverUrl ? (
          <img src={project.coverUrl} alt="" className="w-full h-full object-cover" loading="lazy" />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-fg-dim">
            {project.mode === "split" ? <Scissors size={10} /> : <Link2 size={10} />}
          </div>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[10px] truncate flex items-center gap-1">
          <span className="truncate">{project.name}</span>
          {project.missingCount > 0 && <AlertTriangle size={9} className="text-red-300 shrink-0" />}
        </div>
        <div className="text-[8px] text-fg-dim font-mono mt-0.5">
          {project.mode === "split" ? "分割" : "拼接"} ·{" "}
          {project.enabledCount === project.clipCount
            ? `${project.clipCount}`
            : `${project.enabledCount}/${project.clipCount}`}{" "}
          段 · {formatDuration(project.outputDuration)}
        </div>
      </div>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onDelete();
        }}
        className="p-1 rounded text-fg-dim hover:text-red-300 hover:bg-red-950/40 opacity-0 group-hover:opacity-100 shrink-0"
        title="删除项目"
      >
        <Trash2 size={10} />
      </button>
    </div>
  );
}

// ============ 分割参数 ============
function SplitPanel({
  project,
  activeClip,
  autoMode,
  autoValue,
  onAutoMode,
  onAutoValue,
  onAutoSplit,
  onSplitHere,
  onNewSource,
}: {
  project: VeProject;
  activeClip: VeClip | null;
  autoMode: "count" | "duration";
  autoValue: number;
  onAutoMode: (m: "count" | "duration") => void;
  onAutoValue: (v: number) => void;
  onAutoSplit: () => void;
  onSplitHere: () => void;
  onNewSource: () => void;
  onPickSource: () => void;
}) {
  const first = project.clips[0];
  return (
    <>
      <PanelTitle
        icon={<Scissors size={12} />}
        title="分割设置"
        badge={`${project.enabledCount}${project.enabledCount === project.clips.length ? "" : `/${project.clips.length}`} 段`}
      />
      <div className="rounded-lg border border-ink-700 bg-ink-900/60 p-2.5 space-y-2.5">
        <div className="flex items-center gap-2">
          <div className="w-14 h-10 rounded overflow-hidden bg-ink-950 border border-ink-800 shrink-0">
            {first?.thumbUrl ? (
              <img src={first.thumbUrl} alt="" className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-fg-dim">
                <Film size={12} />
              </div>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[10px] text-fg truncate">{first?.sourceName || "尚未选择源视频"}</div>
            <div className="text-[9px] text-fg-dim font-mono mt-0.5">
              {first ? `${first.width}×${first.height} · ${first.fps}fps · ${formatDuration(first.sourceDuration)}` : "从素材库选择"}
            </div>
          </div>
          <button
            type="button"
            className="btn-ghost h-6 px-1.5 text-[9px]"
            onClick={onNewSource}
            title="新建一个分割项目并重新选源"
          >
            换源
          </button>
        </div>

        <div className="grid grid-cols-2 gap-1">
          <button
            type="button"
            onClick={() => onAutoMode("count")}
            className={`h-6 rounded text-[10px] border transition-colors ${
              autoMode === "count"
                ? "bg-accent/15 border-accent/40 text-accent"
                : "border-ink-700 text-fg-muted hover:bg-ink-800"
            }`}
          >
            按段数
          </button>
          <button
            type="button"
            onClick={() => onAutoMode("duration")}
            className={`h-6 rounded text-[10px] border transition-colors ${
              autoMode === "duration"
                ? "bg-accent/15 border-accent/40 text-accent"
                : "border-ink-700 text-fg-muted hover:bg-ink-800"
            }`}
          >
            按每段时长
          </button>
        </div>
        <div className="flex items-center gap-1.5">
          <input
            type="number"
            min={autoMode === "count" ? 2 : 0.05}
            max={autoMode === "count" ? 300 : 3600}
            step={autoMode === "count" ? 1 : 0.1}
            value={autoValue}
            onChange={(e) => onAutoValue(Number(e.target.value))}
            className="h-7 w-full min-w-0 rounded border border-ink-700 bg-ink-950 px-2 text-[10px] text-fg outline-none focus:border-accent/60"
          />
          <span className="text-[9px] text-fg-dim shrink-0">{autoMode === "count" ? "段" : "秒/段"}</span>
          <button type="button" className="btn-primary h-7 px-2 text-[10px] shrink-0" onClick={onAutoSplit}>
            自动分段
          </button>
        </div>
        <button
          type="button"
          className="w-full btn-ghost h-7 px-2 text-[10px]"
          onClick={onSplitHere}
          disabled={!activeClip}
        >
          <Scissors size={11} /> 在当前播放头切一刀
          <span className="text-[8px] text-fg-dim ml-1">(S)</span>
        </button>
        <div className="text-[9px] text-fg-dim leading-relaxed">
          自动分段会覆盖现有片段；手动切段只影响当前片段。导出默认精确重编码。
        </div>
      </div>
    </>
  );
}

// ============ 拼接参数 ============
function MergePanel({ project, onAdd }: { project: VeProject; onAdd: () => void }) {
  return (
    <>
      <PanelTitle
        icon={<Link2 size={12} />}
        title="拼接设置"
        badge={`${project.enabledCount}${project.enabledCount === project.clips.length ? "" : `/${project.clips.length}`} 段`}
      />
      <div className="rounded-lg border border-ink-700 bg-ink-900/60 p-2.5 space-y-2">
        <div className="flex items-center gap-2 text-[10px]">
          <span className="text-fg-dim">总时长</span>
          <span className="font-mono text-fg">{formatDuration(project.outputDuration)}</span>
          <div className="flex-1" />
          <span className="text-fg-dim">{project.enabledCount} 段启用</span>
        </div>
        <button type="button" className="w-full btn-primary h-7 px-2 text-[10px]" onClick={onAdd}>
          <Plus size={11} /> 从素材库添加视频
        </button>
        <div className="text-[9px] text-fg-dim leading-relaxed">
          片段按下方列表顺序拼接。不同分辨率/帧率会统一到导出设置，画面按比例缩放并补黑边；
          音频统一为 AAC 48kHz 立体声。
        </div>
      </div>
    </>
  );
}

// ============ 输出设置 ============
function ExportPanel({
  project,
  target,
  setTarget,
  codec,
  setCodec,
  crf,
  setCrf,
  preset,
  setPreset,
  outW,
  setOutW,
  outH,
  setOutH,
  outFps,
  setOutFps,
  keepAudio,
  setKeepAudio,
  exportName,
  setExportName,
  exportScope,
  setExportScope,
  selectedClip,
  busy,
  onExport,
}: {
  project: VeProject;
  target: "separate" | "merge";
  setTarget: (v: "separate" | "merge") => void;
  codec: "h264" | "copy";
  setCodec: (v: "h264" | "copy") => void;
  crf: number;
  setCrf: (v: number) => void;
  preset: string;
  setPreset: (v: string) => void;
  outW: number;
  setOutW: (v: number) => void;
  outH: number;
  setOutH: (v: number) => void;
  outFps: number;
  setOutFps: (v: number) => void;
  keepAudio: boolean;
  setKeepAudio: (v: boolean) => void;
  exportName: string;
  setExportName: (v: string) => void;
  exportScope: "enabled" | "selected";
  setExportScope: (v: "enabled" | "selected") => void;
  selectedClip: VeClip | null;
  busy: boolean;
  onExport: () => void;
}) {
  return (
    <>
      <PanelTitle icon={<Settings2 size={12} />} title="输出设置" badge="MP4" />
      <div className="rounded-lg border border-ink-700 bg-ink-900/60 p-2.5 space-y-2">
        <div>
          <div className="label text-[9px] mb-1">导出方式</div>
          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              onClick={() => setTarget("separate")}
              className={`h-6 rounded text-[10px] border ${
                target === "separate"
                  ? "bg-accent/15 border-accent/40 text-accent"
                  : "border-ink-700 text-fg-muted hover:bg-ink-800"
              }`}
            >
              分别导出
            </button>
            <button
              type="button"
              onClick={() => setTarget("merge")}
              className={`h-6 rounded text-[10px] border ${
                target === "merge"
                  ? "bg-cyan-400/15 border-cyan-400/40 text-cyan-200"
                  : "border-ink-700 text-fg-muted hover:bg-ink-800"
              }`}
            >
              合并成片
            </button>
          </div>
        </div>

        <div>
          <div className="label text-[9px] mb-1">编码</div>
          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              onClick={() => setCodec("h264")}
              className={`h-6 rounded text-[10px] border ${
                codec === "h264"
                  ? "bg-accent/15 border-accent/40 text-accent"
                  : "border-ink-700 text-fg-muted hover:bg-ink-800"
              }`}
              title="精确切点，H.264/AAC"
            >
              精确重编码
            </button>
            <button
              type="button"
              onClick={() => setCodec("copy")}
              disabled={target === "merge"}
              className={`h-6 rounded text-[10px] border disabled:opacity-35 disabled:cursor-not-allowed ${
                codec === "copy" && target === "separate"
                  ? "bg-accent/15 border-accent/40 text-accent"
                  : "border-ink-700 text-fg-muted hover:bg-ink-800"
              }`}
              title="不重编码，速度最快，但切点可能落在最近关键帧"
            >
              极速流复制
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <Field label="宽">
            <input
              type="number"
              min={0}
              max={7680}
              value={outW || ""}
              placeholder={project.width ? String(project.width) : "自动"}
              onChange={(e) => setOutW(Number(e.target.value) || 0)}
              className="h-6 w-full rounded border border-ink-700 bg-ink-950 px-1.5 text-[10px] text-fg outline-none focus:border-accent/60"
            />
          </Field>
          <Field label="高">
            <input
              type="number"
              min={0}
              max={4320}
              value={outH || ""}
              placeholder={project.height ? String(project.height) : "自动"}
              onChange={(e) => setOutH(Number(e.target.value) || 0)}
              className="h-6 w-full rounded border border-ink-700 bg-ink-950 px-1.5 text-[10px] text-fg outline-none focus:border-accent/60"
            />
          </Field>
          <Field label="帧率">
            <input
              type="number"
              min={0}
              max={120}
              step={1}
              value={outFps || ""}
              placeholder={project.fps ? String(project.fps) : "自动"}
              onChange={(e) => setOutFps(Number(e.target.value) || 0)}
              className="h-6 w-full rounded border border-ink-700 bg-ink-950 px-1.5 text-[10px] text-fg outline-none focus:border-accent/60"
            />
          </Field>
          <Field label="CRF">
            <input
              type="number"
              min={14}
              max={32}
              value={crf}
              onChange={(e) => setCrf(clamp(Number(e.target.value) || 20, 14, 32))}
              className="h-6 w-full rounded border border-ink-700 bg-ink-950 px-1.5 text-[10px] text-fg outline-none focus:border-accent/60"
            />
          </Field>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-[9px] text-fg-dim shrink-0">速度</span>
          <select
            value={preset}
            onChange={(e) => setPreset(e.target.value)}
            className="h-6 flex-1 rounded border border-ink-700 bg-ink-950 px-1.5 text-[10px] text-fg outline-none"
          >
            <option value="veryfast">veryfast（快）</option>
            <option value="fast">fast</option>
            <option value="medium">medium（均衡）</option>
            <option value="slow">slow（更小）</option>
          </select>
        </div>

        <label className="flex items-center gap-1.5 text-[10px] text-fg-muted cursor-pointer">
          <input
            type="checkbox"
            checked={keepAudio}
            onChange={(e) => setKeepAudio(e.target.checked)}
            className="accent-[#c6f432]"
          />
          保留音频
        </label>

        {project.mode === "split" && (
          <div>
            <div className="label text-[9px] mb-1">导出范围</div>
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                onClick={() => setExportScope("enabled")}
                className={`h-6 rounded text-[10px] border ${
                  exportScope === "enabled"
                    ? "bg-accent/15 border-accent/40 text-accent"
                    : "border-ink-700 text-fg-muted hover:bg-ink-800"
                }`}
              >
                启用片段
              </button>
              <button
                type="button"
                onClick={() => setExportScope("selected")}
                disabled={!selectedClip}
                className={`h-6 rounded text-[10px] border disabled:opacity-35 ${
                  exportScope === "selected"
                    ? "bg-accent/15 border-accent/40 text-accent"
                    : "border-ink-700 text-fg-muted hover:bg-ink-800"
                }`}
              >
                仅选中
              </button>
            </div>
          </div>
        )}

        <Field label="文件名">
          <input
            value={exportName}
            onChange={(e) => setExportName(e.target.value)}
            className="h-6 w-full rounded border border-ink-700 bg-ink-950 px-1.5 text-[10px] text-fg outline-none focus:border-accent/60"
          />
        </Field>

        <button
          type="button"
          className="w-full btn-primary h-8 px-2 text-[11px]"
          onClick={onExport}
          disabled={busy || project.enabledCount === 0}
        >
          <Download size={12} /> 开始导出
        </button>
        <div className="text-[8px] text-fg-dim leading-relaxed">
          {target === "separate"
            ? "每段输出一个 MP4，可打包 ZIP 下载。"
            : "所有启用片段按列表顺序合并为一条 MP4。"}
        </div>
      </div>
    </>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block min-w-0">
      <div className="text-[8px] text-fg-dim mb-0.5">{label}</div>
      {children}
    </label>
  );
}

// ============ 任务面板 ============
function JobsPanel({
  jobs,
  onCancel,
  onDelete,
}: {
  jobs: VeJob[];
  onCancel: (j: VeJob) => void;
  onDelete: (j: VeJob) => void;
}) {
  return (
    <>
      <PanelTitle icon={<Clock size={12} />} title="导出任务" badge={`${jobs.length}`} />
      <div className="space-y-1.5">
        {jobs.length === 0 && (
          <div className="rounded-lg border border-dashed border-ink-700 px-2.5 py-4 text-center text-[9px] text-fg-dim">
            还没有导出记录
          </div>
        )}
        {jobs.slice(0, 6).map((j) => (
          <div key={j.id} className="rounded-lg border border-ink-700 bg-ink-900/60 p-2 space-y-1.5">
            <div className="flex items-center gap-1.5">
              <span className="text-[9px] font-mono text-fg-dim">#{j.id}</span>
              <span className="text-[9px] text-fg-muted">
                {j.target === "merge" ? "合并" : "分段"}
              </span>
              <span
                className={`text-[8px] px-1 rounded ${
                  j.status === "ready"
                    ? "bg-accent/10 text-accent"
                    : j.status === "error"
                    ? "bg-red-500/10 text-red-300"
                    : "bg-cyan-400/10 text-cyan-200"
                }`}
              >
                {j.status === "ready" ? "完成" : j.status === "error" ? "失败" : j.status === "running" ? "导出中" : "排队"}
              </span>
              <div className="flex-1" />
              {(j.status === "running" || j.status === "queued") && (
                <button type="button" className="text-[8px] text-fg-dim hover:text-red-300" onClick={() => onCancel(j)}>
                  取消
                </button>
              )}
              {j.status !== "running" && j.status !== "queued" && (
                <button type="button" className="text-fg-dim hover:text-red-300" onClick={() => onDelete(j)} title="删除记录">
                  <X size={10} />
                </button>
              )}
            </div>
            <div className="h-1 rounded-full bg-ink-800 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${
                  j.status === "error" ? "bg-red-400/70" : "bg-accent"
                }`}
                style={{ width: `${j.status === "error" ? 100 : j.progress}%` }}
              />
            </div>
            <div className="text-[8px] text-fg-dim truncate" title={j.error || j.statusText}>
              {j.error || j.statusText || `${j.progress}%`}
            </div>
            {j.status === "ready" && j.files.length > 0 && (
              <div className="space-y-0.5">
                {j.files.map((f) => (
                  <a
                    key={f.index}
                    href={veApi.jobFileUrl(j.id, f.index)}
                    className="flex items-center gap-1 text-[8px] text-fg-muted hover:text-accent truncate"
                    title={`${f.name} · ${formatBytes(f.size)}`}
                  >
                    <Download size={8} />
                    <span className="truncate">{f.name}</span>
                  </a>
                ))}
                {j.files.length > 1 && j.zipUrl && (
                  <a href={j.zipUrl} className="flex items-center gap-1 text-[8px] text-accent hover:underline">
                    <Download size={8} /> 打包 ZIP
                  </a>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    </>
  );
}

// ============ 片段检查器 ============
function ClipInspector({
  clip,
  localTime,
  onSelect,
  onRename,
  onIn,
  onOut,
  onSetIn,
  onSetOut,
  onSplit,
  onExport,
  onDelete,
  splitEnabled,
}: {
  clip: VeClip;
  localTime: number;
  onSelect: () => void;
  onRename: (name: string) => void;
  onIn: (v: number) => void;
  onOut: (v: number) => void;
  onSetIn: () => void;
  onSetOut: () => void;
  onSplit: () => void;
  onExport: () => void;
  onDelete: () => void;
  splitEnabled: boolean;
}) {
  return (
    <div className="shrink-0 border-t border-ink-800/80 bg-ink-950/70 px-2.5 py-1 flex items-center gap-1.5 overflow-x-auto">
      <button type="button" onClick={onSelect} className="text-fg-dim hover:text-accent shrink-0" title="定位片段头">
        <ChevronLeft size={12} />
      </button>
      <input
        key={`${clip.id}-name`}
        defaultValue={clip.name}
        onBlur={(e) => {
          const v = e.target.value.trim();
          if (v && v !== clip.name) onRename(v);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
        className="h-6 w-[110px] shrink-0 rounded border border-ink-700 bg-ink-900 px-1.5 text-[10px] text-fg outline-none focus:border-accent/60"
        title="片段名称"
      />
      <label className="flex items-center gap-0.5 shrink-0">
        <span className="text-[8px] text-fg-dim">入</span>
        <TimeInput value={clip.inTime} onCommit={onIn} />
      </label>
      <label className="flex items-center gap-0.5 shrink-0">
        <span className="text-[8px] text-fg-dim">出</span>
        <TimeInput value={clip.outTime} onCommit={onOut} />
      </label>
      <span className="text-[8px] text-fg-dim font-mono shrink-0">
        {formatDuration(clip.duration)} / {Math.round((clip.inTime + localTime) * (clip.fps || 24))}f
      </span>
      <div className="flex-1 min-w-2" />
      <button type="button" className="btn-ghost h-6 px-1.5 text-[8px] shrink-0" onClick={onSetIn} title="把当前播放位置设为入点（I）">
        设入
      </button>
      <button type="button" className="btn-ghost h-6 px-1.5 text-[8px] shrink-0" onClick={onSetOut} title="把当前播放位置设为出点（O）">
        设出
      </button>
      {splitEnabled && (
        <button type="button" className="btn-ghost h-6 px-1.5 text-[8px] shrink-0" onClick={onSplit} title="在当前播放位置切段（S）">
          <Scissors size={9} /> 切段
        </button>
      )}
      <button type="button" className="p-1 text-fg-dim hover:text-accent shrink-0" onClick={onExport} title="导出此段（MP4）">
        <Download size={11} />
      </button>
      <button type="button" className="p-1 text-fg-dim hover:text-red-300 shrink-0" onClick={onDelete} title="删除片段">
        <Trash2 size={11} />
      </button>
    </div>
  );
}

function TimeInput({ value, onCommit }: { value: number; onCommit: (v: number) => void }) {
  const [text, setText] = useState(value.toFixed(3));
  useEffect(() => setText(value.toFixed(3)), [value]);
  const commit = () => {
    const n = Number(text);
    if (Number.isFinite(n)) onCommit(round3(n));
    else setText(value.toFixed(3));
  };
  return (
    <input
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
      }}
      className="h-6 w-[62px] rounded border border-ink-700 bg-ink-900 px-1 font-mono text-[9px] text-fg outline-none focus:border-accent/60"
      title="秒，可精确到 0.001"
    />
  );
}

// ============ 时间轴 ============
function Timeline({
  clips,
  allCount,
  duration,
  selectedClipId,
  playhead,
  trackRef,
  onScrub,
  onScrubStart,
  onSeek,
  onTrimStart,
  onContextMenu,
  splitEnabled,
  onSplitHere,
}: {
  clips: VeClip[];
  allCount: number;
  duration: number;
  selectedClipId: number | null;
  playhead: number;
  trackRef: React.RefObject<HTMLDivElement>;
  onScrub: (t: number) => void;
  onScrubStart: () => void;
  onSeek: (t: number) => void;
  onTrimStart: (e: React.PointerEvent, c: VeClip, side: "in" | "out") => void;
  onContextMenu: (e: React.MouseEvent, c: VeClip) => void;
  splitEnabled: boolean;
  onSplitHere: () => void;
}) {
  const total = Math.max(0.01, duration);
  const scrubbing = useRef({
    active: false,
    lastCommit: 0,
    lastTime: 0,
  });
  const tickCount = useMemo(() => {
    if (total <= 8) return Math.ceil(total);
    if (total <= 40) return 8;
    return 10;
  }, [total]);
  const timeAtEvent = (e: React.PointerEvent | React.MouseEvent) => {
    if (!trackRef.current) return 0;
    const rect = trackRef.current.getBoundingClientRect();
    return clamp(((e.clientX - rect.left) / Math.max(1, rect.width)) * total, 0, total - 0.001);
  };
  return (
    <div className="shrink-0 border-t border-ink-800 bg-ink-950/60 px-2.5 pt-1.5 pb-2">
      <div className="flex items-center gap-2 mb-1">
        <span className="text-[10px] text-fg-muted font-medium">时间轴</span>
        <span className="text-[8px] font-mono text-fg-dim">{formatDuration(total)}</span>
        <span className="text-[8px] text-fg-dim">· {clips.length} 段启用 / {allCount} 段</span>
        <div className="flex-1" />
        {splitEnabled && (
          <button
            type="button"
            className="flex items-center gap-1 h-6 px-1.5 rounded border border-accent/40 bg-accent/5 text-accent text-[9px] hover:bg-accent/15 shrink-0"
            onClick={onSplitHere}
            title="在播放头把当前片段切一刀（S）"
          >
            <Scissors size={10} /> 切一刀
          </button>
        )}
        <span className="text-[8px] text-fg-dim">点击/拖动定位 · 右键片段导出</span>
      </div>
      <div
        ref={trackRef}
        className="relative select-none cursor-ew-resize"
        title="点击或拖动定位播放头；右键片段打开菜单"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          if ((e.target as HTMLElement).closest("[data-trim]")) return;
          const t = timeAtEvent(e);
          scrubbing.current = { active: true, lastCommit: performance.now(), lastTime: t };
          onScrubStart();
          onScrub(t);
          onSeek(t);
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            /* ignore */
          }
        }}
        onPointerMove={(e) => {
          const s = scrubbing.current;
          if (!s.active || e.buttons !== 1) return;
          if ((e.target as HTMLElement).closest("[data-trim]")) return;
          const t = timeAtEvent(e);
          s.lastTime = t;
          // 白线每次指针事件都跟手，视频只按 ~11fps 节流 seek，避免拖动时解码卡顿
          onScrub(t);
          const now = performance.now();
          if (now - s.lastCommit >= 90) {
            s.lastCommit = now;
            onSeek(t);
          }
        }}
        onPointerUp={(e) => {
          const s = scrubbing.current;
          if (!s.active) return;
          s.active = false;
          const t = timeAtEvent(e);
          onScrub(t);
          onSeek(t);
          try {
            e.currentTarget.releasePointerCapture(e.pointerId);
          } catch {
            /* ignore */
          }
        }}
        onPointerCancel={() => {
          const s = scrubbing.current;
          if (!s.active) return;
          s.active = false;
          onSeek(s.lastTime);
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        <div className="relative h-4 mb-0.5">
          {Array.from({ length: tickCount + 1 }).map((_, i) => {
            const p = i / tickCount;
            return (
              <div key={i} className="absolute bottom-0 -translate-x-1/2" style={{ left: `${p * 100}%` }}>
                <div className="text-[7px] text-fg-dim font-mono">{formatDuration(total * p).replace(/\.\d+$/, "")}</div>
                <div className="w-px h-1.5 bg-ink-600 mx-auto" />
              </div>
            );
          })}
        </div>
        <div className="relative h-14 flex gap-[2px] rounded bg-ink-900/80 border border-ink-800 overflow-hidden">
          {clips.map((c) => {
            const selected = c.id === selectedClipId;
            return (
              <div
                key={c.id}
                onContextMenu={(e) => onContextMenu(e, c)}
                className={`relative min-w-[12px] overflow-hidden border-r border-ink-950/80 cursor-pointer ${
                  selected ? "ring-1 ring-inset ring-accent" : "hover:brightness-125"
                }`}
                style={{ flexGrow: Math.max(0.02, c.duration), flexBasis: 0 }}
                title={`${c.name} · ${formatDuration(c.duration)} · 右键导出`}
              >
                {c.thumbUrl && (
                  <div
                    className="absolute inset-0 opacity-35 bg-cover bg-center"
                    style={{ backgroundImage: `url("${c.thumbUrl}")` }}
                  />
                )}
                <div className={`absolute inset-0 ${selected ? "bg-accent/25" : "bg-black/45"}`} />
                <div className="relative px-1.5 pt-1 text-[9px] text-white/90 truncate leading-tight">{c.name}</div>
                <div className="relative px-1.5 text-[8px] text-white/55 font-mono truncate">
                  {formatDuration(c.duration)}
                </div>
                {selected && (
                  <>
                    <div
                      data-trim
                      onPointerDown={(e) => onTrimStart(e, c, "in")}
                      className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize bg-accent/80 hover:bg-accent"
                      title="拖动修改入点"
                    />
                    <div
                      data-trim
                      onPointerDown={(e) => onTrimStart(e, c, "out")}
                      className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize bg-accent/80 hover:bg-accent"
                      title="拖动修改出点"
                    />
                  </>
                )}
              </div>
            );
          })}
          {clips.length === 0 && (
            <div className="flex-1 flex items-center justify-center text-[9px] text-fg-dim">没有启用的片段</div>
          )}
        </div>
        <div
          className="absolute top-[18px] bottom-0 w-[2px] -translate-x-1/2 bg-white shadow-[0_0_5px_rgba(255,255,255,0.65)] pointer-events-none"
          style={{ left: `${clamp((playhead / total) * 100, 0, 100)}%` }}
        >
          <div className="absolute -top-1 left-1/2 -translate-x-1/2 w-3 h-3 rounded-[2px] bg-white shadow-[0_0_5px_rgba(255,255,255,0.65)]" />
        </div>
      </div>
    </div>
  );
}

// ============ 片段右键菜单 ============
function ClipContextMenu({
  clip,
  x,
  y,
  canSplit,
  onClose,
  onExport,
  onSplit,
  onToggle,
  onDelete,
}: {
  clip: VeClip;
  x: number;
  y: number;
  canSplit: boolean;
  onClose: () => void;
  onExport: () => void;
  onSplit: () => void;
  onToggle: () => void;
  onDelete: () => void;
}) {
  const left = x;
  const top = y;
  return (
    <div
      className="absolute inset-0 z-[120]"
      onClick={onClose}
      onContextMenu={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div
        className="absolute w-[210px] rounded-lg border border-ink-600 bg-[#14171f] shadow-2xl shadow-black/70 py-1 overflow-hidden animate-stagger"
        style={{ left, top }}
        onPointerDown={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.preventDefault()}
      >
        <div className="px-2.5 py-1.5 border-b border-ink-700/80">
          <div className="text-[10px] text-fg truncate">{clip.name}</div>
          <div className="text-[8px] text-fg-dim font-mono mt-0.5">
            {formatDuration(clip.duration)} · {formatDuration(clip.inTime)} → {formatDuration(clip.outTime)}
          </div>
        </div>
        <button
          type="button"
          className="w-full px-2.5 py-2 text-left flex items-center gap-2 text-[10px] text-accent hover:bg-accent/10"
          onClick={onExport}
          disabled={clip.missing}
        >
          <Download size={12} />
          <span>导出此段</span>
          <span className="ml-auto text-[8px] text-fg-dim">MP4</span>
        </button>
        <button
          type="button"
          className="w-full px-2.5 py-2 text-left flex items-center gap-2 text-[10px] text-fg hover:bg-white/5 disabled:opacity-35 disabled:hover:bg-transparent"
          onClick={onSplit}
          disabled={!canSplit}
          title={canSplit ? undefined : "先把播放头放到这个片段内"}
        >
          <Scissors size={12} />
          <span>在播放头切段</span>
          <span className="ml-auto text-[8px] text-fg-dim">S</span>
        </button>
        <div className="my-1 border-t border-ink-700/70" />
        <button
          type="button"
          className="w-full px-2.5 py-2 text-left flex items-center gap-2 text-[10px] text-fg-muted hover:bg-white/5"
          onClick={onToggle}
        >
          {clip.enabled ? <X size={12} /> : <Check size={12} />}
          <span>{clip.enabled ? "停用此段" : "启用此段"}</span>
        </button>
        <button
          type="button"
          className="w-full px-2.5 py-2 text-left flex items-center gap-2 text-[10px] text-red-300 hover:bg-red-500/10"
          onClick={onDelete}
        >
          <Trash2 size={12} />
          <span>删除片段</span>
        </button>
      </div>
    </div>
  );
}

// ============ 片段列表 ============
function ClipList({
  project,
  selectedClipId,
  onSelect,
  onContextMenu,
  onToggle,
  onDelete,
  onMove,
  onDrop,
  onSplit,
  splitMode,
  onAdd,
}: {
  project: VeProject;
  selectedClipId: number | null;
  onSelect: (c: VeClip) => void;
  onContextMenu: (e: React.MouseEvent, c: VeClip) => void;
  onToggle: (c: VeClip) => void;
  onDelete: (c: VeClip) => void;
  onMove: (c: VeClip, dir: -1 | 1) => void;
  onDrop: (fromId: number, toId: number) => void;
  onSplit: (c: VeClip) => void;
  splitMode: boolean;
  onAdd: () => void;
}) {
  const [dragId, setDragId] = useState<number | null>(null);
  return (
    <div className="shrink-0 border-t border-ink-800 bg-ink-950/50 flex flex-col" style={{ height: "31%", minHeight: 168 }}>
      <div className="h-7 shrink-0 px-2.5 flex items-center gap-2 border-b border-ink-800/70">
        <span className="text-[10px] text-fg-muted font-medium">片段列表</span>
        <span className="text-[8px] font-mono text-fg-dim">{project.clips.length}</span>
        <span className="text-[8px] text-fg-dim">· 拖拽排序</span>
        <div className="flex-1" />
        <button type="button" className="text-[9px] text-accent hover:underline flex items-center gap-0.5" onClick={onAdd}>
          <Plus size={9} /> 添加
        </button>
      </div>
      <div className="flex-1 overflow-y-auto p-1 space-y-0.5 min-h-0">
        {project.clips.map((c, i) => (
          <div
            key={c.id}
            draggable
            onDragStart={() => setDragId(c.id)}
            onDragEnd={() => setDragId(null)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={() => {
              if (dragId !== null) onDrop(dragId, c.id);
              setDragId(null);
            }}
            onClick={() => onSelect(c)}
            onContextMenu={(e) => onContextMenu(e, c)}
            title={`${c.name} · 右键导出此段`}
            className={`flex items-center gap-1.5 px-1 py-1 rounded cursor-pointer border ${
              c.id === selectedClipId
                ? "bg-accent/10 border-accent/30"
                : "border-transparent hover:bg-ink-800/60"
            } ${c.enabled ? "" : "opacity-45"}`}
          >
            <span className="w-5 text-[8px] font-mono text-fg-dim text-right shrink-0">{String(i + 1).padStart(2, "0")}</span>
            <GripVertical size={10} className="text-fg-dim/50 shrink-0 cursor-grab" />
            <div className="w-10 h-6 rounded overflow-hidden bg-ink-900 border border-ink-800 shrink-0">
              {c.thumbUrl ? (
                <img src={c.thumbUrl} alt="" className="w-full h-full object-cover" loading="lazy" />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-fg-dim">
                  <Film size={9} />
                </div>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[9px] text-fg truncate">{c.name}</div>
              <div className="text-[8px] text-fg-dim font-mono truncate">
                {formatDuration(c.inTime)} → {formatDuration(c.outTime)} · {formatDuration(c.duration)}
              </div>
            </div>
            <div className="text-[8px] text-fg-dim truncate max-w-[100px] hidden xl:block">{c.sourceName}</div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggle(c);
              }}
              className={`w-5 h-5 rounded flex items-center justify-center shrink-0 ${
                c.enabled ? "text-accent hover:bg-accent/10" : "text-fg-dim hover:bg-ink-700"
              }`}
              title={c.enabled ? "从导出/时间轴剔除" : "启用片段"}
            >
              {c.enabled ? <Check size={11} /> : <X size={11} />}
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onMove(c, -1);
              }}
              disabled={i === 0}
              className="p-0.5 text-fg-dim hover:text-fg disabled:opacity-20 shrink-0"
              title="上移"
            >
              <ChevronUp size={10} />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onMove(c, 1);
              }}
              disabled={i === project.clips.length - 1}
              className="p-0.5 text-fg-dim hover:text-fg disabled:opacity-20 shrink-0"
              title="下移"
            >
              <ChevronDown size={10} />
            </button>
            {splitMode && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSplit(c);
                }}
                className="p-0.5 text-fg-dim hover:text-accent shrink-0"
                title="在当前播放头切段"
              >
                <Scissors size={10} />
              </button>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDelete(c);
              }}
              className="p-0.5 text-fg-dim hover:text-red-300 shrink-0"
              title="删除片段"
            >
              <Trash2 size={10} />
            </button>
          </div>
        ))}
        {project.clips.length === 0 && (
          <div className="py-8 text-center text-[9px] text-fg-dim">
            还没有片段，点右上角「添加」
          </div>
        )}
      </div>
    </div>
  );
}

// ============ 素材选择器 ============
function SourcePicker({
  mode,
  sources,
  initial,
  onClose,
  onConfirm,
  onRefreshSources,
  onToast,
}: {
  mode: "split" | "merge";
  sources: VeSource[];
  initial?: number[];
  onClose: () => void;
  onConfirm: (ids: number[]) => void;
  onRefreshSources: () => Promise<VeSource[]>;
  onToast: (text: string, tone?: "ok" | "err") => void;
}) {
  const [selected, setSelected] = useState<Set<number>>(
    () => new Set(initial && initial.length ? initial : [])
  );
  const [search, setSearch] = useState("");
  const [uploading, setUploading] = useState(false);
  const [pct, setPct] = useState(0);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sources.filter((s) => !q || s.name.toLowerCase().includes(q));
  }, [sources, search]);

  const toggle = (s: VeSource) => {
    if (s.missing) return;
    setSelected((prev) => {
      if (mode === "split") return new Set([s.id]);
      const next = new Set(prev);
      if (next.has(s.id)) next.delete(s.id);
      else next.add(s.id);
      return next;
    });
  };

  const upload = async (files: File[]) => {
    if (!files.length) return;
    setUploading(true);
    setPct(0);
    try {
      const res = await libraryApi.uploadFiles(files, null, setPct);
      if (res.errors?.length) onToast(res.errors[0], "err");
      const list = await onRefreshSources();
      const newIds = res.items.map((it) => it.id);
      const valid = newIds.filter((id) => list.some((s) => s.id === id));
      if (valid.length) {
        setSelected((prev) => (mode === "split" ? new Set([valid[0]]) : new Set([...prev, ...valid])));
        onToast(valid.length > 1 ? `已上传 ${valid.length} 个视频` : "视频已上传");
      } else {
        onToast("上传完成，但素材列表尚未刷新", "err");
      }
    } catch (e) {
      onToast((e as Error).message || "上传失败", "err");
    } finally {
      setUploading(false);
      setPct(0);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const body = (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4" onClick={onClose}>
      <div
        className="w-full max-w-[760px] max-h-[82vh] rounded-xl border border-ink-700 bg-[#101218] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="h-11 shrink-0 px-4 flex items-center gap-2 border-b border-ink-800">
          {mode === "split" ? <Scissors size={14} className="text-accent" /> : <Link2 size={14} className="text-accent" />}
          <span className="text-[12px] font-medium">{mode === "split" ? "选择分割源视频" : "选择要拼接的视频"}</span>
          <span className="text-[9px] text-fg-dim">{mode === "split" ? "单个源视频" : "可多选"}</span>
          <div className="flex-1" />
          <button type="button" className="p-1.5 text-fg-dim hover:text-fg" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="p-3 border-b border-ink-800 flex items-center gap-2">
          <div className="flex-1 h-8 rounded-md border border-ink-700 bg-ink-950 flex items-center gap-2 px-2">
            <Search size={12} className="text-fg-dim shrink-0" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索素材库视频…"
              className="flex-1 bg-transparent text-[11px] text-fg outline-none placeholder:text-fg-dim/60"
            />
          </div>
          <button
            type="button"
            className="btn-ghost h-8 px-2.5 text-[10px]"
            onClick={() => fileRef.current?.click()}
            disabled={uploading}
          >
            {uploading ? <Loader2 size={11} className="animate-spin-slow" /> : <Upload size={11} />}
            {uploading ? `上传 ${pct}%` : "上传本地视频"}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="video/*"
            multiple
            className="hidden"
            onChange={(e) => {
              const files = Array.from(e.target.files || []);
              if (files.length) void upload(files);
            }}
          />
        </div>

        {uploading && (
          <div className="h-0.5 bg-ink-800">
            <div className="h-full bg-accent transition-all" style={{ width: `${pct}%` }} />
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-3 min-h-0">
          {filtered.length === 0 ? (
            <div className="h-48 flex flex-col items-center justify-center gap-2 text-[11px] text-fg-dim">
              <Film size={24} />
              没有找到视频
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {filtered.map((s) => {
                const on = selected.has(s.id);
                return (
                  <button
                    key={s.id}
                    type="button"
                    disabled={s.missing}
                    onClick={() => toggle(s)}
                    className={`text-left rounded-lg border overflow-hidden transition-colors disabled:opacity-40 ${
                      on ? "border-accent bg-accent/10" : "border-ink-700 bg-ink-900/60 hover:border-ink-600"
                    }`}
                  >
                    <div className="relative aspect-video bg-ink-950">
                      {s.thumbUrl ? (
                        <img src={s.thumbUrl} alt="" className="w-full h-full object-cover" loading="lazy" />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-fg-dim">
                          <Film size={18} />
                        </div>
                      )}
                      {on && (
                        <div className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-accent text-ink-950 flex items-center justify-center">
                          <Check size={12} strokeWidth={3} />
                        </div>
                      )}
                      <div className="absolute right-1.5 bottom-1.5 px-1 py-0.5 rounded bg-black/65 text-[8px] font-mono text-white/85">
                        {formatDuration(s.duration)}
                      </div>
                    </div>
                    <div className="p-1.5">
                      <div className="text-[10px] text-fg truncate" title={s.name}>{s.name}</div>
                      <div className="text-[8px] text-fg-dim font-mono mt-0.5">
                        {s.width}×{s.height} · {s.fps}fps
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="h-12 shrink-0 px-3 border-t border-ink-800 flex items-center gap-2">
          <span className="text-[10px] text-fg-dim">
            已选 <span className="text-accent font-mono">{selected.size}</span> 个
            {mode === "split" && selected.size > 1 ? "（分割只能选 1 个）" : ""}
          </span>
          <div className="flex-1" />
          <button type="button" className="btn-ghost h-7 px-3 text-[10px]" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn-primary h-7 px-3 text-[10px]"
            disabled={selected.size === 0 || (mode === "split" && selected.size > 1)}
            onClick={() => onConfirm(Array.from(selected))}
          >
            {mode === "split" ? "使用此视频" : `添加 ${selected.size} 个`}
          </button>
        </div>
      </div>
    </div>
  );
  return createPortal(body, document.body);
}

// ============ 通用小组件 ============
function PanelTitle({ icon, title, badge }: { icon: React.ReactNode; title: string; badge?: string }) {
  return (
    <div className="flex items-center gap-1.5 px-0.5">
      <span className="text-accent">{icon}</span>
      <span className="text-[10px] font-medium text-fg">{title}</span>
      {badge !== undefined && <span className="text-[8px] font-mono text-fg-dim">{badge}</span>}
    </div>
  );
}

function BusyOverlay({ text }: { text?: string }) {
  return createPortal(
    <div className="fixed inset-0 z-[90] bg-black/55 backdrop-blur-[2px] flex items-center justify-center">
      <div className="flex items-center gap-2.5 px-4 py-3 rounded-lg border border-ink-700 bg-[#101218] shadow-2xl">
        <Loader2 size={16} className="animate-spin-slow text-accent" />
        <span className="text-[11px] text-fg">{text || "处理中…"}</span>
      </div>
    </div>,
    document.body
  );
}

function Toast({ text, tone }: { text: string; tone: "ok" | "err" }) {
  return createPortal(
    <div
      className={`fixed bottom-5 left-1/2 -translate-x-1/2 z-[100] px-3.5 py-2 rounded-lg border shadow-xl text-[11px] ${
        tone === "err"
          ? "bg-red-950/90 border-red-800/70 text-red-100"
          : "bg-ink-900/95 border-accent/35 text-fg"
      }`}
    >
      {text}
    </div>,
    document.body
  );
}
