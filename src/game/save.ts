import { STORAGE_SAVE_KEY, STORAGE_VERSION } from "./config";
import type { GameSettings, GameState } from "./types";

const SETTINGS_KEY = "ape-man-era-settings-v2";

interface WxLike {
  setStorageSync?: (key: string, data: string) => void;
  getStorageSync?: (key: string) => unknown;
  removeStorageSync?: (key: string) => void;
}

function wx(): WxLike | null {
  const g = globalThis as unknown as { wx?: WxLike };
  if (g.wx && typeof g.wx.setStorageSync === "function") return g.wx;
  return null;
}

const memory: Record<string, string> = {};

function writeRaw(key: string, value: string): void {
  memory[key] = value;
  try {
    const w = wx();
    if (w?.setStorageSync) {
      w.setStorageSync(key, value);
      return;
    }
    if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
  } catch {
    /* 存储不可用时退回内存存储 */
  }
}

function readRaw(key: string): string | null {
  try {
    const w = wx();
    if (w?.getStorageSync) {
      const v = w.getStorageSync(key);
      if (typeof v === "string" && v) return v;
    }
    if (typeof localStorage !== "undefined") {
      const v = localStorage.getItem(key);
      if (v) return v;
    }
  } catch {
    /* ignore */
  }
  return memory[key] ?? null;
}

function removeRaw(key: string): void {
  delete memory[key];
  try {
    const w = wx();
    if (w?.removeStorageSync) {
      w.removeStorageSync(key);
      return;
    }
    if (typeof localStorage !== "undefined") localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

export function saveGame(state: GameState): boolean {
  try {
    writeRaw(STORAGE_SAVE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function loadGame(): GameState | null {
  const raw = readRaw(STORAGE_SAVE_KEY);
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as GameState;
    if (!s || typeof s !== "object" || !Array.isArray(s.members) || typeof s.year !== "number") return null;
    if (s.version !== STORAGE_VERSION) return null;
    if (typeof s.rngState !== "number") s.rngState = 1;
    return s;
  } catch {
    return null;
  }
}

export function hasSave(): boolean {
  return loadGame() !== null;
}

export function clearSave(): void {
  removeRaw(STORAGE_SAVE_KEY);
}

export function loadSettings(): GameSettings {
  const fallback: GameSettings = { sound: true, popCap: 16 };
  const raw = readRaw(SETTINGS_KEY);
  if (!raw) return fallback;
  try {
    const s = JSON.parse(raw) as Partial<GameSettings>;
    return {
      sound: typeof s.sound === "boolean" ? s.sound : true,
      popCap: Math.max(8, Math.min(24, Math.round(Number(s.popCap) || 16))),
    };
  } catch {
    return fallback;
  }
}

export function saveSettings(s: GameSettings): void {
  writeRaw(SETTINGS_KEY, JSON.stringify(s));
}
