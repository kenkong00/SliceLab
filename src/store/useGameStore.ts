// 游戏工坊全局状态：项目 / 关卡 / 角色 / 动画剪辑
import { create } from "zustand";
import { gameApi } from "@/game/api";
import { createBlankProjectData, createDefaultProjectData } from "@/game/defaults";
import { deepClone } from "@/game/utils";
import type { GameProjectData, GameProjectMeta } from "@/game/types";

export type GameTab = "overview" | "anim" | "actor" | "level" | "play";

interface GameState {
  projects: GameProjectMeta[];
  projectId: number | null;
  projectName: string;
  projectDescription: string;
  data: GameProjectData | null;
  loading: boolean;
  saving: boolean;
  dirty: boolean;
  error: string | null;
  revision: number;
  lastSavedAt: string | null;

  activeTab: GameTab;
  activeLevelId: string | null;
  activeActorId: string | null;
  activeClipId: string | null;

  setTab: (tab: GameTab) => void;
  setActiveLevel: (id: string | null) => void;
  setActiveActor: (id: string | null) => void;
  setActiveClip: (id: string | null) => void;

  loadProjects: () => Promise<void>;
  openProject: (id: number) => Promise<void>;
  createProject: (name: string, template: "full" | "blank") => Promise<void>;
  deleteProject: (id: number) => Promise<void>;
  duplicateProject: (id: number) => Promise<void>;
  importProject: (config: GameProjectData, name?: string) => Promise<void>;
  saveNow: (silent?: boolean) => Promise<void>;
  closeProject: () => void;

  update: (recipe: (draft: GameProjectData) => void) => void;
  setName: (name: string) => void;
  setDescription: (desc: string) => void;
}

export const useGameStore = create<GameState>((set, get) => ({
  projects: [],
  projectId: null,
  projectName: "",
  projectDescription: "",
  data: null,
  loading: false,
  saving: false,
  dirty: false,
  error: null,
  revision: 0,
  lastSavedAt: null,

  activeTab: "overview",
  activeLevelId: null,
  activeActorId: null,
  activeClipId: null,

  setTab: (tab) => set({ activeTab: tab }),
  setActiveLevel: (id) => set({ activeLevelId: id }),
  setActiveActor: (id) => set({ activeActorId: id }),
  setActiveClip: (id) => set({ activeClipId: id }),

  loadProjects: async () => {
    set({ loading: true, error: null });
    try {
      const list = await gameApi.list();
      set({ projects: list });
    } catch (e: any) {
      set({ error: e?.message || "加载项目失败" });
    } finally {
      set({ loading: false });
    }
  },

  openProject: async (id) => {
    set({ loading: true, error: null });
    try {
      const rec = await gameApi.get(id);
      const data = rec.config as GameProjectData;
      set({
        projectId: rec.id,
        projectName: rec.name,
        projectDescription: rec.description || "",
        data,
        dirty: false,
        revision: 0,
        lastSavedAt: rec.updated_at,
        activeLevelId: data.levels?.[0]?.id ?? null,
        activeActorId: data.actors?.[0]?.id ?? null,
        activeClipId: data.clips?.[0]?.id ?? null,
        activeTab: "overview",
      });
    } catch (e: any) {
      set({ error: e?.message || "打开项目失败" });
    } finally {
      set({ loading: false });
    }
  },

  createProject: async (name, template) => {
    set({ loading: true, error: null });
    try {
      const config = template === "blank" ? createBlankProjectData() : createDefaultProjectData();
      const rec = await gameApi.create({
        name,
        description: template === "blank" ? "空白关卡项目" : "从参考游戏完整移植的项目",
        config,
      });
      set({
        projects: [rec, ...get().projects],
        projectId: rec.id,
        projectName: rec.name,
        projectDescription: rec.description || "",
        data: rec.config,
        dirty: false,
        revision: 0,
        lastSavedAt: rec.updated_at,
        activeLevelId: rec.config.levels?.[0]?.id ?? null,
        activeActorId: rec.config.actors?.[0]?.id ?? null,
        activeClipId: rec.config.clips?.[0]?.id ?? null,
        activeTab: "overview",
      });
    } catch (e: any) {
      set({ error: e?.message || "创建项目失败" });
    } finally {
      set({ loading: false });
    }
  },

  deleteProject: async (id) => {
    await gameApi.remove(id);
    set({ projects: get().projects.filter((p) => p.id !== id) });
    if (get().projectId === id) get().closeProject();
  },

  duplicateProject: async (id) => {
    const rec = await gameApi.duplicate(id);
    set({ projects: [rec, ...get().projects] });
  },

  importProject: async (config, name) => {
    const rec = await gameApi.importProject({ config, name });
    set({
      projects: [rec, ...get().projects],
      projectId: rec.id,
      projectName: rec.name,
      projectDescription: rec.description || "",
      data: rec.config,
      dirty: false,
      revision: 0,
      lastSavedAt: rec.updated_at,
      activeLevelId: rec.config.levels?.[0]?.id ?? null,
      activeActorId: rec.config.actors?.[0]?.id ?? null,
      activeClipId: rec.config.clips?.[0]?.id ?? null,
      activeTab: "overview",
    });
  },

  saveNow: async (silent = false) => {
    const { projectId, data, projectName, projectDescription } = get();
    if (!projectId || !data) return;
    const revAtStart = get().revision;
    if (!silent) set({ saving: true });
    try {
      const rec = await gameApi.save(projectId, {
        name: projectName,
        description: projectDescription,
        config: data,
      });
      const sameProject = get().projectId === projectId;
      set({
        saving: false,
        // 保存期间又改过数据（或已切换项目）时保持 dirty，避免把新改动误标成已保存
        dirty: sameProject && get().revision === revAtStart ? false : get().dirty,
        lastSavedAt: rec.updated_at,
        projects: get().projects.map((p) =>
          p.id === projectId
            ? { ...p, name: rec.name, description: rec.description, updated_at: rec.updated_at, version: rec.version }
            : p
        ),
      });
    } catch (e: any) {
      set({ saving: false, error: e?.message || "保存失败" });
    }
  },

  closeProject: () =>
    set({
      projectId: null,
      data: null,
      projectName: "",
      projectDescription: "",
      dirty: false,
      revision: 0,
      error: null,
    }),

  update: (recipe) => {
    const data = get().data;
    if (!data) return;
    const next = deepClone(data);
    recipe(next);
    set({ data: next, dirty: true, revision: get().revision + 1 });
  },

  setName: (name) => set({ projectName: name, dirty: true }),
  setDescription: (desc) => set({ projectDescription: desc, dirty: true }),
}));
