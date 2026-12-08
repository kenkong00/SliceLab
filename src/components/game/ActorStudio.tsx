// 角色工坊：玩家 / 敌人 / Boss 属性、AI、弹幕模式与动作绑定
import React, { useEffect, useRef, useState } from "react";
import {
  Bot, Copy, Crown, Link2, Loader2, Plus, Shield, Skull, Swords, Trash2, User, ChevronRight,
} from "lucide-react";
import { useGameStore } from "@/store/useGameStore";
import { drawClipFrame, getImage, loadImage } from "@/game/anim";
import {
  ANIM_SLOTS, type ActorDef, type AnimBinding, type AnimSlot, type BossPatternKind,
  type EnemyAi, type AnimClip,
} from "@/game/types";
import { deepClone, uid } from "@/game/utils";
import { AssetField, AssetThumb, ColorInput, Field, NumberInput, Section, Select, TextInput, Toggle } from "./kit";

const AI_OPTIONS: { value: EnemyAi; label: string }[] = [
  { value: "rusher", label: "突击兵（贴脸冲锋）" },
  { value: "rifle", label: "步枪哨兵（三连点射）" },
  { value: "shield", label: "重盾卫士（正面免伤）" },
  { value: "grenadier", label: "榴弹掷手（抛物线）" },
  { value: "drone", label: "无人机（悬停射击）" },
  { value: "turret", label: "炮塔（原地瞄准）" },
  { value: "chaser", label: "通用追击" },
  { value: "stationary", label: "静止单位" },
];

const BOSS_TYPES = [
  { value: "tank", label: "铁甲战车" }, { value: "golem", label: "熔炉巨像" },
  { value: "scorpion", label: "机械毒蝎" }, { value: "dreadnought", label: "空中母舰" },
  { value: "behemoth", label: "剧毒母巢" }, { value: "warden", label: "奥术裁决者" },
];

const PATTERN_OPTIONS: { value: BossPatternKind; label: string }[] = [
  { value: "spread", label: "扇形弹幕" }, { value: "lob", label: "抛物榴弹" },
  { value: "ring", label: "环形弹幕" }, { value: "frostVolley", label: "冰霜齐射" },
  { value: "sporeRain", label: "孢子雨 + 召唤" }, { value: "summon", label: "召唤小怪" },
  { value: "charge", label: "冲锋" },
];

export default function ActorStudio() {
  const { data, update, activeActorId, setActiveActor } = useGameStore();
  if (!data) return null;
  const isPlayer = activeActorId === "player" || !activeActorId;
  const actor: ActorDef | undefined = isPlayer ? data.player : data.actors.find((a) => a.id === activeActorId) ?? data.actors[0];
  const id = isPlayer ? "player" : actor?.id;

  const patch = (recipe: (a: ActorDef) => void) => {
    update((d) => {
      const target = id === "player" ? d.player : d.actors.find((a) => a.id === id);
      if (target) recipe(target);
    });
  };

  const addActor = (kind: "enemy" | "boss") => {
    const nid = uid(kind);
    update((d) => {
      d.actors.push({
        id: nid, name: kind === "boss" ? "新首领" : "新敌人", kind,
        w: kind === "boss" ? 100 : 30, h: kind === "boss" ? 90 : 46,
        hp: kind === "boss" ? 480 : 45, speed: kind === "boss" ? 90 : 110,
        damage: kind === "boss" ? 13 : 10, score: kind === "boss" ? 1500 : 120,
        gold: kind === "boss" ? 180 : 15,
        ai: kind === "boss" ? "chaser" : "rusher", aggroRange: 800,
        attackRange: 60, attackCooldown: 1.4,
        projectileSpeed: 340, projectileRadius: 6, projectileColor: "#f87171", projectileLife: 2.4,
        colors: { body: "#475569", head: "#facc15", accent: "#38bdf8", dark: "#0f172a" },
        anims: {}, bossType: kind === "boss" ? "tank" : undefined,
        patterns: kind === "boss" ? [] : undefined, phase2At: 0.5,
      });
    });
    setActiveActor(nid);
  };

  if (!actor) return null;

  return (
    <div className="flex h-full min-h-0">
      {/* 左：角色列表 */}
      <aside className="flex w-56 shrink-0 flex-col border-r border-ink-700 bg-ink-950/30">
        <div className="flex items-center justify-between border-b border-ink-700 px-3 py-2">
          <span className="flex items-center gap-1.5 text-[11px] font-semibold"><Swords size={13} className="text-accent" /> 角色</span>
          <div className="flex gap-1">
            <button className="btn-ghost px-1.5 py-0.5 text-[9px]" onClick={() => addActor("enemy")} title="新增敌人">+敌</button>
            <button className="btn-ghost px-1.5 py-0.5 text-[9px]" onClick={() => addActor("boss")} title="新增Boss">+B</button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-2">
          <ActorRow
            active={id === "player"}
            onClick={() => setActiveActor("player")}
            icon={<User size={12} className="text-accent" />}
            name={data.player.name}
            meta="玩家 · 可操作"
          />
          <div className="mb-1 mt-3 px-1 text-[9px] uppercase tracking-[0.16em] text-fg-dim">敌人</div>
          {data.actors.filter((a) => a.kind === "enemy").map((a) => (
            <ActorRow
              key={a.id} active={id === a.id} onClick={() => setActiveActor(a.id)}
              icon={<Bot size={12} className="text-cyan-300" />} name={a.name}
              meta={`${a.ai} · ${a.hp}HP · ${a.damage}ATK`}
            />
          ))}
          <div className="mb-1 mt-3 px-1 text-[9px] uppercase tracking-[0.16em] text-fg-dim">Boss</div>
          {data.actors.filter((a) => a.kind === "boss").map((a) => (
            <ActorRow
              key={a.id} active={id === a.id} onClick={() => setActiveActor(a.id)}
              icon={<Crown size={12} className="text-amber-300" />} name={a.name}
              meta={`${a.bossType} · ${a.hp}HP`}
            />
          ))}
        </div>
        <div className="border-t border-ink-700 p-2 text-[9px] leading-4 text-fg-dim">
          点击角色编辑属性；动作绑定在右栏。动画剪辑在「动画导演台」制作。
        </div>
      </aside>

      {/* 中：预览 */}
      <main className="flex min-w-0 flex-1 flex-col">
        <ActorPreview actor={actor} />
        <div className="grid grid-cols-2 gap-2 border-t border-ink-700 p-3 sm:grid-cols-4">
          <MiniStat label="生命" value={actor.hp} />
          <MiniStat label="攻击" value={actor.damage} />
          <MiniStat label="速度" value={actor.speed} />
          <MiniStat label="赏金 / 分数" value={`${actor.gold} / ${actor.score}`} />
        </div>
        <div className="min-h-0 flex-1 overflow-auto border-t border-ink-700 p-3">
          <div className="grid gap-3 xl:grid-cols-2">
            <Section title="基础属性" className="!p-3">
              <div className="grid grid-cols-2 gap-2.5">
                <Field label="名称"><TextInput value={actor.name} onChange={(v) => patch((a) => { a.name = v; })} /></Field>
                <Field label="类型">
                  <Select value={actor.kind} onChange={(v) => patch((a) => { a.kind = v as ActorDef["kind"]; })} options={[
                    { value: "player", label: "玩家" }, { value: "enemy", label: "敌人" }, { value: "boss", label: "Boss" },
                  ]} />
                </Field>
                <Field label="碰撞宽"><NumberInput value={actor.w} onChange={(v) => patch((a) => { a.w = v; })} /></Field>
                <Field label="碰撞高"><NumberInput value={actor.h} onChange={(v) => patch((a) => { a.h = v; })} /></Field>
                <Field label="生命 HP"><NumberInput value={actor.hp} onChange={(v) => patch((a) => { a.hp = v; })} /></Field>
                <Field label="攻击力"><NumberInput value={actor.damage} onChange={(v) => patch((a) => { a.damage = v; })} /></Field>
                <Field label="移动速度"><NumberInput value={actor.speed} onChange={(v) => patch((a) => { a.speed = v; })} /></Field>
                <Field label="击杀分数"><NumberInput value={actor.score} onChange={(v) => patch((a) => { a.score = v; })} /></Field>
                <Field label="掉落金币"><NumberInput value={actor.gold} onChange={(v) => patch((a) => { a.gold = v; })} /></Field>
                <Field label="立绘素材"><AssetThumb id={actor.portraitId} size={28} /></Field>
              </div>
              <div className="mt-2"><AssetField label="角色头像 / 立绘" value={actor.portraitId} onChange={(v) => patch((a) => { a.portraitId = v; })} /></div>
              <div className="mt-3 grid grid-cols-2 gap-2">
                {(["body", "head", "accent", "dark"] as const).map((k) => (
                  <Field key={k} label={`颜色 ${k}`}>
                    <ColorInput value={actor.colors[k]} onChange={(v) => patch((a) => { a.colors[k] = v; })} />
                  </Field>
                ))}
              </div>
            </Section>

            {actor.kind === "player" ? <PlayerPanel actor={actor} patch={patch} /> : <EnemyPanel actor={actor} patch={patch} />}
          </div>

          <Section title="动作绑定" desc="每个动作槽可以绑定动画导演台里的剪辑；留空则使用程序化绘制。" className="mt-3">
            <div className="space-y-1">
              {ANIM_SLOTS.map((slot) => {
                const binding = actor.anims[slot.key];
                const clip = data.clips.find((c) => c.id === binding?.clipId) ?? null;
                return (
                  <div key={slot.key} className="flex flex-wrap items-center gap-2 rounded-md border border-ink-700/60 bg-ink-950/40 px-2 py-1.5">
                    <span className="w-12 shrink-0 text-[11px] text-fg">{slot.label}</span>
                    <span className="w-20 shrink-0 text-[9px] text-fg-dim">{slot.hint}</span>
                    <select
                      className="input min-w-[140px] flex-1 py-1 text-[10px]"
                      value={binding?.clipId ?? ""}
                      onChange={(e) => patch((a) => {
                        const v = e.target.value;
                        a.anims[slot.key] = v ? { clipId: v, offsetX: binding?.offsetX ?? 0, offsetY: binding?.offsetY ?? 0, scale: binding?.scale ?? 1 } : { clipId: null, offsetX: 0, offsetY: 0, scale: 1 };
                      })}
                    >
                      <option value="">— 程序化绘制 —</option>
                      {data.clips.map((c) => <option key={c.id} value={c.id}>{c.name}（{c.frames.length}帧）</option>)}
                    </select>
                    <div className="flex items-center gap-1">
                      <span className="text-[9px] text-fg-dim">偏移</span>
                      <NumberInput className="w-16" value={binding?.offsetX ?? 0} onChange={(v) => patch((a) => { if (a.anims[slot.key]) a.anims[slot.key]!.offsetX = v; })} />
                      <NumberInput className="w-16" value={binding?.offsetY ?? 0} onChange={(v) => patch((a) => { if (a.anims[slot.key]) a.anims[slot.key]!.offsetY = v; })} />
                      <span className="text-[9px] text-fg-dim">缩放</span>
                      <NumberInput className="w-14" step={0.05} value={binding?.scale ?? 1} onChange={(v) => patch((a) => { if (a.anims[slot.key]) a.anims[slot.key]!.scale = v; })} />
                    </div>
                    {clip && <span className="rounded bg-accent/10 px-1.5 py-0.5 font-mono text-[9px] text-accent">{clip.frames.length}f</span>}
                  </div>
                );
              })}
            </div>
          </Section>
        </div>
      </main>

      {/* 右：操作 */}
      <aside className="w-56 shrink-0 space-y-2 overflow-auto border-l border-ink-700 bg-ink-950/30 p-3">
        <Section title="角色操作" className="!p-3">
          <div className="space-y-1.5">
            <button
              className="btn-ghost w-full py-1.5 text-[11px]"
              disabled={id === "player"}
              onClick={() => {
                if (id === "player" || !actor) return;
                const nid = uid("actor");
                update((d) => {
                  const src = d.actors.find((a) => a.id === id);
                  if (src) d.actors.push({ ...deepClone(src), id: nid, name: `${src.name} 副本` });
                });
                setActiveActor(nid);
              }}
            ><Copy size={12} /> 复制角色</button>
            <button
              className="btn-danger w-full py-1.5 text-[11px]"
              disabled={id === "player"}
              onClick={() => {
                if (id === "player") return;
                update((d) => { d.actors = d.actors.filter((a) => a.id !== id); });
                setActiveActor("player");
              }}
            ><Trash2 size={12} /> 删除角色</button>
          </div>
        </Section>
        <Section title="当前绑定" className="!p-3">
          <div className="space-y-1 text-[10px] text-fg-muted">
            {ANIM_SLOTS.filter((s) => actor.anims[s.key]?.clipId).map((s) => {
              const c = data.clips.find((x) => x.id === actor.anims[s.key]!.clipId);
              return <div key={s.key} className="flex items-center justify-between gap-1"><span>{s.label}</span><span className="truncate text-accent">{c?.name ?? "缺失"}</span></div>;
            })}
            {ANIM_SLOTS.every((s) => !actor.anims[s.key]?.clipId) && <div className="text-fg-dim">暂无绑定，使用程序化绘制。</div>}
          </div>
        </Section>
      </aside>
    </div>
  );
}

function ActorRow({ active, onClick, icon, name, meta }: { active: boolean; onClick: () => void; icon: React.ReactNode; name: string; meta: string }) {
  return (
    <button
      onClick={onClick}
      className={`mb-1 flex w-full items-center gap-2 rounded-md border px-2 py-1.5 text-left transition ${
        active ? "border-accent/50 bg-accent/5" : "border-transparent hover:bg-ink-800/70"
      }`}
    >
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-ink-800">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[11px]">{name}</span>
        <span className="block truncate font-mono text-[9px] text-fg-dim">{meta}</span>
      </span>
      {active && <ChevronRight size={11} className="text-accent" />}
    </button>
  );
}

function MiniStat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-ink-700 bg-ink-900/60 px-3 py-2">
      <div className="text-[9px] uppercase tracking-[0.12em] text-fg-dim">{label}</div>
      <div className="font-mono text-sm text-fg">{value}</div>
    </div>
  );
}

function PlayerPanel({ actor, patch }: { actor: ActorDef; patch: (r: (a: ActorDef) => void) => void }) {
  return (
    <Section title="玩家专属" className="!p-3">
      <div className="grid grid-cols-2 gap-2.5">
        <Field label="最大 MP"><NumberInput value={actor.maxMp ?? 120} onChange={(v) => patch((a) => { a.maxMp = v; })} /></Field>
        <Field label="回蓝 / 秒"><NumberInput value={actor.mpRegen ?? 11} onChange={(v) => patch((a) => { a.mpRegen = v; })} /></Field>
        <Field label="最大跳跃"><NumberInput value={actor.maxJumps ?? 2} onChange={(v) => patch((a) => { a.maxJumps = v; })} /></Field>
        <Field label="跳跃初速"><NumberInput value={actor.jumpVel ?? -615} onChange={(v) => patch((a) => { a.jumpVel = v; })} /></Field>
        <Field label="冲刺冷却"><NumberInput value={actor.dashCooldown ?? 0.68} step={0.01} onChange={(v) => patch((a) => { a.dashCooldown = v; })} /></Field>
        <Field label="血瓶上限"><NumberInput value={actor.maxPotions ?? 5} onChange={(v) => patch((a) => { a.maxPotions = v; })} /></Field>
        <Field label="暴击率"><NumberInput value={actor.critChance ?? 0.14} step={0.01} onChange={(v) => patch((a) => { a.critChance = v; })} /></Field>
        <Field label="暴击倍率"><NumberInput value={actor.critMult ?? 1.55} step={0.01} onChange={(v) => patch((a) => { a.critMult = v; })} /></Field>
        <Field label="近战范围"><NumberInput value={actor.meleeRange ?? 68} onChange={(v) => patch((a) => { a.meleeRange = v; })} /></Field>
        <Field label="近战冷却"><NumberInput value={actor.meleeCooldown ?? 0.26} step={0.01} onChange={(v) => patch((a) => { a.meleeCooldown = v; })} /></Field>
        <Field label="受伤无敌"><NumberInput value={actor.invulnTime ?? 1.15} step={0.05} onChange={(v) => patch((a) => { a.invulnTime = v; })} /></Field>
      </div>
    </Section>
  );
}

function EnemyPanel({ actor, patch }: { actor: ActorDef; patch: (r: (a: ActorDef) => void) => void }) {
  const { data } = useGameStore();
  const isBoss = actor.kind === "boss";
  const summonOptions = [
    { value: "", label: "— 不召唤 —" },
    ...(data?.actors.filter((a) => a.kind === "enemy").map((a) => ({ value: a.id, label: a.name })) ?? []),
  ];
  return (
    <>
      <Section title={isBoss ? "Boss 行为" : "敌人 AI"} className="!p-3">
        <div className="grid grid-cols-2 gap-2.5">
          {!isBoss && (
            <Field label="AI 类型">
              <Select value={actor.ai ?? "rusher"} onChange={(v) => patch((a) => { a.ai = v as EnemyAi; })} options={AI_OPTIONS} />
            </Field>
          )}
          {isBoss && (
            <>
              <Field label="Boss 外观">
                <Select value={actor.bossType ?? "tank"} onChange={(v) => patch((a) => { a.bossType = v; })} options={BOSS_TYPES} />
              </Field>
              <Field label="二阶段血量比例"><NumberInput value={actor.phase2At ?? 0.5} step={0.05} onChange={(v) => patch((a) => { a.phase2At = v; })} /></Field>
            </>
          )}
          <Field label="警戒范围"><NumberInput value={actor.aggroRange ?? 820} onChange={(v) => patch((a) => { a.aggroRange = v; })} /></Field>
          <Field label="攻击距离"><NumberInput value={actor.attackRange ?? 60} onChange={(v) => patch((a) => { a.attackRange = v; })} /></Field>
          <Field label="攻击冷却"><NumberInput value={actor.attackCooldown ?? 1.2} step={0.05} onChange={(v) => patch((a) => { a.attackCooldown = v; })} /></Field>
          <Field label="弹速"><NumberInput value={actor.projectileSpeed ?? 350} onChange={(v) => patch((a) => { a.projectileSpeed = v; })} /></Field>
          <Field label="子弹半径"><NumberInput value={actor.projectileRadius ?? 5} onChange={(v) => patch((a) => { a.projectileRadius = v; })} /></Field>
          <Field label="子弹重力"><NumberInput value={actor.projectileGravity ?? 0} onChange={(v) => patch((a) => { a.projectileGravity = v; })} /></Field>
          <Field label="子弹寿命"><NumberInput value={actor.projectileLife ?? 2.4} step={0.1} onChange={(v) => patch((a) => { a.projectileLife = v; })} /></Field>
          <Field label="子弹颜色"><ColorInput value={actor.projectileColor ?? "#f87171"} onChange={(v) => patch((a) => { a.projectileColor = v; })} /></Field>
          <Field label="连发数"><NumberInput value={actor.burst ?? 1} onChange={(v) => patch((a) => { a.burst = v; })} /></Field>
          <div className="flex items-end gap-3 pb-1">
            <Toggle checked={!!actor.flying} onChange={(v) => patch((a) => { a.flying = v; })} label="飞行" />
            <Toggle checked={!!actor.stationary} onChange={(v) => patch((a) => { a.stationary = v; })} label="固定" />
            <Toggle checked={!!actor.shielded} onChange={(v) => patch((a) => { a.shielded = v; })} label="正面盾" />
          </div>
        </div>
      </Section>

      {isBoss && (
        <Section title="弹幕模式组" desc="按顺序循环释放，二阶段使用 countPhase2。" className="!p-3">
          <div className="space-y-2">
            {(actor.patterns ?? []).map((p, i) => (
              <div key={i} className="rounded border border-ink-700 bg-ink-950/50 p-2">
                <div className="mb-1.5 flex items-center gap-1.5">
                  <Select
                    className="w-32"
                    value={p.kind}
                    onChange={(v) => patch((a) => { a.patterns![i].kind = v as BossPatternKind; })}
                    options={PATTERN_OPTIONS}
                  />
                  <button className="ml-auto p-1 text-fg-dim hover:text-danger" onClick={() => patch((a) => { a.patterns!.splice(i, 1); })}><Trash2 size={11} /></button>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  <Field label="数量"><NumberInput value={p.count} onChange={(v) => patch((a) => { a.patterns![i].count = v; })} /></Field>
                  <Field label="二阶段数"><NumberInput value={p.countPhase2 ?? p.count} onChange={(v) => patch((a) => { a.patterns![i].countPhase2 = v; })} /></Field>
                  <Field label="弹速"><NumberInput value={p.speed} onChange={(v) => patch((a) => { a.patterns![i].speed = v; })} /></Field>
                  <Field label="伤害倍率"><NumberInput value={p.damageScale} step={0.1} onChange={(v) => patch((a) => { a.patterns![i].damageScale = v; })} /></Field>
                  <Field label="扇形"><NumberInput value={p.spread} step={0.02} onChange={(v) => patch((a) => { a.patterns![i].spread = v; })} /></Field>
                  <Field label="半径"><NumberInput value={p.radius} onChange={(v) => patch((a) => { a.patterns![i].radius = v; })} /></Field>
                  <Field label="冷却"><NumberInput value={p.cooldown} step={0.1} onChange={(v) => patch((a) => { a.patterns![i].cooldown = v; })} /></Field>
                  <Field label="重力"><NumberInput value={p.gravity ?? 0} onChange={(v) => patch((a) => { a.patterns![i].gravity = v; })} /></Field>
                  <Field label="颜色"><ColorInput value={p.color} onChange={(v) => patch((a) => { a.patterns![i].color = v; })} /></Field>
                </div>
                {(p.kind === "summon" || p.kind === "sporeRain") && (
                  <Field label="召唤物" className="mt-1.5">
                    <Select
                      value={p.summonActorId ?? ""}
                      onChange={(v) => patch((a) => { a.patterns![i].summonActorId = v || undefined; })}
                      options={summonOptions}
                    />
                  </Field>
                )}
              </div>
            ))}
            <button
              className="btn-ghost w-full py-1 text-[10px]"
              onClick={() => patch((a) => {
                if (!a.patterns) a.patterns = [];
                a.patterns.push({ kind: "spread", count: 4, speed: 340, damageScale: 1, spread: 0.2, radius: 7, color: "#f97316", cooldown: 1.8 });
              })}
            ><Plus size={11} /> 添加弹幕模式</button>
          </div>
        </Section>
      )}
      <div className="xl:col-span-2">
        <Section title="素材替换" desc="换掉敌人 / Boss 的立绘与动作不需要改代码，动画绑定见下方。" className="!p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <AssetField label="立绘 / 头像素材" value={actor.portraitId} onChange={(v) => patch((a) => { a.portraitId = v; })} />
          </div>
        </Section>
      </div>
    </>
  );
}

// 角色预览（动画/占位）
function ActorPreview({ actor }: { actor: ActorDef }) {
  const { data } = useGameStore();
  const [slot, setSlot] = useState<AnimSlot>("idle");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const timeRef = useRef(0);
  const actorRef = useRef(actor);
  actorRef.current = actor;
  const slotRef = useRef(slot);
  slotRef.current = slot;

  // 从项目重新打开时帧图可能尚未缓存，预加载后动画循环会自动显示
  useEffect(() => {
    const c = data?.clips.find((x) => x.id === actor.anims[slot]?.clipId);
    if (!c) return;
    void Promise.all(c.frames.map((f) => loadImage(f.imageId)));
  }, [actor.anims[slot]?.clipId, slot, data]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d")!;
    let raf = 0;
    let last = performance.now();
    const loop = (ts: number) => {
      const dt = Math.min(0.05, (ts - last) / 1000);
      last = ts;
      timeRef.current += dt;
      const W = canvas.width;
      const H = canvas.height;
      ctx.clearRect(0, 0, W, H);
      // 背景网格
      ctx.fillStyle = "#0c0e14";
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = "rgba(255,255,255,0.035)";
      for (let x = 0; x < W; x += 40) {
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
      }
      for (let y = 0; y < H; y += 40) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
      }
      const a = actorRef.current;
      const anchorX = W / 2;
      const anchorY = H * 0.82;
      const c = data?.clips.find((x) => x.id === a.anims[slotRef.current]?.clipId) ?? null;
      // 碰撞盒
      ctx.strokeStyle = "rgba(198,244,50,0.3)";
      ctx.setLineDash([4, 4]);
      ctx.strokeRect(anchorX - a.w / 2, anchorY - a.h, a.w, a.h);
      ctx.setLineDash([]);
      if (c && c.frames.length > 0) {
        const frame = sampleFrame(c, timeRef.current);
        const binding = a.anims[slotRef.current];
        if (frame) {
          drawClipFrame(ctx, c, frame, {
            anchorX, anchorY, facing: 1,
            scale: binding?.scale ?? 1,
            offsetX: binding?.offsetX ?? 0,
            offsetY: binding?.offsetY ?? 0,
          });
        }
      } else {
        drawPlaceholder(ctx, a, anchorX, anchorY, timeRef.current);
      }
      // 标注
      ctx.fillStyle = "rgba(226,232,240,0.45)";
      ctx.font = "11px JetBrains Mono, monospace";
      ctx.textAlign = "center";
      ctx.fillText(c ? `▶ ${c.name}` : "程序化占位 — 尚未绑定动画", W / 2, 22);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [data, actor]);

  return (
    <div className="relative min-h-0 flex-1 bg-ink-950/60">
      <canvas ref={canvasRef} width={1000} height={420} className="h-full w-full" />
      <div className="absolute left-3 top-2 flex items-center gap-2">
        <AssetThumb id={actor.portraitId} size={30} />
        <div>
          <div className="text-xs font-semibold">{actor.name}</div>
          <div className="font-mono text-[9px] text-fg-dim">{actor.kind} · {actor.w}×{actor.h} · {actor.hp} HP</div>
        </div>
      </div>
      <div className="absolute bottom-2 left-0 right-0 flex justify-center gap-1 overflow-x-auto px-2">
        {ANIM_SLOTS.map((s) => (
          <button
            key={s.key}
            onClick={() => setSlot(s.key)}
            className={`shrink-0 rounded px-2 py-1 text-[10px] transition ${
              slot === s.key ? "bg-accent text-ink-950" : actor.anims[s.key]?.clipId ? "bg-ink-800 text-accent" : "bg-ink-900 text-fg-dim hover:text-fg"
            }`}
          >
            {s.label}{actor.anims[s.key]?.clipId ? " ●" : ""}
          </button>
        ))}
      </div>
    </div>
  );
}

function sampleFrame(clip: AnimClip, time: number) {
  let total = 0;
  for (const f of clip.frames) total += f.duration > 0 ? f.duration : 1 / clip.fps;
  let t = clip.loop ? (total > 0 ? time % total : 0) : Math.min(time, total);
  let acc = 0;
  for (const f of clip.frames) {
    const d = f.duration > 0 ? f.duration : 1 / clip.fps;
    if (t < acc + d) return f;
    acc += d;
  }
  return clip.frames[clip.frames.length - 1];
}

function drawPlaceholder(ctx: CanvasRenderingContext2D, a: ActorDef, x: number, y: number, t: number) {
  const s = Math.min(2.2, 220 / Math.max(a.w, a.h));
  const w = a.w * s;
  const h = a.h * s;
  ctx.save();
  ctx.translate(x, y);
  const bob = Math.sin(t * 3) * 2;
  ctx.translate(0, bob);
  if (a.kind === "boss") {
    ctx.fillStyle = a.colors.dark;
    ctx.fillRect(-w / 2, -h * 0.35, w, h * 0.35);
    ctx.fillStyle = a.colors.body;
    ctx.fillRect(-w * 0.4, -h, w * 0.8, h * 0.7);
    ctx.fillStyle = a.colors.head;
    ctx.beginPath();
    ctx.arc(0, -h * 0.78, w * 0.18, 0, 6.3);
    ctx.fill();
    ctx.fillStyle = a.colors.accent;
    ctx.fillRect(-w * 0.15, -h * 0.55, w * 0.3, 5);
  } else {
    ctx.fillStyle = a.colors.dark;
    ctx.fillRect(-w * 0.32, -h * 0.35, w * 0.2, h * 0.35);
    ctx.fillRect(w * 0.12, -h * 0.35, w * 0.2, h * 0.35);
    ctx.fillStyle = a.colors.body;
    ctx.fillRect(-w * 0.4, -h * 0.85, w * 0.8, h * 0.52);
    ctx.fillStyle = a.colors.head;
    ctx.beginPath();
    ctx.arc(0, -h * 0.92, w * 0.3, 0, 6.3);
    ctx.fill();
    ctx.fillStyle = a.colors.accent;
    ctx.fillRect(-w * 0.16, -h * 0.6, w * 0.32, 3);
  }
  ctx.restore();
  ctx.fillStyle = "rgba(226,232,240,0.3)";
  ctx.font = "10px JetBrains Mono, monospace";
  ctx.textAlign = "center";
  ctx.fillText("PLACEHOLDER", x, y - h - 10);
}
