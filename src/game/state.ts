import {
  ERAS,
  GATHER_CONTAINER_YIELD,
  GATHER_SKILL_BONUS_AT,
  POP_CAP_DEFAULT,
  STORAGE_VERSION,
  TECH_MAP,
  eraByBrain,
} from "./config";

import type { GameSettings, GameState, Member, Skills } from "./types";

export function levelOf(m: Member): number {
  const total = m.skills.gather + m.skills.hunt + m.skills.craft + m.skills.lead;
  return 1 + Math.floor(total / 25);
}

export function aliveMembers(state: GameState): Member[] {
  return state.members.filter((m) => m.alive);
}

export function countAlive(state: GameState): number {
  return state.members.reduce((n, m) => n + (m.alive ? 1 : 0), 0);
}

export function findMember(state: GameState, id: number | null | undefined): Member | undefined {
  if (id == null) return undefined;
  return state.members.find((m) => m.id === id);
}

export function avgBrain(state: GameState): number {
  const alive = aliveMembers(state);
  if (alive.length === 0) return 0;
  return Math.round(alive.reduce((s, m) => s + m.brain, 0) / alive.length);
}

/** 按当前平均脑容量计算出的时代（不修改存档里的 era 字段） */
export function eraForBrain(state: GameState): number {
  return eraByBrain(avgBrain(state));
}

export function hasTech(state: GameState, id: string): boolean {
  return state.techs.includes(id);
}

export function eraName(era: number): string {
  return ERAS[era]?.name ?? ERAS[0].name;
}

export function isFertileFemale(m: Member): boolean {
  return m.alive && m.gender === "f" && !m.albino && m.age >= 8 && m.age <= 22 && !m.pregnant;
}

/** 选出在世族人中领导技能最高者为族长（制作者会持续锻炼领导力） */
export function pickLeader(state: GameState): Member | null {
  const alive = aliveMembers(state).filter((m) => m.age >= 10);
  if (alive.length === 0) return null;
  alive.sort((a, b) => b.skills.lead + b.skills.craft * 0.3 - (a.skills.lead + a.skills.craft * 0.3));
  return alive[0];
}

export function getLeader(state: GameState): Member | null {
  const m = findMember(state, state.leaderId);
  if (m && m.alive) return m;
  return pickLeader(state);
}

interface SeedMember {
  name: string;
  gender: "m" | "f";
  age: number;
  lifespan: number;
  brain: number;
  potential: number;
  skills: [number, number, number, number]; // gather, hunt, craft, lead
}

const INITIAL_TRIBE: SeedMember[] = [
  { name: "岩", gender: "m", age: 28, lifespan: 49, brain: 562, potential: 640, skills: [26, 22, 38, 42] },
  { name: "禾", gender: "f", age: 18, lifespan: 46, brain: 548, potential: 630, skills: [30, 12, 22, 10] },
  { name: "山", gender: "m", age: 19, lifespan: 42, brain: 542, potential: 625, skills: [18, 34, 16, 14] },
  { name: "果", gender: "f", age: 15, lifespan: 47, brain: 535, potential: 625, skills: [22, 8, 14, 8] },
  { name: "木", gender: "m", age: 8, lifespan: 45, brain: 520, potential: 640, skills: [12, 10, 8, 8] },
  { name: "芽", gender: "f", age: 4, lifespan: 47, brain: 510, potential: 640, skills: [6, 4, 4, 4] },
];

export function createMember(partial: Partial<Member> & { name: string; gender: "m" | "f"; age: number }): Member {
  const s: Skills = {
    gather: partial.skills?.gather ?? 3,
    hunt: partial.skills?.hunt ?? 3,
    craft: partial.skills?.craft ?? 3,
    lead: partial.skills?.lead ?? 3,
  };
  return {
    id: 0,
    lifespan: 45,
    brain: 520,
    potential: 620,
    health: "healthy",
    albino: false,
    loverId: null,
    spouseId: null,
    childIds: [],
    parentIds: [],
    pregnant: null,
    assigned: "rest",
    abortHunt: false,
    alive: true,
    deathReason: null,
    bornYear: 1 - partial.age,
    ...partial,
    skills: s,
  };
}

export function createNewGame(settings?: Partial<GameSettings>, seed?: number): GameState {
  const s: GameSettings = {
    sound: settings?.sound ?? true,
    popCap: clampCap(settings?.popCap ?? POP_CAP_DEFAULT),
  };
  const rngState = (seed ?? (Math.floor(Math.random() * 0xffffffff) >>> 0)) | 0;
  const members: Member[] = [];
  const initialPlan: Record<string, "gather" | "hunt" | "craft" | "rest"> = {
    岩: "craft",
    禾: "gather",
    山: "hunt",
    果: "gather",
    木: "gather",
    芽: "rest",
  };
  let nextId = 1;
  for (const sm of INITIAL_TRIBE) {
    const m = createMember({
      name: sm.name,
      gender: sm.gender,
      age: sm.age,
      lifespan: sm.lifespan,
      brain: sm.brain,
      potential: sm.potential,
      skills: { gather: sm.skills[0], hunt: sm.skills[1], craft: sm.skills[2], lead: sm.skills[3] },
    });
    m.id = nextId++;
    m.bornYear = 1 - sm.age;
    m.assigned = sm.age < 8 ? "rest" : (initialPlan[sm.name] ?? "gather");
    members.push(m);
  }
  const state: GameState = {
    version: STORAGE_VERSION,
    seed: seed ?? rngState,
    rngState: rngState || 1,
    year: 1,
    season: 0,
    phase: "allocation",
    era: 0,
    terrainId: "jungle",
    popCap: s.popCap,
    food: 14,
    tools: 3,
    toolValue: 0,
    techs: [],
    toolMilestone: 45,
    members,
    nextId,
    leaderId: null,
    iceAgeLeft: 0,
    iceAgeSeen: false,
    eventShield: false,
    prayerCooldown: 0,
    prayedThisSeason: false,
    pendingMigration: null,
    history: [],
    report: null,
    outcome: null,
    stats: { births: 0, deaths: 0, raidsWon: 0, disasters: 0, seasons: 0, prayers: 0, iceAges: 0 },
    settings: s,
    prevSnapshot: null,
  };
  const leader = pickLeader(state);
  state.leaderId = leader?.id ?? null;
  state.history.push({
    year: 1,
    season: 0,
    kind: "info",
    text: "部落从丛林开始了新的生活。为族人分配本季的行动，然后点击“开始结算”。",
  });
  return state;
}

function clampCap(n: number): number {
  return Math.max(8, Math.min(24, Math.round(n)));
}

/** 汇总当前部落的关键指标，供 UI 展示 */
export interface Summary {
  era: number;
  avgBrain: number;
  population: number;
  nextThreshold: number | null;
}

export function summarize(state: GameState): Summary {
  const avg = avgBrain(state);
  const era = eraByBrain(avg);
  const next = ERAS[era + 1]?.threshold ?? null;
  return { era, avgBrain: avg, population: countAlive(state), nextThreshold: next };
}

/** 单名族人一次采集的基础产出（未乘地形/季节倍率） */
export function gatherBaseYield(state: GameState, m: Member): number {
  if (hasTech(state, "container")) return GATHER_CONTAINER_YIELD;
  return 1 + (m.skills.gather >= GATHER_SKILL_BONUS_AT ? 1 : 0);
}

export function techName(id: string): string {
  return TECH_MAP[id]?.name ?? id;
}
