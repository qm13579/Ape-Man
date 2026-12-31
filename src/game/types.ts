export type Season = 0 | 1 | 2 | 3;
export type Action = "gather" | "hunt" | "craft" | "rest" | "raid";
export type Health = "healthy" | "injured" | "sick";
export type Phase = "allocation" | "gameover" | "victory";
export type Gender = "m" | "f";

export interface Skills {
  gather: number;
  hunt: number;
  craft: number;
  lead: number;
}

export interface Pregnancy {
  fatherId: number;
  seasonsLeft: number;
  prevChildren: number;
}

export interface Member {
  id: number;
  name: string;
  gender: Gender;
  age: number;
  lifespan: number;
  brain: number;
  potential: number;
  skills: Skills;
  health: Health;
  albino: boolean;
  loverId: number | null;
  spouseId: number | null;
  childIds: number[];
  parentIds: number[];
  pregnant: Pregnancy | null;
  assigned: Action;
  abortHunt: boolean;
  alive: boolean;
  deathReason: string | null;
  bornYear: number;
}

export interface EventCard {
  id: string;
  name: string;
  icon: string;
  kind: "disaster" | "good" | "info" | "era" | "prayer";
  desc: string;
  hint?: string;
  detail?: string;
}

export interface ReportSection {
  key: string;
  title: string;
  icon: string;
  lines: string[];
}

export interface ReportSummary {
  foodDelta: number;
  toolsDelta: number;
  popDelta: number;
  brainDelta: number;
  techsGained: number;
}

export interface SeasonReport {
  year: number;
  season: Season;
  sections: ReportSection[];
  events: EventCard[];
  /** 本季结算的净变化摘要（结算时写入，旧存档可能没有） */
  summary?: ReportSummary;
}

export interface LogEntry {
  year: number;
  season: Season;
  kind: string;
  text: string;
}

export interface Outcome {
  victory: boolean;
  reason: string;
  gradeId?: string;
  gradeName?: string;
  icon?: string;
  desc?: string;
  years?: number;
}

export interface GameState {
  version: number;
  seed: number;
  rngState: number;
  year: number;
  season: Season;
  phase: Phase;
  era: number;
  terrainId: string;
  popCap: number;
  food: number;
  tools: number;
  toolValue: number;
  techs: string[];
  toolMilestone: number;
  members: Member[];
  nextId: number;
  leaderId: number | null;
  iceAgeLeft: number;
  iceAgeSeen: boolean;
  eventShield: boolean;
  prayerCooldown: number;
  prayedThisSeason: boolean;
  pendingMigration: string | null;
  history: LogEntry[];
  report: SeasonReport | null;
  outcome: Outcome | null;
  stats: {
    births: number;
    deaths: number;
    raidsWon: number;
    disasters: number;
    seasons: number;
    prayers: number;
    iceAges: number;
  };
  settings: GameSettings;
  prevSnapshot: string | null;
}

export interface GameSettings {
  sound: boolean;
  popCap: number;
}

export interface TerrainDef {
  id: string;
  name: string;
  icon: string;
  desc: string;
  gatherMult: number;
  huntMult: number;
  craftMult: number;
  coldImmune: boolean;
  links: { to: string; sea?: boolean }[];
  palette: { skyTop: string; skyBottom: string; ground: string; groundDark: string };
}

export interface ActionDef {
  id: Action;
  name: string;
  icon: string;
  color: string;
  desc: string;
}

export interface TechChance {
  base: number;
  perRest?: number;
  perCraft?: number;
  max?: number;
  toolSlope?: number;
}

export interface TechRequires {
  techs?: string[];
  minToolValue?: number;
  minBrain?: number;
  terrain?: string;
  eraMin?: number;
}

export interface TechDef {
  id: string;
  name: string;
  icon: string;
  trigger: "rest" | "season" | "event";
  desc: string;
  effect: string;
  requires: TechRequires;
  chance: TechChance;
  brainBonus: number;
}

export interface EventDef {
  id: string;
  name: string;
  icon: string;
  kind: "disaster" | "good";
  weight: number;
  yearMin: number;
  seasons: Season[];
  terrainMult: Record<string, number>;
  desc: string;
  hint: string;
}

export interface PrayerEffectDef {
  id: string;
  name: string;
  icon: string;
  weight: number;
  desc: string;
}

export interface PrayerDef {
  lifespanCost: number;
  cooldownSeasons: number;
  effects: PrayerEffectDef[];
}

export interface RatingGrade {
  id: string;
  name: string;
  icon: string;
  maxYears: number;
  desc: string;
}

export interface RatingDef {
  targetEra: number;
  grades: RatingGrade[];
}

export interface EraDef {
  id: number;
  name: string;
  icon: string;
  threshold: number;
  desc: string;
}
