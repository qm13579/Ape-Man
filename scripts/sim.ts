import { ERAS, SEASON_NAMES, isTooColdForPregnancy } from "../src/game/config";
import { resolveSeason } from "../src/game/resolver";
import { canPray, pray } from "../src/game/prayer";
import { aliveMembers, avgBrain, countAlive, findMember, hasTech, levelOf } from "../src/game/state";
import { createNewGame } from "../src/game/state";
import type { Action, GameState, Member } from "../src/game/types";

function assignSmart(state: GameState): void {
  const alive = aliveMembers(state);
  const pop = alive.length;
  const workers = alive.filter((m) => m.age >= 8 && m.health !== "injured");
  // default: gather
  for (const m of alive) {
    m.assigned = m.age < 8 ? "rest" : "gather";
    m.abortHunt = false;
  }
  if (state.iceAgeLeft > 0 && state.terrainId !== "oasis") {
    // try migration toward oasis if adjacent
  }
  const leader = alive.find((m) => m.id === state.leaderId) ?? null;
  // crafter: one best craft until sharp knife + toolValue 40, keep tools >= 4
  const bestCraft = workers.slice().sort((a, b) => b.skills.craft - a.skills.craft)[0];
  const needSharp = !hasTech(state, "sharp_knife");
  const foodNeed = pop - (hasTech(state, "long_house") ? 2 : 0);
  const wantCraft = bestCraft && (needSharp ? state.toolValue < 40 || state.tools < 3 : state.tools < Math.max(4, Math.ceil(pop / 2)));
  if (bestCraft && wantCraft && (state.food >= foodNeed * 2 || !needSharp)) {
    bestCraft.assigned = "craft";
  }
  // one rester for techs (prefer youngest adult not essential)
  let rester: Member | undefined;
  const restCandidates = workers
    .filter((m) => m.id !== bestCraft?.id && m.assigned !== "craft")
    .sort((a, b) => levelOf(a) - levelOf(b));
  if (!hasTech(state, "language") || !hasTech(state, "fire") || !hasTech(state, "container") || state.terrainId === "beach" && !hasTech(state, "raft")) {
    rester = restCandidates[0];
    if (rester) rester.assigned = "rest";
  }

  // pregnancy & pairing: couples both rest in warm seasons when pop < cap
  const canBreed = isTooColdForPregnancy(state) === false;
  if (canBreed && pop < state.popCap) {
    for (const f of alive) {
      if (f.gender !== "f" || f.age < 8 || f.age > 22 || f.albino || f.pregnant) continue;
      if (f.id === rester?.id) continue;
      const lover = findMember(state, f.loverId);
      if (lover && lover.alive && lover.assigned !== "craft" && f.id !== bestCraft?.id) {
        f.assigned = "rest";
        lover.assigned = "rest";
        f.abortHunt = false;
        lover.abortHunt = false;
      }
    }
    // singles resting to pair (if not too many)
    const singlesM = alive.filter((m) => m.gender === "m" && m.loverId == null && m.age >= 8 && m.age <= 26 && !m.albino && !m.pregnant && m.id !== bestCraft?.id && m.assigned !== "rest");
    const singlesF = alive.filter((m) => m.gender === "f" && m.loverId == null && m.age >= 8 && m.age <= 22 && !m.albino && !m.pregnant && !m.pregnant && m.id !== bestCraft?.id && m.assigned !== "rest");
    if (singlesM.length && singlesF.length) {
      singlesM.sort((a, b) => levelOf(a) - levelOf(b));
      singlesF.sort((a, b) => levelOf(a) - levelOf(b));
      const pairs = Math.min(singlesM.length, singlesF.length, 1);
      for (let i = 0; i < pairs; i++) {
        singlesM[i].assigned = "rest";
        singlesF[i].assigned = "rest";
      }
    }
  } else if (canBreed && pop >= state.popCap) {
    // avoid pregnancy when full: couples work unless resting tech (keep all working)
  }
  // remaining workers: hunt if tools >= 1 and hunt >= 10, else gather
  // ensure food: if food low, everyone gathers/hunts (no extra resters beyond couples)
  for (const m of alive) {
    if (m.age < 8 || m.assigned === "craft" || m.assigned === "rest") continue;
    if (state.tools >= 1 && m.skills.hunt >= 10 && m.age >= 12) m.assigned = "hunt";
    else m.assigned = "gather";
  }
  void leader;
}

function migrateIfUseful(state: GameState): void {
  if (state.iceAgeLeft <= 0 || state.terrainId === "oasis") return;
  // try to move along path to oasis if path length <=1 or raft available for beach->oasis
  if (state.terrainId === "desert") state.pendingMigration = "oasis";
  else if (state.terrainId === "beach" && hasTech(state, "raft") && state.food >= 8) state.pendingMigration = "oasis";
  else if (state.terrainId === "swamp" && state.food >= 9) state.pendingMigration = "desert";
}

function runOne(seed: number, usePray: boolean, verbose = false) {
  const state = createNewGame({ popCap: 16, sound: false }, seed);
  let guard = 0;
  while (state.phase === "allocation" && guard++ < 400) {
    if (usePray && canPray(state).ok) pray(state);
    assignSmart(state);
    migrateIfUseful(state);
    resolveSeason(state);
    if (verbose) {
      const r = state.report!;
      console.log(`\n=== 第${r.year}年 ${SEASON_NAMES[r.season]} → 第${state.year}年 ${SEASON_NAMES[state.season]} | 食物${state.food} 石器${state.tools} 人口${countAlive(state)} 脑${avgBrain(state)} 时代${state.era} 冰河${state.iceAgeLeft} 地形${state.terrainId}`);
      for (const s of r.sections) console.log(` [${s.title}]`, s.lines.join(" | "));
      console.log(" 新发明:", state.techs.join(","));
    }
  }
  return state;
}

const mode = process.argv[2] ?? "stats";
if (mode === "verbose") {
  const seed = Number(process.argv[3] ?? 7);
  runOne(seed, true, true);
} else if (mode === "trace") {
  const seed = Number(process.argv[3] ?? 1007);
  const state = createNewGame({ popCap: 16, sound: false }, seed);
  let guard = 0;
  let lastYear = 0;
  while (state.phase === "allocation" && guard++ < 400) {
    if (canPray(state).ok) pray(state);
    assignSmart(state);
    migrateIfUseful(state);
    const y = state.year;
    const s = state.season;
    resolveSeason(state);
    if (s === 3 && y !== lastYear) {
      lastYear = y;
      const alive = aliveMembers(state);
      const pots = alive.map((m) => `${m.name}${m.age}:${m.brain}/${m.potential}`).join(" ");
      console.log(`Y${y} 食${state.food} 石${state.tools} tv${state.toolValue} 人${alive.length} 脑${avgBrain(state)} 时代${state.era} 冰${state.iceAgeLeft} 地形${state.terrainId} 技[${state.techs.join(",")}] | ${pots}`);
    }
    if (state.phase !== "allocation") {
      console.log(`END ${state.phase} year=${state.year + state.season / 4} outcome=${JSON.stringify(state.outcome)}`);
      break;
    }
  }
} else {
  for (const usePray of [false, true]) {
    const N = 200;
    let wins = 0, deaths = 0;
    const years: number[] = [];
    const grade = { gold: 0, silver: 0, bronze: 0 };
    const deathReasons: Record<string, number> = {};
    for (let i = 0; i < N; i++) {
      const st = runOne(1000 + i, usePray);
      if (st.phase === "victory") {
        wins++;
        years.push(st.outcome?.years ?? 0);
        if (st.outcome?.gradeId) (grade as Record<string, number>)[st.outcome.gradeId]++;
      } else deaths++;
      for (const m of st.members) if (!m.alive && m.deathReason) deathReasons[m.deathReason] = (deathReasons[m.deathReason] ?? 0) + 1;
    }
    years.sort((a, b) => a - b);
    console.log(`pray=${usePray} wins=${wins}/${N} (${((wins / N) * 100).toFixed(0)}%) years avg=${(years.reduce((a, b) => a + b, 0) / Math.max(1, years.length)).toFixed(1)} min=${years[0]} max=${years[years.length - 1]} grades=${JSON.stringify(grade)}`);
    const top = Object.entries(deathReasons).sort((a, b) => b[1] - a[1]).slice(0, 8);
    console.log("  death reasons:", top.map(([k, v]) => `${k}:${v}`).join(" ; "));
  }
}
void ERAS;
