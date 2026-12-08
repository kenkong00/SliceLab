// 游戏工坊：总览 / 全局数值 / 武器 / 技能 / 遗物 / 场景主题 / UI 皮肤
import React, { useMemo, useState } from "react";
import { Plus, Trash2, Palette, SlidersHorizontal, Swords, Sparkles, Image as ImageIcon } from "lucide-react";
import { useGameStore } from "@/store/useGameStore";
import type { BiomeDef, MagicDef, RelicDef, RelicEffectType, WeaponDef } from "@/game/types";
import { uid } from "@/game/utils";
import { AssetField, ColorInput, Field, NumberInput, Section, Select, Stat, TextInput, Toggle, AssetThumb } from "./kit";

const SUBTABS = [
  { key: "settings", label: "全局设置", icon: <SlidersHorizontal size={13} /> },
  { key: "combat", label: "战斗数值", icon: <Swords size={13} /> },
  { key: "biomes", label: "场景主题", icon: <Palette size={13} /> },
  { key: "hud", label: "界面皮肤", icon: <ImageIcon size={13} /> },
] as const;

type SubTab = typeof SUBTABS[number]["key"];

const RELIC_EFFECTS: { value: RelicEffectType; label: string }[] = [
  { value: "multishot", label: "多重射击 +N" },
  { value: "vampiric", label: "吸血等级 +N" },
  { value: "triplejump", label: "额外跳跃 +N" },
  { value: "rapidfire", label: "射速提升（比例）" },
  { value: "critscope", label: "暴击率 +N" },
  { value: "arcanecore", label: "最大 MP +N" },
  { value: "explosive", label: "爆炸弹几率 +N" },
  { value: "dashbomb", label: "冲刺爆雷 +N" },
  { value: "titanplate", label: "最大 HP +N" },
  { value: "bladesize", label: "近战范围/伤害 +N" },
  { value: "frostbite", label: "霜冻附魔 +N" },
  { value: "supplydrop", label: "全武器解锁 +N" },
  { value: "maxhp", label: "最大生命 +N" },
  { value: "maxmp", label: "最大法力 +N" },
  { value: "damage", label: "全伤害 +N（比例）" },
  { value: "movespeed", label: "移动速度 +N（比例）" },
];

export default function GameOverview() {
  const { data, update } = useGameStore();
  const [sub, setSub] = useState<SubTab>("settings");
  if (!data) return null;

  const stats = [
    { label: "关卡", value: data.levels.length },
    { label: "角色 / 敌人", value: data.actors.length + 1 },
    { label: "动画剪辑", value: data.clips.length },
    { label: "武器", value: data.weapons.length },
    { label: "技能", value: data.magics.length },
    { label: "遗物", value: data.relics.length },
    { label: "场景主题", value: data.biomes.length },
  ];

  return (
    <div className="h-full overflow-auto p-4">
      <div className="mx-auto max-w-[1500px] space-y-4">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
          {stats.map((s) => <Stat key={s.label} label={s.label} value={s.value} accent={s.label === "动画剪辑"} />)}
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-ink-700 bg-ink-900 p-1">
          {SUBTABS.map((t) => (
            <button
              key={t.key}
              onClick={() => setSub(t.key)}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[11px] transition ${
                sub === t.key ? "bg-accent font-medium text-ink-950" : "text-fg-muted hover:bg-ink-800 hover:text-fg"
              }`}
            >
              {t.icon}{t.label}
            </button>
          ))}
        </div>

        {sub === "settings" && <SettingsPanel />}
        {sub === "combat" && <CombatPanel />}
        {sub === "biomes" && <BiomesPanel />}
        {sub === "hud" && <HudPanel />}
      </div>
    </div>
  );
}

function SettingsPanel() {
  const { data, update } = useGameStore();
  if (!data) return null;
  const s = data.settings;
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Section title="作品信息" desc="标题会显示在试玩和 HUD 上，可随时改。">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="游戏标题"><TextInput value={s.title} onChange={(v) => update((d) => { d.settings.title = v; })} /></Field>
          <Field label="副标题"><TextInput value={s.subtitle} onChange={(v) => update((d) => { d.settings.subtitle = v; })} /></Field>
          <Field label="通关文案"><TextInput value={s.victoryText} onChange={(v) => update((d) => { d.settings.victoryText = v; })} /></Field>
          <Field label="失败文案"><TextInput value={s.gameOverText} onChange={(v) => update((d) => { d.settings.gameOverText = v; })} /></Field>
          <Field label="逻辑分辨率宽"><NumberInput value={s.viewWidth} onChange={(v) => update((d) => { d.settings.viewWidth = v; })} /></Field>
          <Field label="逻辑分辨率高"><NumberInput value={s.viewHeight} onChange={(v) => update((d) => { d.settings.viewHeight = v; })} /></Field>
          <div className="sm:col-span-2">
            <Toggle checked={s.sound} onChange={(v) => update((d) => { d.settings.sound = v; })} label="启用 8-bit 合成音效" />
          </div>
        </div>
      </Section>

      <Section title="物理参数" desc="重力、加速度、跳跃缓冲、冲刺，直接决定手感。">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {([
            ["gravity", "重力", 10],
            ["maxFallSpeed", "最大下落", 10],
            ["moveAccelGround", "地面加速", 10],
            ["moveAccelAir", "空中加速", 10],
            ["coyoteTime", "土狼时间", 0.01],
            ["jumpBuffer", "跳跃缓冲", 0.01],
            ["ladderSpeed", "爬梯速度", 1],
            ["dashSpeed", "冲刺速度", 1],
            ["dashTime", "冲刺时长", 0.01],
          ] as const).map(([k, label, step]) => (
            <Field key={k} label={label}>
              <NumberInput
                value={(s.physics as any)[k]}
                step={step}
                onChange={(v) => update((d) => { (d.settings.physics as any)[k] = v; })}
              />
            </Field>
          ))}
        </div>
      </Section>

      <Section title="镜头与推进" desc="镜头前瞻、跟随平滑度、通关奖励与遗物三选一。">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Field label="镜头前瞻"><NumberInput value={s.camera.lookAhead} onChange={(v) => update((d) => { d.settings.camera.lookAhead = v; })} /></Field>
          <Field label="水平跟随"><NumberInput value={s.camera.lerpX} step={0.1} onChange={(v) => update((d) => { d.settings.camera.lerpX = v; })} /></Field>
          <Field label="垂直跟随"><NumberInput value={s.camera.lerpY} step={0.1} onChange={(v) => update((d) => { d.settings.camera.lerpY = v; })} /></Field>
          <Field label="上死区"><NumberInput value={s.camera.deadzoneTop} step={0.01} onChange={(v) => update((d) => { d.settings.camera.deadzoneTop = v; })} /></Field>
          <Field label="下死区"><NumberInput value={s.camera.deadzoneBottom} step={0.01} onChange={(v) => update((d) => { d.settings.camera.deadzoneBottom = v; })} /></Field>
          <Field label="每关遗物选项"><NumberInput value={s.progression.relicChoices} onChange={(v) => update((d) => { d.settings.progression.relicChoices = v; })} /></Field>
          <Field label="通关送血瓶"><NumberInput value={s.progression.freePotionPerStage} onChange={(v) => update((d) => { d.settings.progression.freePotionPerStage = v; })} /></Field>
          <Field label="下关恢复 HP"><NumberInput value={s.progression.nextStageHeal} onChange={(v) => update((d) => { d.settings.progression.nextStageHeal = v; })} /></Field>
          <Field label="Boss 奖励金币"><NumberInput value={s.progression.bossRewardGold} onChange={(v) => update((d) => { d.settings.progression.bossRewardGold = v; })} /></Field>
        </div>
      </Section>

      <Section title="玩家基础数值" desc="跳跃、冲刺、暴击、近战伤害等，改完立刻在试玩生效。">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Field label="生命 HP"><NumberInput value={data.player.hp} onChange={(v) => update((d) => { d.player.hp = v; })} /></Field>
          <Field label="法力 MP"><NumberInput value={data.player.maxMp ?? 120} onChange={(v) => update((d) => { d.player.maxMp = v; })} /></Field>
          <Field label="回蓝 / 秒"><NumberInput value={data.player.mpRegen ?? 11} onChange={(v) => update((d) => { d.player.mpRegen = v; })} /></Field>
          <Field label="移动速度"><NumberInput value={data.player.speed} onChange={(v) => update((d) => { d.player.speed = v; })} /></Field>
          <Field label="跳跃初速"><NumberInput value={data.player.jumpVel ?? -615} onChange={(v) => update((d) => { d.player.jumpVel = v; })} /></Field>
          <Field label="最大跳跃次数"><NumberInput value={data.player.maxJumps ?? 2} onChange={(v) => update((d) => { d.player.maxJumps = v; })} /></Field>
          <Field label="冲刺冷却"><NumberInput value={data.player.dashCooldown ?? 0.68} step={0.01} onChange={(v) => update((d) => { d.player.dashCooldown = v; })} /></Field>
          <Field label="初始血瓶"><NumberInput value={data.player.potions ?? 3} onChange={(v) => update((d) => { d.player.potions = v; })} /></Field>
          <Field label="血瓶上限"><NumberInput value={data.player.maxPotions ?? 5} onChange={(v) => update((d) => { d.player.maxPotions = v; })} /></Field>
          <Field label="暴击率"><NumberInput value={data.player.critChance ?? 0.14} step={0.01} onChange={(v) => update((d) => { d.player.critChance = v; })} /></Field>
          <Field label="暴击倍率"><NumberInput value={data.player.critMult ?? 1.55} step={0.01} onChange={(v) => update((d) => { d.player.critMult = v; })} /></Field>
          <Field label="近战范围"><NumberInput value={data.player.meleeRange ?? 68} onChange={(v) => update((d) => { d.player.meleeRange = v; })} /></Field>
          <Field label="近战三段伤害 1"><NumberInput value={data.player.meleeDamage?.[0] ?? 28} onChange={(v) => update((d) => { if (d.player.meleeDamage) d.player.meleeDamage[0] = v; })} /></Field>
          <Field label="近战三段伤害 2"><NumberInput value={data.player.meleeDamage?.[1] ?? 28} onChange={(v) => update((d) => { if (d.player.meleeDamage) d.player.meleeDamage[1] = v; })} /></Field>
          <Field label="近战三段伤害 3"><NumberInput value={data.player.meleeDamage?.[2] ?? 45} onChange={(v) => update((d) => { if (d.player.meleeDamage) d.player.meleeDamage[2] = v; })} /></Field>
        </div>
      </Section>
    </div>
  );
}

function CombatPanel() {
  const { data, update } = useGameStore();
  if (!data) return null;

  const patchWeapon = (id: string, recipe: (w: WeaponDef) => void) =>
    update((d) => { const w = d.weapons.find((x) => x.id === id); if (w) recipe(w); });
  const patchMagic = (id: string, recipe: (m: MagicDef) => void) =>
    update((d) => { const m = d.magics.find((x) => x.id === id); if (m) recipe(m); });
  const patchRelic = (id: string, recipe: (r: RelicDef) => void) =>
    update((d) => { const r = d.relics.find((x) => x.id === id); if (r) recipe(r); });

  return (
    <div className="space-y-4">
      <Section
        title="武器库"
        desc="射速 / 伤害 / 弹速 / 散射 / 弹丸数 / 穿透 / 爆炸 / 弹射，以及换弹量与无限弹药。"
        actions={<button className="btn-ghost px-2 py-1 text-[11px]" onClick={() => update((d) => {
          d.weapons.push({
            id: uid("weapon"), name: "新武器", icon: "✦", rate: 0.2, damage: 20, speed: 900,
            spread: 0.03, pellets: 1, color: "#38bdf8", infinite: true, maxAmmo: 999,
            recoil: 30, pierce: 0, blast: 0, bounce: 0,
          });
        })}><Plus size={12} /> 新增武器</button>}
      >
        <div className="grid gap-3 xl:grid-cols-2">
          {data.weapons.map((w) => (
            <div key={w.id} className="rounded-lg border border-ink-700 bg-ink-950/50 p-3">
              <div className="mb-2 flex items-center gap-2">
                <AssetThumb id={w.iconAssetId} size={32} />
                <input className="input w-28 py-1 text-xs" value={w.name} onChange={(e) => patchWeapon(w.id, (x) => { x.name = e.target.value; })} />
                <input className="input w-12 py-1 text-center text-xs" value={w.icon} onChange={(e) => patchWeapon(w.id, (x) => { x.icon = e.target.value; })} />
                <button className="ml-auto rounded p-1 text-fg-dim hover:bg-danger/10 hover:text-danger" onClick={() => update((d) => { d.weapons = d.weapons.filter((x) => x.id !== w.id); })}><Trash2 size={12} /></button>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <Field label="射速 cd"><NumberInput value={w.rate} step={0.01} onChange={(v) => patchWeapon(w.id, (x) => { x.rate = v; })} /></Field>
                <Field label="伤害"><NumberInput value={w.damage} onChange={(v) => patchWeapon(w.id, (x) => { x.damage = v; })} /></Field>
                <Field label="弹速"><NumberInput value={w.speed} step={10} onChange={(v) => patchWeapon(w.id, (x) => { x.speed = v; })} /></Field>
                <Field label="散射"><NumberInput value={w.spread} step={0.01} onChange={(v) => patchWeapon(w.id, (x) => { x.spread = v; })} /></Field>
                <Field label="弹丸数"><NumberInput value={w.pellets} onChange={(v) => patchWeapon(w.id, (x) => { x.pellets = v; })} /></Field>
                <Field label="穿透"><NumberInput value={w.pierce} onChange={(v) => patchWeapon(w.id, (x) => { x.pierce = v; })} /></Field>
                <Field label="爆炸半径"><NumberInput value={w.blast} onChange={(v) => patchWeapon(w.id, (x) => { x.blast = v; })} /></Field>
                <Field label="弹射次数"><NumberInput value={w.bounce} onChange={(v) => patchWeapon(w.id, (x) => { x.bounce = v; })} /></Field>
                <Field label="后坐力"><NumberInput value={w.recoil} onChange={(v) => patchWeapon(w.id, (x) => { x.recoil = v; })} /></Field>
                <Field label="备弹"><NumberInput value={w.maxAmmo} onChange={(v) => patchWeapon(w.id, (x) => { x.maxAmmo = v; })} /></Field>
                <Field label="弹色"><ColorInput value={w.color} onChange={(v) => patchWeapon(w.id, (x) => { x.color = v; })} /></Field>
                <div className="flex items-end gap-3 pb-1">
                  <Toggle checked={w.infinite} onChange={(v) => patchWeapon(w.id, (x) => { x.infinite = v; })} label="无限" />
                  <Toggle checked={!!w.homing} onChange={(v) => patchWeapon(w.id, (x) => { x.homing = v; })} label="追踪" />
                </div>
              </div>
              <div className="mt-2">
                <AssetField label="武器图标素材" value={w.iconAssetId} onChange={(id) => patchWeapon(w.id, (x) => { x.iconAssetId = id; })} />
              </div>
            </div>
          ))}
        </div>
      </Section>

      <Section
        title="技能 / 魔法"
        desc="每个技能都有 MP、冷却、伤害、范围、数量、吸血/护盾；kind 决定弹道形态。"
        actions={<button className="btn-ghost px-2 py-1 text-[11px]" onClick={() => update((d) => {
          d.magics.push({
            id: uid("magic"), key: String(d.magics.length + 1), name: "新技能", icon: "✦",
            mp: 20, cooldown: 3, color: "#38bdf8", kind: "fireball", damage: 50,
            radius: 120, count: 1, heal: 0, shield: 0,
          });
        })}><Plus size={12} /> 新增技能</button>}
      >
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {data.magics.map((m, idx) => (
            <div key={m.id} className="rounded-lg border border-ink-700 bg-ink-950/50 p-3">
              <div className="mb-2 flex items-center gap-2">
                <AssetThumb id={m.iconAssetId} size={28} />
                <input className="input w-24 py-1 text-xs" value={m.name} onChange={(e) => patchMagic(m.id, (x) => { x.name = e.target.value; })} />
                <span className="font-mono text-[10px] text-fg-dim">键 {idx + 1}</span>
                <button className="ml-auto rounded p-1 text-fg-dim hover:bg-danger/10 hover:text-danger" onClick={() => update((d) => { d.magics = d.magics.filter((x) => x.id !== m.id); })}><Trash2 size={12} /></button>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <Field label="MP"><NumberInput value={m.mp} onChange={(v) => patchMagic(m.id, (x) => { x.mp = v; })} /></Field>
                <Field label="冷却"><NumberInput value={m.cooldown} step={0.1} onChange={(v) => patchMagic(m.id, (x) => { x.cooldown = v; })} /></Field>
                <Field label="伤害"><NumberInput value={m.damage} onChange={(v) => patchMagic(m.id, (x) => { x.damage = v; })} /></Field>
                <Field label="范围"><NumberInput value={m.radius} onChange={(v) => patchMagic(m.id, (x) => { x.radius = v; })} /></Field>
                <Field label="数量"><NumberInput value={m.count} onChange={(v) => patchMagic(m.id, (x) => { x.count = v; })} /></Field>
                <Field label="形态">
                  <Select
                    value={m.kind}
                    onChange={(v) => patchMagic(m.id, (x) => { x.kind = v as MagicDef["kind"]; })}
                    options={[
                      { value: "fireball", label: "火球爆炸" }, { value: "lightning", label: "连锁闪电" },
                      { value: "frost", label: "冰环冻结" }, { value: "homing", label: "追踪齐射" },
                      { value: "vampire", label: "吸血链" }, { value: "aegis", label: "护盾" },
                      { value: "meteor", label: "流星雨" },
                    ]}
                  />
                </Field>
                <Field label="治疗"><NumberInput value={m.heal} onChange={(v) => patchMagic(m.id, (x) => { x.heal = v; })} /></Field>
                <Field label="护盾"><NumberInput value={m.shield} onChange={(v) => patchMagic(m.id, (x) => { x.shield = v; })} /></Field>
                <Field label="颜色"><ColorInput value={m.color} onChange={(v) => patchMagic(m.id, (x) => { x.color = v; })} /></Field>
              </div>
              <div className="mt-2"><AssetField label="技能图标" value={m.iconAssetId} onChange={(id) => patchMagic(m.id, (x) => { x.iconAssetId = id; })} /></div>
            </div>
          ))}
        </div>
      </Section>

      <Section title="遗物池" desc="通关后三选一的强化。效果类型可叠加，数值决定强度。">
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {data.relics.map((r) => (
            <div key={r.id} className="rounded-lg border border-ink-700 bg-ink-950/50 p-3">
              <div className="mb-2 flex items-center gap-2">
                <AssetThumb id={r.iconAssetId} size={28} />
                <input className="input w-24 py-1 text-xs" value={r.name} onChange={(e) => patchRelic(r.id, (x) => { x.name = e.target.value; })} />
                <input className="input w-10 py-1 text-center text-xs" value={r.icon} onChange={(e) => patchRelic(r.id, (x) => { x.icon = e.target.value; })} />
                <Select
                  className="w-20"
                  value={r.rarity}
                  onChange={(v) => patchRelic(r.id, (x) => { x.rarity = v as RelicDef["rarity"]; })}
                  options={[{ value: "common", label: "普通" }, { value: "rare", label: "稀有" }, { value: "epic", label: "史诗" }]}
                />
                <button className="ml-auto rounded p-1 text-fg-dim hover:bg-danger/10 hover:text-danger" onClick={() => update((d) => { d.relics = d.relics.filter((x) => x.id !== r.id); })}><Trash2 size={12} /></button>
              </div>
              <textarea
                className="input mb-2 h-10 w-full resize-none text-[11px]"
                value={r.desc}
                onChange={(e) => patchRelic(r.id, (x) => { x.desc = e.target.value; })}
              />
              <div className="space-y-1.5">
                {r.effects.map((eff, i) => (
                  <div key={i} className="flex items-center gap-1.5">
                    <Select
                      value={eff.type}
                      onChange={(v) => patchRelic(r.id, (x) => { x.effects[i].type = v as RelicEffectType; })}
                      options={RELIC_EFFECTS}
                    />
                    <NumberInput
                      className="w-20 shrink-0"
                      value={eff.value}
                      step={0.05}
                      onChange={(v) => patchRelic(r.id, (x) => { x.effects[i].value = v; })}
                    />
                    <button className="shrink-0 p-1 text-fg-dim hover:text-danger" onClick={() => patchRelic(r.id, (x) => { x.effects.splice(i, 1); })}><Trash2 size={11} /></button>
                  </div>
                ))}
              </div>
              <button
                className="mt-1.5 text-[10px] text-accent/80 hover:text-accent"
                onClick={() => patchRelic(r.id, (x) => { x.effects.push({ type: "damage", value: 0.1 }); })}
              >+ 添加效果</button>
              <div className="mt-2"><AssetField label="遗物图标" value={r.iconAssetId} onChange={(id) => patchRelic(r.id, (x) => { x.iconAssetId = id; })} /></div>
            </div>
          ))}
        </div>
        <button className="btn-ghost mt-3 px-2 py-1 text-[11px]" onClick={() => update((d) => {
          d.relics.push({ id: uid("relic"), name: "新遗物", icon: "✦", rarity: "common", desc: "描述", effects: [{ type: "damage", value: 0.1 }] });
        })}><Plus size={12} /> 新增遗物</button>
      </Section>
    </div>
  );
}

function BiomesPanel() {
  const { data, update } = useGameStore();
  if (!data) return null;
  const patch = (id: string, recipe: (b: BiomeDef) => void) =>
    update((d) => { const b = d.biomes.find((x) => x.id === id); if (b) recipe(b); });
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      {data.biomes.map((b) => (
        <Section key={b.id} title={b.name} desc={`主题 id：${b.id}`} actions={
          <span className="h-6 w-16 rounded border border-ink-600" style={{ background: `linear-gradient(180deg, ${b.skyTop}, ${b.skyMid}, ${b.skyBot})` }} />
        }>
          <div className="grid grid-cols-2 gap-3">
            <Field label="主题名称"><TextInput value={b.name} onChange={(v) => patch(b.id, (x) => { x.name = v; })} /></Field>
            <Field label="天气粒子">
              <Select value={b.weather} onChange={(v) => patch(b.id, (x) => { x.weather = v as BiomeDef["weather"]; })} options={[
                { value: "embers", label: "余烬" }, { value: "sparks", label: "火星" },
                { value: "snow", label: "飘雪" }, { value: "rain", label: "酸雨" },
                { value: "spores", label: "孢子" }, { value: "runes", label: "符文" },
              ]} />
            </Field>
            <Field label="天空顶"><ColorInput value={b.skyTop} onChange={(v) => patch(b.id, (x) => { x.skyTop = v; })} /></Field>
            <Field label="天空中"><ColorInput value={b.skyMid} onChange={(v) => patch(b.id, (x) => { x.skyMid = v; })} /></Field>
            <Field label="天空底"><ColorInput value={b.skyBot} onChange={(v) => patch(b.id, (x) => { x.skyBot = v; })} /></Field>
            <Field label="地形主色"><ColorInput value={b.tileFill} onChange={(v) => patch(b.id, (x) => { x.tileFill = v; })} /></Field>
            <Field label="地形顶边"><ColorInput value={b.tileTop} onChange={(v) => patch(b.id, (x) => { x.tileTop = v; })} /></Field>
            <Field label="强调色"><ColorInput value={b.accent} onChange={(v) => patch(b.id, (x) => { x.accent = v; })} /></Field>
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <AssetField label="整张天空背景" value={b.bgImageId} onChange={(id) => patch(b.id, (x) => { x.bgImageId = id; })} />
            <AssetField label="地形贴图" value={b.tileImageId} onChange={(id) => patch(b.id, (x) => { x.tileImageId = id; })} />
            <AssetField label="远景视差图" value={b.parallaxFarId} onChange={(id) => patch(b.id, (x) => { x.parallaxFarId = id; })} />
            <AssetField label="中景视差图" value={b.parallaxMidId} onChange={(id) => patch(b.id, (x) => { x.parallaxMidId = id; })} />
            <AssetField label="近景视差图" value={b.parallaxNearId} onChange={(id) => patch(b.id, (x) => { x.parallaxNearId = id; })} />
            <AssetField label="单向平台贴图" value={b.platformImageId} onChange={(id) => patch(b.id, (x) => { x.platformImageId = id; })} />
          </div>
        </Section>
      ))}
    </div>
  );
}

function HudPanel() {
  const { data, update } = useGameStore();
  if (!data) return null;
  const h = data.settings.hud;
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Section title="HUD 配色" desc="生命 / 法力 / 护罩 / 强调色 / 文字，全部实时作用到试玩界面。">
        <div className="grid grid-cols-2 gap-3">
          <Field label="强调色"><ColorInput value={h.accent} onChange={(v) => update((d) => { d.settings.hud.accent = v; })} /></Field>
          <Field label="生命色"><ColorInput value={h.hpColor} onChange={(v) => update((d) => { d.settings.hud.hpColor = v; })} /></Field>
          <Field label="法力色"><ColorInput value={h.mpColor} onChange={(v) => update((d) => { d.settings.hud.mpColor = v; })} /></Field>
          <Field label="护罩色"><ColorInput value={h.shieldColor} onChange={(v) => update((d) => { d.settings.hud.shieldColor = v; })} /></Field>
          <Field label="面板底色"><ColorInput value={h.panelColor} onChange={(v) => update((d) => { d.settings.hud.panelColor = v; })} /></Field>
          <Field label="文字色"><ColorInput value={h.textColor} onChange={(v) => update((d) => { d.settings.hud.textColor = v; })} /></Field>
        </div>
        <div className="mt-3">
          <Field label="字体族"><TextInput value={h.font} onChange={(v) => update((d) => { d.settings.hud.font = v; })} /></Field>
        </div>
      </Section>

      <Section title="界面素材皮肤" desc="用素材库图片替换 HUD 面板底图与标题 Logo；支持 9-slice 观感拉伸。">
        <div className="grid gap-3 sm:grid-cols-2">
          <AssetField label="HUD 面板底图" value={h.panelImageId} onChange={(id) => update((d) => { d.settings.hud.panelImageId = id; })} />
          <AssetField label="标题 Logo" value={h.logoImageId} onChange={(id) => update((d) => { d.settings.hud.logoImageId = id; })} />
        </div>
        <div className="mt-4 rounded-lg border border-ink-700 bg-ink-950/60 p-4">
          <div className="mb-2 text-[10px] uppercase tracking-[0.14em] text-fg-dim">预览</div>
          <div className="flex items-center gap-4">
            <div className="flex h-16 w-52 items-center gap-2 rounded-lg border border-white/10 p-2" style={{ background: h.panelImageId ? undefined : h.panelColor }}>
              {h.panelImageId && <img src={`/api/images/${h.panelImageId}/thumbnail`} className="absolute h-16 w-52 rounded-lg object-cover opacity-40" alt="" />}
              <div className="relative flex-1 space-y-1.5">
                <div className="h-2 rounded-full bg-black/50"><div className="h-2 w-2/3 rounded-full" style={{ background: h.hpColor }} /></div>
                <div className="h-1.5 rounded-full bg-black/50"><div className="h-1.5 w-1/2 rounded-full" style={{ background: h.mpColor }} /></div>
                <div className="h-1 rounded-full bg-black/50"><div className="h-1 w-1/4 rounded-full" style={{ background: h.shieldColor }} /></div>
              </div>
              <span className="relative text-xs font-semibold" style={{ color: h.textColor }}>HUD</span>
            </div>
            {h.logoImageId && <img src={`/api/images/${h.logoImageId}/thumbnail`} className="h-10 object-contain" alt="" />}
          </div>
        </div>
      </Section>
    </div>
  );
}
