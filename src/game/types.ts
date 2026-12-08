// ============================================================
// 游戏工坊：数据模型
// 一个 GameProjectData 就是「整款横版游戏」——设置 / 角色 / 动画 / 关卡全部可编辑。
// 运行时、动画导演台、关卡编辑器共用这套类型。
// ============================================================

export type ActorKind = "player" | "enemy" | "boss";

export type AnimCategory = "player" | "enemy" | "boss" | "fx" | "ui";

export type AnimSlot =
  | "idle"
  | "run"
  | "jump"
  | "fall"
  | "dash"
  | "shoot"
  | "melee"
  | "guard"
  | "cast"
  | "hurt"
  | "death"
  | "ladder"
  | "crouch";

export const ANIM_SLOTS: { key: AnimSlot; label: string; hint: string }[] = [
  { key: "idle", label: "待机", hint: "站立不动" },
  { key: "run", label: "移动", hint: "左右跑动" },
  { key: "jump", label: "起跳", hint: "上升阶段" },
  { key: "fall", label: "下落", hint: "下降阶段" },
  { key: "dash", label: "冲刺", hint: "闪避位移" },
  { key: "shoot", label: "射击", hint: "远程开火" },
  { key: "melee", label: "近战", hint: "挥砍三连" },
  { key: "guard", label: "格挡", hint: "举盾防御" },
  { key: "cast", label: "施法", hint: "释放技能" },
  { key: "hurt", label: "受击", hint: "受伤硬直" },
  { key: "death", label: "死亡", hint: "倒地消失" },
  { key: "ladder", label: "攀爬", hint: "上下梯子" },
  { key: "crouch", label: "下蹲", hint: "蹲伏" },
];

export interface AnimFrame {
  /** 帧图：素材库 images.id */
  imageId: number;
  /** 在素材图上的裁剪区域（雪碧图切帧时使用；整图帧则等于 0,0,w,h） */
  x: number;
  y: number;
  w: number;
  h: number;
  /** 该帧持续时间（秒）。<=0 时使用剪辑 fps 计算 */
  duration: number;
  offsetX: number;
  offsetY: number;
  scale: number;
  rotation: number;
}

export interface AnimEvent {
  frame: number;
  type: "sound" | "hit" | "effect" | "custom";
  value: string;
}

export interface AnimClip {
  id: string;
  name: string;
  category: AnimCategory;
  /** 默认帧率（当帧 duration<=0 时按 1/fps） */
  fps: number;
  loop: boolean;
  /** 枢轴：0~1，相对于单帧宽高。Y=1 表示脚底。 */
  pivotX: number;
  pivotY: number;
  /** 整体缩放 */
  scale: number;
  frames: AnimFrame[];
  events: AnimEvent[];
  /** 判定盒（相对单帧左上角，导出给引擎/Unity 参考） */
  hitbox?: { x: number; y: number; w: number; h: number };
  createdAt?: string;
}

export interface AnimBinding {
  clipId: string | null;
  offsetX: number;
  offsetY: number;
  scale: number;
}

export type AnimMap = Partial<Record<AnimSlot, AnimBinding>>;

// ---------------- 角色 / 敌人 / Boss ----------------

export type EnemyAi =
  | "rusher"
  | "rifle"
  | "shield"
  | "grenadier"
  | "drone"
  | "turret"
  | "chaser"
  | "stationary";

export type BossPatternKind = "spread" | "lob" | "ring" | "summon" | "frostVolley" | "sporeRain" | "charge";

export interface BossPattern {
  kind: BossPatternKind;
  /** 一次发射/召唤数量 */
  count: number;
  /** 弹速 */
  speed: number;
  /** 子弹伤害倍率（相对 Boss damage） */
  damageScale: number;
  /** 扇形弧度 */
  spread: number;
  /** 子弹半径 */
  radius: number;
  /** 子弹颜色 */
  color: string;
  /** 冷却（秒） */
  cooldown: number;
  /** 重力（抛物线弹） */
  gravity?: number;
  /** 召唤的敌人 actorId */
  summonActorId?: string;
  /** 二阶段数量（可选） */
  countPhase2?: number;
}

export interface ActorDef {
  id: string;
  name: string;
  kind: ActorKind;
  /** 碰撞盒尺寸 */
  w: number;
  h: number;

  // ---- 通用战斗属性 ----
  hp: number;
  speed: number;
  damage: number;
  score: number;
  gold: number;

  // ---- 玩家专属 ----
  maxMp?: number;
  mpRegen?: number;
  maxJumps?: number;
  jumpVel?: number;
  dashCooldown?: number;
  potions?: number;
  maxPotions?: number;
  critChance?: number;
  critMult?: number;
  meleeRange?: number;
  meleeDamage?: [number, number, number];
  meleeCooldown?: number;
  invulnTime?: number;

  // ---- 敌人 AI ----
  ai?: EnemyAi;
  aggroRange?: number;
  attackRange?: number;
  attackCooldown?: number;
  projectileSpeed?: number;
  projectileRadius?: number;
  projectileColor?: string;
  projectileGravity?: number;
  projectileLife?: number;
  burst?: number;
  /** 一次散射数量（敌人） */
  count?: number;
  spread?: number;
  flying?: boolean;
  stationary?: boolean;
  shielded?: boolean;

  // ---- Boss ----
  bossType?: string;
  patterns?: BossPattern[];
  phase2At?: number;

  // ---- 外观 / 动画 ----
  colors: {
    body: string;
    head: string;
    accent: string;
    dark: string;
  };
  portraitId?: number | null;
  anims: AnimMap;
}

// ---------------- 武器 / 魔法 / 遗物 ----------------

export interface WeaponDef {
  id: string;
  name: string;
  icon: string;
  /** 图标素材（可选，优先于 emoji） */
  iconAssetId?: number | null;
  rate: number;
  damage: number;
  speed: number;
  spread: number;
  pellets: number;
  color: string;
  infinite: boolean;
  maxAmmo: number;
  recoil: number;
  pierce: number;
  blast: number;
  bounce: number;
  homing?: boolean;
}

export type MagicKind =
  | "fireball"
  | "lightning"
  | "frost"
  | "homing"
  | "vampire"
  | "aegis"
  | "meteor"
  | "custom";

export interface MagicDef {
  id: string;
  key: string;
  name: string;
  icon: string;
  iconAssetId?: number | null;
  mp: number;
  cooldown: number;
  color: string;
  kind: MagicKind;
  damage: number;
  radius: number;
  count: number;
  heal: number;
  shield: number;
}

export type RelicRarity = "common" | "rare" | "epic";

export type RelicEffectType =
  | "multishot"
  | "vampiric"
  | "triplejump"
  | "rapidfire"
  | "critscope"
  | "arcanecore"
  | "explosive"
  | "dashbomb"
  | "titanplate"
  | "bladesize"
  | "frostbite"
  | "supplydrop"
  | "maxhp"
  | "maxmp"
  | "damage"
  | "movespeed";

export interface RelicEffect {
  type: RelicEffectType;
  value: number;
}

export interface RelicDef {
  id: string;
  name: string;
  icon: string;
  iconAssetId?: number | null;
  rarity: RelicRarity;
  desc: string;
  effects: RelicEffect[];
}

// ---------------- 场景主题 ----------------

export type WeatherKind = "embers" | "sparks" | "snow" | "rain" | "spores" | "runes";

export interface BiomeDef {
  id: string;
  name: string;
  weather: WeatherKind;
  skyTop: string;
  skyMid: string;
  skyBot: string;
  farColor: string;
  midColor: string;
  nearColor: string;
  tileFill: string;
  tileTop: string;
  tileDark: string;
  oneWayColor: string;
  accent: string;
  particle: string;
  /** 视差背景图（可选，按远/中/近三层） */
  parallaxFarId?: number | null;
  parallaxMidId?: number | null;
  parallaxNearId?: number | null;
  /** 整张天空背景（可选，优先级最高） */
  bgImageId?: number | null;
  /** 地形贴图（可选） */
  tileImageId?: number | null;
  /** 单向平台贴图 */
  platformImageId?: number | null;
}

// ---------------- 关卡实体 ----------------

export type PlatformType = "solid" | "oneway" | "moving" | "crumble";

export interface PlatformEntity {
  id: string;
  type: PlatformType;
  x: number;
  y: number;
  w: number;
  h: number;
  /** 移动平台参数 */
  rangeX: number;
  rangeY: number;
  speed: number;
  phase: number;
  /** 自定义贴图（可选） */
  assetId?: number | null;
  /** 自定义固有色（可选，覆盖 biome） */
  color?: string;
}

export interface LadderEntity {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  assetId?: number | null;
}

export type TrapType = "spikes" | "saw" | "laser" | "spring" | "barrel";

export interface TrapEntity {
  id: string;
  type: TrapType;
  x: number;
  y: number;
  w: number;
  h: number;
  /** 锯片半径 */
  r: number;
  minX: number;
  maxX: number;
  vx: number;
  /** 激光周期 / 激活时长 */
  period: number;
  activeDur: number;
  damage: number;
  /** 炸药桶血量 */
  hp: number;
  assetId?: number | null;
}

export interface CrateEntity {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  hp: number;
  kind: "weapon" | "potion" | "supply";
  assetId?: number | null;
}

export interface EnemyEntity {
  id: string;
  /** 对应 ActorDef.id */
  actorId: string;
  x: number;
  y: number;
  /** 巡逻半径（0 = 原地/使用 AI 默认） */
  patrolRange: number;
  hpMult: number;
  damageMult: number;
  facing: number;
  assetId?: number | null;
}

export interface BossEntity {
  id: string;
  actorId: string;
  x: number;
  y: number;
  /** 战斗区域（玩家进入后锁镜头、触发 Boss） */
  arenaX: number;
  arenaW: number;
  hpMult: number;
}

export type PickupKind = "potion" | "medkit" | "mp" | "shield" | "weapon" | "gold";

export interface PickupEntity {
  id: string;
  kind: PickupKind;
  x: number;
  y: number;
  amount: number;
}

export interface DecorEntity {
  id: string;
  kind: number;
  x: number;
  y: number;
  scale: number;
  assetId?: number | null;
}

export interface PortalEntity {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rewardGold: number;
  rewardScore: number;
}

export type ObjectiveType = "boss" | "killAll" | "reach" | "survive";

export interface LevelObjective {
  type: ObjectiveType;
  reachX: number;
  killCount: number;
  seconds: number;
  rewardGold: number;
  rewardScore: number;
}

export interface LevelDef {
  id: string;
  name: string;
  biomeId: string;
  width: number;
  height: number;
  groundY: number;
  spawnX: number;
  spawnY: number;
  platforms: PlatformEntity[];
  ladders: LadderEntity[];
  traps: TrapEntity[];
  crates: CrateEntity[];
  enemies: EnemyEntity[];
  boss: BossEntity | null;
  pickups: PickupEntity[];
  decors: DecorEntity[];
  portal: PortalEntity;
  objective: LevelObjective;
  notes: string;
}

// ---------------- 全局设置 ----------------

export interface PhysicsSettings {
  gravity: number;
  maxFallSpeed: number;
  moveAccelGround: number;
  moveAccelAir: number;
  coyoteTime: number;
  jumpBuffer: number;
  ladderSpeed: number;
  dashSpeed: number;
  dashTime: number;
}

export interface CameraSettings {
  lookAhead: number;
  lerpX: number;
  lerpY: number;
  deadzoneTop: number;
  deadzoneBottom: number;
}

export interface HudSettings {
  accent: string;
  hpColor: string;
  mpColor: string;
  shieldColor: string;
  panelColor: string;
  textColor: string;
  /** UI 皮肤素材 */
  panelImageId?: number | null;
  logoImageId?: number | null;
  /** 自定义字体（CSS font-family） */
  font: string;
}

export interface ProgressionSettings {
  /** 主线关卡数（超过后进入无尽模式文案） */
  campaignStages: number;
  /** 每次通关可选的遗物数量 */
  relicChoices: number;
  /** 每关通关赠送血瓶 */
  freePotionPerStage: number;
  /** 进入下一关恢复生命 */
  nextStageHeal: number;
  /** 击败 Boss 后的奖励金币 */
  bossRewardGold: number;
}

export interface GameSettings {
  title: string;
  subtitle: string;
  viewWidth: number;
  viewHeight: number;
  physics: PhysicsSettings;
  camera: CameraSettings;
  hud: HudSettings;
  progression: ProgressionSettings;
  /** 是否启用音效 */
  sound: boolean;
  /** 游戏结束 / 通关文案 */
  victoryText: string;
  gameOverText: string;
}

export interface GameProjectData {
  version: number;
  settings: GameSettings;
  player: ActorDef;
  weapons: WeaponDef[];
  magics: MagicDef[];
  relics: RelicDef[];
  /** 敌人 + Boss（player 单独存在 player 字段） */
  actors: ActorDef[];
  biomes: BiomeDef[];
  clips: AnimClip[];
  levels: LevelDef[];
}

export interface GameProjectMeta {
  id: number;
  name: string;
  description: string;
  cover: string;
  version: number;
  created_at: string;
  updated_at: string;
  stats?: {
    levels: number;
    actors: number;
    clips: number;
    weapons: number;
    magics: number;
    biomes: number;
  };
}

export interface GameProjectRecord extends GameProjectMeta {
  config: GameProjectData;
}

// ---------------- 运行时事件 ----------------

export interface DraftOption {
  relic: RelicDef;
}

export interface GameRunStats {
  stage: number;
  stageName: string;
  score: number;
  kills: number;
  gold: number;
  relics: string[];
  victory: boolean;
}

export type EngineEvent =
  | { type: "stage-start"; stage: number; name: string }
  | { type: "draft"; stage: number; gold: number; options: RelicDef[]; lastStage: boolean }
  | { type: "victory"; stats: GameRunStats }
  | { type: "gameover"; stats: GameRunStats }
  | { type: "banner"; text: string };

export type ShopItemKey = "potion" | "heal" | "shield" | "ammo" | "maxhp";

export interface ShopItemState {
  key: ShopItemKey;
  label: string;
  cost: number;
  disabled: boolean;
}

export interface ShopState {
  gold: number;
  hp: number;
  maxHp: number;
  potions: number;
  maxPotions: number;
  shield: number;
  items: ShopItemState[];
}
