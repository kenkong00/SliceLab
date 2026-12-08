// 运行试玩：真实战斗 + 遗物三选一 + 暂停 / 结算
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronLeft, Gamepad2, HelpCircle, Loader2, Pause, Play, RotateCcw,
  Skull, Swords, Trophy,
} from "lucide-react";
import { useGameStore } from "@/store/useGameStore";
import { GameEngine } from "@/game/engine";
import type { EngineEvent, GameRunStats, RelicDef, ShopItemKey, ShopState } from "@/game/types";
import { api } from "@/lib/api";
import { Modal } from "./kit";

type Draft = Extract<EngineEvent, { type: "draft" }>;
type Result = { victory: boolean; stats: GameRunStats };

const RARITY: Record<string, { label: string; color: string; border: string; bg: string }> = {
  common: { label: "普通", color: "text-slate-200", border: "border-slate-500/40", bg: "bg-slate-500/10" },
  rare: { label: "稀有", color: "text-cyan-300", border: "border-cyan-400/50", bg: "bg-cyan-400/10" },
  epic: { label: "史诗", color: "text-fuchsia-300", border: "border-fuchsia-400/60", bg: "bg-fuchsia-400/10" },
};

const CONTROLS = [
  ["A / D", "左右移动"],
  ["Space", "跳跃（二段跳 / 蹬墙跳 / 下+跳下穿）"],
  ["Shift / L", "冲刺闪避"],
  ["W / S", "攀爬梯子 / 下蹲"],
  ["J / 左键", "射击"],
  ["U / F / 右键", "近战三连（右键模式可切换格挡）"],
  ["B / G", "举盾格挡 / 完美弹反"],
  ["H / C", "喝血瓶"],
  ["1-7", "释放魔法技能"],
  ["R / Tab / 滚轮", "切换武器"],
  ["T", "自动锁敌开关"],
  ["Esc", "暂停"],
];

export default function GamePlayer() {
  const { data, activeLevelId, setActiveLevel, setTab, saveNow, projectId } = useGameStore();
  const level = data?.levels.find((l) => l.id === activeLevelId) ?? data?.levels[0];
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<GameEngine | null>(null);
  const [running, setRunning] = useState(false);
  const [runId, setRunId] = useState(0);
  const [mode, setMode] = useState<"single" | "campaign">("single");
  const [paused, setPaused] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [shop, setShop] = useState<ShopState | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [stageLabel, setStageLabel] = useState("");
  const [busy, setBusy] = useState(false);

  const handleEvent = useCallback((ev: EngineEvent) => {
    if (ev.type === "draft") {
      setDraft(ev);
      setShop(engineRef.current?.getShopState() ?? null);
      setPaused(false);
    } else if (ev.type === "gameover") {
      setResult({ victory: false, stats: ev.stats });
    } else if (ev.type === "victory") {
      setResult({ victory: true, stats: ev.stats });
    } else if (ev.type === "stage-start") {
      setStageLabel(`第 ${ev.stage} 关 · ${ev.name}`);
    }
  }, []);

  // 启动引擎
  useEffect(() => {
    if (!running || !data || !canvasRef.current) return;
    const levels = mode === "campaign" ? data.levels : [level!];
    if (!levels.length || !levels[0]) return;
    const engine = new GameEngine(canvasRef.current, data, levels, 0, handleEvent);
    engineRef.current = engine;
    engine.start();
    setStageLabel(`第 1 关 · ${levels[0].name}`);
    setResult(null);
    setDraft(null);
    setShop(null);
    setPaused(false);
    setBusy(false);
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
    // 只依赖运行标记：编辑数据在重新开始时重新读取
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, runId, mode, projectId]);

  const start = (m: "single" | "campaign") => {
    if (!data) return;
    setBusy(true);
    setMode(m);
    setRunning(true);
    if (running) setRunId((v) => v + 1);
  };

  // Esc 暂停
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Escape") return;
      const eng = engineRef.current;
      if (!eng || draft || result) return;
      if (eng.state === "paused") {
        eng.resume();
        setPaused(false);
      } else if (eng.state === "playing") {
        eng.pause();
        setPaused(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [draft, result]);

  const restart = () => {
    setResult(null);
    setDraft(null);
    setShop(null);
    setPaused(false);
    setRunId((v) => v + 1);
  };

  const exit = () => {
    setRunning(false);
    setPaused(false);
    setDraft(null);
    setShop(null);
    setResult(null);
    engineRef.current?.destroy();
    engineRef.current = null;
  };

  const chooseRelic = (relic: RelicDef) => {
    const eng = engineRef.current;
    setDraft(null);
    setShop(null);
    eng?.chooseRelic(relic.id);
  };

  const buyShop = (key: ShopItemKey) => {
    const eng = engineRef.current;
    if (!eng) return;
    const next = eng.buyShopItem(key);
    setShop(next);
    setDraft((d) => (d ? { ...d, gold: next.gold } : d));
  };

  if (!data || !level) return <div className="flex h-full items-center justify-center text-xs text-fg-dim">请先创建关卡。</div>;

  const cls = "absolute inset-0 flex flex-col items-center justify-center bg-ink-950/80 p-6 backdrop-blur-sm";

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 顶栏 */}
      <div className="flex flex-wrap items-center gap-2 border-b border-ink-700 bg-ink-950/50 px-3 py-2">
        <button className="btn-ghost px-2 py-1 text-[11px]" onClick={() => { void saveNow(true); setTab("level"); }}>
          <ChevronLeft size={13} /> 返回编辑器
        </button>
        <div className="flex items-center gap-2">
          <Gamepad2 size={14} className="text-accent" />
          <span className="text-[11px] font-medium">运行试玩</span>
          <span className="hidden font-mono text-[9px] text-fg-dim md:inline">{stageLabel}</span>
        </div>
        <div className="flex items-center gap-1 rounded-md border border-ink-700 bg-ink-900 p-0.5">
          <button
            className={`rounded px-2 py-1 text-[10px] ${mode === "single" ? "bg-accent text-ink-950" : "text-fg-dim"}`}
            onClick={() => start("single")}
          >单关</button>
          <button
            className={`rounded px-2 py-1 text-[10px] ${mode === "campaign" ? "bg-accent text-ink-950" : "text-fg-dim"}`}
            onClick={() => start("campaign")}
          >战役 6 关</button>
        </div>
        <select
          className="input h-7 max-w-[220px] py-0 text-[10px]"
          value={mode === "single" ? level.id : ""}
          disabled={mode === "campaign"}
          onChange={(e) => {
            setActiveLevel(e.target.value);
            if (running && mode === "single") {
              setResult(null); setDraft(null); setShop(null); setPaused(false);
              setRunId((v) => v + 1);
            }
          }}
        >
          {mode === "campaign" && <option value="">从第 1 关开始</option>}
          {data.levels.map((l, i) => <option key={l.id} value={l.id}>{i + 1}. {l.name}</option>)}
        </select>
        <button className="btn-ghost px-2 py-1 text-[10px]" onClick={restart}><RotateCcw size={11} /> 重开</button>
        <div className="flex-1" />
        <button className="btn-ghost px-2 py-1 text-[10px]" onClick={() => setHelpOpen(true)}><HelpCircle size={12} /> 操作</button>
      </div>

      {/* 舞台 */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black">
        <div className="relative aspect-video max-h-full w-full max-w-[1600px]">
          <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
          {busy && !running && (
            <div className={cls}><Loader2 className="animate-spin text-accent" size={26} /><span className="mt-3 text-xs text-fg-muted">载入战区…</span></div>
          )}

          {!running && (
            <div className={cls}>
              <div className="w-full max-w-2xl text-center">
                <div className="mb-2 flex justify-center">
                  <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-accent/30 bg-accent/10">
                    <Swords size={26} className="text-accent" />
                  </div>
                </div>
                <h2 className="font-display text-3xl font-semibold tracking-tight">{data.settings.title}</h2>
                <p className="mt-1 text-xs text-fg-muted">{data.settings.subtitle}</p>
                <div className="mt-6 flex flex-wrap justify-center gap-3">
                  <button className="btn-primary px-5 py-2.5 text-sm" onClick={() => start("single")}>
                    <Play size={15} /> 试玩当前关卡
                  </button>
                  <button className="btn-ghost px-5 py-2.5 text-sm" onClick={() => start("campaign")}>
                    <Trophy size={15} /> 从第 1 关开始战役
                  </button>
                </div>
                <div className="mx-auto mt-7 grid max-w-xl grid-cols-2 gap-2 text-left text-[10px] text-fg-dim">
                  {CONTROLS.slice(0, 8).map(([k, v]) => (
                    <div key={k} className="flex items-center gap-2 rounded border border-ink-700/60 bg-ink-950/60 px-2 py-1.5">
                      <kbd className="rounded bg-ink-800 px-1.5 py-0.5 font-mono text-[9px] text-fg-muted">{k}</kbd>
                      <span>{v}</span>
                    </div>
                  ))}
                </div>
                <p className="mt-5 text-[10px] text-fg-dim">素材与动画来自当前项目的素材库 / 动画导演台绑定，修改后回到本页重开即可生效。</p>
              </div>
            </div>
          )}

          {running && paused && !draft && !result && (
            <div className={cls}>
              <div className="panel w-[360px] p-5 text-center">
                <Pause className="mx-auto mb-2 text-accent" size={24} />
                <h3 className="text-lg font-semibold">作战暂停</h3>
                <p className="mt-1 text-[11px] text-fg-dim">Esc 继续</p>
                <div className="mt-4 grid gap-2">
                  <button className="btn-primary py-2 text-xs" onClick={() => { engineRef.current?.resume(); setPaused(false); }}>继续作战</button>
                  <button className="btn-ghost py-2 text-xs" onClick={restart}>重开本关</button>
                  <button className="btn-ghost py-2 text-xs" onClick={() => { setHelpOpen(true); }}>查看操作</button>
                  <button className="btn-ghost py-2 text-xs" onClick={exit}>退出试玩</button>
                </div>
              </div>
            </div>
          )}

          {draft && (
            <div className={cls}>
              <div className="w-full max-w-4xl">
                <div className="mb-1 text-center text-[10px] uppercase tracking-[0.24em] text-accent">STAGE CLEAR</div>
                <h2 className="text-center font-display text-2xl font-semibold">选择一件强化遗物</h2>
                <p className="mt-1 text-center text-[11px] text-fg-dim">金币 {draft.gold} · 下一关恢复生命并补满法力</p>
                <div className="mt-5 grid gap-3 sm:grid-cols-3">
                  {draft.options.map((r) => {
                    const rr = RARITY[r.rarity] ?? RARITY.common;
                    return (
                      <button
                        key={r.id}
                        onClick={() => chooseRelic(r)}
                        className={`group relative overflow-hidden rounded-xl border-2 bg-ink-900/90 p-4 text-left transition hover:-translate-y-1 hover:shadow-glow ${rr.border}`}
                      >
                        <div className={`absolute inset-0 opacity-60 ${rr.bg}`} />
                        <div className="relative">
                          <div className="mb-3 flex items-center justify-between">
                            <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-white/10 bg-ink-950/70 text-2xl">
                              {r.iconAssetId ? <img src={api.getImageThumbnailUrl(r.iconAssetId)} className="h-9 w-9 object-contain" alt="" /> : r.icon}
                            </div>
                            <span className={`badge border border-white/10 ${rr.color}`}>{rr.label}</span>
                          </div>
                          <h3 className="text-sm font-semibold">{r.name}</h3>
                          <p className="mt-1.5 min-h-[48px] text-[11px] leading-relaxed text-fg-muted">{r.desc}</p>
                          <div className="mt-2 flex flex-wrap gap-1">
                            {r.effects.map((e, i) => (
                              <span key={i} className="rounded bg-ink-800 px-1.5 py-0.5 font-mono text-[9px] text-fg-dim">{e.type} +{e.value}</span>
                            ))}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
                {shop && (
                  <div className="mt-4 rounded-xl border border-amber-400/25 bg-ink-950/80 p-3">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-amber-300">战地商店</span>
                      <span className="font-mono text-[11px] text-amber-300">金币 {shop.gold}</span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                      {shop.items.map((it) => {
                        const off = it.disabled || shop.gold < it.cost;
                        return (
                          <button
                            key={it.key}
                            disabled={off}
                            onClick={() => buyShop(it.key)}
                            className={`rounded-lg border p-2 text-left text-[10px] transition ${
                              off
                                ? "cursor-not-allowed border-ink-700 bg-ink-900/50 opacity-40"
                                : "border-ink-600 bg-ink-900 hover:border-amber-400/60 hover:bg-amber-400/5"
                            }`}
                          >
                            <div className="font-medium leading-tight">{it.label}</div>
                            <div className="mt-1 font-mono text-amber-300">◆ {it.cost}</div>
                          </button>
                        );
                      })}
                    </div>
                    <div className="mt-2 font-mono text-[10px] text-fg-dim">
                      HP {Math.ceil(shop.hp)}/{shop.maxHp} · 血瓶 {shop.potions}/{shop.maxPotions} · 护罩 {Math.floor(shop.shield)}
                    </div>
                  </div>
                )}
                <div className="mt-4 text-center">
                  <button className="text-[10px] text-fg-dim underline-offset-2 hover:text-fg" onClick={() => chooseRelic(draft.options[0])}>
                    跳过选择（拿第一件）
                  </button>
                </div>
              </div>
            </div>
          )}

          {result && (
            <div className={cls}>
              <div className="panel w-[440px] p-6 text-center">
                {result.victory ? <Trophy className="mx-auto mb-2 text-accent" size={34} /> : <Skull className="mx-auto mb-2 text-danger" size={34} />}
                <h2 className="font-display text-2xl font-semibold">{result.victory ? (mode === "single" ? "关卡通关！" : data.settings.victoryText) : data.settings.gameOverText}</h2>
                <p className="mt-1 text-[11px] text-fg-dim">{result.stats.stageName}</p>
                <div className="mt-4 grid grid-cols-3 gap-2">
                  {[
                    ["得分", result.stats.score],
                    ["击杀", result.stats.kills],
                    ["金币", result.stats.gold],
                  ].map(([k, v]) => (
                    <div key={k} className="rounded-lg border border-ink-700 bg-ink-950/60 px-2 py-2">
                      <div className="text-[9px] uppercase tracking-wider text-fg-dim">{k}</div>
                      <div className="font-mono text-lg text-fg">{v}</div>
                    </div>
                  ))}
                </div>
                {result.stats.relics.length > 0 && (
                  <div className="mt-3 flex flex-wrap justify-center gap-1">
                    {result.stats.relics.map((r, i) => <span key={i} className="rounded bg-accent/10 px-1.5 py-0.5 text-[9px] text-accent">{r}</span>)}
                  </div>
                )}
                <div className="mt-5 grid grid-cols-2 gap-2">
                  <button className="btn-primary py-2 text-xs" onClick={restart}>再来一次</button>
                  <button className="btn-ghost py-2 text-xs" onClick={() => { void saveNow(true); setTab("level"); }}>返回编辑器</button>
                </div>
              </div>
            </div>
          )}

          {!running && !busy && (
            <button
              className="absolute bottom-4 right-4 rounded-md border border-ink-600 bg-ink-950/80 px-3 py-1.5 text-[10px] text-fg-muted hover:text-fg"
              onClick={() => setHelpOpen(true)}
            ><HelpCircle size={11} className="mr-1 inline" /> 全部操作</button>
          )}
        </div>
      </div>

      <Modal open={helpOpen} title="操作说明" onClose={() => setHelpOpen(false)} width="620px">
        <div className="grid gap-2 sm:grid-cols-2">
          {CONTROLS.map(([k, v]) => (
            <div key={k} className="flex items-center gap-2 rounded border border-ink-700/60 bg-ink-950/60 px-2 py-1.5 text-[11px]">
              <kbd className="rounded bg-ink-800 px-1.5 py-0.5 font-mono text-[9px] text-accent">{k}</kbd>
              <span className="text-fg-muted">{v}</span>
            </div>
          ))}
        </div>
        <p className="mt-3 text-[10px] leading-5 text-fg-dim">
          提示：本试玩完全由项目数据驱动。角色/敌人/Boss 的动画绑定、武器与技能数值、关卡平台/机关/敌人布置、
          目标与奖励都可以在对应编辑器里修改，回到本页重开即可验证。素材图片可随时在素材库替换。
        </p>
      </Modal>
    </div>
  );
}
