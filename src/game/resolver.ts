import {
  ALBINO_CHANCE,
  ERAS,
  EVENTS,
  EVENT_MAP,
  FOOD_PER_MEMBER,
  GESTATION_SEASONS,
  ICE_AGE_YIELD_MULT,
  MIGRATION_FOOD_COST,
  PREY_TIERS,
  RATING,
  SEASON_GATHER_MULT,
  TECHS,
  TECH_MAP,
  TOOL_CAP,
  eraByBrain,
  findLink,
  getTerrain,
  isTooColdForPregnancy,
} from "./config";
import { babyName } from "./names";
import { chance, pick, rand, randInt, shuffle, weightedPick } from "./rng";
import {
  aliveMembers,
  avgBrain,
  countAlive,
  createMember,
  findMember,
  gatherBaseYield,
  getLeader,
  hasTech,
  isFertileFemale,
  levelOf,
  pickLeader,
} from "./state";
import type {
  Action,
  EventCard,
  EventDef,
  GameState,
  Member,
  ReportSection,
  Season,
  SeasonReport,
  Skills,
  TechDef,
} from "./types";

interface Ctx {
  state: GameState;
  report: SeasonReport;
  cur: ReportSection;
  events: EventCard[];
}

/* ------------------------------------------------------------------ */
/* 快照与重试                                                          */
/* ------------------------------------------------------------------ */

/** 生成“回到本季分配阶段”的快照（不含旧快照/报告），用于 Game Over 重试 */
export function makeSnapshot(state: GameState): string {
  const copy: GameState = JSON.parse(JSON.stringify(state));
  copy.prevSnapshot = null;
  copy.report = null;
  copy.phase = "allocation";
  copy.outcome = null;
  return JSON.stringify(copy);
}

export function restoreSnapshot(snapshot: string): GameState | null {
  try {
    const s = JSON.parse(snapshot) as GameState;
    if (!s || !Array.isArray(s.members)) return null;
    return s;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* 日志与报告辅助                                                      */
/* ------------------------------------------------------------------ */

function setSection(ctx: Ctx, key: string, title: string, icon: string): ReportSection {
  let s = ctx.report.sections.find((x) => x.key === key);
  if (!s) {
    s = { key, title, icon, lines: [] };
    ctx.report.sections.push(s);
  }
  ctx.cur = s;
  return s;
}

function say(ctx: Ctx, text: string, kind = "info"): void {
  ctx.cur.lines.push(text);
  ctx.state.history.push({ year: ctx.state.year, season: ctx.state.season, kind, text });
}

function skillUp(m: Member, key: keyof Skills, amount: number): number {
  if (!m.alive) return 0;
  const before = m.skills[key];
  m.skills[key] = Math.min(99, before + amount);
  return m.skills[key] - before;
}

function toolValueGain(craft: number): number {
  return 1 + Math.floor(craft / 30);
}

function craftYield(craft: number): number {
  if (craft >= 99) return 5;
  if (craft >= 90) return 4;
  if (craft >= 60) return 3;
  if (craft >= 30) return 2;
  return 1;
}

function avgSkill(m: Member): number {
  return (m.skills.gather + m.skills.hunt + m.skills.craft + m.skills.lead) / 4;
}

/* ------------------------------------------------------------------ */
/* 成员死亡 / 离队                                                     */
/* ------------------------------------------------------------------ */

function detachRelations(ctx: Ctx, m: Member): void {
  const { state } = ctx;
  const partner = findMember(state, m.loverId);
  if (partner && partner.alive) {
    partner.loverId = null;
    partner.spouseId = null;
  }
  m.loverId = null;
  m.spouseId = null;
}

function succeedLeader(ctx: Ctx, deadLeaderId: number): void {
  const { state } = ctx;
  if (state.leaderId !== deadLeaderId) return;
  const next = pickLeader(state);
  state.leaderId = next?.id ?? null;
  if (next) say(ctx, `部落推举 ${next.name} 为新族长。`, "info");
}

/** 族人死亡统一入口：处理恋人/配偶、族长继任、怀孕（两条命）与日志 */
function killMember(ctx: Ctx, m: Member, reason: string): void {
  if (!m.alive) return;
  const { state } = ctx;
  const wasPregnant = !!m.pregnant;
  m.alive = false;
  m.deathReason = reason;
  m.pregnant = null;
  state.stats.deaths++;
  say(ctx, `🕯️ ${m.name}（${m.age}岁）${reason}${wasPregnant ? "——一尸两命，腹中胎儿一同离世" : ""}`, "death");
  detachRelations(ctx, m);
  succeedLeader(ctx, m.id);
}

/** 人口满员时为新生儿让位：非怀孕成年人自动迁离部落 */
function departMember(ctx: Ctx, m: Member, reason: string): void {
  const { state } = ctx;
  m.alive = false;
  m.deathReason = reason;
  m.pregnant = null;
  say(ctx, `🚶 ${m.name}（${m.age}岁）${reason}`, "info");
  detachRelations(ctx, m);
  succeedLeader(ctx, m.id);
}

/* ------------------------------------------------------------------ */
/* 1. 迁徙 / 资源产出                                                  */
/* ------------------------------------------------------------------ */

export function migrationCheck(state: GameState, toId: string): { ok: boolean; reason: string } {
  const link = findLink(state.terrainId, toId);
  const target = getTerrain(toId);
  if (!link) return { ok: false, reason: "与当前地形不相邻" };
  if (link.sea && !hasTech(state, "raft")) return { ok: false, reason: "需要发明木筏才能渡海" };
  if (state.food < MIGRATION_FOOD_COST) return { ok: false, reason: `需要至少 ${MIGRATION_FOOD_COST} 份食物` };
  if (state.iceAgeLeft > 0 && target.coldImmune) return { ok: true, reason: "冰河期的避风港，资源丰富且免灾" };
  return { ok: true, reason: target.desc };
}

function doMigration(ctx: Ctx): void {
  const { state } = ctx;
  setSection(ctx, "migrate", "部落迁徙", "🧭");
  const targetId = state.pendingMigration;
  state.pendingMigration = null;
  if (!targetId) return;
  const check = migrationCheck(state, targetId);
  if (!check.ok) {
    say(ctx, `迁徙取消：${check.reason}`, "bad");
    return;
  }
  const link = findLink(state.terrainId, targetId);
  const from = getTerrain(state.terrainId);
  const target = getTerrain(targetId);
  state.food -= MIGRATION_FOOD_COST;
  state.terrainId = targetId;
  say(
    ctx,
    `部落从${from.name}迁徙到了${target.name}${link?.sea ? "（乘木筏渡海）" : ""}，消耗 ${MIGRATION_FOOD_COST} 份食物。本季用于赶路，没有进行生产。`,
    "info",
  );
  ctx.events.push({
    id: "migrate",
    name: `迁徙至${target.name}`,
    icon: target.icon,
    kind: "info",
    desc: target.desc,
  });
}

function doProduction(ctx: Ctx): void {
  const { state } = ctx;
  setSection(ctx, "produce", "资源产出", "🌿");
  const terrain = getTerrain(state.terrainId);
  const icePenalty = state.iceAgeLeft > 0 && !terrain.coldImmune ? ICE_AGE_YIELD_MULT : 1;
  const alive = aliveMembers(state);
  const gatherParts: string[] = [];
  let gatherTotal = 0;

  for (const m of alive) {
    if (m.age < 8 || m.assigned !== "gather") continue;
    let base = gatherBaseYield(state, m);
    if (m.health !== "healthy") base *= 0.5;
    const mult = terrain.gatherMult * SEASON_GATHER_MULT[state.season] * icePenalty;
    const gain = Math.max(m.health === "healthy" ? 1 : 0, Math.round(base * mult));
    state.food += gain;
    skillUp(m, "gather", randInt(state, 1, 3));
    gatherTotal += gain;
    gatherParts.push(`${m.name}+${gain}`);
  }
  if (gatherParts.length) {
    say(ctx, `🌿 采集：${gatherParts.join("、")}，共获得 ${gatherTotal} 份食物。`, "good");
  }

  for (const m of alive) {
    if (m.age < 8 || m.assigned !== "hunt") continue;
    huntOne(ctx, m, terrain.huntMult * icePenalty);
  }

  // 制作石器
  const craftParts: string[] = [];
  let toolsGained = 0;
  let tvGained = 0;
  for (const m of alive) {
    if (m.age < 8 || m.assigned !== "craft") continue;
    const sickPenalty = m.health === "healthy" ? 1 : 0.5;
    const gain = Math.max(1, Math.round(craftYield(m.skills.craft) * sickPenalty));
    const tv = Math.max(1, Math.round(toolValueGain(m.skills.craft) * sickPenalty));
    toolsGained += gain;
    tvGained += tv;
    skillUp(m, "craft", randInt(state, 2, 3));
    skillUp(m, "lead", randInt(state, 1, 2));
    craftParts.push(`${m.name}+${gain}`);
  }
  if (craftParts.length) {
    state.tools = Math.min(TOOL_CAP, state.tools + toolsGained);
    state.toolValue += tvGained;
    say(
      ctx,
      `🔨 制作：${craftParts.join("、")}，共制作 ${toolsGained} 件石器（现有 ${state.tools} 件），工具熟练度 +${tvGained}（当前 ${state.toolValue}）。制作者领导力提升，是下任族长的候选。`,
      "good",
    );
  }

  // 休息疗养
  const healed: string[] = [];
  for (const m of alive) {
    if (m.assigned !== "rest" || !m.alive) continue;
    if (m.health === "injured") {
      m.health = "healthy";
      healed.push(`${m.name}伤势痊愈`);
    } else if (m.health === "sick" && chance(state, 0.7)) {
      m.health = "healthy";
      healed.push(`${m.name}病愈`);
    }
  }
  if (healed.length) say(ctx, `💤 休息疗养：${healed.join("、")}。`, "good");

  const restingNames = alive.filter((m) => m.assigned === "rest" && m.age >= 8).map((m) => m.name);
  if (restingNames.length) {
    say(ctx, `💤 休息：${restingNames.join("、")} 本季休息。`, "info");
  }
}

function huntOne(ctx: Ctx, m: Member, terrainMult: number): void {
  const { state } = ctx;
  if (m.abortHunt) {
    const gain = skillUp(m, "hunt", randInt(state, 1, 2));
    say(ctx, `🏹 ${m.name} 选择了“终止狩猎”，没有捕猎也没有消耗资源，狩猎经验 +${gain}。`, "info");
    return;
  }
  if (m.health === "injured") {
    say(ctx, `🏹 ${m.name} 带伤无法狩猎，空手而归。`, "info");
    return;
  }
  if (state.tools <= 0) {
    state.food += 1;
    skillUp(m, "hunt", 1);
    say(ctx, `🏹 ${m.name} 没有石器，只能徒手抓到小猎物（+1 食物）。`, "info");
    if (chance(state, 0.004)) killMember(ctx, m, "徒手狩猎时被野兽咬死");
    return;
  }
  const tier = PREY_TIERS.find((t) => m.skills.hunt >= t.minSkill) ?? PREY_TIERS[PREY_TIERS.length - 1];
  let base = tier.food;
  if (hasTech(state, "stone_knife")) base += 1;
  if (hasTech(state, "sharp_knife")) base += 2;
  if (hasTech(state, "bone_spear")) base += 2;
  if (m.health === "sick") base *= 0.5;
  const gain = Math.max(1, Math.round(base * terrainMult));
  state.food += gain;
  skillUp(m, "hunt", randInt(state, 1, 3));

  let risk = tier.risk;
  if (hasTech(state, "sharp_knife")) risk *= 0.7;
  if (m.health === "sick") risk *= 1.5;

  let broke = false;
  if (chance(state, 0.12)) {
    state.tools = Math.max(0, state.tools - 1);
    broke = true;
  }
  say(
    ctx,
    `🏹 ${m.name} 猎到${tier.name}，获得 ${gain} 份肉${broke ? "（狩猎中损坏了 1 件石器）" : ""}。`,
    "good",
  );
  if (chance(state, risk)) {
    killMember(ctx, m, `狩猎${tier.name}时不幸身亡`);
  } else if (chance(state, 0.08) && m.alive) {
    m.health = "injured";
    say(ctx, `🤕 ${m.name} 在狩猎${tier.name}时受伤，需要休息疗养。`, "bad");
  }
}

function doRaids(ctx: Ctx): void {
  const { state } = ctx;
  const alive = aliveMembers(state);
  const assigned = alive.filter((m) => m.assigned === "raid" && m.age >= 8);
  if (assigned.length === 0) return;
  setSection(ctx, "combat", "战斗与掠夺", "⚔️");
  const raiders = assigned.filter((m) => m.health !== "injured");
  for (const m of assigned) {
    if (m.health === "injured") say(ctx, `⚔️ ${m.name} 带伤无法参加掠夺。`, "info");
  }
  if (raiders.length === 0) {
    say(ctx, "没有人能参加掠夺。", "info");
    return;
  }
  let power = 0;
  for (const m of raiders) {
    power += 4 + m.skills.hunt / 7 + m.skills.lead / 10;
    if (m.health === "sick") power -= 2;
    if (hasTech(state, "bone_spear")) power += 2;
    if (hasTech(state, "sharp_knife")) power += 0.5;
  }
  power += Math.min(state.tools, 20) * 0.6;
  const enemy = 11 + state.year * 0.7 + rand(state) * 6;
  const names = raiders.map((m) => m.name).join("、");
  if (power >= enemy) {
    const gain = Math.min(10, 2 + Math.round((power - enemy) / 1.5));
    state.food += gain;
    state.stats.raidsWon++;
    const loss = Math.min(state.tools, chance(state, 0.5) ? 2 : 1);
    state.tools -= loss;
    say(
      ctx,
      `⚔️ 掠夺成功！${names} 抢回 ${gain} 份食物（战力 ${power.toFixed(1)} 对 ${enemy.toFixed(1)}），损耗 ${loss} 件石器。`,
      "combat",
    );
    for (const m of raiders) {
      if (!m.alive) continue;
      if (chance(state, 0.1)) {
        m.health = "injured";
        say(ctx, `🤕 ${m.name} 在掠夺中受伤。`, "bad");
      } else if (chance(state, 0.03)) {
        killMember(ctx, m, "在掠夺异族时战死");
      }
    }
  } else {
    const loss = Math.min(state.tools, randInt(state, 1, 3));
    state.tools -= loss;
    say(
      ctx,
      `⚔️ 掠夺失败……（战力 ${power.toFixed(1)} 对 ${enemy.toFixed(1)}），${names} 狼狈撤退，损失 ${loss} 件石器。`,
      "bad",
    );
    for (const m of raiders) {
      if (!m.alive) continue;
      if (chance(state, 0.2)) {
        m.health = "injured";
        say(ctx, `🤕 ${m.name} 在撤退中受伤。`, "bad");
      } else if (chance(state, 0.07)) {
        killMember(ctx, m, "在掠夺异族时战死");
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* 2. 食物消耗                                                         */
/* ------------------------------------------------------------------ */

function doConsumption(ctx: Ctx): void {
  const { state } = ctx;
  setSection(ctx, "consume", "食物消耗", "🍖");
  const alive = aliveMembers(state);
  if (alive.length === 0) {
    say(ctx, "部落已经没有人了。", "bad");
    return;
  }
  let need = alive.length * FOOD_PER_MEMBER;
  if (hasTech(state, "long_house")) need = Math.max(1, need - 2);
  if (state.food >= need) {
    state.food -= need;
    const reserve = state.food;
    const pop = alive.length;
    let note = "";
    if (reserve >= pop * 4) note = "（储备充足，足够一年所需）";
    else if (reserve < pop) note = "（储备偏低，下季需注意！）";
    say(ctx, `消耗 ${need} 份食物，剩余 ${state.food} 份${note}。`, reserve < pop ? "bad" : "info");
    return;
  }
  const shortage = need - state.food;
  state.food = 0;
  say(ctx, `食物短缺 ${shortage} 份！族人开始挨饿……`, "bad");

  const pickVictim = (): Member | null => {
    const list = aliveMembers(state);
    if (!list.length) return null;
    const weights = list.map((m) => (m.age < 8 ? 3 : m.age > m.lifespan - 8 ? 2.5 : 1));
    const total = weights.reduce((a, b) => a + b, 0);
    let r = rand(state) * total;
    for (let i = 0; i < list.length; i++) {
      r -= weights[i];
      if (r < 0) return list[i];
    }
    return list[list.length - 1];
  };

  const attempts = Math.max(1, Math.round(shortage * 0.5));
  for (let i = 0; i < attempts; i++) {
    if (aliveMembers(state).length === 0) break;
    if (chance(state, shortage >= alive.length ? 1 : 0.55)) {
      const victim = pickVictim();
      if (victim) killMember(ctx, victim, "在饥荒中饿死");
    }
  }
  const survivors = aliveMembers(state);
  const weakened = Math.min(survivors.length, Math.max(1, Math.floor(shortage / 2)));
  const chosen = shuffle(state, survivors).slice(0, weakened);
  for (const m of chosen) {
    if (m.alive && m.health === "healthy") m.health = chance(state, 0.5) ? "sick" : "injured";
  }
  if (chosen.length) say(ctx, `😖 幸存的族人虚弱不堪，其中 ${chosen.length} 人伤病交加。`, "bad");
}

/* ------------------------------------------------------------------ */
/* 3. 生育判定                                                         */
/* ------------------------------------------------------------------ */

function pairChance(a: Member, b: Member): number {
  let p = 0.5;
  const ld = Math.abs(levelOf(a) - levelOf(b));
  if (ld <= 3) p += 0.15;
  else p -= Math.min(0.3, (ld - 3) * 0.06);
  if (Math.abs(a.brain - b.brain) <= 60) p += 0.12;
  if (Math.abs(avgSkill(a) - avgSkill(b)) <= 8) p += 0.1;
  return Math.max(0.15, Math.min(0.95, p));
}

function doBirths(ctx: Ctx): void {
  const { state } = ctx;
  setSection(ctx, "birth", "生育判定", "👶");

  // ① 已怀孕者推进产期
  for (const m of aliveMembers(state)) {
    if (!m.pregnant) continue;
    m.pregnant.seasonsLeft--;
    if (m.pregnant.seasonsLeft <= 0) deliver(ctx, m);
  }

  // ② 一起休息的无恋人异性成为恋人
  const singles = aliveMembers(state).filter(
    (m) => m.loverId == null && !m.albino && m.age >= 8 && m.assigned === "rest",
  );
  const males = shuffle(state, singles.filter((m) => m.gender === "m"));
  const females = singles.filter((m) => m.gender === "f");
  const pairedFemales = new Set<number>();
  for (const male of males) {
    if (male.loverId != null || !male.alive) continue;
    const candidates = shuffle(
      state,
      females.filter(
        (f) => f.alive && f.loverId == null && !pairedFemales.has(f.id) && f.gender === "f",
      ),
    );
    for (const f of candidates) {
      if (chance(state, pairChance(male, f))) {
        male.loverId = f.id;
        f.loverId = male.id;
        pairedFemales.add(f.id);
        say(
          ctx,
          `💕 ${male.name} 与 ${f.name} 一起休息，互生情愫成为了恋人（等级差 ${Math.abs(levelOf(male) - levelOf(f))}）。`,
          "birth",
        );
        break;
      }
    }
  }

  // ③ 恋人同工种（都休息）且气温不太冷时可怀孕
  for (const f of aliveMembers(state).filter(isFertileFemale)) {
    if (f.assigned !== "rest") continue;
    const father = findMember(state, f.loverId);
    if (!father || !father.alive || father.assigned !== "rest") continue;
    if (isTooColdForPregnancy(state)) continue;
    const prevChildren = f.childIds.filter((id) => {
      const c = findMember(state, id);
      return !!c && c.parentIds.includes(father.id);
    }).length;
    let p = 0.32;
    if (Math.abs(levelOf(f) - levelOf(father)) <= 3) p += 0.12;
    if (Math.abs(f.brain - father.brain) <= 50) p += 0.08;
    if (prevChildren > 0) p += 0.12;
    if (hasTech(state, "language")) p += 0.15;
    if (f.health !== "healthy" || father.health !== "healthy") p -= 0.1;
    p = Math.max(0.1, Math.min(0.85, p));
    if (chance(state, p)) {
      f.pregnant = { fatherId: father.id, seasonsLeft: GESTATION_SEASONS, prevChildren };
      say(
        ctx,
        `💗 ${f.name} 怀上了 ${father.name} 的孩子（预计 ${GESTATION_SEASONS} 季后分娩）。`,
        "birth",
      );
    }
  }

  if (ctx.cur.lines.length === 0) say(ctx, "本季没有新的恋情或身孕。", "info");
}

function deliver(ctx: Ctx, mother: Member): void {
  const { state } = ctx;
  const pregnancy = mother.pregnant;
  if (!pregnancy) return;
  mother.pregnant = null;
  const father = findMember(state, pregnancy.fatherId);
  const fatherAlive = !!father && father.alive;

  // 人口溢出：满员时有人怀孕，生产前会有人自动迁离部落
  if (countAlive(state) >= state.popCap) {
    const pool = aliveMembers(state)
      .filter((m) => m.id !== mother.id && m.age >= 8 && !m.pregnant)
      .sort((a, b) => {
        const la = a.id === state.leaderId ? 1 : 0;
        const lb = b.id === state.leaderId ? 1 : 0;
        if (la !== lb) return la - lb;
        const sa = a.loverId == null ? 0 : 1;
        const sb = b.loverId == null ? 0 : 1;
        if (sa !== sb) return sa - sb;
        return b.age - a.age;
      });
    const leaver = pool[0];
    if (leaver) {
      departMember(ctx, leaver, "因部落满员，为新生儿让位而自动迁离部落");
    }
  }

  const albino = chance(state, ALBINO_CHANCE);
  const base = (): number => randInt(state, 1, 5);
  const skills: Skills = { gather: base(), hunt: base(), craft: base(), lead: base() };
  if (albino) {
    const k = pick(state, ["gather", "hunt", "craft", "lead"] as (keyof Skills)[]);
    skills[k] = 99;
  }
  const fatherBrain = father ? father.brain : mother.brain;
  const fatherPotential = father ? father.potential : mother.potential;
  const brainStart = Math.max(200, Math.round((mother.brain + fatherBrain) / 2) - (albino ? 20 : 0));
  const potential = Math.max(
    brainStart + 30,
    Math.round(
      (mother.potential + fatherPotential) / 2 + 120 + state.techs.length * 10 + state.era * 30 + randInt(state, -15, 25),
    ),
  );
  const lifespan = albino ? randInt(state, 10, 16) : randInt(state, 38, 56);
  const baby = createMember({
    name: babyName(state),
    gender: chance(state, 0.5) ? "m" : "f",
    age: 0,
    lifespan,
    brain: brainStart,
    potential,
    skills,
    albino,
    parentIds: father ? [mother.id, father.id] : [mother.id],
    bornYear: state.year,
  });
  baby.id = state.nextId++;
  state.members.push(baby);
  mother.childIds.push(baby.id);
  if (father) {
    father.childIds.push(baby.id);
    mother.spouseId = father.id;
    father.spouseId = mother.id;
  }
  state.stats.births++;
  say(
    ctx,
    `👶 ${mother.name} 生下了一个${baby.gender === "m" ? "男孩" : "女孩"}「${baby.name}」${fatherAlive && father ? `，父亲是 ${father.name}` : ""}。`,
    "birth",
  );
  if (albino) {
    say(
      ctx,
      `✨「${baby.name}」是罕见的白子猿人！天生有一项技能达到 99，但不能成为恋人、不能生育，且寿命很短。`,
      "birth",
    );
  }
}

/* ------------------------------------------------------------------ */
/* 4. 科技与发明                                                       */
/* ------------------------------------------------------------------ */

function grantTech(ctx: Ctx, tech: TechDef, via: string): void {
  const { state } = ctx;
  if (state.techs.includes(tech.id)) return;
  state.techs.push(tech.id);
  if (tech.brainBonus > 0) {
    for (const m of aliveMembers(state)) {
      m.brain += tech.brainBonus;
      m.potential += tech.brainBonus;
    }
  }
  say(
    ctx,
    `💡【新发明】${tech.name}：${tech.effect}${tech.brainBonus > 0 ? `（全族脑容量 +${tech.brainBonus}cc）` : ""}`,
    "tech",
  );
  ctx.events.push({
    id: `tech_${tech.id}`,
    name: `新发明：${tech.name}`,
    icon: tech.icon,
    kind: "info",
    desc: `${tech.desc} ${tech.effect}`,
    detail: via,
  });
}

function doTechs(ctx: Ctx): void {
  const { state } = ctx;
  setSection(ctx, "tech", "科技与发明", "💡");
  const alive = aliveMembers(state);
  const restCount = alive.filter((m) => m.assigned === "rest" && m.age >= 8).length;
  const craftCount = alive.filter((m) => m.assigned === "craft" && m.age >= 8).length;
  const avg = avgBrain(state);

  for (const tech of TECHS) {
    if (state.techs.includes(tech.id)) continue;
    const req = tech.requires;
    if (req.minBrain != null && avg < req.minBrain) continue;
    if (req.minToolValue != null && state.toolValue < req.minToolValue) continue;
    if (req.terrain && req.terrain !== state.terrainId) continue;
    if (req.eraMin != null && state.era < req.eraMin) continue;
    if (req.techs && req.techs.some((t) => !state.techs.includes(t))) continue;
    if (tech.trigger === "rest" && restCount <= 0) continue;

    const c = tech.chance;
    let p = c.base;
    if (c.perRest) p += c.perRest * restCount;
    if (c.perCraft) p += c.perCraft * craftCount;
    if (c.toolSlope) p += c.toolSlope * Math.max(0, state.toolValue - 26);
    if (c.max != null) p = Math.min(c.max, p);
    p = Math.min(1, p);
    if (chance(state, p)) {
      const resters = alive.filter((m) => m.assigned === "rest").map((m) => m.name);
      const via =
        tech.trigger === "rest" && resters.length
          ? `${resters.slice(0, 3).join("、")} 在休息时灵光一闪`
          : "族人在日常劳作中摸索出了新方法";
      grantTech(ctx, tech, via);
    }
  }

  // 工具熟练度每 15 级：休息时有几率出现工具革新
  while (state.toolValue >= state.toolMilestone) {
    const reached = state.toolMilestone;
    state.toolMilestone += 15;
    if (restCount > 0 && chance(state, 0.35)) {
      state.tools = Math.min(TOOL_CAP, state.tools + 2);
      say(
        ctx,
        `🛠️ 工具革新：工具熟练度达到 ${reached}，休息的族人改良了石器工艺，石器 +2（现有 ${state.tools}）。`,
        "tech",
      );
    }
  }

  if (ctx.cur.lines.length === 0) say(ctx, "本季没有新的发明。", "info");
}

/* ------------------------------------------------------------------ */
/* 5. 灾害与随机事件                                                   */
/* ------------------------------------------------------------------ */

function pushEventCard(ctx: Ctx, card: EventCard): void {
  ctx.events.push(card);
}

function startIceAge(ctx: Ctx): boolean {
  const { state } = ctx;
  if (state.iceAgeLeft > 0 || state.iceAgeSeen) return false;
  state.iceAgeSeen = true;
  state.iceAgeLeft = randInt(state, 12, 16);
  state.stats.iceAges++;
  state.stats.disasters++;
  say(
    ctx,
    `🧊 冰河期降临！气温骤降，非绿洲地形产出大减。冰河期将持续约 ${Math.ceil(state.iceAgeLeft / 4)} 年。`,
    "event",
  );
  pushEventCard(ctx, {
    id: "ice_age",
    name: "冰河期降临",
    icon: "🧊",
    kind: "disaster",
    desc: "严寒笼罩大地，非绿洲地形产出大减，冬季还会冻死人。",
    hint: hasTech(state, "fire")
      ? "部落已经掌握火，冬天不再冻死人。可以靠储备、锋利石器、掠夺度日，或迁徙到沙漠绿洲。"
      : "部落还没有火！快安排族人休息发明火，或储备食物、迁徙到沙漠绿洲（资源丰富、免灾）。",
    detail: `持续约 ${Math.ceil(state.iceAgeLeft / 4)} 年`,
  });
  return true;
}

function pickEvent(state: GameState): EventDef | null {
  const terrain = getTerrain(state.terrainId);
  const candidates: { ev: EventDef; weight: number }[] = [];
  for (const ev of EVENTS) {
    if (state.year < ev.yearMin) continue;
    if (!ev.seasons.includes(state.season)) continue;
    const tm = ev.terrainMult[terrain.id] ?? 0;
    if (tm <= 0) continue;
    let w = ev.weight * tm;
    const pop = countAlive(state);
    if (state.iceAgeLeft > 0 && ev.id === "famine") w *= 2;
    if (ev.id === "famine" && state.food < pop * 2) w *= 2;
    if (ev.id === "wanderer" && pop >= state.popCap) w *= 0.4;
    if (ev.id === "plague" && pop < 3) w *= 0.5;
    candidates.push({ ev, weight: w });
  }
  if (!candidates.length) return null;
  return weightedPick(
    state,
    candidates.map((c) => ({ ...c.ev, weight: c.weight })),
  );
}

function applyEvent(ctx: Ctx, ev: EventDef): void {
  const { state } = ctx;
  state.stats.disasters += ev.kind === "disaster" ? 1 : 0;
  const card = (detail: string): void => {
    pushEventCard(ctx, {
      id: ev.id,
      name: ev.name,
      icon: ev.icon,
      kind: ev.kind === "good" ? "good" : "disaster",
      desc: ev.desc,
      hint: ev.hint,
      detail,
    });
  };

  switch (ev.id) {
    case "plague": {
      const pop = aliveMembers(state);
      const reserveGood = state.food >= pop.length * 4;
      let infected = Math.round(pop.length * (reserveGood ? 0.25 : 0.45));
      infected = Math.min(pop.length, Math.max(2, infected));
      const victims = shuffle(state, pop).slice(0, infected);
      for (const m of victims) m.health = "sick";
      say(
        ctx,
        `🦠 瘟疫爆发！${infected} 名族人染病${reserveGood ? "（储备了一年以上的食物，病情较轻）" : "（食物储备不足，病情更重）"}。`,
        "event",
      );
      let died = 0;
      for (const m of victims) {
        if (!m.alive) continue;
        const p = (m.age < 8 || m.age > m.lifespan - 10 ? 0.16 : 0.07) * (reserveGood ? 0.6 : 1);
        if (chance(state, p)) {
          killMember(ctx, m, "染上瘟疫去世");
          died++;
        }
      }
      card(`${infected} 人染病${died ? `，${died} 人病故` : ""}`);
      break;
    }
    case "wildfire": {
      let lostFood = randInt(state, 2, 5);
      let lostTools = randInt(state, 1, 3);
      let detail = "";
      if (hasTech(state, "fire")) {
        lostFood = Math.ceil(lostFood * 0.4);
        lostTools = Math.floor(lostTools * 0.5);
        detail = "族人懂得用火，迅速控制了火势";
        say(ctx, `🔥 营地失火！因为懂得用火，族人迅速控制了火势。`, "event");
      } else {
        say(ctx, `🔥 营地燃起大火！`, "event");
      }
      const f = Math.min(state.food, lostFood);
      const t = Math.min(state.tools, lostTools);
      state.food -= f;
      state.tools -= t;
      say(ctx, `大火烧毁了 ${f} 份食物和 ${t} 件石器。`, "bad");
      const injured = shuffle(state, aliveMembers(state)).slice(0, randInt(state, 1, 2));
      for (const m of injured) {
        if (m.alive) m.health = "injured";
      }
      if (injured.length) say(ctx, `${injured.map((m) => m.name).join("、")} 被烧伤。`, "bad");
      if (!hasTech(state, "fire") && chance(state, 0.5)) {
        grantTech(ctx, TECH_MAP.fire, "火灾过后，族人从灰烬中学会了保留火种");
        detail += detail ? "；并领悟了火" : "火灾中领悟了火";
      }
      card(`损失 ${f} 份食物、${t} 件石器${detail ? `；${detail}` : ""}`);
      break;
    }
    case "flood": {
      const swamp = state.terrainId === "swamp";
      let lostFood = randInt(state, 2, 5) + (swamp ? 2 : 0);
      let lostTools = randInt(state, 0, 2);
      if (hasTech(state, "long_house")) {
        lostFood = Math.ceil(lostFood * 0.5);
        lostTools = Math.floor(lostTools * 0.5);
      }
      const f = Math.min(state.food, lostFood);
      const t = Math.min(state.tools, lostTools);
      state.food -= f;
      state.tools -= t;
      say(ctx, `🌊 洪水冲进营地，卷走了 ${f} 份食物和 ${t} 件石器。`, "event");
      const injured = shuffle(state, aliveMembers(state)).slice(0, randInt(state, 1, 2));
      for (const m of injured) {
        if (m.alive) m.health = "injured";
        say(ctx, `🤕 ${m.name} 在洪水中受伤。`, "bad");
      }
      card(`损失 ${f} 份食物、${t} 件石器${injured.length ? `，${injured.length} 人受伤` : ""}`);
      break;
    }
    case "beast": {
      const defenders = aliveMembers(state).filter((m) => m.age >= 8);
      let power = 0;
      for (const m of defenders) power += 2 + m.skills.hunt / 10 + m.skills.lead / 20;
      power += Math.min(state.tools, 20) * 0.8;
      if (hasTech(state, "bone_spear")) power += 4;
      if (hasTech(state, "fire")) power += 1.5;
      const enemy = 8 + state.year * 0.5 + rand(state) * 5 + (state.iceAgeLeft > 0 ? 2 : 0);
      if (power >= enemy) {
        state.food += 3;
        say(ctx, `🐺 野兽袭击营地！族人合力击退了野兽，收获 3 份兽肉。`, "event");
        card("击退了野兽，获得 3 份食物");
      } else {
        say(ctx, `🐺 野兽袭击营地！族人没能挡住（战力 ${power.toFixed(1)} 对 ${enemy.toFixed(1)}）。`, "event");
        const victims = shuffle(state, defenders.length ? defenders : aliveMembers(state)).slice(0, randInt(state, 1, 2));
        let died = 0;
        for (const m of victims) {
          if (!m.alive) continue;
          if (chance(state, 0.18)) {
            killMember(ctx, m, "被闯入营地的野兽咬死");
            died++;
          } else {
            m.health = "injured";
            say(ctx, `🤕 ${m.name} 被野兽咬伤。`, "bad");
          }
        }
        card(`防御失败，${victims.length} 人死伤`);
        void died;
      }
      break;
    }
    case "invasion": {
      const defenders = aliveMembers(state).filter((m) => m.age >= 8);
      let power = 0;
      for (const m of defenders) power += 3 + m.skills.lead / 12 + m.skills.hunt / 12;
      power += Math.min(state.tools, 30) * 0.8;
      if (hasTech(state, "bone_spear")) power += 3;
      if (hasTech(state, "fire")) power += 1;
      const enemy = 12 + state.year * 1.2 + rand(state) * 6 + (state.iceAgeLeft > 0 ? 3 : 0);
      if (power >= enemy) {
        const loot = 2;
        state.food += loot;
        say(
          ctx,
          `⚔️ 异族入侵！族人凭借 ${state.tools} 件石器击退了来犯者（战力 ${power.toFixed(1)} 对 ${enemy.toFixed(1)}），还缴获 ${loot} 份食物。`,
          "event",
        );
        card(`击退异族（战力 ${power.toFixed(1)} 对 ${enemy.toFixed(1)}）`);
      } else {
        const lostFood = Math.min(state.food, 3 + randInt(state, 0, 3));
        const lostTools = Math.min(state.tools, randInt(state, 1, 2));
        state.food -= lostFood;
        state.tools -= lostTools;
        say(
          ctx,
          `⚔️ 异族入侵！部落战败（战力 ${power.toFixed(1)} 对 ${enemy.toFixed(1)}），被抢走 ${lostFood} 份食物和 ${lostTools} 件石器。`,
          "event",
        );
        const victims = shuffle(state, defenders).slice(0, Math.min(defenders.length, randInt(state, 1, 2)));
        for (const m of victims) {
          if (!m.alive) continue;
          if (chance(state, 0.2)) killMember(ctx, m, "在异族入侵中战死");
          else {
            m.health = "injured";
            say(ctx, `🤕 ${m.name} 在抵抗异族时受伤。`, "bad");
          }
        }
        card(`战败：损失 ${lostFood} 份食物、${lostTools} 件石器，${victims.length} 人死伤`);
      }
      break;
    }
    case "famine": {
      const pop = countAlive(state);
      const lost = Math.min(state.food, randInt(state, 3, 6) + Math.ceil(pop / 3));
      state.food -= lost;
      say(ctx, `🥀 饥荒袭来，部落损失了 ${lost} 份食物。`, "event");
      card(`损失 ${lost} 份食物`);
      break;
    }
    case "harvest": {
      const gain = randInt(state, 4, 7);
      state.food += gain;
      say(ctx, `🌾 丰收之年！族人采摘到 ${gain} 份额外的食物。`, "event");
      card(`获得 ${gain} 份食物`);
      break;
    }
    case "herd": {
      const gain = randInt(state, 3, 6);
      state.food += gain;
      say(ctx, `🦌 兽群经过领地，族人趁机猎到 ${gain} 份肉。`, "event");
      card(`获得 ${gain} 份食物`);
      break;
    }
    case "wanderer": {
      if (countAlive(state) < state.popCap) {
        const brain = Math.max(480, avgBrain(state) + randInt(state, -30, 20));
        const mk = (): number => randInt(state, 10, 28);
        const skills: Skills = { gather: mk(), hunt: mk(), craft: mk(), lead: mk() };
        const w = createMember({
          name: babyName(state),
          gender: chance(state, 0.5) ? "m" : "f",
          age: randInt(state, 16, 30),
          lifespan: randInt(state, 38, 52),
          brain,
          potential: brain + randInt(state, 40, 80),
          skills,
          bornYear: state.year - 20,
        });
        w.id = state.nextId++;
        w.age = randInt(state, 16, 30);
        state.members.push(w);
        state.stats.births++;
        say(ctx, `🚶 流浪者「${w.name}」（${w.gender === "m" ? "男" : "女"}，${w.age}岁）加入了部落！`, "event");
        card(`流浪者「${w.name}」加入了部落`);
      } else {
        state.food += 2;
        say(ctx, "🚶 一位流浪者来到营地，但部落已经满员，他留下 2 份食物后离开了。", "event");
        card("部落满员，获得 2 份食物");
      }
      break;
    }
    default:
      say(ctx, `${ev.icon} ${ev.name}：${ev.desc}`, "event");
      card(ev.desc);
  }
}

function doEvents(ctx: Ctx): void {
  const { state } = ctx;
  setSection(ctx, "event", "灾害与事件", "⚡");
  let iceJustStarted = false;

  if (state.eventShield) {
    state.eventShield = false;
    say(ctx, "🕊️ 祈祷的力量驱散了本季的灾祸，部落平安无事。", "prayer");
    pushEventCard(ctx, {
      id: "shield",
      name: "消灾解厄",
      icon: "🕊️",
      kind: "prayer",
      desc: "族长的祈祷平息了本季的灾害。",
    });
  } else {
    // 冰河期：第 3–6 年的冬天可能降临
    if (
      state.iceAgeLeft <= 0 &&
      !state.iceAgeSeen &&
      state.year >= 3 &&
      state.year <= 6 &&
      state.season === 3 &&
      chance(state, hasTech(state, "fire") ? 0.4 : 0.55)
    ) {
      iceJustStarted = startIceAge(ctx);
    }
    if (!iceJustStarted) {
      const ev = pickEvent(state);
      if (ev && chance(state, state.iceAgeLeft > 0 ? 0.7 : 0.58)) {
        applyEvent(ctx, ev);
      } else {
        say(ctx, "本季风平浪静，没有灾害发生。", "info");
      }
    }
  }

  if (state.iceAgeLeft > 0) {
    const terrain = getTerrain(state.terrainId);
    if (state.season === 3 && !terrain.coldImmune && !hasTech(state, "fire") && !iceJustStarted) {
      for (const m of shuffle(state, aliveMembers(state))) {
        const p = m.age < 8 || m.age > m.lifespan - 8 ? 0.3 : 0.08;
        if (chance(state, p)) killMember(ctx, m, "被冰河期的严寒冻死");
      }
    }
    state.iceAgeLeft--;
    if (state.iceAgeLeft === 0) {
      say(ctx, "🌤️ 冰河期结束了，大地重新回暖。", "good");
      pushEventCard(ctx, {
        id: "ice_age_end",
        name: "冰河期结束",
        icon: "🌤️",
        kind: "info",
        desc: "严寒退去，大地重新回暖。",
      });
    }
  }
}

/* ------------------------------------------------------------------ */
/* 6. 寿命与死亡                                                       */
/* ------------------------------------------------------------------ */

function doDeaths(ctx: Ctx): void {
  const { state } = ctx;
  setSection(ctx, "death", "寿命与死亡", "🕯️");
  let any = false;
  for (const m of aliveMembers(state)) {
    if (m.age >= m.lifespan) {
      killMember(ctx, m, `寿终正寝，享年 ${m.age} 岁`);
      any = true;
    }
  }
  for (const m of aliveMembers(state)) {
    if (m.health === "sick" && m.assigned !== "rest" && chance(state, 0.1)) {
      killMember(ctx, m, "病情加重，没能撑过去");
      any = true;
    }
  }
  if (!any) say(ctx, "本季无人离世。", "info");
}

/* ------------------------------------------------------------------ */
/* 7. 时代进度                                                         */
/* ------------------------------------------------------------------ */

function doEra(ctx: Ctx): string | null {
  const { state } = ctx;
  setSection(ctx, "era", "时代进度", "🌍");
  const avg = avgBrain(state);
  let gameOverReason: string | null = null;

  if (countAlive(state) === 0) {
    gameOverReason = "部落的最后一名族人倒下了，猿人的火种就此熄灭……";
  } else if (state.food <= 0 && !aliveMembers(state).some((m) => m.age >= 8)) {
    gameOverReason = "食物耗尽，部落里只剩下无法劳作的孩子……";
  }

  const era = eraByBrain(avg);
  if (era > state.era) {
    state.era = era;
    const def = ERAS[era];
    say(ctx, `🌍 部落进入【${def.name}】！平均脑容量 ${avg}cc。${def.desc}`, "era");
    pushEventCard(ctx, {
      id: `era_${era}`,
      name: `进入${def.name}`,
      icon: def.icon,
      kind: "era",
      desc: def.desc,
      detail: `平均脑容量 ${avg}cc`,
    });
    if (era >= RATING.targetEra) {
      const years = state.year + state.season / 4;
      const grade = RATING.grades.find((g) => years <= g.maxYears) ?? RATING.grades[RATING.grades.length - 1];
      state.phase = "victory";
      state.outcome = {
        victory: true,
        reason: `部落迈入${def.name}，完成了文明的飞跃！`,
        gradeId: grade.id,
        gradeName: grade.name,
        icon: grade.icon,
        desc: grade.desc,
        years,
      };
      say(ctx, `${grade.icon} 过关！评价：${grade.name}（用时 ${years.toFixed(1)} 年）。${grade.desc}`, "era");
      return null;
    }
  } else {
    const nextEra = ERAS[era + 1];
    say(
      ctx,
      `平均脑容量 ${avg}cc${nextEra ? `，距离【${nextEra.name}】还需 ${Math.max(0, nextEra.threshold - avg)}cc` : ""}。`,
      "info",
    );
  }
  return gameOverReason;
}

/* ------------------------------------------------------------------ */
/* 8. 跨年成长                                                         */
/* ------------------------------------------------------------------ */

function advanceToNextSeason(state: GameState): void {
  state.prayerCooldown = Math.max(0, state.prayerCooldown - 1);
  state.prayedThisSeason = false;
  state.pendingMigration = null;
  if (state.season < 3) {
    state.season = (state.season + 1) as Season;
    return;
  }
  state.season = 0;
  state.year++;

  // 跨年：年龄 +1，脑容量与技能成长
  const keys: (keyof Skills)[] = ["gather", "hunt", "craft", "lead"];
  const language = hasTech(state, "language");
  for (const m of aliveMembers(state)) {
    m.age++;
    if (m.brain < m.potential) {
      if (m.age <= 14) {
        let g = randInt(state, 32, 58);
        if (language && m.age <= 10) g = Math.round(g * 1.3);
        m.brain = Math.min(m.potential, m.brain + g);
      } else {
        m.brain = Math.min(m.potential, m.brain + randInt(state, 2, 6));
      }
    }
    if (m.age <= 14) {
      for (const k of keys) {
        if (chance(state, 0.55)) m.skills[k] = Math.min(99, m.skills[k] + randInt(state, 1, 2));
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* 主入口：一季结算                                                    */
/* ------------------------------------------------------------------ */

export function resolveSeason(state: GameState): SeasonReport {
  if (state.phase !== "allocation") {
    return state.report ?? { year: state.year, season: state.season, sections: [], events: [] };
  }
  state.prevSnapshot = makeSnapshot(state);

  const report: SeasonReport = { year: state.year, season: state.season, sections: [], events: [] };
  state.report = report;
  state.outcome = null;
  const ctx: Ctx = {
    state,
    report,
    cur: { key: "init", title: "", icon: "", lines: [] },
    events: report.events,
  };

  if (state.pendingMigration) {
    doMigration(ctx);
  } else {
    doProduction(ctx);
    doRaids(ctx);
  }
  doConsumption(ctx);
  doBirths(ctx);
  doTechs(ctx);
  doEvents(ctx);
  doDeaths(ctx);
  const failReason = doEra(ctx);

  state.stats.seasons++;
  if (failReason) {
    state.phase = "gameover";
    state.outcome = { victory: false, reason: failReason };
    say(ctx, `💀 ${failReason}`, "bad");
  }
  if (state.phase === "allocation") {
    advanceToNextSeason(state);
  }
  return report;
}

/** 本季结算前的行动分配是否合法（至少要有行动；迁徙时不能为空） */
export function actionLabel(a: Action): string {
  switch (a) {
    case "gather":
      return "采集";
    case "hunt":
      return "狩猎";
    case "craft":
      return "制作";
    case "rest":
      return "休息";
    case "raid":
      return "掠夺";
  }
}

/** 供 UI 使用的提示：当前部落的状态评估 */
export function tribeAdvice(state: GameState): { text: string; level: "ok" | "warn" | "danger" } {
  const pop = countAlive(state);
  const alive = aliveMembers(state);
  const need = Math.max(1, pop - (hasTech(state, "long_house") ? 2 : 0));
  if (alive.length === 0) return { text: "部落已灭绝", level: "danger" };
  if (state.food < need) return { text: `食物储备不足以撑过本季（需 ${need} 份）！`, level: "danger" };
  if (state.food < need * 2) return { text: "食物储备偏紧，注意安排采集或狩猎。", level: "warn" };
  if (pop < 7) return { text: "人口偏少，让恋人一起休息繁衍后代吧。", level: "warn" };
  if (pop > 9) return { text: "人口较多，注意食物消耗；人口健康区间为 7–9 人。", level: "warn" };
  return { text: "部落状态良好。", level: "ok" };
}

export { EVENT_MAP };
