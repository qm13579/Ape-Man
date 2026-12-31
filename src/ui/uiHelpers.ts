/** UI 层用到的配置/逻辑再导出，集中到一处方便界面引用 */
export {
  ACTION_MAP,
  ACTIONS,
  ERAS,
  PRAYER,
  RATING,
  SEASON_ICONS,
  SEASON_NAMES,
  SKILL_NAMES,
  TECHS,
  TECH_MAP,
  TERRAINS,
  eraByBrain,
  findLink,
  getTerrain,
  isTooColdForPregnancy,
  seasonLabel,
  temperatureOf,
} from "../game/config";

export const SEASONS_META = {
  icons: ["🌸", "☀️", "🍂", "❄️"],
  names: ["春", "夏", "秋", "冬"],
};
