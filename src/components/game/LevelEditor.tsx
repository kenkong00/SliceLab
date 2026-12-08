// 关卡编辑器：可视化摆放平台 / 机关 / 敌人 / Boss / 目标，并直接试玩
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlignVerticalJustifyCenter, ArrowUpFromLine, Bot, ChevronDown, CircleDot, Copy,
  Crown, DoorOpen, Flag, FlaskConical, Gem, Grid3X3, Hammer, Hand, Layers,
  LayoutGrid, Minus, MousePointer2, MoveHorizontal, Package, Play, Plus, Redo2,
  Ruler, Square, Trash2, TreePine, Triangle, Undo2, Zap, Maximize2, Eye, EyeOff,
} from "lucide-react";
import { useGameStore } from "@/store/useGameStore";
import { getImage, loadImage } from "@/game/anim";
import type {
  ActorDef, BossEntity, CrateEntity, DecorEntity, EnemyEntity, LadderEntity, LevelDef,
  LevelObjective, PickupEntity, PlatformEntity, PlatformType, PortalEntity, TrapEntity, TrapType,
} from "@/game/types";
import { clamp, deepClone, uid } from "@/game/utils";
import { AssetField, AssetThumb, ColorInput, Field, NumberInput, Section, Select, TextInput, Toggle } from "./kit";

type Tool =
  | "select" | "solid" | "oneway" | "moving" | "crumble" | "ladder"
  | "spikes" | "saw" | "laser" | "spring" | "barrel"
  | "crate" | "enemy" | "boss" | "pickup" | "decor" | "portal" | "spawn";

type SelKind = "platform" | "ladder" | "trap" | "crate" | "enemy" | "boss" | "pickup" | "decor" | "portal" | "spawn";
interface Sel { kind: SelKind; id: string }

const TOOLS: { key: Tool; label: string; icon: React.ReactNode; group: string }[] = [
  { key: "select", label: "选择", icon: <MousePointer2 size={14} />, group: "基础" },
  { key: "solid", label: "实心地台", icon: <Square size={14} />, group: "地形" },
  { key: "oneway", label: "单向平台", icon: <Minus size={14} />, group: "地形" },
  { key: "moving", label: "移动平台", icon: <MoveHorizontal size={14} />, group: "地形" },
  { key: "crumble", label: "碎裂平台", icon: <Layers size={14} />, group: "地形" },
  { key: "ladder", label: "梯子", icon: <AlignVerticalJustifyCenter size={14} />, group: "地形" },
  { key: "spikes", label: "地刺", icon: <Triangle size={14} />, group: "机关" },
  { key: "saw", label: "锯片", icon: <CircleDot size={14} />, group: "机关" },
  { key: "laser", label: "激光", icon: <Zap size={14} />, group: "机关" },
  { key: "spring", label: "弹簧", icon: <ArrowUpFromLine size={14} />, group: "机关" },
  { key: "barrel", label: "炸药桶", icon: <FlaskConical size={14} />, group: "机关" },
  { key: "crate", label: "补给箱", icon: <Package size={14} />, group: "对象" },
  { key: "enemy", label: "敌人", icon: <Bot size={14} />, group: "对象" },
  { key: "boss", label: "Boss", icon: <Crown size={14} />, group: "对象" },
  { key: "pickup", label: "拾取物", icon: <Gem size={14} />, group: "对象" },
  { key: "decor", label: "场景装饰", icon: <TreePine size={14} />, group: "对象" },
  { key: "portal", label: "传送门", icon: <DoorOpen size={14} />, group: "对象" },
  { key: "spawn", label: "出生点", icon: <Flag size={14} />, group: "对象" },
];

const OBJECT_TOOLS = new Set<Tool>(["enemy", "boss", "pickup", "decor", "spawn", "portal"]);

export default function LevelEditor() {
  const { data, update, activeLevelId, setActiveLevel, setTab, projectId } = useGameStore();
  const levels = data?.levels ?? [];
  const activeLevel = levels.find((l) => l.id === activeLevelId) ?? levels[0];
  const [level, setLevel] = useState<LevelDef | null>(activeLevel ? deepClone(activeLevel) : null);
  const levelRef = useRef<LevelDef | null>(level);
  levelRef.current = level;

  const [tool, setTool] = useState<Tool>("select");
  const [sel, setSel] = useState<Sel | null>(null);
  const [zoom, setZoom] = useState(0.55);
  const [pan, setPan] = useState({ x: 0, y: 100 });
  const [snap, setSnap] = useState(10);
  const [showGrid, setShowGrid] = useState(true);
  const [showCollision, setShowCollision] = useState(true);
  const [inspector, setInspector] = useState<"level" | "object">("level");
  const [draft, setDraft] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [cursor, setCursor] = useState({ x: 0, y: 0 });
  const [size, setSize] = useState({ w: 900, h: 600 });
  const [imgTick, setImgTick] = useState(0);
  const [toast, setToast] = useState("");

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<any>(null);
  const spaceRef = useRef(false);
  const undoRef = useRef<LevelDef[]>([]);
  const redoRef = useRef<LevelDef[]>([]);
  const lastRecord = useRef(0);
  const dirtyRef = useRef(false);
  const requestedRef = useRef<Set<number>>(new Set());

  const notify = (m: string) => { setToast(m); window.setTimeout(() => setToast(""), 1800); };

  // ---------- 同步 / 提交 ----------
  const commit = useCallback((lv: LevelDef) => {
    update((d) => {
      const idx = d.levels.findIndex((l) => l.id === lv.id);
      if (idx >= 0) d.levels[idx] = deepClone(lv);
      else d.levels.push(deepClone(lv));
    });
  }, [update]);

  useEffect(() => {
    if (!activeLevel) return;
    setLevel(deepClone(activeLevel));
    levelRef.current = deepClone(activeLevel);
    dirtyRef.current = false;
    undoRef.current = [];
    redoRef.current = [];
    // 初始视野定位到出生点
    const z = clamp((Math.max(600, size.w) - 80) / 1600, 0.35, 1);
    setZoom(z);
    setPan({ x: Math.max(0, activeLevel.spawnX - 260), y: Math.max(0, activeLevel.groundY - 560) });
    setSel(null);
    setInspector("level");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeLevelId, projectId]);

  // 数据里关卡消失时兜底
  useEffect(() => {
    if (!activeLevelId && levels[0]) setActiveLevel(levels[0].id);
  }, [activeLevelId, levels, setActiveLevel]);

  // 本地修改 420ms 后写回项目
  useEffect(() => {
    if (!level || !dirtyRef.current) return;
    const t = window.setTimeout(() => {
      dirtyRef.current = false;
      commit(level);
    }, 420);
    return () => window.clearTimeout(t);
  }, [level, commit]);

  // 卸载时保存
  useEffect(() => () => {
    if (dirtyRef.current && levelRef.current) commit(levelRef.current);
  }, [commit]);

  const mutate = (recipe: (l: LevelDef) => void, record = false) => {
    if (!level) return;
    if (record) pushUndo();
    const next = deepClone(level);
    recipe(next);
    levelRef.current = next;
    dirtyRef.current = true;
    setLevel(next);
  };

  const pushUndo = () => {
    if (!levelRef.current) return;
    const now = Date.now();
    if (now - lastRecord.current < 500) return;
    lastRecord.current = now;
    undoRef.current.push(deepClone(levelRef.current));
    if (undoRef.current.length > 60) undoRef.current.shift();
    redoRef.current = [];
  };

  const undo = () => {
    const prev = undoRef.current.pop();
    if (!prev) return;
    if (levelRef.current) redoRef.current.push(deepClone(levelRef.current));
    setLevel(prev);
    levelRef.current = prev;
    dirtyRef.current = true;
    setSel(null);
  };
  const redo = () => {
    const next = redoRef.current.pop();
    if (!next) return;
    if (levelRef.current) undoRef.current.push(deepClone(levelRef.current));
    setLevel(next);
    levelRef.current = next;
    dirtyRef.current = true;
    setSel(null);
  };

  // ---------- 尺寸 ----------
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setSize({ w: Math.max(320, r.width), h: Math.max(240, r.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ---------- 坐标 ----------
  const w2s = (x: number, y: number) => ({ x: (x - pan.x) * zoom, y: (y - pan.y) * zoom });
  const s2w = (x: number, y: number) => ({ x: x / zoom + pan.x, y: y / zoom + pan.y });

  const screenPos = (e: React.PointerEvent | React.MouseEvent | React.WheelEvent) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const snapV = (v: number) => (snap > 0 ? Math.round(v / snap) * snap : v);

  // ---------- 选中 ----------
  const selectedEnt = level && sel ? getEntity(level, sel) : null;
  const selectedRect = level && sel ? entityRect(level, sel, data?.actors) : null;

  const hitTest = (wx: number, wy: number): Sel | null => {
    if (!level) return null;
    const test = (kind: SelKind, id: string, r: { x: number; y: number; w: number; h: number }) =>
      wx >= r.x && wx <= r.x + r.w && wy >= r.y && wy <= r.y + r.h;
    if (level.boss && test("boss", level.boss.id, entityRect(level, { kind: "boss", id: level.boss.id }, data?.actors))) return { kind: "boss", id: level.boss.id };
    for (let i = level.enemies.length - 1; i >= 0; i--) {
      const e = level.enemies[i];
      if (test("enemy", e.id, entityRect(level, { kind: "enemy", id: e.id }, data?.actors))) return { kind: "enemy", id: e.id };
    }
    for (let i = level.crates.length - 1; i >= 0; i--) if (test("crate", level.crates[i].id, level.crates[i])) return { kind: "crate", id: level.crates[i].id };
    for (let i = level.traps.length - 1; i >= 0; i--) if (test("trap", level.traps[i].id, level.traps[i])) return { kind: "trap", id: level.traps[i].id };
    for (let i = level.pickups.length - 1; i >= 0; i--) {
      const pk = level.pickups[i];
      if (test("pickup", pk.id, { x: pk.x, y: pk.y, w: 24, h: 24 })) return { kind: "pickup", id: pk.id };
    }
    if (test("portal", level.portal.id, level.portal)) return { kind: "portal", id: level.portal.id };
    for (let i = level.ladders.length - 1; i >= 0; i--) if (test("ladder", level.ladders[i].id, level.ladders[i])) return { kind: "ladder", id: level.ladders[i].id };
    for (let i = level.decors.length - 1; i >= 0; i--) {
      const d = level.decors[i];
      if (test("decor", d.id, entityRect(level, { kind: "decor", id: d.id }))) return { kind: "decor", id: d.id };    }
    for (let i = level.platforms.length - 1; i >= 0; i--) if (test("platform", level.platforms[i].id, level.platforms[i])) return { kind: "platform", id: level.platforms[i].id };
    return null;
  };

  const handleAt = (sx: number, sy: number): string | null => {
    if (!selectedRect) return null;
    const r = w2s(selectedRect.x, selectedRect.y);
    const w = selectedRect.w * zoom;
    const h = selectedRect.h * zoom;
    const pts: [string, number, number][] = [
      ["nw", r.x, r.y], ["ne", r.x + w, r.y], ["sw", r.x, r.y + h], ["se", r.x + w, r.y + h],
    ];
    for (const [k, x, y] of pts) if (Math.abs(sx - x) < 8 && Math.abs(sy - y) < 8) return k;
    return null;
  };

  // ---------- 创建 / 拖拽 ----------
  const createAt = (tool: Tool, wx: number, wy: number, rect?: { x: number; y: number; w: number; h: number }) => {
    if (!level) return;
    const def = data!;
    pushUndo();
    mutate((l) => {
      if (tool === "solid" || tool === "oneway" || tool === "moving" || tool === "crumble") {
        const r = rect ?? { x: wx, y: wy, w: 200, h: 30 };
        l.platforms.push({
          id: uid("plat"), type: tool as PlatformType,
          x: snapV(r.x), y: snapV(r.y), w: Math.max(20, r.w), h: Math.max(6, r.h),
          rangeX: tool === "moving" ? 120 : 0, rangeY: 0, speed: 1.2, phase: 0, assetId: null,
        });
      } else if (tool === "ladder") {
        const r = rect ?? { x: wx, y: wy, w: 36, h: 200 };
        l.ladders.push({ id: uid("ladder"), x: snapV(r.x), y: snapV(r.y), w: 36, h: Math.max(40, r.h), assetId: null });
      } else if (tool === "spikes" || tool === "saw" || tool === "laser" || tool === "spring" || tool === "barrel") {
        const defaults: Record<string, { w: number; h: number }> = {
          spikes: { w: 80, h: 18 }, saw: { w: 44, h: 44 }, laser: { w: 14, h: 150 },
          spring: { w: 44, h: 16 }, barrel: { w: 30, h: 42 },
        };
        const d = defaults[tool];
        const r = rect ?? { x: wx, y: wy, w: d.w, h: d.h };
        const x = snapV(r.x);
        const y = snapV(r.y);
        const w = Math.max(8, r.w);
        const h = Math.max(8, r.h);
        l.traps.push({
          id: uid("trap"), type: tool as TrapType, x, y, w, h,
          r: Math.min(w, h) / 2, minX: x - 80, maxX: x + 80, vx: 120,
          period: 3.4, activeDur: 1, damage: tool === "spring" ? 0 : 12, hp: 18, assetId: null,
        });
      } else if (tool === "crate") {
        const r = rect ?? { x: wx, y: wy, w: 38, h: 38 };
        l.crates.push({ id: uid("crate"), x: snapV(r.x), y: snapV(r.y), w: Math.max(16, r.w), h: Math.max(16, r.h), hp: 18, kind: "weapon", assetId: null });
      } else if (tool === "enemy") {
        const a = def.actors.find((x) => x.kind === "enemy");
        if (!a) return;
        l.enemies.push({
          id: uid("enemy"), actorId: a.id,
          x: snapV(wx - a.w / 2), y: snapV(wy - a.h), patrolRange: 0,
          hpMult: 1, damageMult: 1, facing: -1, assetId: null,
        });
      } else if (tool === "boss") {
        const a = def.actors.find((x) => x.kind === "boss");
        if (!a) return;
        l.boss = {
          id: uid("boss"), actorId: a.id,
          x: snapV(wx - a.w / 2), y: snapV(wy - a.h),
          arenaX: Math.max(0, snapV(wx - 460)), arenaW: 920, hpMult: 1,
        };
      } else if (tool === "pickup") {
        l.pickups.push({ id: uid("pickup"), kind: "potion", x: snapV(wx - 12), y: snapV(wy - 12), amount: 0 });
      } else if (tool === "decor") {
        l.decors.push({ id: uid("decor"), kind: 0, x: snapV(wx), y: snapV(wy), scale: 1, assetId: null });
      } else if (tool === "portal") {
        l.portal = { id: uid("portal"), x: snapV(wx - 32), y: snapV(wy - 48), w: 64, h: 96, rewardGold: 100, rewardScore: 500 };
      } else if (tool === "spawn") {
        l.spawnX = snapV(wx);
        l.spawnY = snapV(wy - 46);
      }
    });
    const map: Record<string, SelKind> = {
      solid: "platform", oneway: "platform", moving: "platform", crumble: "platform",
      ladder: "ladder", spikes: "trap", saw: "trap", laser: "trap", spring: "trap", barrel: "trap",
      crate: "crate", enemy: "enemy", boss: "boss", pickup: "pickup", decor: "decor", portal: "portal",
    };
    // 选中刚刚创建的对象（取末尾）
    setTimeout(() => {
      const l = levelRef.current;
      if (!l) return;
      if (tool === "portal") { setSel({ kind: "portal", id: l.portal.id }); setInspector("object"); return; }
      if (map[tool]) {
        const arr = map[tool] === "boss" ? (l.boss ? [l.boss] : []) : (l as any)[entityArrayKey(map[tool])];
        const last = arr[arr.length - 1];
        if (last) { setSel({ kind: map[tool], id: last.id }); setInspector("object"); }
      }
      if (tool === "spawn") { setSel({ kind: "spawn", id: "spawn" }); setInspector("object"); }
    }, 0);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (!level) return;
    const sp = screenPos(e);
    const wp = s2w(sp.x, sp.y);
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);

    if (e.button === 1 || e.button === 2 || spaceRef.current || (tool === "select" && e.altKey)) {
      dragRef.current = { mode: "pan", sx: sp.x, sy: sp.y, panX: pan.x, panY: pan.y };
      return;
    }
    if (e.button !== 0) return;

    if (tool === "select") {
      const handle = handleAt(sp.x, sp.y);
      if (handle && sel) {
        pushUndo();
        dragRef.current = {
          mode: "resize", handle, sx: sp.x, sy: sp.y,
          startRect: selectedRect, sel,
        };
        return;
      }
      const hit = hitTest(wp.x, wp.y);
      if (hit) {
        setSel(hit);
        setInspector("object");
        pushUndo();
        const rect = entityRect(level, hit, data?.actors);
        dragRef.current = { mode: "move", sx: sp.x, sy: sp.y, startRect: rect, sel: hit };
      } else {
        setSel(null);
        setInspector("level");
        dragRef.current = { mode: "pan", sx: sp.x, sy: sp.y, panX: pan.x, panY: pan.y };
      }
      return;
    }

    // 绘制工具
    pushUndo();
    if (OBJECT_TOOLS.has(tool)) {
      createAt(tool, wp.x, wp.y);
      return;
    }
    dragRef.current = { mode: "create", sx: sp.x, sy: sp.y, wx: wp.x, wy: wp.y };
    setDraft({ x: wp.x, y: wp.y, w: 0, h: 0 });
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const sp = screenPos(e);
    const wp = s2w(sp.x, sp.y);
    setCursor({ x: Math.round(wp.x), y: Math.round(wp.y) });
    const d = dragRef.current;
    if (!d) return;
    if (d.mode === "pan") {
      setPan({ x: d.panX - (sp.x - d.sx) / zoom, y: d.panY - (sp.y - d.sy) / zoom });
      return;
    }
    if (d.mode === "create") {
      const x = Math.min(d.wx, wp.x);
      const y = Math.min(d.wy, wp.y);
      setDraft({ x, y, w: Math.abs(wp.x - d.wx), h: Math.abs(wp.y - d.wy) });
      return;
    }
    if (!level) return;
    const dx = (sp.x - d.sx) / zoom;
    const dy = (sp.y - d.sy) / zoom;
    if (d.mode === "move") {
      const selKind = d.sel.kind as SelKind;
      const nx = snapV(d.startRect.x + dx);
      const ny = snapV(d.startRect.y + dy);
      mutate((l) => moveEntity(l, d.sel, nx, ny, selKind));
    } else if (d.mode === "resize") {
      const r = d.startRect;
      if (!r) return;
      let nx = r.x, ny = r.y, nw = r.w, nh = r.h;
      if (d.handle.includes("e")) nw = Math.max(10, r.w + dx);
      if (d.handle.includes("s")) nh = Math.max(6, r.h + dy);
      if (d.handle.includes("w")) { nx = r.x + dx; nw = Math.max(10, r.w - dx); }
      if (d.handle.includes("n")) { ny = r.y + dy; nh = Math.max(6, r.h - dy); }
      mutate((l) => resizeEntity(l, d.sel, snapV(nx), snapV(ny), Math.max(6, snapV(nw)), Math.max(6, snapV(nh))));
    }
  };

  const onPointerUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    if (d?.mode === "create" && draft) {
      const rect = { x: draft.x, y: draft.y, w: Math.max(8, draft.w), h: Math.max(6, draft.h) };
      if (tool === "ladder") rect.w = 36;
      createAt(tool, draft.x, draft.y, rect);
      setDraft(null);
    }
    if (dirtyRef.current && levelRef.current) {
      // 尽快落库
      dirtyRef.current = false;
      commit(levelRef.current);
    }
  };

  const onWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const sp = screenPos(e);
    const before = s2w(sp.x, sp.y);
    const nz = clamp(zoom * (e.deltaY < 0 ? 1.12 : 0.89), 0.12, 3);
    setZoom(nz);
    setPan({ x: before.x - sp.x / nz, y: before.y - sp.y / nz });
  };

  // ---------- 快捷键 ----------
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.code === "Space") { spaceRef.current = true; e.preventDefault(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); }
      if (e.key === "Delete" || e.key === "Backspace") {
        if (sel) { e.preventDefault(); deleteSelected(); }
      }
      if (e.key === "Escape") { setSel(null); setTool("select"); setInspector("level"); }
      if (sel && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
        e.preventDefault();
        const step = e.shiftKey ? snap * 5 : snap;
        const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
        if (!level || !selectedRect) return;
        pushUndo();
        mutate((l) => moveEntity(l, sel, selectedRect.x + dx, selectedRect.y + dy, sel.kind));
      }
    };
    const up = (e: KeyboardEvent) => { if (e.code === "Space") spaceRef.current = false; };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => { window.removeEventListener("keydown", down); window.removeEventListener("keyup", up); };
  });

  const deleteSelected = () => {
    if (!level || !sel) return;
    pushUndo();
    mutate((l) => {
      if (sel.kind === "boss") l.boss = null;
      else {
        const key = entityArrayKey(sel.kind);
        (l as any)[key] = (l as any)[key].filter((e: any) => e.id !== sel.id);
      }
    });
    setSel(null);
    setInspector("level");
    notify("已删除");
  };

  // ---------- 绘制 ----------
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const lv = level;
    if (!canvas || !lv || !data) return;
    const ctx = canvas.getContext("2d")!;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(size.w * dpr);
    canvas.height = Math.floor(size.h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = size.w;
    const H = size.h;
    const biome = data.biomes.find((b) => b.id === lv.biomeId) ?? data.biomes[0];

    // 背景
    const grd = ctx.createLinearGradient(0, 0, 0, H);
    grd.addColorStop(0, biome.skyTop);
    grd.addColorStop(0.6, biome.skyMid);
    grd.addColorStop(1, biome.skyBot);
    ctx.fillStyle = grd;
    ctx.fillRect(0, 0, W, H);
    drawAsset(ctx, biome.bgImageId, 0, 0, W, H);
    drawAsset(ctx, biome.parallaxFarId, 0, H * 0.2, W, H * 0.8, 0.35);

    const toS = (x: number, y: number) => ({ x: (x - pan.x) * zoom, y: (y - pan.y) * zoom });

    // 网格
    if (showGrid) {
      const step = Math.max(4, snap) * zoom;
      if (step >= 4) {
        const startX = ((-pan.x * zoom) % step + step) % step;
        const startY = ((-pan.y * zoom) % step + step) % step;
        ctx.strokeStyle = "rgba(255,255,255,0.055)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = startX; x < W; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
        for (let y = startY; y < H; y += step) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
        ctx.stroke();
        // 100px 主线
        const big = 100 * zoom;
        if (big > 12) {
          const bx = ((-pan.x * zoom) % big + big) % big;
          const by = ((-pan.y * zoom) % big + big) % big;
          ctx.strokeStyle = "rgba(198,244,50,0.10)";
          ctx.beginPath();
          for (let x = bx; x < W; x += big) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
          for (let y = by; y < H; y += big) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
          ctx.stroke();
        }
      }
    }

    // 地面参考线
    const gy = toS(0, lv.groundY).y;
    ctx.strokeStyle = "rgba(198,244,50,0.22)";
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.moveTo(0, gy); ctx.lineTo(W, gy);
    ctx.stroke();
    ctx.setLineDash([]);

    // Boss 竞技场
    if (lv.boss) {
      const ax = toS(lv.boss.arenaX, 0).x;
      const aw = lv.boss.arenaW * zoom;
      ctx.fillStyle = "rgba(239,68,68,0.05)";
      ctx.fillRect(ax, 0, aw, H);
      ctx.strokeStyle = "rgba(239,68,68,0.45)";
      ctx.setLineDash([8, 6]);
      ctx.strokeRect(ax, 0, aw, H);
      ctx.setLineDash([]);
      ctx.fillStyle = "rgba(248,113,113,0.8)";
      ctx.font = "10px JetBrains Mono, monospace";
      ctx.fillText("BOSS ARENA", ax + 6, 14);
    }

    // 目标线
    if (lv.objective.type === "reach") {
      const rx = toS(lv.objective.reachX, 0).x;
      ctx.strokeStyle = "rgba(56,189,248,0.6)";
      ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(rx, 0); ctx.lineTo(rx, H); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "#38bdf8";
      ctx.fillText("REACH", rx + 4, H - 16);
    }

    // 装饰
    for (const d of lv.decors) {
      const r = entityRect(lv, { kind: "decor", id: d.id });
      const p = toS(r.x, r.y);
      const w = r.w * zoom;
      const h = r.h * zoom;
      if (d.assetId && drawAsset(ctx, d.assetId, p.x, p.y, w, h)) continue;
      ctx.fillStyle = biome.accent + "55";
      ctx.fillRect(p.x + w / 2 - 2 * zoom, p.y + h * 0.3, 4 * zoom, h * 0.7);
      ctx.fillStyle = biome.accent + "88";
      ctx.beginPath();
      ctx.ellipse(p.x + w / 2, p.y + h * 0.3, w * 0.3, h * 0.28, 0, 0, 6.3);
      ctx.fill();
    }

    // 平台
    for (const pl of lv.platforms) {
      const p = toS(pl.x, pl.y);
      const w = pl.w * zoom;
      const h = pl.h * zoom;
      if (pl.assetId && drawAsset(ctx, pl.assetId, p.x, p.y, w, h)) continue;
      if (pl.type === "oneway") {
        ctx.fillStyle = biome.oneWayColor;
        ctx.fillRect(p.x, p.y, w, Math.max(3, h));
        ctx.fillStyle = "rgba(255,255,255,0.18)";
        ctx.fillRect(p.x, p.y, w, Math.max(1, 2 * zoom));
      } else if (pl.type === "moving") {
        ctx.fillStyle = biome.tileFill;
        ctx.fillRect(p.x, p.y, w, Math.max(4, h));
        ctx.fillStyle = biome.accent;
        ctx.fillRect(p.x, p.y, w, Math.max(1.5, 2 * zoom));
        ctx.strokeStyle = "rgba(198,244,50,0.4)";
        ctx.setLineDash([4, 4]);
        ctx.strokeRect(p.x - pl.rangeX * zoom, p.y - pl.rangeY * zoom, w + pl.rangeX * 2 * zoom, h + pl.rangeY * 2 * zoom);
        ctx.setLineDash([]);
      } else if (pl.type === "crumble") {
        ctx.fillStyle = "#57534e";
        ctx.fillRect(p.x, p.y, w, Math.max(3, h));
        ctx.strokeStyle = "rgba(0,0,0,0.5)";
        for (let x = 8; x < pl.w; x += 22) {
          ctx.beginPath();
          ctx.moveTo(p.x + x * zoom, p.y);
          ctx.lineTo(p.x + (x - 6) * zoom, p.y + h);
          ctx.stroke();
        }
      } else {
        const g2 = ctx.createLinearGradient(0, p.y, 0, p.y + Math.min(h, 200));
        g2.addColorStop(0, biome.tileFill);
        g2.addColorStop(1, "#0b1120");
        ctx.fillStyle = g2;
        ctx.fillRect(p.x, p.y, w, Math.max(3, h));
        ctx.fillStyle = biome.tileTop;
        ctx.fillRect(p.x, p.y, w, Math.max(1.5, 3 * zoom));
      }
    }

    // 梯子
    for (const ld of lv.ladders) {
      const p = toS(ld.x, ld.y);
      const w = ld.w * zoom;
      const h = ld.h * zoom;
      if (ld.assetId && drawAsset(ctx, ld.assetId, p.x, p.y, w, h)) continue;
      ctx.strokeStyle = "#94a3b8";
      ctx.lineWidth = Math.max(1, 2 * zoom);
      ctx.beginPath();
      ctx.moveTo(p.x + 2, p.y); ctx.lineTo(p.x + 2, p.y + h);
      ctx.moveTo(p.x + w - 2, p.y); ctx.lineTo(p.x + w - 2, p.y + h);
      ctx.stroke();
      ctx.strokeStyle = "rgba(148,163,184,0.6)";
      for (let y = 10; y < ld.h; y += 18) {
        ctx.beginPath(); ctx.moveTo(p.x + 2, p.y + y * zoom); ctx.lineTo(p.x + w - 2, p.y + y * zoom); ctx.stroke();
      }
    }

    // 陷阱
    for (const t of lv.traps) {
      const p = toS(t.x, t.y);
      const w = t.w * zoom;
      const h = t.h * zoom;
      if (t.assetId && drawAsset(ctx, t.assetId, p.x, p.y, w, h)) continue;
      if (t.type === "spikes") {
        ctx.fillStyle = "#94a3b8";
        const n = Math.max(2, Math.floor(t.w / 14));
        for (let i = 0; i < n; i++) {
          const sx = p.x + (i + 0.5) * (w / n);
          ctx.beginPath();
          ctx.moveTo(sx - w / n / 2, p.y + h);
          ctx.lineTo(sx, p.y);
          ctx.lineTo(sx + w / n / 2, p.y + h);
          ctx.closePath();
          ctx.fill();
        }
      } else if (t.type === "saw") {
        ctx.save();
        ctx.translate(p.x + w / 2, p.y + h / 2);
        ctx.fillStyle = "#94a3b8";
        ctx.beginPath(); ctx.arc(0, 0, Math.min(w, h) / 2, 0, 6.3); ctx.fill();
        ctx.fillStyle = "#475569";
        ctx.beginPath(); ctx.arc(0, 0, Math.min(w, h) / 6, 0, 6.3); ctx.fill();
        ctx.restore();
      } else if (t.type === "laser") {
        ctx.fillStyle = "rgba(248,113,113,0.3)";
        ctx.fillRect(p.x, p.y, Math.max(2, w), h);
        ctx.fillStyle = "#f87171";
        ctx.fillRect(p.x + w / 2 - 1, p.y, 2, h);
      } else if (t.type === "spring") {
        ctx.fillStyle = "#facc15";
        ctx.fillRect(p.x, p.y + h * 0.4, w, h * 0.6);
        ctx.fillStyle = "#78350f";
        ctx.fillRect(p.x, p.y + h - 2, w, 2);
      } else {
        ctx.fillStyle = "#b45309";
        ctx.fillRect(p.x, p.y, w, h);
        ctx.fillStyle = "#fbbf24";
        ctx.fillRect(p.x, p.y + h * 0.25, w, 2);
      }
      ctx.fillStyle = "rgba(255,255,255,0.55)";
      ctx.font = "8px JetBrains Mono, monospace";
      ctx.fillText(t.type.toUpperCase(), p.x + 2, p.y - 3);
    }

    // 木箱
    for (const cr of lv.crates) {
      const p = toS(cr.x, cr.y);
      const w = cr.w * zoom;
      const h = cr.h * zoom;
      if (cr.assetId && drawAsset(ctx, cr.assetId, p.x, p.y, w, h)) continue;
      ctx.fillStyle = "#78350f";
      ctx.fillRect(p.x, p.y, w, h);
      ctx.strokeStyle = "#b45309";
      ctx.strokeRect(p.x + 1, p.y + 1, w - 2, h - 2);
      ctx.fillStyle = "#fbbf24";
      ctx.font = `${Math.max(8, Math.min(w, h) * 0.5)}px sans-serif`;
      ctx.textAlign = "center";
      ctx.fillText("?", p.x + w / 2, p.y + h / 2 + 3);
      ctx.textAlign = "left";
    }

    // 拾取物
    for (const pk of lv.pickups) {
      const p = toS(pk.x + 12, pk.y + 12);
      ctx.fillStyle = "#38bdf8";
      ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(3, 7 * zoom), 0, 6.3); ctx.fill();
      ctx.fillStyle = "#e2e8f0";
      ctx.font = `${Math.max(7, 9 * zoom)}px sans-serif`;
      ctx.textAlign = "center";
      ctx.fillText(pk.kind === "potion" ? "♥" : pk.kind === "weapon" ? "▸" : "✦", p.x, p.y + 3);
      ctx.textAlign = "left";
    }

    // 敌人
    for (const en of lv.enemies) {
      const a = data.actors.find((x) => x.id === en.actorId);
      if (!a) continue;
      drawActorBox(ctx, en.x, en.y, a, en.facing, toS, zoom, en.assetId);
    }
    // Boss
    if (lv.boss) {
      const a = data.actors.find((x) => x.id === lv.boss!.actorId);
      if (a) drawActorBox(ctx, lv.boss.x, lv.boss.y, a, -1, toS, zoom, null, true);
    }

    // 传送门
    const po = lv.portal;
    const pp = toS(po.x, po.y);
    const pw = po.w * zoom;
    const ph = po.h * zoom;
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.ellipse(pp.x + pw / 2, pp.y + ph / 2, pw * 0.42, ph * 0.42, 0, 0, 6.3); ctx.stroke();
    ctx.fillStyle = "rgba(56,189,248,0.18)";
    ctx.fill();
    ctx.fillStyle = "#7dd3fc";
    ctx.font = "9px JetBrains Mono, monospace";
    ctx.textAlign = "center";
    ctx.fillText("PORTAL", pp.x + pw / 2, pp.y - 5);
    ctx.textAlign = "left";

    // 出生点
    const sp2 = toS(lv.spawnX, lv.spawnY);
    ctx.fillStyle = "rgba(198,244,50,0.16)";
    ctx.fillRect(sp2.x, sp2.y, 28 * zoom, 46 * zoom);
    ctx.strokeStyle = "#c6f432";
    ctx.strokeRect(sp2.x, sp2.y, 28 * zoom, 46 * zoom);
    ctx.fillStyle = "#c6f432";
    ctx.font = "9px JetBrains Mono, monospace";
    ctx.fillText("SPAWN", sp2.x, sp2.y - 4);

    // 选中框
    if (sel && selectedRect) {
      const r = toS(selectedRect.x, selectedRect.y);
      const w = selectedRect.w * zoom;
      const h = selectedRect.h * zoom;
      ctx.strokeStyle = "#c6f432";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(r.x, r.y, w, h);
      ctx.fillStyle = "#c6f432";
      for (const [x, y] of [[r.x, r.y], [r.x + w, r.y], [r.x, r.y + h], [r.x + w, r.y + h]]) {
        ctx.fillRect(x - 3, y - 3, 6, 6);
      }
      ctx.fillStyle = "rgba(198,244,50,0.75)";
      ctx.font = "9px JetBrains Mono, monospace";
      ctx.fillText(`${selectedRect.w}×${selectedRect.h} @ ${Math.round(selectedRect.x)},${Math.round(selectedRect.y)}`, r.x, r.y - 6);
    }

    // 橡皮筋
    if (draft) {
      const r = toS(draft.x, draft.y);
      const w = draft.w * zoom;
      const h = draft.h * zoom;
      ctx.strokeStyle = "#c6f432";
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(r.x, r.y, w, h);
      ctx.setLineDash([]);
      ctx.fillStyle = "rgba(198,244,50,0.1)";
      ctx.fillRect(r.x, r.y, w, h);
      ctx.fillStyle = "#c6f432";
      ctx.font = "10px JetBrains Mono, monospace";
      ctx.fillText(`${Math.round(draft.w)} × ${Math.round(draft.h)}`, r.x + 4, r.y - 4);
    }
  }, [level, data, pan, zoom, snap, showGrid, size, sel, selectedRect, draft]);

  useEffect(() => { draw(); }, [draw, imgTick]);

  const drawAsset = (ctx: CanvasRenderingContext2D, id: number | null | undefined, x: number, y: number, w: number, h: number, alpha = 1) => {
    if (!id) return false;
    const img = getImage(id);
    if (!img || !img.complete || img.naturalWidth === 0) {
      if (!requestedRef.current.has(id)) {
        requestedRef.current.add(id);
        void loadImage(id).then(() => setImgTick((t) => t + 1));
      }
      return false;
    }
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.drawImage(img, x, y, w, h);
    ctx.restore();
    return true;
  };

  const fitView = () => {
    if (!level) return;
    const z = clamp(Math.min((size.w - 40) / level.width, (size.h - 40) / level.height), 0.12, 1.2);
    setZoom(z);
    setPan({ x: -20 / z, y: -20 / z });
  };

  if (!data) return null;
  if (!level) return <div className="flex h-full items-center justify-center text-xs text-fg-dim">还没有关卡，点击左上角「新建关卡」。</div>;

  const addLevel = () => {
    if (dirtyRef.current && levelRef.current) commit(levelRef.current);
    const nid = uid("level");
    const template = deepClone(level);
    template.id = nid;
    template.name = `新关卡 ${levels.length + 1}`;
    template.spawnX = 120;
    template.spawnY = template.groundY - 50;
    template.enemies = [];
    template.boss = null;
    template.traps = [];
    template.crates = [];
    template.pickups = [];
    template.decors = [];
    template.objective.type = "reach";
    template.objective.reachX = Math.max(400, template.width - 700);
    template.portal = {
      ...template.portal,
      id: uid("portal"),
      x: Math.max(200, template.width - 260),
      y: template.groundY - 96,
    };
    update((d) => { d.levels.push(template); });
    setActiveLevel(nid);
  };

  const duplicateLevel = () => {
    if (dirtyRef.current && levelRef.current) commit(levelRef.current);
    const nid = uid("level");
    const copy = deepClone(level);
    copy.id = nid;
    copy.name = `${level.name} 副本`;
    update((d) => { d.levels.push(copy); });
    setActiveLevel(nid);
  };

  const deleteLevel = () => {
    if (levels.length <= 1) { notify("至少保留一个关卡"); return; }
    if (dirtyRef.current && levelRef.current) commit(levelRef.current);
    const idx = levels.findIndex((l) => l.id === level.id);
    update((d) => { d.levels = d.levels.filter((l) => l.id !== level.id); });
    const next = levels[idx - 1] ?? levels[idx + 1];
    if (next) setActiveLevel(next.id);
  };

  const groups = Array.from(new Set(TOOLS.map((t) => t.group)));

  return (
    <div className="flex h-full min-h-0">
      {/* 左：关卡列表 */}
      <aside className="flex w-56 shrink-0 flex-col border-r border-ink-700 bg-ink-950/30">
        <div className="flex items-center justify-between border-b border-ink-700 px-3 py-2">
          <span className="flex items-center gap-1.5 text-[11px] font-semibold"><Layers size={13} className="text-accent" /> 关卡</span>
          <button className="btn-primary px-1.5 py-0.5 text-[9px]" onClick={addLevel}><Plus size={10} /> 新建</button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-2">
          {levels.map((l, i) => {
            const active = l.id === level.id;
            const boss = data.actors.find((a) => a.id === l.boss?.actorId);
            return (
              <button
                key={l.id}
                onClick={() => {
                  if (dirtyRef.current && levelRef.current) commit(levelRef.current);
                  setActiveLevel(l.id);
                }}
                className={`mb-1.5 w-full rounded-lg border p-2 text-left transition ${
                  active ? "border-accent/50 bg-accent/5" : "border-transparent hover:border-ink-600 hover:bg-ink-800/60"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[11px] font-medium">{i + 1}. {l.name}</span>
                  {active && <span className="h-1.5 w-1.5 rounded-full bg-accent" />}
                </div>
                <div className="mt-1 flex flex-wrap gap-x-2 font-mono text-[9px] text-fg-dim">
                  <span>{l.width}px</span>
                  <span>{l.enemies.length}敌</span>
                  <span>{boss ? boss.name : "无Boss"}</span>
                </div>
              </button>
            );
          })}
        </div>
        <div className="space-y-1.5 border-t border-ink-700 p-2">
          <button className="btn-ghost w-full py-1 text-[10px]" onClick={duplicateLevel}><Copy size={11} /> 复制当前关卡</button>
          <button className="btn-danger w-full py-1 text-[10px]" onClick={deleteLevel}><Trash2 size={11} /> 删除当前关卡</button>
        </div>
      </aside>

      {/* 中：工具栏 + 画布 */}
      <main className="flex min-w-0 flex-1 flex-col">
        <div className="border-b border-ink-700 bg-ink-950/40 px-2 py-1.5">
          <div className="flex flex-wrap items-center gap-1">
            {groups.map((g) => (
              <div key={g} className="mr-1 flex items-center gap-0.5 border-r border-ink-700 pr-1 last:border-0">
                <span className="px-1 text-[8px] uppercase tracking-wider text-fg-dim">{g}</span>
                {TOOLS.filter((t) => t.group === g).map((t) => (
                  <button
                    key={t.key}
                    title={t.label}
                    onClick={() => setTool(t.key)}
                    className={`flex items-center gap-1 rounded px-1.5 py-1 text-[10px] transition ${
                      tool === t.key ? "bg-accent text-ink-950" : "text-fg-muted hover:bg-ink-800 hover:text-fg"
                    }`}
                  >
                    {t.icon}<span className="hidden xl:inline">{t.label}</span>
                  </button>
                ))}
              </div>
            ))}
            <div className="ml-auto flex items-center gap-1">
              <button className="btn-ghost px-1.5 py-1 text-[10px]" onClick={undo} title="撤销 Ctrl+Z"><Undo2 size={12} /></button>
              <button className="btn-ghost px-1.5 py-1 text-[10px]" onClick={redo} title="重做 Ctrl+Shift+Z"><Redo2 size={12} /></button>
              <span className="mx-1 h-4 w-px bg-ink-600" />
              <label className="flex items-center gap-1 text-[9px] text-fg-dim">
                <Grid3X3 size={11} />
                <input type="number" className="input w-12 px-1 py-0.5 text-center font-mono text-[9px]" value={snap} onChange={(e) => setSnap(Math.max(1, Number(e.target.value) || 1))} />
              </label>
              <button className={`btn-ghost px-1.5 py-1 text-[10px] ${showGrid ? "text-accent" : ""}`} onClick={() => setShowGrid((v) => !v)} title="网格">
                {showGrid ? <Eye size={12} /> : <EyeOff size={12} />}
              </button>
              <button className={`btn-ghost px-1.5 py-1 text-[10px] ${showCollision ? "text-accent" : ""}`} onClick={() => setShowCollision((v) => !v)} title="碰撞框"><Ruler size={12} /></button>
              <button className="btn-ghost px-1.5 py-1 text-[10px]" onClick={fitView} title="适应画布"><Maximize2 size={12} /></button>
              <button className="btn-primary ml-1 px-2 py-1 text-[10px]" onClick={() => { if (dirtyRef.current && levelRef.current) commit(levelRef.current); setActiveLevel(level.id); setTab("play"); }}>
                <Play size={11} /> 试玩本关
              </button>
            </div>
          </div>
        </div>

        <div ref={wrapRef} className="relative min-h-0 flex-1 overflow-hidden bg-ink-950">
          <canvas
            ref={canvasRef}
            style={{ width: size.w, height: size.h, cursor: dragRef.current?.mode === "pan" ? "grabbing" : tool === "select" ? "default" : "crosshair" }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onContextMenu={(e) => e.preventDefault()}
            onWheel={onWheel}
          />
          {toast && <div className="pointer-events-none absolute bottom-10 left-1/2 -translate-x-1/2 rounded-md border border-accent/30 bg-ink-950/90 px-3 py-1 text-[11px] text-accent">{toast}</div>}
          <div className="pointer-events-none absolute bottom-2 left-3 rounded bg-ink-950/80 px-2 py-1 font-mono text-[9px] text-fg-dim">
            坐标 {cursor.x}, {cursor.y} · 缩放 {(zoom * 100).toFixed(0)}% · 平台 {level.platforms.length} · 机关 {level.traps.length} · 敌人 {level.enemies.length}
          </div>
          <div className="pointer-events-none absolute right-3 top-3 rounded bg-ink-950/80 px-2 py-1 text-[9px] text-fg-dim">
            左键绘制 / 选择 · 空格或右键拖动平移 · 滚轮缩放
          </div>
        </div>
      </main>

      {/* 右：属性面板 */}
      <aside className="flex w-[330px] shrink-0 flex-col border-l border-ink-700 bg-ink-950/30">
        <div className="flex border-b border-ink-700">
          <button
            className={`flex-1 px-3 py-2 text-[11px] ${inspector === "level" ? "border-b-2 border-accent text-accent" : "text-fg-dim"}`}
            onClick={() => setInspector("level")}
          >关卡设置</button>
          <button
            className={`flex-1 px-3 py-2 text-[11px] ${inspector === "object" ? "border-b-2 border-accent text-accent" : "text-fg-dim"}`}
            onClick={() => setInspector("object")}
          >选中对象</button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-3">
          {inspector === "level" || !sel ? (
            <LevelPanel level={level} patch={(r) => mutate(r, true)} />
          ) : (
            <ObjectPanel
              level={level}
              sel={sel}
              ent={selectedEnt}
              data={data}
              patch={(r) => mutate(r, true)}
              remove={deleteSelected}
            />
          )}
        </div>
      </aside>
    </div>
  );
}

// ---------------- 实体辅助 ----------------
function entityArrayKey(kind: SelKind | string): string {
  if (kind === "platform") return "platforms";
  if (kind === "ladder") return "ladders";
  if (kind === "trap") return "traps";
  if (kind === "crate") return "crates";
  if (kind === "enemy") return "enemies";
  if (kind === "pickup") return "pickups";
  if (kind === "decor") return "decors";
  return kind;
}

function getEntity(l: LevelDef, sel: Sel): any {
  if (sel.kind === "boss") return l.boss;
  if (sel.kind === "portal") return l.portal;
  if (sel.kind === "spawn") return { x: l.spawnX, y: l.spawnY, w: 28, h: 46 };
  return (l as any)[entityArrayKey(sel.kind)]?.find((e: any) => e.id === sel.id);
}

function entityRect(l: LevelDef, sel: Sel, actors?: ActorDef[]): { x: number; y: number; w: number; h: number } {
  const e = getEntity(l, sel);
  if (!e) return { x: 0, y: 0, w: 0, h: 0 };
  if (sel.kind === "decor") {
    const s = e.scale ?? 1;
    return { x: e.x - 35 * s, y: e.y - 70 * s, w: 70 * s, h: 70 * s };
  }
  if (sel.kind === "enemy") {
    const a = actors?.find((x) => x.id === e.actorId);
    return { x: e.x, y: e.y, w: a?.w ?? 30, h: a?.h ?? 46 };
  }
  if (sel.kind === "boss") {
    const a = actors?.find((x) => x.id === e.actorId);
    return { x: e.x, y: e.y, w: a?.w ?? 100, h: a?.h ?? 90 };
  }
  return { x: e.x, y: e.y, w: e.w ?? 24, h: e.h ?? 24 };
}

function moveEntity(l: LevelDef, sel: Sel, x: number, y: number, kind: SelKind) {
  if (kind === "spawn") {
    l.spawnX = x;
    l.spawnY = y;
    return;
  }
  const e = getEntity(l, sel);
  if (!e) return;
  if (kind === "decor") {
    const s = e.scale ?? 1;
    e.x = x + 35 * s;
    e.y = y + 70 * s;
  } else {
    e.x = x;
    e.y = y;
  }
}

function resizeEntity(l: LevelDef, sel: Sel, x: number, y: number, w: number, h: number) {
  if (sel.kind === "spawn" || sel.kind === "enemy" || sel.kind === "boss" || sel.kind === "pickup") return;
  const e = getEntity(l, sel);
  if (!e) return;
  if (sel.kind === "decor") {
    const s = Math.max(0.2, w / 70);
    e.scale = s;
    e.x = x + 35 * s;
    e.y = y + 70 * s;
    return;
  }
  e.x = x;
  e.y = y;
  e.w = w;
  e.h = h;
  if (sel.kind === "trap") {
    if (e.type === "saw") e.r = Math.min(w, h) / 2;
    if (e.type === "saw") { e.minX = Math.min(e.minX, x - 40); e.maxX = Math.max(e.maxX, x + w + 40); }
  }
}

function drawActorBox(
  ctx: CanvasRenderingContext2D, x: number, y: number, a: ActorDef, facing: number,
  toS: (x: number, y: number) => { x: number; y: number }, zoom: number,
  assetId?: number | null, boss = false
) {
  const p = toS(x, y);
  const w = a.w * zoom;
  const h = a.h * zoom;
  const img = assetId ? getImage(assetId) : a.portraitId ? getImage(a.portraitId) : null;
  if (img && img.complete) {
    ctx.save();
    ctx.translate(p.x + w / 2, p.y);
    if (facing < 0) ctx.scale(-1, 1);
    ctx.drawImage(img, -w / 2, 0, w, h);
    ctx.restore();
  } else {
    ctx.fillStyle = a.colors.dark;
    ctx.fillRect(p.x + w * 0.2, p.y + h * 0.55, w * 0.16, h * 0.45);
    ctx.fillRect(p.x + w * 0.64, p.y + h * 0.55, w * 0.16, h * 0.45);
    ctx.fillStyle = a.colors.body;
    ctx.fillRect(p.x + w * 0.12, p.y + h * 0.18, w * 0.76, h * 0.45);
    ctx.fillStyle = a.colors.head;
    ctx.beginPath();
    ctx.arc(p.x + w / 2, p.y + h * 0.14, w * 0.28, 0, 6.3);
    ctx.fill();
    ctx.fillStyle = a.colors.accent;
    ctx.fillRect(p.x + w * 0.2, p.y + h * 0.34, w * 0.6, Math.max(1, 2 * zoom));
  }
  ctx.strokeStyle = boss ? "rgba(248,113,113,0.55)" : "rgba(56,189,248,0.45)";
  ctx.lineWidth = 1;
  ctx.strokeRect(p.x, p.y, w, h);
  ctx.fillStyle = boss ? "#f87171" : "#7dd3fc";
  ctx.font = "8px JetBrains Mono, monospace";
  ctx.fillText(a.name.slice(0, boss ? 12 : 8), p.x, p.y - 3);
}

// ---------------- 关卡设置 ----------------
function LevelPanel({ level, patch }: { level: LevelDef; patch: (r: (l: LevelDef) => void) => void }) {
  const { data } = useGameStore();
  if (!data) return null;
  const obj = level.objective;
  return (
    <div className="space-y-3">
      <Section title="基本" className="!p-3">
        <div className="space-y-2">
          <Field label="关卡名称"><TextInput value={level.name} onChange={(v) => patch((l) => { l.name = v; })} /></Field>
          <Field label="场景主题">
            <Select value={level.biomeId} onChange={(v) => patch((l) => { l.biomeId = v; })} options={data.biomes.map((b) => ({ value: b.id, label: b.name }))} />
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="关卡宽"><NumberInput value={level.width} step={50} onChange={(v) => patch((l) => { l.width = v; })} /></Field>
            <Field label="关卡高"><NumberInput value={level.height} step={50} onChange={(v) => patch((l) => { l.height = v; })} /></Field>
            <Field label="地面 Y"><NumberInput value={level.groundY} step={10} onChange={(v) => patch((l) => { l.groundY = v; })} /></Field>
            <Field label="出生 X"><NumberInput value={level.spawnX} step={10} onChange={(v) => patch((l) => { l.spawnX = v; })} /></Field>
            <Field label="出生 Y"><NumberInput value={level.spawnY} step={10} onChange={(v) => patch((l) => { l.spawnY = v; })} /></Field>
            <Field label="传送门 X"><NumberInput value={level.portal.x} step={10} onChange={(v) => patch((l) => { l.portal.x = v; })} /></Field>
            <Field label="传送门 Y"><NumberInput value={level.portal.y} step={10} onChange={(v) => patch((l) => { l.portal.y = v; })} /></Field>
            <Field label="传送门奖励金币"><NumberInput value={level.portal.rewardGold} onChange={(v) => patch((l) => { l.portal.rewardGold = v; })} /></Field>
          </div>
        </div>
      </Section>

      <Section title="通关目标" desc="决定传送门何时开启。" className="!p-3">
        <div className="space-y-2">
          <Field label="目标类型">
            <Select
              value={obj.type}
              onChange={(v) => patch((l) => { l.objective.type = v as LevelObjective["type"]; })}
              options={[
                { value: "boss", label: "击败 Boss" }, { value: "killAll", label: "清剿全部敌人" },
                { value: "reach", label: "抵达指定位置（跑图）" }, { value: "survive", label: "生存指定时间" },
              ]}
            />
          </Field>
          {obj.type === "boss" && !level.boss && <div className="rounded border border-amber-500/30 bg-amber-500/10 p-2 text-[10px] text-amber-300">当前关卡没有 Boss，请用「Boss」工具放置一个。</div>}
          {obj.type === "reach" && <Field label="目标 X"><NumberInput value={obj.reachX} step={10} onChange={(v) => patch((l) => { l.objective.reachX = v; })} /></Field>}
          {obj.type === "survive" && <Field label="生存秒数"><NumberInput value={obj.seconds} step={5} onChange={(v) => patch((l) => { l.objective.seconds = v; })} /></Field>}
          {obj.type === "killAll" && <Field label="需要击杀数（0=全部）"><NumberInput value={obj.killCount} onChange={(v) => patch((l) => { l.objective.killCount = v; })} /></Field>}
          <div className="grid grid-cols-2 gap-2">
            <Field label="目标奖励金币"><NumberInput value={obj.rewardGold} onChange={(v) => patch((l) => { l.objective.rewardGold = v; })} /></Field>
            <Field label="目标奖励分数"><NumberInput value={obj.rewardScore} onChange={(v) => patch((l) => { l.objective.rewardScore = v; })} /></Field>
          </div>
        </div>
      </Section>

      <Section title="Boss 竞技场" className="!p-3">
        {level.boss ? (
          <div className="space-y-2">
            <Field label="Boss">
              <Select value={level.boss.actorId} onChange={(v) => patch((l) => { l.boss!.actorId = v; })} options={data.actors.filter((a) => a.kind === "boss").map((a) => ({ value: a.id, label: a.name }))} />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="竞技场起始 X"><NumberInput value={level.boss.arenaX} step={10} onChange={(v) => patch((l) => { l.boss!.arenaX = v; })} /></Field>
              <Field label="竞技场宽度"><NumberInput value={level.boss.arenaW} step={10} onChange={(v) => patch((l) => { l.boss!.arenaW = v; })} /></Field>
              <Field label="血量倍率"><NumberInput value={level.boss.hpMult} step={0.1} onChange={(v) => patch((l) => { l.boss!.hpMult = v; })} /></Field>
            </div>
          </div>
        ) : (
          <p className="text-[10px] text-fg-dim">未放置 Boss。用工具栏「Boss」在场景里点击即可，竞技场会自动框出。</p>
        )}
      </Section>

      <Section title="备注" className="!p-3">
        <textarea className="input h-20 w-full resize-none text-[11px]" value={level.notes} onChange={(e) => patch((l) => { l.notes = e.target.value; })} placeholder="关卡设计思路…" />
      </Section>
    </div>
  );
}

// ---------------- 对象属性 ----------------
function ObjectPanel({
  level, sel, ent, data, patch, remove,
}: {
  level: LevelDef;
  sel: Sel;
  ent: any;
  data: ReturnType<typeof useGameStore.getState>["data"];
  patch: (r: (l: LevelDef) => void) => void;
  remove: () => void;
}) {
  if (!ent || !data) return <div className="text-[11px] text-fg-dim">未选中对象。</div>;
  const kindLabel: Record<SelKind, string> = {
    platform: "平台", ladder: "梯子", trap: "机关", crate: "补给箱",
    enemy: "敌人", boss: "Boss", pickup: "拾取物", decor: "装饰",
    portal: "传送门", spawn: "出生点",
  };
  const setE = (key: string, v: any) => patch((l) => {
    const e = sel.kind === "boss" ? l.boss : sel.kind === "portal" ? l.portal : getEntity(l, sel);
    if (e) e[key] = v;
  });
  const rect = entityRect(level, sel, data.actors);
  const canResize = ["platform", "ladder", "trap", "crate", "portal", "decor"].includes(sel.kind);

  return (
    <div className="space-y-3">
      <Section
        title={<span className="flex items-center gap-2">{kindLabel[sel.kind]}<span className="font-mono text-[9px] text-fg-dim">#{sel.id.slice(-6)}</span></span>}
        actions={<button className="btn-danger px-2 py-0.5 text-[10px]" onClick={remove}><Trash2 size={10} /> 删除</button>}
        className="!p-3"
      >
        {sel.kind !== "spawn" && (
          <div className="grid grid-cols-2 gap-2">
            <Field label="X"><NumberInput value={Math.round(rect.x)} onChange={(v) => { const dx = v - rect.x; patch((l) => moveEntity(l, sel, rect.x + dx, rect.y, sel.kind)); }} /></Field>
            <Field label="Y"><NumberInput value={Math.round(rect.y)} onChange={(v) => { const dy = v - rect.y; patch((l) => moveEntity(l, sel, rect.x, rect.y + dy, sel.kind)); }} /></Field>
            {canResize && (
              <>
                <Field label="宽"><NumberInput value={Math.round(rect.w)} onChange={(v) => patch((l) => resizeEntity(l, sel, rect.x, rect.y, v, rect.h))} /></Field>
                <Field label="高"><NumberInput value={Math.round(rect.h)} onChange={(v) => patch((l) => resizeEntity(l, sel, rect.x, rect.y, rect.w, v))} /></Field>
              </>
            )}
          </div>
        )}
        {sel.kind === "spawn" && (
          <div className="grid grid-cols-2 gap-2">
            <Field label="出生 X"><NumberInput value={level.spawnX} onChange={(v) => patch((l) => { l.spawnX = v; })} /></Field>
            <Field label="出生 Y"><NumberInput value={level.spawnY} onChange={(v) => patch((l) => { l.spawnY = v; })} /></Field>
          </div>
        )}
      </Section>

      {sel.kind === "platform" && (
        <Section title="平台参数" className="!p-3">
          <div className="space-y-2">
            <Field label="平台类型">
              <Select value={ent.type} onChange={(v) => setE("type", v as PlatformType)} options={[
                { value: "solid", label: "实心（六面碰撞）" }, { value: "oneway", label: "单向（可跳上/下穿）" },
                { value: "moving", label: "移动平台" }, { value: "crumble", label: "踩上碎裂" },
              ]} />
            </Field>
            {ent.type === "moving" && (
              <div className="grid grid-cols-2 gap-2">
                <Field label="水平行程"><NumberInput value={ent.rangeX} step={10} onChange={(v) => setE("rangeX", v)} /></Field>
                <Field label="垂直行程"><NumberInput value={ent.rangeY} step={10} onChange={(v) => setE("rangeY", v)} /></Field>
                <Field label="速度"><NumberInput value={ent.speed} step={0.1} onChange={(v) => setE("speed", v)} /></Field>
                <Field label="相位"><NumberInput value={ent.phase} step={0.1} onChange={(v) => setE("phase", v)} /></Field>
              </div>
            )}
            <AssetField label="平台贴图" value={ent.assetId} onChange={(v) => setE("assetId", v)} />
          </div>
        </Section>
      )}

      {sel.kind === "trap" && (
        <Section title="机关参数" className="!p-3">
          <div className="space-y-2">
            <Field label="机关类型">
              <Select value={ent.type} onChange={(v) => setE("type", v as TrapType)} options={[
                { value: "spikes", label: "地刺（周期伸缩）" }, { value: "saw", label: "锯片（来回移动）" },
                { value: "laser", label: "激光（周期开关）" }, { value: "spring", label: "弹簧（弹飞）" },
                { value: "barrel", label: "炸药桶（打爆）" },
              ]} />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="伤害"><NumberInput value={ent.damage} onChange={(v) => setE("damage", v)} /></Field>
              <Field label="血量（桶）"><NumberInput value={ent.hp} onChange={(v) => setE("hp", v)} /></Field>
              {ent.type === "laser" && <Field label="周期（秒）"><NumberInput value={ent.period} step={0.2} onChange={(v) => setE("period", v)} /></Field>}
              {ent.type === "laser" && <Field label="激活时长"><NumberInput value={ent.activeDur} step={0.1} onChange={(v) => setE("activeDur", v)} /></Field>}
              {ent.type === "saw" && <Field label="移动速度"><NumberInput value={ent.vx} step={10} onChange={(v) => setE("vx", v)} /></Field>}
              {ent.type === "saw" && <Field label="锯片半径"><NumberInput value={ent.r} onChange={(v) => setE("r", v)} /></Field>}
              {ent.type === "saw" && <Field label="最左 X"><NumberInput value={ent.minX} step={10} onChange={(v) => setE("minX", v)} /></Field>}
              {ent.type === "saw" && <Field label="最右 X"><NumberInput value={ent.maxX} step={10} onChange={(v) => setE("maxX", v)} /></Field>}
            </div>
            <AssetField label="机关贴图" value={ent.assetId} onChange={(v) => setE("assetId", v)} />
          </div>
        </Section>
      )}

      {sel.kind === "crate" && (
        <Section title="补给箱" className="!p-3">
          <div className="space-y-2">
            <Field label="掉落类型">
              <Select value={ent.kind} onChange={(v) => setE("kind", v)} options={[
                { value: "weapon", label: "武器 / 弹药" }, { value: "potion", label: "血瓶" }, { value: "supply", label: "护罩 / 法力" },
              ]} />
            </Field>
            <Field label="血量"><NumberInput value={ent.hp} onChange={(v) => setE("hp", v)} /></Field>
            <AssetField label="箱子贴图" value={ent.assetId} onChange={(v) => setE("assetId", v)} />
          </div>
        </Section>
      )}

      {sel.kind === "enemy" && (
        <Section title="敌人实例" desc="实例倍率会乘到角色基础属性上。" className="!p-3">
          <div className="space-y-2">
            <Field label="敌人类型">
              <Select value={ent.actorId} onChange={(v) => patch((l) => { const e = l.enemies.find((x) => x.id === sel.id); if (e) e.actorId = v; })} options={data.actors.filter((a) => a.kind === "enemy").map((a) => ({ value: a.id, label: `${a.name} (${a.hp}HP)` }))} />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="血量倍率"><NumberInput value={ent.hpMult} step={0.1} onChange={(v) => setE("hpMult", v)} /></Field>
              <Field label="伤害倍率"><NumberInput value={ent.damageMult} step={0.1} onChange={(v) => setE("damageMult", v)} /></Field>
              <Field label="巡逻半径"><NumberInput value={ent.patrolRange} onChange={(v) => setE("patrolRange", v)} /></Field>
              <Field label="初始朝向">
                <Select value={String(ent.facing)} onChange={(v) => setE("facing", Number(v))} options={[{ value: "1", label: "朝右" }, { value: "-1", label: "朝左" }]} />
              </Field>
            </div>
            <AssetField label="立绘替换（可选）" value={ent.assetId} onChange={(v) => setE("assetId", v)} />
          </div>
        </Section>
      )}

      {sel.kind === "boss" && (
        <Section title="Boss 实例" className="!p-3">
          <div className="space-y-2">
            <Field label="Boss 类型">
              <Select value={ent.actorId} onChange={(v) => patch((l) => { if (l.boss) l.boss.actorId = v; })} options={data.actors.filter((a) => a.kind === "boss").map((a) => ({ value: a.id, label: a.name }))} />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="血量倍率"><NumberInput value={ent.hpMult} step={0.1} onChange={(v) => setE("hpMult", v)} /></Field>
              <Field label="竞技场起始 X"><NumberInput value={ent.arenaX} step={10} onChange={(v) => setE("arenaX", v)} /></Field>
              <Field label="竞技场宽度"><NumberInput value={ent.arenaW} step={10} onChange={(v) => setE("arenaW", v)} /></Field>
            </div>
          </div>
        </Section>
      )}

      {sel.kind === "pickup" && (
        <Section title="拾取物" className="!p-3">
          <div className="space-y-2">
            <Field label="类型">
              <Select value={ent.kind} onChange={(v) => setE("kind", v)} options={[
                { value: "potion", label: "血瓶" }, { value: "medkit", label: "医疗包" }, { value: "mp", label: "法力球" },
                { value: "shield", label: "护罩" }, { value: "weapon", label: "武器补给" }, { value: "gold", label: "金币" },
              ]} />
            </Field>
            {ent.kind === "gold" && <Field label="金币数量（0=随机）"><NumberInput value={ent.amount} onChange={(v) => setE("amount", v)} /></Field>}
          </div>
        </Section>
      )}

      {sel.kind === "decor" && (
        <Section title="装饰" className="!p-3">
          <div className="space-y-2">
            <Field label="装饰类型"><NumberInput value={ent.kind} min={0} max={4} onChange={(v) => setE("kind", v)} /></Field>
            <Field label="缩放"><NumberInput value={ent.scale} step={0.1} onChange={(v) => setE("scale", v)} /></Field>
            <AssetField label="装饰贴图（可选）" value={ent.assetId} onChange={(v) => setE("assetId", v)} />
            <p className="text-[10px] text-fg-dim">0 管道 · 1 木箱 · 2 路牌 · 3 路灯 · 4 碎石。绑定贴图后会完全替换程序化造型。</p>
          </div>
        </Section>
      )}

      {sel.kind === "portal" && (
        <Section title="传送门" className="!p-3">
          <div className="grid grid-cols-2 gap-2">
            <Field label="奖励金币"><NumberInput value={ent.rewardGold} onChange={(v) => setE("rewardGold", v)} /></Field>
            <Field label="奖励分数"><NumberInput value={ent.rewardScore} onChange={(v) => setE("rewardScore", v)} /></Field>
          </div>
        </Section>
      )}

      <Section title="碰撞与显示" className="!p-3">
        <div className="space-y-1 font-mono text-[10px] text-fg-dim">
          <div>碰撞盒：{Math.round(rect.w)} × {Math.round(rect.h)}</div>
          <div>世界坐标：{Math.round(rect.x)}, {Math.round(rect.y)}</div>
          <div>层级：{kindLabel[sel.kind]}（在渲染顺序中自动）</div>
        </div>
      </Section>
    </div>
  );
}
