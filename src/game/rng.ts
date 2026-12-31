import type { GameState } from "./types";

/** 可存档的确定性随机数（mulberry32），随机状态保存在 GameState 中 */
export function rand(state: GameState): number {
  state.rngState = (state.rngState + 0x6d2b79f5) | 0;
  let t = state.rngState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** 闭区间整数 */
export function randInt(state: GameState, min: number, max: number): number {
  return Math.floor(rand(state) * (max - min + 1)) + min;
}

export function chance(state: GameState, p: number): boolean {
  if (p <= 0) return false;
  if (p >= 1) return true;
  return rand(state) < p;
}

export function pick<T>(state: GameState, arr: T[]): T {
  return arr[Math.floor(rand(state) * arr.length) % arr.length];
}

export function weightedPick<T extends { weight: number }>(state: GameState, items: T[]): T | null {
  const total = items.reduce((s, it) => s + Math.max(0, it.weight), 0);
  if (total <= 0) return null;
  let r = rand(state) * total;
  for (const it of items) {
    r -= Math.max(0, it.weight);
    if (r < 0) return it;
  }
  return items[items.length - 1] ?? null;
}

export function shuffle<T>(state: GameState, arr: T[]): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand(state) * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
