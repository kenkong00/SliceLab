// ============================================================
// 游戏工坊：默认项目（从参考 HTML《铁血奥术：合金突击》完整移植）
// 6 个战区 / 6 种 Boss / 6 种敌人 / 5 把武器 / 7 个技能 / 12 件遗物
// 关卡由原版 generateStage 算法生成，生成后即可在关卡编辑器里任意修改。
// ============================================================
import type {
  ActorDef,
  AnimBinding,
  AnimMap,
  BiomeDef,
  BossPattern,
  GameProjectData,
  LevelDef,
  MagicDef,
  PlatformEntity,
  RelicDef,
  TrapEntity,
  WeaponDef,
} from "./types";

// ---------------- 工具 ----------------
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function emptyAnims(): AnimMap {
  return {};
}

function bind(): AnimBinding {
  return { clipId: null, offsetX: 0, offsetY: 0, scale: 1 };
}

export function emptyAnimMap(): AnimMap {
  return {
    idle: bind(),
    run: bind(),
    jump: bind(),
    fall: bind(),
    dash: bind(),
    shoot: bind(),
    melee: bind(),
    guard: bind(),
    cast: bind(),
    hurt: bind(),
    death: bind(),
    ladder: bind(),
    crouch: bind(),
  };
}

// ---------------- 武器 ----------------
export const DEFAULT_WEAPONS: WeaponDef[] = [
  {
    id: "rifle", name: "突击步枪", icon: "🔫", rate: 0.125, damage: 18, speed: 920,
    spread: 0.035, pellets: 1, color: "#fde047", infinite: true, maxAmmo: 999,
    recoil: 30, pierce: 0, blast: 0, bounce: 0,
  },
  {
    id: "shotgun", name: "重型霰弹", icon: "💥", rate: 0.52, damage: 14, speed: 780,
    spread: 0.22, pellets: 6, color: "#fb923c", infinite: false, maxAmmo: 40,
    recoil: 130, pierce: 0, blast: 0, bounce: 0,
  },
  {
    id: "railgun", name: "电磁轨炮", icon: "⚡", rate: 0.68, damage: 64, speed: 1550,
    spread: 0, pellets: 1, color: "#38bdf8", infinite: false, maxAmmo: 26,
    recoil: 150, pierce: 6, blast: 0, bounce: 0,
  },
  {
    id: "rocket", name: "追踪火箭", icon: "🚀", rate: 0.78, damage: 74, speed: 580,
    spread: 0.02, pellets: 1, color: "#f87171", infinite: false, maxAmmo: 18,
    recoil: 160, pierce: 0, blast: 96, bounce: 0, homing: true,
  },
  {
    id: "plasma", name: "等离子冲锋", icon: "🔮", rate: 0.08, damage: 14, speed: 860,
    spread: 0.07, pellets: 1, color: "#c084fc", infinite: false, maxAmmo: 120,
    recoil: 20, pierce: 0, blast: 0, bounce: 1,
  },
];

// ---------------- 技能 ----------------
export const DEFAULT_MAGICS: MagicDef[] = [
  { id: "fireball", key: "1", name: "烈焰火球", icon: "🔥", mp: 20, cooldown: 2.0, color: "#f97316", kind: "fireball", damage: 68, radius: 115, count: 1, heal: 0, shield: 0 },
  { id: "lightning", key: "2", name: "雷霆连锁", icon: "⚡", mp: 24, cooldown: 3.0, color: "#38bdf8", kind: "lightning", damage: 56, radius: 460, count: 5, heal: 0, shield: 0 },
  { id: "frost", key: "3", name: "极寒冰冻", icon: "❄️", mp: 24, cooldown: 3.6, color: "#67e8f9", kind: "frost", damage: 48, radius: 250, count: 1, heal: 0, shield: 0 },
  { id: "homing", key: "4", name: "追踪魔弹", icon: "🎯", mp: 26, cooldown: 3.2, color: "#38bdf8", kind: "homing", damage: 32, radius: 42, count: 6, heal: 0, shield: 0 },
  { id: "vampire", key: "5", name: "血契吸血", icon: "🩸", mp: 28, cooldown: 5.5, color: "#f43f5e", kind: "vampire", damage: 46, radius: 420, count: 5, heal: 16, shield: 0 },
  { id: "aegis", key: "6", name: "圣盾护罩", icon: "🛡️", mp: 30, cooldown: 6.5, color: "#c084fc", kind: "aegis", damage: 0, radius: 165, count: 1, heal: 0, shield: 60 },
  { id: "meteor", key: "7", name: "末日天罚", icon: "☄️", mp: 48, cooldown: 8.5, color: "#facc15", kind: "meteor", damage: 88, radius: 130, count: 9, heal: 0, shield: 0 },
];

// ---------------- 遗物 ----------------
export const DEFAULT_RELICS: RelicDef[] = [
  { id: "multishot", name: "双联枪管", icon: "🔫", rarity: "epic", desc: "所有远程武器额外发射 +1 颗弹丸（伤害 88%）", effects: [{ type: "multishot", value: 1 }] },
  { id: "vampiric", name: "嗜血光刃", icon: "🩸", rarity: "rare", desc: "近战击杀恢复 10 HP，远程暴击恢复 4 HP", effects: [{ type: "vampiric", value: 1 }] },
  { id: "triplejump", name: "反重力推进器", icon: "🪽", rarity: "epic", desc: "最大跳跃次数 +1，移速 +10%", effects: [{ type: "triplejump", value: 1 }, { type: "movespeed", value: 0.1 }] },
  { id: "rapidfire", name: "超频扳机", icon: "⚙️", rarity: "common", desc: "全武器射速与近战攻速提升 22%", effects: [{ type: "rapidfire", value: 0.22 }] },
  { id: "critscope", name: "鹰眼瞄准镜", icon: "🎯", rarity: "common", desc: "暴击率 +20%，暴击伤害提升至 185%", effects: [{ type: "critscope", value: 0.2 }] },
  { id: "arcanecore", name: "奥术涌泉", icon: "💎", rarity: "rare", desc: "最大 MP +45，回蓝速度翻倍，技能伤害 +30%", effects: [{ type: "arcanecore", value: 45 }] },
  { id: "explosive", name: "高爆弹头", icon: "💣", rarity: "epic", desc: "所有子弹命中时 38% 几率触发范围爆破（+24 伤）", effects: [{ type: "explosive", value: 1 }] },
  { id: "dashbomb", name: "残影爆雷", icon: "💨", rarity: "rare", desc: "闪避冷却缩短 30%，并在起点留下一颗追踪奥术雷", effects: [{ type: "dashbomb", value: 1 }] },
  { id: "titanplate", name: "泰坦装甲", icon: "🛡️", rarity: "common", desc: "最大 HP +45，立即获得 50 护罩与 2 瓶血瓶", effects: [{ type: "titanplate", value: 45 }] },
  { id: "bladesize", name: "斩舰光刃", icon: "⚔️", rarity: "rare", desc: "近战范围 +35%，伤害 +40%，弹反威力翻倍", effects: [{ type: "bladesize", value: 0.4 }] },
  { id: "frostbite", name: "寒霜附魔", icon: "❄️", rarity: "common", desc: "远程攻击附加减速，对冰冻/减速敌人伤害 +30%", effects: [{ type: "frostbite", value: 1 }] },
  { id: "supplydrop", name: "军火大亨", icon: "📦", rarity: "common", desc: "解锁全部 5 种武器并补满弹药，全伤害 +18%", effects: [{ type: "supplydrop", value: 0.18 }] },
];

// ---------------- 战区 ----------------
export const DEFAULT_BIOMES: BiomeDef[] = [
  {
    id: "ruins", name: "废墟前线", weather: "embers",
    skyTop: "#1a1026", skyMid: "#4c1d3d", skyBot: "#b45309",
    farColor: "#2a162b", midColor: "#1f1726", nearColor: "#16111c",
    tileFill: "#475569", tileTop: "#94a3b8", tileDark: "#1e293b",
    oneWayColor: "#b45309", accent: "#f59e0b", particle: "#fb923c",
  },
  {
    id: "lava", name: "熔岩矿坑", weather: "sparks",
    skyTop: "#160707", skyMid: "#450a0a", skyBot: "#c2410c",
    farColor: "#290d0d", midColor: "#1c0f10", nearColor: "#140a0a",
    tileFill: "#3f2e2b", tileTop: "#f97316", tileDark: "#1c1413",
    oneWayColor: "#9a3412", accent: "#fb923c", particle: "#facc15",
  },
  {
    id: "frost", name: "冰霜极地站", weather: "snow",
    skyTop: "#061529", skyMid: "#0f2c4c", skyBot: "#38bdf8",
    farColor: "#0c223b", midColor: "#122f4f", nearColor: "#0b1e33",
    tileFill: "#334e68", tileTop: "#bae6fd", tileDark: "#102a43",
    oneWayColor: "#0284c7", accent: "#7dd3fc", particle: "#e0f2fe",
  },
  {
    id: "cyber", name: "赛博空中要塞", weather: "rain",
    skyTop: "#050816", skyMid: "#0f172a", skyBot: "#164e63",
    farColor: "#0b132b", midColor: "#111d3a", nearColor: "#0a1226",
    tileFill: "#1e293b", tileTop: "#22d3ee", tileDark: "#0f172a",
    oneWayColor: "#0284c7", accent: "#22d3ee", particle: "#38bdf8",
  },
  {
    id: "swamp", name: "幽暗剧毒沼泽", weather: "spores",
    skyTop: "#07140d", skyMid: "#123322", skyBot: "#365314",
    farColor: "#0d261a", midColor: "#132e20", nearColor: "#0b1f15",
    tileFill: "#2f3e34", tileTop: "#84cc16", tileDark: "#18241c",
    oneWayColor: "#4d7c0f", accent: "#a3e635", particle: "#bef264",
  },
  {
    id: "arcane", name: "奥术神殿遗迹", weather: "runes",
    skyTop: "#0b071c", skyMid: "#241447", skyBot: "#4c1d95",
    farColor: "#180f33", midColor: "#211542", nearColor: "#140c29",
    tileFill: "#334155", tileTop: "#c084fc", tileDark: "#1e1b4b",
    oneWayColor: "#6d28d9", accent: "#e879f9", particle: "#d8b4fe",
  },
];

// ---------------- 角色 ----------------
function baseActor(p: Partial<ActorDef> & Pick<ActorDef, "id" | "name" | "kind" | "w" | "h">): ActorDef {
  const colors = p.colors ?? { body: "#334155", head: "#fcd34d", accent: "#38bdf8", dark: "#0f172a" };
  return {
    hp: 40, speed: 100, damage: 10, score: 100, gold: 10,
    ai: "chaser", aggroRange: 820, attackRange: 60, attackCooldown: 1.2,
    projectileSpeed: 350, projectileRadius: 5, projectileColor: "#f87171", projectileLife: 2.4,
    anims: emptyAnims(),
    ...p,
    colors,
  };
}

export function createDefaultPlayer(): ActorDef {
  return baseActor({
    id: "player", name: "突击兵", kind: "player", w: 28, h: 46,
    hp: 150, speed: 320, damage: 28, score: 0, gold: 0,
    maxMp: 120, mpRegen: 11, maxJumps: 2, jumpVel: -615,
    dashCooldown: 0.68, potions: 3, maxPotions: 5,
    critChance: 0.14, critMult: 1.55, meleeRange: 68,
    meleeDamage: [28, 28, 45], meleeCooldown: 0.26, invulnTime: 1.15,
    colors: { body: "#334155", head: "#fcd34d", accent: "#38bdf8", dark: "#0f172a" },
    anims: emptyAnimMap(),
  });
}

export function createDefaultActors(): ActorDef[] {
  return [
    baseActor({
      id: "enemy-rusher", name: "狂暴突击兵", kind: "enemy", w: 30, h: 46,
      hp: 44, speed: 175, damage: 11, score: 110, gold: 14, ai: "rusher",
      attackRange: 54, attackCooldown: 1.25,
      colors: { body: "#b91c1c", head: "#1e293b", accent: "#facc15", dark: "#0f172a" },
    }),
    baseActor({
      id: "enemy-rifle", name: "步枪哨兵", kind: "enemy", w: 30, h: 46,
      hp: 38, speed: 90, damage: 9, score: 130, gold: 16, ai: "rifle",
      attackRange: 520, attackCooldown: 1.85, projectileSpeed: 355, burst: 3,
      colors: { body: "#15803d", head: "#1e293b", accent: "#facc15", dark: "#0f172a" },
    }),
    baseActor({
      id: "enemy-shield", name: "重盾卫士", kind: "enemy", w: 36, h: 48,
      hp: 76, speed: 75, damage: 13, score: 180, gold: 22, ai: "shield",
      shielded: true, attackRange: 52, attackCooldown: 1.35,
      colors: { body: "#4338ca", head: "#1e293b", accent: "#38bdf8", dark: "#0f172a" },
    }),
    baseActor({
      id: "enemy-grenadier", name: "榴弹掷手", kind: "enemy", w: 32, h: 46,
      hp: 46, speed: 80, damage: 14, score: 160, gold: 20, ai: "grenadier",
      attackRange: 500, attackCooldown: 2.3, projectileSpeed: 340,
      projectileColor: "#fb923c", projectileGravity: 880, projectileLife: 1.6,
      colors: { body: "#c2410c", head: "#1e293b", accent: "#facc15", dark: "#0f172a" },
    }),
    baseActor({
      id: "enemy-drone", name: "猎杀无人机", kind: "enemy", w: 38, h: 28,
      hp: 42, speed: 120, damage: 9, score: 150, gold: 18, ai: "drone",
      flying: true, attackRange: 520, attackCooldown: 1.7, projectileSpeed: 330,
      projectileColor: "#38bdf8",
      colors: { body: "#334155", head: "#ef4444", accent: "#38bdf8", dark: "#0f172a" },
    }),
    baseActor({
      id: "enemy-turret", name: "自动炮塔", kind: "enemy", w: 40, h: 36,
      hp: 62, speed: 0, damage: 10, score: 160, gold: 18, ai: "turret",
      stationary: true, attackRange: 540, attackCooldown: 1.25, projectileSpeed: 390,
      projectileColor: "#facc15",
      colors: { body: "#475569", head: "#ef4444", accent: "#f59e0b", dark: "#0f172a" },
    }),
    // ---------------- Boss ----------------
    baseActor({
      id: "boss-tank", name: "铁甲战车 MK-IV", kind: "boss", w: 128, h: 84,
      hp: 520, damage: 13, score: 1200, gold: 170, bossType: "tank",
      aggroRange: 2000, attackCooldown: 1.9, phase2At: 0.5,
      patterns: [
        { kind: "spread", count: 4, countPhase2: 6, speed: 340, damageScale: 1, spread: 0.22, radius: 7, color: "#f97316", cooldown: 1.9 },
        { kind: "lob", count: 3, countPhase2: 4, speed: 380, damageScale: 1, spread: 0, radius: 8, color: "#ef4444", cooldown: 2.15, gravity: 860 },
        { kind: "ring", count: 7, countPhase2: 10, speed: 280, damageScale: 1, spread: 0, radius: 6, color: "#c084fc", cooldown: 2.1 },
      ],
      colors: { body: "#475569", head: "#b91c1c", accent: "#facc15", dark: "#1e293b" },
    }),
    baseActor({
      id: "boss-golem", name: "熔炉巨像·赫菲斯", kind: "boss", w: 88, h: 104,
      hp: 520, damage: 13, score: 2400, gold: 210, bossType: "golem",
      aggroRange: 2000, attackCooldown: 1.9, phase2At: 0.5,
      patterns: [
        { kind: "spread", count: 4, countPhase2: 6, speed: 340, damageScale: 1, spread: 0.22, radius: 7, color: "#f97316", cooldown: 1.9 },
        { kind: "lob", count: 3, countPhase2: 4, speed: 380, damageScale: 1, spread: 0, radius: 8, color: "#ef4444", cooldown: 2.15, gravity: 860 },
        { kind: "ring", count: 7, countPhase2: 10, speed: 280, damageScale: 1, spread: 0, radius: 6, color: "#c084fc", cooldown: 2.1 },
      ],
      colors: { body: "#7c2d12", head: "#f97316", accent: "#fde047", dark: "#1c1917" },
    }),
    baseActor({
      id: "boss-scorpion", name: "寒霜机械蝎·冰魄", kind: "boss", w: 116, h: 82,
      hp: 520, damage: 13, score: 3600, gold: 250, bossType: "scorpion",
      aggroRange: 2000, attackCooldown: 1.85, phase2At: 0.5,
      patterns: [
        { kind: "frostVolley", count: 5, countPhase2: 7, speed: 360, damageScale: 1, spread: 0.16, radius: 6, color: "#7dd3fc", cooldown: 1.85 },
        { kind: "lob", count: 3, countPhase2: 4, speed: 380, damageScale: 1, spread: 0, radius: 8, color: "#ef4444", cooldown: 2.15, gravity: 860 },
        { kind: "ring", count: 7, countPhase2: 10, speed: 280, damageScale: 1, spread: 0, radius: 6, color: "#c084fc", cooldown: 2.1 },
      ],
      colors: { body: "#0369a1", head: "#bae6fd", accent: "#38bdf8", dark: "#082f49" },
    }),
    baseActor({
      id: "boss-dreadnought", name: "苍穹母舰·天穹号", kind: "boss", w: 136, h: 76,
      hp: 520, damage: 13, score: 4800, gold: 290, bossType: "dreadnought",
      flying: true, aggroRange: 2000, attackCooldown: 1.9, phase2At: 0.5,
      patterns: [
        { kind: "spread", count: 4, countPhase2: 6, speed: 340, damageScale: 1, spread: 0.22, radius: 7, color: "#f97316", cooldown: 1.9 },
        { kind: "lob", count: 3, countPhase2: 4, speed: 380, damageScale: 1, spread: 0, radius: 8, color: "#ef4444", cooldown: 2.15, gravity: 860 },
        { kind: "ring", count: 7, countPhase2: 10, speed: 280, damageScale: 1, spread: 0, radius: 6, color: "#c084fc", cooldown: 2.1 },
      ],
      colors: { body: "#1e293b", head: "#22d3ee", accent: "#ef4444", dark: "#0f172a" },
    }),
    baseActor({
      id: "boss-behemoth", name: "剧毒母巢·畸变体", kind: "boss", w: 112, h: 98,
      hp: 520, damage: 13, score: 6000, gold: 330, bossType: "behemoth",
      aggroRange: 2000, attackCooldown: 2.2, phase2At: 0.5,
      patterns: [
        { kind: "spread", count: 4, countPhase2: 6, speed: 340, damageScale: 1, spread: 0.22, radius: 7, color: "#a3e635", cooldown: 1.9 },
        { kind: "sporeRain", count: 5, countPhase2: 7, speed: 300, damageScale: 1, spread: 0, radius: 8, color: "#a3e635", cooldown: 2.2, gravity: 840, summonActorId: "enemy-drone" },
        { kind: "lob", count: 3, countPhase2: 4, speed: 380, damageScale: 1, spread: 0, radius: 8, color: "#ef4444", cooldown: 2.15, gravity: 860 },
      ],
      colors: { body: "#3f6212", head: "#a3e635", accent: "#facc15", dark: "#1a2e05" },
    }),
    baseActor({
      id: "boss-warden", name: "奥术裁决者·阿卡纳", kind: "boss", w: 88, h: 104,
      hp: 520, damage: 13, score: 7200, gold: 370, bossType: "warden",
      flying: true, aggroRange: 2000, attackCooldown: 1.95, phase2At: 0.5,
      patterns: [
        { kind: "spread", count: 4, countPhase2: 6, speed: 340, damageScale: 1, spread: 0.22, radius: 7, color: "#f97316", cooldown: 1.9 },
        { kind: "lob", count: 3, countPhase2: 4, speed: 380, damageScale: 1, spread: 0, radius: 8, color: "#ef4444", cooldown: 2.15, gravity: 860 },
        { kind: "ring", count: 7, countPhase2: 10, speed: 280, damageScale: 1, spread: 0, radius: 6, color: "#e879f9", cooldown: 2.1 },
      ],
      colors: { body: "#4c1d95", head: "#e879f9", accent: "#fde047", dark: "#1e1b4b" },
    }),
  ];
}

// ---------------- 设置 ----------------
export const DEFAULT_SETTINGS: GameProjectData["settings"] = {
  title: "铁血奥术：合金突击",
  subtitle: "横版动作肉鸽闯关 · 关卡编辑器版",
  viewWidth: 1280,
  viewHeight: 720,
  physics: {
    gravity: 1520, maxFallSpeed: 920, moveAccelGround: 2600, moveAccelAir: 1700,
    coyoteTime: 0.11, jumpBuffer: 0.12, ladderSpeed: 215, dashSpeed: 680, dashTime: 0.19,
  },
  camera: { lookAhead: 42, lerpX: 4.5, lerpY: 3.5, deadzoneTop: 0.24, deadzoneBottom: 0.72 },
  hud: {
    accent: "#f59e0b", hpColor: "#ef4444", mpColor: "#38bdf8", shieldColor: "#a855f7",
    panelColor: "rgba(15, 20, 30, 0.88)", textColor: "#f1f5f9",
    panelImageId: null, logoImageId: null, font: "Inter Tight, Microsoft YaHei, sans-serif",
  },
  progression: { campaignStages: 6, relicChoices: 3, freePotionPerStage: 1, nextStageHeal: 40, bossRewardGold: 130 },
  sound: true,
  victoryText: "🏆 6 大主线战区全破！",
  gameOverText: "作战失败",
};

// ---------------- 关卡生成（原版算法移植） ----------------
export function generateDefaultLevels(actors: ActorDef[]): LevelDef[] {
  const levels: LevelDef[] = [];
  let counter = 0;
  const uid = (p: string) => `${p}-${++counter}`;

  for (let stageNum = 1; stageNum <= 6; stageNum++) {
    const rng = mulberry32(0x51ce + stageNum * 977);
    const rand = (a: number, b: number) => a + rng() * (b - a);
    const randInt = (a: number, b: number) => Math.floor(rand(a, b + 1));
    const biome = DEFAULT_BIOMES[(stageNum - 1) % 6];
    const groundY = 580;
    const platforms: PlatformEntity[] = [];
    const ladders: LevelDef["ladders"] = [];
    const traps: TrapEntity[] = [];
    const crates: LevelDef["crates"] = [];
    const enemies: LevelDef["enemies"] = [];
    const decors: LevelDef["decors"] = [];

    const solid = (x: number, y: number, w: number, h: number) => {
      platforms.push({ id: uid("plat"), type: "solid", x, y, w, h, rangeX: 0, rangeY: 0, speed: 1, phase: 0, assetId: null });
    };
    const oneway = (x: number, y: number, w: number, h = 18) => {
      platforms.push({ id: uid("plat"), type: "oneway", x, y, w, h, rangeX: 0, rangeY: 0, speed: 1, phase: 0, assetId: null });
    };
    const moving = (x: number, y: number, w: number, h: number, rangeX: number, rangeY: number, speed: number, phase: number) => {
      platforms.push({ id: uid("plat"), type: "moving", x, y, w, h, rangeX, rangeY, speed, phase, assetId: null });
    };
    const crumble = (x: number, y: number, w: number, h: number) => {
      platforms.push({ id: uid("plat"), type: "crumble", x, y, w, h, rangeX: 0, rangeY: 0, speed: 1, phase: 0, assetId: null });
    };
    const trap = (t: Omit<TrapEntity, "id" | "r" | "minX" | "maxX" | "vx" | "period" | "activeDur" | "damage" | "hp" | "assetId"> & Partial<TrapEntity>) => {
      traps.push({
        id: uid("trap"), r: 22, minX: 0, maxX: 0, vx: 0, period: 3.4, activeDur: 1.0,
        damage: 12, hp: 16, assetId: null, ...t,
      } as TrapEntity);
    };
    const enemyAt = (actorId: string, x: number, y: number) => {
      enemies.push({ id: uid("enemy"), actorId, x, y, patrolRange: 0, hpMult: 1 + (stageNum - 1) * 0.22, damageMult: 1 + (stageNum - 1) * 0.22, facing: -1, assetId: null });
    };

    // 安全出生区
    solid(-120, groundY, 620, 240);
    solid(-120, 0, 120, groundY + 240);
    crates.push({ id: uid("crate"), x: 300, y: groundY - 38, w: 38, h: 38, hp: 18, kind: "weapon", assetId: null });

    let cursorX = 500;
    const chunkCount = 4 + Math.min(2, Math.floor((stageNum - 1) / 3));

    for (let c = 0; c < chunkCount; c++) {
      const pattern = (c + stageNum) % 4;
      const chunkStart = cursorX;

      if (pattern === 0) {
        const w = 680;
        solid(cursorX, groundY, w, 240);
        oneway(cursorX + 120, groundY - 130, 230);
        oneway(cursorX + 380, groundY - 245, 220);
        ladders.push({ id: uid("ladder"), x: cursorX + 145, y: groundY - 130, w: 36, h: 130 });
        ladders.push({ id: uid("ladder"), x: cursorX + 410, y: groundY - 245, w: 36, h: 245 });
        trap({ type: "spikes", x: cursorX + 260, y: groundY - 18, w: 72, h: 18, damage: 12 });
        trap({ type: "barrel", x: cursorX + 490, y: groundY - 42, w: 30, h: 42, hp: 16 });
        crates.push({ id: uid("crate"), x: cursorX + 530, y: groundY - 245 - 36, w: 36, h: 36, hp: 18, kind: rng() < 0.45 ? "potion" : "weapon", assetId: null });
        enemyAt("enemy-rusher", cursorX + 220, groundY - 46);
        enemyAt("enemy-rifle", cursorX + 460, groundY - 245 - 46);
        enemyAt(stageNum >= 2 ? "enemy-shield" : "enemy-grenadier", cursorX + 540, groundY - 48);
        if (stageNum >= 2) enemyAt("enemy-drone", cursorX + 340, groundY - 280);
        cursorX += w;
      } else if (pattern === 1) {
        const w = 720;
        solid(cursorX, groundY, 150, 240);
        crumble(cursorX + 185, groundY - 15, 110, 20);
        moving(cursorX + 340, groundY - 60, 120, 20, 105, 0, 1.4, c);
        trap({ type: "spring", x: cursorX + 70, y: groundY - 16, w: 42, h: 16, damage: 0 });
        oneway(cursorX + 150, groundY - 240, 260);
        crates.push({ id: uid("crate"), x: cursorX + 250, y: groundY - 240 - 36, w: 36, h: 36, hp: 18, kind: "weapon", assetId: null });
        solid(cursorX + 550, groundY, 170, 240);
        enemyAt("enemy-turret", cursorX + 630, groundY - 36);
        enemyAt("enemy-drone", cursorX + 310, groundY - 210);
        enemyAt("enemy-drone", cursorX + 470, groundY - 290);
        cursorX += w;
      } else if (pattern === 2) {
        const w = 740;
        solid(cursorX, groundY, w, 240);
        solid(cursorX + 290, groundY - 220, 54, 220);
        oneway(cursorX + 120, groundY - 110, 140);
        solid(cursorX + 344, groundY - 220, 230, 22);
        ladders.push({ id: uid("ladder"), x: cursorX + 530, y: groundY - 220, w: 36, h: 220 });
        trap({ type: "saw", x: cursorX + 380, y: groundY - 24, w: 44, h: 44, r: 22, minX: cursorX + 365, maxX: cursorX + 670, vx: 125, damage: 13 });
        trap({ type: "laser", x: cursorX + 430, y: groundY - 340, w: 14, h: 120, damage: 14, period: 3.4, activeDur: 1.0 });
        trap({ type: "barrel", x: cursorX + 210, y: groundY - 42, w: 30, h: 42, hp: 16 });
        enemyAt("enemy-shield", cursorX + 180, groundY - 48);
        enemyAt("enemy-grenadier", cursorX + 460, groundY - 220 - 46);
        enemyAt("enemy-rusher", cursorX + 610, groundY - 46);
        crates.push({ id: uid("crate"), x: cursorX + 660, y: groundY - 36, w: 36, h: 36, hp: 18, kind: "potion", assetId: null });
        cursorX += w;
      } else {
        const w = 700;
        solid(cursorX, groundY, w, 240);
        moving(cursorX + 70, groundY - 120, 96, 18, 0, 105, 1.35, 0);
        oneway(cursorX + 200, groundY - 220, 320);
        oneway(cursorX + 240, groundY - 110, 220);
        ladders.push({ id: uid("ladder"), x: cursorX + 475, y: groundY - 220, w: 36, h: 220 });
        trap({ type: "spikes", x: cursorX + 190, y: groundY - 18, w: 68, h: 18, damage: 12 });
        trap({ type: "barrel", x: cursorX + 350, y: groundY - 220 - 42, w: 30, h: 42, hp: 16 });
        enemyAt("enemy-rifle", cursorX + 290, groundY - 220 - 46);
        enemyAt("enemy-rifle", cursorX + 410, groundY - 110 - 46);
        enemyAt("enemy-rusher", cursorX + 380, groundY - 46);
        enemyAt("enemy-turret", cursorX + 580, groundY - 36);
        crates.push({ id: uid("crate"), x: cursorX + 215, y: groundY - 220 - 36, w: 36, h: 36, hp: 18, kind: "weapon", assetId: null });
        cursorX += w;
      }

      for (let d = 0; d < 5; d++) {
        decors.push({ id: uid("decor"), kind: (d + c) % 5, x: chunkStart + 60 + d * 145, y: groundY, scale: 1, assetId: null });
      }
    }

    // 战前补给营地
    solid(cursorX, groundY, 280, 240);
    crates.push({ id: uid("crate"), x: cursorX + 80, y: groundY - 38, w: 38, h: 38, hp: 14, kind: "potion", assetId: null });
    crates.push({ id: uid("crate"), x: cursorX + 145, y: groundY - 38, w: 38, h: 38, hp: 14, kind: "weapon", assetId: null });
    cursorX += 280;

    // Boss 竞技场
    const bossArenaX = cursorX;
    const bossArenaW = 920;
    solid(bossArenaX, groundY, bossArenaW + 140, 240);
    solid(bossArenaX + bossArenaW, 0, 140, groundY + 240);
    oneway(bossArenaX + 110, groundY - 135, 170);
    oneway(bossArenaX + 380, groundY - 220, 180);
    oneway(bossArenaX + 640, groundY - 135, 170);
    ladders.push({ id: uid("ladder"), x: bossArenaX + 135, y: groundY - 135, w: 36, h: 135 });
    ladders.push({ id: uid("ladder"), x: bossArenaX + 750, y: groundY - 135, w: 36, h: 135 });

    const bossId = ["boss-tank", "boss-golem", "boss-scorpion", "boss-dreadnought", "boss-behemoth", "boss-warden"][(stageNum - 1) % 6];
    const bossDef = actors.find((a) => a.id === bossId)!;
    const level: LevelDef = {
      id: `level-${stageNum}`,
      name: `第 ${stageNum} 关 · ${biome.name}`,
      biomeId: biome.id,
      width: bossArenaX + bossArenaW + 140,
      height: 900,
      groundY,
      spawnX: 110,
      spawnY: groundY - 50,
      platforms, ladders, traps, crates, enemies,
      boss: {
        id: uid("boss"),
        actorId: bossId,
        x: bossArenaX + 680,
        y: bossDef.flying ? groundY - 250 : groundY - bossDef.h,
        arenaX: bossArenaX,
        arenaW: bossArenaW,
        hpMult: 1 + (stageNum - 1) * 0.36,
      },
      pickups: [],
      decors,
      portal: {
        id: uid("portal"),
        x: bossArenaX + bossArenaW - 110,
        y: groundY - 96,
        w: 64,
        h: 96,
        rewardGold: 120 * stageNum,
        rewardScore: 800 * stageNum,
      },
      objective: {
        type: "boss",
        reachX: bossArenaX,
        killCount: 0,
        seconds: 0,
        rewardGold: 150 * stageNum,
        rewardScore: 1000 * stageNum,
      },
      notes: "原版关卡自动生成，可在编辑器里自由增删平台、机关与敌人。",
    };
    levels.push(level);
  }
  return levels;
}

// ---------------- 完整默认项目 ----------------
export function createDefaultProjectData(): GameProjectData {
  const actors = createDefaultActors();
  return {
    version: 1,
    settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
    player: createDefaultPlayer(),
    weapons: JSON.parse(JSON.stringify(DEFAULT_WEAPONS)),
    magics: JSON.parse(JSON.stringify(DEFAULT_MAGICS)),
    relics: JSON.parse(JSON.stringify(DEFAULT_RELICS)),
    actors,
    biomes: JSON.parse(JSON.stringify(DEFAULT_BIOMES)),
    clips: [],
    levels: generateDefaultLevels(actors),
  };
}

/** 新建空白项目：保留全部角色/数值，只给一张空白关卡 */
export function createBlankProjectData(): GameProjectData {
  const data = createDefaultProjectData();
  const blank: LevelDef = {
    id: "level-1",
    name: "新建关卡",
    biomeId: "ruins",
    width: 3200,
    height: 900,
    groundY: 580,
    spawnX: 120,
    spawnY: 530,
    platforms: [
      { id: "plat-ground", type: "solid", x: -120, y: 580, w: 3320, h: 240, rangeX: 0, rangeY: 0, speed: 1, phase: 0, assetId: null },
      { id: "plat-wall-l", type: "solid", x: -120, y: 0, w: 120, h: 820, rangeX: 0, rangeY: 0, speed: 1, phase: 0, assetId: null },
      { id: "plat-wall-r", type: "solid", x: 3200, y: 0, w: 120, h: 820, rangeX: 0, rangeY: 0, speed: 1, phase: 0, assetId: null },
    ],
    ladders: [],
    traps: [],
    crates: [],
    enemies: [],
    boss: null,
    pickups: [],
    decors: [],
    portal: { id: "portal-1", x: 2960, y: 484, w: 64, h: 96, rewardGold: 100, rewardScore: 500 },
    objective: { type: "reach", reachX: 2900, killCount: 0, seconds: 0, rewardGold: 100, rewardScore: 500 },
    notes: "",
  };
  data.levels = [blank];
  return data;
}
