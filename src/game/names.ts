import type { GameState } from "./types";

const NAME_POOL = [
  "岩", "禾", "山", "果", "木", "芽", "风", "云", "火", "石", "川", "鹿", "花", "叶", "土", "星",
  "河", "虎", "羽", "青", "谷", "松", "竹", "雷", "泉", "灰", "豆", "梅", "栗", "桑", "麻", "焱",
  "淼", "垚", "森", "岚", "舟", "贝", "麦", "桃", "杏", "柳", "桐", "燕", "鹰", "狼", "熊", "鱼",
  "蛙", "蝉", "霜", "露", "雪", "雨", "虹", "光", "阳", "月", "辰", "野", "林", "田", "阿石", "阿木",
  "阿禾", "小果", "小鹿", "阿川", "阿山", "小芽", "阿风", "小云", "黑石", "赤羽", "青禾", "白露",
];

/** 为新生儿取一个部落里还没人用的名字；不够用时加“二/三…”后缀 */
export function babyName(state: GameState): string {
  const used = new Set(state.members.filter((m) => m.alive).map((m) => m.name));
  const free = NAME_POOL.filter((n) => !used.has(n));
  if (free.length > 0) return free[Math.floor(Math.random() * free.length)];
  const base = NAME_POOL[Math.floor(Math.random() * NAME_POOL.length)];
  for (let i = 2; i < 20; i++) {
    const n = `${base}${i}`;
    if (!used.has(n)) return n;
  }
  return `${base}${Date.now() % 1000}`;
}
