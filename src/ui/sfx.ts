/** 极简 WebAudio 音效：首次用户触摸/点击后才会真正发声，避免自动播放违规 */
let audio: AudioContext | null = null;
let enabled = true;

export function setSoundEnabled(v: boolean): void {
  enabled = v;
}

type SfxKind =
  | "click"
  | "assign"
  | "resolve"
  | "birth"
  | "death"
  | "tech"
  | "event"
  | "pray"
  | "win"
  | "lose";

const TONES: Record<SfxKind, { f: number; d: number; gap?: number; wave?: OscillatorType }[]> = {
  click: [{ f: 520, d: 0.04, wave: "triangle" }],
  assign: [{ f: 660, d: 0.05, wave: "triangle" }],
  resolve: [
    { f: 392, d: 0.08, wave: "triangle" },
    { f: 523, d: 0.1, wave: "triangle" },
  ],
  birth: [
    { f: 660, d: 0.08, wave: "sine" },
    { f: 880, d: 0.12, wave: "sine" },
  ],
  death: [
    { f: 220, d: 0.16, wave: "sine" },
    { f: 165, d: 0.22, wave: "sine" },
  ],
  tech: [
    { f: 523, d: 0.07, wave: "triangle" },
    { f: 659, d: 0.07, wave: "triangle" },
    { f: 784, d: 0.12, wave: "triangle" },
  ],
  event: [
    { f: 196, d: 0.12, wave: "sawtooth" },
    { f: 147, d: 0.16, wave: "sawtooth" },
  ],
  pray: [
    { f: 440, d: 0.12, wave: "sine" },
    { f: 554, d: 0.12, wave: "sine" },
    { f: 659, d: 0.2, wave: "sine" },
  ],
  win: [
    { f: 523, d: 0.1, wave: "triangle" },
    { f: 659, d: 0.1, wave: "triangle" },
    { f: 784, d: 0.1, wave: "triangle" },
    { f: 1046, d: 0.3, wave: "triangle" },
  ],
  lose: [
    { f: 330, d: 0.18, wave: "sine" },
    { f: 262, d: 0.18, wave: "sine" },
    { f: 196, d: 0.35, wave: "sine" },
  ],
};

export function sfx(kind: SfxKind): void {
  if (!enabled) return;
  try {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    audio ??= new Ctor();
    if (audio.state === "suspended") void audio.resume();
    let t = audio.currentTime;
    for (const tone of TONES[kind]) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = tone.wave ?? "sine";
      osc.frequency.setValueAtTime(tone.f, t);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.08, t + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + tone.d);
      osc.connect(gain).connect(audio.destination);
      osc.start(t);
      osc.stop(t + tone.d + 0.02);
      t += tone.d + 0.02;
    }
  } catch {
    /* 音效失败不影响游戏 */
  }
}
