// 动画导演台：雪碧图切帧 → 帧动画剪辑 → 时间轴 → 绑定角色动作
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft, ArrowRight, Copy, Download, Film, Grid3X3, ImagePlus, Loader2,
  Pause, Play, Plus, Scissors, Sparkles, Trash2, Upload, Link2, Layers, ChevronDown,
} from "lucide-react";
import { useGameStore } from "@/store/useGameStore";
import { api, type ImageMeta } from "@/lib/api";
import { drawClipFrame, clipDuration, frameDuration, loadImage, getImage, preloadImages, collectClipImageIds } from "@/game/anim";
import { ANIM_SLOTS, type ActorDef, type AnimCategory, type AnimClip, type AnimSlot } from "@/game/types";
import { deepClone, uid } from "@/game/utils";
import { AssetField, AssetPicker, AssetThumb, Field, Modal, NumberInput, Section, Select, TextInput, Toggle } from "./kit";

const CATEGORY_OPTIONS = [
  { value: "player", label: "玩家" }, { value: "enemy", label: "敌人" },
  { value: "boss", label: "Boss" }, { value: "fx", label: "特效" }, { value: "ui", label: "UI" },
];

export default function AnimationDirector() {
  const { data, update, activeClipId, setActiveClip } = useGameStore();
  const clips = data?.clips ?? [];
  const activeClip = clips.find((c) => c.id === activeClipId) ?? clips[0] ?? null;
  const [filter, setFilter] = useState<"all" | AnimCategory>("all");
  const [search, setSearch] = useState("");
  const [playing, setPlaying] = useState(false);
  const [zoom, setZoom] = useState(1.5);
  const [onion, setOnion] = useState(true);
  const [selected, setSelected] = useState(0);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [assetOpen, setAssetOpen] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const [assetMode, setAssetMode] = useState<"add" | "replace">("add");
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [toast, setToast] = useState("");

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const playTimeRef = useRef(0);
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const onionRef = useRef(onion);
  onionRef.current = onion;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const clipRef = useRef<AnimClip | null>(activeClip);
  clipRef.current = activeClip;

  useEffect(() => {
    if (!activeClipId && clips[0]) setActiveClip(clips[0].id);
  }, [activeClipId, clips, setActiveClip]);

  useEffect(() => {
    setSelected(0);
    playTimeRef.current = 0;
  }, [activeClipId]);

  // 切回已有项目时，帧图可能还没进内存缓存；加载完再重绘
  useEffect(() => {
    if (!activeClip) return;
    let alive = true;
    const ids = collectClipImageIds([activeClip]);
    if (!ids.length) return;
    void preloadImages(ids).then(() => { if (alive) draw(); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeClip?.id, activeClip?.frames.length]);

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(""), 2200);
  };

  const patchClip = (recipe: (c: AnimClip) => void) => {
    if (!activeClip) return;
    update((d) => {
      const c = d.clips.find((x) => x.id === activeClip.id);
      if (c) recipe(c);
    });
  };

  const appendFrames = (frames: AnimClip["frames"]) => {
    patchClip((c) => {
      c.frames.push(...frames);
    });
    setSelected(activeClip ? activeClip.frames.length : 0);
  };

  // ---------- 预览绘制 ----------
  const draw = () => {
    const canvas = canvasRef.current;
    const clip = clipRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d")!;
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    // 棋盘格
    const step = 18;
    for (let y = 0; y < H; y += step) {
      for (let x = 0; x < W; x += step) {
        ctx.fillStyle = ((x / step + y / step) % 2 === 0) ? "#151821" : "#101218";
        ctx.fillRect(x, y, step, step);
      }
    }
    // 中线/地线
    const ax = W / 2;
    const ay = H * 0.76;
    ctx.strokeStyle = "rgba(255,255,255,0.07)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, ay); ctx.lineTo(W, ay);
    ctx.moveTo(ax, 40); ctx.lineTo(ax, H - 30);
    ctx.stroke();
    // 尺寸参考（玩家 28×46）
    if (clip) {
      const s = zoomRef.current;
      ctx.strokeStyle = "rgba(198,244,50,0.2)";
      ctx.setLineDash([4, 4]);
      ctx.strokeRect(ax - 14 * s, ay - 46 * s, 28 * s, 46 * s);
      ctx.setLineDash([]);
    }

    if (!clip || clip.frames.length === 0) {
      ctx.fillStyle = "rgba(226,232,240,0.35)";
      ctx.font = "14px Inter Tight, Microsoft YaHei, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("还没有帧。点「添加帧」或「雪碧图切帧」开始。", W / 2, H / 2);
      return;
    }

    const frameAt = (time: number) => {
      const total = clipDuration(clip);
      let t = clip.loop ? (total > 0 ? time % total : 0) : Math.min(time, Math.max(0, total - 0.00001));
      let acc = 0;
      for (const f of clip.frames) {
        const d = frameDuration(clip, f);
        if (t < acc + d) return f;
        acc += d;
      }
      return clip.frames[clip.frames.length - 1];
    };

    const showFrame = playingRef.current
      ? frameAt(playTimeRef.current)
      : clip.frames[Math.min(selectedRef.current, clip.frames.length - 1)];

    if (onionRef.current && !playingRef.current) {
      const idx = Math.min(selectedRef.current, clip.frames.length - 1);
      if (idx > 0) {
        drawClipFrame(ctx, clip, clip.frames[idx - 1], {
          anchorX: ax, anchorY: ay, facing: 1, scale: zoomRef.current,
          offsetX: clip.frames[idx - 1].offsetX, offsetY: clip.frames[idx - 1].offsetY, alpha: 0.2,
        });
      }
    }
    if (showFrame) {
      drawClipFrame(ctx, clip, showFrame, {
        anchorX: ax, anchorY: ay, facing: 1, scale: zoomRef.current,
      });
      // 判定盒
      const hb = clip.hitbox;
      if (hb) {
        const s = zoomRef.current;
        const fx = ax - (clip.pivotX * showFrame.w) * s;
        const fy = ay - (clip.pivotY * showFrame.h) * s;
        ctx.strokeStyle = "rgba(56,189,248,0.75)";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(fx + hb.x * s, fy + hb.y * s, hb.w * s, hb.h * s);
      }
    }
    // 枢轴
    ctx.fillStyle = "#c6f432";
    ctx.beginPath();
    ctx.arc(ax, ay, 4, 0, 6.3);
    ctx.fill();
    ctx.font = "10px JetBrains Mono, monospace";
    ctx.fillStyle = "rgba(198,244,50,0.8)";
    ctx.textAlign = "left";
    ctx.fillText("PIVOT", ax + 8, ay - 6);

    if (playingRef.current) {
      // 播放条
      const total = clipDuration(clip);
      const t = total > 0 ? playTimeRef.current % total : 0;
      ctx.fillStyle = "rgba(0,0,0,0.5)";
      ctx.fillRect(20, H - 20, W - 40, 6);
      ctx.fillStyle = "#c6f432";
      ctx.fillRect(20, H - 20, (W - 40) * (total > 0 ? t / total : 0), 6);
    }
  };

  useMemo(() => {
    // 数据变化时同步重绘（在渲染阶段之后由 effect 处理）
    return null;
  }, []);

  useEffect(() => {
    draw();
  });

  useEffect(() => {
    if (!playing || !activeClip) return;
    let raf = 0;
    let last = performance.now();
    const loop = (ts: number) => {
      const dt = Math.min(0.05, (ts - last) / 1000);
      last = ts;
      playTimeRef.current += dt;
      draw();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [playing, activeClip]);

  // ---------- 剪辑操作 ----------
  const createClip = () => {
    const id = uid("clip");
    update((d) => {
      d.clips.push({
        id, name: `新动画 ${d.clips.length + 1}`, category: "player", fps: 12, loop: true,
        pivotX: 0.5, pivotY: 1, scale: 1, frames: [], events: [], hitbox: undefined,
      });
    });
    setActiveClip(id);
    setSelected(0);
    notify("已创建剪辑，接着添加帧吧");
  };

  const deleteClip = () => {
    if (!activeClip) return;
    if (!window.confirm(`删除剪辑「${activeClip.name}」？已绑定到该剪辑的动作槽会恢复程序化绘制。`)) return;
    const clipId = activeClip.id;
    const remaining = clips.filter((c) => c.id !== clipId);
    update((d) => {
      d.clips = d.clips.filter((c) => c.id !== clipId);
      const unbind = (a: ActorDef) => {
        for (const slot of ANIM_SLOTS) {
          if (a.anims[slot.key]?.clipId === clipId) {
            a.anims[slot.key] = { clipId: null, offsetX: 0, offsetY: 0, scale: 1 };
          }
        }
      };
      unbind(d.player);
      d.actors.forEach(unbind);
    });
    setActiveClip(remaining[0]?.id ?? null);
    notify("剪辑已删除");
  };

  const filtered = clips.filter((c) => {
    if (filter !== "all" && c.category !== filter) return false;
    if (search && !c.name.toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });

  const addFrameFromAsset = async (imageId: number) => {
    if (!imageId) return;
    const img = await loadImage(imageId);
    if (!img) { notify("素材加载失败"); return; }
    const frame: AnimClip["frames"][number] = {
      imageId, x: 0, y: 0, w: img.naturalWidth, h: img.naturalHeight,
      duration: 0, offsetX: 0, offsetY: 0, scale: 1, rotation: 0,
    };
    if (!activeClip) {
      const id = uid("clip");
      update((d) => {
        d.clips.push({
          id, name: "新动画", category: "player", fps: 12, loop: true,
          pivotX: 0.5, pivotY: 1, scale: 1, frames: [frame], events: [],
        });
      });
      setActiveClip(id);
      notify(`已创建剪辑并添加素材 #${imageId}`);
      return;
    }
    appendFrames([frame]);
    notify(`已添加素材 #${imageId}`);
  };

  const replaceFrameFromAsset = async (imageId: number) => {
    if (!imageId || !activeClip || !activeClip.frames[selected]) return;
    const img = await loadImage(imageId);
    if (!img) { notify("素材加载失败"); return; }
    patchClip((c) => {
      const old = c.frames[selected];
      if (!old) return;
      c.frames[selected] = {
        ...old, imageId, x: 0, y: 0, w: img.naturalWidth, h: img.naturalHeight,
      };
    });
    notify(`第 ${selected + 1} 帧已替换为素材 #${imageId}`);
  };

  const openAsset = (mode: "add" | "replace") => {
    setAssetMode(mode);
    setAssetOpen(true);
  };

  // 从素材库按选择顺序批量组帧（适合已经切成单张 PNG 的序列帧）
  const addFramesFromAssets = async (ids: number[]) => {
    if (!ids.length) return;
    const frames: AnimClip["frames"] = [];
    for (const imageId of ids) {
      const img = await loadImage(imageId);
      if (!img) continue;
      frames.push({
        imageId, x: 0, y: 0, w: img.naturalWidth, h: img.naturalHeight,
        duration: 0, offsetX: 0, offsetY: 0, scale: 1, rotation: 0,
      });
    }
    if (!frames.length) { notify("素材加载失败"); return; }
    if (!activeClip) {
      const cid = uid("clip");
      update((d) => {
        d.clips.push({
          id: cid, name: "序列帧动画", category: "player", fps: 12, loop: true,
          pivotX: 0.5, pivotY: 1, scale: 1, frames, events: [],
        });
      });
      setActiveClip(cid);
    } else {
      appendFrames(frames);
    }
    notify(`已按选择顺序加入 ${frames.length} 帧`);
  };

  const removeFrame = (idx: number) => {
    if (!activeClip) return;
    patchClip((c) => { c.frames.splice(idx, 1); });
    setSelected(Math.max(0, Math.min(idx, (activeClip.frames.length || 1) - 2)));
  };

  const duplicateFrame = (idx: number) => {
    if (!activeClip) return;
    patchClip((c) => { c.frames.splice(idx + 1, 0, deepClone(c.frames[idx])); });
    setSelected(idx + 1);
  };

  const moveFrame = (idx: number, dir: number) => {
    if (!activeClip) return;
    const to = idx + dir;
    if (to < 0 || to >= activeClip.frames.length) return;
    patchClip((c) => {
      const [f] = c.frames.splice(idx, 1);
      c.frames.splice(to, 0, f);
    });
    setSelected(to);
  };

  const exportJson = () => {
    if (!activeClip) return;
    const blob = new Blob([JSON.stringify(activeClip, null, 2)], { type: "application/json" });
    downloadBlob(blob, `${activeClip.name}.clip.json`);
  };

  const exportSheet = async () => {
    if (!activeClip || activeClip.frames.length === 0) return;
    const frames = activeClip.frames;
    const width = frames.reduce((s, f) => s + f.w, 0);
    const height = Math.max(...frames.map((f) => f.h));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d")!;
    let x = 0;
    for (const f of frames) {
      const img = getImage(f.imageId) ?? await loadImage(f.imageId);
      if (img) ctx.drawImage(img, f.x, f.y, f.w, f.h, x, 0, f.w, f.h);
      x += f.w;
    }
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (blob) downloadBlob(blob, `${activeClip.name}.sheet.png`);
  };

  const bindings = useMemo(() => {
    if (!data || !activeClip) return [];
    const out: string[] = [];
    const scan = (a: ActorDef) => {
      for (const slot of ANIM_SLOTS) {
        if (a.anims[slot.key]?.clipId === activeClip.id) out.push(`${a.name} · ${slot.label}`);
      }
    };
    scan(data.player);
    data.actors.forEach(scan);
    return out;
  }, [data, activeClip]);

  const [bindActor, setBindActor] = useState("player");
  const [bindSlot, setBindSlot] = useState<AnimSlot>("idle");
  const bindActorOptions = useMemo(() => {
    if (!data) return [];
    return [
      { value: "player", label: `${data.player.name}（玩家）` },
      ...data.actors.map((a) => ({ value: a.id, label: `${a.name}${a.kind === "boss" ? "（Boss）" : ""}` })),
    ];
  }, [data]);

  const applyBinding = () => {
    if (!activeClip) return;
    update((d) => {
      const actor = bindActor === "player" ? d.player : d.actors.find((a) => a.id === bindActor);
      if (actor) {
        actor.anims[bindSlot] = { clipId: activeClip.id, offsetX: 0, offsetY: 0, scale: 1 };
      }
    });
    const actorName = bindActorOptions.find((o) => o.value === bindActor)?.label ?? bindActor;
    const slotName = ANIM_SLOTS.find((s) => s.key === bindSlot)?.label ?? bindSlot;
    notify(`已把「${activeClip.name}」绑定到 ${actorName} · ${slotName}`);
  };

  if (!data) return null;

  return (
    <div className="flex h-full min-h-0">
      {/* 左：剪辑列表 */}
      <aside className="flex w-60 shrink-0 flex-col border-r border-ink-700 bg-ink-950/30">
        <div className="border-b border-ink-700 p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-[11px] font-semibold"><Film size={13} className="text-accent" /> 动画剪辑</span>
            <button className="btn-primary px-2 py-1 text-[10px]" onClick={createClip}><Plus size={11} /> 新建</button>
          </div>
          <input className="input mb-2 w-full py-1 text-[11px]" placeholder="搜索剪辑…" value={search} onChange={(e) => setSearch(e.target.value)} />
          <div className="flex flex-wrap gap-1">
            <FilterChip active={filter === "all"} onClick={() => setFilter("all")}>全部</FilterChip>
            {CATEGORY_OPTIONS.map((c) => (
              <FilterChip key={c.value} active={filter === c.value} onClick={() => setFilter(c.value as AnimCategory)}>{c.label}</FilterChip>
            ))}
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-2">
          {filtered.map((c) => (
            <button
              key={c.id}
              onClick={() => setActiveClip(c.id)}
              className={`mb-1.5 flex w-full items-center gap-2 rounded-lg border p-1.5 text-left transition ${
                activeClip?.id === c.id ? "border-accent/60 bg-accent/5" : "border-transparent hover:border-ink-600 hover:bg-ink-800/60"
              }`}
            >
              <FrameThumb clip={c} index={0} size={38} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[11px] font-medium">{c.name}</div>
                <div className="font-mono text-[9px] text-fg-dim">{c.frames.length} 帧 · {clipDuration(c).toFixed(2)}s · {c.loop ? "循环" : "单次"}</div>
              </div>
              {bindings.some((b) => b.includes(c.name)) && <Link2 size={11} className="text-accent" />}
            </button>
          ))}
          {filtered.length === 0 && <div className="px-2 py-8 text-center text-[11px] text-fg-dim">还没有剪辑<br />点右上角「新建」</div>}
        </div>
        <div className="border-t border-ink-700 p-2">
          <button className="btn-ghost flex w-full items-center justify-center gap-1.5 py-1.5 text-[11px]" onClick={() => setSheetOpen(true)}>
            <Scissors size={12} /> 雪碧图切帧导入
          </button>
        </div>
      </aside>

      {/* 中：预览 + 时间轴 */}
      <main className="flex min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b border-ink-700 bg-ink-950/40 px-3 py-2">
          <button className="btn-ghost px-2 py-1 text-[11px]" onClick={() => setPlaying((v) => !v)} disabled={!activeClip || activeClip.frames.length === 0}>
            {playing ? <Pause size={12} /> : <Play size={12} />}{playing ? "暂停" : "播放"}
          </button>
          <button className="btn-ghost px-2 py-1 text-[11px]" onClick={() => openAsset("add")}><ImagePlus size={12} /> 添加帧</button>
          <button className="btn-ghost px-2 py-1 text-[11px]" onClick={() => setBatchOpen(true)}><Layers size={12} /> 批量帧</button>
          <button className="btn-ghost px-2 py-1 text-[11px]" onClick={() => setSheetOpen(true)}><Grid3X3 size={12} /> 雪碧图切帧</button>
          <span className="mx-1 h-4 w-px bg-ink-600" />
          <label className="flex items-center gap-1.5 text-[10px] text-fg-dim">
            缩放
            <input type="range" min={0.4} max={4} step={0.1} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} className="w-24" />
            <span className="w-8 font-mono text-[10px] text-fg">{zoom.toFixed(1)}x</span>
          </label>
          <Toggle checked={onion} onChange={setOnion} label="洋葱皮" />
          <div className="flex-1" />
          <button className="btn-ghost px-2 py-1 text-[10px]" onClick={exportSheet} title="把帧拼成一张横向精灵表 PNG"><Download size={11} /> 精灵表</button>
          <button className="btn-ghost px-2 py-1 text-[10px]" onClick={exportJson} title="导出剪辑 JSON"><Download size={11} /> JSON</button>
        </div>

        <div className="relative min-h-0 flex-1 bg-ink-950/60">
          <canvas ref={canvasRef} width={1000} height={560} className="h-full w-full" />
          <div className="pointer-events-none absolute left-3 top-3 flex flex-col gap-1 text-[10px]">
            {activeClip ? (
              <>
                <span className="w-fit rounded bg-ink-950/80 px-2 py-1 font-mono text-fg-muted">
                  {activeClip.name} · {activeClip.frames.length} 帧 · {activeClip.fps}fps · {clipDuration(activeClip).toFixed(2)}s
                </span>
                {bindings.length > 0 && (
                  <span className="w-fit max-w-[520px] rounded bg-accent/10 px-2 py-1 text-accent">
                    已绑定：{bindings.slice(0, 5).join("、")}{bindings.length > 5 ? ` 等 ${bindings.length} 处` : ""}
                  </span>
                )}
              </>
            ) : (
              <span className="rounded bg-ink-950/80 px-2 py-1 font-mono text-fg-dim">未选择剪辑</span>
            )}
          </div>
          {toast && <div className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-md border border-accent/30 bg-ink-950/90 px-3 py-1.5 text-[11px] text-accent">{toast}</div>}
        </div>

        {/* 时间轴 */}
        <div className="h-[164px] shrink-0 border-t border-ink-700 bg-ink-950/40">
          <div className="flex items-center justify-between px-3 py-1.5">
            <span className="text-[10px] uppercase tracking-[0.14em] text-fg-dim">时间轴 · 点击选帧，拖动排序</span>
            <span className="font-mono text-[10px] text-fg-dim">
              {activeClip ? `帧 ${Math.min(selected + 1, activeClip.frames.length)} / ${activeClip.frames.length}` : ""}
            </span>
          </div>
          <div className="flex h-[118px] gap-2 overflow-x-auto px-3 pb-2">
            {activeClip?.frames.map((f, i) => (
              <div
                key={i}
                draggable
                onDragStart={() => setDragIdx(i)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (dragIdx === null || dragIdx === i || !activeClip) return;
                  patchClip((c) => {
                    const [moved] = c.frames.splice(dragIdx, 1);
                    c.frames.splice(i, 0, moved);
                  });
                  setSelected(i);
                  setDragIdx(null);
                }}
                onDragEnd={() => setDragIdx(null)}
                onClick={() => { setSelected(i); setPlaying(false); }}
                className={`group relative flex w-[104px] shrink-0 cursor-grab flex-col items-center rounded-lg border p-1 transition ${
                  selected === i ? "border-accent bg-accent/5" : "border-ink-700 bg-ink-900/60 hover:border-ink-500"
                }`}
              >
                <FrameCanvas frame={f} clip={activeClip} size={64} />
                <div className="mt-0.5 flex w-full items-center justify-between">
                  <span className="font-mono text-[9px] text-fg-dim">#{i + 1}</span>
                  <span className="font-mono text-[9px] text-fg-muted">{(frameDuration(activeClip, f)).toFixed(2)}s</span>
                </div>
                <div className="absolute right-0.5 top-0.5 hidden gap-0.5 group-hover:flex">
                  <button className="rounded bg-ink-950/90 p-0.5 text-fg-dim hover:text-accent" title="左移" onClick={(e) => { e.stopPropagation(); moveFrame(i, -1); }}><ArrowLeft size={10} /></button>
                  <button className="rounded bg-ink-950/90 p-0.5 text-fg-dim hover:text-accent" title="右移" onClick={(e) => { e.stopPropagation(); moveFrame(i, 1); }}><ArrowRight size={10} /></button>
                  <button className="rounded bg-ink-950/90 p-0.5 text-fg-dim hover:text-accent" title="复制" onClick={(e) => { e.stopPropagation(); duplicateFrame(i); }}><Copy size={10} /></button>
                  <button className="rounded bg-ink-950/90 p-0.5 text-fg-dim hover:text-danger" title="删除" onClick={(e) => { e.stopPropagation(); removeFrame(i); }}><Trash2 size={10} /></button>
                </div>
              </div>
            ))}
            {activeClip && (
              <button
                className="flex w-[80px] shrink-0 flex-col items-center justify-center rounded-lg border border-dashed border-ink-600 text-fg-dim hover:border-accent/50 hover:text-accent"
                onClick={() => openAsset("add")}
              >
                <Plus size={16} />
                <span className="mt-1 text-[9px]">添加帧</span>
              </button>
            )}
            {!activeClip && <div className="flex items-center px-4 text-[11px] text-fg-dim">先新建一个剪辑</div>}
          </div>
        </div>
      </main>

      {/* 右：属性 */}
      <aside className="w-[320px] shrink-0 overflow-auto border-l border-ink-700 bg-ink-950/30 p-3">
        {activeClip ? (
          <div className="space-y-3">
            <Section
              title="剪辑属性"
              actions={<button className="btn-danger px-2 py-0.5 text-[10px]" onClick={deleteClip}><Trash2 size={10} /> 删除</button>}
              className="!p-3"
            >
              <div className="space-y-2.5">
                <Field label="名称"><TextInput value={activeClip.name} onChange={(v) => patchClip((c) => { c.name = v; })} /></Field>
                <div className="grid grid-cols-2 gap-2">
                  <Field label="分类">
                    <Select value={activeClip.category} onChange={(v) => patchClip((c) => { c.category = v as AnimCategory; })} options={CATEGORY_OPTIONS} />
                  </Field>
                  <Field label="FPS"><NumberInput value={activeClip.fps} min={1} max={60} onChange={(v) => patchClip((c) => { c.fps = v; })} /></Field>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Field label="枢轴 X（0-1）"><NumberInput value={activeClip.pivotX} step={0.01} min={0} max={1} onChange={(v) => patchClip((c) => { c.pivotX = v; })} /></Field>
                  <Field label="枢轴 Y（0-1）"><NumberInput value={activeClip.pivotY} step={0.01} min={0} max={1} onChange={(v) => patchClip((c) => { c.pivotY = v; })} /></Field>
                </div>
                <div className="flex items-center justify-between">
                  <Toggle checked={activeClip.loop} onChange={(v) => patchClip((c) => { c.loop = v; })} label="循环播放" />
                  <Field label="整体缩放" className="w-24"><NumberInput value={activeClip.scale} step={0.05} onChange={(v) => patchClip((c) => { c.scale = v; })} /></Field>
                </div>
                <div>
                  <div className="mb-1 text-[10px] uppercase tracking-[0.12em] text-fg-dim">判定盒（供引擎参考）</div>
                  <div className="grid grid-cols-4 gap-1">
                    {(["x", "y", "w", "h"] as const).map((k) => (
                      <input
                        key={k}
                        className="input py-1 text-center font-mono text-[10px]"
                        placeholder={k}
                        value={activeClip.hitbox ? activeClip.hitbox[k] : ""}
                        onChange={(e) => {
                          const v = Number(e.target.value) || 0;
                          patchClip((c) => {
                            c.hitbox = { x: 0, y: 0, w: 28, h: 46, ...(c.hitbox || {}), [k]: v };
                          });
                        }}
                      />
                    ))}
                  </div>
                </div>
              </div>
            </Section>

            {/* 当前帧 */}
            <Section title={`当前帧 #${Math.min(selected + 1, activeClip.frames.length)}`} className="!p-3">
              {activeClip.frames[selected] ? (
                <div className="space-y-2.5">
                  <div className="flex items-center gap-2">
                    <FrameCanvas frame={activeClip.frames[selected]} clip={activeClip} size={74} />
                    <div className="flex-1 text-[10px] text-fg-dim">
                      <div className="font-mono">素材 #{activeClip.frames[selected].imageId}</div>
                      <div className="font-mono">裁切 {activeClip.frames[selected].x},{activeClip.frames[selected].y} {activeClip.frames[selected].w}×{activeClip.frames[selected].h}</div>
                      <button className="mt-1 text-accent/80 hover:text-accent" onClick={() => openAsset("replace")}>替换素材</button>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <Field label="持续（秒，0=用FPS）"><NumberInput value={activeClip.frames[selected].duration} step={0.01} onChange={(v) => patchClip((c) => { c.frames[selected].duration = v; })} /></Field>
                    <Field label="旋转角度"><NumberInput value={activeClip.frames[selected].rotation} onChange={(v) => patchClip((c) => { c.frames[selected].rotation = v; })} /></Field>
                    <Field label="偏移 X"><NumberInput value={activeClip.frames[selected].offsetX} onChange={(v) => patchClip((c) => { c.frames[selected].offsetX = v; })} /></Field>
                    <Field label="偏移 Y"><NumberInput value={activeClip.frames[selected].offsetY} onChange={(v) => patchClip((c) => { c.frames[selected].offsetY = v; })} /></Field>
                    <Field label="帧缩放"><NumberInput value={activeClip.frames[selected].scale} step={0.05} onChange={(v) => patchClip((c) => { c.frames[selected].scale = v; })} /></Field>
                    <Field label="裁切 X"><NumberInput value={activeClip.frames[selected].x} onChange={(v) => patchClip((c) => { c.frames[selected].x = v; })} /></Field>
                    <Field label="裁切 Y"><NumberInput value={activeClip.frames[selected].y} onChange={(v) => patchClip((c) => { c.frames[selected].y = v; })} /></Field>
                    <Field label="裁切宽"><NumberInput value={activeClip.frames[selected].w} onChange={(v) => patchClip((c) => { c.frames[selected].w = v; })} /></Field>
                    <Field label="裁切高"><NumberInput value={activeClip.frames[selected].h} onChange={(v) => patchClip((c) => { c.frames[selected].h = v; })} /></Field>
                  </div>
                </div>
              ) : <div className="text-[11px] text-fg-dim">选择一帧后编辑。</div>}
            </Section>

            {/* 事件 */}
            <Section title="帧事件" desc="命中 / 音效 / 特效，运行时按帧触发。" className="!p-3">
              <div className="space-y-1.5">
                {(activeClip.events || []).map((ev, i) => (
                  <div key={i} className="flex items-center gap-1">
                    <NumberInput className="w-12 shrink-0" value={ev.frame} onChange={(v) => patchClip((c) => { c.events[i].frame = v; })} />
                    <Select
                      className="w-20 shrink-0"
                      value={ev.type}
                      onChange={(v) => patchClip((c) => { c.events[i].type = v as any; })}
                      options={[{ value: "sound", label: "音效" }, { value: "hit", label: "命中" }, { value: "effect", label: "特效" }, { value: "custom", label: "自定义" }]}
                    />
                    <input className="input min-w-0 flex-1 py-1 text-[10px]" value={ev.value} onChange={(e) => patchClip((c) => { c.events[i].value = e.target.value; })} />
                    <button className="p-1 text-fg-dim hover:text-danger" onClick={() => patchClip((c) => { c.events.splice(i, 1); })}><Trash2 size={11} /></button>
                  </div>
                ))}
                <button className="text-[10px] text-accent/80 hover:text-accent" onClick={() => patchClip((c) => { c.events.push({ frame: selected, type: "sound", value: "hit" }); })}>+ 添加事件</button>
              </div>
            </Section>

            {/* 绑定 */}
            <Section title="绑定到角色动作" desc="绑定后，游戏运行时这个动作会播放当前剪辑。" className="!p-3">
              <div className="space-y-2">
                <Field label="角色">
                  <Select value={bindActor} onChange={setBindActor} options={bindActorOptions} />
                </Field>
                <Field label="动作槽">
                  <Select value={bindSlot} onChange={(v) => setBindSlot(v as AnimSlot)} options={ANIM_SLOTS.map((s) => ({ value: s.key, label: `${s.label} · ${s.hint}` }))} />
                </Field>
                <button className="btn-primary w-full py-1.5 text-[11px]" onClick={applyBinding}><Link2 size={12} /> 绑定当前剪辑</button>
                <button
                  className="btn-ghost w-full py-1 text-[10px]"
                  onClick={() => {
                    update((d) => {
                      const actor = bindActor === "player" ? d.player : d.actors.find((a) => a.id === bindActor);
                      if (actor) actor.anims[bindSlot] = { clipId: null, offsetX: 0, offsetY: 0, scale: 1 };
                    });
                    notify("已解绑该动作槽");
                  }}
                >解绑该动作槽（恢复程序化绘制）</button>
                {bindings.length > 0 && (
                  <div className="rounded border border-ink-700 bg-ink-950/60 p-2 text-[10px] text-fg-muted">
                    当前剪辑绑定：{bindings.join("、")}
                  </div>
                )}
              </div>
            </Section>
          </div>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
            <Layers size={30} className="text-fg-dim" />
            <p className="text-xs text-fg-dim">还没有动画剪辑<br />新建后即可切帧、预览、绑定角色</p>
            <button className="btn-primary text-xs" onClick={createClip}><Plus size={12} /> 新建剪辑</button>
          </div>
        )}
      </aside>

      <AssetPicker
        open={assetOpen}
        onClose={() => setAssetOpen(false)}
        onPick={(id) => { void (assetMode === "replace" ? replaceFrameFromAsset(id) : addFrameFromAsset(id)); }}
        title={assetMode === "replace" ? "替换当前帧素材" : "添加帧素材"}
      />
      <BatchFrameModal
        open={batchOpen}
        onClose={() => setBatchOpen(false)}
        onAdd={addFramesFromAssets}
      />
      <SpriteSheetModal
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        onDone={(frames, msg) => {
          if (!frames.length) { notify("没有切出有效帧，请检查网格参数"); return; }
          if (!activeClip) {
            const cid = uid("clip");
            update((d) => {
              d.clips.push({
                id: cid, name: "雪碧图动画", category: "player", fps: 12, loop: true,
                pivotX: 0.5, pivotY: 1, scale: 1, frames, events: [],
              });
            });
            setActiveClip(cid);
            notify(`已创建剪辑 · ${msg}`);
            return;
          }
          appendFrames(frames);
          notify(msg);
        }}
      />
    </div>
  );
}

function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={`rounded px-1.5 py-0.5 text-[9px] transition ${active ? "bg-accent text-ink-950" : "bg-ink-800 text-fg-dim hover:text-fg"}`}
    >
      {children}
    </button>
  );
}

function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// 帧缩略图（支持裁切）
function FrameCanvas({ frame, clip, size }: { frame: AnimClip["frames"][number]; clip: AnimClip; size: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let alive = true;
    const paint = (img: HTMLImageElement | null) => {
      if (!alive) return;
      const ctx = canvas.getContext("2d")!;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = size * dpr;
      canvas.height = size * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);
      if (!img || !img.complete) return;
      const scale = Math.min(size / frame.w, size / frame.h);
      const w = frame.w * scale;
      const h = frame.h * scale;
      ctx.drawImage(img, frame.x, frame.y, frame.w, frame.h, (size - w) / 2, (size - h) / 2, w, h);
    };
    const img = getImage(frame.imageId);
    if (img && img.complete) {
      paint(img);
    } else {
      void loadImage(frame.imageId).then((loaded) => {
        if (loaded && alive) { paint(loaded); setTick((t) => t + 1); }
      });
    }
    return () => { alive = false; };
  }, [frame.imageId, frame.x, frame.y, frame.w, frame.h, size, tick]);
  return <canvas ref={ref} style={{ width: size, height: size }} className="rounded bg-ink-950/80 checker-bg" />;
}

function FrameThumb({ clip, index, size }: { clip: AnimClip; index: number; size: number }) {
  const frame = clip.frames[index];
  if (!frame) return <div className="checker-bg rounded border border-ink-700" style={{ width: size, height: size }} />;
  return <FrameCanvas frame={frame} clip={clip} size={size} />;
}

// ---------------- 雪碧图切帧 ----------------
function SpriteSheetModal({
  open, onClose, onDone,
}: {
  open: boolean;
  onClose: () => void;
  onDone: (frames: AnimClip["frames"], msg: string) => void;
}) {
  const [sheetId, setSheetId] = useState<number | null>(null);
  const [fw, setFw] = useState(64);
  const [fh, setFh] = useState(64);
  const [cols, setCols] = useState(4);
  const [rows, setRows] = useState(4);
  const [margin, setMargin] = useState(0);
  const [spacing, setSpacing] = useState(0);
  const [start, setStart] = useState(0);
  const [count, setCount] = useState(0);
  const [separate, setSeparate] = useState(true);
  const [prefix, setPrefix] = useState("frame");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [imgInfo, setImgInfo] = useState<{ w: number; h: number } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    setProgress("");
    setBusy(false);
  }, [open]);

  useEffect(() => {
    if (!sheetId) { setImgInfo(null); return; }
    void loadImage(sheetId).then((img) => {
      if (!img) return;
      setImgInfo({ w: img.naturalWidth, h: img.naturalHeight });
    });
  }, [sheetId]);

  // 网格预览
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d")!;
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = "#0d1017";
    ctx.fillRect(0, 0, W, H);
    const img = sheetId ? getImage(sheetId) : null;
    if (!img || !img.complete || !imgInfo) {
      ctx.fillStyle = "rgba(226,232,240,0.3)";
      ctx.font = "13px Inter Tight, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("选择一张雪碧图素材", W / 2, H / 2);
      return;
    }
    const scale = Math.min(W / imgInfo.w, H / imgInfo.h);
    const dw = imgInfo.w * scale;
    const dh = imgInfo.h * scale;
    const ox = (W - dw) / 2;
    const oy = (H - dh) / 2;
    ctx.drawImage(img, ox, oy, dw, dh);
    ctx.strokeStyle = "rgba(198,244,50,0.85)";
    ctx.lineWidth = 1;
    const max = count > 0 ? count : cols * rows;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (i < start || i >= start + max) continue;
        const sx = (margin + c * (fw + spacing)) * scale;
        const sy = (margin + r * (fh + spacing)) * scale;
        ctx.strokeRect(ox + sx, oy + sy, fw * scale, fh * scale);
      }
    }
    ctx.fillStyle = "rgba(198,244,50,0.9)";
    ctx.font = "10px JetBrains Mono, monospace";
    ctx.textAlign = "left";
    ctx.fillText(`${imgInfo.w} × ${imgInfo.h}px`, ox + 4, oy + 12);
  }, [sheetId, imgInfo, fw, fh, cols, rows, margin, spacing, start, count]);

  const autoCalc = () => {
    if (!imgInfo) return;
    const c = Math.max(1, Math.floor((imgInfo.w - margin * 2 + spacing) / (fw + spacing)));
    const r = Math.max(1, Math.floor((imgInfo.h - margin * 2 + spacing) / (fh + spacing)));
    setCols(c);
    setRows(r);
    setCount(0);
  };

  const fitFrameSize = () => {
    if (!imgInfo) return;
    const c = Math.max(1, cols);
    const r = Math.max(1, rows);
    setFw(Math.max(1, Math.floor((imgInfo.w - margin * 2 - spacing * (c - 1)) / c)));
    setFh(Math.max(1, Math.floor((imgInfo.h - margin * 2 - spacing * (r - 1)) / r)));
  };

  const slice = async () => {
    if (!sheetId || !imgInfo) return;
    const img = getImage(sheetId);
    if (!img) return;
    const max = Math.min(count > 0 ? count : cols * rows, cols * rows - start);
    if (max <= 0) { setProgress("没有可切的帧"); return; }
    setBusy(true);
    try {
      const frames: AnimClip["frames"] = [];
      if (separate) {
        const items: { name: string; blob: Blob; width: number; height: number }[] = [];
        for (let i = 0; i < max; i++) {
          const idx = start + i;
          const r = Math.floor(idx / cols);
          const c = idx % cols;
          const sx = margin + c * (fw + spacing);
          const sy = margin + r * (fh + spacing);
          if (sx + fw > imgInfo.w || sy + fh > imgInfo.h) continue;
          const cv = document.createElement("canvas");
          cv.width = fw;
          cv.height = fh;
          const cctx = cv.getContext("2d")!;
          cctx.drawImage(img, sx, sy, fw, fh, 0, 0, fw, fh);
          const blob = await new Promise<Blob | null>((res) => cv.toBlob(res, "image/png"));
          if (!blob) continue;
          items.push({ name: `${prefix}_${String(i + 1).padStart(2, "0")}`, blob, width: fw, height: fh });
          setProgress(`切帧 ${i + 1}/${max}`);
        }
        if (items.length > 0) {
          setProgress("写入素材库…");
          const { ids } = await api.batchImport(items, null);
          ids.forEach((id) => {
            frames.push({ imageId: id, x: 0, y: 0, w: fw, h: fh, duration: 0, offsetX: 0, offsetY: 0, scale: 1, rotation: 0 });
          });
        }
      } else {
        for (let i = 0; i < max; i++) {
          const idx = start + i;
          const r = Math.floor(idx / cols);
          const c = idx % cols;
          const sx = margin + c * (fw + spacing);
          const sy = margin + r * (fh + spacing);
          if (sx + fw > imgInfo.w || sy + fh > imgInfo.h) continue;
          frames.push({ imageId: sheetId, x: sx, y: sy, w: fw, h: fh, duration: 0, offsetX: 0, offsetY: 0, scale: 1, rotation: 0 });
        }
      }
      onDone(frames, separate ? `已切出 ${frames.length} 张 PNG 并加入素材库` : `已按图集裁切 ${frames.length} 帧`);
      onClose();
    } catch (e: any) {
      setProgress(`失败：${e?.message || e}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title={<span className="flex items-center gap-2"><Scissors size={14} className="text-accent" /> 雪碧图切帧</span>}
      onClose={onClose}
      width="980px"
      footer={
        <>
          <span className="mr-auto font-mono text-[10px] text-fg-dim">{progress}</span>
          <button className="btn-ghost text-xs" onClick={onClose}>取消</button>
          <button className="btn-primary text-xs" disabled={busy || !sheetId} onClick={() => void slice()}>
            {busy ? <Loader2 size={12} className="animate-spin" /> : <Scissors size={12} />} 开始切帧
          </button>
        </>
      }
    >
      <div className="grid gap-4 md:grid-cols-[1fr_340px]">
        <div className="overflow-hidden rounded-lg border border-ink-700 bg-ink-950">
          <canvas ref={canvasRef} width={560} height={400} className="h-[400px] w-full" />
          <div className="flex items-center gap-2 border-t border-ink-700 p-2">
            <AssetThumb id={sheetId} size={34} />
            <button className="btn-ghost flex-1 px-2 py-1 text-[11px]" onClick={() => setPickerOpen(true)}>
              {sheetId ? `雪碧图 #${sheetId}` : "从素材库选择雪碧图"}
            </button>
            {imgInfo && <span className="font-mono text-[10px] text-fg-dim">{imgInfo.w}×{imgInfo.h}</span>}
          </div>
        </div>

        <div className="space-y-3">
          <Section title="网格参数" className="!p-3">
            <div className="grid grid-cols-2 gap-2">
              <Field label="单帧宽"><NumberInput value={fw} min={1} onChange={setFw} /></Field>
              <Field label="单帧高"><NumberInput value={fh} min={1} onChange={setFh} /></Field>
              <Field label="列数"><NumberInput value={cols} min={1} onChange={setCols} /></Field>
              <Field label="行数"><NumberInput value={rows} min={1} onChange={setRows} /></Field>
              <Field label="外边距"><NumberInput value={margin} min={0} onChange={setMargin} /></Field>
              <Field label="帧间距"><NumberInput value={spacing} min={0} onChange={setSpacing} /></Field>
              <Field label="起始帧"><NumberInput value={start} min={0} onChange={setStart} /></Field>
              <Field label="切帧数量（0=全部）"><NumberInput value={count} min={0} onChange={setCount} /></Field>
            </div>
            <button className="btn-ghost mt-2 w-full py-1 text-[10px]" onClick={autoCalc} disabled={!imgInfo}>按图片尺寸自动计算行列</button>
            <button className="btn-ghost mt-1 w-full py-1 text-[10px]" onClick={fitFrameSize} disabled={!imgInfo}>按当前行列均分单帧尺寸</button>
          </Section>

          <Section title="输出方式" className="!p-3">
            <div className="space-y-2">
              <Toggle checked={separate} onChange={setSeparate} label="切成独立 PNG 并入库（推荐）" />
              <p className="text-[10px] leading-4 text-fg-dim">
                开启：每一帧裁成单独 PNG 写入素材库，帧动画引用新图，后续可在素材库精修；
                关闭：帧直接引用原雪碧图的裁切区域，不新增素材。
              </p>
              <Field label="PNG 命名前缀"><TextInput value={prefix} onChange={setPrefix} /></Field>
              <div className="rounded border border-ink-700 bg-ink-950/60 p-2 font-mono text-[10px] text-fg-dim">
                预计输出 {Math.max(0, Math.min(count > 0 ? count : cols * rows, cols * rows - start))} 帧 · {fw}×{fh}px
              </div>
            </div>
          </Section>
        </div>
      </div>
      <AssetPicker open={pickerOpen} onClose={() => setPickerOpen(false)} onPick={(id) => { setSheetId(id); }} title="选择雪碧图" allowClear={false} />
    </Modal>
  );
}

/** 批量帧：从素材库按点选顺序抓取多张 PNG，直接组成一段序列帧 */
function BatchFrameModal({
  open, onClose, onAdd,
}: {
  open: boolean;
  onClose: () => void;
  onAdd: (ids: number[]) => Promise<void>;
}) {
  const [images, setImages] = useState<ImageMeta[]>([]);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);

  const load = async (offset = 0, append = false) => {
    setLoading(true);
    try {
      const res = await api.listImages({ search: search || undefined, limit: 120, offset });
      setImages((prev) => (append ? [...prev, ...res.items] : res.items));
      setTotal(res.total);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setSelected([]);
    void load(0, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const toggle = (id: number) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  return (
    <Modal
      open={open}
      title={<span className="flex items-center gap-2"><Layers size={14} className="text-accent" /> 批量组帧 · 按点选顺序</span>}
      onClose={onClose}
      width="1000px"
      footer={
        <>
          <span className="mr-auto text-[10px] text-fg-dim">已选 {selected.length} 张 · 点选顺序即播放顺序</span>
          <button className="btn-ghost text-xs" onClick={() => setSelected([])}>清空选择</button>
          <button className="btn-ghost text-xs" onClick={onClose}>取消</button>
          <button
            className="btn-primary text-xs"
            disabled={!selected.length || busy}
            onClick={async () => { setBusy(true); await onAdd(selected); setBusy(false); onClose(); }}
          >
            {busy ? <Loader2 size={12} className="animate-spin" /> : <Film size={12} />} 加入 {selected.length} 帧
          </button>
        </>
      }
    >
      <div className="mb-3 flex items-center gap-2">
        <input
          className="input w-full py-1.5 text-xs"
          placeholder="搜索素材名称…（也可以先在素材库把序列帧放进同一分类）"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void load(0, false); }}
        />
        <button className="btn-ghost shrink-0 text-xs" onClick={() => void load(0, false)}>{loading ? "加载中" : "搜索"}</button>
      </div>
      <div className="grid grid-cols-4 gap-2 sm:grid-cols-6 lg:grid-cols-9">
        {images.map((img) => {
          const order = selected.indexOf(img.id);
          return (
            <button
              key={img.id}
              type="button"
              onClick={() => toggle(img.id)}
              className={`group relative overflow-hidden rounded-lg border bg-ink-950 p-1 text-left transition ${
                order >= 0 ? "border-accent shadow-glow" : "border-ink-700 hover:border-ink-500"
              }`}
            >
              <div className="checker-bg flex h-20 items-center justify-center rounded">
                <img src={api.getImageThumbnailUrl(img.id)} className="max-h-full max-w-full object-contain" alt="" loading="lazy" />
              </div>
              {order >= 0 && (
                <span className="absolute right-1 top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1 font-mono text-[10px] font-bold text-ink-950">
                  {order + 1}
                </span>
              )}
              <div className="mt-1 truncate px-0.5 text-[9px] text-fg-muted" title={img.name}>{img.name}</div>
              <div className="px-0.5 font-mono text-[8px] text-fg-dim">#{img.id} · {img.width}×{img.height}</div>
            </button>
          );
        })}
        {!loading && images.length === 0 && (
          <div className="col-span-full py-14 text-center text-xs text-fg-dim">素材库为空。先在「素材库 / 拆图」里导入图片。</div>
        )}
      </div>
      {images.length < total && (
        <div className="mt-3 text-center">
          <button className="btn-ghost text-xs" onClick={() => void load(images.length, true)}>加载更多（{images.length}/{total}）</button>
        </div>
      )}
    </Modal>
  );
}
