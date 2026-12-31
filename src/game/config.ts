import terrainJson from "../data/terrain.json";
import actionsJson from "../data/actions.json";
import techsJson from "../data/techs.json";
import eventsJson from "../data/events.json";
import prayerJson from "../data/prayer.json";
import ratingJson from "../data/rating.json";
import type {
  ActionDef,
  EraDef,
  EventDef,
  GameState,
  PrayerDef,
  RatingDef,
  Season,
  TechDef,
  TerrainDef,
} from "./types";

export const TERRAINS = terrainJson as TerrainDef[];
export const TERRAIN_MAP: Record<string, TerrainDef> = Object.fromEntries(
  TERRAINS.map((t) => [t.id, t]),
);
export const ACTIONS = actionsJson as ActionDef[];
export const ACTION_MAP = Object.fromEntries(ACTIONS.map((a) => [a.id, a])) as Record<
  ActionDef["id"],
  ActionDef
>;
export const TECHS = techsJson as TechDef[];
export const TECH_MAP: Record<string, TechDef> = Object.fromEntries(TECHS.map((t) => [t.id, t]));
export const EVENTS = eventsJson as EventDef[];
export const EVENT_MAP: Record<string, EventDef> = Object.fromEntries(EVENTS.map((e) => [e.id, e]));
export const PRAYER = prayerJson as PrayerDef;
export const RATING = ratingJson as RatingDef;

export const ERAS: EraDef[] = [
  { id: 0, name: "猿人时代", icon: "🦍", threshold: 0, desc: "刚刚学会使用石器的原始部落。" },
  { id: 1, name: "能人时代", icon: "🧠", threshold: 870, desc: "脑容量达到 870cc，解锁高级武器与建筑。" },
  { id: 2, name: "智人时代", icon: "🧑‍🎨", threshold: 1100, desc: "脑容量达到 1100cc，部落迈入智人时代。" },
];

export const SKILL_NAMES: Record<"gather" | "hunt" | "craft" | "lead", string> = {
  gather: "采集",
  hunt: "狩猎",
  craft: "制作",
  lead: "领导",
};

export const SEASON_NAMES = ["春", "夏", "秋", "冬"];
export const SEASON_ICONS = ["🌸", "☀️", "🍂", "❄️"];
export const BASE_TEMP = [16, 30, 13, -2];
export const ICE_AGE_TEMP_PENALTY = 22;

export const GATHER_BASE = 1;
export const GATHER_SKILL_BONUS_AT = 40;
export const GATHER_CONTAINER_YIELD = 3;
export const FOOD_PER_MEMBER = 1;
export const POP_CAP_DEFAULT = 16;
export const TOOL_CAP = 500;
export const MIGRATION_FOOD_COST = 4;
export const GESTATION_SEASONS = 3;
export const ALBINO_CHANCE = 0.04;
export const FERTILE_MIN = 8;
export const FERTILE_MAX = 22;
export const PREGNANCY_TEMP_MIN = 5;
export const FIRE_PREGNANCY_TEMP_MIN = -6;
export const STORAGE_SAVE_KEY = "ape-man-era-save-v2";
export const STORAGE_VERSION = 2;

/** 猎物档位：技能门槛 / 名称 / 产出 / 死亡风险 */
export const PREY_TIERS = [
  { minSkill: 70, name: "猛虎", food: 12, risk: 0.055 },
  { minSkill: 40, name: "巨象", food: 8, risk: 0.03 },
  { minSkill: 20, name: "野鹿", food: 4, risk: 0.014 },
  { minSkill: 10, name: "野兔", food: 2, risk: 0.008 },
  { minSkill: 0, name: "小猎物", food: 1, risk: 0.004 },
];

export const SEASON_GATHER_MULT = [1.0, 1.1, 1.2, 0.6];
export const ICE_AGE_YIELD_MULT = 0.6;

export function getTerrain(id: string): TerrainDef {
  return TERRAIN_MAP[id] ?? TERRAINS[0];
}

/** 查找出发地到目标地的连接（含渡海标记） */
export function findLink(fromId: string, toId: string): { to: string; sea?: boolean } | null {
  const from = getTerrain(fromId);
  return from.links.find((l) => l.to === toId) ?? null;
}

export function eraByBrain(avgBrain: number): number {
  let era = 0;
  for (const e of ERAS) if (avgBrain >= e.threshold) era = e.id;
  return era;
}

export function temperatureOf(state: GameState): number {
  const terrain = getTerrain(state.terrainId);
  let temp = BASE_TEMP[state.season];
  if (state.iceAgeLeft > 0 && !terrain.coldImmune) temp -= ICE_AGE_TEMP_PENALTY;
  return temp;
}

export function isTooColdForPregnancy(state: GameState): boolean {
  const temp = temperatureOf(state);
  if (state.techs.includes("fire")) return temp < FIRE_PREGNANCY_TEMP_MIN;
  return temp < PREGNANCY_TEMP_MIN;
}

export function seasonLabel(season: Season): string {
  return SEASON_NAMES[season] ?? "";
}
