// ============================================================
// 游戏运行时：数据驱动的横版动作肉鸽引擎
// 参考《铁血奥术：合金突击》完整移植：移动/二段跳/攀爬/冲刺/射击/
// 三连近战/格挡弹反/血瓶/自动锁敌/7 技能/5 武器/12 遗物/陷阱/机关/
// 6 类敌人 AI/6 类 Boss 弹幕/关卡目标/传送门/遗物三选一/商店式奖励。
// 角色、敌人、Boss、场景都能被素材库 + 动画导演台替换。
// ============================================================
import type {
  ActorDef,
  AnimBinding,
  AnimClip,
  BiomeDef,
  BossPattern,
  EngineEvent,
  GameProjectData,
  GameRunStats,
  LevelDef,
  MagicDef,
  PlatformEntity,
  RelicDef,
  ShopItemKey,
  ShopItemState,
  ShopState,
  TrapEntity,
  CrateEntity,
  WeaponDef,
} from "./types";
import {
  collectClipImageIds,
  drawClipAt,
  getImage,
  loadImage,
  preloadImages,
} from "./anim";
import { clamp } from "./utils";

// ---------------- 小工具 ----------------
const rand = (a: number, b: number) => a + Math.random() * (b - a);
const randInt = (a: number, b: number) => Math.floor(rand(a, b + 1));
const dist = (x1: number, y1: number, x2: number, y2: number) => Math.hypot(x2 - x1, y2 - y1);
const aabb = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

// ---------------- 音效 ----------------
class SoundFX {
  ctx: AudioContext | null = null;
  muted = false;
  init() {
    if (this.ctx) return;
    try {
      const AC = window.AudioContext || (window as any).webkitAudioContext;
      this.ctx = new AC();
    } catch {
      this.ctx = null;
    }
  }
  private tone(f1: number, f2: number, dur: number, type: OscillatorType = "sine", vol = 0.1) {
    if (!this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f1, now);
    o.frequency.exponentialRampToValueAtTime(Math.max(1, f2), now + dur);
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    o.connect(g);
    g.connect(this.ctx.destination);
    o.start(now);
    o.stop(now + dur);
  }
  private noise(dur: number, vol = 0.1, hp = 800) {
    if (!this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    const len = Math.floor(this.ctx.sampleRate * dur);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const flt = this.ctx.createBiquadFilter();
    flt.type = "bandpass";
    flt.frequency.value = hp;
    const g = this.ctx.createGain();
    g.gain.value = vol;
    src.connect(flt);
    flt.connect(g);
    g.connect(this.ctx.destination);
    src.start(now);
  }
  shoot(kind: string) {
    if (kind === "railgun") this.tone(1400, 160, 0.16, "sawtooth", 0.11);
    else if (kind === "shotgun") { this.noise(0.12, 0.16, 900); this.tone(180, 60, 0.12, "square", 0.1); }
    else if (kind === "rocket") { this.tone(220, 80, 0.2, "sawtooth", 0.1); this.noise(0.1, 0.08, 600); }
    else this.tone(520, 180, 0.07, "square", 0.06);
  }
  hit() { this.tone(320, 120, 0.06, "square", 0.07); }
  explode() { this.noise(0.35, 0.22, 300); this.tone(110, 40, 0.3, "sawtooth", 0.12); }
  jump(double: boolean) { this.tone(double ? 380 : 240, double ? 760 : 480, 0.12, "sine", 0.08); }
  dash() { this.noise(0.12, 0.1, 1200); }
  guard() { this.tone(700, 900, 0.08, "triangle", 0.08); }
  block() { this.tone(220, 120, 0.1, "square", 0.1); }
  deflect() { this.tone(980, 1500, 0.1, "triangle", 0.09); }
  hurt() { this.tone(240, 80, 0.18, "sawtooth", 0.11); }
  heal() { this.tone(440, 660, 0.12, "sine", 0.12); setTimeout(() => this.tone(660, 990, 0.16, "sine", 0.12), 90); }
  pickup() { this.tone(620, 980, 0.09, "triangle", 0.09); }
  magic(kind: string) {
    if (kind === "fireball") { this.tone(240, 520, 0.16, "sawtooth", 0.11); this.noise(0.16, 0.12, 700); }
    else if (kind === "lightning") { this.tone(1400, 220, 0.16, "sawtooth", 0.12); this.noise(0.14, 0.15, 2800); }
    else if (kind === "frost") { this.tone(900, 1500, 0.22, "sine", 0.12); }
    else if (kind === "meteor") { this.tone(160, 42, 0.4, "sawtooth", 0.18); this.noise(0.38, 0.22, 320); }
    else this.tone(480, 920, 0.16, "sine", 0.1);
  }
  bossWarn() { this.tone(440, 320, 0.22, "sawtooth", 0.13); setTimeout(() => this.tone(440, 320, 0.22, "sawtooth", 0.13), 280); }
  clear() { [523, 659, 784, 1046].forEach((f, i) => setTimeout(() => this.tone(f, f * 1.02, 0.16, "triangle", 0.12), i * 105)); }
}

// ---------------- 运行时实体 ----------------
interface Vec2 { x: number; y: number }

interface RuntimePlatform extends PlatformEntity {
  dx: number;
  dy: number;
  baseX: number;
  baseY: number;
  state: "idle" | "shaking" | "gone";
  timer: number;
}

interface RuntimeTrap extends TrapEntity {
  timer: number;
  extended: boolean;
  angle: number;
  active: boolean;
  warning: boolean;
  bounceTimer: number;
  dead: boolean;
}

interface RuntimeCrate extends CrateEntity {
  dead: boolean;
}

interface RuntimeEnemy {
  def: ActorDef;
  isBoss?: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  facing: number;
  onGround: boolean;
  onWall: number;
  dead: boolean;
  hp: number;
  maxHp: number;
  damage: number;
  hitFlash: number;
  freezeTimer: number;
  slowTimer: number;
  aiTimer: number;
  attackFlash: number;
  burstLeft: number;
  burstTimer: number;
  state: "patrol" | "chase" | "attack";
  anim: number;
  baseY: number;
  aimAngle: number;
  clipKey: string;
  clipTime: number;
  assetId?: number | null;
  spawn: { x: number; y: number; patrolRange: number; facing: number };
}

interface RuntimeBoss extends RuntimeEnemy {
  isBoss: true;
  bossType: string;
  name: string;
  flying: boolean;
  phase: number;
  phase2At: number;
  patternIdx: number;
  patterns: BossPattern[];
  arenaX: number;
  arenaW: number;
}

interface PlayerState {
  def: ActorDef;
  x: number;
  y: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  facing: number;
  aimAngle: number;
  crouch: boolean;
  onGround: boolean;
  onWall: number;
  onLadder: boolean;
  coyote: number;
  jumpBuffer: number;
  jumpsLeft: number;
  maxJumps: number;
  dropTimer: number;
  dashTimer: number;
  dashCd: number;
  dashCdBase: number;
  dashDir: number;
  invuln: number;
  hitFlash: number;
  rmbMode: "melee" | "guard";
  guarding: boolean;
  guardTime: number;
  autoLock: boolean;
  lockedTarget: RuntimeEnemy | null;
  potions: number;
  maxPotions: number;
  hp: number;
  maxHp: number;
  mp: number;
  maxMp: number;
  mpRegen: number;
  shield: number;
  moveSpeed: number;
  jumpVel: number;
  dmgMult: number;
  meleeMult: number;
  magicMult: number;
  fireRateMult: number;
  critChance: number;
  critMult: number;
  meleeRange: number;
  meleeDamage: [number, number, number];
  meleeCooldown: number;
  weaponIdx: number;
  ammo: Record<string, number>;
  unlocked: Record<string, boolean>;
  shootCd: number;
  recoilVisual: number;
  meleeCd: number;
  meleeActive: number;
  meleeCombo: number;
  meleeComboReset: number;
  meleeAngle: number;
  magicCds: Record<string, number>;
  buffRapid: number;
  relics: Record<string, number>;
  relicList: RelicDef[];
  gold: number;
  kills: number;
  score: number;
  animTime: number;
  spinAngle: number;
  scarf: Vec2[];
  shootAnim: number;
  castAnim: number;
  clipKey: string;
  clipTime: number;
  deathTimer: number;
}

interface Bullet {
  x: number;
  y: number;
  vx: number;
  vy: number;
  dmg: number;
  color: string;
  weaponId: string;
  pierce: number;
  blast: number;
  bounce: number;
  homing: boolean;
  r: number;
  life: number;
  hitSet: Set<RuntimeEnemy>;
  freeze?: boolean;
}

interface EnemyBullet {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  dmg: number;
  color: string;
  life: number;
  grav?: number;
  grenade?: boolean;
  freeze?: boolean;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  color: string;
  size?: number;
  grav?: number;
  life: number;
  maxLife: number;
  ring?: boolean;
  r?: number;
  maxR?: number;
}

interface FloatText {
  x: number;
  y: number;
  text: string;
  color: string;
  size: number;
  vy: number;
  life: number;
  maxLife: number;
}

interface Pickup {
  x: number;
  y: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  kind: string;
  amount: number;
  bob: number;
  life: number;
  onGround: boolean;
  onWall: number;
}

interface Shell { x: number; y: number; vx: number; vy: number; angle: number; vAngle: number; life: number }
interface Beam { x1: number; y1: number; x2: number; y2: number; color: string; life: number }
interface Meteor { x: number; y: number; vx: number; vy: number; targetY: number; dmg: number; delay: number }
interface Afterimage { x: number; y: number; w: number; h: number; facing: number; life: number; maxLife: number }
interface WeatherParticle { x: number; y: number; s: number; sp: number; ph: number }

export type EngineState = "playing" | "paused" | "draft" | "gameover" | "victory";

export class GameEngine {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private data: GameProjectData;
  private levels: LevelDef[];
  private onEvent: (e: EngineEvent) => void;
  private sfx = new SoundFX();

  state: EngineState = "playing";
  stageIndex = 0;
  level: LevelDef;
  biome: BiomeDef;
  time = 0;
  stageTime = 0;
  viewW: number;
  viewH: number;

  player: PlayerState;
  platforms: RuntimePlatform[] = [];
  traps: RuntimeTrap[] = [];
  crates: RuntimeCrate[] = [];
  enemies: RuntimeEnemy[] = [];
  boss: RuntimeBoss | null = null;
  bossTriggered = false;
  bossDefeated = false;
  portalActive = false;
  objectiveDone = false;
  killCount = 0;

  bullets: Bullet[] = [];
  enemyBullets: EnemyBullet[] = [];
  particles: Particle[] = [];
  shells: Shell[] = [];
  floatTexts: FloatText[] = [];
  pickups: Pickup[] = [];
  beams: Beam[] = [];
  meteors: Meteor[] = [];
  afterimages: Afterimage[] = [];
  weather: WeatherParticle[] = [];

  camX = 0;
  camY = 0;
  camLookAhead = 40;
  shake = 0;
  hitstop = 0;
  bannerText = "";
  bannerTimer = 0;

  private keys: Record<string, boolean> = {};
  private just: Record<string, boolean> = {};
  private mouse = { x: 0, y: 0, left: false, right: false, active: false };
  private raf = 0;
  private lastTs = 0;
  private destroyed = false;
  private imageCache = new Map<number, HTMLImageElement>();
  private patternCache = new Map<string, CanvasPattern>();

  constructor(
    canvas: HTMLCanvasElement,
    data: GameProjectData,
    levels: LevelDef[],
    startIndex: number,
    onEvent: (e: EngineEvent) => void
  ) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d")!;
    this.data = data;
    this.levels = levels.length ? levels : data.levels;
    this.onEvent = onEvent;
    this.viewW = data.settings.viewWidth || 1280;
    this.viewH = data.settings.viewHeight || 720;
    this.stageIndex = clamp(startIndex, 0, this.levels.length - 1);
    this.player = this.createPlayer();
    this.level = this.levels[this.stageIndex];
    this.biome = data.biomes.find((b) => b.id === this.level.biomeId) ?? data.biomes[0];
    this.sfx.muted = !data.settings.sound;
    this.preload();
    this.loadStage(this.stageIndex, true);
  }

  // ---------------- 生命周期 ----------------
  start() {
    this.bindInput();
    this.resize();
    window.addEventListener("resize", this.resize);
    this.lastTs = performance.now();
    this.raf = requestAnimationFrame(this.loop);
  }

  destroy() {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    this.unbindInput();
    window.removeEventListener("resize", this.resize);
  }

  pause() {
    if (this.state === "playing") this.state = "paused";
  }

  resume() {
    if (this.state === "paused") {
      this.state = "playing";
      this.sfx.init();
    }
  }

  togglePause() {
    if (this.state === "playing") this.pause();
    else if (this.state === "paused") this.resume();
  }

  restart() {
    this.player = this.createPlayer();
    this.stageIndex = 0;
    this.loadStage(0, true);
    this.state = "playing";
    this.sfx.init();
  }

  chooseRelic(relicId: string) {
    if (this.state !== "draft") return;
    const relic = this.data.relics.find((r) => r.id === relicId);
    if (relic) this.applyRelic(relic);
    // 免费血瓶 + 恢复
    this.player.potions = Math.min(this.player.maxPotions, this.player.potions + (this.data.settings.progression.freePotionPerStage || 1));
    this.player.hp = Math.min(this.player.maxHp, this.player.hp + (this.data.settings.progression.nextStageHeal || 40));
    this.player.mp = this.player.maxMp;
    if (this.stageIndex >= this.levels.length - 1) {
      this.victory();
      return;
    }
    this.stageIndex += 1;
    this.loadStage(this.stageIndex, false);
    this.state = "playing";
  }

  /** 结算商店：与参考原作一致，用金币买血瓶/急救/护罩/弹药/体质 */
  getShopState(): ShopState {
    const p = this.player;
    const ammoFull = this.data.weapons.every(
      (w) => w.infinite || !p.unlocked[w.id] || (p.ammo[w.id] ?? 0) >= w.maxAmmo
    );
    const items: ShopItemState[] = [
      { key: "potion", label: "血瓶 +1", cost: 35, disabled: p.potions >= p.maxPotions },
      { key: "heal", label: "战地急救 +65 HP", cost: 40, disabled: p.hp >= p.maxHp },
      { key: "shield", label: "圣盾护罩 +50", cost: 45, disabled: p.shield >= 100 },
      { key: "ammo", label: "补满已解锁弹药", cost: 35, disabled: ammoFull },
      { key: "maxhp", label: "强化体魄 最大HP+25", cost: 65, disabled: false },
    ];
    return {
      gold: p.gold, hp: p.hp, maxHp: p.maxHp, potions: p.potions,
      maxPotions: p.maxPotions, shield: p.shield, items,
    };
  }

  buyShopItem(key: ShopItemKey): ShopState {
    if (this.state !== "draft") return this.getShopState();
    const p = this.player;
    const item = this.getShopState().items.find((i) => i.key === key);
    if (!item || item.disabled || p.gold < item.cost) return this.getShopState();
    p.gold -= item.cost;
    switch (key) {
      case "potion": p.potions = Math.min(p.maxPotions, p.potions + 1); break;
      case "heal": p.hp = Math.min(p.maxHp, p.hp + 65); break;
      case "shield": p.shield = Math.min(100, p.shield + 50); break;
      case "ammo":
        for (const w of this.data.weapons) {
          if (p.unlocked[w.id] && !w.infinite) p.ammo[w.id] = w.maxAmmo;
        }
        break;
      case "maxhp": p.maxHp += 25; p.hp += 25; break;
    }
    this.sfx.pickup();
    return this.getShopState();
  }

  private victory() {
    this.state = "victory";
    this.sfx.clear();
    this.onEvent({ type: "victory", stats: this.runStats(true) });
  }

  private runStats(victory: boolean): GameRunStats {
    return {
      stage: this.stageIndex + 1,
      stageName: this.level?.name ?? "",
      score: this.player.score,
      kills: this.player.kills,
      gold: this.player.gold,
      relics: this.player.relicList.map((r) => r.name),
      victory,
    };
  }

  // ---------------- 初始化 ----------------
  private preload() {
    const ids: number[] = [];
    ids.push(...collectClipImageIds(this.data.clips));
    for (const b of this.data.biomes) {
      for (const id of [b.bgImageId, b.parallaxFarId, b.parallaxMidId, b.parallaxNearId, b.tileImageId, b.platformImageId]) {
        if (id) ids.push(id);
      }
    }
    for (const l of this.data.levels) {
      for (const p of l.platforms) if (p.assetId) ids.push(p.assetId);
      for (const t of l.traps) if (t.assetId) ids.push(t.assetId);
      for (const c of l.crates) if (c.assetId) ids.push(c.assetId);
      for (const d of l.decors) if (d.assetId) ids.push(d.assetId);
      for (const e of l.enemies) if (e.assetId) ids.push(e.assetId);
    }
    if (this.data.settings.hud.panelImageId) ids.push(this.data.settings.hud.panelImageId);
    if (this.data.settings.hud.logoImageId) ids.push(this.data.settings.hud.logoImageId);
    void preloadImages(ids);
  }

  private createPlayer(): PlayerState {
    const def = this.data.player;
    const ammo: Record<string, number> = {};
    const unlocked: Record<string, boolean> = {};
    this.data.weapons.forEach((w, i) => {
      ammo[w.id] = w.maxAmmo;
      unlocked[w.id] = i <= 1;
    });
    const maxHp = def.hp || 150;
    const maxMp = def.maxMp ?? 120;
    const magicCds: Record<string, number> = {};
    for (const m of this.data.magics) magicCds[m.id] = 0;
    const level = this.levels[this.stageIndex] ?? this.levels[0];
    return {
      def,
      x: level?.spawnX ?? 110,
      y: level?.spawnY ?? 500,
      w: def.w,
      h: def.h,
      vx: 0, vy: 0, facing: 1, aimAngle: 0, crouch: false,
      onGround: false, onWall: 0, onLadder: false,
      coyote: 0, jumpBuffer: 0,
      jumpsLeft: def.maxJumps ?? 2, maxJumps: def.maxJumps ?? 2,
      dropTimer: 0, dashTimer: 0, dashCd: 0, dashCdBase: def.dashCooldown ?? 0.68, dashDir: 1,
      invuln: 0, hitFlash: 0, rmbMode: "melee", guarding: false, guardTime: 0,
      autoLock: true, lockedTarget: null,
      potions: def.potions ?? 3, maxPotions: def.maxPotions ?? 5,
      hp: maxHp, maxHp, mp: maxMp, maxMp, mpRegen: def.mpRegen ?? 11, shield: 0,
      moveSpeed: def.speed || 320, jumpVel: def.jumpVel ?? -615,
      dmgMult: 1, meleeMult: 1, magicMult: 1, fireRateMult: 1,
      critChance: def.critChance ?? 0.14, critMult: def.critMult ?? 1.55,
      meleeRange: def.meleeRange ?? 68,
      meleeDamage: def.meleeDamage ?? [28, 28, 45],
      meleeCooldown: def.meleeCooldown ?? 0.26,
      weaponIdx: 0, ammo, unlocked,
      shootCd: 0, recoilVisual: 0, meleeCd: 0, meleeActive: 0, meleeCombo: 0,
      meleeComboReset: 0, meleeAngle: 0, magicCds, buffRapid: 0,
      relics: {}, relicList: [], gold: 0, kills: 0, score: 0,
      animTime: 0, spinAngle: 0,
      scarf: Array.from({ length: 6 }, () => ({ x: level?.spawnX ?? 110, y: (level?.spawnY ?? 500) + 12 })),
      shootAnim: 0, castAnim: 0, clipKey: "idle", clipTime: 0, deathTimer: 0,
    };
  }

  private loadStage(index: number, first: boolean) {
    const level = this.levels[index];
    this.level = level;
    this.biome = this.data.biomes.find((b) => b.id === level.biomeId) ?? this.data.biomes[0];
    this.platforms = level.platforms.map((p) => ({
      ...p, dx: 0, dy: 0, baseX: p.x, baseY: p.y, state: "idle", timer: 0,
    }));
    this.traps = level.traps.map((t) => ({
      ...t,
      timer: (t.x % 2.7),
      extended: false, angle: 0, active: false, warning: false, bounceTimer: 0, dead: false,
    }));
    this.crates = level.crates.map((c) => ({ ...c, dead: false }));
    this.enemies = level.enemies
      .map((spawn) => {
        const def = this.data.actors.find((a) => a.id === spawn.actorId);
        return def ? this.createEnemy(def, spawn.x, spawn.y, spawn.hpMult, spawn.damageMult, spawn.facing, spawn.patrolRange, spawn.assetId) : null;
      })
      .filter(Boolean) as RuntimeEnemy[];
    this.boss = null;
    if (level.boss) {
      const def = this.data.actors.find((a) => a.id === level.boss!.actorId);
      if (def) this.boss = this.createBoss(def, level.boss.x, level.boss.y, level.boss.hpMult, level.boss.arenaX, level.boss.arenaW);
    }
    this.bossTriggered = false;
    this.bossDefeated = false;
    this.portalActive = false;
    this.objectiveDone = false;
    this.killCount = 0;
    this.bullets = [];
    this.enemyBullets = [];
    this.particles = [];
    this.shells = [];
    this.floatTexts = [];
    this.pickups = [];
    this.beams = [];
    this.meteors = [];
    this.afterimages = [];
    this.weather = Array.from({ length: 48 }, () => ({
      x: rand(0, this.viewW), y: rand(0, this.viewH), s: rand(1.5, 4.2), sp: rand(35, 110), ph: rand(0, 6.28),
    }));
    this.stageTime = 0;
    const p = this.player;
    p.x = level.spawnX;
    p.y = level.spawnY;
    p.vx = 0;
    p.vy = 0;
    p.onLadder = false;
    p.guarding = false;
    p.deathTimer = 0;
    p.scarf.forEach((s) => { s.x = p.x; s.y = p.y + 12; });
    this.camX = clamp(p.x - this.viewW * 0.45, 0, Math.max(0, level.width - this.viewW));
    this.camY = clamp(p.y - this.viewH * 0.62, -120, Math.max(0, level.groundY + 140 - this.viewH));
    this.camLookAhead = 40;
    this.bannerTimer = 0;
    this.onEvent({ type: "stage-start", stage: index + 1, name: level.name });
    if (!first) this.showBanner(`第 ${index + 1} 关 · ${level.name}`, 2.4);
  }

  private createEnemy(
    def: ActorDef,
    x: number,
    y: number,
    hpMult = 1,
    damageMult = 1,
    facing = -1,
    patrolRange = 0,
    assetId?: number | null
  ): RuntimeEnemy {
    const maxHp = Math.round(def.hp * hpMult);
    return {
      def, x, y, w: def.w, h: def.h, vx: 0, vy: 0, facing,
      onGround: false, onWall: 0, dead: false, hp: maxHp, maxHp,
      damage: Math.round(def.damage * damageMult),
      hitFlash: 0, freezeTimer: 0, slowTimer: 0, aiTimer: rand(0.3, 1.1),
      attackFlash: 0, burstLeft: 0, burstTimer: 0, state: "patrol", anim: rand(0, 6),
      baseY: y, aimAngle: Math.PI, clipKey: "idle", clipTime: 0, assetId,
      spawn: { x, y, patrolRange, facing },
    };
  }

  private createBoss(def: ActorDef, x: number, y: number, hpMult: number, arenaX: number, arenaW: number): RuntimeBoss {
    const maxHp = Math.round(def.hp * hpMult);
    return {
      def, x, y, w: def.w, h: def.h, vx: 0, vy: 0, facing: -1,
      onGround: false, onWall: 0, dead: false, hp: maxHp, maxHp,
      damage: def.damage, hitFlash: 0, freezeTimer: 0, slowTimer: 0,
      aiTimer: 1.7, attackFlash: 0, burstLeft: 0, burstTimer: 0,
      state: "patrol", anim: 0, baseY: y, aimAngle: Math.PI,
      clipKey: "idle", clipTime: 0,
      spawn: { x, y, patrolRange: 0, facing: -1 },
      isBoss: true, bossType: def.bossType || "tank", name: def.name,
      flying: !!def.flying, phase: 1, phase2At: def.phase2At ?? 0.5,
      patternIdx: 0, patterns: def.patterns ?? [], arenaX, arenaW,
    };
  }

  private bindInput() {
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    this.canvas.addEventListener("mousemove", this.onMouseMove);
    this.canvas.addEventListener("mousedown", this.onMouseDown);
    window.addEventListener("mouseup", this.onMouseUp);
    this.canvas.addEventListener("contextmenu", this.onContextMenu);
    this.canvas.addEventListener("wheel", this.onWheel, { passive: true });
  }

  private unbindInput() {
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    this.canvas.removeEventListener("mousemove", this.onMouseMove);
    this.canvas.removeEventListener("mousedown", this.onMouseDown);
    window.removeEventListener("mouseup", this.onMouseUp);
    this.canvas.removeEventListener("contextmenu", this.onContextMenu);
    this.canvas.removeEventListener("wheel", this.onWheel);
  }

  private onKeyDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
    const k = e.code;
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab"].includes(k)) e.preventDefault();
    this.sfx.init();
    if (!this.keys[k]) this.just[k] = true;
    this.keys[k] = true;
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.keys[e.code] = false;
  };

  private canvasPos(e: MouseEvent) {
    const r = this.canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) / Math.max(1, r.width)) * this.viewW,
      y: ((e.clientY - r.top) / Math.max(1, r.height)) * this.viewH,
    };
  }

  private onMouseMove = (e: MouseEvent) => {
    const p = this.canvasPos(e);
    this.mouse.x = p.x;
    this.mouse.y = p.y;
    this.mouse.active = true;
  };

  private onMouseDown = (e: MouseEvent) => {
    this.sfx.init();
    if (e.button === 0) this.mouse.left = true;
    if (e.button === 2) {
      this.mouse.right = true;
      this.just["MouseRight"] = true;
    }
  };

  private onMouseUp = (e: MouseEvent) => {
    if (e.button === 0) this.mouse.left = false;
    if (e.button === 2) this.mouse.right = false;
  };

  private onContextMenu = (e: Event) => e.preventDefault();

  private onWheel = (e: WheelEvent) => {
    if (this.state !== "playing") return;
    this.cycleWeapon(e.deltaY > 0 ? 1 : -1);
  };

  private resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.floor(this.viewW * dpr);
    this.canvas.height = Math.floor(this.viewH * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  // ---------------- 主循环 ----------------
  private loop = (ts: number) => {
    if (this.destroyed) return;
    const dt = Math.min(0.05, (ts - this.lastTs) / 1000 || 0.016);
    this.lastTs = ts;
    if (this.state === "playing") this.update(dt);
    this.render();
    this.renderHud();
    for (const k in this.just) this.just[k] = false;
    this.raf = requestAnimationFrame(this.loop);
  };

  private showBanner(text: string, dur = 2.2) {
    this.bannerText = text;
    this.bannerTimer = dur;
  }

  private addFloat(x: number, y: number, text: string, color = "#fff", size = 14) {
    this.floatTexts.push({ x, y, text, color, size, vy: -52, life: 0.9, maxLife: 0.9 });
  }

  private spawnParticles(x: number, y: number, color: string, count = 10, speed = 220, grav = 420, size = 4) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = rand(speed * 0.3, speed);
      this.particles.push({
        x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - rand(20, 80),
        color, size: rand(size * 0.6, size * 1.4), grav,
        life: rand(0.22, 0.56), maxLife: 0.56,
      });
    }
  }

  private spawnShell(x: number, y: number, dir: number) {
    this.shells.push({ x, y, vx: -dir * rand(60, 130), vy: -rand(110, 190), angle: rand(0, 6), vAngle: rand(-14, 14), life: 0.8 });
  }

  private getActiveTargets(): RuntimeEnemy[] {
    const list = this.enemies.filter((e) => !e.dead);
    if (this.bossTriggered && this.boss && !this.boss.dead) list.push(this.boss);
    return list;
  }

  private explodeAt(x: number, y: number, radius: number, dmg: number, fromPlayer = true) {
    this.sfx.explode();
    this.shake = Math.max(this.shake, Math.min(5, radius > 80 ? 4.5 : 2.5));
    this.spawnParticles(x, y, "#f97316", 20, 320, 220, 6);
    this.spawnParticles(x, y, "#fde047", 12, 220, 80, 4);
    this.spawnParticles(x, y, "#475569", 8, 150, -60, 8);
    this.particles.push({ x, y, vx: 0, vy: 0, ring: true, r: 8, maxR: radius, color: "#fb923c", life: 0.28, maxLife: 0.28 });
    if (fromPlayer) {
      for (const e of this.getActiveTargets()) {
        const cx = e.x + e.w / 2;
        const cy = e.y + e.h / 2;
        if (dist(x, y, cx, cy) <= radius + Math.max(e.w, e.h) * 0.45) {
          this.damageEnemy(e, dmg, cx > x ? 1 : -1, true, "blast");
        }
      }
    } else if (dist(x, y, this.player.x + this.player.w / 2, this.player.y + this.player.h / 2) < radius + 14) {
      this.hurtPlayer(dmg, x < this.player.x ? 1 : -1, "enemy");
    }
    for (const t of this.traps) {
      if (t.type === "barrel" && t.hp > 0 && !t.dead && dist(x, y, t.x + t.w / 2, t.y + t.h / 2) < radius + 20) {
        t.hp = 0;
        t.dead = true;
        setTimeout(() => {
          if (this.state === "playing") this.explodeAt(t.x + t.w / 2, t.y + t.h / 2, 115, 95, true);
        }, 90);
      }
    }
  }

  // ---------------- 更新 ----------------
  private update(dt: number) {
    this.time += dt;
    this.stageTime += dt;
    if (this.bannerTimer > 0) this.bannerTimer -= dt;
    if (this.hitstop > 0) {
      this.hitstop -= dt;
      return;
    }
    this.updatePlatforms(dt);
    this.updatePlayer(dt);
    this.updateTraps(dt);
    this.updateBossTrigger();
    this.checkObjective();
    for (const e of this.enemies) if (!e.dead) this.updateEnemy(e, dt);
    if (this.bossTriggered && this.boss && !this.boss.dead) this.updateBoss(this.boss, dt);
    this.updateBullets(dt);
    this.updateMeteors(dt);
    this.updateEnemyBullets(dt);
    this.updatePickups(dt);
    this.updateEffects(dt);
    this.updateCamera(dt);
    if (this.player.hp <= 0 && this.state === "playing") this.gameOver();
  }

  private updatePlatforms(dt: number) {
    for (const pl of this.platforms) {
      pl.dx = 0;
      pl.dy = 0;
      if (pl.type === "moving") {
        const ox = pl.x;
        const oy = pl.y;
        pl.x = pl.baseX + Math.sin(this.time * pl.speed + pl.phase) * pl.rangeX;
        pl.y = pl.baseY + Math.cos(this.time * pl.speed + pl.phase) * pl.rangeY;
        pl.dx = pl.x - ox;
        pl.dy = pl.y - oy;
      } else if (pl.type === "crumble") {
        if (pl.state === "shaking") {
          pl.timer -= dt;
          if (pl.timer <= 0) {
            pl.state = "gone";
            pl.timer = 3;
            this.spawnParticles(pl.x + pl.w / 2, pl.y + 8, "#94a3b8", 8, 110);
          }
        } else if (pl.state === "gone") {
          pl.timer -= dt;
          if (pl.timer <= 0) pl.state = "idle";
        }
      }
    }
  }

  private updatePlayer(dt: number) {
    const p = this.player;
    const st = this.level;
    const ph = this.data.settings.physics;

    const left = this.keys["KeyA"] || this.keys["ArrowLeft"];
    const right = this.keys["KeyD"] || this.keys["ArrowRight"];
    const up = this.keys["KeyW"] || this.keys["ArrowUp"];
    const down = this.keys["KeyS"] || this.keys["ArrowDown"];
    const jumpPress = this.just["Space"] || this.just["KeyK"];
    const jumpHold = this.keys["Space"] || this.keys["KeyK"];
    const shootHold = this.keys["KeyJ"] || this.mouse.left;
    const guardHold = this.keys["KeyB"] || this.keys["KeyG"] || (p.rmbMode === "guard" && this.mouse.right);
    const meleePress = this.just["KeyU"] || this.just["KeyF"] || (p.rmbMode === "melee" && this.just["MouseRight"]);
    const dashPress = this.just["ShiftLeft"] || this.just["ShiftRight"] || this.just["KeyL"];

    if (this.just["KeyR"] || this.just["Tab"]) this.cycleWeapon(1);
    if (this.just["KeyH"] || this.just["KeyC"]) this.usePotion();
    if (this.just["KeyV"]) {
      p.rmbMode = p.rmbMode === "melee" ? "guard" : "melee";
      this.addFloat(p.x + p.w / 2, p.y - 16, p.rmbMode === "guard" ? "右键：格挡" : "右键：近战", "#e9d5ff", 13);
    }
    if (this.just["KeyT"]) p.autoLock = !p.autoLock;
    for (let i = 0; i < this.data.magics.length && i < 9; i++) {
      if (this.just[`Digit${i + 1}`]) this.castMagic(i);
    }

    // 格挡
    if (guardHold && p.dashTimer <= 0 && !p.onLadder) {
      if (!p.guarding) {
        p.guarding = true;
        p.guardTime = 0;
        this.sfx.guard();
      }
      p.guardTime += dt;
    } else {
      p.guarding = false;
      p.guardTime = 0;
    }

    // 计时器
    p.mp = Math.min(p.maxMp, p.mp + p.mpRegen * dt);
    p.invuln = Math.max(0, p.invuln - dt);
    p.hitFlash = Math.max(0, p.hitFlash - dt);
    p.shootCd = Math.max(0, p.shootCd - dt);
    p.recoilVisual = Math.max(0, p.recoilVisual - dt * 7);
    p.meleeCd = Math.max(0, p.meleeCd - dt);
    p.meleeActive = Math.max(0, p.meleeActive - dt);
    p.shootAnim = Math.max(0, p.shootAnim - dt);
    p.castAnim = Math.max(0, p.castAnim - dt);
    if (p.meleeComboReset > 0) {
      p.meleeComboReset -= dt;
      if (p.meleeComboReset <= 0) p.meleeCombo = 0;
    }
    p.dashCd = Math.max(0, p.dashCd - dt);
    p.dropTimer = Math.max(0, p.dropTimer - dt);
    p.buffRapid = Math.max(0, p.buffRapid - dt);
    for (const m of this.data.magics) p.magicCds[m.id] = Math.max(0, p.magicCds[m.id] - dt);

    // 梯子
    const pMidX = p.x + p.w / 2;
    let nearLadder = null as null | { x: number; y: number; w: number; h: number };
    for (const ld of st.ladders) {
      if (pMidX > ld.x - 6 && pMidX < ld.x + ld.w + 6 && p.y + p.h > ld.y + 2 && p.y < ld.y + ld.h) {
        nearLadder = ld;
        break;
      }
    }
    if (nearLadder && (up || (down && !p.onGround))) {
      if (!p.onLadder) {
        p.onLadder = true;
        p.vx = 0;
        p.vy = 0;
        p.jumpsLeft = p.maxJumps;
      }
    }
    if (!nearLadder) p.onLadder = false;

    // 冲刺
    if (dashPress && p.dashCd <= 0 && p.dashTimer <= 0) {
      p.dashTimer = ph.dashTime || 0.19;
      p.dashCd = p.dashCdBase;
      p.onLadder = false;
      p.guarding = false;
      p.dashDir = left ? -1 : right ? 1 : p.facing;
      p.facing = p.dashDir;
      p.vy = 0;
      this.sfx.dash();
      if (p.relics.dashbomb) {
        this.bullets.push({
          x: p.x + p.w / 2, y: p.y + p.h / 2, vx: -p.dashDir * 60, vy: -80,
          dmg: 48 * p.dmgMult, color: "#a855f7", weaponId: "rocket", pierce: 0,
          blast: 84, bounce: 0, homing: true, r: 8, life: 0.45, hitSet: new Set(),
        });
      }
    }

    if (p.dashTimer > 0) {
      p.dashTimer -= dt;
      p.vx = p.dashDir * (ph.dashSpeed || 680);
      p.vy = 0;
      if (Math.random() < 0.7) {
        this.afterimages.push({ x: p.x, y: p.y, w: p.w, h: p.h, facing: p.facing, life: 0.18, maxLife: 0.18 });
      }
    } else if (p.onLadder) {
      p.crouch = false;
      p.vx = (right ? 1 : 0) * 145 - (left ? 1 : 0) * 145;
      p.vy = (down ? 1 : 0) * (ph.ladderSpeed || 215) - (up ? 1 : 0) * (ph.ladderSpeed || 215);
      if (left) p.facing = -1;
      if (right) p.facing = 1;
      if (jumpPress) {
        p.onLadder = false;
        p.vy = p.jumpVel * 0.92;
        p.jumpsLeft = p.maxJumps - 1;
        this.sfx.jump(false);
      }
    } else {
      const moveDir = (right ? 1 : 0) - (left ? 1 : 0);
      p.crouch = down && p.onGround && moveDir === 0;
      const guardSlow = p.guarding ? 0.55 : 1;
      const targetVx = moveDir * p.moveSpeed * guardSlow * (p.buffRapid > 0 ? 1.18 : 1);
      const accel = p.onGround ? ph.moveAccelGround : ph.moveAccelAir;
      if (p.vx < targetVx) p.vx = Math.min(targetVx, p.vx + accel * dt);
      else if (p.vx > targetVx) p.vx = Math.max(targetVx, p.vx - accel * dt);
      if (moveDir !== 0) p.facing = moveDir;

      if (p.onGround) {
        p.coyote = ph.coyoteTime;
        p.jumpsLeft = p.maxJumps;
        p.spinAngle = 0;
      } else {
        p.coyote = Math.max(0, p.coyote - dt);
      }
      if (jumpPress) p.jumpBuffer = ph.jumpBuffer;
      else p.jumpBuffer = Math.max(0, p.jumpBuffer - dt);

      if (down && jumpPress && p.onGround) {
        p.dropTimer = 0.22;
        p.y += 4;
        p.onGround = false;
        p.jumpBuffer = 0;
      } else if (p.jumpBuffer > 0) {
        if (p.coyote > 0) {
          p.vy = p.jumpVel;
          p.onGround = false;
          p.coyote = 0;
          p.jumpBuffer = 0;
          p.jumpsLeft = p.maxJumps - 1;
          this.sfx.jump(false);
          this.spawnParticles(p.x + p.w / 2, p.y + p.h, "#cbd5e1", 5, 100, 120, 3);
        } else if (p.onWall !== 0 && !p.onGround) {
          p.vy = p.jumpVel * 0.94;
          p.vx = -p.onWall * 360;
          p.facing = -p.onWall;
          p.jumpsLeft = Math.max(1, p.maxJumps - 1);
          p.jumpBuffer = 0;
          this.sfx.jump(true);
        } else if (p.jumpsLeft > 0) {
          p.vy = p.jumpVel * 0.9;
          p.jumpsLeft -= 1;
          p.jumpBuffer = 0;
          p.spinAngle = 0.01;
          this.sfx.jump(true);
          this.particles.push({ x: p.x + p.w / 2, y: p.y + p.h, vx: 0, vy: 0, ring: true, r: 4, maxR: 28, color: "#38bdf8", life: 0.22, maxLife: 0.22 });
        }
      }
      if (!jumpHold && p.vy < -240) p.vy *= 0.85;
      p.vy += ph.gravity * dt;
      if (p.onWall !== 0 && p.vy > 150 && (left || right)) p.vy = 150;
      if (p.vy > ph.maxFallSpeed) p.vy = ph.maxFallSpeed;
    }

    this.moveEntity(p, dt, true);
    if (this.bossTriggered && this.boss && !this.boss.dead && p.x < this.boss.arenaX) p.x = this.boss.arenaX;
    if (p.y > st.groundY + 280) {
      this.hurtPlayer(16, 0, "trap");
      p.x = Math.max(80, p.x - 160);
      p.y = st.groundY - 140;
      p.vy = -260;
    }

    // 自动锁敌
    p.lockedTarget = null;
    if (p.autoLock) {
      let bestD = 540;
      for (const e of this.getActiveTargets()) {
        const d = dist(p.x + p.w / 2, p.y + p.h / 2, e.x + e.w / 2, e.y + e.h / 2);
        if (d < bestD) {
          bestD = d;
          p.lockedTarget = e;
        }
      }
    }

    // 瞄准
    if (up && (left || right)) p.aimAngle = p.facing > 0 ? -Math.PI / 4 : (-Math.PI * 3) / 4;
    else if (up) p.aimAngle = -Math.PI / 2;
    else if (down && !p.onGround) p.aimAngle = Math.PI / 2;
    else if (p.autoLock && p.lockedTarget) {
      p.aimAngle = Math.atan2(
        p.lockedTarget.y + p.lockedTarget.h / 2 - (p.y + 18),
        p.lockedTarget.x + p.lockedTarget.w / 2 - (p.x + p.w / 2)
      );
      p.facing = Math.cos(p.aimAngle) >= 0 ? 1 : -1;
    } else if (this.mouse.active && this.mouse.left) {
      p.aimAngle = Math.atan2(this.mouse.y + this.camY - (p.y + 18), this.mouse.x + this.camX - (p.x + p.w / 2));
      p.facing = Math.cos(p.aimAngle) >= 0 ? 1 : -1;
    } else {
      p.aimAngle = p.facing > 0 ? 0 : Math.PI;
    }

    if (shootHold && p.shootCd <= 0) this.fireWeapon();
    if (meleePress && p.meleeCd <= 0) this.performMelee();

    // 动画
    if (Math.abs(p.vx) > 25 && p.onGround) p.animTime += dt * 11;
    else if (p.onLadder && Math.abs(p.vy) > 10) p.animTime += dt * 9;
    if (p.spinAngle > 0 && !p.onGround) {
      p.spinAngle += dt * 14;
      if (p.spinAngle > Math.PI * 2) p.spinAngle = 0;
    }
    let sx = p.x + p.w / 2 - p.facing * 4;
    let sy = p.y + (p.crouch ? 19 : 13);
    for (let i = 0; i < p.scarf.length; i++) {
      const n = p.scarf[i];
      n.x += (sx - n.x) * Math.min(1, dt * 22) - p.facing * 2.2;
      n.y += (sy - n.y) * Math.min(1, dt * 22) + Math.sin(this.time * 12 + i) * 0.7;
      sx = n.x;
      sy = n.y;
    }

    const nextKey = this.playerAnimKey();
    if (nextKey !== p.clipKey) {
      p.clipKey = nextKey;
      p.clipTime = 0;
    } else {
      p.clipTime += dt;
    }
  }

  private playerAnimKey(): string {
    const p = this.player;
    if (p.hp <= 0) return "death";
    if (p.hitFlash > 0) return "hurt";
    if (p.dashTimer > 0) return "dash";
    if (p.onLadder) return "ladder";
    if (p.guarding) return "guard";
    if (p.meleeActive > 0) return "melee";
    if (p.castAnim > 0) return "cast";
    if (p.shootAnim > 0) return "shoot";
    if (p.crouch) return "crouch";
    if (!p.onGround) return p.vy < 0 ? "jump" : "fall";
    if (Math.abs(p.vx) > 25) return "run";
    return "idle";
  }

  private moveEntity(e: { x: number; y: number; w: number; h: number; vx: number; vy: number; onGround: boolean; onWall?: number; dropTimer?: number }, dt: number, isPlayer: boolean) {
    e.x += e.vx * dt;
    if (e.onWall !== undefined) e.onWall = 0;
    for (const pl of this.platforms) {
      if (pl.type !== "solid") continue;
      if (aabb(e, pl)) {
        if (e.vx > 0) {
          e.x = pl.x - e.w;
          e.vx = 0;
          if (e.onWall !== undefined) e.onWall = 1;
        } else if (e.vx < 0) {
          e.x = pl.x + pl.w;
          e.vx = 0;
          if (e.onWall !== undefined) e.onWall = -1;
        }
      }
    }
    const prevBottom = e.y + e.h;
    e.y += e.vy * dt;
    e.onGround = false;
    for (const pl of this.platforms) {
      if (pl.type === "crumble" && pl.state === "gone") continue;
      const isOneWay = pl.type === "oneway" || pl.type === "moving" || pl.type === "crumble";
      if (isOneWay) {
        if (isPlayer && (e.dropTimer ?? 0) > 0) continue;
        if (
          e.vy >= 0 &&
          prevBottom <= pl.y + 12 &&
          e.x + e.w > pl.x + 2 &&
          e.x < pl.x + pl.w - 2 &&
          e.y + e.h >= pl.y &&
          e.y + e.h <= pl.y + pl.h + 18
        ) {
          e.y = pl.y - e.h;
          e.vy = 0;
          e.onGround = true;
          if (pl.type === "moving") {
            e.x += pl.dx;
            e.y += pl.dy;
          }
          if (pl.type === "crumble" && pl.state === "idle" && isPlayer) {
            pl.state = "shaking";
            pl.timer = 0.6;
          }
        }
      } else if (aabb(e, pl)) {
        if (e.vy > 0) {
          e.y = pl.y - e.h;
          e.vy = 0;
          e.onGround = true;
        } else if (e.vy < 0) {
          e.y = pl.y + pl.h;
          e.vy = 0;
        }
      }
    }
  }

  // ---------------- 战斗 ----------------
  private cycleWeapon(dir: number) {
    const p = this.player;
    for (let i = 1; i <= this.data.weapons.length; i++) {
      const ni = (p.weaponIdx + dir * i + this.data.weapons.length) % this.data.weapons.length;
      const w = this.data.weapons[ni];
      if (p.unlocked[w.id] && (w.infinite || p.ammo[w.id] > 0)) {
        p.weaponIdx = ni;
        return;
      }
    }
  }

  private usePotion() {
    const p = this.player;
    if (p.potions <= 0) {
      this.addFloat(p.x + p.w / 2, p.y - 12, "血瓶已用完!", "#fca5a5", 13);
      return;
    }
    if (p.hp >= p.maxHp) {
      this.addFloat(p.x + p.w / 2, p.y - 12, "生命值已满", "#86efac", 13);
      return;
    }
    p.potions -= 1;
    const heal = Math.round(p.maxHp * 0.55);
    p.hp = Math.min(p.maxHp, p.hp + heal);
    p.invuln = Math.max(p.invuln, 0.55);
    this.sfx.heal();
    this.spawnParticles(p.x + p.w / 2, p.y + p.h / 2, "#4ade80", 18, 200, -100, 5);
    this.addFloat(p.x + p.w / 2, p.y - 14, `+${heal} HP`, "#4ade80", 17);
  }

  private hurtPlayer(dmg: number, knockDir = 0, sourceType: string = "enemy") {
    const p = this.player;
    if (p.invuln > 0 || p.dashTimer > 0 || this.state !== "playing") return;
    if (p.guarding) {
      this.sfx.block();
      const pushDir = knockDir || -p.facing;
      if (sourceType === "trap") {
        p.vx = pushDir * 370;
        p.vy = -270;
        p.onGround = false;
        p.invuln = 0.65;
        this.spawnParticles(p.x + p.w / 2, p.y + p.h / 2, "#c084fc", 14, 240, 120, 4);
        this.addFloat(p.x + p.w / 2, p.y - 14, "格挡击退!", "#e9d5ff", 15);
        return;
      }
      p.mp = Math.min(p.maxMp, p.mp + 8);
      p.vx = pushDir * 190;
      p.invuln = 0.45;
      this.spawnParticles(p.x + p.w / 2 + p.facing * 14, p.y + p.h / 2, "#38bdf8", 10, 180, 80, 4);
      this.addFloat(p.x + p.w / 2, p.y - 12, "格挡!", "#7dd3fc", 14);
      return;
    }
    this.sfx.hurt();
    this.shake = Math.max(this.shake, 4);
    p.invuln = p.def.invulnTime ?? 1.15;
    p.hitFlash = 0.25;
    if (knockDir) {
      p.vx = knockDir * (sourceType === "trap" ? 300 : 220);
      p.vy = -210;
    }
    let rem = dmg;
    if (p.shield > 0) {
      const absorb = Math.min(p.shield, rem);
      p.shield -= absorb;
      rem -= absorb;
    }
    p.hp = Math.max(0, p.hp - rem);
    this.addFloat(p.x + p.w / 2, p.y - 8, rem > 0 ? `-${rem}` : "护罩吸收!", rem > 0 ? "#f87171" : "#c084fc", 16);
    this.spawnParticles(p.x + p.w / 2, p.y + p.h / 2, rem > 0 ? "#ef4444" : "#c084fc", 12, 200);
    if (p.hp <= 0) {
      p.deathTimer = 0.8;
      this.gameOver();
    }
  }

  private damageEnemy(e: RuntimeEnemy, rawDmg: number, hitDir: number, bypassShield = false, source = "bullet") {
    if (e.dead) return;
    const p = this.player;
    if ((e.def.shielded || (e.isBoss && e.def.shielded)) && !bypassShield && hitDir !== e.facing) {
      this.sfx.deflect();
      this.spawnParticles(e.x + (e.facing > 0 ? e.w : 0), e.y + e.h / 2, "#93c5fd", 6, 150);
      this.addFloat(e.x + e.w / 2, e.y - 6, "格挡!", "#93c5fd", 12);
      return;
    }
    let dmg = rawDmg;
    if (p.relics.frostbite && (e.freezeTimer > 0 || e.slowTimer > 0)) dmg *= 1.3;
    const isCrit = Math.random() < p.critChance;
    if (isCrit) dmg *= p.critMult;
    dmg = Math.max(1, Math.round(dmg));
    e.hp -= dmg;
    e.hitFlash = 0.14;
    if (p.relics.frostbite && source === "bullet") e.slowTimer = Math.max(e.slowTimer, 2);
    if (!e.isBoss && !e.def.stationary) {
      e.vx += hitDir * (source === "melee" ? 230 : 80);
      if (source === "melee") e.vy = Math.min(e.vy, -130);
    }
    if (isCrit && p.relics.vampiric && source === "bullet") {
      p.hp = Math.min(p.maxHp, p.hp + 4 * p.relics.vampiric);
    }
    this.sfx.hit();
    this.addFloat(e.x + e.w / 2 + rand(-10, 10), e.y - 6, isCrit ? `${dmg}!` : `${dmg}`, isCrit ? "#fde047" : "#ffffff", isCrit ? 17 : 13);
    this.spawnParticles(e.x + e.w / 2, e.y + e.h / 2, isCrit ? "#fde047" : "#f87171", isCrit ? 8 : 5, 180);
    if (source === "bullet" && p.relics.explosive && Math.random() < 0.38) {
      this.explodeAt(e.x + e.w / 2, e.y + e.h / 2, 58, 24 * p.relics.explosive, true);
    }
    if (e.hp <= 0) this.killEnemy(e, source);
  }

  private killEnemy(e: RuntimeEnemy, source: string) {
    e.dead = true;
    const p = this.player;
    p.kills += 1;
    p.score += e.def.score;
    p.gold += e.def.gold;
    p.mp = Math.min(p.maxMp, p.mp + (source === "melee" ? 18 : 7));
    if (source === "melee" && p.relics.vampiric) {
      p.hp = Math.min(p.maxHp, p.hp + 10 * p.relics.vampiric);
    }
    this.killCount += 1;
    if (e.isBoss) {
      this.bossDefeated = true;
      this.portalActive = true;
      this.hitstop = 0.1;
      this.shake = 5;
      for (let i = 0; i < 6; i++) {
        setTimeout(() => {
          if (this.state === "playing") this.explodeAt(e.x + rand(0, e.w), e.y + rand(0, e.h), 90, 0, true);
        }, i * 140);
      }
      this.sfx.clear();
      this.showBanner("首领击破！进入右侧传送门强化", 3.2);
      for (let i = 0; i < 6; i++) {
        this.spawnPickup(e.x + e.w / 2 + rand(-50, 50), e.y + e.h / 2, i === 0 ? "potion" : i % 2 === 0 ? "gold" : "medkit");
      }
    } else {
      this.hitstop = Math.max(this.hitstop, source === "melee" ? 0.032 : 0.012);
      this.sfx.explode();
      this.spawnParticles(e.x + e.w / 2, e.y + e.h / 2, "#f97316", 14, 240, 300, 5);
      const r = Math.random();
      if (r < 0.22) this.spawnPickup(e.x + e.w / 2, e.y + e.h / 2, "gold");
      else if (r < 0.36) this.spawnPickup(e.x + e.w / 2, e.y + e.h / 2, "mp");
      else if (r < 0.48) this.spawnPickup(e.x + e.w / 2, e.y + e.h / 2, "potion");
      else if (r < 0.58) this.spawnPickup(e.x + e.w / 2, e.y + e.h / 2, "medkit");
      else if (r < 0.67) this.spawnPickup(e.x + e.w / 2, e.y + e.h / 2, "weapon");
      else if (r < 0.74) this.spawnPickup(e.x + e.w / 2, e.y + e.h / 2, "shield");
    }
  }

  private spawnPickup(x: number, y: number, kind: string, amount = 0) {
    this.pickups.push({
      x: x - 12, y: y - 12, w: 24, h: 24,
      vx: rand(-85, 85), vy: rand(-230, -130),
      kind, amount, bob: rand(0, 6), life: 24, onGround: false, onWall: 0,
    });
  }

  private collectPickup(pk: Pickup) {
    const p = this.player;
    this.sfx.pickup();
    if (pk.kind === "potion") {
      if (p.potions < p.maxPotions) {
        p.potions += 1;
        this.addFloat(p.x + p.w / 2, p.y - 10, "+1 血瓶", "#4ade80", 15);
      } else {
        p.hp = Math.min(p.maxHp, p.hp + 35);
        this.addFloat(p.x + p.w / 2, p.y - 10, "+35 HP", "#4ade80", 15);
      }
    } else if (pk.kind === "medkit") {
      p.hp = Math.min(p.maxHp, p.hp + 38);
      this.addFloat(p.x + p.w / 2, p.y - 10, "+38 HP", "#4ade80", 15);
    } else if (pk.kind === "mp") {
      p.mp = Math.min(p.maxMp, p.mp + 42);
      this.addFloat(p.x + p.w / 2, p.y - 10, "+42 MP", "#38bdf8", 15);
    } else if (pk.kind === "shield") {
      p.shield += 32;
      this.addFloat(p.x + p.w / 2, p.y - 10, "+32 护罩", "#c084fc", 15);
    } else if (pk.kind === "gold") {
      const amt = pk.amount || randInt(20, 38);
      p.gold += amt;
      p.score += amt * 5;
      this.addFloat(p.x + p.w / 2, p.y - 10, `+${amt} 金币`, "#fbbf24", 15);
    } else if (pk.kind === "weapon") {
      const locked = this.data.weapons.filter((w) => !p.unlocked[w.id]);
      const chosen = locked.length > 0 ? locked[randInt(0, locked.length - 1)] : this.data.weapons[randInt(1, this.data.weapons.length - 1)];
      const wasLocked = !p.unlocked[chosen.id];
      p.unlocked[chosen.id] = true;
      p.ammo[chosen.id] = Math.min(chosen.maxAmmo, (p.ammo[chosen.id] || 0) + Math.ceil(chosen.maxAmmo * 0.65));
      if (wasLocked) p.weaponIdx = this.data.weapons.indexOf(chosen);
      this.addFloat(p.x + p.w / 2, p.y - 14, `${wasLocked ? "解锁" : "补给"} ${chosen.name}!`, chosen.color, 16);
    }
  }

  private fireWeapon() {
    const p = this.player;
    if (p.guarding) return;
    const w = this.data.weapons[p.weaponIdx];
    if (!w) return;
    if (!w.infinite && p.ammo[w.id] <= 0) {
      p.weaponIdx = 0;
      return;
    }
    const rateScale = p.fireRateMult * (p.buffRapid > 0 ? 0.62 : 1);
    p.shootCd = w.rate * rateScale;
    p.recoilVisual = 1;
    p.shootAnim = 0.12;
    if (!w.infinite) {
      p.ammo[w.id] -= 1;
      if (p.ammo[w.id] <= 0) p.weaponIdx = 0;
    }
    this.sfx.shoot(w.id);
    const gunX = p.x + p.w / 2 + Math.cos(p.aimAngle) * 20;
    const gunY = p.y + (p.crouch ? 24 : 18) + Math.sin(p.aimAngle) * 20;
    const totalPellets = w.pellets + (p.relics.multishot || 0);
    const dmgScale = p.dmgMult * (p.relics.multishot ? 0.88 : 1);
    for (let i = 0; i < totalPellets; i++) {
      const ang = p.aimAngle + rand(-w.spread, w.spread) + (totalPellets > w.pellets ? (i - (totalPellets - 1) / 2) * 0.06 : 0);
      this.bullets.push({
        x: gunX, y: gunY,
        vx: Math.cos(ang) * w.speed, vy: Math.sin(ang) * w.speed,
        dmg: w.damage * dmgScale, color: w.color, weaponId: w.id,
        pierce: w.pierce, blast: w.blast, bounce: w.bounce,
        homing: !!w.homing, r: w.id === "rocket" ? 7 : w.id === "railgun" ? 5 : 4,
        life: w.id === "shotgun" ? 0.36 : 1.35, hitSet: new Set(),
      });
    }
    this.spawnParticles(gunX, gunY, w.color, 4, 140, 0, 3);
    if (w.id === "rifle" || w.id === "shotgun") this.spawnShell(p.x + p.w / 2, p.y + 18, p.facing);
    if (!p.onGround && Math.sin(p.aimAngle) > 0.65 && w.recoil > 100) p.vy = Math.min(p.vy, -170);
    if (w.recoil >= 130) this.shake = Math.max(this.shake, 1.8);
  }

  private performMelee() {
    const p = this.player;
    p.meleeCd = p.meleeCooldown * p.fireRateMult;
    p.meleeActive = 0.16;
    p.meleeCombo = (p.meleeCombo % 3) + 1;
    p.meleeComboReset = 0.75;
    p.meleeAngle = p.aimAngle;
    p.castAnim = 0;
    const cx = p.x + p.w / 2 + Math.cos(p.meleeAngle) * (p.meleeRange * 0.55);
    const cy = p.y + p.h / 2 + Math.sin(p.meleeAngle) * (p.meleeRange * 0.4);
    const r = p.meleeRange * (p.meleeCombo === 3 ? 1.2 : 1);
    const dmg = p.meleeDamage[Math.min(2, p.meleeCombo - 1)] * p.meleeMult * p.dmgMult;
    for (const e of this.getActiveTargets()) {
      if (dist(cx, cy, e.x + e.w / 2, e.y + e.h / 2) <= r + Math.max(e.w, e.h) * 0.45) {
        this.damageEnemy(e, dmg, e.x + e.w / 2 > p.x + p.w / 2 ? 1 : -1, true, "melee");
      }
    }
    for (const cr of this.crates) {
      if (!cr.dead && dist(cx, cy, cr.x + cr.w / 2, cr.y + cr.h / 2) <= r + 24) this.damageCrate(cr, 99);
    }
    for (const t of this.traps) {
      if (t.type === "barrel" && t.hp > 0 && !t.dead && dist(cx, cy, t.x + t.w / 2, t.y + t.h / 2) <= r + 24) {
        t.hp = 0;
        t.dead = true;
        this.explodeAt(t.x + t.w / 2, t.y + t.h / 2, 115, 95, true);
      }
    }
    for (let i = this.enemyBullets.length - 1; i >= 0; i--) {
      const eb = this.enemyBullets[i];
      if (dist(cx, cy, eb.x, eb.y) <= r + 16) {
        this.sfx.deflect();
        p.mp = Math.min(p.maxMp, p.mp + 12);
        this.spawnParticles(eb.x, eb.y, "#67e8f9", 8, 200, 0, 3);
        this.addFloat(eb.x, eb.y - 10, "弹反! +12MP", "#67e8f9", 13);
        this.bullets.push({
          x: eb.x, y: eb.y, vx: -eb.vx * 1.5, vy: -eb.vy * 1.5,
          dmg: (p.meleeRange > 72 ? 56 : 32) * p.dmgMult, color: "#67e8f9",
          weaponId: "deflect", pierce: 1, blast: 0, bounce: 0, homing: false,
          r: 6, life: 1, hitSet: new Set(),
        });
        this.enemyBullets.splice(i, 1);
      }
    }
  }

  private castMagic(idx: number) {
    const p = this.player;
    const m = this.data.magics[idx];
    if (!m || p.magicCds[m.id] > 0) return;
    if (p.mp < m.mp) {
      this.addFloat(p.x + p.w / 2, p.y - 14, "MP不足!", "#38bdf8", 13);
      return;
    }
    p.mp -= m.mp;
    p.magicCds[m.id] = m.cooldown;
    p.castAnim = 0.3;
    this.sfx.magic(m.kind);
    const cx = p.x + p.w / 2;
    const cy = p.y + p.h / 2;
    const dmg = m.damage * p.magicMult;

    if (m.kind === "fireball" || m.kind === "custom") {
      const ang = p.aimAngle;
      this.bullets.push({
        x: cx + Math.cos(ang) * 18, y: cy + Math.sin(ang) * 18,
        vx: Math.cos(ang) * 640, vy: Math.sin(ang) * 640,
        dmg, color: m.color, weaponId: "fireball", pierce: 0, blast: m.radius,
        bounce: 0, homing: false, r: 12, life: 1.4, hitSet: new Set(),
      });
    } else if (m.kind === "lightning") {
      const nearby = this.getActiveTargets()
        .filter((e) => dist(cx, cy, e.x + e.w / 2, e.y + e.h / 2) < m.radius)
        .sort((a, b) => dist(cx, cy, a.x, a.y) - dist(cx, cy, b.x, b.y))
        .slice(0, m.count);
      let prevX = cx;
      let prevY = cy;
      if (nearby.length === 0) {
        this.beams.push({ x1: cx, y1: cy, x2: cx + p.facing * 260, y2: cy - 30, color: m.color, life: 0.28 });
      } else {
        for (const e of nearby) {
          const ex = e.x + e.w / 2;
          const ey = e.y + e.h / 2;
          this.beams.push({ x1: prevX, y1: prevY, x2: ex, y2: ey, color: m.color, life: 0.32 });
          this.damageEnemy(e, dmg, ex > prevX ? 1 : -1, true, "magic");
          e.slowTimer = Math.max(e.slowTimer, 1.5);
          prevX = ex;
          prevY = ey;
        }
      }
    } else if (m.kind === "frost") {
      this.particles.push({ x: cx, y: cy, vx: 0, vy: 0, ring: true, r: 16, maxR: m.radius, color: m.color, life: 0.4, maxLife: 0.4 });
      this.spawnParticles(cx, cy, "#a5f3fc", 30, 320, 40, 5);
      for (const e of this.getActiveTargets()) {
        if (dist(cx, cy, e.x + e.w / 2, e.y + e.h / 2) < m.radius) {
          this.damageEnemy(e, dmg, e.x > cx ? 1 : -1, true, "magic");
          e.freezeTimer = e.isBoss ? 1.5 : 3.8;
        }
      }
      this.enemyBullets = this.enemyBullets.filter((eb) => dist(cx, cy, eb.x, eb.y) > m.radius);
    } else if (m.kind === "homing") {
      for (let i = 0; i < m.count; i++) {
        const spreadAng = -Math.PI / 2 + (i - (m.count - 1) / 2) * 0.36;
        this.bullets.push({
          x: cx, y: cy - 10,
          vx: Math.cos(spreadAng) * 420, vy: Math.sin(spreadAng) * 420,
          dmg, color: m.color, weaponId: "homing", pierce: 0, blast: m.radius,
          bounce: 0, homing: true, r: 6, life: 2.4, hitSet: new Set(),
        });
      }
      this.addFloat(cx, p.y - 16, "追踪魔弹齐射!", m.color, 14);
    } else if (m.kind === "vampire") {
      const nearby = this.getActiveTargets()
        .filter((e) => dist(cx, cy, e.x + e.w / 2, e.y + e.h / 2) < m.radius)
        .sort((a, b) => dist(cx, cy, a.x, a.y) - dist(cx, cy, b.x, b.y))
        .slice(0, m.count);
      let totalHeal = m.heal || 14;
      for (const e of nearby) {
        const ex = e.x + e.w / 2;
        const ey = e.y + e.h / 2;
        this.beams.push({ x1: cx, y1: cy, x2: ex, y2: ey, color: "#f43f5e", life: 0.42 });
        this.damageEnemy(e, dmg, ex > cx ? 1 : -1, true, "magic");
        totalHeal += 16;
      }
      p.hp = Math.min(p.maxHp, p.hp + totalHeal);
      this.sfx.heal();
      this.spawnParticles(cx, cy, "#f43f5e", 18, 190, -60, 4);
      this.addFloat(cx, p.y - 16, `吸血 +${totalHeal} HP`, "#fb7185", 16);
    } else if (m.kind === "aegis") {
      p.shield = Math.min(120, p.shield + (m.shield || 60));
      this.particles.push({ x: cx, y: cy, vx: 0, vy: 0, ring: true, r: 12, maxR: m.radius, color: m.color, life: 0.35, maxLife: 0.35 });
      this.spawnParticles(cx, cy, "#d8b4fe", 20, 240, 20, 4);
      this.enemyBullets = this.enemyBullets.filter((eb) => dist(cx, cy, eb.x, eb.y) > m.radius);
      for (const e of this.getActiveTargets()) {
        if (dist(cx, cy, e.x + e.w / 2, e.y + e.h / 2) < m.radius && !e.isBoss && !e.def.stationary) {
          e.vx = (e.x + e.w / 2 >= cx ? 1 : -1) * 340;
          e.vy = -220;
        }
      }
      this.addFloat(cx, p.y - 16, `圣盾护罩 +${m.shield}`, "#d8b4fe", 16);
    } else if (m.kind === "meteor") {
      this.showBanner("末日天罚降临！", 1.3);
      for (let i = 0; i < m.count; i++) {
        const mx = this.camX + rand(80, this.viewW - 80);
        this.meteors.push({
          x: mx - 140, y: this.camY - 90 - i * 45,
          vx: 260, vy: 760, targetY: this.level.groundY - 8,
          dmg, delay: i * 0.09,
        });
      }
      this.shake = Math.max(this.shake, 4.5);
    }
  }

  private damageCrate(cr: RuntimeCrate, dmg: number) {
    cr.hp -= dmg;
    this.spawnParticles(cr.x + cr.w / 2, cr.y + cr.h / 2, "#d97706", 7, 150, 300, 4);
    if (cr.hp <= 0) {
      cr.dead = true;
      this.sfx.hit();
      this.spawnPickup(cr.x + cr.w / 2, cr.y + cr.h / 2, cr.kind === "supply" ? (Math.random() < 0.5 ? "shield" : "mp") : cr.kind);
    }
  }

  // ---------------- 敌人 ----------------
  private updateEnemy(e: RuntimeEnemy, dt: number) {
    if (e.hitFlash > 0) e.hitFlash -= dt;
    if (e.attackFlash > 0) e.attackFlash -= dt;
    if (e.freezeTimer > 0) {
      e.freezeTimer -= dt;
      return;
    }
    const slow = e.slowTimer > 0 ? 0.5 : 1;
    if (e.slowTimer > 0) e.slowTimer -= dt;
    e.anim += dt * 7 * slow;
    const p = this.player;
    const def = e.def;
    const dx = p.x + p.w / 2 - (e.x + e.w / 2);
    const dy = p.y + p.h / 2 - (e.y + e.h / 2);
    const d = Math.hypot(dx, dy);
    if (d > (def.aggroRange ?? 820)) {
      const idleAI = def.ai ?? "chaser";
      if (e.spawn.patrolRange > 0 && idleAI !== "turret" && idleAI !== "stationary") {
        if (e.x <= e.spawn.x - e.spawn.patrolRange) e.facing = 1;
        else if (e.x >= e.spawn.x + e.spawn.patrolRange) e.facing = -1;
        if (def.flying) {
          e.y = e.baseY + Math.sin(this.time * 2 + e.spawn.x * 0.02) * 12;
        } else {
          e.vx = e.facing * def.speed * 0.35 * slow;
          e.vy += this.data.settings.physics.gravity * dt;
          this.moveEntity(e, dt, false);
        }
      } else {
        e.vx *= 0.8;
      }
      this.updateEnemyAnim(e, dt);
      return;
    }
    e.facing = dx >= 0 ? 1 : -1;
    e.aiTimer -= dt * slow;
    const ai = def.ai ?? "chaser";

    if (ai === "rusher") {
      if (d > (def.attackRange ?? 48)) {
        e.vx = e.facing * def.speed * slow;
        if (e.onGround && e.onWall !== 0) e.vy = -450;
      } else {
        e.vx *= 0.8;
        if (e.aiTimer <= 0) {
          e.aiTimer = def.attackCooldown ?? 1.25;
          e.vx = e.facing * 230;
          e.attackFlash = 0.2;
          if (d < 54) this.hurtPlayer(e.damage, e.facing, "enemy");
        }
      }
    } else if (ai === "rifle") {
      if (d < 160) e.vx = -e.facing * def.speed * 0.8 * slow;
      else if (d > 380) e.vx = e.facing * def.speed * slow;
      else e.vx *= 0.8;
      if (e.burstLeft > 0) {
        e.burstTimer -= dt;
        if (e.burstTimer <= 0) {
          this.enemyShootAt(e, p, def.projectileSpeed ?? 355);
          e.burstLeft -= 1;
          e.burstTimer = 0.16;
        }
      } else if (e.aiTimer <= 0 && d < (def.attackRange ?? 520)) {
        e.burstLeft = def.burst ?? 1;
        e.burstTimer = 0;
        e.aiTimer = def.attackCooldown ?? 1.85;
      }
    } else if (ai === "shield") {
      e.vx = e.facing * def.speed * slow;
      if (d < (def.attackRange ?? 52) && e.aiTimer <= 0) {
        this.hurtPlayer(e.damage, e.facing, "enemy");
        e.aiTimer = def.attackCooldown ?? 1.35;
        e.attackFlash = 0.2;
      }
    } else if (ai === "grenadier") {
      if (d < 200) e.vx = -e.facing * def.speed * slow;
      else if (d > 420) e.vx = e.facing * def.speed * slow;
      else e.vx *= 0.8;
      if (e.aiTimer <= 0 && d < (def.attackRange ?? 500)) {
        this.enemyLob(e, p);
        e.aiTimer = def.attackCooldown ?? 2.3;
      }
    } else if (ai === "drone") {
      const targetX = p.x + p.w / 2 - e.facing * 185;
      const targetY = e.baseY + Math.sin(this.time * 3 + e.x * 0.02) * 34;
      e.vx += clamp((targetX - e.x) * 2.4, -170, 170) * dt * slow;
      e.vx = clamp(e.vx, -150, 150);
      e.y += (targetY - e.y) * Math.min(1, dt * 3 * slow);
      e.x += e.vx * dt;
      if (e.aiTimer <= 0 && d < (def.attackRange ?? 520)) {
        this.enemyShootAt(e, p, def.projectileSpeed ?? 330);
        e.aiTimer = def.attackCooldown ?? 1.7;
      }
      this.updateEnemyAnim(e, dt);
      return;
    } else if (ai === "turret") {
      e.aimAngle = Math.atan2(dy, dx);
      if (e.aiTimer <= 0 && d < (def.attackRange ?? 540)) {
        const ang = e.aimAngle;
        this.enemyBullets.push({
          x: e.x + e.w / 2 + Math.cos(ang) * 20,
          y: e.y + 12 + Math.sin(ang) * 20,
          vx: Math.cos(ang) * (def.projectileSpeed ?? 390),
          vy: Math.sin(ang) * (def.projectileSpeed ?? 390),
          r: def.projectileRadius ?? 5, dmg: e.damage,
          color: def.projectileColor ?? "#facc15", life: def.projectileLife ?? 2.1,
        });
        e.aiTimer = def.attackCooldown ?? 1.25;
        e.attackFlash = 0.15;
      }
      this.updateEnemyAnim(e, dt);
      return;
    } else if (ai === "stationary") {
      if (d < 60) this.hurtPlayer(e.damage, e.facing, "enemy");
      this.updateEnemyAnim(e, dt);
      return;
    } else {
      // chaser
      if (d > (def.attackRange ?? 50)) e.vx = e.facing * def.speed * slow;
      else {
        e.vx *= 0.8;
        if (e.aiTimer <= 0) {
          e.aiTimer = def.attackCooldown ?? 1.2;
          this.hurtPlayer(e.damage, e.facing, "enemy");
        }
      }
    }

    e.vy += this.data.settings.physics.gravity * dt;
    this.moveEntity(e, dt, false);
    if (aabb(e, p) && ai !== "rifle" && ai !== "grenadier" && e.aiTimer <= 0) {
      this.hurtPlayer(e.damage, e.facing, "enemy");
      e.aiTimer = 0.9;
    }
    this.updateEnemyAnim(e, dt);
  }

  private updateEnemyAnim(e: RuntimeEnemy, dt: number) {
    let key = "idle";
    if (e.hitFlash > 0) key = "hurt";
    else if (e.attackFlash > 0 || e.burstLeft > 0) key = "shoot";
    else if (Math.abs(e.vx) > 10) key = "run";
    if (key !== e.clipKey) {
      e.clipKey = key;
      e.clipTime = 0;
    } else {
      e.clipTime += dt;
    }
  }

  private enemyShootAt(e: RuntimeEnemy, p: PlayerState, speed: number) {
    const ang = Math.atan2(p.y + p.h / 2 - (e.y + 18), p.x + p.w / 2 - (e.x + e.w / 2));
    this.enemyBullets.push({
      x: e.x + e.w / 2 + e.facing * 14, y: e.y + 18,
      vx: Math.cos(ang) * speed, vy: Math.sin(ang) * speed,
      r: e.def.projectileRadius ?? 5, dmg: e.damage,
      color: e.def.projectileColor ?? "#f87171", life: e.def.projectileLife ?? 2.4,
      freeze: e.def.projectileColor === "#7dd3fc",
    });
    e.attackFlash = 0.14;
  }

  private enemyLob(e: RuntimeEnemy, p: PlayerState) {
    const dx = p.x + p.w / 2 - (e.x + e.w / 2);
    this.enemyBullets.push({
      x: e.x + e.w / 2, y: e.y + 12,
      vx: e.facing * clamp(Math.abs(dx) * 0.85, 150, 340), vy: -410,
      grav: e.def.projectileGravity ?? 880, r: e.def.projectileRadius ?? 7,
      dmg: e.damage, color: e.def.projectileColor ?? "#fb923c",
      life: e.def.projectileLife ?? 1.6, grenade: true,
    });
    e.attackFlash = 0.16;
  }

  private updateBoss(b: RuntimeBoss, dt: number) {
    if (b.hitFlash > 0) b.hitFlash -= dt;
    if (b.freezeTimer > 0) {
      b.freezeTimer -= dt;
      return;
    }
    b.anim += dt * 6;
    const p = this.player;
    const bx = b.x + b.w / 2;
    const by = b.y + b.h / 2;
    const px = p.x + p.w / 2;
    const py = p.y + p.h / 2;
    b.facing = px >= bx ? 1 : -1;

    if (b.phase === 1 && b.hp < b.maxHp * b.phase2At) {
      b.phase = 2;
      this.shake = 4.5;
      this.showBanner(`${b.name} 进入狂暴二阶段！`, 2);
      this.spawnParticles(bx, by, "#ef4444", 24, 300, 120, 6);
    }
    const pace = b.phase === 2 ? 0.78 : 1;
    b.aiTimer -= dt;

    if (b.flying) {
      const hoverX = b.arenaX + b.arenaW * 0.5 + Math.sin(this.time * (b.phase === 2 ? 1.4 : 0.95)) * 270;
      const hoverY = this.level.groundY - 255 + Math.cos(this.time * 2) * 40;
      b.x += (hoverX - b.w / 2 - b.x) * Math.min(1, dt * 2.4);
      b.y += (hoverY - b.y) * Math.min(1, dt * 2.4);
    } else {
      const targetX = clamp(px + (px > b.arenaX + 460 ? -240 : 240), b.arenaX + 40, b.arenaX + b.arenaW - b.w - 40);
      b.vx = clamp((targetX - b.x) * 1.35, -145 * (b.phase === 2 ? 1.3 : 1), 145 * (b.phase === 2 ? 1.3 : 1));
      b.vy += this.data.settings.physics.gravity * dt;
      this.moveEntity(b, dt, false);
    }

    if (b.aiTimer <= 0 && b.patterns.length > 0) {
      const pat = b.patterns[b.patternIdx % b.patterns.length];
      b.patternIdx += 1;
      b.attackFlash = 0.25;
      const ang = Math.atan2(py - by, px - bx);
      const count = b.phase === 2 ? pat.countPhase2 ?? pat.count : pat.count;
      if (pat.kind === "spread" || pat.kind === "frostVolley") {
        for (let i = 0; i < count; i++) {
          const a = ang + (i - (count - 1) / 2) * (pat.spread || 0.22);
          this.enemyBullets.push({
            x: bx, y: by, vx: Math.cos(a) * pat.speed, vy: Math.sin(a) * pat.speed,
            r: pat.radius, dmg: Math.round(b.damage * pat.damageScale),
            color: pat.color, life: 2.6, freeze: pat.kind === "frostVolley",
          });
        }
        this.sfx.magic(pat.kind === "frostVolley" ? "frost" : "fireball");
      } else if (pat.kind === "lob") {
        for (let i = 0; i < count; i++) {
          this.enemyBullets.push({
            x: bx, y: b.y + 10,
            vx: (px - bx) * rand(0.55, 1.1) + rand(-80, 80), vy: rand(-500, -380),
            grav: pat.gravity ?? 860, r: pat.radius,
            dmg: Math.round(b.damage * pat.damageScale) + 2,
            color: pat.color, life: 1.8, grenade: true,
          });
        }
        this.sfx.shoot("rocket");
      } else if (pat.kind === "ring") {
        for (let i = 0; i < count; i++) {
          const a = (Math.PI * 2 * i) / count + this.time;
          this.enemyBullets.push({
            x: bx, y: by, vx: Math.cos(a) * pat.speed, vy: Math.sin(a) * pat.speed,
            r: pat.radius, dmg: Math.round(b.damage * pat.damageScale),
            color: pat.color, life: 2.8,
          });
        }
        if (!b.flying && b.onGround) b.vy = -540;
        this.sfx.magic("fireball");
      } else if (pat.kind === "sporeRain") {
        for (let i = 0; i < count; i++) {
          this.enemyBullets.push({
            x: bx, y: b.y + 12, vx: rand(-260, 260), vy: rand(-490, -370),
            grav: pat.gravity ?? 840, r: pat.radius,
            dmg: Math.round(b.damage * pat.damageScale),
            color: pat.color, life: 1.8, grenade: true,
          });
        }
        if (this.enemies.filter((e) => !e.dead).length < 2 && pat.summonActorId) {
          const def = this.data.actors.find((a) => a.id === pat.summonActorId);
          if (def) this.enemies.push(this.createEnemy(def, bx, b.y - 40, 1.15, 1.15));
        }
        this.sfx.shoot("rocket");
      } else if (pat.kind === "summon") {
        if (pat.summonActorId) {
          const def = this.data.actors.find((a) => a.id === pat.summonActorId);
          if (def) this.enemies.push(this.createEnemy(def, bx + rand(-80, 80), b.y, 1.1, 1.1));
        }
      } else if (pat.kind === "charge") {
        b.vx = (px > bx ? 1 : -1) * 520;
        b.vy = -220;
      }
      b.aiTimer = pat.cooldown * pace;
    }

    if (aabb(b, p)) this.hurtPlayer(b.damage, px > bx ? 1 : -1, "enemy");

    let key = "idle";
    if (b.hitFlash > 0) key = "hurt";
    else if (b.attackFlash > 0) key = "cast";
    else if (Math.abs(b.vx) > 20) key = "run";
    if (key !== b.clipKey) {
      b.clipKey = key;
      b.clipTime = 0;
    } else {
      b.clipTime += dt;
    }
  }

  // ---------------- 弹幕 / 拾取 / 特效 ----------------
  private updateBullets(dt: number) {
    const p = this.player;
    const targets = this.getActiveTargets();
    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const b = this.bullets[i];
      b.life -= dt;
      if (b.life <= 0) {
        if (b.blast > 0) this.explodeAt(b.x, b.y, b.blast, b.dmg, true);
        this.bullets.splice(i, 1);
        continue;
      }
      if (b.homing && targets.length > 0) {
        let best: RuntimeEnemy | null = null;
        let bd = 620;
        for (const e of targets) {
          const d = dist(b.x, b.y, e.x + e.w / 2, e.y + e.h / 2);
          if (d < bd) {
            bd = d;
            best = e;
          }
        }
        if (best) {
          const spd = Math.hypot(b.vx, b.vy) || 520;
          const desired = Math.atan2(best.y + best.h / 2 - b.y, best.x + best.w / 2 - b.x);
          const cur = Math.atan2(b.vy, b.vx);
          let diff = desired - cur;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          const next = cur + clamp(diff, -dt * 7.5, dt * 7.5);
          b.vx = Math.cos(next) * spd;
          b.vy = Math.sin(next) * spd;
        }
      }
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      if (b.weaponId === "rocket" || b.weaponId === "fireball" || b.weaponId === "homing") {
        if (Math.random() < 0.65) this.spawnParticles(b.x, b.y, b.color, 1, 35, -15, 3);
      }
      let hitWall = false;
      for (const pl of this.platforms) {
        if (pl.type !== "solid") continue;
        if (b.x > pl.x && b.x < pl.x + pl.w && b.y > pl.y && b.y < pl.y + pl.h) {
          if (b.bounce > 0) {
            b.bounce -= 1;
            b.vx = -b.vx;
            b.vy = -b.vy * 0.8;
            b.x += b.vx * dt * 2;
          } else if (b.weaponId !== "railgun" && b.weaponId !== "homing") {
            hitWall = true;
          }
          break;
        }
      }
      if (hitWall) {
        if (b.blast > 0) this.explodeAt(b.x, b.y, b.blast, b.dmg, true);
        else this.spawnParticles(b.x, b.y, b.color, 4, 110, 110, 2);
        this.bullets.splice(i, 1);
        continue;
      }
      let consumed = false;
      for (const cr of this.crates) {
        if (!cr.dead && b.x > cr.x && b.x < cr.x + cr.w && b.y > cr.y && b.y < cr.y + cr.h) {
          this.damageCrate(cr, b.dmg);
          if (b.pierce <= 0) {
            consumed = true;
            break;
          }
        }
      }
      if (!consumed) {
        for (const t of this.traps) {
          if (t.type === "barrel" && t.hp > 0 && !t.dead && b.x > t.x && b.x < t.x + t.w && b.y > t.y && b.y < t.y + t.h) {
            t.hp -= b.dmg;
            if (t.hp <= 0) {
              t.dead = true;
              this.explodeAt(t.x + t.w / 2, t.y + t.h / 2, 115, 95, true);
            }
            consumed = true;
            break;
          }
        }
      }
      if (!consumed) {
        for (const e of targets) {
          if (e.dead || b.hitSet.has(e)) continue;
          if (b.x + b.r > e.x && b.x - b.r < e.x + e.w && b.y + b.r > e.y && b.y - b.r < e.y + e.h) {
            b.hitSet.add(e);
            if (b.blast > 0) {
              this.explodeAt(b.x, b.y, b.blast, b.dmg, true);
              consumed = true;
              break;
            }
            this.damageEnemy(e, b.dmg, b.vx >= 0 ? 1 : -1, b.weaponId === "railgun" || b.weaponId === "fireball" || b.weaponId === "homing", "bullet");
            if (b.pierce > 0) b.pierce -= 1;
            else {
              consumed = true;
              break;
            }
          }
        }
      }
      if (consumed) this.bullets.splice(i, 1);
    }
    void p;
  }

  private updateMeteors(dt: number) {
    for (let i = this.meteors.length - 1; i >= 0; i--) {
      const m = this.meteors[i];
      if (m.delay > 0) {
        m.delay -= dt;
        continue;
      }
      m.x += m.vx * dt;
      m.y += m.vy * dt;
      this.spawnParticles(m.x, m.y, "#f97316", 2, 70, -40, 5);
      if (m.y >= m.targetY) {
        this.explodeAt(m.x, m.targetY, 130, m.dmg, true);
        this.meteors.splice(i, 1);
      }
    }
  }

  private updateEnemyBullets(dt: number) {
    const p = this.player;
    for (let i = this.enemyBullets.length - 1; i >= 0; i--) {
      const eb = this.enemyBullets[i];
      eb.life -= dt;
      if (eb.grav) eb.vy += eb.grav * dt;
      eb.x += eb.vx * dt;
      eb.y += eb.vy * dt;
      let remove = eb.life <= 0;
      if (!remove) {
        for (const pl of this.platforms) {
          if (pl.type !== "solid") continue;
          if (eb.x > pl.x && eb.x < pl.x + pl.w && eb.y > pl.y && eb.y < pl.y + pl.h) {
            if (eb.grenade) {
              eb.vy = -Math.abs(eb.vy) * 0.45;
              eb.vx *= 0.72;
              eb.y = pl.y - 3;
            } else {
              remove = true;
            }
            break;
          }
        }
      }
      if (!remove && eb.x + eb.r > p.x - 6 && eb.x - eb.r < p.x + p.w + 6 && eb.y + eb.r > p.y && eb.y - eb.r < p.y + p.h) {
        if (p.guarding) {
          const perfect = p.guardTime < 0.25;
          p.mp = Math.min(p.maxMp, p.mp + (perfect ? 12 : 6));
          if (perfect) {
            this.sfx.deflect();
            this.addFloat(eb.x, eb.y - 10, "完美弹反!", "#fde047", 14);
            this.bullets.push({
              x: eb.x, y: eb.y, vx: -eb.vx * 1.6, vy: -eb.vy * 1.6,
              dmg: 45 * p.dmgMult, color: "#fde047", weaponId: "deflect",
              pierce: 1, blast: 0, bounce: 0, homing: false, r: 6, life: 1.2, hitSet: new Set(),
            });
          } else {
            this.sfx.block();
            this.addFloat(eb.x, eb.y - 10, "挡弹 +6MP", "#7dd3fc", 12);
          }
          this.spawnParticles(eb.x, eb.y, "#7dd3fc", 8, 160, 0, 3);
          remove = true;
        } else if (eb.x + eb.r > p.x && eb.x - eb.r < p.x + p.w) {
          if (eb.grenade) this.explodeAt(eb.x, eb.y, 70, eb.dmg, false);
          else this.hurtPlayer(eb.dmg, eb.vx >= 0 ? 1 : -1, "enemy");
          if (eb.freeze) p.vx *= 0.4;
          remove = true;
        }
      }
      if (remove) {
        if (eb.grenade && eb.life <= 0) this.explodeAt(eb.x, eb.y, 72, eb.dmg, false);
        this.enemyBullets.splice(i, 1);
      }
    }
  }

  private updatePickups(dt: number) {
    const p = this.player;
    for (let i = this.pickups.length - 1; i >= 0; i--) {
      const pk = this.pickups[i];
      pk.life -= dt;
      pk.bob += dt * 5;
      pk.vy += this.data.settings.physics.gravity * 0.75 * dt;
      pk.vx *= 0.94;
      this.moveEntity(pk, dt, false);
      const d = dist(pk.x + 12, pk.y + 12, p.x + p.w / 2, p.y + p.h / 2);
      if (d < 95) {
        pk.x += (p.x + p.w / 2 - (pk.x + 12)) * dt * 8;
        pk.y += (p.y + p.h / 2 - (pk.y + 12)) * dt * 8;
      }
      if (d < 30 || aabb(p, pk)) {
        this.collectPickup(pk);
        this.pickups.splice(i, 1);
      } else if (pk.life <= 0) {
        this.pickups.splice(i, 1);
      }
    }
  }

  private updateEffects(dt: number) {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const pt = this.particles[i];
      pt.life -= dt;
      if (pt.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      if (pt.ring) pt.r = (pt.r ?? 0) + ((pt.maxR ?? 0) - (pt.r ?? 0)) * Math.min(1, dt * 11);
      else {
        pt.vy = (pt.vy ?? 0) + (pt.grav || 0) * dt;
        pt.x += pt.vx * dt;
        pt.y += pt.vy * dt;
      }
    }
    for (let i = this.shells.length - 1; i >= 0; i--) {
      const sh = this.shells[i];
      sh.life -= dt;
      sh.vy += 800 * dt;
      sh.x += sh.vx * dt;
      sh.y += sh.vy * dt;
      sh.angle += sh.vAngle * dt;
      if (sh.life <= 0) this.shells.splice(i, 1);
    }
    for (let i = this.floatTexts.length - 1; i >= 0; i--) {
      const ft = this.floatTexts[i];
      ft.life -= dt;
      ft.y += ft.vy * dt;
      ft.vy *= 0.95;
      if (ft.life <= 0) this.floatTexts.splice(i, 1);
    }
    for (let i = this.beams.length - 1; i >= 0; i--) {
      this.beams[i].life -= dt;
      if (this.beams[i].life <= 0) this.beams.splice(i, 1);
    }
    for (let i = this.afterimages.length - 1; i >= 0; i--) {
      this.afterimages[i].life -= dt;
      if (this.afterimages[i].life <= 0) this.afterimages.splice(i, 1);
    }
    const weather = this.biome.weather;
    for (const w of this.weather) {
      if (weather === "rain") {
        w.y += w.sp * 4.5 * dt;
        w.x -= w.sp * 1.1 * dt;
      } else if (weather === "snow") {
        w.y += w.sp * 0.8 * dt;
        w.x += Math.sin(this.time * 2 + w.ph) * 28 * dt;
      } else {
        w.y -= w.sp * 0.55 * dt;
        w.x += Math.sin(this.time * 1.8 + w.ph) * 22 * dt;
      }
      if (w.y > this.viewH + 20) w.y = -20;
      if (w.y < -20) w.y = this.viewH + 20;
      if (w.x < -20) w.x = this.viewW + 20;
      if (w.x > this.viewW + 20) w.x = -20;
    }
  }

  private updateTraps(dt: number) {
    const p = this.player;
    for (const t of this.traps) {
      if (t.dead) continue;
      if (t.type === "spikes") {
        t.timer = (t.timer + dt) % 2.8;
        t.extended = t.timer > 1.5;
        if (t.extended && aabb(p, t)) this.hurtPlayer(t.damage || 12, p.x + p.w / 2 < t.x + t.w / 2 ? -1 : 1, "trap");
      } else if (t.type === "saw") {
        t.angle += dt * 10;
        t.x += t.vx * dt;
        if (t.x < t.minX) {
          t.x = t.minX;
          t.vx = Math.abs(t.vx);
        }
        if (t.x > t.maxX) {
          t.x = t.maxX;
          t.vx = -Math.abs(t.vx);
        }
        if (dist(t.x + t.w / 2, t.y + t.h / 2, p.x + p.w / 2, p.y + p.h / 2) < (t.r || 22) + 14) {
          this.hurtPlayer(t.damage || 13, p.x + p.w / 2 > t.x ? 1 : -1, "trap");
        }
      } else if (t.type === "laser") {
        t.timer = (t.timer + dt) % Math.max(0.5, t.period || 3.4);
        t.active = t.timer > (t.period || 3.4) - (t.activeDur || 1);
        t.warning = !t.active && t.timer > (t.period || 3.4) - (t.activeDur || 1) - 0.65;
        if (t.active && aabb(p, t)) this.hurtPlayer(t.damage || 14, p.x + p.w / 2 < t.x + t.w / 2 ? -1 : 1, "trap");
      } else if (t.type === "spring") {
        if (t.bounceTimer > 0) t.bounceTimer -= dt;
        if (aabb(p, t) && p.vy >= 0) {
          p.vy = -860;
          p.onGround = false;
          p.jumpsLeft = p.maxJumps;
          t.bounceTimer = 0.25;
          this.sfx.jump(true);
          this.spawnParticles(t.x + t.w / 2, t.y, "#fde047", 9, 170, 100, 3);
        }
      }
    }
  }

  private updateBossTrigger() {
    const p = this.player;
    if (!this.boss) {
      this.bossDefeated = true;
      return;
    }
    if (!this.bossTriggered && p.x > this.boss.arenaX + 40) {
      this.bossTriggered = true;
      this.sfx.bossWarn();
      this.showBanner(`首领出现：${this.boss.name}`, 2.4);
      this.shake = Math.max(this.shake, 3);
    }
  }

  private checkObjective() {
    if (!this.portalActive) {
      const obj = this.level.objective;
      let done = false;
      if (obj.type === "boss") done = !this.boss || this.boss.dead;
      else if (obj.type === "killAll") done = this.enemies.every((e) => e.dead) && (!this.boss || this.boss.dead);
      else if (obj.type === "reach") done = this.player.x >= obj.reachX;
      else if (obj.type === "survive") done = this.stageTime >= obj.seconds;
      if (done) {
        this.objectiveDone = true;
        this.portalActive = true;
        this.player.gold += obj.rewardGold || 0;
        this.player.score += obj.rewardScore || 0;
        this.showBanner("目标完成 · 传送门开启", 2.6);
        this.sfx.clear();
      }
    }
    // 传送门开启后每帧都检测，而不是只在激活那一帧检测
    if (this.portalActive && aabb(this.player, this.level.portal)) this.finishStage();
  }

  private finishStage() {
    if (this.state !== "playing") return;
    const portal = this.level.portal;
    this.player.gold += portal.rewardGold || 0;
    this.player.score += portal.rewardScore || 0;
    if (this.stageIndex >= this.levels.length - 1) {
      this.victory();
      return;
    }
    const count = Math.min(this.data.settings.progression.relicChoices || 3, this.data.relics.length);
    const pool = [...this.data.relics].sort(() => Math.random() - 0.5).slice(0, count);
    this.state = "draft";
    this.onEvent({
      type: "draft",
      stage: this.stageIndex + 1,
      gold: this.player.gold,
      options: pool,
      lastStage: false,
    });
  }

  private gameOver() {
    if (this.state === "gameover") return;
    this.state = "gameover";
    this.sfx.hurt();
    this.onEvent({ type: "gameover", stats: this.runStats(false) });
  }

  private applyRelic(relic: RelicDef) {
    const p = this.player;
    for (const eff of relic.effects) {
      switch (eff.type) {
        case "multishot": p.relics.multishot = (p.relics.multishot || 0) + eff.value; break;
        case "vampiric": p.relics.vampiric = (p.relics.vampiric || 0) + eff.value; break;
        case "triplejump":
          p.maxJumps += 1;
          p.moveSpeed *= 1.1;
          break;
        case "rapidfire": p.fireRateMult *= Math.max(0.45, 1 - eff.value); break;
        case "critscope":
          p.critChance += eff.value;
          p.critMult = Math.max(p.critMult, 1.85);
          break;
        case "arcanecore":
          p.maxMp += eff.value;
          p.mp = p.maxMp;
          p.mpRegen *= 2;
          p.magicMult += 0.3;
          break;
        case "explosive": p.relics.explosive = (p.relics.explosive || 0) + eff.value; break;
        case "dashbomb":
          p.dashCdBase *= 0.7;
          p.relics.dashbomb = (p.relics.dashbomb || 0) + eff.value;
          break;
        case "titanplate":
          p.maxHp += eff.value;
          p.hp = Math.min(p.maxHp, p.hp + eff.value);
          p.shield += 50;
          p.potions = Math.min(p.maxPotions, p.potions + 2);
          break;
        case "bladesize":
          p.meleeMult += 0.4;
          p.meleeRange += 24;
          break;
        case "frostbite": p.relics.frostbite = (p.relics.frostbite || 0) + eff.value; break;
        case "supplydrop":
          for (const w of this.data.weapons) {
            p.unlocked[w.id] = true;
            p.ammo[w.id] = w.maxAmmo;
          }
          p.dmgMult += eff.value;
          break;
        case "maxhp":
          p.maxHp += eff.value;
          p.hp = Math.min(p.maxHp, p.hp + eff.value);
          break;
        case "maxmp":
          p.maxMp += eff.value;
          p.mp = p.maxMp;
          break;
        case "damage": p.dmgMult += eff.value; break;
        case "movespeed": p.moveSpeed *= 1 + eff.value; break;
      }
    }
    p.relicList.push(relic);
    this.sfx.pickup();
  }

  private updateCamera(dt: number) {
    const p = this.player;
    const st = this.level;
    this.camLookAhead += (p.facing * (this.data.settings.camera.lookAhead || 42) - this.camLookAhead) * Math.min(1, dt * 1.8);
    const targetX =
      this.bossTriggered && this.boss && !this.boss.dead
        ? clamp(this.boss.arenaX + (this.boss.arenaW - this.viewW) / 2, this.boss.arenaX, this.level.width - this.viewW)
        : clamp(p.x + p.w / 2 + this.camLookAhead - this.viewW * 0.45, 0, Math.max(0, st.width - this.viewW));
    this.camX += (targetX - this.camX) * Math.min(1, dt * (this.data.settings.camera.lerpX || 4.5));
    const playerScreenY = p.y - this.camY;
    const top = this.viewH * (this.data.settings.camera.deadzoneTop || 0.24);
    const bottom = this.viewH * (this.data.settings.camera.deadzoneBottom || 0.72);
    let targetCamY = this.camY;
    if (playerScreenY < top) targetCamY = p.y - top;
    else if (playerScreenY > bottom) targetCamY = p.y - bottom;
    targetCamY = clamp(targetCamY, -120, Math.max(0, st.groundY + 135 - this.viewH));
    this.camY += (targetCamY - this.camY) * Math.min(1, dt * (this.data.settings.camera.lerpY || 3.5));
    if (this.shake > 0) this.shake = Math.max(0, this.shake - dt * 22);
  }

  // ============================================================
  // 渲染
  // ============================================================
  private image(id?: number | null): HTMLImageElement | null {
    if (!id) return null;
    let img = this.imageCache.get(id);
    if (!img) {
      const cached = getImage(id);
      if (cached) {
        img = cached;
        this.imageCache.set(id, cached);
      } else {
        void loadImage(id).then((im) => {
          if (im) this.imageCache.set(id, im);
        });
      }
    }
    return img && img.complete && img.naturalWidth > 0 ? img : null;
  }

  private drawAsset(id: number | null | undefined, x: number, y: number, w: number, h: number, alpha = 1): boolean {
    const img = this.image(id);
    if (!img) return false;
    this.ctx.save();
    this.ctx.globalAlpha = alpha;
    this.ctx.drawImage(img, x, y, w, h);
    this.ctx.restore();
    return true;
  }

  private render() {
    const ctx = this.ctx;
    const W = this.viewW;
    const H = this.viewH;
    ctx.clearRect(0, 0, W, H);
    this.drawBackground();
    const shakeX = this.shake > 0 ? rand(-this.shake, this.shake) : 0;
    const shakeY = this.shake > 0 ? rand(-this.shake, this.shake) : 0;
    ctx.save();
    ctx.translate(-Math.round(this.camX + shakeX), -Math.round(this.camY + shakeY));
    this.drawDecors();
    this.drawPlatforms();
    this.drawLadders();
    this.drawTraps();
    this.drawCrates();
    this.drawPortal();
    this.drawPickups();
    for (const a of this.afterimages) {
      ctx.save();
      ctx.globalAlpha = (a.life / a.maxLife) * 0.28;
      ctx.fillStyle = "#38bdf8";
      ctx.fillRect(a.x, a.y, a.w, a.h);
      ctx.restore();
    }
    for (const e of this.enemies) if (!e.dead) this.drawEnemy(e);
    if (this.boss && !this.boss.dead) this.drawBoss(this.boss);
    this.drawPlayer();
    this.drawEnemyBullets();
    this.drawBullets();
    this.drawMeteors();
    this.drawBeams();
    this.drawShells();
    this.drawParticles();
    this.drawFloatTexts();
    this.drawLockOn();
    ctx.restore();
    this.drawWeather();
    this.drawScreenFX();
  }

  private drawBackground() {
    const ctx = this.ctx;
    const W = this.viewW;
    const H = this.viewH;
    const b = this.biome;
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, b.skyTop);
    g.addColorStop(0.55, b.skyMid);
    g.addColorStop(1, b.skyBot);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    if (this.drawAsset(b.bgImageId, 0, 0, W, H)) {
      ctx.fillStyle = "rgba(2,6,18,0.28)";
      ctx.fillRect(0, 0, W, H);
      return;
    }
    // 远景视差
    if (b.parallaxFarId) {
      this.drawParallaxImage(b.parallaxFarId, 0.12, H * 0.72, 0.55);
    } else {
      ctx.fillStyle = b.farColor;
      ctx.beginPath();
      ctx.moveTo(0, H * 0.72);
      const off = (this.camX * 0.12) % 460;
      for (let i = -1; i < W / 460 + 2; i++) {
        const bx = i * 460 - off;
        ctx.lineTo(bx + 120, H * (0.46 + (i % 2) * 0.06));
        ctx.lineTo(bx + 300, H * 0.7);
        ctx.lineTo(bx + 460, H * 0.7);
      }
      ctx.lineTo(W, H);
      ctx.lineTo(0, H);
      ctx.closePath();
      ctx.fill();
    }
    if (b.parallaxMidId) {
      this.drawParallaxImage(b.parallaxMidId, 0.28, H * 0.82, 0.8);
    } else {
      ctx.fillStyle = b.midColor;
      const off2 = (this.camX * 0.28) % 280;
      for (let i = -1; i < W / 280 + 2; i++) {
        const bx = i * 280 - off2;
        const bh = 90 + ((i * 37) % 120);
        ctx.fillRect(bx, H * 0.78 - bh, 150, bh + 60);
        ctx.fillRect(bx + 170, H * 0.78 - bh * 0.65, 80, bh * 0.65 + 60);
      }
    }
    if (b.parallaxNearId) {
      this.drawParallaxImage(b.parallaxNearId, 0.55, H, 1);
    } else {
      ctx.fillStyle = b.nearColor;
      ctx.fillRect(0, H * 0.86, W, H * 0.14);
      const off3 = (this.camX * 0.55) % 210;
      for (let i = -1; i < W / 210 + 2; i++) {
        ctx.fillRect(i * 210 - off3, H * 0.9, 70, H * 0.1);
      }
    }
    // 地面雾
    const fog = ctx.createLinearGradient(0, H * 0.6, 0, H);
    fog.addColorStop(0, "rgba(0,0,0,0)");
    fog.addColorStop(1, "rgba(0,0,0,0.42)");
    ctx.fillStyle = fog;
    ctx.fillRect(0, H * 0.6, W, H * 0.4);
  }

  private drawParallaxImage(id: number, factor: number, baseY: number, alpha: number) {
    const img = this.image(id);
    if (!img) return;
    const ctx = this.ctx;
    const h = Math.max(120, this.viewH * 0.72);
    const w = (img.naturalWidth / img.naturalHeight) * h;
    const off = -((this.camX * factor) % w);
    ctx.save();
    ctx.globalAlpha = alpha;
    for (let x = off - w; x < this.viewW + w; x += w) {
      ctx.drawImage(img, x, baseY - h, w, h);
    }
    ctx.restore();
  }

  private drawDecors() {
    const ctx = this.ctx;
    for (const d of this.level.decors) {
      if (d.assetId && this.drawAsset(d.assetId, d.x, d.y - 70 * d.scale, 70 * d.scale, 70 * d.scale, 0.95)) continue;
      ctx.save();
      ctx.globalAlpha = 0.85;
      ctx.translate(d.x, d.y);
      const acc = this.biome.accent;
      if (d.kind === 0) {
        ctx.fillStyle = "#1f2937";
        ctx.fillRect(-8, -76, 16, 76);
        ctx.fillStyle = acc;
        ctx.fillRect(-9, -76, 18, 5);
        ctx.fillRect(-9, -48, 18, 3);
      } else if (d.kind === 1) {
        ctx.fillStyle = "#78350f";
        ctx.fillRect(-13, -34, 26, 34);
        ctx.fillStyle = "#a16207";
        ctx.fillRect(-13, -34, 26, 5);
        ctx.fillRect(-13, -18, 26, 3);
      } else if (d.kind === 2) {
        ctx.fillStyle = "#111827";
        ctx.fillRect(-4, -58, 8, 58);
        ctx.fillStyle = "rgba(255,255,255,0.08)";
        ctx.fillRect(-20, -66, 40, 22);
        ctx.fillStyle = acc;
        ctx.globalAlpha = 0.55;
        ctx.fillRect(-12, -62, 24, 3);
      } else if (d.kind === 3) {
        ctx.fillStyle = "#0f172a";
        ctx.fillRect(-3, -92, 6, 92);
        ctx.fillStyle = acc;
        ctx.beginPath();
        ctx.ellipse(0, -96, 13, 7, 0, 0, 6.3);
        ctx.fill();
        ctx.globalAlpha = 0.1;
        ctx.beginPath();
        ctx.arc(0, -94, 46, 0, 6.3);
        ctx.fill();
      } else {
        ctx.fillStyle = "#1e293b";
        ctx.beginPath();
        ctx.moveTo(-26, 0);
        ctx.lineTo(-15, -17);
        ctx.lineTo(2, -8);
        ctx.lineTo(15, -20);
        ctx.lineTo(26, 0);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = acc;
        ctx.globalAlpha = 0.3;
        ctx.fillRect(-8, -3, 16, 2);
      }
      ctx.restore();
    }
  }

  private drawPlatforms() {
    const ctx = this.ctx;
    for (const pl of this.platforms) {
      if (pl.type === "crumble" && pl.state === "gone") continue;
      const jitter = pl.type === "crumble" && pl.state === "shaking" ? rand(-1.5, 1.5) : 0;
      const x = pl.x + jitter;
      const y = pl.y;
      if (pl.assetId && this.drawAsset(pl.assetId, x, y, pl.w, pl.h)) continue;
      if (this.biome.tileImageId) {
        const img = this.image(this.biome.tileImageId);
        if (img) {
          const key = `tile-${this.biome.tileImageId}`;
          let pat = this.patternCache.get(key);
          if (!pat) {
            pat = ctx.createPattern(img, "repeat")!;
            this.patternCache.set(key, pat);
          }
          ctx.save();
          ctx.fillStyle = pat;
          ctx.translate(x, y);
          ctx.fillRect(0, 0, pl.w, pl.h);
          ctx.restore();
          ctx.fillStyle = "rgba(0,0,0,0.25)";
          ctx.fillRect(x, y, pl.w, 4);
          continue;
        }
      }
      if (pl.type === "oneway") {
        if (pl.assetId && this.drawAsset(pl.assetId, x, y - 4, pl.w, 26)) continue;
        ctx.fillStyle = this.biome.oneWayColor;
        ctx.fillRect(x, y, pl.w, 20);
        ctx.fillStyle = "rgba(255,255,255,0.12)";
        ctx.fillRect(x, y, pl.w, 3);
        ctx.fillStyle = "rgba(0,0,0,0.3)";
        ctx.fillRect(x, y + 16, pl.w, 4);
        continue;
      }
      if (pl.type === "moving") {
        ctx.fillStyle = this.biome.tileFill;
        roundRect(ctx, x, y, pl.w, pl.h, 4);
        ctx.fill();
        ctx.fillStyle = this.biome.accent;
        ctx.fillRect(x + 6, y, Math.max(0, pl.w - 12), 3);
        ctx.strokeStyle = "rgba(255,255,255,0.16)";
        ctx.strokeRect(x + 4, y + 3, pl.w - 8, pl.h - 6);
        for (let i = 10; i < pl.w - 6; i += 20) {
          ctx.fillStyle = "rgba(0,0,0,0.25)";
          ctx.fillRect(x + i, y + 8, 8, 2);
        }
        continue;
      }
      if (pl.type === "crumble") {
        ctx.fillStyle = "#44403c";
        ctx.fillRect(x, y, pl.w, pl.h);
        ctx.fillStyle = "#a8a29e";
        ctx.fillRect(x, y, pl.w, 3);
        ctx.strokeStyle = "rgba(0,0,0,0.5)";
        for (let i = 12; i < pl.w; i += 26) {
          ctx.beginPath();
          ctx.moveTo(x + i, y + 2);
          ctx.lineTo(x + i - 6, y + pl.h);
          ctx.stroke();
        }
        continue;
      }
      const grd = ctx.createLinearGradient(0, y, 0, y + Math.min(pl.h, 180));
      grd.addColorStop(0, this.biome.tileFill);
      grd.addColorStop(0.22, this.biome.tileDark);
      grd.addColorStop(1, "#0b1120");
      ctx.fillStyle = grd;
      ctx.fillRect(x, y, pl.w, pl.h);
      ctx.fillStyle = this.biome.tileTop;
      ctx.fillRect(x, y, pl.w, 4);
      ctx.fillStyle = "rgba(255,255,255,0.06)";
      for (let i = 0; i < pl.w; i += 48) {
        ctx.fillRect(x + i, y + 4, 2, Math.min(pl.h - 4, 120));
      }
      ctx.fillStyle = "rgba(0,0,0,0.35)";
      ctx.fillRect(x, y + 4, pl.w, 6);
    }
  }

  private drawLadders() {
    const ctx = this.ctx;
    for (const ld of this.level.ladders) {
      if (ld.assetId && this.drawAsset(ld.assetId, ld.x, ld.y, ld.w, ld.h)) continue;
      ctx.strokeStyle = "#94a3b8";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(ld.x + 3, ld.y);
      ctx.lineTo(ld.x + 3, ld.y + ld.h);
      ctx.moveTo(ld.x + ld.w - 3, ld.y);
      ctx.lineTo(ld.x + ld.w - 3, ld.y + ld.h);
      ctx.stroke();
      ctx.strokeStyle = "rgba(148,163,184,0.65)";
      ctx.lineWidth = 2;
      for (let y = ld.y + 12; y < ld.y + ld.h; y += 20) {
        ctx.beginPath();
        ctx.moveTo(ld.x + 2, y);
        ctx.lineTo(ld.x + ld.w - 2, y);
        ctx.stroke();
      }
    }
  }

  private drawTraps() {
    const ctx = this.ctx;
    for (const t of this.traps) {
      if (t.dead) continue;
      if (t.assetId) {
        this.drawAsset(t.assetId, t.x, t.y, t.w, t.h);
        continue;
      }
      if (t.type === "spikes") {
        const ext = t.extended ? 1 : 0.25;
        ctx.fillStyle = "#475569";
        ctx.fillRect(t.x, t.y + t.h - 4, t.w, 4);
        const n = Math.max(2, Math.floor(t.w / 14));
        for (let i = 0; i < n; i++) {
          const sx = t.x + (i + 0.5) * (t.w / n);
          const hh = t.h * ext;
          ctx.fillStyle = t.warning ? "#fbbf24" : "#cbd5e1";
          ctx.beginPath();
          ctx.moveTo(sx - 7, t.y + t.h);
          ctx.lineTo(sx, t.y + t.h - hh);
          ctx.lineTo(sx + 7, t.y + t.h);
          ctx.closePath();
          ctx.fill();
        }
      } else if (t.type === "saw") {
        ctx.save();
        ctx.translate(t.x + t.w / 2, t.y + t.h / 2);
        ctx.rotate(t.angle);
        ctx.fillStyle = "#94a3b8";
        ctx.beginPath();
        ctx.arc(0, 0, t.r || 22, 0, 6.3);
        ctx.fill();
        ctx.fillStyle = "#475569";
        for (let i = 0; i < 8; i++) {
          const a = (Math.PI * 2 * i) / 8;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * (t.r || 22), Math.sin(a) * (t.r || 22));
          ctx.lineTo(Math.cos(a + 0.3) * (t.r || 22) + 8, Math.sin(a + 0.3) * (t.r || 22) + 8);
          ctx.lineTo(Math.cos(a + 0.55) * (t.r || 22), Math.sin(a + 0.55) * (t.r || 22));
          ctx.closePath();
          ctx.fill();
        }
        ctx.fillStyle = "#f59e0b";
        ctx.beginPath();
        ctx.arc(0, 0, 5, 0, 6.3);
        ctx.fill();
        ctx.restore();
      } else if (t.type === "laser") {
        ctx.fillStyle = "#334155";
        ctx.fillRect(t.x - 5, t.y - 8, t.w + 10, 10);
        if (t.active) {
          const grd = ctx.createLinearGradient(t.x, 0, t.x + t.w, 0);
          grd.addColorStop(0, "rgba(248,113,113,0.1)");
          grd.addColorStop(0.5, "#f87171");
          grd.addColorStop(1, "rgba(248,113,113,0.1)");
          ctx.fillStyle = grd;
          ctx.fillRect(t.x - 2, t.y, t.w + 4, t.h);
          ctx.fillStyle = "rgba(254,202,202,0.6)";
          ctx.fillRect(t.x + t.w / 2 - 1, t.y, 2, t.h);
        } else {
          ctx.strokeStyle = t.warning ? "rgba(248,113,113,0.65)" : "rgba(248,113,113,0.18)";
          ctx.lineWidth = t.warning ? 2 : 1;
          ctx.beginPath();
          ctx.moveTo(t.x + t.w / 2, t.y);
          ctx.lineTo(t.x + t.w / 2, t.y + t.h);
          ctx.stroke();
        }
      } else if (t.type === "spring") {
        const squish = t.bounceTimer > 0 ? 0.55 : 1;
        ctx.fillStyle = "#0f172a";
        ctx.fillRect(t.x, t.y + t.h - 4, t.w, 4);
        ctx.fillStyle = "#facc15";
        ctx.fillRect(t.x, t.y + (1 - squish) * (t.h - 4), t.w, Math.max(3, (t.h - 4) * squish));
        ctx.fillStyle = "#78350f";
        for (let i = 4; i < t.w - 4; i += 10) ctx.fillRect(t.x + i, t.y + 2, 4, 2);
      } else if (t.type === "barrel") {
        ctx.fillStyle = t.hp > 0 ? "#b45309" : "#334155";
        roundRect(ctx, t.x, t.y, t.w, t.h, 5);
        ctx.fill();
        ctx.fillStyle = "#fbbf24";
        ctx.fillRect(t.x, t.y + 10, t.w, 3);
        ctx.fillRect(t.x, t.y + t.h - 14, t.w, 3);
        ctx.fillStyle = "rgba(0,0,0,0.4)";
        ctx.beginPath();
        ctx.arc(t.x + t.w / 2, t.y + t.h / 2, 5, 0, 6.3);
        ctx.fill();
      }
    }
  }

  private drawCrates() {
    const ctx = this.ctx;
    for (const cr of this.crates) {
      if (cr.dead) continue;
      if (cr.assetId && this.drawAsset(cr.assetId, cr.x, cr.y, cr.w, cr.h)) continue;
      ctx.fillStyle = "#78350f";
      ctx.fillRect(cr.x, cr.y, cr.w, cr.h);
      ctx.strokeStyle = "#b45309";
      ctx.lineWidth = 2;
      ctx.strokeRect(cr.x + 1, cr.y + 1, cr.w - 2, cr.h - 2);
      ctx.fillStyle = "#fbbf24";
      ctx.font = `bold ${Math.floor(cr.h * 0.5)}px ${this.data.settings.hud.font}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(cr.kind === "potion" ? "♥" : cr.kind === "weapon" ? "▸" : "◆", cr.x + cr.w / 2, cr.y + cr.h / 2 + 1);
    }
  }

  private drawPortal() {
    const ctx = this.ctx;
    const po = this.level.portal;
    const cx = po.x + po.w / 2;
    const cy = po.y + po.h / 2;
    ctx.save();
    if (this.portalActive) {
      const glow = ctx.createRadialGradient(cx, cy, 6, cx, cy, po.w * 1.6);
      glow.addColorStop(0, "rgba(56,189,248,0.55)");
      glow.addColorStop(1, "rgba(56,189,248,0)");
      ctx.fillStyle = glow;
      ctx.fillRect(cx - po.w * 1.6, cy - po.h, po.w * 3.2, po.h * 2);
      ctx.fillStyle = "#0ea5e9";
      ctx.beginPath();
      ctx.ellipse(cx, cy, po.w * 0.55, po.h * 0.48, 0, 0, 6.3);
      ctx.fill();
      ctx.strokeStyle = "#e0f2fe";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.ellipse(cx, cy, po.w * 0.4, po.h * 0.42, this.time * 2, 0, 6.3);
      ctx.stroke();
      ctx.strokeStyle = "rgba(255,255,255,0.5)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.ellipse(cx, cy, po.w * 0.26, po.h * 0.3, -this.time * 2.6, 0, 6.3);
      ctx.stroke();
    } else {
      ctx.strokeStyle = "rgba(148,163,184,0.5)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.ellipse(cx, cy, po.w * 0.45, po.h * 0.45, 0, 0, 6.3);
      ctx.stroke();
      ctx.fillStyle = "rgba(15,23,42,0.65)";
      ctx.beginPath();
      ctx.ellipse(cx, cy, po.w * 0.4, po.h * 0.4, 0, 0, 6.3);
      ctx.fill();
      ctx.fillStyle = "rgba(148,163,184,0.65)";
      ctx.font = `13px ${this.data.settings.hud.font}`;
      ctx.textAlign = "center";
      ctx.fillText("封印中", cx, cy + 4);
    }
    ctx.restore();
  }

  private drawPickups() {
    const ctx = this.ctx;
    for (const pk of this.pickups) {
      const cx = pk.x + pk.w / 2;
      const cy = pk.y + pk.h / 2 + Math.sin(pk.bob) * 3;
      const colors: Record<string, string> = {
        potion: "#4ade80", medkit: "#22c55e", mp: "#38bdf8", shield: "#c084fc", weapon: "#fb923c", gold: "#fbbf24",
      };
      const icons: Record<string, string> = { potion: "♥", medkit: "+", mp: "✦", shield: "◈", weapon: "▸", gold: "◆" };
      const color = colors[pk.kind] || "#fff";
      ctx.save();
      const glow = ctx.createRadialGradient(cx, cy, 2, cx, cy, 24);
      glow.addColorStop(0, color + "aa");
      glow.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = glow;
      ctx.fillRect(cx - 26, cy - 26, 52, 52);
      ctx.fillStyle = color;
      ctx.font = `bold 17px ${this.data.settings.hud.font}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.shadowColor = color;
      ctx.shadowBlur = 10;
      ctx.fillText(icons[pk.kind] || "?", cx, cy + 1);
      ctx.restore();
    }
  }

  private clipFor(binding?: AnimBinding): AnimClip | null {
    if (!binding || !binding.clipId) return null;
    const clip = this.data.clips.find((c) => c.id === binding.clipId);
    return clip && clip.frames.length > 0 ? clip : null;
  }

  private drawBoundClip(
    x: number, y: number, w: number, h: number, facing: number,
    key: string, anims: Record<string, AnimBinding | undefined>, time: number,
    fallback: () => void
  ) {
    const binding = anims[key];
    const clip = this.clipFor(binding);
    if (clip) {
      drawClipAt(this.ctx, clip, time, {
        anchorX: x + w / 2,
        anchorY: y + h,
        facing,
        scale: binding!.scale || 1,
        offsetX: binding!.offsetX || 0,
        offsetY: binding!.offsetY || 0,
      });
      return true;
    }
    fallback();
    return false;
  }

  private drawPlayer() {
    const ctx = this.ctx;
    const p = this.player;
    const x = p.x;
    const y = p.y;
    const w = p.w;
    const h = p.h;
    const anims = p.def.anims as Record<string, AnimBinding | undefined>;
    const usedClip = this.drawBoundClip(x, y, w, h, p.facing, p.clipKey, anims, p.clipTime, () => this.drawPlayerProcedural());
    if (!usedClip) return;
    if (p.hitFlash > 0) {
      ctx.save();
      ctx.globalAlpha = 0.35;
      ctx.fillStyle = "#fff";
      ctx.fillRect(x - 2, y - 2, w + 4, h + 4);
      ctx.restore();
    }
    this.drawPlayerEffects();
  }

  private drawPlayerEffects() {
    const ctx = this.ctx;
    const p = this.player;
    const cx = p.x + p.w / 2;
    const cy = p.y + p.h / 2;
    if (p.shield > 0) {
      ctx.save();
      ctx.strokeStyle = "rgba(192,132,252,0.8)";
      ctx.lineWidth = 2;
      ctx.shadowColor = "#c084fc";
      ctx.shadowBlur = 12;
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(p.w, p.h) * 0.78, 0, 6.3);
      ctx.stroke();
      ctx.restore();
    }
    if (p.guarding) {
      ctx.save();
      ctx.strokeStyle = p.guardTime < 0.25 ? "#fde047" : "#38bdf8";
      ctx.lineWidth = 3;
      ctx.shadowColor = ctx.strokeStyle;
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.arc(cx, cy, 30, -Math.PI / 2 + (p.facing > 0 ? 0 : Math.PI), Math.PI / 2 + (p.facing > 0 ? 0 : Math.PI));
      ctx.stroke();
      ctx.restore();
    }
    if (p.meleeActive > 0) {
      const prog = 1 - p.meleeActive / 0.16;
      const r = p.meleeRange * (p.meleeCombo === 3 ? 1.2 : 1);
      ctx.save();
      ctx.globalAlpha = 0.8 * (1 - prog);
      ctx.strokeStyle = p.meleeCombo === 3 ? "#fde047" : "#e2e8f0";
      ctx.lineWidth = p.meleeCombo === 3 ? 12 : 7;
      ctx.lineCap = "round";
      ctx.shadowColor = ctx.strokeStyle;
      ctx.shadowBlur = 14;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(p.meleeAngle) * 10, cy + Math.sin(p.meleeAngle) * 8, r, p.meleeAngle - 0.9 + prog * 0.9, p.meleeAngle + 0.9 + prog * 0.9);
      ctx.stroke();
      ctx.restore();
    }
  }

  private drawPlayerProcedural() {
    const ctx = this.ctx;
    const p = this.player;
    const colors = p.def.colors;
    const cx = p.x + p.w / 2;
    const feet = p.y + p.h;
    const crouch = p.crouch ? 8 : 0;
    const bodyY = p.y + 16 + crouch;
    const run = p.onGround && Math.abs(p.vx) > 25;
    const legSwing = run ? Math.sin(p.animTime) * 9 : 0;

    // 围巾
    ctx.strokeStyle = "#ef4444";
    ctx.lineWidth = 5;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(cx - p.facing * 2, bodyY + 2);
    for (const n of p.scarf) ctx.lineTo(n.x, n.y);
    ctx.stroke();

    ctx.save();
    ctx.translate(cx, feet);
    if (p.spinAngle > 0) ctx.rotate(p.facing > 0 ? p.spinAngle : -p.spinAngle);
    if (p.facing < 0) ctx.scale(-1, 1);

    // 腿
    ctx.strokeStyle = colors.dark;
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(-4, -18 - crouch);
    ctx.lineTo(-5 + legSwing, -2);
    ctx.moveTo(5, -18 - crouch);
    ctx.lineTo(5 - legSwing, -2);
    ctx.stroke();
    ctx.fillStyle = colors.head;
    ctx.fillRect(-10 + legSwing, -5, 9, 5);
    ctx.fillRect(2 - legSwing, -5, 9, 5);

    // 身体
    ctx.fillStyle = colors.body;
    roundRect(ctx, -10, -38 - crouch, 20, 22 + crouch, 5);
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.12)";
    ctx.fillRect(-10, -37 - crouch, 20, 2);
    // 战术背心
    ctx.fillStyle = colors.accent;
    ctx.fillRect(-9, -31 - crouch, 18, 3);
    ctx.fillStyle = "#1e293b";
    ctx.fillRect(-6, -27 - crouch, 12, 7);

    // 头
    ctx.fillStyle = "#fcd34d";
    ctx.beginPath();
    ctx.arc(1, -46 - crouch, 8, 0, 6.3);
    ctx.fill();
    ctx.fillStyle = "#eab308";
    ctx.fillRect(-7, -53 - crouch, 16, 5);
    ctx.fillStyle = colors.dark;
    ctx.fillRect(2, -48 - crouch, 6, 3);
    ctx.fillStyle = "#38bdf8";
    ctx.fillRect(3, -47 - crouch, 4, 1.5);

    // 手持武器
    const w = this.data.weapons[p.weaponIdx];
    const recoil = p.recoilVisual * 5;
    ctx.save();
    ctx.translate(2, -30 - crouch);
    ctx.rotate(p.onLadder ? -Math.PI / 2 : 0.03);
    ctx.fillStyle = "#111827";
    ctx.fillRect(0 - recoil, -3, 24, 6);
    ctx.fillStyle = w ? w.color : "#94a3b8";
    ctx.fillRect(18 - recoil, -2, 7, 4);
    if (w && (w.id === "shotgun" || w.id === "rocket")) {
      ctx.fillStyle = "#334155";
      ctx.fillRect(6 - recoil, -6, 9, 3);
    }
    ctx.restore();

    // 近战光刃
    if (p.meleeActive > 0 || p.rmbMode === "melee") {
      ctx.save();
      ctx.translate(7, -28 - crouch);
      ctx.rotate(-0.5 + (p.meleeActive > 0 ? -1.1 : 0));
      ctx.strokeStyle = "rgba(226,232,240,0.85)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, -24);
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }

  private drawEnemy(e: RuntimeEnemy) {
    if (e.assetId) {
      const img = this.image(e.assetId);
      if (img) {
        const ctx = this.ctx;
        ctx.save();
        ctx.translate(e.x + e.w / 2, e.y);
        if (e.facing < 0) ctx.scale(-1, 1);
        ctx.drawImage(img, -e.w / 2, 0, e.w, e.h);
        ctx.restore();
        if (e.hitFlash > 0) {
          ctx.save();
          ctx.globalAlpha = 0.4;
          ctx.fillStyle = "#fff";
          ctx.fillRect(e.x - 2, e.y - 2, e.w + 4, e.h + 4);
          ctx.restore();
        }
        return;
      }
    }
    const used = this.drawBoundClip(e.x, e.y, e.w, e.h, e.facing, e.clipKey, e.def.anims as Record<string, AnimBinding | undefined>, e.clipTime, () => this.drawEnemyProcedural(e));
    if (used && e.hitFlash > 0) {
      const ctx = this.ctx;
      ctx.save();
      ctx.globalAlpha = 0.4;
      ctx.fillStyle = "#fff";
      ctx.fillRect(e.x - 2, e.y - 2, e.w + 4, e.h + 4);
      ctx.restore();
    }
    if (e.freezeTimer > 0) {
      const ctx = this.ctx;
      ctx.save();
      ctx.fillStyle = "rgba(103,232,249,0.28)";
      ctx.fillRect(e.x - 3, e.y - 3, e.w + 6, e.h + 6);
      ctx.strokeStyle = "rgba(224,242,254,0.7)";
      ctx.strokeRect(e.x - 3, e.y - 3, e.w + 6, e.h + 6);
      ctx.restore();
    }
  }

  private drawEnemyProcedural(e: RuntimeEnemy) {
    const ctx = this.ctx;
    const c = e.def.colors;
    const cx = e.x + e.w / 2;
    const feet = e.y + e.h;
    const ai = e.def.ai;
    if (ai === "drone") {
      ctx.save();
      ctx.translate(cx, e.y + e.h / 2 + Math.sin(e.anim) * 2);
      ctx.fillStyle = c.body;
      roundRect(ctx, -e.w / 2, -e.h / 2, e.w, e.h, 8);
      ctx.fill();
      ctx.fillStyle = "#94a3b8";
      ctx.fillRect(-e.w / 2 - 4, -e.h / 2 - 2, 8, 2);
      ctx.fillRect(e.w / 2 - 4, -e.h / 2 - 2, 8, 2);
      ctx.fillStyle = c.head;
      ctx.shadowColor = c.head;
      ctx.shadowBlur = 8;
      ctx.beginPath();
      ctx.arc(e.facing * 6, 2, 4, 0, 6.3);
      ctx.fill();
      ctx.restore();
      return;
    }
    if (ai === "turret") {
      ctx.save();
      ctx.translate(cx, feet);
      ctx.fillStyle = c.dark;
      ctx.fillRect(-e.w / 2, -10, e.w, 10);
      ctx.fillStyle = c.body;
      roundRect(ctx, -14, -30, 28, 22, 6);
      ctx.fill();
      ctx.fillStyle = c.head;
      ctx.beginPath();
      ctx.arc(0, -30, 7, 0, 6.3);
      ctx.fill();
      ctx.save();
      ctx.translate(0, -30);
      ctx.rotate(e.aimAngle);
      ctx.fillStyle = "#0f172a";
      ctx.fillRect(0, -3, 24, 6);
      ctx.fillStyle = c.accent;
      ctx.fillRect(18, -2, 5, 4);
      ctx.restore();
      ctx.restore();
      return;
    }
    ctx.save();
    ctx.translate(cx, feet);
    if (e.facing < 0) ctx.scale(-1, 1);
    const swing = Math.abs(e.vx) > 10 ? Math.sin(e.anim) * 7 : 0;
    ctx.strokeStyle = c.dark;
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(-4, -18);
    ctx.lineTo(-5 + swing, -2);
    ctx.moveTo(5, -18);
    ctx.lineTo(5 - swing, -2);
    ctx.stroke();
    ctx.fillStyle = c.body;
    roundRect(ctx, -11, -38, 22, 23, 5);
    ctx.fill();
    ctx.fillStyle = c.accent;
    ctx.fillRect(-10, -31, 20, 3);
    ctx.fillStyle = c.head;
    ctx.beginPath();
    ctx.arc(2, -46, 8, 0, 6.3);
    ctx.fill();
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(1, -49, 9, 4);
    ctx.fillStyle = "#f87171";
    ctx.fillRect(6, -48, 3, 2);
    if (e.def.shielded) {
      ctx.strokeStyle = "#60a5fa";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(8, -28, 18, -Math.PI / 2, Math.PI / 2);
      ctx.stroke();
    }
    if (ai === "rifle" || ai === "grenadier") {
      ctx.fillStyle = "#111827";
      ctx.fillRect(8, -30, 20, 5);
      ctx.fillStyle = c.accent;
      ctx.fillRect(25, -29, 5, 3);
    }
    if (e.attackFlash > 0) {
      ctx.fillStyle = "rgba(253,224,71,0.9)";
      ctx.beginPath();
      ctx.arc(e.def.ai === "rifle" ? 30 : 10, -28, 5, 0, 6.3);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawBoss(b: RuntimeBoss) {
    const used = this.drawBoundClip(b.x, b.y, b.w, b.h, b.facing, b.clipKey, b.def.anims as Record<string, AnimBinding | undefined>, b.clipTime, () => this.drawBossProcedural(b));
    const ctx = this.ctx;
    if (b.hitFlash > 0) {
      ctx.save();
      ctx.globalAlpha = 0.5;
      ctx.fillStyle = "#fff";
      ctx.fillRect(b.x - 3, b.y - 3, b.w + 6, b.h + 6);
      ctx.restore();
    }
    if (!used) return;
  }

  private drawBossProcedural(b: RuntimeBoss) {
    const ctx = this.ctx;
    const c = b.def.colors;
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    const type = b.bossType;
    ctx.save();
    if (type === "tank") {
      ctx.translate(cx, b.y + b.h);
      ctx.fillStyle = "#1e293b";
      ctx.fillRect(-b.w / 2, -18, b.w, 18);
      ctx.fillStyle = "#334155";
      for (let i = 0; i < 6; i++) {
        ctx.beginPath();
        ctx.arc(-b.w / 2 + 12 + i * 20, -9, 7, 0, 6.3);
        ctx.fill();
      }
      ctx.fillStyle = c.body;
      roundRect(ctx, -b.w / 2 + 8, -58, b.w - 16, 40, 8);
      ctx.fill();
      ctx.fillStyle = c.head;
      roundRect(ctx, -24, -80, 48, 26, 6);
      ctx.fill();
      ctx.save();
      ctx.translate(0, -68);
      ctx.rotate(b.facing > 0 ? 0 : Math.PI);
      ctx.fillStyle = "#0f172a";
      ctx.fillRect(0, -6, 62, 12);
      ctx.fillStyle = c.accent;
      ctx.fillRect(54, -4, 8, 8);
      ctx.restore();
      ctx.fillStyle = "rgba(239,68,68,0.9)";
      ctx.beginPath();
      ctx.arc(-12, -52, 4, 0, 6.3);
      ctx.fill();
    } else if (type === "golem") {
      ctx.translate(cx, b.y + b.h);
      ctx.fillStyle = c.dark;
      ctx.fillRect(-38, -30, 22, 30);
      ctx.fillRect(16, -30, 22, 30);
      ctx.fillStyle = c.body;
      roundRect(ctx, -34, -90, 68, 62, 12);
      ctx.fill();
      ctx.fillStyle = c.head;
      ctx.beginPath();
      ctx.arc(0, -104, 22, 0, 6.3);
      ctx.fill();
      ctx.fillStyle = c.accent;
      ctx.shadowColor = c.accent;
      ctx.shadowBlur = 18;
      ctx.beginPath();
      ctx.arc(0, -68, 9, 0, 6.3);
      ctx.fill();
      ctx.fillStyle = c.dark;
      ctx.fillRect(-56, -86, 20, 46);
      ctx.fillRect(36, -86, 20, 46);
    } else if (type === "scorpion") {
      ctx.translate(cx, b.y + b.h);
      ctx.fillStyle = c.dark;
      for (let i = -2; i <= 2; i++) ctx.fillRect(i * 14 - 2, -30, 4, 30);
      ctx.fillStyle = c.body;
      roundRect(ctx, -46, -58, 92, 32, 14);
      ctx.fill();
      ctx.fillStyle = c.head;
      roundRect(ctx, 26, -62, 34, 22, 8);
      ctx.fill();
      ctx.strokeStyle = c.head;
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.moveTo(-44, -50);
      ctx.quadraticCurveTo(-76, -70, -58, -92);
      ctx.stroke();
      ctx.fillStyle = c.accent;
      ctx.beginPath();
      ctx.arc(34, -58, 3, 0, 6.3);
      ctx.fill();
      ctx.strokeStyle = c.body;
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(34, -54);
      ctx.lineTo(64, -42);
      ctx.moveTo(-34, -54);
      ctx.lineTo(-62, -40);
      ctx.stroke();
    } else if (type === "dreadnought") {
      ctx.translate(cx, cy);
      ctx.fillStyle = c.body;
      roundRect(ctx, -b.w / 2, -28, b.w, 56, 18);
      ctx.fill();
      ctx.fillStyle = "#0f172a";
      ctx.fillRect(-b.w / 2 - 18, -12, 18, 24);
      ctx.fillRect(b.w / 2, -12, 18, 24);
      ctx.fillStyle = c.head;
      ctx.shadowColor = c.head;
      ctx.shadowBlur = 14;
      ctx.beginPath();
      ctx.arc(b.facing * 20, 0, 13, 0, 6.3);
      ctx.fill();
      ctx.fillStyle = "rgba(248,113,113,0.8)";
      ctx.fillRect(-40, 22, 20, 5);
      ctx.fillRect(12, 22, 20, 5);
    } else if (type === "behemoth") {
      ctx.translate(cx, b.y + b.h);
      ctx.fillStyle = c.body;
      ctx.beginPath();
      ctx.ellipse(0, -44, b.w / 2, 46, 0, 0, 6.3);
      ctx.fill();
      ctx.fillStyle = c.head;
      for (let i = 0; i < 3; i++) {
        ctx.beginPath();
        ctx.arc(-18 + i * 18, -58 + (i % 2) * 8, 6, 0, 6.3);
        ctx.fill();
      }
      ctx.strokeStyle = c.dark;
      ctx.lineWidth = 9;
      ctx.beginPath();
      ctx.moveTo(-30, -40);
      ctx.lineTo(-52, -12);
      ctx.moveTo(30, -40);
      ctx.lineTo(52, -12);
      ctx.stroke();
      ctx.fillStyle = c.accent;
      ctx.globalAlpha = 0.5;
      ctx.beginPath();
      ctx.arc(0, -42, 20 + Math.sin(this.time * 3) * 3, 0, 6.3);
      ctx.fill();
    } else {
      // warden
      ctx.translate(cx, b.y + b.h);
      ctx.fillStyle = "#1e1b4b";
      ctx.beginPath();
      ctx.moveTo(-40, 0);
      ctx.lineTo(-24, -86);
      ctx.lineTo(24, -86);
      ctx.lineTo(40, 0);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = c.body;
      ctx.fillRect(-18, -84, 36, 52);
      ctx.fillStyle = c.head;
      ctx.beginPath();
      ctx.arc(0, -94, 16, 0, 6.3);
      ctx.fill();
      ctx.strokeStyle = c.accent;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, -94, 22, Math.PI, 0);
      ctx.stroke();
      ctx.fillStyle = c.accent;
      ctx.shadowColor = c.accent;
      ctx.shadowBlur = 16;
      ctx.beginPath();
      ctx.arc(0, -60, 7, 0, 6.3);
      ctx.fill();
    }
    ctx.restore();
    if (b.phase === 2) {
      ctx.save();
      ctx.strokeStyle = "rgba(239,68,68,0.55)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(b.w, b.h) * 0.7 + Math.sin(this.time * 5) * 4, 0, 6.3);
      ctx.stroke();
      ctx.restore();
    }
  }

  private drawBullets() {
    const ctx = this.ctx;
    for (const b of this.bullets) {
      const trail = b.weaponId === "railgun" ? 26 : b.weaponId === "rocket" ? 16 : 8;
      const ang = Math.atan2(b.vy, b.vx);
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(ang);
      const grd = ctx.createLinearGradient(-trail, 0, 0, 0);
      grd.addColorStop(0, "rgba(0,0,0,0)");
      grd.addColorStop(1, b.color);
      ctx.fillStyle = grd;
      ctx.fillRect(-trail, -b.r * 0.55, trail, b.r * 1.1);
      ctx.fillStyle = b.color;
      ctx.shadowColor = b.color;
      ctx.shadowBlur = 12;
      ctx.beginPath();
      ctx.arc(0, 0, b.r, 0, 6.3);
      ctx.fill();
      if (b.weaponId === "rocket" || b.weaponId === "fireball") {
        ctx.fillStyle = "#fef9c3";
        ctx.beginPath();
        ctx.arc(b.r * 0.4, 0, b.r * 0.45, 0, 6.3);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  private drawEnemyBullets() {
    const ctx = this.ctx;
    for (const eb of this.enemyBullets) {
      ctx.save();
      ctx.shadowColor = eb.color;
      ctx.shadowBlur = 12;
      ctx.fillStyle = eb.color;
      ctx.beginPath();
      ctx.arc(eb.x, eb.y, eb.r, 0, 6.3);
      ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,0.55)";
      ctx.beginPath();
      ctx.arc(eb.x - eb.r * 0.25, eb.y - eb.r * 0.25, eb.r * 0.35, 0, 6.3);
      ctx.fill();
      if (eb.grenade) {
        ctx.strokeStyle = "rgba(255,255,255,0.35)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(eb.x, eb.y, eb.r + 5 + Math.sin(this.time * 12) * 2, 0, 6.3);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  private drawMeteors() {
    const ctx = this.ctx;
    for (const m of this.meteors) {
      if (m.delay > 0) continue;
      ctx.save();
      const grd = ctx.createLinearGradient(m.x - 90, m.y - 60, m.x, m.y);
      grd.addColorStop(0, "rgba(249,115,22,0)");
      grd.addColorStop(1, "#f97316");
      ctx.fillStyle = grd;
      ctx.beginPath();
      ctx.moveTo(m.x - 90, m.y - 60);
      ctx.lineTo(m.x - 18, m.y - 10);
      ctx.lineTo(m.x + 18, m.y - 10);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#fde047";
      ctx.shadowColor = "#f97316";
      ctx.shadowBlur = 24;
      ctx.beginPath();
      ctx.arc(m.x, m.y, 16, 0, 6.3);
      ctx.fill();
      ctx.restore();
    }
  }

  private drawBeams() {
    const ctx = this.ctx;
    for (const b of this.beams) {
      ctx.save();
      ctx.globalAlpha = Math.min(1, b.life * 4);
      ctx.strokeStyle = b.color;
      ctx.lineWidth = 5;
      ctx.shadowColor = b.color;
      ctx.shadowBlur = 16;
      ctx.beginPath();
      ctx.moveTo(b.x1, b.y1);
      const segs = 6;
      for (let i = 1; i < segs; i++) {
        const t = i / segs;
        ctx.lineTo(b.x1 + (b.x2 - b.x1) * t + rand(-12, 12), b.y1 + (b.y2 - b.y1) * t + rand(-12, 12));
      }
      ctx.lineTo(b.x2, b.y2);
      ctx.stroke();
      ctx.strokeStyle = "rgba(255,255,255,0.7)";
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.restore();
    }
  }

  private drawShells() {
    const ctx = this.ctx;
    for (const s of this.shells) {
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.rotate(s.angle);
      ctx.fillStyle = "#fbbf24";
      ctx.fillRect(-3, -1.5, 6, 3);
      ctx.restore();
    }
  }

  private drawParticles() {
    const ctx = this.ctx;
    for (const p of this.particles) {
      const a = Math.max(0, p.life / p.maxLife);
      ctx.save();
      ctx.globalAlpha = a;
      if (p.ring) {
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(1, p.r ?? 0), 0, 6.3);
        ctx.stroke();
      } else {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(0.5, p.size ?? 3), 0, 6.3);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  private drawFloatTexts() {
    const ctx = this.ctx;
    ctx.textAlign = "center";
    for (const f of this.floatTexts) {
      ctx.save();
      ctx.globalAlpha = Math.min(1, f.life / f.maxLife * 1.8);
      ctx.fillStyle = f.color;
      ctx.font = `bold ${f.size}px ${this.data.settings.hud.font}`;
      ctx.shadowColor = "rgba(0,0,0,0.8)";
      ctx.shadowBlur = 4;
      ctx.fillText(f.text, f.x, f.y);
      ctx.restore();
    }
  }

  private drawLockOn() {
    const p = this.player;
    const target = p.lockedTarget;
    if (!target || target.dead) return;
    const ctx = this.ctx;
    const cx = target.x + target.w / 2;
    const cy = target.y + target.h / 2;
    const r = Math.max(target.w, target.h) * 0.65 + 6;
    ctx.save();
    ctx.strokeStyle = "rgba(56,189,248,0.85)";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 5]);
    ctx.lineDashOffset = -this.time * 24;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, 6.3);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#38bdf8";
    for (const a of [0, Math.PI / 2, Math.PI, (Math.PI * 3) / 2]) {
      ctx.fillRect(cx + Math.cos(a) * r - 2, cy + Math.sin(a) * r - 2, 4, 4);
    }
    ctx.restore();
  }

  private drawWeather() {
    const ctx = this.ctx;
    const w = this.biome.weather;
    ctx.save();
    for (const pt of this.weather) {
      if (w === "rain") {
        ctx.strokeStyle = "rgba(148,197,255,0.35)";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(pt.x, pt.y);
        ctx.lineTo(pt.x - 3, pt.y + 16);
        ctx.stroke();
      } else if (w === "snow") {
        ctx.fillStyle = "rgba(255,255,255,0.65)";
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pt.s * 0.7, 0, 6.3);
        ctx.fill();
      } else if (w === "embers" || w === "sparks") {
        ctx.fillStyle = w === "embers" ? "rgba(251,146,60,0.55)" : "rgba(250,204,21,0.55)";
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pt.s * 0.5, 0, 6.3);
        ctx.fill();
      } else if (w === "spores") {
        ctx.fillStyle = "rgba(190,242,100,0.5)";
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pt.s * 0.6, 0, 6.3);
        ctx.fill();
      } else {
        ctx.fillStyle = "rgba(216,180,254,0.5)";
        ctx.fillRect(pt.x, pt.y, pt.s, pt.s);
      }
    }
    ctx.restore();
  }

  private drawScreenFX() {
    const ctx = this.ctx;
    if (this.player.hp > 0 && this.player.hp / this.player.maxHp < 0.3) {
      const pulse = 0.18 + Math.sin(this.time * 6) * 0.06;
      const grd = ctx.createRadialGradient(this.viewW / 2, this.viewH / 2, this.viewH * 0.35, this.viewW / 2, this.viewH / 2, this.viewH * 0.8);
      grd.addColorStop(0, "rgba(220,38,38,0)");
      grd.addColorStop(1, `rgba(220,38,38,${pulse})`);
      ctx.fillStyle = grd;
      ctx.fillRect(0, 0, this.viewW, this.viewH);
    }
  }

  // ============================================================
  // HUD
  // ============================================================
  private hudPanel(x: number, y: number, w: number, h: number, r = 12) {
    const ctx = this.ctx;
    const hud = this.data.settings.hud;
    ctx.save();
    if (hud.panelImageId) {
      this.drawAsset(hud.panelImageId, x, y, w, h, 0.92);
    } else {
      ctx.fillStyle = hud.panelColor || "rgba(15,20,30,0.88)";
      roundRect(ctx, x, y, w, h, r);
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.08)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.restore();
  }

  private hudBar(x: number, y: number, w: number, h: number, ratio: number, color: string, icon: string, value: string) {
    const ctx = this.ctx;
    const hud = this.data.settings.hud;
    ctx.save();
    ctx.fillStyle = "rgba(2,6,23,0.7)";
    roundRect(ctx, x, y, w, h, h / 2);
    ctx.fill();
    const fw = Math.max(0, Math.min(1, ratio)) * (w - 4);
    if (fw > 0) {
      const grd = ctx.createLinearGradient(x, y, x, y + h);
      grd.addColorStop(0, color);
      grd.addColorStop(1, color + "bb");
      ctx.fillStyle = grd;
      roundRect(ctx, x + 2, y + 2, fw, h - 4, (h - 4) / 2);
      ctx.fill();
    }
    ctx.fillStyle = hud.textColor;
    ctx.font = `11px ${hud.font}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(icon, x + 7, y + h / 2 + 0.5);
    ctx.textAlign = "right";
    ctx.fillText(value, x + w - 7, y + h / 2 + 0.5);
    ctx.restore();
  }

  private drawIcon(assetId: number | null | undefined, emoji: string, cx: number, cy: number, size: number, color?: string) {
    const ctx = this.ctx;
    if (assetId) {
      const img = this.image(assetId);
      if (img) {
        ctx.drawImage(img, cx - size / 2, cy - size / 2, size, size);
        return;
      }
    }
    ctx.save();
    ctx.fillStyle = color || this.data.settings.hud.accent;
    ctx.font = `${Math.floor(size * 0.82)}px ${this.data.settings.hud.font}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(emoji, cx, cy + 1);
    ctx.restore();
  }

  private renderHud() {
    const ctx = this.ctx;
    const W = this.viewW;
    const H = this.viewH;
    const hud = this.data.settings.hud;
    const p = this.player;
    ctx.save();
    ctx.textBaseline = "middle";

    // ---- 左上：生命 / 能量 / 护罩 ----
    this.hudPanel(16, 14, 300, 112);
    if (hud.logoImageId) {
      this.drawAsset(hud.logoImageId, 26, 22, 54, 24);
    } else {
      ctx.fillStyle = hud.accent;
      ctx.font = `bold 13px ${hud.font}`;
      ctx.textAlign = "left";
      ctx.fillText(`STAGE ${this.stageIndex + 1}/${this.levels.length}`, 28, 34);
    }
    ctx.fillStyle = hud.textColor;
    ctx.font = `bold 14px ${hud.font}`;
    ctx.textAlign = "left";
    ctx.fillText(this.level.name, 102, 34);
    this.hudBar(28, 46, 276, 20, p.hp / p.maxHp, hud.hpColor, "♥", `${Math.ceil(p.hp)} / ${p.maxHp}`);
    this.hudBar(28, 70, 276, 16, p.mp / p.maxMp, hud.mpColor, "✦", `${Math.floor(p.mp)} / ${p.maxMp}`);
    this.hudBar(28, 90, 276, 12, p.shield / 100, hud.shieldColor, "◈", `${Math.floor(p.shield)}`);
    ctx.fillStyle = "rgba(226,232,240,0.66)";
    ctx.font = `11px ${hud.font}`;
    ctx.textAlign = "left";
    ctx.fillText(this.objectiveText(), 28, 114);

    // ---- 右上：金币 / 击杀 / 得分 / 遗物 ----
    this.hudPanel(W - 262, 14, 246, 112);
    ctx.textAlign = "left";
    ctx.font = `12px ${hud.font}`;
    ctx.fillStyle = "#fbbf24";
    ctx.fillText(`◆ ${p.gold}`, W - 244, 34);
    ctx.fillStyle = "#f87171";
    ctx.fillText(`☠ ${p.kills}`, W - 172, 34);
    ctx.fillStyle = hud.textColor;
    ctx.fillText(`★ ${p.score}`, W - 110, 34);
    ctx.fillStyle = "rgba(226,232,240,0.55)";
    ctx.font = `10px ${hud.font}`;
    ctx.fillText(`遗物 ${p.relicList.length}`, W - 244, 54);
    for (let i = 0; i < Math.min(10, p.relicList.length); i++) {
      this.drawIcon(p.relicList[i].iconAssetId, p.relicList[i].icon, W - 238 + i * 21, 76, 18, hud.accent);
    }
    ctx.fillStyle = "rgba(226,232,240,0.55)";
    ctx.font = `10px ${hud.font}`;
    ctx.fillText(`血瓶 ${p.potions}/${p.maxPotions}`, W - 244, 100);
    ctx.fillText(`右键 ${p.rmbMode === "guard" ? "格挡" : "近战"} · T 锁敌 ${p.autoLock ? "开" : "关"}`, W - 160, 100);
    // 护符
    this.drawIcon(null, "🜂", W - 42, 104, 16, hud.accent);

    // ---- 顶部：Boss 血条 / 关卡进度 ----
    if (this.boss && this.bossTriggered && !this.boss.dead) {
      const bw = 600;
      const bx = (W - bw) / 2;
      this.hudPanel(bx, 16, bw, 44, 10);
      ctx.fillStyle = hud.textColor;
      ctx.font = `bold 12px ${hud.font}`;
      ctx.textAlign = "left";
      ctx.fillText(this.boss.name, bx + 16, 32);
      ctx.textAlign = "right";
      ctx.fillStyle = this.boss.phase === 2 ? "#f87171" : "#fbbf24";
      ctx.fillText(this.boss.phase === 2 ? "狂暴" : "首领", bx + bw - 16, 32);
      const barW = bw - 32;
      ctx.fillStyle = "rgba(2,6,23,0.8)";
      roundRect(ctx, bx + 16, 40, barW, 12, 6);
      ctx.fill();
      const ratio = Math.max(0, this.boss.hp / this.boss.maxHp);
      const grd = ctx.createLinearGradient(bx, 0, bx + barW, 0);
      grd.addColorStop(0, "#ef4444");
      grd.addColorStop(1, "#f59e0b");
      ctx.fillStyle = grd;
      roundRect(ctx, bx + 17, 41, Math.max(0, barW * ratio - 2), 10, 5);
      ctx.fill();
    } else {
      const pw = 260;
      const bx = (W - pw) / 2;
      ctx.fillStyle = "rgba(2,6,23,0.45)";
      roundRect(ctx, bx, 22, pw, 7, 4);
      ctx.fill();
      ctx.fillStyle = hud.accent;
      roundRect(ctx, bx, 22, pw * ((this.stageIndex + (this.portalActive ? 1 : 0.5)) / this.levels.length), 7, 4);
      ctx.fill();
      ctx.fillStyle = "rgba(226,232,240,0.7)";
      ctx.font = `10px ${hud.font}`;
      ctx.textAlign = "center";
      ctx.fillText(this.portalActive ? "传送门已开启 → 前往右侧" : "清除威胁 · 抵达关卡尽头", W / 2, 44);
    }

    // ---- 左上第二行：武器槽（参考原作与状态栏同侧，避免遮挡地面角色） ----
    const weapons = this.data.weapons;
    const slotW = 92;
    const barW = weapons.length * slotW + 16;
    this.hudPanel(16, 132, barW, 56);
    weapons.forEach((w, i) => {
      const x = 24 + i * slotW;
      const active = i === p.weaponIdx;
      const unlocked = p.unlocked[w.id];
      ctx.save();
      ctx.globalAlpha = unlocked ? 1 : 0.35;
      if (active) {
        ctx.fillStyle = "rgba(245,158,11,0.18)";
        roundRect(ctx, x - 2, 136, slotW - 4, 48, 8);
        ctx.fill();
        ctx.strokeStyle = hud.accent;
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
      this.drawIcon(w.iconAssetId, w.icon, x + 16, 160, 20, w.color);
      ctx.fillStyle = active ? hud.accent : hud.textColor;
      ctx.font = `10px ${hud.font}`;
      ctx.textAlign = "left";
      ctx.fillText(w.name.slice(0, 4), x + 31, 152);
      ctx.fillStyle = "rgba(226,232,240,0.55)";
      ctx.fillText(w.infinite ? "∞" : String(p.ammo[w.id] ?? 0), x + 31, 167);
      ctx.fillStyle = "rgba(226,232,240,0.4)";
      ctx.font = `9px ${hud.font}`;
      ctx.fillText(String(i + 1), x + 6, 138);
      ctx.restore();
    });

    // ---- 左上第三行：技能槽 ----
    const magics = this.data.magics;
    const mw = 68;
    const mx0 = 26;
    this.hudPanel(mx0 - 10, 198, magics.length * mw + 20, 58, 10);
    magics.forEach((m, i) => {
      const x = mx0 + i * mw;
      const cd = p.magicCds[m.id] || 0;
      const ready = cd <= 0 && p.mp >= m.mp;
      ctx.save();
      ctx.globalAlpha = ready ? 1 : 0.55;
      this.drawIcon(m.iconAssetId, m.icon, x + 24, 224, 20, m.color);
      ctx.fillStyle = ready ? hud.textColor : "rgba(148,163,184,0.8)";
      ctx.font = `10px ${hud.font}`;
      ctx.textAlign = "left";
      ctx.fillText(m.name.slice(0, 4), x + 36, 219);
      ctx.fillStyle = m.mp <= p.mp ? "#7dd3fc" : "#f87171";
      ctx.font = `9px ${hud.font}`;
      ctx.fillText(`${m.mp}MP`, x + 36, 233);
      ctx.fillStyle = "rgba(226,232,240,0.4)";
      ctx.fillText(String(i + 1), x + 4, 208);
      if (cd > 0) {
        ctx.fillStyle = "rgba(2,6,23,0.62)";
        roundRect(ctx, x + 2, 204, mw - 8, 48, 8);
        ctx.fill();
        ctx.fillStyle = "#e2e8f0";
        ctx.font = `bold 14px ${hud.font}`;
        ctx.textAlign = "center";
        ctx.fillText(cd.toFixed(1), x + mw / 2 - 4, 228);
      }
      ctx.restore();
    });

    // ---- 右下：操作提示 ----
    ctx.fillStyle = "rgba(226,232,240,0.45)";
    ctx.font = `10px ${hud.font}`;
    ctx.textAlign = "right";
    ctx.fillText("A/D 移动 · Space 跳 · Shift 冲刺", W - 20, H - 58);
    ctx.fillText("J 射击 · U 近战 · B 格挡 · H 血瓶 · R 换枪", W - 20, H - 42);
    ctx.fillText("1-7 技能 · Esc 暂停", W - 20, H - 26);

    // ---- 中央横幅 ----
    if (this.bannerTimer > 0) {
      const alpha = Math.min(1, this.bannerTimer * 2);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = "rgba(2,6,23,0.72)";
      roundRect(ctx, W / 2 - 260, H * 0.24, 520, 52, 10);
      ctx.fill();
      ctx.strokeStyle = hud.accent;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = hud.accent;
      ctx.font = `bold 22px ${hud.font}`;
      ctx.textAlign = "center";
      ctx.fillText(this.bannerText, W / 2, H * 0.24 + 27);
      ctx.restore();
    }

    // ---- 暂停遮罩 ----
    if (this.state === "paused") {
      ctx.fillStyle = "rgba(2,6,23,0.62)";
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = hud.textColor;
      ctx.font = `bold 40px ${hud.font}`;
      ctx.textAlign = "center";
      ctx.fillText("作战暂停", W / 2, H / 2 - 10);
      ctx.fillStyle = "rgba(226,232,240,0.6)";
      ctx.font = `14px ${hud.font}`;
      ctx.fillText("Esc 继续 · 或使用右侧按钮", W / 2, H / 2 + 32);
    }
    ctx.restore();
  }

  private objectiveText(): string {
    const obj = this.level.objective;
    if (this.portalActive) return "目标完成 · 进入传送门";
    if (obj.type === "boss") return "目标：击败区域首领";
    if (obj.type === "killAll") {
      const total = this.enemies.length + (this.boss ? 1 : 0);
      return `目标：清剿敌人 ${this.killCount}/${total}`;
    }
    if (obj.type === "reach") return "目标：抵达关卡终点";
    if (obj.type === "survive") return `目标：生存 ${Math.max(0, Math.ceil(obj.seconds - this.stageTime))} 秒`;
    return "目标：向前推进";
  }
}
