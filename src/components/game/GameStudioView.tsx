// 游戏工坊：项目壳 + 导航
import React, { useEffect, useRef, useState } from "react";
import {
  ArrowLeft, Boxes, Clapperboard, Download, Film, Gamepad2, Layers3,
  Loader2, Plus, Save, Sparkles, Swords, Trash2, Upload, Wand2, Copy,
} from "lucide-react";
import { useGameStore } from "@/store/useGameStore";
import { gameApi } from "@/game/api";
import type { GameProjectData } from "@/game/types";
import GameOverview from "./GameOverview";
import AnimationDirector from "./AnimationDirector";
import ActorStudio from "./ActorStudio";
import LevelEditor from "./LevelEditor";
import GamePlayer from "./GamePlayer";
import { Modal } from "./kit";

const TABS: { key: "overview" | "anim" | "actor" | "level" | "play"; label: string; icon: React.ReactNode; hint: string }[] = [
  { key: "overview", label: "总览 / 数值", icon: <Sparkles size={14} />, hint: "项目设置、武器、技能、遗物、素材皮肤" },
  { key: "anim", label: "动画导演台", icon: <Film size={14} />, hint: "雪碧图切帧 → 帧动画 → 绑定角色动作" },
  { key: "actor", label: "角色工坊", icon: <Swords size={14} />, hint: "玩家 / 敌人 / Boss 属性与动作" },
  { key: "level", label: "关卡编辑器", icon: <Layers3 size={14} />, hint: "平台、机关、敌人、Boss、目标与奖励" },
  { key: "play", label: "运行试玩", icon: <Gamepad2 size={14} />, hint: "真实战斗试玩，验证素材与参数" },
];

export default function GameStudioView({ initialProjectId }: { initialProjectId?: number }) {
  const {
    projects, projectId, data, projectName, projectDescription, dirty, saving, revision, error,
    loadProjects, openProject, createProject, deleteProject, duplicateProject, importProject,
    saveNow, closeProject, setTab, activeTab, setName, setDescription,
  } = useGameStore();
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [template, setTemplate] = useState<"full" | "blank">("full");
  const [importing, setImporting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  const [projectPicker, setProjectPicker] = useState(false);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const bootstrapped = useRef(false);
  const openedInitial = useRef(false);

  useEffect(() => {
    void loadProjects().finally(() => setLoadedOnce(true));
  }, [loadProjects]);

  useEffect(() => {
    if (!initialProjectId || openedInitial.current) return;
    if (!projects.some((p) => p.id === initialProjectId)) return;
    openedInitial.current = true;
    void openProject(initialProjectId);
  }, [initialProjectId, projects, openProject]);

  // 首次进入且没有任何项目时，自动铺好原版游戏模板
  useEffect(() => {
    if (!loadedOnce || bootstrapped.current || projectId || projects.length > 0) return;
    const flag = localStorage.getItem("slicelab.game.bootstrapped");
    if (flag) return;
    bootstrapped.current = true;
    localStorage.setItem("slicelab.game.bootstrapped", "1");
    void createProject("铁血奥术：合金突击（可编辑）", "full");
  }, [loadedOnce, projects.length, projectId, createProject]);

  // 自动保存
  useEffect(() => {
    if (!projectId || !dirty) return;
    const t = window.setTimeout(() => { void saveNow(true); }, 2600);
    return () => window.clearTimeout(t);
  }, [revision, projectId, dirty, saveNow]);

  // Ctrl+S
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void saveNow();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [saveNow]);

  const handleImport = async (file: File) => {
    setImporting(true);
    try {
      const raw = JSON.parse(await file.text());
      const config = raw.config ?? raw;
      if (!config || !config.settings || !Array.isArray(config.levels)) {
        throw new Error("不是有效的游戏项目文件");
      }
      await importProject(config as GameProjectData, raw.name);
    } catch (e: any) {
      alert(e?.message || "导入失败");
    } finally {
      setImporting(false);
    }
  };

  // ============ 项目列表 ============
  if (!projectId || !data) {
    return (
      <div className="h-full overflow-auto p-6">
        <div className="mx-auto max-w-6xl">
          <div className="mb-6 flex items-end justify-between gap-4">
            <div>
              <div className="mb-1 flex items-center gap-2">
                <span className="badge border border-accent/30 bg-accent/10 text-accent">
                  <Gamepad2 size={10} /> GAME STUDIO
                </span>
                <span className="text-[11px] text-fg-dim">数据驱动 · 素材可替换 · 可视化编辑</span>
              </div>
              <h1 className="font-display text-2xl font-semibold tracking-tight">游戏工坊</h1>
              <p className="mt-1 max-w-2xl text-xs leading-relaxed text-fg-muted">
                把参考游戏完整拆成可编辑要素：动画导演台生成帧动画，素材库替换角色/场景/UI，
                关卡编辑器摆放平台、机关与 Boss，运行试玩直接验证手感。
              </p>
            </div>
            <div className="flex items-center gap-2">
              <input
                ref={fileRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) void handleImport(f); e.target.value = ""; }}
              />
              <button className="btn-ghost text-xs" onClick={() => fileRef.current?.click()} disabled={importing}>
                {importing ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />} 导入项目
              </button>
              <button className="btn-primary text-xs" onClick={() => setCreating(true)}>
                <Plus size={13} /> 新建项目
              </button>
            </div>
          </div>

          {error && <div className="mb-4 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">{error}</div>}

          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {projects.map((p) => (
              <div key={p.id} className="panel group relative overflow-hidden p-4 transition hover:border-ink-500">
                <button className="absolute inset-0 z-0" onClick={() => void openProject(p.id)} aria-label={p.name} />
                <div className="relative z-10 pointer-events-none">
                  <div className="mb-3 flex items-start justify-between">
                    <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-accent/30 bg-accent/10">
                      <Gamepad2 size={18} className="text-accent" />
                    </div>
                    <span className="font-mono text-[10px] text-fg-dim">v{p.version}</span>
                  </div>
                  <h3 className="truncate text-sm font-semibold">{p.name}</h3>
                  <p className="mt-0.5 line-clamp-2 h-8 text-[11px] leading-4 text-fg-dim">{p.description || "未填写描述"}</p>
                  <div className="mt-3 flex flex-wrap gap-1.5 text-[10px] text-fg-muted">
                    <span className="rounded bg-ink-800 px-1.5 py-0.5">{p.stats?.levels ?? 0} 关</span>
                    <span className="rounded bg-ink-800 px-1.5 py-0.5">{p.stats?.actors ?? 0} 角色</span>
                    <span className="rounded bg-ink-800 px-1.5 py-0.5">{p.stats?.clips ?? 0} 动画</span>
                    <span className="rounded bg-ink-800 px-1.5 py-0.5">{p.stats?.weapons ?? 0} 武器</span>
                  </div>
                  <div className="mt-3 flex items-center justify-between border-t border-ink-700 pt-2 text-[10px] text-fg-dim">
                    <span className="font-mono">{new Date(p.updated_at).toLocaleString("zh-CN", { hour12: false })}</span>
                    <div className="pointer-events-auto flex items-center gap-1">
                      <button className="rounded p-1 hover:bg-ink-800 hover:text-fg" title="复制" onClick={() => void duplicateProject(p.id)}><Copy size={12} /></button>
                      <button className="rounded p-1 hover:bg-danger/10 hover:text-danger" title="删除" onClick={() => setConfirmDelete(p.id)}><Trash2 size={12} /></button>
                    </div>
                  </div>
                </div>
              </div>
            ))}
            {projects.length === 0 && (
              <button
                onClick={() => void createProject("铁血奥术：合金突击（可编辑）", "full")}
                className="panel flex min-h-[180px] flex-col items-center justify-center gap-2 border-dashed p-4 text-fg-dim hover:border-accent/40 hover:text-accent"
              >
                <Wand2 size={22} />
                <span className="text-xs">一键铺好原版游戏模板（6 关 / 6 Boss / 全套数值）</span>
              </button>
            )}
          </div>
        </div>

        <Modal open={creating} title="新建游戏项目" onClose={() => setCreating(false)} width="560px" footer={
          <>
            <button className="btn-ghost text-xs" onClick={() => setCreating(false)}>取消</button>
            <button
              className="btn-primary text-xs"
              onClick={() => {
                const name = newName.trim() || (template === "full" ? "铁血奥术：合金突击（可编辑）" : "新的横版游戏");
                void createProject(name, template);
                setCreating(false);
                setNewName("");
              }}
            >创建</button>
          </>
        }>
          <div className="space-y-4">
            <label className="block">
              <span className="label mb-1 block">项目名称</span>
              <input className="input w-full" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="例如：赛博忍者外传" />
            </label>
            <div>
              <span className="label mb-1.5 block">起始模板</span>
              <div className="grid gap-2 sm:grid-cols-2">
                <button
                  onClick={() => setTemplate("full")}
                  className={`rounded-lg border p-3 text-left transition ${template === "full" ? "border-accent bg-accent/5 shadow-glow" : "border-ink-700 hover:border-ink-500"}`}
                >
                  <div className="mb-1 flex items-center gap-2 text-xs font-medium"><Boxes size={14} className="text-accent" /> 完整移植模板</div>
                  <p className="text-[11px] leading-4 text-fg-dim">6 个战区、6 个 Boss、6 类敌人、5 武器、7 技能、12 遗物，全部可改。</p>
                </button>
                <button
                  onClick={() => setTemplate("blank")}
                  className={`rounded-lg border p-3 text-left transition ${template === "blank" ? "border-accent bg-accent/5 shadow-glow" : "border-ink-700 hover:border-ink-500"}`}
                >
                  <div className="mb-1 flex items-center gap-2 text-xs font-medium"><Layers3 size={14} className="text-accent" /> 空白关卡</div>
                  <p className="text-[11px] leading-4 text-fg-dim">保留全部角色与数值，只给一张空场景，从零开始搭。</p>
                </button>
              </div>
            </div>
          </div>
        </Modal>

        <Modal open={confirmDelete !== null} title="删除项目" onClose={() => setConfirmDelete(null)} width="420px" footer={
          <>
            <button className="btn-ghost text-xs" onClick={() => setConfirmDelete(null)}>取消</button>
            <button className="btn-danger text-xs" onClick={() => { if (confirmDelete) void deleteProject(confirmDelete); setConfirmDelete(null); }}>删除</button>
          </>
        }>
          <p className="text-xs text-fg-muted">删除后不可恢复。确认删除该项目？</p>
        </Modal>
      </div>
    );
  }

  // ============ 项目工作区 ============
  return (
    <div className="flex h-full min-h-0 flex-col bg-ink-950/20">
      <div className="flex flex-wrap items-center gap-3 border-b border-ink-700 bg-ink-950/50 px-4 py-2.5">
        <button className="btn-ghost px-2 py-1 text-[11px]" onClick={() => { void saveNow(true); closeProject(); }} title="返回项目列表">
          <ArrowLeft size={13} /> 项目
        </button>
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-md border border-accent/30 bg-accent/10">
            <Gamepad2 size={13} className="text-accent" />
          </div>
          <input
            className="w-56 border-b border-transparent bg-transparent text-sm font-semibold outline-none focus:border-accent/60"
            value={projectName}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <nav className="flex flex-1 flex-wrap items-center gap-1 rounded-lg border border-ink-700 bg-ink-900 p-1">
          {TABS.map((t) => (
            <button
              key={t.key}
              title={t.hint}
              onClick={() => setTab(t.key)}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] transition ${
                activeTab === t.key ? "bg-accent font-medium text-ink-950" : "text-fg-muted hover:bg-ink-800 hover:text-fg"
              }`}
            >
              {t.icon}{t.label}
            </button>
          ))}
        </nav>
        <div className="flex items-center gap-2">
          <span className={`hidden text-[10px] sm:inline ${dirty ? "text-amber-400" : "text-fg-dim"}`}>
            {saving ? "保存中…" : dirty ? "未保存（自动保存中）" : "已保存"}
          </span>
          <button className="btn-ghost px-2 py-1 text-[11px]" onClick={() => setProjectPicker(true)} title="切换项目">
            <Boxes size={13} />
          </button>
          <a className="btn-ghost px-2 py-1 text-[11px]" href={gameApi.exportUrl(projectId)} title="导出项目 JSON">
            <Download size={13} />
          </a>
          <button className="btn-primary px-3 py-1 text-[11px]" onClick={() => void saveNow()}>
            {saving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />} 保存
          </button>
        </div>
      </div>

      {error && <div className="border-b border-danger/20 bg-danger/10 px-4 py-1.5 text-[11px] text-danger">{error}</div>}

      <div className="min-h-0 flex-1 overflow-hidden">
        {activeTab === "overview" && <GameOverview />}
        {activeTab === "anim" && <AnimationDirector />}
        {activeTab === "actor" && <ActorStudio />}
        {activeTab === "level" && <LevelEditor />}
        {activeTab === "play" && <GamePlayer />}
      </div>

      <Modal open={projectPicker} title="切换项目" onClose={() => setProjectPicker(false)} width="760px">
        <div className="grid gap-2 sm:grid-cols-2">
          {projects.map((p) => (
            <button
              key={p.id}
              className={`rounded-lg border p-3 text-left transition ${p.id === projectId ? "border-accent/60 bg-accent/5" : "border-ink-700 hover:border-ink-500"}`}
              onClick={() => { void saveNow(true); void openProject(p.id); setProjectPicker(false); }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-xs font-medium">{p.name}</span>
                <span className="font-mono text-[9px] text-fg-dim">v{p.version}</span>
              </div>
              <div className="mt-1 text-[10px] text-fg-dim">{p.stats?.levels ?? 0} 关 · {p.stats?.actors ?? 0} 角色 · {p.stats?.clips ?? 0} 动画</div>
            </button>
          ))}
        </div>
        <div className="mt-4 border-t border-ink-700 pt-3">
          <div className="mb-2 flex items-center gap-2">
            <Clapperboard size={13} className="text-accent" />
            <span className="text-[11px] text-fg-muted">项目描述</span>
          </div>
          <textarea
            className="input h-16 w-full resize-none text-xs"
            value={projectDescription}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="记录这个游戏的玩法方向…"
          />
        </div>
      </Modal>
    </div>
  );
}
