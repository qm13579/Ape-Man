import { PRAYER, SKILL_NAMES } from "./config";
import { rand, randInt, weightedPick } from "./rng";
import { aliveMembers, countAlive, getLeader } from "./state";
import type { GameState, Skills } from "./types";

export interface PrayerResult {
  ok: boolean;
  message: string;
  name?: string;
  icon?: string;
  kind?: "good" | "bad";
}

export function canPray(state: GameState): { ok: boolean; reason: string } {
  if (state.phase !== "allocation") return { ok: false, reason: "当前无法祈祷" };
  if (state.prayedThisSeason) return { ok: false, reason: "本季已经祈祷过了" };
  if (state.prayerCooldown > 0) return { ok: false, reason: `神力尚未恢复，冷却还剩 ${state.prayerCooldown} 季` };
  if (!getLeader(state)) return { ok: false, reason: "部落里没有族长" };
  return { ok: true, reason: "" };
}

/** 族长祈祷：消耗寿命，随机触发效果池中的一项，结果写入日志 */
export function pray(state: GameState): PrayerResult {
  const check = canPray(state);
  if (!check.ok) return { ok: false, message: check.reason };
  const leader = getLeader(state);
  if (!leader) return { ok: false, message: "部落里没有族长" };

  state.prayedThisSeason = true;
  state.prayerCooldown = PRAYER.cooldownSeasons;
  state.stats.prayers++;
  leader.lifespan -= PRAYER.lifespanCost;

  const eff = weightedPick(state, PRAYER.effects);
  if (!eff) return { ok: false, message: "祈祷没有回应" };
  let msg = "";
  let kind: "good" | "bad" = "good";
  switch (eff.id) {
    case "bounty": {
      const gain = Math.max(6, countAlive(state) + 4);
      state.food += gain;
      msg = `领地猎物丰产，部落获得 ${gain} 份食物。`;
      break;
    }
    case "attribute": {
      const alive = aliveMembers(state);
      if (alive.length) {
        const m = alive[Math.floor(rand(state) * alive.length)];
        const keys: (keyof Skills)[] = ["gather", "hunt", "craft", "lead"];
        const k = keys[Math.floor(rand(state) * keys.length)];
        const gain = randInt(state, 6, 12);
        m.skills[k] = Math.min(99, m.skills[k] + gain);
        m.brain += 10;
        m.potential += 10;
        msg = `${m.name} 获得天赐：${SKILL_NAMES[k]} +${gain}，脑容量 +10cc。`;
      }
      break;
    }
    case "calm": {
      if (state.iceAgeLeft > 0) {
        state.iceAgeLeft = 0;
        msg = "周围的灾害被平息：冰河期提前结束！";
      } else {
        state.eventShield = true;
        msg = "周围的灾害被平息：本季不会发生灾害。";
      }
      break;
    }
    case "heal": {
      for (const m of aliveMembers(state)) m.health = "healthy";
      msg = "神灵的抚慰让全体族人的伤势与病痛痊愈。";
      break;
    }
    case "curse": {
      leader.lifespan -= 4;
      kind = "bad";
      msg = `神灵震怒……族长 ${leader.name} 额外折寿 4 年。`;
      break;
    }
  }
  const text = `🙏 族长 ${leader.name} 献祭 ${PRAYER.lifespanCost} 年寿命祈祷 → 【${eff.name}】${msg}`;
  state.history.push({ year: state.year, season: state.season, kind: "prayer", text });
  return { ok: true, message: msg, name: eff.name, icon: eff.icon, kind };
}
